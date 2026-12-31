'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createFrostBrowserTurnBindings } = require('../lib/frostBrowserTurnBindings');

async function main() {
  let time = Date.now();
  const bindings = createFrostBrowserTurnBindings({ now: () => time, maxAgeMs: 1000 });
  const records = new Map();
  const client = { async query(_sql, [sessionId]) {
    const session = records.get(sessionId);
    return { rows: session ? [{ sess: structuredClone(session) }] : [] };
  } };
  const makeRequest = (sessionID, userId, username) => {
    const session = { authenticated: true, createdAt: time, userId, username, credentialVersion: 1,
      csrfToken: 'must-not-be-copied' };
    records.set(sessionID, structuredClone(session));
    return { sessionID, session };
  };
  const verifyOwnerAccount = async (_client, { session, sessionId }) => {
    const stored = records.get(sessionId);
    if (!stored || stored.authenticated !== true || stored.userId !== session.userId
        || stored.username !== session.username || stored.createdAt !== session.createdAt
        || stored.credentialVersion !== session.credentialVersion
        || JSON.stringify(stored.microsoftIdentity) !== JSON.stringify(session.microsoftIdentity)
        || stored.microsoftOwnerGeneration !== session.microsoftOwnerGeneration) throw new Error('revoked');
    assert.equal(session.csrfToken, undefined);
    return { id: session.userId, username: session.username, credentialVersion: 1 };
  };
  const first = makeRequest('browser-one', 'admin:first', 'first');
  const secondSession = makeRequest('browser-two', 'admin:first', 'first');
  const secondAccount = makeRequest('browser-three', 'admin:second', 'second');
  const root = { runId: randomUUID(), agentId: 'frost', sessionKey: 'agent:frost:first',
    sessionId: 'native-one', lifecycleRevision: 'generation-one' };
  const origin = { root, toolCallId: 'tool-one' };
  const input = { origin, client, verifyOwnerAccount };
  const firstBinding = bindings.bind({ request: first, ...root, nativeSessionId: root.sessionId });
  assert.equal(firstBinding.ok, true);
  await assert.rejects(bindings.resolve(input), { code: 'approval-ingress-unverified' },
    'an ingress association is not a native-session confirmation');
  assert.equal(bindings.confirm(root), true);
  assert.equal((await bindings.resolve(input)).principal.id, 'admin:first');
  assert.equal(bindings.bind({ request: secondSession, ...root }).code, 'approval-ingress-ambiguous');
  await assert.rejects(bindings.resolve(input), { code: 'approval-ingress-unverified' });
  firstBinding.release();
  assert.equal(bindings.bind({ request: first, ...root }).code, 'approval-ingress-ambiguous',
    'a duplicate run remains poisoned even if its first caller releases it');
  await assert.rejects(createFrostBrowserTurnBindings().resolve(input),
    { code: 'approval-ingress-unverified' }, 'a process restart cannot recover a browser association');

  const one = { ...root, runId: randomUUID() };
  const two = { ...root, runId: randomUUID(), sessionKey: 'agent:frost:second' };
  const three = { ...root, runId: randomUUID(), sessionKey: 'agent:frost:third' };
  bindings.bind({ request: first, ...one, nativeSessionId: one.sessionId });
  bindings.bind({ request: secondSession, ...two });
  bindings.bind({ request: secondAccount, ...three });
  assert.equal(bindings.confirm(one), true);
  assert.equal(bindings.confirm(two), true);
  assert.equal(bindings.confirm(three), true);
  assert.equal((await bindings.resolve({ ...input, origin: { ...origin, root: two } })).sessionId, 'browser-two');
  assert.equal((await bindings.resolve({ ...input, origin: { ...origin, root: three } })).principal.id, 'admin:second');
  const rebound = { ...root, runId: randomUUID() };
  bindings.bind({ request: first, ...rebound, nativeSessionId: rebound.sessionId });
  assert.equal(bindings.confirm(rebound), true);
  assert.equal(bindings.confirm({ ...rebound, sessionId: 'rebound' }), false);
  await assert.rejects(bindings.resolve({ ...input, origin: { ...origin, root: rebound } }),
    { code: 'approval-ingress-unverified' }, 'a conflicting native confirmation invalidates the association');
  bindings.end({ ...two, sessionKey: 'agent:frost:wrong' });
  assert.equal((await bindings.resolve({ ...input, origin: { ...origin, root: two } })).sessionId, 'browser-two');
  for (const changed of [
    { ...one, runId: randomUUID() },
    { ...one, agentId: 'nexus' },
    { ...one, sessionKey: two.sessionKey },
    { ...one, sessionId: 'changed-native' },
    { ...one, lifecycleRevision: 'changed-generation' },
  ]) await assert.rejects(bindings.resolve({ ...input, origin: { ...origin, root: changed } }),
    { code: 'approval-ingress-unverified' });
  await assert.rejects(bindings.resolve({ ...input, verifyOwnerAccount: undefined }),
    { code: 'approval-ingress-unverified' });
  await assert.rejects(bindings.resolve({ ...input, origin: { ...origin, root: two },
    verifyOwnerAccount: async () => ({ id: 'other', username: 'other', credentialVersion: 1 }) }),
  { code: 'approval-ingress-unverified' }, 'a different verified principal cannot inherit the association');
  let releaseVerification, markVerificationStarted;
  const verificationStarted = new Promise(resolve => { markVerificationStarted = resolve; });
  const pending = bindings.resolve({ ...input, origin: { ...origin, root: three },
    verifyOwnerAccount: async () => {
      markVerificationStarted();
      await new Promise(resolve => { releaseVerification = resolve; });
      return { id: 'admin:second', username: 'second', credentialVersion: 1 };
    } });
  await verificationStarted;
  assert.equal(bindings.bind({ request: first, ...three }).code, 'approval-ingress-ambiguous');
  releaseVerification();
  await assert.rejects(pending, { code: 'approval-ingress-unverified' },
    'an origin made ambiguous while its account is verified cannot resolve');
  records.delete('browser-one');
  await assert.rejects(bindings.resolve({ ...input, origin: { ...origin, root: one } }),
    { code: 'approval-ingress-unverified' });
  records.get('browser-two').createdAt++;
  await assert.rejects(bindings.resolve({ ...input, origin: { ...origin, root: two } }),
    { code: 'approval-ingress-unverified' }, 'a replaced session row cannot inherit its old run');
  records.get('browser-two').createdAt--;
  records.get('browser-two').credentialVersion = 2;
  await assert.rejects(bindings.resolve({ ...input, origin: { ...origin, root: two } }),
    { code: 'approval-ingress-unverified' });

  const microsoft = makeRequest('browser-ms', 'microsoft:fixture', 'linked');
  microsoft.session.microsoftIdentity = { issuer: 'issuer', subject: 'subject' };
  microsoft.session.microsoftOwnerGeneration = 3;
  records.set(microsoft.sessionID, structuredClone(microsoft.session));
  const msRoot = { ...root, runId: randomUUID() };
  bindings.bind({ request: microsoft, ...msRoot });
  assert.equal(bindings.confirm(msRoot), true);
  assert.equal((await bindings.resolve({ ...input, origin: { ...origin, root: msRoot } })).principal.id, 'microsoft:fixture');
  records.get('browser-ms').microsoftOwnerGeneration = 4;
  await assert.rejects(bindings.resolve({ ...input, origin: { ...origin, root: msRoot } }),
    { code: 'approval-ingress-unverified' });
  bindings.end(two);
  await assert.rejects(bindings.resolve({ ...input, origin: { ...origin, root: two } }),
    { code: 'approval-ingress-unverified' }, 'a finished native turn no longer has approval authority');
  time += 1000;
  await assert.rejects(bindings.resolve({ ...input, origin: { ...origin, root: msRoot } }),
    { code: 'approval-ingress-unverified' });
  assert.equal(createFrostBrowserTurnBindings().bind({ request: { sessionID: 'x', session: {} }, ...root }).ok, false);

  const { PGlite } = require('@electric-sql/pglite');
  const db = new PGlite();
  try {
    await db.exec('CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamptz NOT NULL)');
    const request = makeRequest('disposable-session', 'admin:disposable', 'disposable');
    const actual = createFrostBrowserTurnBindings();
    const actualRoot = { ...root, runId: randomUUID() };
    assert.equal(actual.bind({ request, ...actualRoot }).ok, true);
    assert.equal(actual.confirm(actualRoot), true);
    await db.query(`INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 minute')`,
      [request.sessionID, request.session]);
    const actualInput = { origin: { root: actualRoot, toolCallId: 'fixture-call' }, client: db,
      verifyOwnerAccount: async (_client, value) => ({ id: value.session.userId,
        username: value.session.username, credentialVersion: 1 }) };
    assert.equal((await actual.resolve(actualInput)).principal.id, 'admin:disposable');
    await db.query("UPDATE user_sessions SET expire=clock_timestamp() - interval '1 second' WHERE sid=$1",
      [request.sessionID]);
    await assert.rejects(actual.resolve(actualInput), { code: 'approval-ingress-unverified' },
      'an expired persisted session is refused');
    await db.query(`UPDATE user_sessions SET expire=clock_timestamp() + interval '1 minute', sess=$2 WHERE sid=$1`,
      [request.sessionID, { ...request.session, createdAt: request.session.createdAt + 1 }]);
    await assert.rejects(actual.resolve(actualInput), { code: 'approval-ingress-unverified' },
      'a newly created persisted session cannot reuse the association');
    await db.query('DELETE FROM user_sessions WHERE sid=$1', [request.sessionID]);
    await assert.rejects(actual.resolve(actualInput), { code: 'approval-ingress-unverified' },
      'logout removes the persisted session authority');
  } finally { await db.close(); }
  console.log('Frost browser turn bindings: ok');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
