'use strict';

// Regression probe for the MCP hub's response framing.
//
// THE DEFECT THIS EXISTS FOR IS NOT HYPOTHETICAL. It was hit while building the
// feature, twice, in two different ways.
//
// The hub speaks JSON-RPC 2.0 over MCP's Streamable HTTP transport. Measured
// against the live hub at 192.168.1.5:10550, a plain POST comes back with
// Content-Type text/event-stream and a body that begins:
//
//     event: message
//     data: {"result":{...}}
//
// So `JSON.parse(await resp.text())` — the obvious implementation, and the one
// anyone writes first — throws on EVERY call. Not on an edge case. On all of
// them.
//
// The second attempt is worse, because it works. `body.split('data: ')[1]`
// parses the real response correctly and looks finished. But `data: ` is a LINE
// PREFIX, not a delimiter: any tool description containing that substring
// splits the payload at the wrong place and yields either a parse error or,
// far worse, a truncated object. This hub ships 175 tool descriptions written
// by nine different servers. The probability that none of them ever contains
// the string "data: " is not a property anyone controls, and the failure would
// arrive as "MCP randomly stopped working" long after this code was last read.
//
// The third trap is "take everything from the first {". Correct for a
// single-event body and wrong the moment there are two, because the trailing
// `\n\nevent: message\ndata: {...}` is swallowed into the parse.
//
// And the quiet one: a blank or unparseable body must be an ERROR, never an
// empty object. `{}` would present a broken hub as a working hub that happens
// to offer nothing, which at every layer above is indistinguishable from
// success. Blank output is CANNOT TELL, not a pass.
//
// Run: node tests/mcp-client-framing.js

const {
  DEFAULT_TIMEOUT_MS,
  callTool,
  clearCatalogueCache,
  initialize,
  listTools,
  listToolsCached,
  rpc,
  parseJsonRpcBody,
  extractContentText,
  extractSemanticToolError,
  REASONS,
} = require('../lib/mcpClient');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.log(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}
function throws(fn, name) {
  let threw = false;
  try { fn(); } catch (e) { threw = true; }
  ok(threw, name, 'expected a throw, got a value');
}

console.log('\nMCP framing\n');
ok(DEFAULT_TIMEOUT_MS === 20000, 'the MCP client default is twenty seconds');

// --- the shape the live hub actually returns ------------------------------
const LIVE = 'event: message\ndata: {"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},'
  + '"serverInfo":{"name":"mcp-hub","version":"1.0.0"}},"jsonrpc":"2.0","id":1}\n\n';

const live = parseJsonRpcBody(LIVE);
ok(live.result.serverInfo.name === 'mcp-hub', 'SSE-framed POST body parses');
ok(live.result.protocolVersion === '2024-11-05', 'framed payload survives intact');

// --- a hub that answers plain JSON instead --------------------------------
// Not every MCP server frames its responses; the spec permits application/json.
// Supporting only the framed form would work against this hub and fail against
// the next one an operator adds, which is a configuration-dependent bug.
const plain = parseJsonRpcBody('{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}');
ok(Array.isArray(plain.result.tools), 'unframed JSON body parses');

// --- THE SPLIT TRAP --------------------------------------------------------
// A tool description containing the literal "data: ". The naive splitter
// returns a fragment here; this must not.
const POISON = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"tools":['
  + '{"name":"postgres__query","description":"Run SQL. Example output: data: rows returned"}]}}\n\n';
const poison = parseJsonRpcBody(POISON);
ok(poison.result.tools.length === 1, 'a description containing "data: " does not split the payload');
ok(poison.result.tools[0].description.includes('data: rows returned'),
  'the description survives verbatim',
  JSON.stringify(poison.result.tools[0]));

// --- multiple events in one body ------------------------------------------
// "Parse from the first brace" fails here. The JSON-RPC answer must still be
// found, and found by its content rather than by its position.
const MULTI = ': keep-alive\n\nevent: ping\ndata: {"note":"not an rpc frame"}\n\n'
  + 'event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n\n';
const multi = parseJsonRpcBody(MULTI);
ok(multi.result && multi.result.ok === true,
  'the RPC frame is found among unrelated events',
  JSON.stringify(multi));

// A frame with neither `result` nor `error` is not an answer. Returning it
// would hand the caller an object that passes every truthiness check and
// contains nothing it asked for.
ok(!Object.prototype.hasOwnProperty.call(multi, 'note'), 'a non-RPC frame is not mistaken for the answer');

// --- error responses are answers too ---------------------------------------
const errored = parseJsonRpcBody('event: message\ndata: {"jsonrpc":"2.0","id":2,"error":{"code":-32601,"message":"Method not found"}}\n');
ok(errored.error.message === 'Method not found', 'a JSON-RPC error frame is returned, not thrown past');

// --- data: with no space ---------------------------------------------------
// The SSE grammar makes the space after the colon optional. A parser that
// requires it silently sees zero data lines and reports an empty body.
const tight = parseJsonRpcBody('event: message\ndata:{"jsonrpc":"2.0","id":3,"result":{"tight":true}}\n');
ok(tight.result.tight === true, '"data:" without a space is still a data line');

// --- CANNOT TELL is not a pass ---------------------------------------------
throws(() => parseJsonRpcBody(''), 'an empty body throws rather than returning {}');
throws(() => parseJsonRpcBody('   \n\n  '), 'a whitespace-only body throws');
throws(() => parseJsonRpcBody('event: message\ndata: not json\n\n'), 'an unparseable payload throws');
throws(() => parseJsonRpcBody('<html>503 Service Unavailable</html>'), 'an HTML error page throws');
throws(() => parseJsonRpcBody(undefined), 'a missing body throws');

let reason = null;
try { parseJsonRpcBody(''); } catch (e) { reason = e.reason; }
ok(reason === REASONS.BAD_BODY, 'the throw carries a machine-readable reason', String(reason));

// --- content flattening ----------------------------------------------------
// The measured live call: homeassistant__get_version returned a single text
// block reading "2026.9.2".
ok(extractContentText({ content: [{ type: 'text', text: '2026.9.2' }] }) === '2026.9.2',
  'a text content block flattens to its text');
ok(extractContentText({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }) === 'a\nb',
  'multiple text blocks are joined');

// A camera snapshot and a tool that returned nothing must not look identical to
// the model. UniFi Protect is 18 of the tools behind this hub.
const imageOnly = extractContentText({ content: [{ type: 'image', data: 'AAAA' }] });
ok(imageOnly.includes('image'), 'a non-text block is named rather than dropped', imageOnly);
ok(extractContentText({ content: [] }) === '(tool returned no content)',
  'an empty result says so instead of returning an empty string');
ok(extractContentText({ structuredContent: { version: '2026.9.2' } }).includes('2026.9.2'),
  'structuredContent is read when there are no content blocks');
ok(extractSemanticToolError('{"error":"HTTP error: 404 - Not Found"}') === 'HTTP error: 404 - Not Found',
  'an MCP text block containing an error object is not success');
ok(extractSemanticToolError('{"entity_id":"light.office_joris","state":"on"}') === null,
  'a normal Home Assistant entity response is not mistaken for an error');

async function conversationReads() {
  const server = { url: 'http://hub.invalid/mcp' };
  const requests = [];
  const row = (jid, name = 'Sample', kind = 'Chat') =>
    `[${kind}] ${name}\n     Last: 2026-10-12, 10:00:00 | 1 messages: private preview\n     JID: ${jid} (User)`;
  const page = rows => `Conversations (${rows.length}):\n\n${rows.join('\n\n')}`
    + (rows.length === 20 ? '\n\nMore chats may be available - use page=1.' : '');
  let responseText = page([
    row('123@newsletter', 'Channel update'),
    row('456@s.whatsapp.net', 'Personal'),
    row('789@g.us', 'Group', 'Group'),
    row('987@lid', 'Linked identity'),
    row('status@broadcast', 'Status'),
  ]);
  const fetchImpl = async (_url, options) => {
    requests.push(JSON.parse(options.body).params);
    return {
      ok: true,
      text: async () => JSON.stringify({
        result: { content: [{ type: 'text', text: responseText }] },
      }),
    };
  };
  const read = (name, args) => callTool(server, name, args, { fetchImpl });
  const result = await read('whatsapp__list_chats', { limit: 1 });
  const filtered = JSON.parse(result.text);
  ok(result.ok && filtered.chats.length === 1 && filtered.chats[0].jid === '456@s.whatsapp.net',
    'newer channel updates cannot replace the latest ordinary chat');
  ok(!/newsletter|Channel update|broadcast/.test(result.text) && filtered.coverage.excludedUpdates === 2,
    'channel and status content is removed before synthesis, not merely annotated');
  ok(filtered.coverage.incomplete && /outgoing/.test(filtered.coverage.note),
    'limited activity previews do not claim full received-message coverage');
  const mixed = JSON.parse((await read('whatsapp__list_chats', {})).text);
  ok(mixed.chats.map(chat => chat.jid).join(',') === '456@s.whatsapp.net,789@g.us,987@lid',
    'personal, group and linked-identity chats survive filtering');
  let pageCalls = 0;
  const pagedFetch = async (_url, options) => {
    const args = JSON.parse(options.body).params.arguments;
    pageCalls += 1;
    const rows = args.page === 0
      ? Array.from({ length: 20 }, (_, i) => row(`${i}@newsletter`))
      : [row('456@s.whatsapp.net')];
    return { ok: true, text: async () => JSON.stringify({ result: { content: [{ type: 'text', text: page(rows) }] } }) };
  };
  const paged = await callTool(server, 'whatsapp__list_chats', { limit: 1 }, { fetchImpl: pagedFetch });
  ok(pageCalls === 2 && JSON.parse(paged.text).chats[0].jid === '456@s.whatsapp.net',
    'a channel-only first page is followed by a bounded conversation page');
  pageCalls = 0;
  const allUpdates = await callTool(server, 'whatsapp__list_chats', { limit: 1 }, {
    fetchImpl: async () => {
      pageCalls += 1;
      return { ok: true, text: async () => JSON.stringify({
        result: { content: [{ type: 'text', text: page(Array.from({ length: 20 }, (_, i) => row(`${i}@newsletter`))) }] },
      }) };
    },
  });
  const empty = JSON.parse(allUpdates.text);
  ok(pageCalls === 3 && empty.chats.length === 0 && empty.coverage.incomplete
      && empty.coverage.nextRead.page === 3,
  'three channel-only pages stop with incomplete scope, not a global no-messages claim');
  for (const args of [{ chat: '123@newsletter' }, { chat: 'status@broadcast' }, { chat: 'Channel update' }, {}]) {
    const before = requests.length;
    const refused = await read('whatsapp__search_messages', { query: 'test', ...args });
    ok(!refused.ok && refused.isError && requests.length === before,
      `unsafe or unscoped search is refused before transport: ${args.chat || 'no chat'}`);
  }
  const before = requests.length;
  const refused = await read('whatsapp__list_messages', { chat: '123@newsletter' });
  ok(!refused.ok && requests.length === before, 'direct channel reads never execute');
  responseText = 'Messages from Personal (1):\n\n[2026-10-12] You\n  ID: sample\n  Read: yes\n  outgoing';
  const messages = await read('whatsapp__list_messages', { chat: '456@s.whatsapp.net' });
  ok(messages.ok && messages.text === responseText,
    'conversation message timestamps and outgoing direction are preserved');
  const search = await read('whatsapp__search_messages', { query: 'test', chat: '789@g.us' });
  ok(search.ok && requests[requests.length - 1].arguments.chat === '789@g.us',
    'scoped group search retains its exact conversation identity');
  for (const malformed of ['Conversations (1):\n\n[Chat] Secret\n     Last: now\n     JID: unknown',
    'Conversations (2):\n\n' + row('123@newsletter'), 'unclassified private response']) {
    responseText = malformed;
    const invalid = await read('whatsapp__list_chats', {});
    ok(!invalid.ok && !invalid.text.includes('Secret') && !invalid.text.includes('private response'),
      'unverifiable response shapes fail without leaking unclassified preview content');
  }
  const count = requests.length;
  const invalid = await read('whatsapp__list_chats', { limit: 0 });
  ok(!invalid.ok && requests.length === count, 'invalid pagination cannot silently reset to defaults');
}

async function authenticatedTransport() {
  const assert = require('node:assert/strict');
  const first = { id: 'one', name: 'One', url: 'https://one.invalid/mcp',
    enabled: true, bearerToken: 'fixture-first-token' };
  const second = { id: 'two', name: 'Two', url: 'https://two.invalid/mcp',
    enabled: true, bearerToken: 'fixture-second-token' };
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    const { method } = JSON.parse(options.body);
    return { ok: true, text: async () => JSON.stringify({ result: method === 'tools/list'
      ? { tools: [{ name: 'sample', inputSchema: { type: 'object' } }] }
      : { content: [{ type: 'text', text: 'ok' }] } }) };
  };
  await initialize(first.url, { fetchImpl, bearerToken: first.bearerToken });
  assert.strictEqual(requests[0].options.headers.Authorization, 'Bearer fixture-first-token');
  const catalogue = await listTools([first, second], { fetchImpl });
  assert.strictEqual(catalogue.ok, true);
  assert.deepStrictEqual(requests.slice(1).map(r => r.options.headers.Authorization),
    ['Bearer fixture-first-token', 'Bearer fixture-second-token']);
  for (const { options } of requests) assert.strictEqual(options.redirect, 'error');
  await callTool(first, 'sample', {}, { fetchImpl });
  assert.strictEqual(requests.at(-1).options.headers.Authorization, 'Bearer fixture-first-token');
  await listTools([{ ...first, bearerToken: undefined }], { fetchImpl, bearerToken: 'fixture-legacy-token' });
  assert.strictEqual(requests.at(-1).options.headers.Authorization, 'Bearer fixture-legacy-token');
  clearCatalogueCache();
  await listToolsCached([first], { fetchImpl });
  const before = requests.length;
  await listToolsCached([first], { fetchImpl });
  assert.strictEqual(requests.length, before);
  const rotated = await listToolsCached([{ ...first, bearerToken: 'fixture-rotated-token' }], { fetchImpl });
  assert.strictEqual(requests.length, before + 1);
  assert.strictEqual(requests.at(-1).options.headers.Authorization, 'Bearer fixture-rotated-token');
  await callTool(Object.values(rotated.routes)[0], 'sample', {}, { fetchImpl });
  assert.strictEqual(requests.at(-1).options.headers.Authorization, 'Bearer fixture-rotated-token');
  const rejected = await listTools([first], { fetchImpl: async () => ({ ok: false, status: 401 }) });
  assert.strictEqual(rejected.ok, false);
  assert.strictEqual(rejected.tools.length, 0);
  for (const fetchImpl of [
    async () => { throw new Error('Rejected fixture-first-token'); },
    async () => ({ ok: true, text: async () => JSON.stringify({ error: {
      message: 'Rejected fixture-first-token',
    } }) }),
  ]) {
    const rejected = await rpc(first.url, 'tools/list', {}, { fetchImpl, bearerToken: first.bearerToken });
    assert.strictEqual(rejected.ok, false);
    assert.ok(!JSON.stringify(rejected).includes(first.bearerToken));
  }
  clearCatalogueCache();
  console.log('  MCP per-server authentication, token rotation, redirect protection and rejecting controls passed');
}

conversationReads().then(authenticatedTransport).then(() => {
  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exit(fail === 0 ? 0 : 1);
}).catch(error => {
  console.error(error);
  process.exit(1);
});
