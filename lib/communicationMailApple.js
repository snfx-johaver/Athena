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
      const mailboxes = await client.list();
      if (mailboxes.length > 1000) fail('mail-folder-list-too-large');
      const special = flag => mailboxes.find(row => row.specialUse === flag)?.path;
      if (input.operation === 'folders') return { folders: mailboxes.filter(row => !row.flags?.has('\\Noselect'))
        .map(row => ({ id: row.path, name: row.name || row.path, childCount: 0,
          ...(row.delimiter && row.path.includes(row.delimiter) && mailboxes.some(parent => !parent.flags?.has('\\Noselect')
            && parent.path === row.path.slice(0, row.path.lastIndexOf(row.delimiter)))
            ? { parentId: row.path.slice(0, row.path.lastIndexOf(row.delimiter)) } : {}),
          role: ({ '\\Inbox': 'inbox', '\\Drafts': 'drafts', '\\Sent': 'sent', '\\Trash': 'trash', '\\Archive': 'archive' })[row.specialUse] || '' })),
      nextCursor: null };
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
          messages.push({ id: messageId(raw.uid), subject: (envelope.subject || '').slice(0, 998),
            from: list(envelope.from), to: list(envelope.to), cc: list(envelope.cc), bcc: [],
            date: (envelope.date || raw.internalDate)?.toISOString() || '', unread: !raw.flags.has('\\Seen'),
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
