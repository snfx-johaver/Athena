'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const communication = require('../lib/communicationModule');
const { routeRequirement } = require('../lib/productModuleRoutes');
const { normaliseKnowledgeDocument } = require('../lib/sharedKnowledge');
const { createCommunicationBridge } = require('../lib/communicationBridge');
let passed = 0;
const check = async (name, run) => { await run(); console.log('  passed: ' + name); passed++; };

async function main() {
  await check('installation is idempotent, authenticated and preserves existing section objects and content', async () => {
    const existing = { id: 'custom', template: 'html', body: 'Existing content', sortOrder: 3 };
    const once = communication.addCommunicationSections({ sections: [existing], title: 'Unchanged' });
    assert.equal(once.sections[0], existing);
    assert.equal(once.title, 'Unchanged');
    assert.equal(once.sections.length, 8);
    assert.equal(once.sections.slice(1).every(section => section.authOnly && section.visible), true);
    assert.deepEqual(communication.addCommunicationSections(once), once);
    assert.throws(() => communication.addCommunicationSections({ sections: Array.from({ length: 30 }, (_, id) => ({ id })) }), /maximum/);
  });
  await check('the module gate covers direct, native and widget adapters without withdrawing unrelated services', async () => {
    for (const pathname of ['/api/communication/calendar', '/api/communication/native/mail',
      '/api/frost/communication/todo', '/api/frost/calls', '/api/communication/accounts']) {
      assert.deepEqual(routeRequirement({ path: pathname, method: 'POST' }), { id: 'communication' });
    }
    assert.deepEqual(routeRequirement({ path: '/api/admin/communication/accounts', method: 'GET' }),
      { id: 'communication', installedOnly: true });
    for (const pathname of ['/api/auth/apple/config', '/api/frost/chat', '/api/frost/keeper']) {
      assert.equal(routeRequirement({ path: pathname, method: 'GET' }), null);
    }
  });
  await check('retired Nexus knowledge cannot be republished while other work roles and personal Nexus remain available', async () => {
    const document = { source_key: 'personal-source', content: 'Synthetic source document', agent_key: 'nexus' };
    assert.match(normaliseKnowledgeDocument(document, 'scout').error, /retired/);
    assert.equal(normaliseKnowledgeDocument(document, 'openclaw').error, undefined);
    assert.equal(normaliseKnowledgeDocument({ ...document, agent_key: 'atlas' }, 'scout').error, undefined);
  });
  await check('permanent retirement uses real transactional SQL, refuses pending actions and preserves both personal boards byte-for-byte', async () => {
    const db = new PGlite({ extensions: { uuid_ossp } });
    try {
      await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8'));
      await db.exec('CREATE TABLE IF NOT EXISTS embeddings (source_type TEXT, source_id TEXT, content TEXT)');
      for (const slug of [...communication.personalBoards, 'retired-nexus-work', 'unrelated-work']) {
        await db.query(`INSERT INTO frost_boards(slug,agent_key,title,body_md,checksum,metadata)
          VALUES($1,$2,$3,$4,$5,$6)`, [slug, slug === 'unrelated-work' ? 'atlas' : 'nexus',
          'Exact title ' + slug, 'Unmodified Markdown ' + slug, crypto.createHash('sha256').update(slug).digest('hex'),
          JSON.stringify({ trust_domain: slug === 'retired-nexus-work' ? 'work' : 'private' })]);
      }
      await db.query(`INSERT INTO athena_board_publications(board_slug,snapshot)
        VALUES($1,'{"agent_key":"nexus","metadata":{"trust_domain":"work"}}')`, [communication.personalBoards[0]]);
      for (const [agent, domain] of [['nexus', 'work'], ['nexus', 'private'], ['atlas', 'work']]) {
        await db.query(`INSERT INTO knowledge_documents(source_system,source_key,agent_key,trust_domain,content)
          VALUES('openclaw',$1,$2,$3,'Exact source content')`, [agent + '-' + domain, agent, domain]);
      }
      await db.exec(`INSERT INTO frost_board_actions(board_slug,item_id,item_label,runtime,agent_key,action_type,
        capability,authorization_mode,requested_by,idempotency_key,expires_at)
        VALUES('retired-nexus-work','existing','Pending control','openclaw','nexus','done','board.feedback',
          'feedback','synthetic-operator','retirement-control','2100-01-01')`);
      await db.exec(`INSERT INTO embeddings SELECT 'frost_board',id::text,'Board index' FROM frost_boards;
        INSERT INTO embeddings SELECT 'knowledge_document',id::text,'Knowledge index' FROM knowledge_documents`);
      const query = async (sql, params) => {
        const result = await db.query(sql, params);
        return { ...result, rowCount: result.affectedRows };
      };
      const pool = { connect: async () => ({ query, release() {} }) };
      const snapshot = async () => {
        const tables = ['frost_boards', 'athena_board_publications', 'frost_board_actions', 'knowledge_documents', 'embeddings'];
        const result = {};
        for (const table of tables) result[table] = (await db.query('SELECT * FROM ' + table + ' ORDER BY 1,2')).rows;
        return result;
      };
      const pending = await snapshot();
      await assert.rejects(communication.purgeNexusHistory(pool), /pending Nexus actions/);
      assert.deepEqual(await snapshot(), pending);
      await db.exec("UPDATE frost_board_actions SET status='completed'");
      const before = await snapshot();
      const failingPool = { connect: async () => ({ release() {}, query: (sql, params) => {
        if (sql.startsWith('DELETE FROM knowledge_documents')) throw new Error('planted transactional failure');
        return query(sql, params);
      } }) };
      await assert.rejects(communication.purgeNexusHistory(failingPool), /planted transactional failure/);
      assert.deepEqual(await snapshot(), before);
      const result = await communication.purgeNexusHistory(pool);
      assert.equal(result.boards, 1);
      assert.equal(result.knowledgeDocuments, 1);
      assert.equal(result.actions, 1);
      assert.equal(result.publications, 2);
      assert.equal(result.embeddings, 2);
      const after = await snapshot();
      assert.deepEqual(after.frost_boards, before.frost_boards.filter(board => board.slug !== 'retired-nexus-work'));
      assert.deepEqual(after.knowledge_documents, before.knowledge_documents.filter(document => document.trust_domain !== 'work' || document.agent_key !== 'nexus'));
      assert.equal(after.frost_board_actions.length, 0);
      assert.equal(after.embeddings.length, 5);
      assert.equal((await communication.purgeNexusHistory(pool)).boards, 0);
    } finally { await db.close(); }
  });
  await check('bridge rotation stores only a hash and invalidates the previously issued credential', async () => {
    const values = new Map();
    const repository = { get: async (scope, key) => values.get(scope + key),
      set: async (scope, key, value) => values.set(scope + key, value) };
    const bridge = createCommunicationBridge({ repository });
    const app = express(); app.use(express.json());
    const authorities = [];
    app.use('/native', bridge.authorize, (req, res) => {
      authorities.push(req.communicationAuthority);
      res.json({ actor: req.communicationActor });
    });
    app.use('/admin', (req, _res, next) => { req.session = { username: 'synthetic-operator' }; next(); }, bridge.admin);
    const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    try {
      const origin = 'http://127.0.0.1:' + server.address().port;
      assert.equal((await fetch(origin + '/native')).status, 401);
      assert.equal((await fetch(origin + '/admin/rotate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400);
      const rotate = async () => (await fetch(origin + '/admin/rotate', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmation: 'ROTATE NATIVE COMMUNICATION BRIDGE' }) })).json();
      const first = await rotate();
      assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(JSON.stringify([...values.values()]).includes(first.token), false);
      assert.deepEqual(await (await fetch(origin + '/native', { headers: { Authorization: 'Bearer ' + first.token } })).json(), { actor: 'openclaw' });
      const second = await rotate();
      assert.equal(authorities[0](), false, 'Rotation must revoke already admitted native authority too');
      assert.equal((await fetch(origin + '/native', { headers: { Authorization: 'Bearer ' + first.token } })).status, 401);
      assert.equal((await fetch(origin + '/native', { headers: { Authorization: 'Bearer ' + second.token } })).status, 200);
    } finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  });
  await check('the stock native adapter checks live authority and cannot turn an AI confirmation flag into a provider write', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-communication', 'index.mjs'), 'utf8');
    const substituted = source.replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';",
      'const definePluginEntry = value => value;');
    assert.notEqual(source, substituted);
    const plugin = await import('data:text/javascript;base64,' + Buffer.from(substituted).toString('base64'));
    for (const request of [{ service: 'mail', method: 'GET', path: '/' },
      { service: 'mail', method: 'POST', path: '/../accounts', body: {} },
      { service: 'secrets', method: 'POST', path: '/', body: {} }]) assert.throws(() => plugin.validateRequest(request));
    const originalFetch = global.fetch;
    let current = true, calls = 0, checks = 0, revoke = false;
    global.fetch = async (url, init) => {
      calls++;
      assert.equal(new URL(url).origin, 'https://communication.invalid');
      assert.equal(init.redirect, 'error');
      if (revoke) current = false;
      return new Response(JSON.stringify({ accounts: [] }), { headers: { 'Content-Type': 'application/json' } });
    };
    try {
      let registration, gatewayMethod;
      plugin.default.register({
        pluginConfig: { origin: 'https://communication.invalid', token: crypto.randomBytes(32).toString('base64url') },
        registerTool: (factory, options) => { registration = { factory, options }; },
        registerGatewayMethod: (_name, method) => { gatewayMethod = method; }, logger: { warn() {} },
      });
      assert.equal(registration.options.optional, true);
      const context = { agentId: 'main', sessionId: crypto.randomUUID(), sessionKey: 'agent:main:personal',
        assertInvocationCurrent() { checks++; if (!current) throw new Error('revoked invocation'); } };
      const tool = registration.factory.create(context);
      for (const operation of ['send', 'review', 'delete', 'transfer-commit', 'create']) {
        await assert.rejects(tool.execute('call', { service: 'mail', input: { operation, confirmed: true } }), /human approval/);
      }
      assert.equal(calls, 0);
      assert.equal((await tool.execute('call', { service: 'accounts', input: { operation: 'list' } })).structuredContent.status, 200);
      assert.equal(checks, 2);
      revoke = true;
      await assert.rejects(tool.execute('call', { service: 'accounts', input: { operation: 'list' } }), /revoked/);
      let admitted;
      await gatewayMethod({ params: { service: 'mail', method: 'POST', path: '/', body: { operation: 'send' } },
        client: { connect: { role: 'operator', scopes: ['operator.read'] } },
        hasCurrentClientAuthority: () => true, respond: success => { admitted = success; } });
      assert.equal(admitted, false);
      assert.equal(calls, 2);
    } finally { global.fetch = originalFetch; }
  });
  console.log(`\n${passed} Communication module checks passed.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
