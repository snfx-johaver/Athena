'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { createKeeperTurnProposals } = require('../lib/keeperTurnProposals');
const { createKeeperExtensions } = require('../lib/keeperExtensions');
const { createKeeperChatContext } = require('../lib/keeperChatContext');

async function main() {
  const db = new PGlite();
  const pool = { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  try {
    for (const file of ['003_keeper.sql', '014_keeper_turn_proposals.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', file), 'utf8'));
    }
    await db.exec(`CREATE TABLE admin_users(id uuid PRIMARY KEY,username text,credential_version integer,must_change_credentials boolean)`);
    await db.exec(`CREATE TABLE frost_agent_tasks(id uuid PRIMARY KEY,owner text,runtime_id text,status text,
      agent_id text,sensitivity text,repository_context jsonb)`);
    const user = randomUUID();
    const actor = { userId: 'admin:' + user, username: 'owner-fixture', credentialVersion: 1 };
    await db.query('INSERT INTO admin_users VALUES($1,$2,1,false)', [user, actor.username]);
    let principal = actor.userId;
    const proposals = createKeeperTurnProposals({ pool, ownerPrincipal: () => principal });
    const identity = { agentId: 'frost-mind', sessionKey: 'agent:frost-mind:fixture', runId: randomUUID() };
    const payload = { claim: 'The fixture project prefers blue.', confidence: 0.8 };
    const task = randomUUID();
    const context = { nativeAgent: { origin: 'openclaw-native-v1', agentId: 'frost-mind',
      sessionKey: identity.sessionKey, runId: identity.runId } };
    await assert.rejects(proposals.propose('private', identity, payload), { status: 403 });
    await db.query(`INSERT INTO frost_agent_tasks VALUES($1,$2,'openclaw','running','frost-mind','private',$3::jsonb)`,
      [task, actor.username, JSON.stringify(context)]);
    await assert.rejects(proposals.propose('private', { ...identity, runId: randomUUID() }, payload), { status: 403 });
    await assert.rejects(proposals.propose('private', { ...identity, sessionKey: 'agent:frost-mind:other' }, payload), { status: 403 });
    const receipt = await proposals.propose('private', identity, payload);
    assert.equal(receipt.created, true);
    assert.deepEqual(await proposals.propose('private', identity, payload), { id: receipt.id, created: false });
    const stored = (await db.query('SELECT * FROM keeper.turn_proposals')).rows;
    assert.equal(stored.length, 1);
    assert.equal(stored[0].source_agent, 'frost-mind');
    assert.equal(stored[0].source_session, identity.sessionKey);
    assert.equal(stored[0].source_turn, identity.runId);
    assert.equal(stored[0].claim, payload.claim);
    assert.equal(stored[0].confidence, payload.confidence);
    assert.ok(stored[0].created_at);
    for (const forbidden of [
      { ...identity, agentId: 'main' }, { ...identity, agentId: 'keeper' },
      { ...identity, sessionKey: 'agent:main:fixture' },
      { ...identity, kind: 'operator' }, { ...identity, runId: 'bad' },
    ]) await assert.rejects(proposals.propose('private', forbidden, payload));
    for (const invalid of [
      { ...payload, source_agent: 'frost-mind' }, { ...payload, message: 'extra text' },
      { ...payload, confidence: -0.1 }, { ...payload, confidence: 1.1 },
      { ...payload, confidence: NaN }, { ...payload, claim: 'password=fixture-secret-value' },
    ]) await assert.rejects(proposals.propose('private', identity, invalid));
    const canonical = await db.query(`SELECT
      (SELECT count(*)::int FROM keeper.observations) AS observations,
      (SELECT count(*)::int FROM keeper.revisions) AS revisions`);
    assert.deepEqual(canonical.rows[0], { observations: 0, revisions: 0 });
    assert.equal((await db.query('SELECT count(*)::int AS n FROM keeper.turn_proposals')).rows[0].n, 1);
    principal = '';
    await assert.rejects(proposals.listPending('private', actor), { status: 503 });
    principal = actor.userId;
    await assert.rejects(proposals.listPending('private', { ...actor, userId: 'admin:' + randomUUID() }), { status: 403 });
    await assert.rejects(proposals.review('private', { ...actor, credentialVersion: 0 }, receipt.id, 'approved'), { status: 403 });
    await db.query('UPDATE admin_users SET credential_version=2 WHERE id=$1', [user]);
    await assert.rejects(proposals.listPending('private', actor), { status: 403 });
    await db.query('UPDATE admin_users SET credential_version=1 WHERE id=$1', [user]);
    assert.equal((await proposals.listPending('private', actor)).length, 1);
    const approval = await proposals.review('private', actor, receipt.id, 'approved', 'The fixture project prefers green.');
    assert.equal(approval.observation_id, receipt.id);
    assert.deepEqual(await proposals.review('private', actor, receipt.id, 'approved', 'The fixture project prefers green.'), approval);
    await assert.rejects(proposals.review('private', actor, receipt.id, 'rejected'), { status: 409 });
    const fact = (await db.query('SELECT * FROM keeper.revisions WHERE observation_id=$1', [receipt.id])).rows[0];
    assert.equal(fact.value, 'The fixture project prefers green.');
    assert.equal(fact.source_system, 'owner-approved');
    const extensions = createKeeperExtensions(pool);
    const recall = createKeeperChatContext({
      search: async () => ({ engine: 'pgvector', retrieval: 'semantic', results: [] }),
      exactEntityFact: name => extensions.exactEntityFact('private', name),
    });
    const recalled = await recall('What do you remember about Owner-approved memory?');
    assert.match(recalled.answer, /fixture project prefers green/);
    const secondIdentity = { ...identity, runId: randomUUID() };
    await db.query('UPDATE frost_agent_tasks SET repository_context=$2::jsonb WHERE id=$1',
      [task, JSON.stringify({ nativeAgent: { ...context.nativeAgent, runId: secondIdentity.runId } })]);
    const rejected = await proposals.propose('private', secondIdentity, payload);
    await proposals.review('private', actor, rejected.id, 'rejected');
    assert.equal(await proposals.purgeRejected('private'), 0);
    await db.query("UPDATE keeper.turn_proposals SET reviewed_at=now() - interval '30 days' WHERE id=$1", [rejected.id]);
    assert.equal(await proposals.purgeRejected('private'), 1);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM keeper.turn_proposals WHERE id=$1', [rejected.id])).rows[0].n, 0);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM keeper.revisions')).rows[0].n, 1);
    await db.query("UPDATE frost_agent_tasks SET status='completed' WHERE id=$1", [task]);
    await assert.rejects(proposals.propose('private', secondIdentity, payload), { status: 403 });
    await db.query("UPDATE frost_agent_tasks SET status='running',owner='another-user' WHERE id=$1", [task]);
    await assert.rejects(proposals.propose('private', secondIdentity, payload), { status: 403 });
    console.log('keeper turn proposal controls passed');
  } finally { await db.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
