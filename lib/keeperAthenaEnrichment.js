'use strict';

const { randomUUID } = require('node:crypto');
const { DEFINITIONS } = require('./productModules');
const { CATALOG } = require('./widgetCatalog');
const { inventoryId } = require('./keeperInventory');
const { fingerprint, text } = require('./keeperKnowledge');
const { validateHomeAssistantWidgetConfig, configuredEntityIds } = require('./homeAssistantWidgetConfig');
const { knowledgeDiscoverySettings } = require('./architecture/config');
const { createCommunicationCorpusRepository } = require('./communicationCorpusRepository');
const { resolvedPeople } = require('./keeperContentSources');
const { phoneIdentity } = require('./communicationPhoneIdentity.cjs');
const { consolidateRecentContent } = require('./keeperContentDiscovery');
const { keeperLockTrace } = require('./keeperLockDiagnostics');

const PREFIX = 'athena:';
const PAGE_SIZE = 250;
const KINDS = ['service', 'device', 'person', 'organization', 'project', 'place', 'document', 'concept'];

async function reconcileProvenContactPerson(client, owner, corpusOwner, participant) {
  const contact = participant.contactMatch?.status === 'MATCHED' && participant.contactMatch.contacts[0];
  if (!contact?.entityId) return false;
  const prior = (await client.query(`SELECT i.entity_id FROM keeper.identities i JOIN keeper.entities e
    ON e.owner=i.owner AND e.id=i.entity_id WHERE i.owner=$1 AND i.namespace='athena:communications'
      AND i.source_key=$2 AND e.kind='person'`, [owner, `contact:${contact.recordId}`])).rows[0];
  if (!prior || prior.entity_id === contact.entityId) return false;
  const canonical = (await client.query("SELECT id FROM keeper.entities WHERE owner=$1 AND id=$2 AND kind='person'",
    [owner, contact.entityId])).rows[0];
  if (!canonical) return false;
  if ((participant.entity_ids || []).some(id => id !== canonical.id && id !== prior.entity_id)) return false;
  const identities = (await client.query('SELECT namespace,source_key FROM keeper.identities WHERE owner=$1 AND entity_id=$2 LIMIT 21',
    [owner, prior.entity_id])).rows;
  if (identities.length > 20 || identities.some(identity => identity.namespace !== 'athena:communications'
      || identity.source_key.startsWith('retired-person:')
      || identity.source_key.startsWith('contact:') && identity.source_key !== `contact:${contact.recordId}`)) return false;
  const observations = (await client.query(`SELECT o.*,r.value,r.source_key,r.source_system FROM keeper.observations o
    JOIN keeper.revisions r ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
    WHERE o.owner=$1 AND (o.entity_id=$2 OR o.target_id=$2) AND r.status='asserted' ORDER BY o.id LIMIT 101`,
  [owner, prior.entity_id])).rows;
  if (observations.length > 100 || observations.some(row => row.source_system !== 'athena:communications'
      || row.kind === 'fact' && (row.value.category !== 'person'
        || phoneIdentity(row.value.identity) !== participant.contactMatch.normalizedPhone))) return false;
  for (const row of observations) {
    const subject = row.entity_id === prior.entity_id ? canonical.id : row.entity_id;
    const target = row.target_id === prior.entity_id ? canonical.id : row.target_id;
    const successor = inventoryId([owner, 'athena:communications', 'identity-reconciliation', row.id, subject, target]);
    const inserted = await client.query(`INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,target_id,revision)
      VALUES($1,$2,$3,$4,$5,$6,1) ON CONFLICT DO NOTHING RETURNING id`,
    [owner, successor, subject, row.predicate, row.kind, target]);
    if (inserted.rows.length) await client.query(`INSERT INTO keeper.revisions
      (owner,observation_id,revision,value,status,reason,source_system,source_key,observed_at,valid_from,valid_until)
      SELECT owner,$2,1,value,'asserted','Unique retained contact and explicit canonical identity prove equivalence',
        source_system,source_key,observed_at,valid_from,valid_until FROM keeper.revisions WHERE owner=$1 AND observation_id=$3 AND revision=$4`,
    [owner, successor, row.id, row.revision]);
    await client.query('UPDATE keeper.observations SET revision=revision+1 WHERE owner=$1 AND id=$2', [owner, row.id]);
    await client.query(`INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,reason,source_system,source_key,observed_at,valid_from)
      VALUES($1,$2,$3,$4::jsonb,'retracted','Proven contact person reconciled; evidence redirected and retained',
        'athena:communications',$5,now(),now())`,
    [owner, row.id, row.revision + 1, JSON.stringify({ ...row.value, merged_into: canonical.id, redirected_identities: identities }), row.source_key]);
  }
  const retirement = inventoryId([owner, 'athena:communications', 'retired-person', prior.entity_id]);
  await client.query(`INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,revision)
    VALUES($1,$2,$3,'source_metadata','fact',1)`, [owner, retirement, prior.entity_id]);
  await client.query(`INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,reason,source_system,source_key,observed_at,valid_from)
    VALUES($1,$2,1,$3::jsonb,'retracted','Proven duplicate person retired with identity provenance',
      'athena:communications',$4,now(),now())`,
  [owner, retirement, JSON.stringify({ category: 'person', merged_into: canonical.id, redirected_identities: identities }),
    `identity-reconciliation:${prior.entity_id}`]);
  await client.query('UPDATE keeper.identities SET entity_id=$3 WHERE owner=$1 AND entity_id=$2', [owner, prior.entity_id, canonical.id]);
  await client.query(`INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at)
    VALUES($1,'athena:communications',$2,$3,now())`,
  [owner, `retired-person:${prior.entity_id}`, prior.entity_id]);
  await client.query('UPDATE communication_participants SET entity_id=$3 WHERE owner=$1 AND entity_id=$2', [corpusOwner, prior.entity_id, canonical.id]);
  await client.query('UPDATE communication_identity_links SET entity_id=$3 WHERE owner=$1 AND entity_id=$2', [corpusOwner, prior.entity_id, canonical.id]);
  return true;
}

async function reconcileCommunicationIdentities(pool, owner, corpusOwner, batchSize = PAGE_SIZE, onDiagnostic) {
  const client = await pool.connect();
  const trace = keeperLockTrace(onDiagnostic, 'identity_reconciliation', client);
  try {
    await client.query('BEGIN');
    trace.emit('transaction_start');
    await client.query("SET LOCAL statement_timeout='15s'");
    trace.start('owner_insert');
    await client.query('INSERT INTO keeper.owners(owner) VALUES($1) ON CONFLICT DO NOTHING', [owner]);
    trace.acquired();
    trace.start();
    await client.query('SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE', [owner]);
    trace.acquired();
    const saved = (await client.query(`SELECT result FROM keeper.operations WHERE owner=$1
      AND result->>'source_system'='athena:identity-reconciliation' ORDER BY recorded_at DESC LIMIT 1`, [owner])).rows[0]?.result;
    const rows = (await client.query(`SELECT m.source_id,p.identity,
        array_agg(DISTINCT p.entity_id) FILTER(WHERE p.entity_id IS NOT NULL) AS entity_ids
      FROM communication_participants p JOIN communication_messages m ON m.owner=p.owner AND m.id=p.message_id
      JOIN communication_sources s ON s.owner=m.owner AND s.id=m.source_id
      WHERE p.owner=$1 AND s.connected AND s.source_type IN ('email','signal','whatsapp','calendar')
        AND coalesce(s.config->>'trust_domain','private')='private'
        AND coalesce(m.metadata->>'trust_domain','private')='private'
        AND coalesce(m.metadata->>'synthetic','false')<>'true'
        AND coalesce(m.metadata->>'knowledge_discovery_excluded','false')<>'true'
        AND NOT m.deleted AND (m.expires_at IS NULL OR m.expires_at>now()) AND p.identity<>''
        AND (m.conversation_id IS NULL OR EXISTS (SELECT 1 FROM communication_conversations c
          WHERE c.owner=m.owner AND c.source_id=m.source_id AND c.id=m.conversation_id
            AND NOT c.deleted AND (c.expires_at IS NULL OR c.expires_at>now())))
        AND ($2::uuid IS NULL OR (m.source_id,p.identity)>($2::uuid,$3::text))
      GROUP BY m.source_id,p.identity ORDER BY m.source_id,p.identity LIMIT $4`,
    [corpusOwner, saved?.cursor?.source_id || null, saved?.cursor?.identity || '', batchSize + 1])).rows;
    let matched = 0, ambiguous = 0, reconciled = 0;
    const page = rows.slice(0, batchSize).map(row => ({ ...row, participant: { identity: row.identity,
      entity_ids: row.entity_ids || [], entity_id: row.entity_ids?.length === 1 ? row.entity_ids[0] : null } }));
    await createCommunicationCorpusRepository(client, { ready: true }).matchContacts(corpusOwner,
      page.map(row => ({ participants: [row.participant] })), { privateOnly: true });
    for (const row of page) {
      const participant = row.participant;
      if (await reconcileProvenContactPerson(client, owner, corpusOwner, participant)) {
        reconciled++;
        row.entity_ids = [participant.contactMatch.contacts[0].entityId];
        participant.entity_id = row.entity_ids[0];
      }
      const people = row.entity_ids?.length > 1 ? [] : await resolvedPeople(client, owner, corpusOwner, [participant]);
      if (row.entity_ids?.length > 1 || participant.contactMatch?.status === 'AMBIGUOUS') ambiguous++;
      if (!people.length) continue;
      const person = people[0];
      const key = `identity:${row.source_id}:${fingerprint(row.identity)}`;
      const linked = (await client.query(`INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at)
        VALUES($1,'athena:communications',$2,$3,now()) ON CONFLICT(owner,namespace,source_key)
        DO UPDATE SET observed_at=EXCLUDED.observed_at WHERE keeper.identities.entity_id=EXCLUDED.entity_id RETURNING entity_id`,
      [owner, key, person.id])).rows;
      if (!linked.length) { ambiguous++; continue; }
      matched++;
    }
    const last = page.at(-1);
    const result = { source_system: 'athena:identity-reconciliation', status: 'current',
      captured_at: new Date().toISOString(), evaluated: page.length, unique_matches: matched,
      ambiguous_matches: ambiguous, unresolved: page.length - matched,
      duplicate_people_reconciled: reconciled,
      cursor: rows.length > batchSize ? { source_id: last.source_id, identity: last.identity } : null,
      coverage: rows.length > batchSize ? 'partial' : 'complete', evidence_preserved: true };
    await client.query(`INSERT INTO keeper.operations(owner,idempotency_key,fingerprint,result) VALUES($1,$2,$3,$4::jsonb)`,
      [owner, `identity:${randomUUID()}`, fingerprint(result), JSON.stringify(result)]);
    trace.commitStart();
    await client.query('COMMIT');
    trace.committed();
    return result;
  } catch (error) {
    trace.failed(error);
    await client.query('ROLLBACK');
    trace.emit('transaction_rollback');
    throw error;
  }
  finally { trace.finalize(); client.release(); }
}

async function retireLegacyParticipation(pool, owner, batchSize = PAGE_SIZE, onDiagnostic) {
  const client = await pool.connect();
  const trace = keeperLockTrace(onDiagnostic, 'participation_retirement', client);
  try {
    await client.query('BEGIN');
    trace.emit('transaction_start');
    await client.query("SET LOCAL statement_timeout='15s'");
    trace.start('owner_insert');
    await client.query('INSERT INTO keeper.owners(owner) VALUES($1) ON CONFLICT DO NOTHING', [owner]);
    trace.acquired();
    trace.start();
    await client.query('SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE', [owner]);
    trace.acquired();
    const rows = (await client.query(`SELECT o.*,r.value,r.source_system,r.source_key FROM keeper.observations o
      JOIN keeper.revisions r ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
      WHERE o.owner=$1 AND r.status='asserted' AND EXISTS (
        SELECT 1 FROM keeper.entities e JOIN keeper.identities i ON i.owner=e.owner AND i.entity_id=e.id
        WHERE e.owner=o.owner AND e.id IN (o.entity_id,o.target_id)
          AND lower(btrim(e.name))='recurring participation' AND i.namespace='athena:communications')
      ORDER BY o.id LIMIT $2`, [owner, batchSize])).rows;
    for (const row of rows) {
      await client.query('UPDATE keeper.observations SET revision=revision+1 WHERE owner=$1 AND id=$2', [owner, row.id]);
      await client.query(`INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,reason,source_system,source_key,observed_at,valid_from)
        VALUES($1,$2,$3,$4::jsonb,'retracted','Retire generic participation measure; original evidence retained',$5,$6,now(),now())`,
      [owner, row.id, row.revision + 1, JSON.stringify(row.value), row.source_system, row.source_key]);
    }
    trace.commitStart();
    await client.query('COMMIT');
    trace.committed();
    return { retired_observations: rows.length, more_possible: rows.length === batchSize };
  } catch (error) {
    trace.failed(error);
    await client.query('ROLLBACK');
    trace.emit('transaction_rollback');
    throw error;
  }
  finally { trace.finalize(); client.release(); }
}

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

async function communicationGraph(client, owner, { cursor = null, batchSize = PAGE_SIZE, minSupport = 3, processed = 0, keeperOwner = 'private' } = {}) {
  const present = await client.query("SELECT to_regclass('public.communication_sources') AS present");
  if (!present.rows[0].present) return null;
  const nodes = new Map(), edges = [], retireKeys = [];
  const selected = await client.query(
    `SELECT c.id FROM communication_conversations c JOIN communication_sources s ON s.owner=c.owner AND s.id=c.source_id
     WHERE c.owner=$1 AND s.connected AND s.source_type IN ('email','signal','whatsapp')
       AND coalesce(s.config->>'trust_domain','private')='private'
       AND ($2::uuid IS NULL OR c.id>$2) ORDER BY c.id LIMIT $3`, [owner, cursor, batchSize + 1]);
  const selectedIds = selected.rows.slice(0, batchSize).map(row => row.id);
  if (selectedIds.length) {
    const page = await client.query(
      `SELECT c.id,c.title,s.id AS source_id,s.label,s.source_type,
         count(m.id)::int AS message_count,min(m.occurred_at) AS first_at,max(m.occurred_at) AS latest_at,
         count(*) FILTER (WHERE m.disappearing IS NULL)::int AS unknown_retention_count
       FROM communication_conversations c JOIN communication_sources s ON s.owner=c.owner AND s.id=c.source_id
       JOIN communication_messages m ON m.owner=c.owner AND m.conversation_id=c.id AND m.source_id=s.id
       WHERE c.owner=$1 AND s.connected AND NOT c.deleted AND s.source_type IN ('email','signal','whatsapp')
         AND (c.expires_at IS NULL OR c.expires_at>statement_timestamp())
         AND NOT m.deleted AND (m.expires_at IS NULL OR m.expires_at>statement_timestamp())
         AND coalesce(m.metadata->>'trust_domain','private')='private'
         AND coalesce(m.metadata->>'synthetic','false')<>'true'
         AND coalesce(m.metadata->>'knowledge_discovery_excluded','false')<>'true'
         AND c.id=ANY($2::uuid[])
       GROUP BY c.id,s.id HAVING count(m.id)>=$3
       ORDER BY c.id`, [owner, selectedIds, minSupport]);
    for (const row of page.rows) {
      const firstAt = new Date(row.first_at).toISOString(), latestAt = new Date(row.latest_at).toISOString();
      const channel = `channel:${row.source_id}`, conversation = `conversation:${row.id}`;
      nodes.set(channel, { key: channel, name: row.label, kind: 'service', category: 'messaging_channel',
        communication_source_id: row.source_id });
      nodes.set(conversation, { key: conversation, name: row.title || `${row.source_type} conversation`,
        kind: 'concept', category: 'conversation', first_at: firstAt, latest_at: latestAt,
        communication_source_id: row.source_id, conversation_id: row.id, evidence_class: 'observed' });
      edges.push({ from: conversation, to: channel, predicate: 'retained_in',
        message_count: row.message_count, conversation_id: row.id,
        unknown_retention_count: row.unknown_retention_count, observed_at: latestAt });
    }
    let participantCursor = null;
    for (;;) {
      const participants = await client.query(
      `SELECT m.conversation_id,m.source_id,p.identity,max(p.display_name) AS display_name,
         (array_agg(DISTINCT p.entity_id) FILTER (WHERE p.entity_id IS NOT NULL)) AS entity_ids,
         count(DISTINCT m.id)::int AS message_count,
         min(m.occurred_at) AS first_at,max(m.occurred_at) AS latest_at
       FROM communication_participants p JOIN communication_messages m ON m.owner=p.owner AND m.id=p.message_id
       WHERE m.owner=$1 AND m.conversation_id=ANY($2::uuid[]) AND NOT m.deleted
         AND (m.expires_at IS NULL OR m.expires_at>statement_timestamp()) AND p.identity<>''
         AND coalesce(m.metadata->>'trust_domain','private')='private'
         AND coalesce(m.metadata->>'synthetic','false')<>'true'
         AND coalesce(m.metadata->>'knowledge_discovery_excluded','false')<>'true'
         AND ($3::uuid IS NULL OR (m.conversation_id,p.identity)>($3::uuid,$4::text))
       GROUP BY m.conversation_id,m.source_id,p.identity ORDER BY m.conversation_id,p.identity LIMIT $5`,
      [owner, page.rows.map(row => row.id), participantCursor?.conversation_id || null, participantCursor?.identity || '', PAGE_SIZE]);
      await createCommunicationCorpusRepository(client, { ready: true }).matchContacts(owner,
        participants.rows.map(row => ({ participants: [row] })), { privateOnly: true });
      for (const row of participants.rows) {
        const contact = row.contactMatch?.status === 'MATCHED' ? row.contactMatch.contacts[0] : null;
        const linked = [...new Set([...(row.entity_ids || []), contact?.entityId].filter(Boolean))];
        let existing = linked.length === 1 ? (await client.query(
          "SELECT id,name FROM keeper.entities WHERE owner=$1 AND id=$2 AND kind='person'",
          [keeperOwner, linked[0]])).rows[0] : null;
        if (!existing && !linked.length && contact) existing = (await client.query(
          `SELECT e.id,e.name FROM keeper.identities i JOIN keeper.entities e ON e.owner=i.owner AND e.id=i.entity_id
           WHERE i.owner=$1 AND i.namespace='athena:communications' AND i.source_key=$2 AND e.kind='person'`,
        [keeperOwner, `contact:${contact.recordId}`])).rows[0];
        const resolved = linked.length === 1 ? Boolean(existing) : linked.length === 0 && Boolean(contact);
        const key = existing ? `person:${existing.id}` : resolved ? `contact:${contact.recordId}`
          : `address:${row.source_id}:${fingerprint(row.identity)}`;
        if (resolved) retireKeys.push(`address:${row.source_id}:${fingerprint(row.identity)}`);
        const latestAt = new Date(row.latest_at).toISOString();
        nodes.set(key, { key, name: (existing?.name || (resolved && contact.name) || row.display_name || row.identity).slice(0, 300),
          kind: resolved ? 'person' : 'concept', category: resolved ? 'person' : 'communication_address',
          ...(existing ? { entity_id: existing.id } : {}),
          communication_source_id: row.source_id, identity: row.identity,
          details: { identity_status: resolved ? 'resolved' : linked.length > 1 || row.contactMatch?.status === 'AMBIGUOUS' ? 'ambiguous' : 'unresolved',
            normalized_identity: phoneIdentity(row.identity),
            contact_record_id: resolved ? contact?.recordId || null : null, basis: existing ? 'explicit_identity_link' : row.contactMatch?.basis },
          evidence_class: 'observed' });
        edges.push({ from: key, to: `conversation:${row.conversation_id}`, predicate: 'participated_in',
          conversation_id: row.conversation_id, message_count: row.message_count, observed_at: latestAt,
          first_at: new Date(row.first_at).toISOString(), latest_at: latestAt,
          identity_status: resolved ? 'resolved' : 'unresolved' });
      }
      if (participants.rows.length < PAGE_SIZE) break;
      participantCursor = participants.rows.at(-1);
    }
  }
  const hasMore = selected.rows.length > batchSize;
  return { nodes: [...nodes.values()], edges, complete: false, replace_groups: selectedIds, retire_keys: retireKeys,
    checkpoint: { cursor: hasMore ? selectedIds.at(-1) : null, processed: (cursor ? processed : 0) + selectedIds.length,
      coverage: hasMore ? 'partial' : 'complete' }, coverage: [
    { family: 'communication_evidence', status: 'aggregated', basis: `Retained threads with at least ${minSupport} records; exact contact-phone/explicit identity links before content discovery. Participation is a measure, not a pattern. Names never prove identity.` },
    { family: 'signal_history', status: 'external_prerequisite', basis: 'Only intentionally retained evidence; complete history requires a separately supported operator import' },
  ] };
}

async function eventGraph(client, owner, { cursor = null, batchSize = 100, minSupport = 3, processed = 0 } = {}) {
  const present = await client.query("SELECT to_regclass('public.frost_agent_events') AS present");
  if (!present.rows[0].present) return null;
  const page = await client.query(
    `SELECT id,runtime_id,agent_id FROM frost_agent_tasks WHERE owner=$1 AND sensitivity='private'
       AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT $3`, [owner, cursor, batchSize + 1]);
  const tasks = page.rows.slice(0, batchSize), groups = tasks.map(task => task.id);
  const nodes = [], edges = [], episodes = [];
  for (const task of tasks) {
    const records = (await client.query(
      `SELECT id,event_type,created_at FROM frost_agent_events WHERE task_id=$1 AND sensitivity='private'
       AND event_type IN ('task.created','task.started','task.completed')
       ORDER BY created_at,id LIMIT 100`, [task.id])).rows;
    const stages = [];
    let stageIndex = -1;
    for (const type of ['task.created', 'task.started', 'task.completed']) {
      stageIndex = records.findIndex((row, index) => index > stageIndex && row.event_type === type);
      if (stageIndex < 0) break;
      stages.push(records[stageIndex]);
    }
    if (stages.length !== 3) continue;
    const signature = fingerprint([task.runtime_id, task.agent_id, stages.map(stage => stage.event_type)]);
    const episode = `episode:${task.id}`;
    const references = stages.map(stage => ({ event_id: String(stage.id), type: stage.event_type,
      at: new Date(stage.created_at).toISOString() }));
    nodes.push({ key: episode, name: 'Completed task lifecycle', kind: 'concept', category: 'episode',
      task_id: task.id, evidence_class: 'derived', method: 'explicit_task_event_sequence_v1', support_count: 3,
      first_at: references[0].at, latest_at: references.at(-1).at, details: { signature, stages: references } });
    episodes.push({ task_id: task.id, signature });
    for (let index = 0; index < references.length; index++) {
      const event = references[index], key = `event:${event.event_id}`;
      nodes.push({ key, name: event.type, kind: 'concept', category: 'event', evidence_class: 'observed',
        task_id: task.id, first_at: event.at, latest_at: event.at, details: { event_id: event.event_id, type: event.type } });
      edges.push({ from: key, to: episode, predicate: 'stage_of', task_id: task.id, evidence_class: 'derived', observed_at: event.at });
      if (index) edges.push({ from: `event:${references[index - 1].event_id}`, to: key, predicate: 'followed_by',
        task_id: task.id, evidence_class: 'derived', observed_at: event.at });
    }
  }
  const candidates = (await client.query(
    `WITH supported AS (
       SELECT r.value->>'task_id' AS task_id,r.value#>>'{details,signature}' AS signature
       FROM keeper.observations o JOIN keeper.revisions r ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
       JOIN frost_agent_tasks t ON t.id::text=r.value->>'task_id' AND t.owner=o.owner AND t.sensitivity='private'
       WHERE o.owner=$1 AND o.predicate='source_metadata' AND r.source_system='athena:events'
         AND r.status='asserted' AND r.value->>'category'='episode' AND NOT(t.id=ANY($2::uuid[]))
       UNION ALL SELECT task_id,signature FROM jsonb_to_recordset($3::jsonb) AS fresh(task_id text,signature text)
     ) SELECT signature,count(*)::int AS support_count,(array_agg(task_id ORDER BY task_id))[1:20] AS task_ids
       FROM supported GROUP BY signature HAVING count(*)>=$4 ORDER BY signature LIMIT 100`,
    [owner, groups, JSON.stringify(episodes), minSupport])).rows;
  for (const candidate of candidates) {
    const key = `process:${candidate.signature}`;
    nodes.push({ key, name: 'Task lifecycle process candidate', kind: 'concept', category: 'process',
      evidence_class: 'inferred', method: 'repeated_explicit_stage_signature_v1',
      support_count: candidate.support_count, support_threshold: minSupport,
      details: { signature: candidate.signature, supporting_task_ids: candidate.task_ids, candidate: true } });
    for (const episode of episodes.filter(item => item.signature === candidate.signature)) {
      edges.push({ from: `episode:${episode.task_id}`, to: key, predicate: 'instance_of',
        task_id: episode.task_id, evidence_class: 'inferred' });
    }
  }
  const hasMore = page.rows.length > batchSize;
  return { nodes, edges, complete: false, replace_groups: groups, replace_categories: ['process'],
    checkpoint: { cursor: hasMore ? groups.at(-1) : null, processed: (cursor ? processed : 0) + groups.length,
      coverage: hasMore ? 'partial' : 'complete' }, coverage: [
      { family: 'linked_task_events', status: 'scope_limited', basis: 'Exact Keeper-owner/private-sensitivity task records only; three explicitly linked ordered lifecycle stages. No operator-owner remapping, transcript, summary or native execution inference.' },
      { family: 'process_candidates', status: 'derived_candidates', basis: 'Repeated identical runtime/agent/stage signatures, not confirmed business processes or causal explanations' },
    ] };
}

async function reconcileSource(pool, owner, source, graph, onDiagnostic) {
  const client = await pool.connect();
  const trace = keeperLockTrace(onDiagnostic, 'source_reconciliation', client);
  const namespace = PREFIX + source;
  try {
    await client.query('BEGIN');
    trace.emit('transaction_start');
    await client.query("SET LOCAL statement_timeout='15s'");
    trace.start('owner_insert');
    await client.query('INSERT INTO keeper.owners(owner) VALUES($1) ON CONFLICT DO NOTHING', [owner]);
    trace.acquired();
    trace.start();
    await client.query('SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE', [owner]);
    trace.acquired();
    const captured = new Date((await client.query('SELECT statement_timestamp() AS at')).rows[0].at).toISOString();
    const wanted = new Map();
    const ids = new Map();
    for (const node of graph.nodes) {
      const key = text(node.key, 'source key', 240), name = text(node.name, 'source label', 300);
      if (!KINDS.includes(node.kind) || ids.has(key)) throw new Error('Invalid or duplicate Athena source entity');
      const id = node.entity_id || inventoryId([owner, namespace, key]);
      ids.set(key, id);
      if (node.entity_id && !(await client.query(
        'SELECT id FROM keeper.entities WHERE owner=$1 AND id=$2 AND kind=$3', [owner, id, node.kind])).rows.length) {
        throw new Error('Explicit source identity is not a canonical entity in this owner');
      }
      const saved = await client.query(
        `INSERT INTO keeper.entities(owner,id,kind,name) VALUES($1,$2,$3,$4)
         ON CONFLICT(owner,id) DO UPDATE SET name=EXCLUDED.name WHERE keeper.entities.kind=EXCLUDED.kind
         RETURNING created_at`, [owner, id, node.kind, name]);
      if (!saved.rows.length) throw new Error('Athena source entity kind conflicts with canonical identity');
      await client.query(
        `INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at) VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(owner,namespace,source_key) DO UPDATE SET observed_at=EXCLUDED.observed_at`,
        [owner, namespace, key, id, captured]);
      const observationId = inventoryId([owner, namespace, key, 'metadata']);
      wanted.set(observationId, { id: observationId, entity_id: id, target_id: null, predicate: 'source_metadata',
        kind: 'fact', source_key: key, observed_at: node.latest_at,
        value: { category: node.category, evidence_class: node.evidence_class || 'observed',
          derivation_status: ['derived', 'inferred'].includes(node.evidence_class) ? 'deterministic' : 'stored', canonical_source: namespace, namespace,
          pipeline_version: 1, method: node.method || 'explicit_source_metadata_v1',
          first_seen: new Date(saved.rows[0].created_at).toISOString(),
          support_count: node.support_count ?? null, support_threshold: node.support_threshold ?? null,
          task_id: node.task_id || null, details: node.details || null,
          source_fingerprint: fingerprint(node), visibility: 'private', sync_owner: namespace,
          first_at: node.first_at || null, latest_at: node.latest_at || null,
          conversation_id: node.conversation_id || null,
          ...(node.communication_source_id ? { communication_source_id: node.communication_source_id,
            identity: node.identity || null } : {}) } });
    }
    for (const edge of graph.edges) {
      const subject = ids.get(edge.from), target = ids.get(edge.to);
      if (!subject || !target) throw new Error('Athena source relationship endpoint absent');
      const id = inventoryId([owner, namespace, edge.from, edge.predicate, edge.to]);
      wanted.set(id, { id, entity_id: subject, target_id: target, predicate: edge.predicate, kind: 'relationship',
        source_key: `relation:${id}`, observed_at: edge.observed_at,
        value: { evidence_class: edge.evidence_class || 'observed',
          derivation_status: ['derived', 'inferred'].includes(edge.evidence_class) ? 'deterministic' : 'stored', pipeline_version: 1,
          conversation_id: edge.conversation_id || null, task_id: edge.task_id || null,
          method: edge.method || 'explicit_source_relationship_v1',
          canonical_source: namespace, source_fingerprint: fingerprint(edge),
          ...(edge.message_count === undefined ? {} : { retained_message_count: edge.message_count,
            first_at: edge.first_at || null, latest_at: edge.latest_at || null, identity_status: edge.identity_status || null,
            provider_retention_unknown_count: edge.unknown_retention_count ?? null }) } });
    }
    for (const predicate of new Set(graph.edges.map(edge => edge.predicate))) await client.query(
      `INSERT INTO keeper.relationship_types(key,description,domain_concepts,range_concepts)
       VALUES($1,$2,$3,$3) ON CONFLICT DO NOTHING`,
      [predicate, 'Explicit source metadata association; not authority, execution, causality or inferred identity.', KINDS]);
    const previous = (await client.query(
      `SELECT o.*,r.value,r.status,r.valid_from,r.valid_until,r.source_key FROM keeper.observations o JOIN keeper.revisions r
       ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
       WHERE o.owner=$1 AND r.source_system=$2
         AND ($3::boolean OR o.id=ANY($4::uuid[]) OR r.value->>'conversation_id'=ANY($5::text[])
           OR r.value->>'task_id'=ANY($5::text[]) OR r.value->>'category'=ANY($6::text[])
           OR EXISTS (SELECT 1 FROM keeper.identities affected WHERE affected.owner=o.owner AND affected.namespace=$2
             AND affected.entity_id IN (o.entity_id,o.target_id) AND affected.source_key=ANY($7::text[])))`,
      [owner, namespace, graph.complete !== false, [...wanted.keys()], graph.replace_groups || [], graph.replace_categories || [],
        source === 'communications' ? [...(graph.replace_groups || []).map(id => `conversation:${id}`), ...(graph.retire_keys || [])] : []])).rows;
    const current = new Map(previous.map(row => [row.id, row]));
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
    const classes = (await client.query(
      `SELECT o.kind,r.value->>'category' AS category,count(*)::int AS total FROM keeper.observations o JOIN keeper.revisions r
       ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
       WHERE o.owner=$1 AND (o.predicate='source_metadata' OR o.kind='relationship') AND r.source_system=$2 AND r.status='asserted'
       GROUP BY o.kind,r.value->>'category'`, [owner, namespace])).rows;
    const count = category => classes.find(row => row.category === category)?.total || 0;
    const result = { source_system: namespace, captured_at: captured, status: 'current',
      entities: classes.filter(row => row.kind === 'fact').reduce((sum, row) => sum + row.total, 0),
      relationships: classes.filter(row => row.kind === 'relationship').reduce((sum, row) => sum + row.total, 0),
      batch: { entities: graph.nodes.length, relationships: wanted.size - graph.nodes.length }, changed_observations: changed,
      coverage: graph.coverage || [], identity_reconciliation: graph.identity_reconciliation || null, discovery: { pipeline_version: 1,
        counts: { concepts: classes.filter(row => row.kind === 'fact' && !['pattern', 'episode', 'process', 'event'].includes(row.category)).reduce((sum, row) => sum + row.total, 0),
          patterns: count('pattern'), events: count('event'), episodes: count('episode'), processes: count('process') },
        checkpoint: graph.checkpoint || { cursor: null, processed: graph.nodes.length, coverage: 'complete' },
        semantic: { status: 'not_requested' }, unresolved_candidates: count('process') } };
    await client.query(
      'INSERT INTO keeper.operations(owner,idempotency_key,fingerprint,result) VALUES($1,$2,$3,$4::jsonb)',
      [owner, `${namespace}:${randomUUID()}`, fingerprint(graph), JSON.stringify(result)]);
    trace.commitStart();
    await client.query('COMMIT');
    trace.committed();
    return result;
  } catch (error) {
    trace.failed(error);
    await client.query('ROLLBACK');
    trace.emit('transaction_rollback');
    throw error;
  } finally { trace.finalize(); client.release(); }
}

function createKeeperAthenaEnrichment({ pool, readConfiguration, readDiscoverySettings = () => ({}),
  communicationOwner, isInteractiveBusy = async () => false, onError, onDiagnostic }) {
  if (typeof onError !== 'function') throw new TypeError('Athena enrichment requires an error reporter');
  async function checkpoint(owner, source, status) {
    const result = { source_system: PREFIX + source, status, captured_at: new Date().toISOString(),
      previous_projection_preserved: true };
    await pool.query('INSERT INTO keeper.owners(owner) VALUES($1) ON CONFLICT DO NOTHING', [owner]);
    await pool.query('INSERT INTO keeper.operations(owner,idempotency_key,fingerprint,result) VALUES($1,$2,$3,$4::jsonb)',
      [owner, `${PREFIX}${source}:${randomUUID()}`, fingerprint(result), JSON.stringify(result)]);
    return result;
  }
  return async owner => {
    const settings = knowledgeDiscoverySettings(await readDiscoverySettings());
    const results = [];
    async function readPage(source, read) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query("SET LOCAL statement_timeout='15s'");
        const saved = (await client.query(
          `SELECT result#>'{discovery,checkpoint}' AS checkpoint FROM keeper.operations
           WHERE owner=$1 AND result->>'source_system'=$2 AND result->>'status'='current'
           ORDER BY recorded_at DESC,idempotency_key DESC LIMIT 1`, [owner, PREFIX + source])).rows[0]?.checkpoint || {};
        const settingsFingerprint = fingerprint({ pipeline_version: 2, minSupport: settings.minSupport });
        const prior = saved.settings_fingerprint === settingsFingerprint ? saved : {};
        const result = await read(client, { ...settings, ...prior });
        if (result?.checkpoint) result.checkpoint.settings_fingerprint = settingsFingerprint;
        await client.query('COMMIT');
        return result;
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    }
    for (const [source, read] of [
      ['configuration', async () => configurationGraph(await readConfiguration())],
      ['communications', async () => {
        if (!communicationOwner) return null;
        await retireLegacyParticipation(pool, owner, settings.batchSize, onDiagnostic);
        const identities = await reconcileCommunicationIdentities(pool, owner, communicationOwner, settings.batchSize, onDiagnostic);
        const graph = await readPage('communications', (client, progress) => communicationGraph(client, communicationOwner, { ...progress, keeperOwner: owner }));
        if (graph) graph.identity_reconciliation = identities;
        return graph;
      }],
      ['events', async () => readPage('events', (client, progress) => eventGraph(client, owner, progress))],
    ]) {
      try {
        if (!settings.enabled || !settings.sources[source]) {
          results.push(await checkpoint(owner, source, 'disabled'));
          continue;
        }
        const graph = await read();
        results.push(graph ? await reconcileSource(pool, owner, source, graph, onDiagnostic)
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
    if (settings.enabled) {
      try {
        if (!await isInteractiveBusy()) await consolidateRecentContent(pool, owner, communicationOwner || 'communication:deployment', settings.minSupport, onDiagnostic);
      }
      catch (error) {
        onError(error, { source: 'consolidation' });
        await checkpoint(owner, 'consolidation', 'failed');
      }
    }
    return results;
  };
}

module.exports = { configurationGraph, communicationGraph, eventGraph, reconcileSource, createKeeperAthenaEnrichment,
  reconcileCommunicationIdentities, retireLegacyParticipation };
