'use strict';

const { randomUUID } = require('node:crypto');
const { DEFINITIONS } = require('./productModules');
const { CATALOG } = require('./widgetCatalog');
const { inventoryId } = require('./keeperInventory');
const { fingerprint, text } = require('./keeperKnowledge');
const { validateHomeAssistantWidgetConfig, configuredEntityIds } = require('./homeAssistantWidgetConfig');

const PREFIX = 'athena:';
const PAGE_SIZE = 250;
const KINDS = ['service', 'device', 'person', 'organization', 'project', 'place', 'document', 'concept'];

function configurationGraph({ selection, sections, instance, integrations = {}, widgets = {} }) {
  const nodes = [], edges = [];
  const add = (key, name, kind, category) => nodes.push({ key, name, kind, category });
  const link = (from, to, predicate = 'provides') => edges.push({ from, to, predicate });
  add('application', 'Athena', 'service', 'application');
  for (const definition of DEFINITIONS.filter(item => selection.modules[item.id]?.installed)) {
    const key = `module:${definition.id}`;
    add(key, definition.name, 'service', 'module');
    link('application', key);
    for (const capability of definition.capabilities) {
      const target = `capability:${capability}`;
      if (!nodes.some(node => node.key === target)) add(target, capability.replaceAll('-', ' '), 'concept', 'capability');
      link(key, target);
    }
    for (const widgetId of definition.widgets) {
      const widget = CATALOG.find(item => item.id === widgetId);
      if (!widget) continue;
      const target = `widget:${widget.id}`;
      if (!nodes.some(node => node.key === target)) add(target, widget.title, 'service', 'widget');
      link(key, target);
    }
  }
  for (const section of sections.filter(item => item.enabled !== false && item.visible !== false)) {
    if (typeof section.id !== 'string' || typeof (section.label || section.title) !== 'string') continue;
    const key = `section:${section.id}`;
    add(key, section.label || section.title, 'service', 'site_section');
    link('application', key);
    const definition = DEFINITIONS.find(item => item.siteTemplates.includes(section.template));
    if (definition && nodes.some(node => node.key === `module:${definition.id}`)) link(`module:${definition.id}`, key);
  }
  // Only the operator's stored instance, never the historical component catalogue.
  const system = instance.system;
  for (const node of [...system.nodes, ...(instance.manualNodes || [])]) {
    add(`component:${node.id}`, node.label, 'service', node.layer || 'infrastructure');
    link('application', `component:${node.id}`, 'catalogued_in');
  }
  const keys = new Set(nodes.map(node => node.key));
  for (const edge of [...system.edges, ...(instance.manualEdges || [])]) {
    if (keys.has(`component:${edge.from}`) && keys.has(`component:${edge.to}`)) {
      link(`component:${edge.from}`, `component:${edge.to}`, 'configured_connection');
    }
  }
  for (const server of integrations.mcpServers || []) {
    if (server.enabled !== true || typeof server.id !== 'string' || typeof server.name !== 'string') continue;
    const key = `mcp:${server.id}`;
    add(key, server.name, 'service', 'configured_mcp_server');
    link('application', key, 'configured_connection');
  }
  for (const provider of ['openclaw', 'openai', 'anthropic', 'hermes']) {
    if (integrations[`${provider}Enabled`] !== true) continue;
    const key = `provider:${provider}`;
    add(key, provider, 'service', 'configured_model_provider');
    link('application', key, 'configured_connection');
  }
  if (selection.modules['home-automation']?.installed && widgets.homeAssistantMapping) {
    const mapping = validateHomeAssistantWidgetConfig(widgets.homeAssistantMapping);
    for (const id of configuredEntityIds(mapping)) {
      const key = `ha-mapping:${id}`;
      const badge = mapping.badges.find(item => item.entity === id);
      add(key, badge?.name || id.split('.').at(-1).replaceAll('_', ' '), 'concept', 'mapped_home_entity');
      link('module:home-automation', key, 'configured_connection');
    }
  }
  return { nodes, edges, coverage: [
    { family: 'modules_sections_widgets_capabilities', status: 'projected', basis: 'Installed modules and visible configured site sections' },
    { family: 'infrastructure_media_voice_storage_dependencies', status: 'projected', basis: 'Stored instance component catalogue and explicit connections; not live discovery or health' },
    { family: 'mcp_servers_model_providers_home_mappings', status: 'configuration_only', basis: 'Enabled server/provider metadata and selected HA mappings; not tool grants, live models or device health' },
    { family: 'native_knowledge_documents_curated_facts', status: 'existing_keeper_projection', basis: 'Existing explicit Keeper and stock Knowledge metadata workflows remain authoritative' },
    { family: 'native_tools_skills_models_automations_outcomes', status: 'not_acquired', basis: 'No new remote runtime acquisition or execution; existing Keeper references retained' },
    { family: 'contacts_identity_calendar_projects', status: 'existing_keeper_only', basis: 'No inferred identity merges or transfer of unreviewed account records' },
  ] };
}

async function communicationGraph(client, owner) {
  const present = await client.query("SELECT to_regclass('public.communication_sources') AS present");
  if (!present.rows[0].present) return null;
  const nodes = new Map(), edges = [];
  let after = null;
  for (;;) {
    // Admission remains owned by Communications. Only retained, non-expired
    // evidence in enabled connected sources is eligible; no bodies are read.
    const page = await client.query(
      `SELECT c.id,c.title,s.id AS source_id,s.label,s.source_type,
         count(m.id)::int AS message_count,min(m.occurred_at) AS first_at,max(m.occurred_at) AS latest_at,
         count(*) FILTER (WHERE m.disappearing IS NULL)::int AS unknown_retention_count
       FROM communication_conversations c JOIN communication_sources s ON s.owner=c.owner AND s.id=c.source_id
       JOIN communication_messages m ON m.owner=c.owner AND m.conversation_id=c.id AND m.source_id=s.id
       WHERE c.owner=$1 AND s.connected AND NOT c.deleted AND s.source_type IN ('email','signal','whatsapp')
         AND (c.expires_at IS NULL OR c.expires_at>statement_timestamp())
         AND NOT m.deleted AND (m.expires_at IS NULL OR m.expires_at>statement_timestamp())
         AND ($2::uuid IS NULL OR c.id>$2)
       GROUP BY c.id,s.id HAVING count(m.id)>=3
       ORDER BY c.id LIMIT $3`, [owner, after, PAGE_SIZE]);
    if (!page.rows.length) break;
    for (const row of page.rows) {
      const firstAt = new Date(row.first_at).toISOString(), latestAt = new Date(row.latest_at).toISOString();
      const channel = `channel:${row.source_id}`, conversation = `conversation:${row.id}`;
      nodes.set(channel, { key: channel, name: row.label, kind: 'service', category: 'messaging_channel',
        communication_source_id: row.source_id });
      nodes.set(conversation, { key: conversation, name: row.title || `${row.source_type} conversation`,
        kind: 'concept', category: 'conversation', first_at: firstAt, latest_at: latestAt,
        communication_source_id: row.source_id, conversation_id: row.id });
      edges.push({ from: conversation, to: channel, predicate: 'retained_in',
        message_count: row.message_count, unknown_retention_count: row.unknown_retention_count, observed_at: latestAt });
    }
    const participants = await client.query(
      `SELECT m.conversation_id,m.source_id,p.identity,count(DISTINCT m.id)::int AS message_count,
         min(m.occurred_at) AS first_at,max(m.occurred_at) AS latest_at
       FROM communication_participants p JOIN communication_messages m ON m.owner=p.owner AND m.id=p.message_id
       WHERE m.owner=$1 AND m.conversation_id=ANY($2::uuid[]) AND NOT m.deleted
         AND (m.expires_at IS NULL OR m.expires_at>statement_timestamp()) AND p.identity<>''
       GROUP BY m.conversation_id,m.source_id,p.identity ORDER BY m.conversation_id,p.identity`,
      [owner, page.rows.map(row => row.id)]);
    for (const row of participants.rows) {
      const key = `address:${row.source_id}:${fingerprint(row.identity)}`;
      nodes.set(key, { key, name: row.identity.slice(0, 300), kind: 'concept', category: 'communication_address',
        communication_source_id: row.source_id, identity: row.identity });
      edges.push({ from: key, to: `conversation:${row.conversation_id}`, predicate: 'participated_in',
        message_count: row.message_count, observed_at: new Date(row.latest_at).toISOString() });
    }
    after = page.rows.at(-1).id;
    if (page.rows.length < PAGE_SIZE) break;
  }
  return { nodes: [...nodes.values()], edges, coverage: [
    { family: 'communication_evidence', status: 'aggregated', basis: 'Connected retained conversations with at least three eligible records; source-scoped address identity, no bodies or inferred topics' },
    { family: 'signal_history', status: 'external_prerequisite', basis: 'Only intentionally retained evidence; complete history requires a separately supported operator import' },
  ] };
}

async function reconcileSource(pool, owner, source, graph) {
  const client = await pool.connect();
  const namespace = PREFIX + source;
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout='15s'");
    await client.query('INSERT INTO keeper.owners(owner) VALUES($1) ON CONFLICT DO NOTHING', [owner]);
    await client.query('SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE', [owner]);
    const captured = new Date((await client.query('SELECT statement_timestamp() AS at')).rows[0].at).toISOString();
    const previous = (await client.query(
      `SELECT o.*,r.value,r.status,r.valid_from,r.valid_until,r.source_key FROM keeper.observations o JOIN keeper.revisions r
       ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
       WHERE o.owner=$1 AND r.source_system=$2`, [owner, namespace])).rows;
    const current = new Map(previous.map(row => [row.id, row])), wanted = new Map();
    const ids = new Map();
    for (const node of graph.nodes) {
      const key = text(node.key, 'source key', 240), name = text(node.name, 'source label', 300);
      if (!KINDS.includes(node.kind) || ids.has(key)) throw new Error('Invalid or duplicate Athena source entity');
      const id = inventoryId([owner, namespace, key]);
      ids.set(key, id);
      await client.query(
        `INSERT INTO keeper.entities(owner,id,kind,name) VALUES($1,$2,$3,$4)
         ON CONFLICT(owner,id) DO UPDATE SET name=EXCLUDED.name`, [owner, id, node.kind, name]);
      await client.query(
        `INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at) VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(owner,namespace,source_key) DO UPDATE SET observed_at=EXCLUDED.observed_at`,
        [owner, namespace, key, id, captured]);
      const observationId = inventoryId([owner, namespace, key, 'metadata']);
      wanted.set(observationId, { id: observationId, entity_id: id, target_id: null, predicate: 'source_metadata',
        kind: 'fact', source_key: key, value: { category: node.category, evidence_class: 'structured_metadata',
          derivation_status: 'deterministic', canonical_source: namespace, namespace,
          source_fingerprint: fingerprint(node), visibility: 'private', sync_owner: namespace,
          first_at: node.first_at || null, latest_at: node.latest_at || null,
          ...(node.communication_source_id ? { communication_source_id: node.communication_source_id,
            conversation_id: node.conversation_id || null, identity: node.identity || null } : {}) } });
    }
    for (const edge of graph.edges) {
      const subject = ids.get(edge.from), target = ids.get(edge.to);
      if (!subject || !target) throw new Error('Athena source relationship endpoint absent');
      const id = inventoryId([owner, namespace, edge.from, edge.predicate, edge.to]);
      wanted.set(id, { id, entity_id: subject, target_id: target, predicate: edge.predicate, kind: 'relationship',
        source_key: `relation:${id}`, observed_at: edge.observed_at,
        value: { evidence_class: 'structured_metadata', derivation_status: 'deterministic',
          canonical_source: namespace, source_fingerprint: fingerprint(edge),
          ...(edge.message_count === undefined ? {} : { retained_message_count: edge.message_count,
            provider_retention_unknown_count: edge.unknown_retention_count ?? null }) } });
    }
    for (const predicate of new Set(graph.edges.map(edge => edge.predicate))) await client.query(
      `INSERT INTO keeper.relationship_types(key,description,domain_concepts,range_concepts)
       VALUES($1,$2,$3,$3) ON CONFLICT DO NOTHING`,
      [predicate, 'Explicit source metadata association; not authority, execution, causality or inferred identity.', KINDS]);
    let changed = 0;
    for (const row of [...wanted.values(), ...previous.filter(row => !wanted.has(row.id))]) {
      const prior = current.get(row.id), status = wanted.has(row.id) ? 'asserted' : 'retracted';
      if (prior?.status === status && fingerprint(prior.value) === fingerprint(row.value)) continue;
      const revision = (prior?.revision || 0) + 1;
      if (!prior) await client.query(
        `INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,target_id,revision) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [owner, row.id, row.entity_id, row.predicate, row.kind, row.target_id, revision]);
      else await client.query('UPDATE keeper.observations SET revision=$3 WHERE owner=$1 AND id=$2', [owner, row.id, revision]);
      await client.query(
        `INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,reason,source_system,source_key,observed_at,valid_from)
         VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10)`,
        [owner, row.id, revision, JSON.stringify(row.value), status, 'Authorized Athena metadata reconciliation',
          namespace, row.source_key, row.observed_at || captured,
          status === 'retracted' ? captured : prior?.valid_from || captured]);
      changed++;
    }
    const result = { source_system: namespace, captured_at: captured, status: 'current',
      entities: graph.nodes.length, relationships: wanted.size - graph.nodes.length, changed_observations: changed,
      coverage: graph.coverage || [] };
    await client.query(
      'INSERT INTO keeper.operations(owner,idempotency_key,fingerprint,result) VALUES($1,$2,$3,$4::jsonb)',
      [owner, `${namespace}:${randomUUID()}`, fingerprint(graph), JSON.stringify(result)]);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

function createKeeperAthenaEnrichment({ pool, readConfiguration, communicationOwner, onError }) {
  if (typeof onError !== 'function') throw new TypeError('Athena enrichment requires an error reporter');
  async function checkpoint(owner, source, status) {
    const result = { source_system: PREFIX + source, status, captured_at: new Date().toISOString(),
      previous_projection_preserved: true };
    await pool.query('INSERT INTO keeper.operations(owner,idempotency_key,fingerprint,result) VALUES($1,$2,$3,$4::jsonb)',
      [owner, `${PREFIX}${source}:${randomUUID()}`, fingerprint(result), JSON.stringify(result)]);
    return result;
  }
  return async owner => {
    const results = [];
    for (const [source, read] of [
      ['configuration', async () => configurationGraph(await readConfiguration())],
      ['communications', async () => {
        if (!communicationOwner) return null;
        const client = await pool.connect();
        try {
          await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
          await client.query("SET LOCAL statement_timeout='15s'");
          const result = await communicationGraph(client, communicationOwner);
          await client.query('COMMIT');
          return result;
        } catch (error) { await client.query('ROLLBACK'); throw error; }
        finally { client.release(); }
      }],
    ]) {
      try {
        const graph = await read();
        results.push(graph ? await reconcileSource(pool, owner, source, graph)
          : await checkpoint(owner, source, 'unavailable'));
      } catch (error) {
        onError(error, { source });
        try { results.push(await checkpoint(owner, source, 'failed')); }
        catch (checkpointError) {
          onError(checkpointError, { source, stage: 'checkpoint' });
          results.push({ source_system: PREFIX + source, status: 'failed', checkpoint_recorded: false });
        }
      }
    }
    return results;
  };
}

module.exports = { configurationGraph, communicationGraph, reconcileSource, createKeeperAthenaEnrichment };
