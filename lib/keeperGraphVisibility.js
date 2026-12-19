'use strict';

const { contentVisibility } = require('./keeperContentSources');

async function graphVisibility(client, owner, scope) {
  const entityFilter = scope ? ' AND o.entity_id=ANY($2::uuid[])' : '';
  const params = scope ? [owner, scope.entityIds] : [owner];
  const present = await client.query("SELECT to_regclass('public.communication_sources') AS present");
  const allowed = [];
  if (present.rows[0].present) {
    const result = await client.query(
    `SELECT o.entity_id FROM keeper.observations o JOIN keeper.revisions r
       ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
     WHERE o.owner=$1 AND o.predicate='source_metadata' AND r.source_system='athena:communications'
       AND r.status='asserted'${entityFilter}
       AND EXISTS (
         SELECT 1 FROM communication_sources s WHERE s.owner='communication:deployment'
           AND s.id::text=r.value->>'communication_source_id' AND s.connected
           AND (
             r.value->>'category'='messaging_channel'
             OR EXISTS (
               SELECT 1 FROM communication_conversations c
               WHERE c.owner=s.owner AND c.source_id=s.id AND c.id::text=r.value->>'conversation_id'
                 AND NOT c.deleted AND (c.expires_at IS NULL OR c.expires_at>statement_timestamp())
                 AND EXISTS (
                   SELECT 1 FROM communication_messages m
                   WHERE m.owner=s.owner AND m.source_id=s.id AND m.conversation_id=c.id AND NOT m.deleted
                     AND (m.expires_at IS NULL OR m.expires_at>statement_timestamp())
                 )
                 AND (r.value->>'category'<>'pattern' OR (
                   SELECT count(*) FROM (
                     SELECT 1 FROM communication_messages proof
                     WHERE proof.owner=s.owner AND proof.source_id=s.id AND proof.conversation_id=c.id AND NOT proof.deleted
                       AND (proof.expires_at IS NULL OR proof.expires_at>statement_timestamp())
                       AND EXISTS (
                         SELECT 1 FROM communication_participants participant
                         WHERE participant.owner=proof.owner AND participant.message_id=proof.id
                           AND participant.identity=r.value->>'identity'
                       )
                     LIMIT greatest(coalesce((r.value->>'support_threshold')::int,3),0)
                   ) support
                 )>=coalesce((r.value->>'support_threshold')::int,3))
             )
             OR (r.value->>'category' IN ('communication_address','person') AND EXISTS (
               SELECT 1 FROM communication_participants p
               JOIN communication_messages m ON m.owner=p.owner AND m.id=p.message_id
               JOIN communication_conversations c ON c.owner=m.owner AND c.id=m.conversation_id AND c.source_id=m.source_id
               WHERE p.owner=s.owner AND p.identity=r.value->>'identity' AND m.source_id=s.id
                 AND NOT m.deleted AND (m.expires_at IS NULL OR m.expires_at>statement_timestamp())
                 AND NOT c.deleted AND (c.expires_at IS NULL OR c.expires_at>statement_timestamp())
             ))
           )
       )`, params);
    allowed.push(...result.rows.map(row => row.entity_id));
  }
  const events = await client.query("SELECT to_regclass('public.frost_agent_events') AS present");
  if (events.rows[0].present) {
    const result = await client.query(
      `WITH episodes AS (
         SELECT o.entity_id,r.value->>'task_id' AS task_id,r.value#>>'{details,signature}' AS signature
         FROM keeper.observations o JOIN keeper.revisions r ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
         JOIN frost_agent_tasks t ON t.id::text=r.value->>'task_id' AND t.owner=o.owner AND t.sensitivity='private'
         WHERE o.owner=$1 AND o.predicate='source_metadata' AND r.source_system='athena:events' AND r.status='asserted'
           AND r.value->>'category'='episode'
           AND (SELECT count(*) FROM jsonb_array_elements(r.value#>'{details,stages}') stage
             JOIN frost_agent_events e ON e.id::text=stage->>'event_id' AND e.task_id=t.id
               AND e.event_type=stage->>'type' AND e.sensitivity='private')=3
       )
       SELECT o.entity_id FROM keeper.observations o JOIN keeper.revisions r
         ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
       WHERE o.owner=$1 AND o.predicate='source_metadata' AND r.source_system='athena:events' AND r.status='asserted'${entityFilter}
         AND (
           (r.value->>'category'='episode' AND o.entity_id IN (SELECT entity_id FROM episodes))
           OR (r.value->>'category'='event' AND EXISTS (
             SELECT 1 FROM frost_agent_tasks t JOIN frost_agent_events e ON e.task_id=t.id AND e.sensitivity='private'
             WHERE t.owner=o.owner AND t.sensitivity='private' AND t.id::text=r.value->>'task_id'
               AND e.id::text=r.value#>>'{details,event_id}' AND e.event_type=r.value#>>'{details,type}'
           ))
           OR (r.value->>'category'='process' AND (
             SELECT count(*) FROM episodes WHERE signature=r.value#>>'{details,signature}'
               AND task_id IN (SELECT jsonb_array_elements_text(r.value#>'{details,supporting_task_ids}'))
           )>=coalesce((r.value->>'support_threshold')::int,3))
         )`, params);
    allowed.push(...result.rows.map(row => row.entity_id));
  }
  allowed.push(...await contentVisibility(client, owner, undefined, scope));
  return allowed;
}

function visibleStatement(statement) {
  // Queries are server-owned templates. Apply the same retention/access guard to
  // every explicitly scoped vertex, including intermediate path vertices.
  const vertices = new Set([...statement.matchAll(/\(([a-z][a-z0-9]*):Entity\b/g)].map(match => match[1]));
  const relations = new Set([...statement.matchAll(/\[([a-z][a-z0-9]*):Relation\b/g)].map(match => match[1]));
  return statement.replace(/\b([a-z][a-z0-9]*)\.owner=\$owner/g, (match, alias) => vertices.has(alias)
    ? `${match} AND ((coalesce(${alias}.source_system,'')<>'athena:communications' AND coalesce(${alias}.source_system,'')<>'athena:events' AND coalesce(${alias}.source_system,'')<>'athena:content') OR ${alias}.entity_id IN $visibleCommunicationIds)`
    : relations.has(alias) ? `${match} AND (coalesce(${alias}.source_system,'')<>'athena:content' OR ${alias}.observation_id IN $visibleCommunicationIds)` : match);
}

function canonicalVisibility(entity, parameter) {
  return `(${entity} IS NULL OR NOT EXISTS (
    SELECT 1 FROM keeper.identities visibility_identity
    WHERE visibility_identity.owner=$1 AND visibility_identity.entity_id=${entity}
      AND visibility_identity.namespace IN ('athena:communications','athena:events','athena:content')
  ) OR ${entity}=ANY(${parameter}::uuid[]))`;
}

function canonicalObservationVisibility(parameter, history = false) {
  return `(r.source_system<>'athena:content' OR (o.id=ANY(${parameter}::uuid[])${history ? ' AND r.revision=o.revision' : ''}))`;
}

module.exports = { graphVisibility, visibleStatement, canonicalVisibility, canonicalObservationVisibility };
