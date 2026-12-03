'use strict';

const { createHmac, randomBytes } = require('node:crypto');
const GRAPH = 'https://graph.microsoft.com/v1.0/me';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const PERSONAL_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
const MAX_RESPONSE = 4 * 1024 * 1024;
const MAX_ATTACHMENT = 2 * 1024 * 1024;
const GMAIL_PART_FIELDS = (() => {
  let fields = 'partId,mimeType,filename,headers(name,value),body(size,attachmentId)';
  for (let depth = 0; depth < 20; depth++) {
    fields = `partId,mimeType,filename,headers(name,value),body(size,attachmentId),parts(${fields})`;
  }
  return 'id,threadId,labelIds,internalDate,snippet,payload(' + fields + ')';
})();
const CAPABILITIES = Object.freeze({ folders: true, list: true, read: true, search: true,
  draft: true, send: true, readState: true, move: true, attachments: true, sort: true,
  flag: true, folderEdit: true, folderMove: true });
const fail = (code, status = 502) => { throw Object.assign(new Error(code), { code, status }); };
const encode = value => encodeURIComponent(value);
const bounded = (value, max = 2048) => {
  if (typeof value !== 'string' || value.length > max) fail('invalid-mail-provider-response');
  return value;
};
const providerId = value => {
  bounded(value);
  if (!value) fail('invalid-mail-provider-response');
  return value;
};
const plain = html => {
  if (typeof html !== 'string' || Buffer.byteLength(html) > 1024 * 1024) fail('mail-body-too-large');
  return require('html-to-text').convert(html, { wordwrap: false,
    selectors: [{ selector: 'img', format: 'skip' }, { selector: 'a', options: { ignoreHref: true } },
      { selector: 'script', format: 'skip' }, { selector: 'style', format: 'skip' },
      { selector: 'form', format: 'skip' }, { selector: 'iframe', format: 'skip' }],
    limits: { maxInputLength: 1024 * 1024, maxDepth: 30, maxChildNodes: 20000 } }).slice(0, 262144);
};
function richMail(html) {
  if (typeof html !== 'string' || Buffer.byteLength(html) > 1024 * 1024) fail('mail-body-too-large');
  return require('sanitize-html')(html, {
    allowedTags: ['p', 'br', 'div', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'blockquote', 'pre', 'code',
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'hr',
      'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'a', 'sub', 'sup'],
    allowedAttributes: {
      '*': ['style', 'dir'], a: ['href', 'title', 'target', 'rel'],
      td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan', 'scope'], ol: ['start'],
    },
    allowedStyles: { '*': {
      'color': [/^#[0-9a-f]{3,8}$/i, /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i, /^[a-z]{3,20}$/i],
      'background-color': [/^#[0-9a-f]{3,8}$/i, /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i, /^[a-z]{3,20}$/i],
      'text-align': [/^(left|right|center|justify)$/], 'font-weight': [/^(normal|bold|[1-9]00)$/],
      'font-style': [/^(normal|italic)$/], 'text-decoration': [/^(none|underline|line-through)$/],
      'font-size': [/^(?:[89]|[1-3]\d|4[0-8])px$/, /^(?:0\.[89]|1(?:\.\d)?|2)em$/],
      'white-space': [/^(normal|pre-wrap)$/], 'border-collapse': [/^(collapse|separate)$/],
    } },
    allowedSchemes: ['https', 'http', 'mailto'], allowProtocolRelative: false,
    disallowedTagsMode: 'discard', nonTextTags: ['script', 'style', 'textarea', 'option', 'form', 'iframe', 'object', 'template', 'svg', 'math'],
    transformTags: { a: require('sanitize-html').simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer' }) },
    nestingLimit: 30,
  });
}

async function boundedJson(response) {
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE) fail('mail-response-too-large');
  const reader = response.body?.getReader();
  if (!reader) fail('invalid-mail-provider-response');
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_RESPONSE) fail('mail-response-too-large');
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    if (error.code) throw error;
    fail('invalid-mail-provider-response');
  } finally { await reader.cancel(); }
}

function createMailProviders({ fetchImpl = fetch, apple, cursorKey = randomBytes(32) } = {}) {
  function pack(value) {
    const body = Buffer.from(JSON.stringify(value)).toString('base64url');
    return body + '.' + createHmac('sha256', cursorKey).update(body).digest('hex');
  }
  function unpack(value, input) {
    const [body, mac, extra] = value.split('.');
    if (extra || createHmac('sha256', cursorKey).update(body || '').digest('hex') !== mac) fail('invalid-mail-cursor', 400);
    let data;
    try { data = JSON.parse(Buffer.from(body, 'base64url').toString()); } catch { fail('invalid-mail-cursor', 400); }
    if (data.accountId !== input.accountId || data.folderId !== input.folderId || data.operation !== input.operation
        || data.query !== input.query || data.sort !== input.sort || data.unread !== input.unread) fail('invalid-mail-cursor', 400);
    return data.next;
  }
  function cursor(next, input) {
    return next ? pack({ accountId: input.accountId, folderId: input.folderId, operation: input.operation,
      query: input.query, sort: input.sort, unread: input.unread, next }) : null;
  }
  function validGraphPageUrl(value, expectedPaths) {
    if (typeof value !== 'string' || !value.startsWith(GRAPH + '/')) return false;
    try {
      const parsed = new URL(value);
      return !parsed.hash && expectedPaths.has(parsed.pathname);
    } catch { return false; }
  }
  async function request(url, account, context, method = 'GET', body, rich = false, allowMissing = false) {
    const root = account.provider === 'google' ? GMAIL : GRAPH;
    if (!url.startsWith(root + '/')) fail('invalid-mail-provider-url', 400);
    context.assertCurrent();
    if (context.corpus) {
      const delay = Math.max(0, 200 - (Date.now() - (context.lastCorpusRequest || 0)));
      if (delay) await require('node:timers/promises').setTimeout(delay, undefined, { signal: context.signal });
      context.lastCorpusRequest = Date.now();
      context.assertCurrent();
    }
    const response = await fetchImpl(url, {
      method, redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(25000), ...(context.signal ? [context.signal] : [])]),
      headers: { Authorization: 'Bearer ' + account.accessToken, 'Content-Type': 'application/json',
        ...(account.provider === 'microsoft' ? { Prefer: `outlook.timezone="UTC", outlook.body-content-type="${rich ? 'html' : 'text'}"${context.corpus ? ', IdType="ImmutableId"' : ''}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    context.assertCurrent();
    if ((context.corpus || allowMissing) && response.status === 404) return null;
    if (context.corpus && response.status === 410) fail('mail-corpus-cursor-expired', 409);
    if (!response.ok) fail(response.status === 401 || response.status === 403 ? 'mail-account-reconnect-required'
      : response.status === 429 ? 'mail-provider-throttled' : 'mail-provider-request-failed', response.status === 429 ? 429 : 502);
    if (method === 'DELETE' && response.status !== 204) fail('mail-write-not-confirmed');
    if (response.status === 204 || response.status === 202) return {};
    return boundedJson(response);
  }
  const recipients = rows => (rows || []).slice(0, 100).map(row => ({
    address: bounded(row.emailAddress?.address || '', 254), name: bounded(row.emailAddress?.name || '', 500),
  }));
  const graphMessage = raw => ({
    id: providerId(raw.id), subject: bounded(raw.subject || '', 998), from: recipients(raw.from ? [raw.from] : []),
    to: recipients(raw.toRecipients), cc: recipients(raw.ccRecipients), bcc: recipients(raw.bccRecipients),
    replyTo: recipients(raw.replyTo),
    date: bounded(raw.receivedDateTime || raw.createdDateTime || '', 100), unread: raw.isRead === false,
    draftId: raw.isDraft ? raw.id : null, text: raw.body?.contentType?.toLowerCase() === 'html'
      ? plain(raw.body.content) : bounded(raw.body?.content || raw.bodyPreview || '', 262144),
    attachments: [], hasAttachments: raw.hasAttachments === true,
    flagged: raw.flag?.flagStatus === 'flagged', importance: raw.importance || 'normal',
    sensitivity: raw.sensitivity || 'normal',
    replied: raw.singleValueExtendedProperties?.some(row => row.id === 'Integer 0x1081' && ['102', '103'].includes(row.value)) === true,
    forwarded: raw.singleValueExtendedProperties?.some(row => row.id === 'Integer 0x1081' && row.value === '104') === true,
    invitation: /^#microsoft\.graph\.eventMessage/.test(raw['@odata.type'] || ''),
  });
  const graphPayload = draft => ({
    subject: draft.subject, body: { contentType: 'Text', content: draft.text },
    toRecipients: draft.to.map(address => ({ emailAddress: { address } })),
    ccRecipients: draft.cc.map(address => ({ emailAddress: { address } })),
    bccRecipients: draft.bcc.map(address => ({ emailAddress: { address } })),
    attachments: draft.attachments.map(file => ({ '@odata.type': '#microsoft.graph.fileAttachment',
      name: file.name, contentType: file.contentType, contentBytes: file.content })),
  });
  function confirmGraphDraft(raw, draft, id) {
    const normalize = value => String(value || '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
    const sameRecipients = (rows, expected) => Array.isArray(rows)
      && rows.length === expected.length && rows.every((row, index) =>
        row.emailAddress?.address?.toLowerCase() === expected[index].toLowerCase());
    if (providerId(raw.id) !== id || String(raw.subject || '') !== draft.subject
        || raw.body?.contentType?.toLowerCase() !== 'text' || normalize(raw.body.content) !== normalize(draft.text)
        || !sameRecipients(raw.toRecipients || [], draft.to) || !sameRecipients(raw.ccRecipients || [], draft.cc)
        || !sameRecipients(raw.bccRecipients || [], draft.bcc)) fail('mail-draft-write-not-confirmed');
  }
  async function graph(input, account, context) {
    if (account.accountType !== 'personal' || account.tenantId !== PERSONAL_TENANT) fail('mail-personal-microsoft-required', 403);
    const get = (path, method, body) => request(GRAPH + path, account, context, method, body);
    const message = '/messages/' + encode(input.messageId || '');
    if (input.operation === 'identity') {
      const profile = await get('/?$select=mail,userPrincipalName');
      return { address: bounded(profile.mail || profile.userPrincipalName, 254) };
    }
    if (input.operation === 'folders' || input.operation === 'list') {
      let path;
      if (input.operation === 'folders') path = '/mailFolders' + (input.folderId ? '/' + encode(input.folderId) + '/childFolders' : '')
        + '?$top=100&$select=id,displayName,childFolderCount,unreadItemCount,totalItemCount';
      else {
        path = (input.folderId ? '/mailFolders/' + encode(input.folderId) : '') + '/messages?$top=25'
          + '&$select=id,subject,from,toRecipients,ccRecipients,receivedDateTime,isRead,isDraft,bodyPreview,hasAttachments,importance,flag'
          + '&$expand=singleValueExtendedProperties($filter=id%20eq%20%27Integer%200x1081%27)';
        if (input.query) {
          if (input.sort === 'oldest') fail('mail-search-sort-unavailable', 409);
          path += '&$search=' + encode('"' + input.query.replace(/["\\]/g, ' ') + '"');
        }
        else path += '&$orderby=receivedDateTime%20' + (input.sort === 'oldest' ? 'asc' : 'desc');
        if (input.unread && !input.query) path += '&$filter=isRead%20eq%20false';
      }
      const expectedPaths = new Set([new URL(GRAPH + path).pathname]);
      if (input.folderId) {
        // Outlook personal accounts return the equivalent OData key form in nextLink.
        expectedPaths.add(new URL(GRAPH + "/mailFolders('" + encode(input.folderId.replace(/'/g, "''")) + "')"
          + (input.operation === 'folders' ? '/childFolders' : '/messages')).pathname);
      }
      const validPageUrl = value => validGraphPageUrl(value, expectedPaths);
      const url = input.cursor ? unpack(input.cursor, input) : GRAPH + path;
      if (!validPageUrl(url)) fail('invalid-mail-cursor', 400);
      const raw = await request(url, account, context);
      if (!Array.isArray(raw.value) || raw.value.length > 100) fail('invalid-mail-provider-response');
      if (raw['@odata.nextLink'] && !validPageUrl(raw['@odata.nextLink'])) fail('invalid-mail-provider-response');
      return input.operation === 'folders' ? {
        folders: raw.value.map(row => ({ id: providerId(row.id), name: bounded(row.displayName, 500),
          childCount: row.childFolderCount || 0,
          unread: Number.isInteger(row.unreadItemCount) && row.unreadItemCount >= 0 ? row.unreadItemCount : undefined,
          total: Number.isInteger(row.totalItemCount) && row.totalItemCount >= 0 ? row.totalItemCount : undefined })),
        nextCursor: cursor(raw['@odata.nextLink'], input),
      } : { messages: raw.value.filter(row => !input.unread || row.isRead === false).map(graphMessage),
        nextCursor: cursor(raw['@odata.nextLink'], input) };
    }
    if (input.operation === 'read') {
      const raw = await request(GRAPH + message, account, context, 'GET', undefined, true);
      const result = graphMessage(raw);
      if (raw.body?.contentType?.toLowerCase() === 'html') result.html = richMail(raw.body.content);
      if (raw.hasAttachments) {
        const files = await get(message + '/attachments?$top=30&$select=id,name,contentType,size,isInline');
        if (!Array.isArray(files.value) || files.value.length > 30 || files['@odata.nextLink']) fail('mail-attachment-list-too-large');
        result.attachments = files.value.filter(file => file['@odata.type'] === '#microsoft.graph.fileAttachment').map(file => ({
          id: providerId(file.id), name: bounded(file.name, 200), contentType: bounded(file.contentType || 'application/octet-stream', 200),
          size: file.size, downloadable: Number.isInteger(file.size) && file.size <= MAX_ATTACHMENT,
        }));
      }
      return { message: result };
    }
    if (input.operation === 'attachment') {
      const file = await get(message + '/attachments/' + encode(input.attachmentId));
      if (file['@odata.type'] !== '#microsoft.graph.fileAttachment'
          || !Number.isInteger(file.size) || file.size > MAX_ATTACHMENT || typeof file.contentBytes !== 'string'
          || Buffer.from(file.contentBytes, 'base64').length > MAX_ATTACHMENT) fail('mail-attachment-unavailable');
      return { attachment: { name: bounded(file.name, 200), contentType: 'application/octet-stream', content: file.contentBytes } };
    }
    if (input.operation === 'mark') {
      const changed = await get(message, 'PATCH', { isRead: !input.unread });
      if (changed.id !== input.messageId || changed.isRead !== !input.unread) fail('mail-write-not-confirmed');
      return { accepted: true };
    }
    if (input.operation === 'flag') {
      const changed = await get(message, 'PATCH', { flag: { flagStatus: input.flagged ? 'flagged' : 'notFlagged' } });
      if (changed.id !== input.messageId || changed.flag?.flagStatus !== (input.flagged ? 'flagged' : 'notFlagged')) fail('mail-write-not-confirmed');
      return { accepted: true };
    }
    if (input.operation.startsWith('folder')) {
      const path = '/mailFolders/' + encode(input.folderId || '');
      if (input.operation === 'folderDelete') {
        await get(path, 'DELETE');
        return { accepted: true };
      }
      const result = input.operation === 'folderCreate'
        ? await get(input.folderId ? path + '/childFolders' : '/mailFolders', 'POST', { displayName: input.name.trim() })
        : input.operation === 'folderMove' ? await get(path + '/move', 'POST', { destinationId: input.destination })
          : await get(path, 'PATCH', { displayName: input.name.trim() });
      providerId(result.id);
      if (input.operation !== 'folderMove' && result.displayName !== input.name.trim()) fail('mail-write-not-confirmed');
      return { accepted: true, folderId: result.id };
    }
    if (['invitation', 'rsvp'].includes(input.operation)) {
      const event = await get(message + '/microsoft.graph.eventMessage/event');
      const eventId = providerId(event.id), revision = event['@odata.etag'];
      if (input.operation === 'rsvp') {
        if (revision !== input.revision || event.isCancelled || event.isOrganizer) fail('mail-invitation-changed', 409);
        context.assertCurrent();
        const response = await fetchImpl(GRAPH + '/events/' + encode(eventId) + '/' + input.response, {
          method: 'POST', redirect: 'error',
          signal: AbortSignal.any([AbortSignal.timeout(25000), ...(context.signal ? [context.signal] : [])]),
          headers: { Authorization: 'Bearer ' + account.accessToken, 'Content-Type': 'application/json', 'If-Match': revision },
          body: JSON.stringify({ sendResponse: true }),
        });
        context.assertCurrent();
        if (![200, 202, 204].includes(response.status)) fail('mail-write-not-confirmed');
        const changed = await request(GRAPH + '/events/' + encode(eventId) + '?$select=id,responseStatus',
          account, context, 'GET', undefined, false, input.response === 'decline');
        const expected = { accept: 'accepted', tentativelyAccept: 'tentativelyAccepted', decline: 'declined' }[input.response];
        if (!(input.response === 'decline' && changed === null)
            && (changed?.id !== eventId || changed.responseStatus?.response !== expected)) fail('mail-write-not-confirmed');
        return { accepted: true };
      }
      const instant = value => {
        const at = bounded(value?.dateTime || '', 100);
        const qualified = /(?:Z|[+-]\d\d:\d\d)$/i.test(at) ? at : at + 'Z';
        if (value?.timeZone !== 'UTC' || !Number.isFinite(Date.parse(qualified))) fail('mail-invitation-time-unavailable');
        return new Date(qualified).toISOString();
      };
      const start = instant(event.start), end = instant(event.end);
      let nextPage = GRAPH + '/calendarView?' + new URLSearchParams({
        startDateTime: new Date(Date.parse(start) - 86400000).toISOString(),
        endDateTime: new Date(Date.parse(end) + 86400000).toISOString(), $top: '100',
        $select: 'id,subject,start,end,showAs,isCancelled,isAllDay',
      });
      const agenda = [];
      for (let page = 0; nextPage && page < 10; page++) {
        if (!nextPage.startsWith(GRAPH + '/calendarView?')) fail('invalid-mail-provider-response');
        const result = await request(nextPage, account, context);
        if (!Array.isArray(result.value) || result.value.length > 100) fail('invalid-mail-provider-response');
        agenda.push(...result.value.filter(row => !row.isCancelled).map(row => ({
          id: providerId(row.id), subject: bounded(row.subject || '', 998), start: instant(row.start), end: instant(row.end),
          showAs: row.showAs || 'unknown', allDay: row.isAllDay === true,
        })));
        nextPage = result['@odata.nextLink'];
      }
      if (nextPage) fail('mail-agenda-too-large');
      return { invitation: { id: eventId, subject: bounded(event.subject || '', 998), start, end,
        location: bounded(event.location?.displayName || '', 2000), revision,
        canRespond: !event.isCancelled && !event.isOrganizer && /^(?:W\/)?"[^"\r\n]+"$/.test(revision || ''),
        response: event.responseStatus?.response || 'notResponded', agenda } };
    }
    if (input.operation === 'move') {
      const result = await get(message + '/move', 'POST', { destinationId: input.destination });
      return { accepted: true, messageId: providerId(result.id) };
    }
    if (input.operation === 'saveDraft' || input.operation === 'send') {
      const draft = input.draft, payload = graphPayload(draft);
      if (input.operation === 'send' && draft.mode === 'new' && !draft.draftId) {
        await get('/sendMail', 'POST', { message: payload, saveToSentItems: true });
        return { accepted: true };
      }
      let draftId = draft.draftId;
      if (draftId) {
        const current = await get('/messages/' + encode(draftId) + '?$select=id,isDraft');
        if (!current.isDraft) fail('mail-draft-no-longer-editable', 409);
        const files = await get('/messages/' + encode(draftId) + '/attachments?$top=30&$select=id');
        if (!Array.isArray(files.value) || files.value.length > 30 || files['@odata.nextLink']) fail('mail-attachment-list-too-large');
        const { attachments, ...changes } = payload;
        const updated = await get('/messages/' + encode(draftId), 'PATCH', changes);
        confirmGraphDraft(updated, draft, draftId);
        for (const file of files.value) await get('/messages/' + encode(draftId) + '/attachments/' + encode(bounded(file.id)), 'DELETE');
        for (const file of attachments) await get('/messages/' + encode(draftId) + '/attachments', 'POST', file);
      } else {
        const operation = { reply: 'createReply', replyAll: 'createReplyAll', forward: 'createForward' }[draft.mode];
        const created = operation
          ? await get('/messages/' + encode(draft.messageId) + '/' + operation, 'POST', {})
          : await get('/messages', 'POST', payload);
        draftId = providerId(created.id);
        if (!operation) confirmGraphDraft(created, draft, draftId);
        if (operation) {
          const files = await get('/messages/' + encode(draftId) + '/attachments?$top=30&$select=id');
          if (!Array.isArray(files.value) || files.value.length > 30 || files['@odata.nextLink']) fail('mail-attachment-list-too-large');
          const { attachments, ...changes } = payload;
          const updated = await get('/messages/' + encode(draftId), 'PATCH', changes);
          confirmGraphDraft(updated, draft, draftId);
          for (const file of files.value) await get('/messages/' + encode(draftId) + '/attachments/' + encode(providerId(file.id)), 'DELETE');
          for (const file of attachments) await get('/messages/' + encode(draftId) + '/attachments', 'POST', file);
        }
      }
      if (input.operation === 'send') {
        await get('/messages/' + encode(draftId) + '/send', 'POST', {});
        return { accepted: true };
      }
      return { accepted: true, draftId };
    }
    fail('unsupported-mail-operation', 400);
  }
  async function gmailHeaderRows(raw) {
    const headers = raw.payload?.headers || [];
    if (!Array.isArray(headers) || headers.length > 300) fail('invalid-mail-provider-response');
    const source = headers.filter(row => /^(from|to|cc|bcc|reply-to|subject|date|message-id|references|in-reply-to)$/i.test(row.name))
      .map(row => bounded(row.name, 100) + ': ' + bounded(row.value, 16000).replace(/[\r\n]/g, ' ')).join('\r\n');
    return require('mailparser').simpleParser(source + '\r\n\r\n', { skipHtmlToText: true, skipTextToHtml: true });
  }
  async function googleMessage(raw) {
    const parsed = await gmailHeaderRows(raw);
    const addresses = value => (value?.value || []).slice(0, 100).map(row => ({ address: row.address || '', name: row.name || '' }));
    const result = { id: providerId(raw.id), subject: (parsed.subject || '').slice(0, 998),
      from: addresses(parsed.from), to: addresses(parsed.to), cc: addresses(parsed.cc), bcc: addresses(parsed.bcc),
      replyTo: addresses(parsed.replyTo),
      date: raw.internalDate ? new Date(Number(raw.internalDate)).toISOString() : parsed.date?.toISOString() || '',
      unread: raw.labelIds?.includes('UNREAD') === true, text: '', attachments: [], hasAttachments: false,
      flagged: raw.labelIds?.includes('STARRED') === true, importance: raw.labelIds?.includes('IMPORTANT') ? 'high' : 'normal',
      threadId: raw.threadId, internetMessageId: parsed.messageId || '' };
    const texts = [], htmls = [];
    let count = 0;
    function walk(part, depth = 0) {
      if (++count > 300 || depth > 20) fail('mail-message-too-complex');
      if (part.filename && (part.body?.attachmentId || part.body?.data
          || typeof part.partId === 'string' && Number.isInteger(part.body?.size))) {
        result.attachments.push({ id: part.body.attachmentId || 'part:' + part.partId,
          name: bounded(part.filename, 200), contentType: bounded(part.mimeType || 'application/octet-stream', 200),
          size: part.body.size, downloadable: Number.isInteger(part.body.size) && part.body.size <= MAX_ATTACHMENT });
      } else if (part.body?.data && ['text/plain', 'text/html'].includes(part.mimeType)) {
        const body = Buffer.from(bounded(part.body.data, 1400000), 'base64url').toString('utf8');
        (part.mimeType === 'text/plain' ? texts : htmls).push(body);
      }
      for (const child of part.parts || []) walk(child, depth + 1);
    }
    if (raw.payload) walk(raw.payload);
    result.text = (texts.length ? texts.join('\n') : htmls.length ? plain(htmls.join('\n')) : raw.snippet || '').slice(0, 262144);
    if (htmls.length) result.html = richMail(htmls.join('\n'));
    result.hasAttachments = result.attachments.length > 0;
    return result;
  }
  async function google(input, account, context) {
    const get = (path, method, body) => request(GMAIL + path, account, context, method, body);
    const messagePath = '/messages/' + encode(input.messageId || '');
    if (input.operation === 'identity') {
      const profile = await get('/profile');
      return { address: bounded(profile.emailAddress, 254) };
    }
    if (input.operation === 'folders') {
      const raw = await get('/labels');
      if (!Array.isArray(raw.labels) || raw.labels.length > 1000) fail('invalid-mail-provider-response');
      const labels = raw.labels.filter(row => !['CHAT', 'CATEGORY_FORUMS', 'CATEGORY_PROMOTIONS',
        'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_PERSONAL'].includes(row.id))
        .map(row => {
          const name = bounded(row.name, 500), parent = raw.labels.find(item => item.name === name.slice(0, name.lastIndexOf('/')));
          return { id: providerId(row.id), name, childCount: 0,
            ...(parent && name.includes('/') ? { parentId: parent.id } : {}),
            canMoveTo: row.type === 'user' || ['INBOX', 'TRASH', 'SPAM'].includes(row.id) };
        });
      return { folders: [{ id: 'ALL', name: 'All mail', role: 'all', childCount: 0, canMoveTo: false }, ...labels], nextCursor: null };
    }
    if (['folderCreate', 'folderRename', 'folderDelete'].includes(input.operation)) {
      const labels = await get('/labels');
      if (!Array.isArray(labels.labels) || labels.labels.length > 1000) fail('invalid-mail-provider-response');
      const folder = labels.labels.find(row => row.id === input.folderId);
      if (input.operation !== 'folderCreate' && folder?.type !== 'user') fail('mail-system-folder-protected', 409);
      if (input.operation === 'folderDelete') {
        await get('/labels/' + encode(input.folderId), 'DELETE');
        return { accepted: true };
      }
      if (input.operation === 'folderRename' && labels.labels.some(row => row.name.startsWith(folder.name + '/'))) fail('mail-folder-children-use-provider', 409);
      const prefix = input.operation === 'folderCreate' ? folder?.name : folder.name.includes('/') ? folder.name.slice(0, folder.name.lastIndexOf('/')) : '';
      if (input.operation === 'folderCreate' && input.folderId && folder?.type !== 'user') fail('mail-system-folder-protected', 409);
      const name = (prefix ? prefix + '/' : '') + input.name.trim();
      const changed = await get('/labels' + (input.operation === 'folderCreate' ? '' : '/' + encode(input.folderId)),
        input.operation === 'folderCreate' ? 'POST' : 'PATCH', { name });
      if (!changed.id || changed.name !== name) fail('mail-write-not-confirmed');
      return { accepted: true, folderId: changed.id };
    }
    if (input.operation === 'list') {
      const drafts = input.folderId === 'DRAFT';
      const query = new URLSearchParams({ maxResults: '25' });
      if (input.sort === 'oldest') fail('mail-sort-unavailable', 409);
      if (!drafts && input.folderId && input.folderId !== 'ALL') query.set('labelIds', input.folderId);
      const search = [input.query || '', input.unread ? 'is:unread' : ''].filter(Boolean).join(' ');
      if (search) query.set('q', search);
      if (input.cursor) query.set('pageToken', unpack(input.cursor, input));
      const raw = await get((drafts ? '/drafts?' : '/messages?') + query);
      const rows = raw[drafts ? 'drafts' : 'messages'] || [];
      if (!Array.isArray(rows) || rows.length > 25) fail('invalid-mail-provider-response');
      const messages = [];
      for (const row of rows) {
        const query = new URLSearchParams({ format: 'full', fields: GMAIL_PART_FIELDS });
        const message = await googleMessage(await get('/messages/' + encode(drafts ? row.message.id : row.id) + '?' + query));
        if (drafts) message.draftId = providerId(row.id);
        messages.push(message);
      }
      return { messages, nextCursor: cursor(raw.nextPageToken, input) };
    }
    if (input.operation === 'read') {
      const result = await googleMessage(await get(messagePath + '?format=full'));
      if (input.draftId) result.draftId = input.draftId;
      return { message: result };
    }
    if (input.operation === 'attachment') {
      let raw;
      if (input.attachmentId.startsWith('part:')) {
        const message = await get(messagePath + '?format=full');
        const pending = [message.payload];
        while (pending.length) {
          const part = pending.pop();
          if (part.partId === input.attachmentId.slice(5)) { raw = part.body; break; }
          pending.push(...(part.parts || []));
          if (pending.length > 300) fail('mail-message-too-complex');
        }
      } else raw = await get(messagePath + '/attachments/' + encode(input.attachmentId));
      if (!raw || typeof raw.data !== 'string' || raw.size > MAX_ATTACHMENT
          || Buffer.from(raw.data, 'base64url').length > MAX_ATTACHMENT) fail('mail-attachment-unavailable');
      return { attachment: { name: 'attachment', contentType: 'application/octet-stream',
        content: Buffer.from(raw.data, 'base64url').toString('base64') } };
    }
    if (input.operation === 'mark') {
      const changed = await get(messagePath + '/modify', 'POST', input.unread
        ? { addLabelIds: ['UNREAD'] } : { removeLabelIds: ['UNREAD'] });
      if (changed.id !== input.messageId || !Array.isArray(changed.labelIds)
          || changed.labelIds.includes('UNREAD') !== input.unread) fail('mail-write-not-confirmed');
      return { accepted: true };
    }
    if (input.operation === 'flag') {
      const changed = await get(messagePath + '/modify', 'POST', input.flagged ? { addLabelIds: ['STARRED'] } : { removeLabelIds: ['STARRED'] });
      if (changed.id !== input.messageId || !Array.isArray(changed.labelIds)
          || changed.labelIds.includes('STARRED') !== input.flagged) fail('mail-write-not-confirmed');
      return { accepted: true };
    }
    if (input.operation === 'move') {
      let changed;
      if (input.destination === 'TRASH') changed = await get(messagePath + '/trash', 'POST', {});
      else if (input.destination === 'ARCHIVE') changed = await get(messagePath + '/modify', 'POST', { removeLabelIds: ['INBOX'] });
      else changed = await get(messagePath + '/modify', 'POST', { addLabelIds: [input.destination],
        ...(input.folderId && input.folderId !== input.destination && !['ALL', 'DRAFT', 'SENT', 'STARRED', 'UNREAD'].includes(input.folderId)
          ? { removeLabelIds: [input.folderId] } : {}) });
      if (changed.id !== input.messageId || !Array.isArray(changed.labelIds)
          || (input.destination === 'ARCHIVE' ? changed.labelIds.includes('INBOX')
            : !changed.labelIds.includes(input.destination))) fail('mail-write-not-confirmed');
      return { accepted: true };
    }
    if (input.operation === 'saveDraft' || input.operation === 'send') {
      const draft = input.draft;
      const profile = await get('/profile');
      let original;
      if (draft.mode !== 'new') original = await googleMessage(await get('/messages/' + encode(draft.messageId) + '?format=metadata'));
      const MailComposer = require('nodemailer/lib/mail-composer');
      const compiled = new MailComposer({ from: bounded(profile.emailAddress, 254),
        to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject, text: draft.text,
        ...(draft.mode.startsWith('reply') && original?.internetMessageId
          ? { inReplyTo: original.internetMessageId, references: original.internetMessageId } : {}),
        attachments: draft.attachments.map(file => ({ filename: file.name,
          contentType: file.contentType, content: Buffer.from(file.content, 'base64') })),
        disableFileAccess: true, disableUrlAccess: true,
      }).compile();
      compiled.keepBcc = true;
      const mime = await compiled.build();
      const message = { raw: mime.toString('base64url'),
        ...(draft.mode.startsWith('reply') && original?.threadId ? { threadId: original.threadId } : {}) };
      if (input.operation === 'saveDraft') {
        const saved = await get('/drafts' + (draft.draftId ? '/' + encode(draft.draftId) : ''),
          draft.draftId ? 'PUT' : 'POST', { message });
        return { accepted: true, draftId: providerId(saved.id) };
      }
      if (draft.draftId) {
        await get('/drafts/' + encode(draft.draftId), 'PUT', { message });
        const sent = await get('/drafts/send', 'POST', { id: draft.draftId });
        providerId(sent.id);
      } else {
        const sent = await get('/messages/send', 'POST', message);
        providerId(sent.id);
      }
      return { accepted: true };
    }
    fail('unsupported-mail-operation', 400);
  }
  async function syncPage(input, account, context) {
    const ctx = { ...context, corpus: true };
    const checkpoint = input.checkpoint || {};
    if (account.provider === 'apple') {
      return (apple || require('./communicationMailApple').createAppleMailProvider()).execute(
        { operation: 'corpus-page', ...input }, account, ctx);
    }
    if (account.provider === 'microsoft') {
      if (account.accountType !== 'personal' || account.tenantId !== PERSONAL_TENANT) fail('mail-personal-microsoft-required', 403);
      const folderId = input.folderId || 'inbox';
      const base = GRAPH + '/mailFolders/' + encode(folderId) + '/messages/delta';
      const expectedPaths = new Set([new URL(base).pathname,
        new URL(GRAPH + "/mailFolders('" + encode(folderId.replace(/'/g, "''")) + "')/messages/delta").pathname]);
      const next = checkpoint.next || base + '?' + new URLSearchParams({
        '$top': '25', '$select': 'id,conversationId,subject,from,toRecipients,ccRecipients,bccRecipients,body,receivedDateTime,lastModifiedDateTime,changeKey,webLink,hasAttachments,parentFolderId,isRead',
        ...(input.since ? { '$filter': 'receivedDateTime ge ' + input.since } : {}),
      });
      if (!validGraphPageUrl(next, expectedPaths)) fail('mail-corpus-invalid-checkpoint');
      const result = await request(next, account, ctx);
      if (!result) fail('mail-corpus-cursor-expired', 409);
      if (!Array.isArray(result.value) || result.value.length > 200) fail('mail-corpus-invalid-page');
      const messages = [], deleted = [];
      for (const raw of result.value) {
        const id = providerId(raw.id);
        if (raw['@removed']) { deleted.push(id); continue; }
        const m = graphMessage(raw);
        if (input.until && m.date >= input.until || input.since && m.date < input.since) continue;
        if (m.hasAttachments) {
          const files = await request(GRAPH + '/messages/' + encode(id)
            + '/attachments?$top=30&$select=id,name,contentType,size,isInline', account, ctx);
          if (!files || files['@odata.nextLink'] || !Array.isArray(files.value)) fail('mail-attachment-list-too-large');
          m.attachments = files.value.map(a => ({ id: providerId(a.id), name: bounded(a.name || '', 500),
            contentType: a.contentType, size: a.size, inline: a.isInline === true }));
        }
        messages.push({ ...m, threadId: raw.conversationId || null, revision: raw.changeKey,
          providerUrl: raw.webLink, folderId: raw.parentFolderId || input.folderId, labels: [],
          provenance: { providerRevision: raw.lastModifiedDateTime, idType: 'ImmutableId' } });
      }
      const continuation = result['@odata.nextLink'], delta = result['@odata.deltaLink'];
      if (!continuation && !delta) fail('mail-corpus-missing-checkpoint');
      if (!validGraphPageUrl(continuation || delta, expectedPaths)) fail('mail-corpus-invalid-checkpoint');
      return { messages, deleted, checkpoint: { next: continuation || delta },
        caughtUp: !continuation, method: 'graph-folder-delta', deletionObservable: true };
    }
    const get = path => request(GMAIL + path, account, ctx);
    let cp = { ...checkpoint }, ids = [], deleted = [], caughtUp = false;
    if (!cp.phase) {
      const profile = await get('/profile');
      if (!profile?.historyId) fail('mail-corpus-history-unavailable');
      cp = { phase: 'initial', historyId: String(profile.historyId) };
    }
    if (cp.phase === 'initial') {
      const params = new URLSearchParams({ maxResults: '25' });
      const q = [input.since ? 'after:' + Math.floor(Date.parse(input.since) / 1000) : '',
        input.until ? 'before:' + Math.floor(Date.parse(input.until) / 1000) : ''].filter(Boolean).join(' ');
      if (q) params.set('q', q);
      if (input.folderId && input.folderId !== 'ALL') params.set('labelIds', input.folderId);
      if (cp.pageToken) params.set('pageToken', cp.pageToken);
      const result = await get('/messages?' + params);
      if (!result || !Array.isArray(result.messages || []) || (result.messages || []).length > 25) fail('mail-corpus-invalid-page');
      ids = (result.messages || []).map(row => providerId(row.id));
      cp = result.nextPageToken ? { ...cp, pageToken: bounded(result.nextPageToken, 16000) }
        : { phase: 'history', historyId: cp.historyId };
    } else {
      const params = new URLSearchParams({ maxResults: '25', startHistoryId: cp.historyId });
      if (cp.pageToken) params.set('pageToken', cp.pageToken);
      const result = await get('/history?' + params);
      if (!result) fail('mail-corpus-cursor-expired', 409);
      if (!Array.isArray(result.history || []) || (result.history || []).length > 25) fail('mail-corpus-invalid-page');
      for (const change of result.history || []) {
        for (const row of change.messages || []) ids.push(providerId(row.id));
        for (const row of change.messagesAdded || []) ids.push(providerId(row.message.id));
        for (const row of change.labelsAdded || []) ids.push(providerId(row.message.id));
        for (const row of change.labelsRemoved || []) ids.push(providerId(row.message.id));
        for (const row of change.messagesDeleted || []) deleted.push(providerId(row.message.id));
      }
      ids = [...new Set(ids)].filter(id => !deleted.includes(id));
      if (ids.length > 200 || deleted.length > 200) fail('mail-corpus-page-too-large');
      caughtUp = !result.nextPageToken;
      if (caughtUp && !result.historyId) fail('mail-corpus-missing-checkpoint');
      cp = caughtUp ? { phase: 'history', historyId: String(result.historyId) }
        : { ...cp, pageToken: bounded(result.nextPageToken, 16000) };
    }
    const messages = [];
    for (const id of ids) {
      context.signal?.throwIfAborted();
      const raw = await get('/messages/' + encode(id) + '?format=full');
      if (!raw) { deleted.push(id); continue; }
      const m = await googleMessage(raw);
      if ((!input.folderId || input.folderId === 'ALL') && raw.labelIds?.includes('TRASH')) { deleted.push(id); continue; }
      if (input.folderId && input.folderId !== 'ALL' && !raw.labelIds?.includes(input.folderId)) { deleted.push(id); continue; }
      if (input.since && m.date < input.since || input.until && m.date >= input.until) continue;
      messages.push({ ...m, labels: raw.labelIds || [], revision: raw.historyId,
        provenance: { internetMessageId: m.internetMessageId } });
    }
    return { messages, deleted: [...new Set(deleted)], checkpoint: cp, caughtUp,
      method: 'gmail-history-poll', deletionObservable: true };
  }
  return {
    google: { capabilities: { ...CAPABILITIES, sort: false, folderMove: false }, execute: google, syncPage },
    microsoft: { capabilities: { ...CAPABILITIES, invitation: true, rsvp: true }, execute: graph, syncPage },
    apple: { capabilities: CAPABILITIES,
      execute: (...args) => (apple || require('./communicationMailApple').createAppleMailProvider()).execute(...args), syncPage },
  };
}

module.exports = { createMailProviders, boundedJson, plain, richMail, CAPABILITIES, MAX_ATTACHMENT, PERSONAL_TENANT };
