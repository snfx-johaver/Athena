'use strict';
const crypto = require('node:crypto');

const REVISION = 'ce9b144a2327d44f4288ee400503e2dc06c7d2d5';
const PINS = {
  mcp: 'd1d8b884532818fe78519fabd739c02793fb05c5a146793f99af918f0c393aa8',
  database: '38c9923b799e2c6acc2accac474003f19faa099a3ea5f2b4ff113c57d4b0c222',
  whatsapp: '7d1d4922b5d0c18e1fb8a384743419bab5fed308cfb3d844cf43f58423c1213d',
};
function once(source, before, after) {
  const first = source.indexOf(before);
  if (first < 0 || source.indexOf(before, first + before.length) >= 0) {
    throw new Error('Pinned WhatsApp patch anchor is missing or ambiguous');
  }
  return source.slice(0, first) + after + source.slice(first + before.length);
}
function section(source, first, last, replacement) {
  const start = source.indexOf(first);
  const end = source.indexOf(last, start + first.length);
  if (start < 0 || end < 0) throw new Error('Pinned WhatsApp source section missing');
  return once(source, source.slice(start, end), replacement);
}

function remediateWhatsAppCandidate(input) {
  const files = {};
  for (const [name, expected] of Object.entries(PINS)) {
    const bytes = input?.[name];
    if (!Buffer.isBuffer(bytes) || crypto.createHash('sha256').update(bytes).digest('hex') !== expected) {
      throw new Error(`WhatsApp ${name} source does not match reviewed ${REVISION}`);
    }
    files[name] = bytes.toString('utf8');
  }
  let { mcp, database, whatsapp } = files;
  whatsapp = once(whatsapp, 'import open from "open";\n', '');
  whatsapp = once(whatsapp, '  logger: P.Logger\n): Promise<WhatsAppSocket>', [
    '  logger: P.Logger,',
    '  onPairingCode?: (qr: string) => Promise<void>',
    '): Promise<WhatsAppSocket>',
  ].join('\n'));
  whatsapp = section(whatsapp, '      if (qr) {', '\n      if (connection === "close")', [
    '      if (qr) {',
    '        if (!onPairingCode) {',
    '          sock.end(new Error("A local private pairing handler is required"));',
    '          throw new Error("A local private pairing handler is required");',
    '        }',
    '        await onPairingCode(qr);',
    '      }\n',
  ].join('\n'));
  whatsapp = once(whatsapp, '          startWhatsAppConnection(logger);',
    '          await startWhatsAppConnection(logger, onPairingCode);');
  whatsapp = once(whatsapp, '    shouldIgnoreJid: (jid) => isJidGroup(jid),',
    '    shouldIgnoreJid: (jid) => jid.endsWith("@broadcast") || jid.endsWith("@newsletter"),');
  whatsapp = once(whatsapp, '  text: string\n): Promise<proto.WebMessageInfo | void>', [
    '  text: string,',
    '  quoted?: WAMessage',
    '): Promise<proto.WebMessageInfo | void>',
  ].join('\n'));
  whatsapp = once(whatsapp, '    const result = await sock.sendMessage(normalizedJid, { text: text });',
    '    const result = await sock.sendMessage(normalizedJid, { text }, quoted ? { quoted } : undefined);');
  whatsapp = once(whatsapp,
    '      `Sending message to ${recipientJid}: ${text.substring(0, 50)}...`',
    '      "Sending an explicitly requested WhatsApp message"');
  whatsapp = once(whatsapp,
    '              `Storing message: ${parsed.content.substring(0, 50)}...`',
    '              "Storing received WhatsApp message"');

  database = section(database, 'export function getMessages(\n', 'export function getChats(\n', `
function historyParameters(
  chatJid: string, limit: number, page: number,
  after?: string, before?: string,
): [string, string, string, number, number] {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100
      || !Number.isSafeInteger(page) || page < 0 || page > 1000) {
    throw new Error("History requires limit 1..100 and page 0..1000");
  }
  const lower = Date.parse(after ?? ""), upper = Date.parse(before ?? "");
  if (!Number.isFinite(lower) || !Number.isFinite(upper)
      || lower >= upper || upper - lower > 7 * 86400000
      || upper > Date.now() + 60000) {
    throw new Error("History requires a valid explicit time window of at most seven days");
  }
  if (!/^(?:[0-9]+(?::[0-9]+)?@(?:s\\.whatsapp\\.net|lid)|[0-9]+(?:-[0-9]+)?@g\\.us)$/.test(chatJid)) {
    throw new Error("History requires an exact personal or group chat JID");
  }
  return [chatJid, new Date(lower).toISOString(), new Date(upper).toISOString(), limit, page * limit];
}

export function getMessages(
  chatJid: string, limit: number = 20, page: number = 0,
  after?: string, before?: string,
): Message[] {
  const parameters = historyParameters(chatJid, limit, page, after, before);
  const db = getDb();
  const rows = db.prepare(
    "SELECT m.*, c.name AS chat_name FROM messages m JOIN chats c ON m.chat_jid=c.jid " +
    "WHERE m.chat_jid=? AND m.timestamp>=? AND m.timestamp<? " +
    "ORDER BY m.timestamp DESC, m.id DESC LIMIT ? OFFSET ?"
  ).all(...parameters) as any[];
  return rows.map(rowToMessage);
}

export function getMessageForReply(chatJid: string, messageId: string): Message {
  const row = getDb().prepare(
    "SELECT * FROM messages WHERE chat_jid=? AND id=?"
  ).get(chatJid, messageId);
  if (!row) throw new Error("Reply message was not found in the selected chat");
  return rowToMessage(row);
}

`);
  database = section(database, 'export function searchMessages(\n', 'export function closeDatabase()', `
export function searchMessages(
  searchQuery: string, chatJid: string, limit: number = 10, page: number = 0,
  after?: string, before?: string,
): Message[] {
  if (typeof searchQuery !== "string" || !searchQuery.trim() || searchQuery.length > 512) {
    throw new Error("Search requires text of at most 512 characters");
  }
  const [chat, lower, upper, count, offset] = historyParameters(chatJid, limit, page, after, before);
  const rows = getDb().prepare(
    "SELECT m.*, c.name AS chat_name FROM messages m JOIN chats c ON m.chat_jid=c.jid " +
    "WHERE m.chat_jid=? AND m.timestamp>=? AND m.timestamp<? " +
    "AND instr(lower(m.content),lower(?))>0 " +
    "ORDER BY m.timestamp DESC, m.id DESC LIMIT ? OFFSET ?"
  ).all(chat, lower, upper, searchQuery, count, offset) as any[];
  return rows.map(rowToMessage);
}

`);
  // Query errors must reach the existing MCP isError handler, not become empty history.
  database = database.replace(/    return \[\];/g, '    throw error;');
  database = once(database, '    return null;\n  }\n}\n\nexport function getMessagesAround',
    '    throw error;\n  }\n}\n\nexport function getMessagesAround');
  database = once(database, '    console.error("Error getting messages around:", error);\n    return result;',
    '    console.error("Error getting messages around:", error);\n    throw error;');
  database = database.replace(/const offset = page \* limit;/g, [
    'if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100',
    '        || !Number.isSafeInteger(page) || page < 0 || page > 1000) throw new Error("Invalid bounded page");',
    '    const offset = page * limit;',
  ].join('\n'));
  // Context queries already have fixed LIMITs; bound both caller-supplied sides too.
  database = once(database, 'export function getMessagesAround(\n  messageId: string,',
    'export function getMessagesAround(\n  selectedChatJid: string,\n  messageId: string,');
  database = once(database, 'WHERE m.id = ? -- Positional parameter 1',
    'WHERE m.chat_jid = ? AND m.id = ? -- Exact chat and message identity');
  database = once(database, 'const targetRow = targetStmt.get(messageId)',
    'const targetRow = targetStmt.get(selectedChatJid, messageId)');
  const aroundStart = database.indexOf('export function getMessagesAround(');
  const aroundDb = database.indexOf('  const db = getDb();', aroundStart);
  if (aroundDb < 0) throw new Error('Missing context query boundary');
  database = database.slice(0, aroundDb) + [
    '  if (![before, after].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 50)) {',
    '    throw new Error("Context requires before/after counts 0..50");',
    '  }\n',
  ].join('\n') + database.slice(aroundDb);

  mcp = once(mcp, '  getMessages,\n', '  getMessages,\n  getMessageForReply,\n');
  mcp = once(mcp, '    "get_message_context",\n    {',
    '    "get_message_context",\n    {\n      chat_jid: z.string().min(1).describe("Exact chat JID containing the target message"),');
  mcp = once(mcp, '    async ({ message_id, before, after }) => {',
    '    async ({ chat_jid, message_id, before, after }) => {');
  mcp = once(mcp, 'getMessagesAround(message_id, before, after)',
    'getMessagesAround(chat_jid, message_id, before, after)');
  mcp = once(mcp, 'function formatDbMessageForJson', [
    'function boundedJson(value: unknown): string {',
    '  const text = JSON.stringify(value, null, 2);',
    '  if (Buffer.byteLength(text, "utf8") > 65536) throw new Error("Result exceeds 64KiB; narrow the query");',
    '  return text;',
    '}\n',
    'function formatDbMessageForJson',
  ].join('\n'));
  mcp = mcp.replace(/JSON\.stringify\((\w+), null, 2\)/g, (match, name) =>
    name === 'value' ? match : `boundedJson(${name})`);
  mcp = mcp.replace(/\.positive\(\)/g, '.positive().max(100)');
  mcp = mcp.replace(/\.nonnegative\(\)/g, '.nonnegative().max(1000)');
  mcp = once(mcp, '    async ({ chat_jid, limit, page }) => {', '    async ({ chat_jid, limit, page, after, before }) => {');
  mcp = once(mcp, '        const messages = getMessages(chat_jid, limit, page);',
    '        const messages = getMessages(chat_jid, limit, page, after, before);');
  const listStart = mcp.indexOf('    "list_messages",');
  const listHandler = mcp.indexOf('    async ({ chat_jid, limit, page, after, before })', listStart);
  const schemaEnd = mcp.lastIndexOf('    },\n', listHandler);
  mcp = mcp.slice(0, schemaEnd) + [
    '      after: z.string().datetime().describe("Inclusive ISO UTC lower time bound"),',
    '      before: z.string().datetime().describe("Exclusive ISO UTC upper bound; window at most seven days"),',
  ].join('\n') + '\n' + mcp.slice(schemaEnd);
  mcp = section(mcp, '        if (!messages.length && page === 0) {', '        const formattedMessages =', '');
  const listEnd = mcp.indexOf('    "list_chats",', listStart);
  if (listStart < 0 || listEnd <= listStart) throw new Error('Missing bounded history tool section');
  const listBody = mcp.slice(listStart, listEnd);
  mcp = once(mcp, listBody, once(listBody, 'text: boundedJson(formattedMessages),', [
    'text: boundedJson({ messages: formattedMessages, coverage: {',
    '                source: "local-synced-store", completeHistory: false,',
    '                after, before, page, limit, pageFull: messages.length === limit,',
    '                note: "Only locally synced messages in the requested window; no claim of account-wide completeness",',
    '              } }),',
  ].join('\n')));
  mcp = once(mcp, '      message: z.string().min(1).describe("The text message to send"),', [
    '      message: z.string().min(1).max(4096).describe("The text message to send"),',
    '      reply_to_message_id: z.string().min(1).max(256).optional().describe("Quote an exact stored message ID in this recipient chat"),',
  ].join('\n'));
  mcp = once(mcp, '    async ({ recipient, message }) => {',
    '    async ({ recipient, message, reply_to_message_id }) => {');
  mcp = once(mcp, 'if (!normalizedRecipient.includes("@")) {',
    'if (!/^(?:[0-9]+(?::[0-9]+)?@(?:s\\.whatsapp\\.net|lid)|[0-9]+(?:-[0-9]+)?@g\\.us)$/.test(normalizedRecipient)) {');
  mcp = once(mcp, '        const result = await sendWhatsAppMessage(', [
    '        const original = reply_to_message_id ? getMessageForReply(normalizedRecipient, reply_to_message_id) : undefined;',
    '        if (original && /^\\[(Image|Video|Document|Audio|Sticker|Location|Contact|Poll)\\]/.test(original.content)) {',
    '          throw new Error("Stored media summary cannot reconstruct an exact quoted message");',
    '        }',
    '        if (original && normalizedRecipient.endsWith("@g.us") && !original.is_from_me && !original.sender) {',
    '          throw new Error("Stored group reply has no authoritative sender");',
    '        }',
    '        const quoted = original ? { key: { remoteJid: normalizedRecipient, id: original.id,',
    '          fromMe: original.is_from_me, ...(original.sender ? { participant: original.sender } : {}) },',
    '          message: { conversation: original.content } } : undefined;',
    '        const result = await sendWhatsAppMessage(',
  ].join('\n'));
  mcp = once(mcp, '          message,\n        );', '          message,\n          quoted,\n        );');
  mcp = section(mcp, '    "search_messages",\n', '  server.resource("db_schema"', [
    '    "search_messages",',
    '    {',
    '      query: z.string().min(1).max(512),',
    '      chat_jid: z.string().min(1).describe("Exact chat JID; never account-wide search"),',
    '      after: z.string().datetime().describe("Inclusive ISO UTC lower bound"),',
    '      before: z.string().datetime().describe("Exclusive ISO UTC upper bound; at most seven days"),',
    '      limit: z.number().int().positive().max(100).optional().default(10),',
    '      page: z.number().int().nonnegative().max(1000).optional().default(0),',
    '    },',
    '    async ({ chat_jid, query, limit, page, after, before }) => {',
    '      try {',
    '        const messages = searchMessages(query, chat_jid, limit, page, after, before);',
    '        return { content: [{ type: "text", text: boundedJson({',
    '          messages: messages.map(formatDbMessageForJson), coverage: {',
    '            source: "local-synced-store", completeHistory: false,',
    '            after, before, page, limit, pageFull: messages.length === limit,',
    '            note: "Only locally synced messages in the requested chat and window",',
    '          },',
    '        }) }] };',
    '      } catch {',
    '        mcpLogger.error("Bounded WhatsApp search failed");',
    '        return { isError: true, content: [{ type: "text",',
    '          text: "Bounded WhatsApp search failed; check exact chat, time window and result limits",',
    '        }] };',
    '      }',
    '    },',
    '  );',
    '',
  ].join('\n'));
  return { revision: REVISION, mcp, database, whatsapp };
}

module.exports = { remediateWhatsAppCandidate, REVISION, PINS };

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4 || args[0] !== '--source-directory' || args[2] !== '--output-directory') {
      throw new Error('Usage: remediate-whatsapp-candidate.cjs --source-directory <pinned-src> --output-directory <new-directory>');
    }
    const fs = require('node:fs'), path = require('node:path');
    const input = Object.fromEntries(Object.keys(PINS).map(name => [
      name, fs.readFileSync(path.join(args[1], `${name}.ts`)),
    ]));
    const output = remediateWhatsAppCandidate(input);
    fs.mkdirSync(args[3], { mode: 0o700 });
    for (const name of Object.keys(PINS)) {
      fs.writeFileSync(path.join(args[3], `${name}.ts`), output[name], { flag: 'wx', mode: 0o600 });
    }
    console.log('Created remediated source only. No installation, pairing, channel change or send occurred.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
