'use strict';

const { KeeperError, text, uuid, fingerprint } = require('./keeperKnowledge');
const { liveContent } = require('./keeperContentSources');
const { phoneIdentity } = require('./communicationPhoneIdentity.cjs');

const MESSAGE_KINDS = ['conversation', 'communication_address', 'messaging_channel'];
const SOURCE_ID = /^rebuild-message:([a-f0-9-]{36}):(\d+)$/;

function unavailable(message) {
  const error = new KeeperError(message, 409);
  error.code = 'GRAPH_SOURCE_CHANGED';
  return error;
}

function sourcePointer(row) {
  const value = row.value;
  if (!value || !MESSAGE_KINDS.includes(value.category) || value.visibility !== 'private'
      || value.canonical_source !== 'athena:communications') {
    throw unavailable('Legacy node lacks authoritative private communication metadata');
  }
  return { id: uuid(row.entity_id, 'legacy entity'), kind: value.category,
    source_id: uuid(value.communication_source_id, 'communication source'),
    conversation_id: value.category === 'conversation' ? uuid(value.conversation_id, 'conversation') : null,
    identity: value.category === 'communication_address' ? text(value.identity, 'identity', 500) : null };
}

async function currentPointers(client, owner, ids) {
  const rows = (await client.query(`SELECT o.entity_id,r.value FROM keeper.observations o
    JOIN keeper.revisions r ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
    WHERE o.owner=$1 AND o.entity_id=ANY($2::uuid[]) AND o.predicate='source_metadata'
      AND r.source_system='athena:communications' AND r.status='asserted'
      AND r.valid_from<=statement_timestamp() AND (r.valid_until IS NULL OR r.valid_until>statement_timestamp())`,
  [owner, ids])).rows;
  if (rows.length !== ids.length || new Set(rows.map(row => row.entity_id)).size !== ids.length) {
    throw unavailable('Legacy node metadata is missing, withdrawn or ambiguous');
  }
  return rows.map(sourcePointer).sort((a, b) => a.id.localeCompare(b.id));
}

function createGraphMessageSources({ pool, owner, runId, communicationOwner, liveGraph,
  expectedLegacyCount, readLegacyNodes }) {
  owner = text(owner, 'owner');
  runId = uuid(runId, 'runId');
  communicationOwner = text(communicationOwner, 'communicationOwner');
  if (!/^k_[a-f0-9]{60}$/.test(liveGraph) || !Number.isSafeInteger(expectedLegacyCount)
      || expectedLegacyCount < 1 || expectedLegacyCount > 10000) {
    throw new KeeperError('An explicit live graph and positive bounded legacy census are required');
  }
  let manifest;
  async function loadManifest() {
    const row = (await pool.query('SELECT owner,legacy_manifest FROM keeper_rebuild.runs WHERE id=$1', [runId])).rows[0];
    if (!row || row.owner !== owner) throw unavailable('Staging source run does not match the authorized owner');
    const saved = row.legacy_manifest;
    if (!saved || saved.owner !== owner || saved.graph !== liveGraph
        || saved.nodes?.length !== expectedLegacyCount) {
      throw unavailable('Complete sealed legacy message manifest is unavailable');
    }
    manifest = saved;
    return manifest;
  }
  async function checkPointers(nodes) {
    const current = await currentPointers(pool, owner, nodes.map(node => node.id));
    if (fingerprint(current) !== fingerprint([...nodes].sort((a, b) => a.id.localeCompare(b.id)))) {
      throw unavailable('Legacy source identity changed after manifest capture');
    }
  }
  async function graphState(client) {
    const row = (await client.query(`SELECT graph_name,revision,last_succeeded_at,statement_timestamp() AS captured_at
      FROM keeper.graph_sync_state WHERE owner=$1`, [owner])).rows[0];
    if (!row || row.graph_name !== liveGraph || !row.revision || !row.last_succeeded_at) {
      throw unavailable('Live graph identity or successful projection receipt is unavailable');
    }
    return row;
  }
  async function capture(signal) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout='5s';SET LOCAL lock_timeout='500ms'");
      const state = await graphState(client);
      signal?.throwIfAborted();
      let nodes;
      if (readLegacyNodes) nodes = await readLegacyNodes(client);
      else {
        const loaded = (await client.query(
          "SELECT EXISTS(SELECT 1 FROM pg_settings WHERE name='age.enable_containment') AS loaded")).rows[0].loaded;
        if (!loaded) await client.query("LOAD 'age'");
        await client.query('SET LOCAL search_path=ag_catalog,public');
        const result = await client.query(`SELECT id::text,kind::text FROM ag_catalog.cypher('${liveGraph}',
          $legacy$MATCH (n:Entity) WHERE n.owner=$owner
            AND coalesce(n.category,n.concept) IN ['conversation','communication_address','messaging_channel']
          RETURN n.entity_id,coalesce(n.category,n.concept) ORDER BY n.entity_id LIMIT ${expectedLegacyCount + 1}$legacy$,
          $1::ag_catalog.agtype) AS (id ag_catalog.agtype,kind ag_catalog.agtype)`, [JSON.stringify({ owner })]);
        const decode = value => typeof value === 'string' && value.startsWith('"') ? JSON.parse(value) : value;
        nodes = result.rows.map(row => ({ id: decode(row.id), kind: decode(row.kind) }));
      }
      if (!Array.isArray(nodes) || nodes.length !== expectedLegacyCount
          || new Set(nodes.map(node => node.id)).size !== nodes.length) {
        const observed = Array.isArray(nodes) ? `${nodes.length}${nodes.length === expectedLegacyCount + 1 ? '+' : ''}` : 'invalid';
        const unique = Array.isArray(nodes) ? new Set(nodes.map(node => node.id)).size : 'invalid';
        throw unavailable(`Legacy message census does not match: expected ${expectedLegacyCount}, observed ${observed}, unique ${unique}`);
      }
      const pointers = await currentPointers(client, owner, nodes.map(node => uuid(node.id, 'legacy entity')));
      if (nodes.some(node => !pointers.some(pointer => pointer.id === node.id && pointer.kind === node.kind))) {
        throw unavailable('Legacy graph categories do not match canonical source metadata');
      }
      signal?.throwIfAborted();
      await client.query('COMMIT');
      return { owner, graph: liveGraph, revision: state.revision,
        captured_at: new Date(state.captured_at).toISOString(), nodes: pointers };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  async function messageRows(where, args, suffix = '') {
    return liveContent(pool, owner, communicationOwner, `source IN ('email','signal','whatsapp')
      AND conversation_id IS NOT NULL AND record_id IN (
        SELECT id FROM communication_messages WHERE owner=$2 AND ingested_at<=$3::timestamptz)
      AND (${where}) ${suffix}`, [manifest.captured_at, ...args]);
  }
  async function parts(row) {
    if (!manifest.nodes.some(node => node.kind === 'conversation'
        && node.source_id === row.source_id && node.conversation_id === row.conversation_id)) return [];
    if (typeof row.content !== 'string' || typeof row.title !== 'string') {
      throw unavailable('Retained message content or subject is missing');
    }
    const detail = (await pool.query(`SELECT m.sender,coalesce((
      SELECT jsonb_agg(jsonb_build_object('role',p.role,'identity',p.identity,'name',p.display_name)
        ORDER BY p.role,p.identity) FROM communication_participants p
        WHERE p.owner=m.owner AND p.message_id=m.id),'[]'::jsonb) AS participants
      FROM communication_messages m WHERE m.owner=$1 AND m.id=$2`, [communicationOwner, row.record_id])).rows[0];
    if (!detail || typeof detail.sender !== 'string' || !Array.isArray(detail.participants)) {
      throw unavailable('Retained message participant metadata is unavailable');
    }
    const identities = [...new Set([detail.sender, ...detail.participants.map(person => person.identity)])];
    const identifiersFor = values => values.flatMap(identity => {
      const phone = phoneIdentity(identity);
      return phone ? [{ namespace: 'phone', key: phone }]
        : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identity)
          ? [{ namespace: 'email', key: identity.toLowerCase() }] : [];
    }).filter((id, i, all) => all.findIndex(other => fingerprint(other) === fingerprint(id)) === i);
    const nodes = manifest.nodes.filter(node => node.source_id === row.source_id
      && (node.kind === 'messaging_channel'
        || node.kind === 'conversation' && node.conversation_id === row.conversation_id
        || node.kind === 'communication_address' && identities.includes(node.identity)));
    if (!nodes.length) return [];
    const header = JSON.stringify({ channel: row.source, subject: row.title, ...detail });
    const identifiers = identifiersFor(identities);
    let pages = [{ identities, identifiers, header }];
    if (identifiers.length > 20 || header.length > 3500) {
      pages = [];
      const attribution = values => JSON.stringify({ channel: row.source, subject: row.title,
        sender: values.includes(detail.sender) ? detail.sender : null,
        participants: detail.participants.filter(person => values.includes(person.identity)) });
      let values = [];
      for (const identity of identities) {
        const next = [...values, identity];
        if (values.length && (identifiersFor(next).length > 20 || attribution(next).length > 3500)) {
          pages.push({ identities: values, identifiers: identifiersFor(values), header: attribution(values) });
          values = [];
        }
        values.push(identity);
        if (attribution(values).length > 3500) throw unavailable('One message attribution exceeds the bounded extraction context');
      }
      if (values.length) pages.push({ identities: values, identifiers: identifiersFor(values), header: attribution(values) });
    }
    const characters = [...row.content], total = Math.max(1, Math.ceil(characters.length / 4000));
    return pages.flatMap((page, pageIndex) => Array.from({ length: total }, (_, part) => {
      const pageNodes = nodes.filter(node => node.kind !== 'communication_address' || page.identities.includes(node.identity));
      const oldIds = pageNodes.map(node => node.id).sort();
      const fragment = characters.slice(part * 4000, (part + 1) * 4000).join('');
      const content = `${page.header}\nBody segment ${part + 1}/${total}:\n${fragment}`;
      const source_id = `rebuild-message:${row.record_id}:${pageIndex * total + part}`;
      const timestamp = new Date(row.source_at).toISOString();
      return { source_id, timestamp, content, identifiers: page.identifiers, subject: row.title, channel: row.source,
        legacy_kind: 'conversation', old_node_ids: oldIds,
        source_version: fingerprint({ version: row.source_version, nodes: pageNodes, header: page.header, part, total, fragment }) };
    }));
  }
  async function resolve(refs, strict) {
    await loadManifest();
    const ids = refs.map(ref => {
      const match = SOURCE_ID.exec(ref.source_id);
      if (!match) throw unavailable('Malformed retained message source reference');
      return uuid(match[1], 'message reference');
    });
    const rows = await messageRows('record_id=ANY($4::uuid[])', [[...new Set(ids)]]);
    const candidates = (await Promise.all(rows.map(parts))).flat();
    const result = refs.map(ref => candidates.find(record => record.source_id === ref.source_id
      && record.source_version === ref.source_version
      && record.timestamp === new Date(ref.timestamp ?? ref.source_at).toISOString()
      && fingerprint(record.old_node_ids) === fingerprint(ref.old_node_ids))).filter(Boolean);
    if (strict && result.length !== refs.length) {
      throw unavailable('Retained message is changed, expired, disconnected, excluded or no longer authorized');
    }
    if (result.length) {
      const covered = new Set(result.flatMap(record => record.old_node_ids));
      await checkPointers(manifest.nodes.filter(node => covered.has(node.id)));
    }
    return result;
  }
  return {
    sourceScope: 'messages_only',
    captureLegacyManifest: capture,
    async prepareLegacyManifest(store, signal) {
      const existing = await store.legacyManifest();
      if (!existing) await store.saveLegacyManifest(await capture(signal));
      await loadManifest();
      await checkPointers(manifest.nodes);
      return { legacy_nodes: manifest.nodes.length, graph: manifest.graph, revision: manifest.revision };
    },
    async *listSources() {
      await loadManifest();
      const seen = new Set();
      let after = null, page = [];
      for (;;) {
        const rows = await messageRows('($4::uuid IS NULL OR record_id>$4)', [after], 'ORDER BY record_id LIMIT 20');
        if (!rows.length) break;
        for (const row of rows) {
          for (const record of await parts(row)) {
            for (const id of record.old_node_ids) seen.add(id);
            const { content, identifiers, subject, channel, ...ref } = record;
            page.push(ref);
            if (page.length === 20) { yield page; page = []; }
          }
          yield [];
        }
        after = rows.at(-1).record_id;
        if (rows.length < 20) break;
      }
      if (page.length) yield page;
      if (manifest.nodes.some(node => !seen.has(node.id))) {
        throw unavailable(`Legacy manifest has ${manifest.nodes.length - seen.size} nodes without retained authorized message evidence`);
      }
    },
    async readSources(refs) {
      if (!Array.isArray(refs) || !refs.length || refs.length > 20) throw unavailable('Message reads require 1-20 references');
      return resolve(refs, true);
    },
    async sourceCurrent(ref) { return (await resolve([ref], false)).length === 1; },
    async sourcesCurrent(refs) {
      if (!Array.isArray(refs) || !refs.length || refs.length > 20) throw unavailable('Message checks require 1-20 references');
      return (await resolve(refs, false)).length === refs.length;
    },
    async auditSources(signal) {
      let after = null, count = 0;
      for (;;) {
        signal?.throwIfAborted();
        const refs = (await pool.query(`SELECT * FROM keeper_rebuild.sources WHERE run_id=$1
          AND source_id LIKE 'rebuild-message:%' AND ($2::text IS NULL OR source_id>$2)
          ORDER BY source_id LIMIT 20`, [runId, after])).rows;
        if (!refs.length) break;
        await resolve(refs, true);
        count += refs.length;
        after = refs.at(-1).source_id;
      }
      if (!count) throw unavailable('No retained message references were queued; this is not a successful build');
      return { authorized_message_sources: count };
    },
  };
}

module.exports = { createGraphMessageSources };
