'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { graphVisibility } = require('../../lib/keeperGraphVisibility');
const { createCommunicationCorpusRepository } = require('../../lib/communicationCorpusRepository');

async function insertMetadata(client, owner, nodes) {
  await client.query('INSERT INTO keeper.owners(owner) VALUES($1)', [owner]);
  const records = nodes.map(node => ({ id: randomUUID(), ...node }));
  await client.query(`INSERT INTO keeper.entities(owner,id,kind,name)
    SELECT $1,id,'concept','Visibility fixture' FROM jsonb_to_recordset($2::jsonb) AS node(id uuid)`, [owner, JSON.stringify(records)]);
  await client.query(`INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,revision)
    SELECT owner,id,id,'source_metadata','fact',1 FROM keeper.entities WHERE owner=$1`, [owner]);
  await client.query(`INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,source_system,source_key,observed_at,valid_from)
    SELECT $1,(node->>'id')::uuid,1,node,'asserted','athena:communications',node->>'key',now(),now()
    FROM jsonb_array_elements($2::jsonb) node`, [owner, JSON.stringify(records)]);
  return Object.fromEntries(records.map(row => [row.key, row.id]));
}

async function semanticControls(client) {
  const owner = 'visibility-semantics-' + randomUUID();
  const source = randomUUID(), otherSource = randomUUID(), foreignSource = randomUUID();
  const conversation = randomUUID(), otherConversation = randomUUID(), foreignConversation = randomUUID();
  await client.query(`INSERT INTO communication_sources(id,owner,account_id,source_type,provider,label,implementation,enabled,connected)
    SELECT id,owner,id::text,'whatsapp','fixture','Same display name','fixture',false,true
    FROM (VALUES ($1::uuid,'communication:deployment'),($2::uuid,'communication:deployment'),($3::uuid,$4::text)) fixture(id,owner)`,
  [source, otherSource, foreignSource, owner]);
  await client.query(`INSERT INTO communication_conversations(id,owner,source_id,external_id)
    SELECT id,owner,source_id,id::text FROM
    (VALUES ($1::uuid,'communication:deployment',$2::uuid),($3::uuid,'communication:deployment',$2::uuid),
      ($4::uuid,$5::text,$6::uuid)) fixture(id,owner,source_id)`,
  [conversation, source, otherConversation, foreignConversation, owner, foreignSource]);
  const messages = (await client.query(`INSERT INTO communication_messages
    (id,owner,source_id,conversation_id,external_id,direction,body,occurred_at,content_hash,expires_at,disappearing,provenance)
    SELECT gen_random_uuid(),'communication:deployment',$1,
      CASE WHEN i<=3 THEN $2::uuid ELSE $3::uuid END,'semantic-'||i,'received','',now(),'fixture',NULL,NULL,'{}'
    FROM generate_series(1,5) i RETURNING id,conversation_id`, [source, conversation, otherConversation])).rows;
  await client.query(`WITH inserted AS (
    INSERT INTO communication_messages
      (id,owner,source_id,conversation_id,external_id,direction,body,occurred_at,content_hash,expires_at,disappearing,provenance)
    SELECT gen_random_uuid(),$1,$2,$3,'foreign-'||i,'received','',now(),'fixture',NULL,NULL,'{}'
    FROM generate_series(1,3) i RETURNING id,owner
  ) INSERT INTO communication_participants(owner,message_id,role,identity)
    SELECT owner,id,'sender','visibility-address' FROM inserted`, [owner, foreignSource, foreignConversation]);
  await client.query(`INSERT INTO communication_participants(owner,message_id,role,identity,display_name)
    SELECT 'communication:deployment',id,role,'visibility-address','Same display name'
    FROM unnest($1::uuid[]) id CROSS JOIN (VALUES ('sender'),('recipient')) roles(role)`, [messages.map(row => row.id)]);
  const base = { communication_source_id: source, conversation_id: conversation, identity: 'visibility-address' };
  const ids = await insertMetadata(client, owner, [
    { key: 'channel', ...base, category: 'messaging_channel' },
    { key: 'conversation', ...base, category: 'conversation' },
    { key: 'address', communication_source_id: source, identity: base.identity, category: 'communication_address' },
    { key: 'pattern', ...base, category: 'pattern' },
    { key: 'threshold-four', ...base, category: 'pattern', support_threshold: 4 },
    { key: 'threshold-twenty', ...base, category: 'pattern', support_threshold: 20 },
    { key: 'other-conversation', ...base, category: 'pattern', conversation_id: otherConversation },
    { key: 'same-name-not-identity', ...base, category: 'pattern', identity: 'Same display name' },
    { key: 'wrong-source', ...base, category: 'pattern', communication_source_id: otherSource },
    { key: 'foreign-owner', ...base, category: 'pattern', communication_source_id: foreignSource, conversation_id: foreignConversation },
    { key: 'invalid-conversation', ...base, category: 'pattern', conversation_id: 'not-a-uuid' },
    { key: 'invalid-source', ...base, category: 'pattern', communication_source_id: 'not-a-uuid' },
    { key: 'address-conversation-fallback', ...base, category: 'communication_address', identity: 'absent' },
    { key: 'zero-support', ...base, category: 'pattern', identity: 'absent', support_threshold: 0 },
  ]);
  const normal = ['channel', 'conversation', 'address', 'pattern', 'address-conversation-fallback', 'zero-support'];
  const scopedKeys = ['channel', 'pattern', 'threshold-four', 'wrong-source', 'foreign-owner'];
  const scope = { entityIds: scopedKeys.map(key => ids[key]), observationIds: [] };
  async function expect(keys, reason) {
    assert.deepEqual((await graphVisibility(client, owner)).sort(), keys.map(key => ids[key]).sort(), reason);
    assert.deepEqual((await graphVisibility(client, owner, scope)).sort(),
      keys.filter(key => scopedKeys.includes(key)).map(key => ids[key]).sort(), `scoped: ${reason}`);
  }
  await expect(normal, 'exact corpus owner differs from Keeper owner; duplicate participant roles never inflate support');
  assert.deepEqual(await graphVisibility(client, owner + '-other'), [], 'Keeper observations remain exact-owner scoped');
  const proof = messages.find(row => row.conversation_id === conversation).id;
  for (const [withdraw, restore, reason] of [
    ["deleted=true", "deleted=false", 'deleted message'],
    ["expires_at=statement_timestamp()-interval '1 second'", 'expires_at=NULL', 'expired message'],
  ]) {
    await client.query(`UPDATE communication_messages SET ${withdraw} WHERE id=$1`, [proof]);
    await expect(normal.filter(key => key !== 'pattern'), `${reason} immediately withdraws threshold support`);
    await client.query(`UPDATE communication_messages SET ${restore} WHERE id=$1`, [proof]);
    await expect(normal, 'restoring retained support restores visibility without reconciliation');
  }
  await client.query(`DELETE FROM communication_participants WHERE message_id=$1`, [proof]);
  await expect(normal.filter(key => key !== 'pattern'), 'exact participant identity is required for every distinct proof');
  await client.query(`INSERT INTO communication_participants(owner,message_id,role,identity)
    VALUES('communication:deployment',$1,'sender','visibility-address')`, [proof]);
  for (const [withdraw, restore] of [
    ['deleted=true', 'deleted=false'],
    ["expires_at=statement_timestamp()-interval '1 second'", 'expires_at=NULL'],
  ]) {
    await client.query(`UPDATE communication_conversations SET ${withdraw} WHERE id=$1`, [conversation]);
    await expect(['channel', 'address'], 'deleted/expired conversation hides all of its evidence, while another retained thread supports the address');
    await client.query(`UPDATE communication_conversations SET ${restore} WHERE id=$1`, [conversation]);
  }
  await client.query('UPDATE communication_messages SET deleted=true WHERE source_id=$1', [source]);
  await expect(['channel'], 'same identity in the large different source cannot authorize this address or a zero-threshold empty conversation');
  await client.query('UPDATE communication_messages SET deleted=false WHERE source_id=$1', [source]);
  await client.query('UPDATE communication_sources SET connected=false WHERE id=$1', [source]);
  await expect([], 'disconnection immediately withdraws even channel evidence');
  await client.query('UPDATE communication_sources SET connected=true WHERE id=$1', [source]);
  await expect(normal, 'paused acquisition is not revoked read authority');
  await client.query('DELETE FROM communication_sources WHERE id=$1', [source]);
  await expect([], 'source deletion does not leave canonical evidence readable');
}

async function runKeeperVisibilityControls(pool) {
  await createCommunicationCorpusRepository(pool).ensureSchema();
  const client = await pool.connect();
  const owner = 'visibility-' + randomUUID(), source = randomUUID();
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO communication_sources(id,owner,account_id,source_type,provider,label,implementation,enabled,connected)
      VALUES($1::uuid,'communication:deployment',($1::uuid)::text,'whatsapp','fixture','Visibility fixture','fixture',false,true)`, [source]);
    const conversations = (await client.query(`INSERT INTO communication_conversations(id,owner,source_id,external_id,title)
      SELECT gen_random_uuid(),'communication:deployment',$1,'visibility-'||i,'Visibility fixture'
      FROM generate_series(1,118) i RETURNING id`, [source])).rows.map(row => row.id);
    await client.query('ANALYZE communication_sources; ANALYZE communication_conversations');
    await client.query(`INSERT INTO communication_messages
      (id,owner,source_id,conversation_id,external_id,direction,body,occurred_at,content_hash,expires_at,disappearing,provenance)
      SELECT gen_random_uuid(),'communication:deployment',$1,($2::uuid[])[1+(i-1)%118],
        'visibility-'||i,'received','',now(),'fixture',NULL,NULL,'{}'
      FROM generate_series(1,166000) i`, [source, conversations]);
    await client.query('ANALYZE communication_messages');
    await client.query(`INSERT INTO communication_participants(owner,message_id,role,identity)
      SELECT owner,id,'sender','visibility-address' FROM communication_messages WHERE source_id=$1`, [source]);
    const nodes = [
      { key: 'channel', category: 'messaging_channel', communication_source_id: source },
      { key: 'address', category: 'communication_address',
        communication_source_id: source, identity: 'visibility-address' },
      ...conversations.map(id => ({ key: id, category: 'pattern',
        communication_source_id: source, conversation_id: id, identity: 'visibility-address', support_threshold: 3 })),
    ];
    await insertMetadata(client, owner, nodes);
    await client.query('ANALYZE communication_messages; ANALYZE communication_conversations; ANALYZE communication_participants; ANALYZE keeper.observations; ANALYZE keeper.revisions');
    await client.query("SET LOCAL statement_timeout='5s'");
    console.log('Keeper visibility fixture: retained corpus ready; measuring current guard.');
    const start = performance.now();
    const visible = await graphVisibility(client, owner);
    const elapsed = performance.now() - start;
    assert.equal(visible.length, 120, 'paused connected acquisition and unknown retention retain all exact-source proofs');
    assert(elapsed < 5000, `166000 retained messages / 118 patterns exceeded the unchanged five-second budget: ${elapsed.toFixed(0)}ms`);
    console.log(`Keeper visibility fixture: 166000 retained messages / 118 patterns in ${elapsed.toFixed(0)}ms (five-second budget).`);
    const scopedStart = performance.now();
    const scoped = await graphVisibility(client, owner, { entityIds: [visible.at(-1)], observationIds: [] });
    const scopedElapsed = performance.now() - scopedStart;
    assert.deepEqual(scoped, [visible.at(-1)], 'one candidate retains the same live visibility');
    console.log(`Keeper scoped visibility: ${scoped.length} of ${visible.length} metadata results in ${scopedElapsed.toFixed(0)}ms.`);
    const explain = async scope => {
      let plan;
      const instrumented = { query: async (sql, params) => {
        if (sql.startsWith('SELECT o.entity_id FROM keeper.observations')) {
          plan = (await client.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, params)).rows[0]['QUERY PLAN'][0].Plan;
        }
        return client.query(sql, params);
      } };
      await graphVisibility(instrumented, owner, scope);
      return plan;
    };
    const fullPlan = await explain();
    const scopedPlan = await explain({ entityIds: [visible.at(-1)], observationIds: [] });
    const supportLoops = plan => {
      if (plan['Subplan Name'] === 'SubPlan 1' && plan['Node Type'] === 'Aggregate') return plan['Actual Loops'];
      for (const child of plan.Plans || []) {
        const found = supportLoops(child);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    const fullLoops = supportLoops(fullPlan), scopedLoops = supportLoops(scopedPlan);
    assert.equal(fullLoops, 118, 'control must execute each pattern support check');
    assert.equal(scopedLoops, 1, 'scoped query executes only the candidate support check');
    console.log(`Keeper visibility executor: ${fullLoops} versus ${scopedLoops} pattern support checks.`);
    await semanticControls(client);
    console.log('Keeper visibility semantics: exact source/owner/conversation/identity, distinct support, withdrawal/restoration and paused acquisition passed.');
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

module.exports = { runKeeperVisibilityControls };
