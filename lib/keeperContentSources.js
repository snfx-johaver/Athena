'use strict';

const { createCommunicationCorpusRepository } = require('./communicationCorpusRepository');
const { inventoryId } = require('./keeperInventory');
const { fingerprint } = require('./keeperKnowledge');

const CONTENT_SOURCE = 'athena:content';

function contribution(content, source) {
  let value = String(content || '').replace(/\r\n/g, '\n');
  if (source === 'email') {
    value = value.split(/^\s*(?:On .{1,200}wrote:|_{5,}|-{2,}\s*(?:Original Message|Forwarded message)|From:\s|Van:\s|Op .{1,200}schreef)/im)[0];
    value = value.split(/^\s*(?:--\s*$|Sent from my |Verzonden vanaf |Disclaimer\b|Confidentiality notice\b)/im)[0];
    value = value.split('\n').filter(line => !/^\s*>/.test(line)).join('\n');
  }
  value = value.trim();
  let bytes = 0, bounded = '';
  for (const character of value) {
    bytes += Buffer.byteLength(character);
    if (bytes > 3000) break;
    bounded += character;
  }
  return bounded;
}

function potentialKnowledge(content) {
  if (content.length < 45 || /^(?:https?:\/\/\S+|\W+)$/.test(content)) return false;
  return /\b(?:decid\w*|beslo\w*|commit\w*|afgesproken|deliver\w*|oplever\w*|deadline|prefer\w*|voorkeur|project|launch|cancel\w*|geannuleerd|complete\w*|voltooid|deploy\w*|verif\w*|uses|gebruikt|depends on|located in|verplaatst|changed|gewijzigd|process|proces|episode|goal|doel)\b/i.test(content);
}

// Server-owned adapters only. Every use, including graph reads, rechecks canonical
// authority/retention. Content is never copied into the work queue or AGE.
async function contentSourceSql(client) {
  const present = (await client.query(`SELECT
    to_regclass('public.communication_sources') IS NOT NULL AS communications,
    to_regclass('public.knowledge_documents') IS NOT NULL AS documents,
    to_regclass('public.frost_chat_messages') IS NOT NULL AS chats,
    to_regclass('public.instance_settings') IS NOT NULL AS settings`)).rows[0];
  const sources = [];
  if (present.communications) sources.push(`
    SELECT s.source_type::text AS source,m.id AS record_id,
      md5(jsonb_build_array(m.content_hash,m.body,m.subject,m.sender,m.metadata,
        (SELECT jsonb_agg(jsonb_build_array(p.role,p.identity,p.entity_id) ORDER BY p.role,p.identity)
          FROM communication_participants p WHERE p.owner=m.owner AND p.message_id=m.id),
        (SELECT md5(string_agg(jsonb_build_array(contact.id,contact.content_hash,contact.subject,contact.metadata,
          (SELECT jsonb_agg(jsonb_build_array(cp.role,cp.identity,cp.entity_id) ORDER BY cp.role,cp.identity)
            FROM communication_participants cp WHERE cp.owner=contact.owner AND cp.message_id=contact.id))::text,','
            ORDER BY contact.id))
          FROM communication_messages contact JOIN communication_sources cs ON cs.owner=contact.owner AND cs.id=contact.source_id
          WHERE contact.owner=$2 AND cs.source_type='contacts' AND cs.connected AND NOT contact.deleted
            AND coalesce(cs.config->>'trust_domain','private')='private'
            AND coalesce(contact.metadata->>'trust_domain','private')='private'
            AND coalesce(contact.metadata->>'synthetic','false')<>'true'
            AND coalesce(contact.metadata->>'knowledge_discovery_excluded','false')<>'true'
            AND (contact.expires_at IS NULL OR contact.expires_at>statement_timestamp())))::text) AS source_version,
      m.occurred_at AS source_at,m.synced_at AS updated_at,m.body AS content,m.subject::text AS title,
      'attributed'::text AS evidence_class,m.conversation_id::text AS conversation_id,
      m.source_id::text AS source_id,m.owner::text AS source_owner
    FROM communication_messages m JOIN communication_sources s ON s.owner=m.owner AND s.id=m.source_id
    WHERE m.owner=$2 AND s.connected AND s.source_type IN ('whatsapp','signal','email','calendar')
      AND coalesce(s.config->>'trust_domain','private')='private'
      AND coalesce(m.metadata->>'trust_domain','private')='private'
      AND coalesce(m.metadata->>'synthetic','false')<>'true'
      AND coalesce(m.metadata->>'knowledge_discovery_excluded','false')<>'true'
      AND NOT m.deleted AND (m.expires_at IS NULL OR m.expires_at>statement_timestamp())
      AND (m.conversation_id IS NULL OR EXISTS (SELECT 1 FROM communication_conversations c
        WHERE c.owner=m.owner AND c.source_id=m.source_id AND c.id=m.conversation_id
          AND NOT c.deleted AND (c.expires_at IS NULL OR c.expires_at>statement_timestamp())))`);
  if (present.documents) sources.push(`
    SELECT 'document',d.id,md5(jsonb_build_array(d.content,d.title,d.source_hash,d.metadata)::text),
      coalesce(d.source_updated_at,d.updated_at),d.updated_at,d.content,d.title::text,
      'documented',NULL::text,d.source_system::text,'private'::text
    FROM knowledge_documents d WHERE d.source_system='openclaw' AND d.trust_domain='private'
      AND coalesce(d.metadata->>'lifecycle','active')='active'
      AND coalesce(d.metadata->>'discovery','enabled')<>'excluded'
      AND coalesce(d.metadata->>'synthetic','false')<>'true'`);
  if (present.chats && present.settings) sources.push(`
    SELECT 'frost',m.id,md5(jsonb_build_array(m.content,m.role,m.metadata,b.value#>>'{contentChatBinding,revision}')::text),
      m.created_at,m.created_at,m.content,c.title::text,
      CASE WHEN m.role='user' THEN 'user_stated' ELSE 'assistant_proposal' END,
      c.id::text,'openclaw'::text,m.owner::text
    FROM frost_chat_messages m JOIN frost_chat_conversations c ON c.owner=m.owner AND c.id=m.conversation_id
    JOIN instance_settings b ON b.scope='system' AND b.setting_key='architecture'
      AND b.value#>>'{contentChatBinding,version}'='1' AND b.value#>>'{contentChatBinding,enabled}'='true'
      AND b.value#>>'{contentChatBinding,owner}'=m.owner
    WHERE c.provider='openclaw' AND coalesce(m.metadata->>'trust_domain','private')='private'
      AND coalesce(m.metadata->>'synthetic','false')<>'true'
      AND coalesce(m.metadata->>'knowledge_discovery_excluded','false')<>'true'`);
  sources.push(`
    SELECT 'keeper',o.id,md5(jsonb_build_array(o.revision,r.value)::text),
      r.observed_at,r.recorded_at,r.value::text,e.name::text,'remembered',NULL::text,r.source_system,$1::text
    FROM keeper.observations o JOIN keeper.revisions r
      ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
    JOIN keeper.entities e ON e.owner=o.owner AND e.id=o.entity_id
    WHERE o.owner=$1 AND $2::text IS NOT NULL AND o.kind='fact' AND r.status='asserted'
      AND r.source_system NOT LIKE 'athena:%' AND r.source_system<>'openclaw-knowledge'
      AND r.valid_from<=statement_timestamp() AND (r.valid_until IS NULL OR r.valid_until>statement_timestamp())
      AND coalesce(r.value->>'trust_domain','private')='private'`);
  return `SELECT * FROM (${sources.join('\nUNION ALL\n')}) AS admitted(
    source,record_id,source_version,source_at,updated_at,content,title,evidence_class,conversation_id,source_id,source_owner)`;
}

async function liveContent(client, owner, communicationOwner, where = 'true', args = []) {
  return (await client.query(`WITH evidence AS (${await contentSourceSql(client)})
    SELECT * FROM evidence WHERE ${where}`, [owner, communicationOwner, ...args])).rows;
}

async function resolvedPeople(client, owner, corpusOwner, participants) {
  const repository = createCommunicationCorpusRepository(client, { ready: true });
  if (participants.some(participant => !participant.contactMatch)) {
    await repository.matchContacts(corpusOwner, [{ participants }], { privateOnly: true });
  }
  const people = [];
  for (const p of participants) {
    const contact = p.contactMatch?.status === 'MATCHED' ? p.contactMatch.contacts[0] : null;
    const links = [...new Set([p.entity_id, contact?.entityId].filter(Boolean))];
    if (links.length > 1 || p.contactMatch?.status === 'AMBIGUOUS' && !links.length) continue;
    const canonical = links.length ? (await client.query(
      "SELECT id,name FROM keeper.entities WHERE owner=$1 AND id=$2 AND kind='person'", [owner, links[0]])).rows[0] : null;
    if (links.length && !canonical || !canonical && !contact) continue;
    const contactKey = contact && `contact:${contact.recordId}`;
    const mapping = contactKey && (await client.query(
      `SELECT e.id,e.name FROM keeper.identities i JOIN keeper.entities e ON e.owner=i.owner AND e.id=i.entity_id
       WHERE i.owner=$1 AND i.namespace='athena:communications' AND i.source_key=$2 AND e.kind='person'`,
      [owner, contactKey])).rows[0];
    if (canonical && mapping && canonical.id !== mapping.id) continue;
    const id = canonical?.id || mapping?.id || inventoryId([owner, 'athena:communications', contactKey]);
    // Contact-backed identities are the same ones used by metadata discovery.
    if (!canonical && !mapping) {
      await client.query(`INSERT INTO keeper.entities(owner,id,kind,name) VALUES($1,$2,'person',$3) ON CONFLICT DO NOTHING`,
        [owner, id, contact.name.slice(0, 300)]);
      await client.query(`INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at)
        VALUES($1,'athena:communications',$2,$3,now()) ON CONFLICT DO NOTHING`, [owner, `contact:${contact.recordId}`, id]);
    }
    people.push({ id, name: canonical?.name || mapping?.name || contact.name, kind: 'person',
      role: p.role, identity_hash: fingerprint(p.identity), basis: canonical ? 'explicit_identity_link' : 'exact-international-phone' });
  }
  return [...new Map(people.map(person => [person.id + ':' + person.role, person])).values()];
}

async function contentVisibility(client, owner, communicationOwner = 'communication:deployment', scope) {
  const present = (await client.query("SELECT to_regclass('keeper.content_candidates') IS NOT NULL AS present")).rows[0].present;
  if (!present) return [];
  const sql = await contentSourceSql(client);
  return (await client.query(`WITH evidence AS NOT MATERIALIZED (${sql}), supported AS (
    SELECT c.id,c.claim_key FROM keeper.content_candidates c WHERE c.owner=$1 AND c.promoted
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(c.evidence) ref
        WHERE NOT EXISTS (SELECT 1 FROM evidence e WHERE e.source=ref->>'source'
          AND e.record_id=(ref->>'record_id')::uuid AND e.source_version=ref->>'source_version'))
  ) SELECT DISTINCT unnest(ARRAY[o.entity_id,o.id]) AS entity_id FROM keeper.observations o JOIN keeper.revisions r
    ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
    WHERE o.owner=$1 AND r.source_system='athena:content' AND r.status='asserted'
      ${scope ? 'AND (o.entity_id=ANY($3::uuid[]) OR o.id=ANY($4::uuid[]))' : ''}
      AND EXISTS (SELECT 1 FROM supported s WHERE s.claim_key=r.value->>'claim_key')
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r.value->'provenance') ref
        WHERE NOT EXISTS (SELECT 1 FROM evidence e WHERE e.source=ref->>'source'
          AND e.record_id=(ref->>'record_id')::uuid AND e.source_version=ref->>'source_version'))`,
  scope ? [owner, communicationOwner, scope.entityIds, scope.observationIds] : [owner, communicationOwner])).rows.map(row => row.entity_id);
}

module.exports = { CONTENT_SOURCE, contribution, potentialKnowledge, contentSourceSql, liveContent, resolvedPeople, contentVisibility };
