'use strict';

const READ_TOOLS = new Set([
  'whatsapp__list_chats', 'whatsapp__list_messages', 'whatsapp__search_messages',
]);
const MAX_CHAT_PAGES = 3;
const CONVERSATION_JID = /^[0-9]+(?::[0-9]+)?@(s\.whatsapp\.net|lid|g\.us)$/;

function refused(message) {
  return { ok: false, isError: true, reason: 'tool_error', text: message };
}

function parseChats(text) {
  const value = String(text || '').replace(/\r\n/g, '\n').trim();
  if (/^No accessible chats found(?: matching "[^\n]*")?\./.test(value)) {
    return { chats: [], count: 0, accessibleEmpty: true };
  }
  const header = value.match(/^Conversations \((\d+)\)(?: \(page \d+\))?:\n\n/);
  if (!header) return null;
  const body = value.slice(header[0].length)
    .replace(/\n\nMore chats may be available [^\n]*$/, '');
  const blocks = body.split(/\n\n(?=\[(?:Chat|Group)\] )/);
  if (blocks.length !== Number(header[1])) return null;
  const chats = [];
  for (const block of blocks) {
    const match = block.match(/^\[(Chat|Group)\] ([^\n]+)\n     Last: ([^\n]*)\n     JID: ([^\n]+)$/);
    if (!match) return null;
    const jid = match[4].match(/^(\S+@(?:s\.whatsapp\.net|lid|g\.us|newsletter|broadcast))(?=\s|$)/);
    if (!jid) return null;
    chats.push({
      kind: match[1] === 'Group' ? 'group' : 'chat',
      name: match[2].replace(/ \(\d+ unread\)$/, ''),
      jid: jid[1],
      lastActivity: match[3],
    });
  }
  return { chats, count: Number(header[1]), accessibleEmpty: false };
}

async function readConversations(name, args, call) {
  if (!READ_TOOLS.has(name)) return call(name, args);
  if (name !== 'whatsapp__list_chats') {
    if (!CONVERSATION_JID.test(String(args.chat || ''))) {
      return refused('WhatsApp Channels/Updates are excluded. Use list_chats first and supply an exact '
        + 'personal or group conversation JID as chat. Unscoped search and fuzzy names cannot establish '
        + 'conversation-only coverage and are not executed.');
    }
    return call(name, args);
  }
  const requestedLimit = args.limit === undefined ? 20 : args.limit;
  const startPage = args.page === undefined ? 0 : args.page;
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100
      || !Number.isInteger(startPage) || startPage < 0) {
    return refused('WhatsApp conversation reads require an integer limit from 1 to 100 and a nonnegative page.');
  }
  // A one-row first page otherwise keeps returning only the newest update.
  const pageLimit = startPage === 0 ? Math.max(20, requestedLimit) : requestedLimit;
  const chats = [];
  let excludedUpdates = 0;
  let pagesRead = 0;
  let hasMore = true;
  let accessibleEmpty = false;
  for (let page = startPage; pagesRead < MAX_CHAT_PAGES; page += 1) {
    const response = await call(name, { ...args, limit: pageLimit, page });
    if (!response || response.ok !== true || response.isError === true) return response;
    const parsed = parseChats(response.text);
    if (!parsed) {
      return refused('WhatsApp conversation identity could not be verified from the connector response. '
        + 'No chat preview or message summary is being returned.');
    }
    pagesRead += 1;
    accessibleEmpty = parsed.accessibleEmpty;
    for (const chat of parsed.chats) {
      if (CONVERSATION_JID.test(chat.jid)) chats.push(chat);
      else excludedUpdates += 1;
    }
    hasMore = parsed.count === pageLimit;
    if (chats.length >= requestedLimit || !hasMore) break;
  }
  return {
    ok: true,
    isError: false,
    text: JSON.stringify({
      conversationOnly: true,
      chats: chats.slice(0, requestedLimit),
      coverage: {
        startPage, pagesRead, pageLimit, excludedUpdates,
        incomplete: hasMore || accessibleEmpty || chats.length > requestedLimit,
        nextRead: hasMore ? { limit: pageLimit, page: startPage + pagesRead } : null,
        note: 'Checked connector pages only, not all received messages. Last-activity previews '
          + 'may be outgoing; use list_messages and compare timestamps/direction for received messages.',
      },
    }),
  };
}

module.exports = { readConversations };
