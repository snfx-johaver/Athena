'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { createKeeperTurnProposals } = require('../lib/keeperTurnProposals');
const { createKeeperExtensions } = require('../lib/keeperExtensions');
const { createKeeperChatContext } = require('../lib/keeperChatContext');
const { fingerprint } = require('../lib/keeperKnowledge');
const { applyKeeperMigration } = require('../migrate/keeperMigration');
const { migrate: migratePlatform } = require('../migrate/platform');

async function migrationControls() {
  const db = new PGlite({ extensions: { uuid_ossp } });
  const migration = fs.readFileSync(path.join(__dirname, '..', 'migrate', '019_keeper_frost_identity.sql'), 'utf8');
  const initial = fs.readFileSync(path.join(__dirname, '..', 'migrate', '014_keeper_turn_proposals.sql'), 'utf8');
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '003_keeper.sql'), 'utf8'));
    await db.exec(initial.replace("source_agent = 'frost'", "source_agent = 'frost-mind'"));
    await db.exec("INSERT INTO keeper.owners(owner) VALUES ('private'),('other')");
    const first = randomUUID();
    const second = randomUUID();
    const turn = randomUUID();
    await db.query(`INSERT INTO keeper.turn_proposals
      (owner,id,source_agent,source_session,source_turn,claim,confidence,proposal_key,status,reviewed_by,approved_claim)
      VALUES ('private',$1,'frost-mind','agent:frost:old',$3,'fact',0.8,'old-key','approved','owner','edited'),
             ('other',$2,'frost-mind','agent:frost-mind:old',$3,'fact',0.8,'other-key','rejected','owner',NULL)`,
    [first, second, turn]);
    const before = (await db.query('SELECT * FROM keeper.turn_proposals ORDER BY owner')).rows;
    const pool = { connect: async () => ({ query: sql => db.exec(sql), release() {} }) };
    const platformClient = { connect: async () => {}, query: sql => db.exec(sql), end: async () => {} };
    await applyKeeperMigration(pool);
    await migratePlatform(platformClient);
    assert.deepEqual((await db.query('SELECT * FROM keeper.turn_proposals ORDER BY owner')).rows, before);
    await assert.rejects(db.query(`INSERT INTO keeper.turn_proposals
      (owner,id,source_agent,source_session,source_turn,claim,confidence,proposal_key)
      VALUES ('private',$1,'frost','agent:frost:new',$2,'fact',0.8,'new-key')`,
    [randomUUID(), turn]), { code: '23514' });
    await db.exec(migration);
    await applyKeeperMigration(pool);
    await migratePlatform(platformClient);
    for (const table of ['frost_widget_receipts', 'frost_widget_effect_locks']) {
      const { rows } = await db.query('SELECT to_regclass($1)::text AS name', [table]);
      assert.equal(rows[0].name, table, `The installed migration path must create ${table}`);
    }
    const after = (await db.query('SELECT * FROM keeper.turn_proposals ORDER BY owner')).rows;
    assert.deepEqual(after, before.map(row => ({ ...row, source_agent: 'frost' })));
    await db.exec(migration);
    assert.deepEqual((await db.query('SELECT * FROM keeper.turn_proposals ORDER BY owner')).rows, after);
    await assert.rejects(db.query(`INSERT INTO keeper.turn_proposals
      (owner,id,source_agent,source_session,source_turn,claim,confidence,proposal_key)
      VALUES ('private',$1,'frost-mind','agent:frost-mind:new',$2,'fact',0.8,'new-key')`,
    [randomUUID(), turn]), { code: '23514' });

    await db.exec(`ALTER TABLE keeper.turn_proposals DROP CONSTRAINT turn_proposals_source_agent_check;
      ALTER TABLE keeper.turn_proposals ADD CONSTRAINT turn_proposals_source_agent_check
        CHECK (source_agent IN ('frost','frost-mind'));`);
    await db.query(`INSERT INTO keeper.turn_proposals
      (owner,id,source_agent,source_session,source_turn,claim,confidence,proposal_key)
      VALUES ('private',$1,'frost-mind','agent:frost:old',$2,'fact',0.8,'collision-key')`,
    [randomUUID(), turn]);
    const collision = (await db.query('SELECT * FROM keeper.turn_proposals ORDER BY owner,id')).rows;
    await assert.rejects(db.exec(migration), /identity collision/);
    await db.exec('ROLLBACK');
    assert.deepEqual((await db.query('SELECT * FROM keeper.turn_proposals ORDER BY owner,id')).rows, collision);
    await db.exec(`ALTER TABLE keeper.turn_proposals DROP CONSTRAINT turn_proposals_source_agent_check;
      UPDATE keeper.turn_proposals SET source_agent='unexpected' WHERE proposal_key='collision-key'`);
    const unexpected = (await db.query('SELECT * FROM keeper.turn_proposals ORDER BY owner,id')).rows;
    await assert.rejects(db.exec(migration), /unexpected identity/);
    await db.exec('ROLLBACK');
    assert.deepEqual((await db.query('SELECT * FROM keeper.turn_proposals ORDER BY owner,id')).rows, unexpected);
  } finally { await db.close(); }
}

async function compatibilityControls() {
  const db = new PGlite();
  const pool = { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '003_keeper.sql'), 'utf8'));
    const schema = fs.readFileSync(path.join(__dirname, '..', 'migrate', '014_keeper_turn_proposals.sql'), 'utf8');
    await db.exec(schema.replace("source_agent = 'frost'", "source_agent = 'frost-mind'"));
    await db.exec(`CREATE TABLE admin_users(id uuid PRIMARY KEY,username text,credential_version integer,must_change_credentials boolean,role text DEFAULT 'admin');
      CREATE TABLE frost_agent_tasks(id uuid PRIMARY KEY,owner text,runtime_id text,status text,
        agent_id text,sensitivity text,repository_context jsonb)`);
    const user = randomUUID();
    const task = randomUUID();
    const identity = { agentId: 'frost', sessionKey: 'agent:frost:compatibility', runId: randomUUID() };
    const payload = { claim: 'Compatibility fixture.', confidence: 0.8 };
    const context = runId => ({ nativeAgent: { origin: 'openclaw-native-v1', agentId: identity.agentId,
      sessionKey: identity.sessionKey, runId } });
    await db.query("INSERT INTO admin_users VALUES($1,'owner-fixture',1,false)", [user]);
    await db.query(`INSERT INTO frost_agent_tasks VALUES($1,'owner-fixture','openclaw','running','frost','private',$2::jsonb)`,
      [task, JSON.stringify(context(identity.runId))]);
    const proposals = createKeeperTurnProposals({ pool });
    const old = await proposals.propose('private', identity, payload);
    assert.deepEqual(await proposals.propose('private', identity, payload), { id: old.id, created: false });
    assert.equal((await db.query('SELECT source_agent FROM keeper.turn_proposals WHERE id=$1', [old.id])).rows[0].source_agent,
      'frost-mind');
    const oldWriter = `INSERT INTO keeper.turn_proposals
      (owner,id,source_agent,source_session,source_turn,claim,confidence,proposal_key)
      VALUES ('private',$1,'frost-mind','agent:frost-mind:old-writer',$2,'old writer',0.8,$3)`;
    await db.query(oldWriter, [randomUUID(), randomUUID(), 'old-writer-before']);

    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '019_keeper_frost_identity.sql'), 'utf8'));
    await assert.rejects(db.query(oldWriter, [randomUUID(), randomUUID(), 'old-writer-after']), { code: '23514' });
    assert.deepEqual(await proposals.propose('private', identity, payload), { id: old.id, created: false });
    const next = { ...identity, runId: randomUUID() };
    await db.query('UPDATE frost_agent_tasks SET repository_context=$2::jsonb WHERE id=$1',
      [task, JSON.stringify(context(next.runId))]);
    const migrated = await proposals.propose('private', next, payload);
    assert.equal((await db.query('SELECT source_agent FROM keeper.turn_proposals WHERE id=$1', [migrated.id])).rows[0].source_agent,
      'frost');
    assert.deepEqual(await proposals.propose('private', next, payload), { id: migrated.id, created: false });

    await db.exec(`ALTER TABLE keeper.turn_proposals DROP CONSTRAINT turn_proposals_source_agent_check;
      ALTER TABLE keeper.turn_proposals ADD CONSTRAINT turn_proposals_source_agent_check
        CHECK (source_agent IN ('frost','frost-mind'))`);
    const unsupported = { ...identity, runId: randomUUID() };
    await db.query('UPDATE frost_agent_tasks SET repository_context=$2::jsonb WHERE id=$1',
      [task, JSON.stringify(context(unsupported.runId))]);
    await assert.rejects(proposals.propose('private', unsupported, payload), { status: 503,
      message: 'Memory proposal identity schema is unsupported' });
    assert.equal((await db.query('SELECT count(*)::int AS n FROM keeper.turn_proposals')).rows[0].n, 3);

    await db.exec(`ALTER TABLE keeper.turn_proposals DROP CONSTRAINT turn_proposals_source_agent_check;
      ALTER TABLE keeper.turn_proposals ADD CONSTRAINT turn_proposals_source_agent_check CHECK (source_agent='frost');
      ALTER TABLE keeper.turn_proposals ADD CONSTRAINT fixture_claim_check CHECK (claim <> 'blocked')`);
    await assert.rejects(proposals.propose('private', unsupported, { ...payload, claim: 'blocked' }),
      { code: '23514', constraint: 'fixture_claim_check' });
    assert.equal((await db.query('SELECT count(*)::int AS n FROM keeper.turn_proposals')).rows[0].n, 3);
  } finally { await db.close(); }
}

async function main() {
  await migrationControls();
  await compatibilityControls();
  const db = new PGlite();
  const pool = { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  try {
    for (const file of ['003_keeper.sql', '014_keeper_turn_proposals.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', file), 'utf8'));
    }
    await db.exec(`CREATE TABLE admin_users(id uuid PRIMARY KEY,username text,credential_version integer,must_change_credentials boolean,role text DEFAULT 'admin');
      CREATE TABLE user_sessions(sid text PRIMARY KEY,sess json NOT NULL,expire timestamp NOT NULL)`);
    await db.exec(`CREATE TABLE frost_agent_tasks(id uuid PRIMARY KEY,owner text,runtime_id text,status text,
      agent_id text,sensitivity text,repository_context jsonb)`);
    const user = randomUUID();
    const reviewer = async (id, username, sessionId) => {
      const session = { authenticated: true, userId: 'admin:' + id, username, credentialVersion: 1, createdAt: Date.now() };
      await db.query('INSERT INTO admin_users VALUES($1,$2,1,false)', [id, username]);
      await db.query("INSERT INTO user_sessions VALUES($1,$2,clock_timestamp() + interval '1 hour')", [sessionId, session]);
      return { userId: session.userId, session, sessionId };
    };
    const username = 'owner-fixture';
    const actor = await reviewer(user, username, 'owner-session');
    const secondId = randomUUID();
    const second = await reviewer(secondId, 'second-fixture', 'second-session');
    await db.query("UPDATE admin_users SET role='user' WHERE id=$1", [secondId]);
    const proposals = createKeeperTurnProposals({ pool });
    const identity = { agentId: 'frost', sessionKey: 'agent:frost:fixture', runId: randomUUID() };
    const payload = { claim: 'The fixture project prefers blue.', confidence: 0.8 };
    const task = randomUUID();
    const context = { nativeAgent: { origin: 'openclaw-native-v1', agentId: 'frost',
      sessionKey: identity.sessionKey, runId: identity.runId } };
    await assert.rejects(proposals.propose('private', identity, payload), { status: 403 });
    await db.query(`INSERT INTO frost_agent_tasks VALUES($1,$2,'openclaw','running','frost','private',$3::jsonb)`,
      [task, username, JSON.stringify(context)]);
    await assert.rejects(proposals.propose('private', { ...identity, runId: randomUUID() }, payload), { status: 403 });
    await assert.rejects(proposals.propose('private', { ...identity, sessionKey: 'agent:frost:other' }, payload), { status: 403 });
    const receipt = await proposals.propose('private', identity, payload);
    assert.equal(receipt.created, true);
    assert.deepEqual(await proposals.propose('private', identity, payload), { id: receipt.id, created: false });
    const stored = (await db.query('SELECT * FROM keeper.turn_proposals')).rows;
    assert.equal(stored.length, 1);
    assert.equal(stored[0].source_agent, 'frost');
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
    assert.equal((await proposals.listPending('private', second)).length, 1);
    await assert.rejects(proposals.listPending('private', { ...actor, userId: 'admin:' + randomUUID() }), { status: 403 });
    await assert.rejects(proposals.listPending('private', { ...actor, sessionId: 'second-session' }), { status: 403 });
    await assert.rejects(proposals.review('private', { ...actor, session: { ...actor.session, credentialVersion: 0 } },
      receipt.id, 'approved'), { status: 403 });
    await db.query('UPDATE admin_users SET credential_version=2 WHERE id=$1', [user]);
    await assert.rejects(proposals.listPending('private', actor), { status: 403 });
    await db.query('UPDATE admin_users SET credential_version=1 WHERE id=$1', [user]);
    assert.equal((await proposals.listPending('private', actor)).length, 1);
    const approval = await proposals.review('private', second, receipt.id, 'approved', 'The fixture project prefers green.');
    assert.equal(approval.observation_id, receipt.id);
    assert.deepEqual(await proposals.review('private', actor, receipt.id, 'approved', 'The fixture project prefers green.'), approval);
    await assert.rejects(proposals.review('private', actor, receipt.id, 'rejected'), { status: 409 });
    assert.equal((await db.query('SELECT reviewed_by FROM keeper.turn_proposals WHERE id=$1', [receipt.id])).rows[0].reviewed_by,
      second.userId);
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
    await db.exec(`CREATE TABLE instance_settings(scope text,setting_key text,value jsonb);
      ALTER TABLE admin_users ADD COLUMN allowed_emails jsonb DEFAULT '[]';
      INSERT INTO instance_settings VALUES('system','settings','{"integrations":{"msClientId":"client-fixture","msAllowedEmail":"global@example.test"}}')`);
    await db.query("UPDATE frost_agent_tasks SET status='running' WHERE id=$1", [task]);
    const msPayload = { claim: 'A Microsoft-signed-in owner can propose.', confidence: 0.7 };
    const setOwner = owner => db.query('UPDATE frost_agent_tasks SET owner=$2 WHERE id=$1', [task, owner]);
    await setOwner('Global@Example.test');
    const msReceipt = await proposals.propose('private', secondIdentity, msPayload);
    assert.equal(msReceipt.created, true);
    await setOwner('stranger@example.test');
    await assert.rejects(proposals.propose('private', secondIdentity, { ...msPayload, claim: 'Stranger.' }), { status: 403 });
    await db.query(`INSERT INTO admin_users(id,username,credential_version,must_change_credentials,role,allowed_emails)
      VALUES($1,'linked-fixture',1,false,'admin','[{"email":"Linked@Example.test"}]')`, [randomUUID()]);
    await setOwner('linked@example.test');
    assert.equal((await proposals.propose('private', secondIdentity, { ...msPayload, claim: 'Linked.' })).created, true);
    await db.query("UPDATE admin_users SET role='user' WHERE username='linked-fixture'");
    await assert.rejects(proposals.propose('private', secondIdentity, { ...msPayload, claim: 'Demoted.' }), { status: 403 });
    await db.query("UPDATE instance_settings SET value='{\"integrations\":{\"msAllowedEmail\":\"global@example.test\"}}'");
    await setOwner('global@example.test');
    await assert.rejects(proposals.propose('private', secondIdentity, { ...msPayload, claim: 'No client.' }), { status: 403 });
    await db.query("UPDATE frost_agent_tasks SET status='completed' WHERE id=$1", [task]);
    await setOwner('global@example.test');
    await assert.rejects(proposals.propose('private', secondIdentity, { ...msPayload, claim: 'Finished.' }), { status: 403 });
    await db.query("UPDATE frost_agent_tasks SET status='running',owner='another-user' WHERE id=$1", [task]);
    await assert.rejects(proposals.propose('private', secondIdentity, payload), { status: 403 });
    const legacy = { agentId: 'frost-mind', sessionKey: 'agent:frost-mind:fixture', runId: randomUUID() };
    await db.query(`UPDATE frost_agent_tasks SET owner=$2,agent_id=$3,repository_context=$4::jsonb WHERE id=$1`,
      [task, username, legacy.agentId, JSON.stringify({ nativeAgent: {
        origin: 'openclaw-native-v1', agentId: legacy.agentId, sessionKey: legacy.sessionKey, runId: legacy.runId,
      } })]);
    const legacyReceipt = await proposals.propose('private', legacy, payload);
    assert.deepEqual(await proposals.propose('private', legacy, payload), { id: legacyReceipt.id, created: false });
    const legacyStored = (await db.query('SELECT source_agent,source_session FROM keeper.turn_proposals WHERE id=$1',
      [legacyReceipt.id])).rows[0];
    assert.deepEqual(legacyStored, { source_agent: 'frost', source_session: legacy.sessionKey });
    const oldIdentity = { agentId: 'frost', sessionKey: 'agent:frost:before-migration', runId: randomUUID() };
    const oldId = randomUUID();
    const oldKey = fingerprint([oldIdentity.agentId, oldIdentity.sessionKey, oldIdentity.runId,
      payload.claim, payload.confidence]);
    await db.exec(`ALTER TABLE keeper.turn_proposals DROP CONSTRAINT turn_proposals_source_agent_check;
      ALTER TABLE keeper.turn_proposals ADD CONSTRAINT turn_proposals_source_agent_check
        CHECK (source_agent IN ('frost','frost-mind'))`);
    await db.query(`INSERT INTO keeper.turn_proposals
      (owner,id,source_agent,source_session,source_turn,claim,confidence,proposal_key)
      VALUES ('private',$1,'frost-mind',$2,$3,$4,$5,$6)`,
    [oldId, oldIdentity.sessionKey, oldIdentity.runId, payload.claim, payload.confidence, oldKey]);
    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '019_keeper_frost_identity.sql'), 'utf8'));
    await db.query(`UPDATE frost_agent_tasks SET agent_id='frost',repository_context=$2::jsonb WHERE id=$1`,
      [task, JSON.stringify({ nativeAgent: { origin: 'openclaw-native-v1', agentId: oldIdentity.agentId,
        sessionKey: oldIdentity.sessionKey, runId: oldIdentity.runId } })]);
    assert.deepEqual(await proposals.propose('private', oldIdentity, payload), { id: oldId, created: false });
    console.log('keeper turn proposal controls passed');
  } finally { await db.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
