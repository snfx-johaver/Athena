'use strict';

async function graphVisibility(client, owner) {
  const present = await client.query("SELECT to_regclass('public.communication_sources') AS present");
  if (!present.rows[0].present) return [];
  const result = await client.query(
    `SELECT o.entity_id FROM keeper.observations o JOIN keeper.revisions r
       ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
     WHERE o.owner=$1 AND o.predicate='source_metadata' AND r.source_system='athena:communications'
       AND r.status='asserted'
       AND EXISTS (
         SELECT 1 FROM communication_sources s WHERE s.owner='communication:deployment'
           AND s.id::text=r.value->>'communication_source_id' AND s.connected
           AND (
             r.value->>'category'='messaging_channel'
             OR EXISTS (
               SELECT 1 FROM communication_messages m
               JOIN communication_conversations c ON c.owner=m.owner AND c.id=m.conversation_id AND c.source_id=m.source_id
               WHERE m.owner=s.owner AND m.source_id=s.id AND NOT m.deleted
                 AND (m.expires_at IS NULL OR m.expires_at>statement_timestamp())
                 AND NOT c.deleted AND (c.expires_at IS NULL OR c.expires_at>statement_timestamp())
                 AND (
                   c.id::text=r.value->>'conversation_id'
                   OR (r.value->>'category'='communication_address' AND EXISTS (
                     SELECT 1 FROM communication_participants p WHERE p.owner=m.owner AND p.message_id=m.id
                       AND p.identity=r.value->>'identity'
                   ))
                 )
             )
           )
       )`, [owner]);
  return result.rows.map(row => row.entity_id);
}

function visibleStatement(statement) {
  // Queries are server-owned templates. Apply the same retention/access guard to
  // every explicitly scoped vertex, including intermediate path vertices.
  const vertices = new Set([...statement.matchAll(/\(([a-z][a-z0-9]*):Entity\b/g)].map(match => match[1]));
  return statement.replace(/\b([a-z][a-z0-9]*)\.owner=\$owner/g, (match, alias) => vertices.has(alias)
    ? `${match} AND (coalesce(${alias}.source_system,'')<>'athena:communications' OR ${alias}.entity_id IN $visibleCommunicationIds)`
    : match);
}

function canonicalVisibility(entity, parameter) {
  return `(${entity} IS NULL OR NOT EXISTS (
    SELECT 1 FROM keeper.identities visibility_identity
    WHERE visibility_identity.owner=$1 AND visibility_identity.entity_id=${entity}
      AND visibility_identity.namespace='athena:communications'
  ) OR ${entity}=ANY(${parameter}::uuid[]))`;
}

module.exports = { graphVisibility, visibleStatement, canonicalVisibility };
