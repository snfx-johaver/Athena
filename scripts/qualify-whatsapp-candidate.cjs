'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { stripTypeScriptTypes } = require('node:module');
const { DatabaseSync } = require('node:sqlite');
const { remediateWhatsAppCandidate } = require('../integrations/openclaw/remediate-whatsapp-candidate.cjs');

function executable(source) {
  return stripTypeScriptTypes(source)
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '')
    .replace(/import\.meta\.dirname/g, JSON.stringify('synthetic-local-fixture'));
}
async function qualify(input) {
  const patched = remediateWhatsAppCandidate(input);
  assert.throws(() => remediateWhatsAppCandidate({ ...input, mcp: Buffer.from('changed') }), /does not match/);
  for (const name of ['mcp', 'database', 'whatsapp']) executable(patched[name]);
  assert.ok(!patched.whatsapp.includes('quickchart'));
  assert.ok(!patched.whatsapp.includes('qrCodeData'));
  const db = new DatabaseSync(':memory:');
  const logs = [], calls = [], tools = new Map();
  const logger = Object.fromEntries(['info', 'error', 'warn'].map(name => [
    name, (...args) => logs.push([name, ...args]),
  ]));
  const controls = [];
  const cliFixture = fs.mkdtempSync(path.join(os.tmpdir(), 'whatsapp-candidate-cli-'));
  const sourceDirectory = path.join(cliFixture, 'source');
  const outputDirectory = path.join(cliFixture, 'output');
  const names = ['mcp', 'database', 'whatsapp'];
  try {
    fs.mkdirSync(sourceDirectory);
    for (const name of names) fs.writeFileSync(path.join(sourceDirectory, `${name}.ts`), input[name]);
    const args = [
      path.join(__dirname, '..', 'integrations', 'openclaw', 'remediate-whatsapp-candidate.cjs'),
      '--source-directory', sourceDirectory, '--output-directory', outputDirectory,
    ];
    const invokeCli = () => spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 10000 });
    const created = invokeCli();
    assert.equal(created.status, 0, created.stderr);
    for (const name of names) {
      assert.equal(fs.readFileSync(path.join(outputDirectory, `${name}.ts`), 'utf8'), patched[name]);
      assert.deepEqual(fs.readFileSync(path.join(sourceDirectory, `${name}.ts`)), input[name]);
    }
    assert.notEqual(invokeCli().status, 0, 'CLI cannot replace an existing output directory');
    for (const name of names) {
      assert.equal(fs.readFileSync(path.join(outputDirectory, `${name}.ts`), 'utf8'), patched[name]);
    }
    controls.push('actual CLI writes exact remediated sources, preserves pinned inputs and refuses output overwrite');
  } finally {
    for (const directory of [outputDirectory, sourceDirectory]) {
      if (fs.existsSync(directory)) {
        for (const name of names) {
          const file = path.join(directory, `${name}.ts`);
          if (fs.existsSync(file)) fs.unlinkSync(file);
        }
        fs.rmdirSync(directory);
      }
    }
    fs.rmdirSync(cliFixture);
  }
  const dbApi = vm.runInNewContext(executable(patched.database) + '\n;({ initializeDatabase, getMessages, getChats, getChat, getMessagesAround, searchDbForContacts, searchMessages, getMessageForReply })', {
    DatabaseSync: function () { return db; }, path, fs: { existsSync: () => true },
    console: { error: () => {} }, Date,
  });
  try {
    dbApi.initializeDatabase();
    const chat = '123@s.whatsapp.net', other = '456@s.whatsapp.net';
    db.prepare('INSERT INTO chats(jid,name) VALUES(?,?)').run(chat, 'Synthetic');
    db.prepare('INSERT INTO chats(jid,name) VALUES(?,?)').run(other, 'Other');
    const now = Date.now();
    const insert = db.prepare('INSERT INTO messages(id,chat_jid,sender,content,timestamp,is_from_me) VALUES(?,?,?,?,?,?)');
    for (let i = 0; i < 105; i++) insert.run(`m${i}`, chat, chat,
      'SYNTHETIC_MESSAGE', new Date(now - 1000 - i * 1000).toISOString(), 0);
    insert.run('foreign', other, other, 'PRIVATE_OTHER_CHAT', new Date(now - 2000).toISOString(), 0);
    insert.run('m0', other, other, 'DUPLICATE_ID_OTHER_CHAT', new Date(now - 2000).toISOString(), 0);
    insert.run('old', chat, chat, 'OUTSIDE_WINDOW', new Date(now - 10 * 86400000).toISOString(), 0);
    const bounds = { after: new Date(now - 86400000).toISOString(), before: new Date(now).toISOString() };
    const messages = dbApi.getMessages(chat, 100, 0, bounds.after, bounds.before);
    assert.equal(messages.length, 100);
    assert.ok(messages.every(message => message.chat_jid === chat && message.content === 'SYNTHETIC_MESSAGE'));
    controls.push('actual SQLite history enforces chat/time/count and excludes other chat/old messages');
    for (const limit of [-1, 0, 101, Infinity]) {
      assert.throws(() => dbApi.getMessages(chat, limit, 0, bounds.after, bounds.before));
    }
    assert.throws(() => dbApi.getMessages(chat, 20, 1001, bounds.after, bounds.before));
    assert.throws(() => dbApi.getMessages(chat, 20, 0, new Date(now - 8 * 86400000).toISOString(), bounds.before));
    assert.throws(() => dbApi.getMessages(chat, 20, 0));
    controls.push('history denies negative/unbounded counts, offset overflow and missing/oversized time window');
    assert.throws(() => dbApi.getMessageForReply(chat, 'foreign'), /not found/);
    controls.push('reply lookup refuses a message ID belonging to another chat');
    let events, pairingClosed = false;
    const socket = {
      user: { id: 'SYNTHETIC' }, ev: { process(callback) { events = callback; } },
      end() { pairingClosed = true; },
      async sendMessage(jid, content, options) {
        calls.push({ jid, content, options });
        return { key: { id: 'synthetic-sent-id', remoteJid: jid } };
      },
    };
    const wa = vm.runInNewContext(executable(patched.whatsapp) + '\n;({startWhatsAppConnection,sendWhatsAppMessage})', {
      path, ...dbApi, Buffer,
      useMultiFileAuthState: async () => ({ state: { creds: {}, keys: {} }, saveCreds: async () => {} }),
      fetchLatestBaileysVersion: async () => ({ version: [1], isLatest: true }),
      makeCacheableSignalKeyStore: () => ({}), makeWASocket: () => socket,
      isJidGroup: jid => jid.endsWith('@g.us'), jidNormalizedUser: jid => jid,
    });
    await wa.startWhatsAppConnection(logger);
    await assert.rejects(events({ 'connection.update': { qr: 'PRIVATE_SYNTHETIC_QR' } }), /local private pairing/);
    assert.equal(pairingClosed, true);
    assert.ok(!JSON.stringify(logs).includes('PRIVATE_SYNTHETIC_QR'));
    controls.push('missing local pairing callback closes instead of logging/exporting QR');
    let localQr;
    await wa.startWhatsAppConnection(logger, async qr => { localQr = qr; });
    await events({ 'connection.update': { qr: 'PRIVATE_SYNTHETIC_QR' } });
    assert.equal(localQr, 'PRIVATE_SYNTHETIC_QR');
    assert.ok(!JSON.stringify(logs).includes('PRIVATE_SYNTHETIC_QR'));
    controls.push('private local callback receives QR without logger or external browser');
    const chain = new Proxy(() => chain, { get: () => chain, apply: () => chain });
    class Server {
      tool(name, schema, callback) { tools.set(name, { schema, callback }); }
      resource() {}
      async connect() {}
    }
    const start = vm.runInNewContext(executable(patched.mcp) + '\n;startMcpServer', {
      McpServer: Server, StdioServerTransport: class {}, z: chain, Buffer,
      ...dbApi, sendWhatsAppMessage: wa.sendWhatsAppMessage, jidNormalizedUser: jid => jid,
    });
    await start(socket, logger, logger);
    const invoke = (name, args) => tools.get(name).callback(args);
    const context = await invoke('get_message_context', { chat_jid: chat, message_id: 'm0', before: 5, after: 5 });
    assert.notEqual(context.isError, true, context.content[0].text);
    const selectedContext = JSON.parse(context.content[0].text);
    assert.equal(selectedContext.target.chat_jid, chat);
    assert.equal(selectedContext.target.content, 'SYNTHETIC_MESSAGE');
    assert.ok([...selectedContext.before, ...selectedContext.after].every(message => message.chat_jid === chat));
    const foreignContext = await invoke('get_message_context', { chat_jid: chat, message_id: 'foreign', before: 5, after: 5 });
    assert.equal(foreignContext.isError, true);
    const unboundedContext = await invoke('get_message_context', { chat_jid: chat, message_id: 'm0', before: 51, after: 5 });
    assert.equal(unboundedContext.isError, true);
    controls.push('actual context handler binds chat plus message ID despite duplicate IDs and rejects other-chat/unbounded queries');
    const history = await invoke('list_messages', { chat_jid: chat, limit: 20, page: 0, ...bounds });
    const parsed = JSON.parse(history.content[0].text);
    assert.equal(parsed.messages.length, 20);
    assert.equal(parsed.coverage.completeHistory, false);
    assert.equal(parsed.coverage.source, 'local-synced-store');
    controls.push('actual MCP list handler returns bounded messages and explicit incomplete local coverage');
    const searched = await invoke('search_messages', { chat_jid: chat, query: 'synthetic',
      limit: 20, page: 0, ...bounds });
    assert.notEqual(searched.isError, true);
    const searchResult = JSON.parse(searched.content[0].text);
    assert.equal(searchResult.messages.length, 20);
    assert.equal(searchResult.coverage.completeHistory, false);
    assert.ok(searchResult.messages.every(message => message.chat_jid === chat
      && message.content === 'SYNTHETIC_MESSAGE'));
    insert.run('search-selected', chat, chat, 'WINDOW_CONTROL', new Date(now - 1000).toISOString(), 0);
    insert.run('search-other-chat', other, other, 'WINDOW_CONTROL', new Date(now - 500).toISOString(), 0);
    insert.run('search-outside-window', chat, chat, 'WINDOW_CONTROL', new Date(now - 10 * 86400000).toISOString(), 0);
    const windowSearch = await invoke('search_messages', {
      chat_jid: chat, query: 'WINDOW_CONTROL', limit: 100, page: 0, ...bounds,
    });
    const windowMessages = JSON.parse(windowSearch.content[0].text).messages;
    assert.equal(windowMessages.length, 1);
    assert.equal(windowMessages[0].id, 'search-selected');
    for (const invalid of [
      { chat_jid: undefined }, { after: undefined }, { before: undefined },
      { after: new Date(now - 8 * 86400000).toISOString() },
      { limit: 101 }, { page: 1001 }, { query: '' }, { query: 'x'.repeat(513) },
    ]) {
      const deniedSearch = await invoke('search_messages', {
        chat_jid: chat, query: 'synthetic', limit: 20, page: 0, ...bounds, ...invalid,
      });
      assert.equal(deniedSearch.isError, true);
    }
    const emptySearch = await invoke('search_messages', { chat_jid: chat,
      query: 'NO_MATCH', limit: 20, page: 0, ...bounds });
    assert.equal(JSON.parse(emptySearch.content[0].text).messages.length, 0);
    assert.equal(JSON.parse(emptySearch.content[0].text).coverage.completeHistory, false);
    controls.push('search shares exact chat/window/count bounds, excludes foreign/old rows and labels empty incomplete coverage');
    const sent = await invoke('send_message', { recipient: chat, message: 'APPROVED_SYNTHETIC_CONTENT' });
    assert.equal(sent.isError, undefined);
    assert.equal(calls.at(-1).options, undefined);
    const reply = await invoke('send_message', {
      recipient: chat, message: 'APPROVED_SYNTHETIC_REPLY', reply_to_message_id: 'm0',
    });
    assert.equal(reply.isError, undefined);
    assert.equal(calls.at(-1).options.quoted.key.id, 'm0');
    assert.equal(calls.at(-1).options.quoted.key.remoteJid, chat);
    assert.equal(calls.at(-1).options.quoted.message.conversation, 'SYNTHETIC_MESSAGE');
    controls.push('actual MCP send and quoted reply pass exact target/message to fake Baileys socket');
    const group = '999-111@g.us';
    db.prepare('INSERT INTO chats(jid,name) VALUES(?,?)').run(group, 'Synthetic group');
    insert.run('group-original', group, chat, 'SYNTHETIC_GROUP_MESSAGE', new Date(now - 2000).toISOString(), 0);
    const groupReply = await invoke('send_message', {
      recipient: group, message: 'SYNTHETIC_GROUP_REPLY', reply_to_message_id: 'group-original',
    });
    assert.equal(groupReply.isError, undefined);
    assert.equal(calls.at(-1).options.quoted.key.participant, chat);
    assert.equal(calls.at(-1).options.quoted.key.remoteJid, group);
    assert.equal(dbApi.getMessages(group, 20, 0, bounds.after, bounds.before).length, 1);
    controls.push('legacy hyphenated group JIDs retain history and exact-sender quoted replies');
    const count = calls.length;
    insert.run('missing-sender', group, null, 'SYNTHETIC_UNKNOWN_SENDER', new Date(now - 2000).toISOString(), 0);
    const noSender = await invoke('send_message', {
      recipient: group, message: 'NO_SEND', reply_to_message_id: 'missing-sender',
    });
    assert.equal(noSender.isError, true);
    assert.equal(calls.length, count);
    socket.user = null;
    const disconnected = await invoke('send_message', { recipient: chat, message: 'NO_SEND' });
    assert.equal(disconnected.isError, true);
    assert.equal(calls.length, count);
    socket.user = { id: 'SYNTHETIC' };
    controls.push('unknown group sender and disconnected account refuse before transport');
    const denied = await invoke('send_message', {
      recipient: chat, message: 'NO_SEND', reply_to_message_id: 'foreign',
    });
    assert.equal(denied.isError, true);
    assert.equal(calls.length, count);
    insert.run('media', chat, chat, '[Image] synthetic caption', new Date(now - 2000).toISOString(), 0);
    const media = await invoke('send_message', {
      recipient: chat, message: 'NO_SEND', reply_to_message_id: 'media',
    });
    assert.equal(media.isError, true);
    assert.equal(calls.length, count, 'do not fabricate a media quote from a stored summary');
    const badRecipient = await invoke('send_message', { recipient: 'not-a-jid', message: 'NO_SEND' });
    assert.equal(badRecipient.isError, true);
    assert.equal(calls.length, count);
    controls.push('wrong-chat quote, unreconstructable media quote and invalid recipient refuse before send');
    insert.run('large', chat, chat, 'x'.repeat(70000), new Date(now - 500).toISOString(), 0);
    const oversized = await invoke('list_messages', { chat_jid: chat, limit: 20, page: 0, ...bounds });
    assert.equal(oversized.isError, true);
    const oversizedSearch = await invoke('search_messages', {
      chat_jid: chat, query: 'xxx', limit: 20, page: 0, ...bounds,
    });
    assert.equal(oversizedSearch.isError, true);
    controls.push('64KiB UTF-8 output ceiling rejects oversized history explicitly');
    socket.sendMessage = async () => ({ key: {} });
    const unacknowledged = await invoke('send_message', { recipient: chat, message: 'SYNTHETIC_NO_ACK' });
    assert.equal(unacknowledged.isError, true);
    controls.push('missing actual outgoing message ID cannot report successful send');
    assert.ok(!JSON.stringify(logs).includes('APPROVED_SYNTHETIC'));
    db.close();
    const failure = await invoke('list_messages', { chat_jid: chat, limit: 20, page: 0, ...bounds });
    assert.equal(failure.isError, true);
    const searchFailure = await invoke('search_messages', {
      chat_jid: chat, query: 'synthetic', limit: 20, page: 0, ...bounds,
    });
    assert.equal(searchFailure.isError, true);
    controls.push('actual database failure is MCP error, never empty success');
    const digest = value => crypto.createHash('sha256').update(value).digest('hex');
    return { status: 'passed', revision: patched.revision, controls,
      sourceSha256: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, digest(value)])),
      generatedSha256: Object.fromEntries(['mcp', 'database', 'whatsapp'].map(key => [key, digest(patched[key])])),
      qualifierSha256: digest(fs.readFileSync(__filename)),
      scope: 'Generated actual handlers/database with in-memory SQLite and fake MCP/Baileys; no pairing/account/socket/native approval qualification' };
  } finally {
    if (db.isOpen) db.close();
  }
}

module.exports = { qualify };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--source-directory') {
    console.error('Usage: qualify-whatsapp-candidate.cjs --source-directory <pinned-src>');
    process.exitCode = 1;
  } else {
    const input = Object.fromEntries(['mcp', 'database', 'whatsapp'].map(name => [
      name, fs.readFileSync(path.join(args[1], `${name}.ts`)),
    ]));
    qualify(input).then(result => console.log(JSON.stringify(result, null, 2)))
      .catch(error => { console.error(error); process.exitCode = 1; });
  }
}
