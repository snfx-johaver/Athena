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

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
