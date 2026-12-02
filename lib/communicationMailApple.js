'use strict';

const { CAPABILITIES, MAX_ATTACHMENT, plain, richMail } = require('./communicationMailProviders');
const MAX_SOURCE = 8 * 1024 * 1024;
const fail = (code, status = 502) => { throw Object.assign(new Error(code), { code, status }); };
const addresses = value => (value?.value || []).slice(0, 100).map(row => ({ address: row.address || '', name: row.name || '' }));

function createAppleMailProvider({ ImapFlow, nodemailer, simpleParser } = {}) {
  function libraries() {
    ImapFlow ||= require('imapflow').ImapFlow;
    nodemailer ||= require('nodemailer');
    simpleParser ||= require('mailparser').simpleParser;
  }
  async function execute(input, account, context) {
    libraries();
    const credentials = account.apple;
    if (!credentials?.username || !credentials.password) fail('mail-apple-reconnect-required', 409);
    if (input.operation === 'identity') return { address: credentials.username };
    const client = new ImapFlow({
      host: 'imap.mail.me.com', port: 993, secure: true,
      auth: { user: credentials.username, pass: credentials.password },
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
      logger: false, emitLogs: false, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 25000,
    });
    const abort = () => client.close();
    context.signal?.throwIfAborted();
    context.signal?.addEventListener('abort', abort, { once: true });
    let lock;
    const current = () => { context.signal?.throwIfAborted(); context.assertCurrent(); };
    try {
      current();
      await client.connect();
      current();
      const mailboxes = await client.list({ statusQuery: { messages: true, unseen: true } });
      if (mailboxes.length > 1000) fail('mail-folder-list-too-large');
      const special = flag => mailboxes.find(row => row.specialUse === flag)?.path;
      if (input.operation === 'folders') return { folders: mailboxes.filter(row => !row.flags?.has('\\Noselect'))
        .map(row => ({ id: row.path, name: row.name || row.path, childCount: 0,
          ...(row.delimiter && row.path.includes(row.delimiter) && mailboxes.some(parent => !parent.flags?.has('\\Noselect')
            && parent.path === row.path.slice(0, row.path.lastIndexOf(row.delimiter)))
            ? { parentId: row.path.slice(0, row.path.lastIndexOf(row.delimiter)) } : {}),
          total: row.status?.messages, unread: row.status?.unseen,
          role: ({ '\\Inbox': 'inbox', '\\Drafts': 'drafts', '\\Sent': 'sent', '\\Trash': 'trash', '\\Archive': 'archive' })[row.specialUse] || '' })),
      nextCursor: null };
      if (['folderCreate', 'folderRename', 'folderMove', 'folderDelete'].includes(input.operation)) {
        const existing = mailboxes.find(row => row.path === input.folderId);
        if (input.operation !== 'folderCreate' && (!existing || existing.specialUse || /^inbox$/i.test(existing.path))) fail('mail-system-folder-protected', 409);
        if (input.operation === 'folderDelete') {
          if (!await client.mailboxDelete(input.folderId)) fail('mail-write-not-confirmed');
          return { accepted: true };
        }
        const parent = input.operation === 'folderMove' ? mailboxes.find(row => row.path === input.destination)
          : input.operation === 'folderCreate' ? existing : null;
        if ((input.operation === 'folderMove' || input.operation === 'folderCreate' && input.folderId) && !parent) fail('mail-destination-unavailable', 409);
        const delimiter = (parent || existing)?.delimiter || '/';
        if (input.operation === 'folderMove' && (parent.path === existing.path || parent.path.startsWith(existing.path + delimiter))) fail('mail-invalid-folder-move', 409);
        const path = input.operation === 'folderCreate' ? (parent ? parent.path + delimiter : '') + input.name.trim()
          : input.operation === 'folderMove' ? parent.path + delimiter + existing.path.split(delimiter).at(-1)
            : (existing.path.includes(delimiter) ? existing.path.slice(0, existing.path.lastIndexOf(delimiter) + 1) : '') + input.name.trim();
        const result = input.operation === 'folderCreate' ? await client.mailboxCreate(path) : await client.mailboxRename(input.folderId, path);
        if (!result) fail('mail-write-not-confirmed');
        return { accepted: true, folderId: path };
      }
      const folder = input.folderId || input.draft?.folderId || 'INBOX';
      if (!mailboxes.some(row => row.path === folder)) fail('mail-folder-unavailable', 404);
      lock = await client.getMailboxLock(folder);
      current();
      const validity = String(client.mailbox.uidValidity);
      const messageId = uid => validity + ':' + uid;
      const uidFrom = id => {
        const parts = String(id).split(':');
        if (parts.length !== 2 || parts[0] !== validity || !/^[1-9]\d{0,10}$/.test(parts[1])) fail('mail-message-changed', 409);
        return Number(parts[1]);
      };
      if (input.operation === 'corpus-page') {
        const cp = input.checkpoint || {};
        if (cp.validity && cp.validity !== validity) fail('mail-corpus-cursor-expired', 409);
        const ceiling = Math.max(0, Number(client.mailbox.uidNext) - 1);
        const after = Number(cp.uid || 0);
        const end = Math.min(ceiling, after + 100);
        const messages = [];
        async function project(raw) {
          const envelope = raw.envelope || {};
          const at = (envelope.date || raw.internalDate)?.toISOString();
          if (!at || input.since && at < input.since || input.until && at >= input.until) return;
          const parts = [], files = [];
          function walk(part) {
            if (!part || parts.length + files.length > 100) return;
            if (part.type?.startsWith('text/') && !part.disposition?.startsWith('attachment')) parts.push(part);
            else if (part.part && !part.childNodes?.length) files.push(part);
            for (const child of part.childNodes || []) walk(child);
          }
          walk(raw.bodyStructure);
          const selected = parts.find(p => p.type === 'text/plain') || parts.find(p => p.type === 'text/html');
          let body = '';
          if (selected) {
            const download = await client.download(raw.uid, selected.part || '1', { uid: true, maxBytes: 262145 });
            const chunks = [];
            let size = 0;
            for await (const chunk of download.content) {
              size += chunk.length;
              if (size > 262144) { download.content.destroy(); fail('mail-corpus-body-too-large', 413); }
              chunks.push(chunk);
            }
            const content = Buffer.concat(chunks).toString('utf8');
            body = selected.type === 'text/html' ? plain(content) : content;
          }
          const list = rows => (rows || []).slice(0, 100).map(row => ({ address: row.address || '', name: row.name || '' }));
          messages.push({ id: messageId(raw.uid), subject: (envelope.subject || '').slice(0, 998),
            date: at, from: list(envelope.from), to: list(envelope.to), cc: list(envelope.cc), bcc: [],
            text: body, revision: raw.modseq?.toString(), internetMessageId: envelope.messageId,
            attachments: files.map(p => ({ id: p.part, name: p.dispositionParameters?.filename || p.parameters?.name || 'attachment',
              contentType: p.type, size: p.size, inline: p.disposition === 'inline' })),
            provenance: { uidValidity: validity, uid: raw.uid, bodyOnly: true } });
        }
        if (end > after) {
          const uids = await client.search({ uid: `${after + 1}:${end}`, ...(input.since ? { since: new Date(input.since) } : {}),
            ...(input.until ? { before: new Date(input.until) } : {}) }, { uid: true });
          current();
          const page = uids.sort((a, b) => a - b).slice(0, 10);
          if (page.length) for await (const raw of client.fetch(page.join(','),
            { envelope: true, flags: true, internalDate: true, bodyStructure: true, uid: true, modseq: true }, { uid: true })) await project(raw);
          const uid = uids.length > 10 ? page.at(-1) : end;
          return { messages, deleted: [], checkpoint: { ...cp, validity, uid }, caughtUp: uid >= ceiling,
            method: 'imap-uid-poll-with-reconciliation', deletionObservable: true };
        }
        const verifyStart = cp.verifyUid || 1, verifyEnd = Math.min(ceiling, verifyStart + 19);
        const present = verifyStart <= verifyEnd
          ? await client.search({ uid: `${verifyStart}:${verifyEnd}` }, { uid: true }) : [];
        if (present.length) for await (const raw of client.fetch(present.join(','),
          { envelope: true, flags: true, internalDate: true, bodyStructure: true, uid: true, modseq: true }, { uid: true })) await project(raw);
        return { messages, deleted: [], checkpoint: { ...cp, validity, uid: after,
          verifyUid: verifyEnd >= ceiling ? 1 : verifyEnd + 1 }, caughtUp: true,
        reconcile: { prefix: validity + ':', start: verifyStart, end: verifyEnd, present: present.map(messageId) },
        method: 'imap-uid-poll-with-reconciliation', deletionObservable: true };
      }
      async function parsedMessage(uid) {
        current();
        const metadata = await client.fetchOne(uid, { size: true }, { uid: true });
        if (!metadata || metadata.size > MAX_SOURCE) fail('mail-message-too-large', 413);
        const raw = await client.fetchOne(uid, { source: true, flags: true, internalDate: true }, { uid: true });
        if (!raw || !Buffer.isBuffer(raw.source) || raw.source.length > MAX_SOURCE) fail('mail-message-unavailable', 404);
        current();
        const parsed = await simpleParser(raw.source, { skipImageLinks: true, skipTextToHtml: true,
          skipHtmlToText: true, maxHtmlLengthToParse: 1024 * 1024 });
        const message = {
          id: messageId(uid), subject: (parsed.subject || '').slice(0, 998), from: addresses(parsed.from),
          to: addresses(parsed.to), cc: addresses(parsed.cc), bcc: addresses(parsed.bcc),
          replyTo: addresses(parsed.replyTo),
          date: parsed.date?.toISOString() || raw.internalDate?.toISOString() || '',
          unread: !raw.flags.has('\\Seen'), draftId: raw.flags.has('\\Draft') ? messageId(uid) : null,
          flagged: raw.flags.has('\\Flagged'), replied: raw.flags.has('\\Answered'),
          importance: parsed.priority === 'high' ? 'high' : 'normal',
          internetMessageId: parsed.messageId || '', inReplyTo: parsed.inReplyTo || '',
          text: (parsed.text || (parsed.html ? plain(parsed.html) : '')).slice(0, 262144),
          ...(parsed.html ? { html: richMail(parsed.html) } : {}),
          attachments: (parsed.attachments || []).slice(0, 30).map((file, index) => ({
            id: String(index), name: (file.filename || 'attachment').slice(0, 200),
            contentType: file.contentType || 'application/octet-stream',
            size: file.size, downloadable: file.size <= MAX_ATTACHMENT,
          })),
          hasAttachments: parsed.attachments?.length > 0,
        };
        return { parsed, message };
      }
      if (input.operation === 'list') {
        if (client.mailbox.exists > 50000) fail('mail-folder-too-large-use-provider', 413);
        const query = { ...(input.unread ? { seen: false } : {}),
          ...(input.query ? { or: [{ subject: input.query }, { body: input.query }, { from: input.query }] } : { all: true }) };
        const uids = await client.search(query, { uid: true });
        current();
        const sorted = [...uids].sort((a, b) => input.sort === 'oldest' ? a - b : b - a);
        let offset = 0;
        if (input.cursor) {
          const parts = input.cursor.split(':');
          if (parts.length !== 2 || parts[0] !== validity || !/^\d{1,6}$/.test(parts[1])) fail('invalid-mail-cursor', 400);
          offset = Number(parts[1]);
        }
        const page = sorted.slice(offset, offset + 25), messages = [];
        if (page.length) for await (const raw of client.fetch(page.join(','), { envelope: true, flags: true, internalDate: true, bodyStructure: true }, { uid: true })) {
          const envelope = raw.envelope || {};
          const list = rows => (rows || []).slice(0, 100).map(row => ({ address: row.address || '', name: row.name || '' }));
          const hasFiles = part => Boolean(part?.disposition === 'attachment'
            || part?.parameters?.name || part?.childNodes?.some(hasFiles));
          messages.push({ id: messageId(raw.uid), subject: (envelope.subject || '').slice(0, 998),
            from: list(envelope.from), to: list(envelope.to), cc: list(envelope.cc), bcc: [],
            date: (envelope.date || raw.internalDate)?.toISOString() || '', unread: !raw.flags.has('\\Seen'),
            flagged: raw.flags.has('\\Flagged'), replied: raw.flags.has('\\Answered'), hasAttachments: hasFiles(raw.bodyStructure),
            draftId: raw.flags.has('\\Draft') ? messageId(raw.uid) : null, text: '', attachments: [] });
        }
        messages.sort((a, b) => page.indexOf(uidFrom(a.id)) - page.indexOf(uidFrom(b.id)));
        return { messages, nextCursor: offset + 25 < sorted.length ? validity + ':' + (offset + 25) : null };
      }
      if (input.operation === 'read') return { message: (await parsedMessage(uidFrom(input.messageId))).message };
      if (input.operation === 'attachment') {
        if (!/^\d{1,2}$/.test(input.attachmentId)) fail('invalid-mail-attachment', 400);
        const { parsed } = await parsedMessage(uidFrom(input.messageId));
        const file = parsed.attachments?.[Number(input.attachmentId)];
        if (!file || file.size > MAX_ATTACHMENT || file.content.length > MAX_ATTACHMENT) fail('mail-attachment-unavailable');
        return { attachment: { name: file.filename || 'attachment', contentType: 'application/octet-stream',
          content: file.content.toString('base64') } };
      }
      if (input.operation === 'mark') {
        current();
        const uid = uidFrom(input.messageId);
        const accepted = input.unread ? await client.messageFlagsRemove(uid, ['\\Seen'], { uid: true })
          : await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
        if (!accepted) fail('mail-write-not-confirmed');
        return { accepted: true };
      }
      if (input.operation === 'flag') {
        current();
        const uid = uidFrom(input.messageId);
        const accepted = input.flagged ? await client.messageFlagsAdd(uid, ['\\Flagged'], { uid: true })
          : await client.messageFlagsRemove(uid, ['\\Flagged'], { uid: true });
        if (!accepted) fail('mail-write-not-confirmed');
        const changed = await client.fetchOne(uid, { flags: true }, { uid: true });
        if (!changed || changed.flags.has('\\Flagged') !== input.flagged) fail('mail-write-not-confirmed');
        return { accepted: true };
      }
      if (input.operation === 'move') {
        const destination = input.destination === 'ARCHIVE' ? special('\\Archive')
          : input.destination === 'TRASH' ? special('\\Trash') : input.destination;
        if (!destination || !mailboxes.some(row => row.path === destination)) fail('mail-destination-unavailable', 409);
        current();
        if (!await client.messageMove(uidFrom(input.messageId), destination, { uid: true })) fail('mail-write-not-confirmed');
        return { accepted: true };
      }
      if (['send', 'saveDraft'].includes(input.operation)) {
        const draft = input.draft;
        let reference = draft.inReplyTo;
        if (!reference && draft.mode.startsWith('reply')) reference = (await parsedMessage(uidFrom(draft.messageId))).parsed.messageId;
        const mail = { from: credentials.username, to: draft.to, cc: draft.cc, bcc: draft.bcc,
          subject: draft.subject, text: draft.text,
          ...(reference ? { inReplyTo: reference, references: reference } : {}),
          attachments: draft.attachments.map(file => ({ filename: file.name,
            contentType: file.contentType, content: Buffer.from(file.content, 'base64') })),
          disableFileAccess: true, disableUrlAccess: true,
        };
        if (input.operation === 'saveDraft') {
          const target = special('\\Drafts');
          if (!target) fail('mail-drafts-folder-unavailable', 409);
          if (draft.draftId && (!special('\\Trash') || folder !== target)) fail('mail-draft-replacement-unavailable', 409);
          const MailComposer = require('nodemailer/lib/mail-composer');
          const compiled = new MailComposer(mail).compile();
          compiled.keepBcc = true;
          const source = await compiled.build();
          current();
          const result = await client.append(target, source, ['\\Draft', '\\Seen']);
          if (!result?.uid || !result.uidValidity) fail('mail-write-not-confirmed');
          if (draft.draftId) {
            const trash = special('\\Trash');
            current();
            if (!await client.messageMove(uidFrom(draft.draftId), trash, { uid: true })) fail('mail-write-not-confirmed');
          }
          return { accepted: true, draftId: String(result.uidValidity) + ':' + result.uid, folderId: target };
        }
        const transport = nodemailer.createTransport({
          host: 'smtp.mail.me.com', port: 587, secure: false, requireTLS: true,
          tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
          auth: { user: credentials.username, pass: credentials.password },
          connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 25000,
          logger: false, debug: false, disableFileAccess: true, disableUrlAccess: true,
        });
        const close = () => transport.close();
        context.signal?.addEventListener('abort', close, { once: true });
        try {
          current();
          const sent = await transport.sendMail(mail);
          if (!sent.accepted?.length || sent.rejected?.length || sent.pending?.length) fail('mail-send-partial-or-unconfirmed');
          const accepted = new Set(sent.accepted.map(value => String(value).toLowerCase()));
          if ([...draft.to, ...draft.cc, ...draft.bcc].some(value => !accepted.has(value.toLowerCase()))) fail('mail-send-partial-or-unconfirmed');
          let draftRemoved = !draft.draftId;
          if (draft.draftId) {
            try {
              const trash = special('\\Trash');
              if (!trash || folder !== special('\\Drafts')) throw new Error('draft-cleanup-unavailable');
              current();
              draftRemoved = Boolean(await client.messageMove(uidFrom(draft.draftId), trash, { uid: true }));
            } catch { draftRemoved = false; }
          }
          const sentFolder = special('\\Sent');
          if (!sentFolder) return { accepted: true, sentCopySaved: false, draftRemoved,
            note: 'Email accepted; no Sent copy was saved. Check Drafts and Trash; do not resend.' };
          try {
            current();
            const MailComposer = require('nodemailer/lib/mail-composer');
            const compiled = new MailComposer({ ...mail, messageId: sent.messageId }).compile();
            compiled.keepBcc = true;
            const copied = await client.append(sentFolder, await compiled.build(), ['\\Seen']);
            if (!copied) throw new Error('sent-copy-not-confirmed');
            return { accepted: true, sentCopySaved: true, draftRemoved,
              ...(!draftRemoved ? { note: 'Email accepted and saved in Sent; the old draft could not be moved to Trash. Do not resend it.' } : {}) };
          } catch {
            return { accepted: true, sentCopySaved: false, draftRemoved,
              note: 'Email accepted; saving the Sent copy could not be confirmed. Check Drafts and Trash. Do not resend.' };
          }
        } finally { context.signal?.removeEventListener('abort', close); transport.close(); }
      }
      fail('unsupported-mail-operation', 400);
    } finally {
      lock?.release();
      context.signal?.removeEventListener('abort', abort);
      try { await client.logout(); } catch { client.close(); }
    }
  }
  return { capabilities: CAPABILITIES, execute };
}
module.exports = { createAppleMailProvider, MAX_SOURCE };
