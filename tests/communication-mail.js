'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { createMailService, createMailRouter, validateMailRequest, validateDraft, MAX_ATTACHMENT } = require('../lib/communicationMail');
const { createMailProviders, plain, richMail, PERSONAL_TENANT, CAPABILITIES } = require('../lib/communicationMailProviders');
const { createAppleMailProvider } = require('../lib/communicationMailApple');
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const account = { id: '00000000-0000-4000-8000-000000000001', provider: 'microsoft', label: 'Synthetic personal account',
  accessToken: 'synthetic-only-token', accountType: 'personal', tenantId: PERSONAL_TENANT, capabilities: ['mail'] };
const context = { owner: 'synthetic-owner', assertCurrent() {} };
const draft = () => ({ mode: 'new', to: ['recipient@example.test'], cc: [], bcc: ['private@example.test'],
  subject: 'Exact synthetic subject', text: 'Exact synthetic body', attachments: [] });
const mailInput = (operation, rest = {}) => ({ operation, accountId: account.id, ...rest });
function fakeAccounts(value = account) {
  return { list: async () => [{ id: value.id, provider: value.provider, label: value.label, capabilities: ['mail'] }],
    withAccount: async (id, capability, work) => {
      assert.equal(id, value.id); assert.equal(capability, 'mail'); return work(structuredClone(value));
    } };
}
function fixtureProvider(execute) {
  return { microsoft: { capabilities: CAPABILITIES,
    execute: async (input, value, ctx) => input.operation === 'identity' ? { address: 'sender@example.test' } : execute(input, value, ctx) } };
}

test('bounded mail validation rejects header injection, arbitrary fields, attachment overflow and unknown operations', () => {
  assert.equal(validateDraft(draft()).subject, 'Exact synthetic subject');
  for (const invalid of [
    { ...draft(), to: ['valid@example.test\r\nBcc: other@example.test'] },
    { ...draft(), subject: 'hello\r\nX-Header: injected' },
    { ...draft(), text: '💌'.repeat(100000) },
    { ...draft(), mode: 'reply', messageId: undefined },
    { ...draft(), attachments: [{ name: '..\\outside', contentType: 'text/plain', content: 'YQ==' }] },
    { ...draft(), attachments: [{ name: 'large.bin', contentType: 'application/octet-stream',
      content: Buffer.alloc(MAX_ATTACHMENT + 1).toString('base64') }] },
  ]) assert.throws(() => validateDraft(invalid));
  assert.throws(() => validateMailRequest(mailInput('send', { reviewId: '00000000-0000-4000-8000-000000000002', draft: draft() })));
  assert.throws(() => validateMailRequest(mailInput('deleteEverything')));
  assert.throws(() => validateMailRequest(mailInput('read', { messageId: 'id', url: 'https://other.invalid' })));
});

test('review is exact, owner/account bound, expiring, and consumed once even when dispatch times out', async () => {
  let now = 1000000, dispatches = 0, forwarded;
  const service = createMailService({ accounts: fakeAccounts(), now: () => now,
    providers: fixtureProvider(async input => { dispatches++; forwarded = input; throw new Error('synthetic timeout'); }) });
  const input = draft();
  const review = await service.execute(mailInput('review', { draft: input }), context);
  assert.deepEqual(review.draft, input);
  assert.equal(review.from, 'sender@example.test');
  input.text = 'Changed locally after review';
  await assert.rejects(service.execute(mailInput('send', { reviewId: review.reviewId }), { ...context, owner: 'another-owner' }),
    { code: 'mail-review-expired' });
  assert.equal(dispatches, 0);
  await assert.rejects(service.execute(mailInput('send', { reviewId: review.reviewId }), context),
    { code: 'mail-write-unconfirmed-do-not-retry' });
  assert.equal(forwarded.draft.text, 'Exact synthetic body');
  await assert.rejects(service.execute(mailInput('send', { reviewId: review.reviewId }), context), { code: 'mail-review-expired' });
  assert.equal(dispatches, 1);
  const expired = await service.execute(mailInput('review', { draft: draft() }), context);
  now += 300001;
  await assert.rejects(service.execute(mailInput('send', { reviewId: expired.reviewId }), context), { code: 'mail-review-expired' });
});

test('concurrent sends admit only one reviewed dispatch and changed credentials invalidate approval', async () => {
  const value = structuredClone(account);
  let sent = 0;
  const service = createMailService({ accounts: fakeAccounts(value), providers: fixtureProvider(async () => {
    sent++; await new Promise(resolve => setTimeout(resolve, 5)); return { accepted: true };
  }) });
  const first = await service.execute(mailInput('review', { draft: draft() }), context);
  value.accessToken = 'synthetic-refreshed-token';
  await assert.rejects(service.execute(mailInput('send', { reviewId: first.reviewId }), context), { code: 'mail-review-expired' });
  const second = await service.execute(mailInput('review', { draft: draft() }), context);
  const results = await Promise.allSettled([service.execute(mailInput('send', { reviewId: second.reviewId }), context),
    service.execute(mailInput('send', { reviewId: second.reviewId }), context)]);
  assert.equal(results.filter(row => row.status === 'fulfilled').length, 1);
  assert.equal(sent, 1);
});

test('RSVP persists before dispatch and unknown responses cannot be replayed', async () => {
  const { PGlite } = require('@electric-sql/pglite');
  const { createFrostEffectsStore } = require('../lib/frostEffects');
  const db = new PGlite();
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/021_frost_effect_audit.sql'), 'utf8'));
    const effects = createFrostEffectsStore(() => ({ query: (...args) => db.query(...args) }));
    const accounts = { withAccount: async (_id, _capability, run) => run(account), list: async () => [] };
    let calls = 0;
    const providers = { microsoft: { capabilities: { rsvp: true }, execute: async () => {
      const rows = await db.query("SELECT state FROM frost_effects WHERE state = 'attempting'");
      assert.equal(rows.rows.length, 1);
      calls++;
      throw new Error('response lost');
    } } };
    const service = createMailService({ accounts, providers, effects });
    const input = mailInput('rsvp', { messageId: 'invitation-1', response: 'accept', revision: '"rev"', confirmed: true,
      actionId: require('node:crypto').randomUUID() });
    await assert.rejects(service.execute(input, context), { code: 'mail-write-unconfirmed-do-not-retry' });
    assert.equal((await db.query('SELECT state FROM frost_effects')).rows[0].state, 'unknown');
    await assert.rejects(service.execute(input, context), { code: 'frost-effect-unknown' });
    await assert.rejects(service.execute({ ...input, revision: '"new-rev"', actionId: require('node:crypto').randomUUID() }, context),
      { code: 'frost-effect-unresolved' });
    assert.equal(calls, 1);
  } finally { await db.close(); }
});

test('mail mutations use ledger action IDs and unresolved writes block a second dispatch', async () => {
  const { PGlite } = require('@electric-sql/pglite');
  const { randomUUID } = require('node:crypto');
  const { createFrostEffectsStore } = require('../lib/frostEffects');
  const db = new PGlite();
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/021_frost_effect_audit.sql'), 'utf8'));
    const effects = createFrostEffectsStore(() => ({ query: (...args) => db.query(...args) }));
    let failDispatch = false, calls = 0, activeActionId;
    const service = createMailService({ accounts: fakeAccounts(), effects, providers: fixtureProvider(async () => {
      assert.equal((await db.query('SELECT state FROM frost_effects WHERE action_id = $1', [activeActionId])).rows[0].state,
        'attempting', 'The effect must be persisted before provider dispatch');
      calls++;
      if (failDispatch) throw new Error('synthetic response lost');
      return { messageId: 'message-1' };
    }) });
    const completed = mailInput('mark', { messageId: 'message-1', unread: false, actionId: randomUUID() });
    activeActionId = completed.actionId;
    await service.execute(completed, context);
    assert.equal((await db.query('SELECT state, tool FROM frost_effects WHERE action_id = $1', [completed.actionId]))
      .rows[0].state, 'succeeded');
    assert.equal((await db.query('SELECT tool FROM frost_effects WHERE action_id = $1', [completed.actionId]))
      .rows[0].tool, 'mail.mutate');

    failDispatch = true;
    const uncertain = { ...completed, actionId: randomUUID() };
    activeActionId = uncertain.actionId;
    await assert.rejects(service.execute(uncertain, context), { code: 'mail-write-unconfirmed-do-not-retry' });
    assert.equal((await db.query('SELECT state FROM frost_effects WHERE action_id = $1', [uncertain.actionId]))
      .rows[0].state, 'unknown');
    const attempts = calls;
    await assert.rejects(service.execute(uncertain, context), { code: 'frost-effect-unknown' });
    await assert.rejects(service.execute({ ...uncertain, actionId: randomUUID() }, context), { code: 'frost-effect-unresolved' });
    assert.equal(calls, attempts);
    assert.throws(() => validateMailRequest(mailInput('mark', { messageId: 'message-1', unread: false })),
      { code: 'mail-action-required' });
  } finally { await db.close(); }
});

test('identical reviewed sends are distinct only after earlier outcomes are confirmed', async () => {
  const { PGlite } = require('@electric-sql/pglite');
  const { createFrostEffectsStore } = require('../lib/frostEffects');
  const db = new PGlite();
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/021_frost_effect_audit.sql'), 'utf8'));
    const effects = createFrostEffectsStore(() => ({ query: (...args) => db.query(...args) }));
    let calls = 0;
    const service = createMailService({ accounts: fakeAccounts(), effects, providers: fixtureProvider(async () => {
      calls++;
      if (calls === 3) throw new Error('receipt lost');
      return { messageId: 'message-' + calls };
    }) });
    const review = () => service.execute(mailInput('review', { draft: draft() }), context);
    const send = async item => service.execute(mailInput('send', { reviewId: item.reviewId }), context);
    await send(await review());
    await send(await review());
    await assert.rejects(send(await review()), { code: 'mail-write-unconfirmed-do-not-retry' });
    await assert.rejects(send(await review()), { code: 'frost-effect-unresolved' });
    assert.equal(calls, 3);
    const rows = (await db.query('SELECT state FROM frost_effects ORDER BY created_at')).rows;
    assert.deepEqual(rows.map(row => row.state), ['succeeded', 'succeeded', 'unknown']);
  } finally { await db.close(); }
});

test('Microsoft requires verified personal tenant before any network call', async () => {
  let requests = 0;
  const providers = createMailProviders({ fetchImpl: async () => { requests++; throw new Error('must not fetch'); } });
  await assert.rejects(providers.microsoft.execute({ operation: 'folders' }, { ...account, tenantId: 'corporate-tenant' }, context),
    { code: 'mail-personal-microsoft-required' });
  await assert.rejects(providers.microsoft.execute({ operation: 'folders' }, { ...account, accountType: undefined }, context),
    { code: 'mail-personal-microsoft-required' });
  assert.equal(requests, 0);
});

test('Graph paged folder/messages reads bind continuations to exact account, filter and route', async () => {
  const requests = [];
  const providers = createMailProviders({ fetchImpl: async (url, init) => {
    requests.push({ url, init });
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer synthetic-only-token');
    return json({ value: [{ id: 'm1', subject: 'Untrusted subject', from: { emailAddress: { address: 'sender@example.test' } },
      receivedDateTime: '2026-01-01T10:00:00Z', isRead: false }],
    '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$skiptoken=opaque' });
  } });
  const input = mailInput('list', { folderId: 'inbox', query: '', unread: false, sort: 'newest' });
  const first = await providers.microsoft.execute(input, account, context);
  assert.equal(first.messages[0].unread, true);
  await providers.microsoft.execute({ ...input, cursor: first.nextCursor }, account, context);
  assert.match(requests[1].url, /\$skiptoken=opaque/);
  await assert.rejects(providers.microsoft.execute({ ...input, query: 'changed', cursor: first.nextCursor }, account, context),
    { code: 'invalid-mail-cursor' });
  await assert.rejects(providers.microsoft.execute({ ...input, cursor: first.nextCursor + 'bad' }, account, context));
  assert.equal(requests.length, 2);
});

test('Graph personal inbox queries omit unsupported sensitivity while preserving filters and status metadata', async () => {
  const calls = [];
  const providers = createMailProviders({ fetchImpl: async url => {
    const query = new URL(url).searchParams;
    calls.push(query);
    if (query.get('$select').split(',').includes('sensitivity')) {
      return json({ error: { code: 'RequestBroker--ParseUri' } }, 400);
    }
    return json({ value: [{ id: 'm1', isRead: false, importance: 'high', flag: { flagStatus: 'flagged' } }] });
  } });
  for (const options of [{ sort: 'newest' }, { sort: 'oldest' }, { sort: 'newest', unread: true },
    { query: 'project', sort: 'newest' }]) {
    const result = await providers.microsoft.execute(mailInput('list', { folderId: 'inbox', ...options }), account, context);
    assert.equal(result.messages[0].importance, 'high');
    assert.equal(result.messages[0].flagged, true);
  }
  assert.equal(calls[0].get('$orderby'), 'receivedDateTime desc');
  assert.equal(calls[1].get('$orderby'), 'receivedDateTime asc');
  assert.equal(calls[2].get('$filter'), 'isRead eq false');
  assert.equal(calls[3].get('$search'), '"project"');
  assert.equal(calls[3].has('$orderby'), false);
  assert.ok(calls.every(query => query.get('$expand').includes('Integer 0x1081')));
});

test('Graph accepts equivalent OData folder-key continuations without changing provider pagination', async () => {
  for (const operation of ['list', 'folders']) {
    const calls = [], folderId = "folder'quoted=+";
    const suffix = operation === 'list' ? 'messages' : 'childFolders';
    const next = "https://graph.microsoft.com/v1.0/me/mailFolders('folder''quoted%3D%2B')/" + suffix + '?$skiptoken=opaque';
    const providers = createMailProviders({ fetchImpl: async url => {
      calls.push(url);
      return json({ value: operation === 'list' ? [{ id: 'm1' }] : [{ id: 'f1', displayName: 'Child' }],
        ...(calls.length === 1 ? { '@odata.nextLink': next } : {}) });
    } });
    const input = mailInput(operation, { folderId });
    const first = await providers.microsoft.execute(input, account, context);
    const second = await providers.microsoft.execute({ ...input, cursor: first.nextCursor }, account, context);
    assert.equal(calls[1], next);
    assert.equal(second.nextCursor, null);
    assert.equal(second[operation === 'list' ? 'messages' : 'folders'].length, 1);
    await assert.rejects(providers.microsoft.execute({ ...input, folderId: 'different', cursor: first.nextCursor }, account, context),
      { code: 'invalid-mail-cursor' });
    assert.equal(calls.length, 2);
  }
});

test('Graph rejects next links outside the exact account folder and collection', async () => {
  const root = 'https://graph.microsoft.com/v1.0/me/';
  for (const next of [
    root + "mailFolders('other')/messages?$skiptoken=opaque",
    root + "mailFolders('inbox')/childFolders?$skiptoken=opaque",
    root + "mailFolders('inbox')/messages/other",
    root + "mailFolders('inbox')/messages#fragment",
    'https://outside.invalid/v1.0/me/mailFolders/inbox/messages',
    'https://graph.microsoft.com/v1.0/users/other/messages',
    { url: root + 'messages' },
  ]) {
    let calls = 0;
    const providers = createMailProviders({ fetchImpl: async () => {
      calls++;
      return json({ value: [], '@odata.nextLink': next });
    } });
    await assert.rejects(providers.microsoft.execute(mailInput('list', { folderId: 'inbox' }), account, context),
      { code: 'invalid-mail-provider-response' });
    assert.equal(calls, 1);
  }
});

test('Graph sends exactly reviewed recipient/body/attachment JSON once and never follows attachment redirects', async () => {
  const requests = [];
  const providers = createMailProviders({ fetchImpl: async (url, init) => {
    requests.push({ url, init });
    if (url.endsWith('/sendMail')) return new Response(null, { status: 202 });
    if (url.includes('/attachments/')) return json({ '@odata.type': '#microsoft.graph.referenceAttachment',
      sourceUrl: 'https://outside.invalid/secret', size: 12 });
    throw new Error('unexpected request');
  } });
  const value = draft(); value.attachments.push({ name: 'note.txt', contentType: 'text/plain', content: 'bm90ZQ==' });
  await providers.microsoft.execute({ operation: 'send', draft: value }, account, context);
  const sent = JSON.parse(requests[0].init.body);
  assert.equal(sent.message.body.content, value.text);
  assert.equal(sent.message.bccRecipients[0].emailAddress.address, 'private@example.test');
  assert.equal(sent.message.attachments[0].contentBytes, 'bm90ZQ==');
  await assert.rejects(providers.microsoft.execute({ operation: 'attachment', messageId: '../m', attachmentId: 'external' }, account, context),
    { code: 'mail-attachment-unavailable' });
  assert.equal(requests.length, 2);
  assert.ok(requests.every(row => row.url.startsWith('https://graph.microsoft.com/v1.0/me/')));
});

test('Gmail search/labels are provider backed and HTML preserves formatting without remote content', async () => {
  const requests = [], googleAccount = { ...account, provider: 'google' };
  const providers = createMailProviders({ fetchImpl: async (url, init) => {
    requests.push({ url, init });
    if (url.includes('/messages?')) return json({ messages: [{ id: 'google-m1' }], nextPageToken: 'opaque-token' });
    if (url.includes('/messages/google-m1')) return json({ id: 'google-m1', internalDate: '1700000000000', labelIds: ['UNREAD'],
      payload: { mimeType: 'text/html', headers: [{ name: 'Subject', value: '=?UTF-8?B?SGVsbG8=?=' },
        { name: 'From', value: 'Synthetic <sender@example.test>' }],
      body: { data: Buffer.from('<p>Safe text</p><img src="https://tracking.invalid/pixel"><script>steal()</script><form>hidden</form>').toString('base64url') } } });
    throw new Error('unexpected request');
  } });
  const result = await providers.google.execute(mailInput('list', { folderId: 'INBOX', query: 'project', unread: true, sort: 'newest' }), googleAccount, context);
  assert.equal(result.messages[0].subject, 'Hello');
  assert.equal(result.messages[0].text.trim(), 'Safe text');
  assert.equal(result.messages[0].html, '<p>Safe text</p>');
  const url = new URL(requests[0].url);
  assert.equal(url.searchParams.get('labelIds'), 'INBOX');
  assert.equal(url.searchParams.get('q'), 'project is:unread');
  assert.equal(requests.length, 2);
  assert.ok(result.nextCursor);
  assert.doesNotMatch(plain('<iframe src="https://outside.invalid"></iframe><p>Visible &amp; text</p>'), /iframe|outside/);
  assert.match(plain('<p>Visible &amp; text</p>'), /Visible & text/);
});
test('HTML-only MIME mail preserves formatted content and produces a safe plain-text quote', async () => {
  const raw = Buffer.from('From: sender@example.test\r\nTo: owner@example.test\r\n'
    + 'Subject: HTML message\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n'
    + '<h2>Hello &amp; welcome</h2><p>Read <a href="https://example.test/story">the story</a>.</p>'
    + '<script>steal()</script><img src="https://tracking.invalid/pixel">');
  const parsed = await require('mailparser').simpleParser(raw, {
    skipImageLinks: true, skipTextToHtml: true, skipHtmlToText: true, maxHtmlLengthToParse: 1024 * 1024,
  });
  assert.equal(parsed.subject, 'HTML message');
  assert.match(plain(parsed.html), /Hello & welcome/i);
  assert.match(plain(parsed.html), /Read the story/);
  assert.doesNotMatch(plain(parsed.html), /steal|tracking|example\.test/);
  assert.match(richMail(parsed.html), /<a href="https:\/\/example.test\/story"/);
  assert.doesNotMatch(richMail(parsed.html), /steal|tracking/);
  const generated = await require('mailparser').simpleParser(raw);
  assert.match(generated.text, /Hello & welcome/i);
  assert.match(generated.text, /the story/i);
});
test('rich mail keeps headings, emphasis, links and tables but drops executable and tracking content', () => {
  const html = richMail('<h2>Invoice</h2><table><tr><td style="color:#123456;text-align:right;background:url(https://tracking.invalid/css)">'
    + '<b>Total</b> <em>42</em></td></tr></table><a href="https://example.test/receipt" onclick="steal()">Receipt</a>'
    + '<a href="javascript:steal()">bad link</a><script>steal()</script><style>@import "https://tracking.invalid/style";</style>'
    + '<img src="https://tracking.invalid/pixel"><iframe src="https://tracking.invalid/frame"></iframe>'
    + '<form action="https://tracking.invalid/post"><input autofocus onfocus="steal()"></form><svg><script>steal()</script></svg>');
  assert.match(html, /<h2>Invoice<\/h2>/); assert.match(html, /<table>/);
  assert.match(html, /<b>Total<\/b> <em>42<\/em>/);
  assert.match(html, /style="color:#123456;text-align:right"/);
  assert.match(html, /href="https:\/\/example.test\/receipt"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /tracking|steal|script|onclick|iframe|form|input|img|svg|url\(/i);
  assert.throws(() => richMail('x'.repeat(1024 * 1024 + 1)), { code: 'mail-body-too-large' });
});
test('Graph requests formatted content only for reads while retaining a plain-text quote and sanitized HTML', async () => {
  const calls = [], providers = createMailProviders({ fetchImpl: async (url, init) => {
    calls.push({ url, init });
    return json({ id: 'm1', body: { contentType: 'HTML', content: '<h2>Hello</h2><p><strong>World</strong></p><img src="https://tracking.invalid/">' } });
  } });
  const result = await providers.microsoft.execute(mailInput('read', { messageId: 'm1' }), account, context);
  assert.equal(calls[0].init.headers.Prefer, 'outlook.timezone="UTC", outlook.body-content-type="html"');
  assert.equal(result.message.html, '<h2>Hello</h2><p><strong>World</strong></p>');
  assert.match(result.message.text, /World/); assert.doesNotMatch(result.message.text, /tracking/);
});
test('nested Gmail labels expose real parent identities for in-place folder dropdowns', async () => {
  const providers = createMailProviders({ fetchImpl: async () => json({ labels: [
    { id: 'parent', name: 'Projects', type: 'user' }, { id: 'child', name: 'Projects/Work', type: 'user' },
    { id: 'leaf', name: 'Projects/Work/Notes', type: 'user' },
  ] }) });
  const result = await providers.google.execute(mailInput('folders'), { ...account, provider: 'google' }, context);
  assert.equal(result.folders.find(item => item.id === 'child').parentId, 'parent');
  assert.equal(result.folders.find(item => item.id === 'leaf').parentId, 'child');
});

test('Gmail MIME send preserves exact text, Bcc, safe binary attachment and never resolves local paths/URLs', async () => {
  const requests = [];
  const providers = createMailProviders({ fetchImpl: async (url, init) => {
    requests.push({ url, init });
    if (url.endsWith('/profile')) return json({ emailAddress: 'owner@example.test' });
    if (url.endsWith('/messages/send')) return json({ id: 'accepted-google-message' });
    throw new Error('unexpected request');
  } });
  const value = draft();
  value.attachments.push({ name: 'receipt.txt', contentType: 'text/plain', content: 'b25seSB0ZXh0' });
  await providers.google.execute({ operation: 'send', draft: value }, { ...account, provider: 'google' }, context);
  const raw = Buffer.from(JSON.parse(requests[1].init.body).raw, 'base64url');
  const parsed = await require('mailparser').simpleParser(raw);
  assert.equal(parsed.from.value[0].address, 'owner@example.test');
  assert.equal(parsed.bcc.value[0].address, 'private@example.test');
  assert.equal(parsed.subject, value.subject);
  assert.equal(parsed.text.trim(), value.text);
  assert.equal(parsed.attachments[0].content.toString(), 'only text');
  assert.equal(requests.length, 2);
});

test('Gmail save/update drafts, mark-read and archive verify provider receipts rather than treating null as success', async () => {
  const requests = [];
  let badReceipt = false;
  const providers = createMailProviders({ fetchImpl: async (url, init) => {
    requests.push({ url, init });
    if (url.endsWith('/profile')) return json({ emailAddress: 'owner@example.test' });
    if (url.includes('/drafts')) return json({ id: 'draft-1' });
    if (url.endsWith('/modify')) return json(badReceipt ? {} : { id: 'm1', labelIds: ['SENT'] });
    throw new Error('unexpected request');
  } });
  const value = { ...account, provider: 'google' };
  const created = await providers.google.execute({ operation: 'saveDraft', draft: draft() }, value, context);
  assert.equal(created.draftId, 'draft-1');
  await providers.google.execute({ operation: 'saveDraft', draft: { ...draft(), draftId: 'draft-1' } }, value, context);
  assert.equal(requests.find(row => row.url.endsWith('/drafts/draft-1')).init.method, 'PUT');
  await providers.google.execute({ operation: 'mark', messageId: 'm1', unread: false }, value, context);
  await providers.google.execute({ operation: 'move', messageId: 'm1', destination: 'ARCHIVE' }, value, context);
  badReceipt = true;
  await assert.rejects(providers.google.execute({ operation: 'mark', messageId: 'm1', unread: false }, value, context),
    { code: 'mail-write-not-confirmed' });
});

test('Graph forward removes unreviewed original attachments and patches exact text before sending', async () => {
  const requests = [], value = { ...draft(), mode: 'forward', messageId: 'original-1' };
  const providers = createMailProviders({ fetchImpl: async (url, init) => {
    requests.push({ url, init });
    if (url.endsWith('/createForward')) return json({ id: 'new-draft' }, 201);
    if (url.endsWith('/attachments?$top=30&$select=id')) return json({ value: [{ id: 'original-file' }] });
    if (init.method === 'PATCH') return json({ id: 'new-draft', ...JSON.parse(init.body) });
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    if (url.endsWith('/send')) return new Response(null, { status: 202 });
    throw new Error('unexpected request');
  } });
  await providers.microsoft.execute({ operation: 'send', draft: value }, account, context);
  assert.deepEqual(requests.map(row => row.init.method), ['POST', 'GET', 'PATCH', 'DELETE', 'POST']);
  const changed = JSON.parse(requests[2].init.body);
  assert.equal(changed.body.content, value.text);
  assert.equal(changed.subject, value.subject);
  assert.equal(requests[4].url, 'https://graph.microsoft.com/v1.0/me/messages/new-draft/send');
});

test('iCloud uses only fixed TLS endpoints, UID-validity message IDs and explicit flag writes', async () => {
  const calls = [];
  class ImapFlow {
    constructor(config) {
      calls.push(['imap', config]); this.mailbox = { uidValidity: 42n, exists: 1 };
    }
    async connect() {}
    async list() { return [{ path: 'INBOX', name: 'Inbox', flags: new Set(), specialUse: '\\Inbox' },
      { path: 'INBOX/Work', name: 'Work', delimiter: '/', flags: new Set() }]; }
    async getMailboxLock() { return { release() {} }; }
    async fetchOne(_uid, query) {
      return query.size ? { size: 200 } : { source: Buffer.from('synthetic raw'),
        flags: new Set(), internalDate: new Date('2026-01-01T00:00:00Z') };
    }
    async messageFlagsAdd(uid, flags, options) { calls.push(['flags', uid, flags, options]); return true; }
    async logout() {}
    close() {}
  }
  const provider = createAppleMailProvider({ ImapFlow, nodemailer: {}, simpleParser: async () => ({
    subject: 'Synthetic Apple email', text: 'Text quote', html: '<p><em>Formatted</em></p><img src="https://tracking.invalid">',
    from: { value: [{ address: 'sender@example.test' }] }, attachments: [],
  }) });
  const value = { ...account, provider: 'apple', apple: { username: 'owner@icloud.com', password: 'synthetic-app-password' } };
  const read = await provider.execute({ operation: 'read', messageId: '42:7', folderId: 'INBOX' }, value, context);
  assert.equal(read.message.id, '42:7');
  assert.equal(read.message.unread, true);
  assert.equal(read.message.html, '<p><em>Formatted</em></p>');
  const folders = await provider.execute({ operation: 'folders' }, value, context);
  assert.equal(folders.folders.find(item => item.id === 'INBOX/Work').parentId, 'INBOX');
  await provider.execute({ operation: 'mark', messageId: '42:7', folderId: 'INBOX', unread: false }, value, context);
  assert.deepEqual(calls.find(row => row[0] === 'flags').slice(1), [7, ['\\Seen'], { uid: true }]);
  assert.equal(calls[0][1].host, 'imap.mail.me.com');
  assert.equal(calls[0][1].secure, true);
  assert.equal(calls[0][1].tls.rejectUnauthorized, true);
  await assert.rejects(provider.execute({ operation: 'read', messageId: '41:7', folderId: 'INBOX' }, value, context),
    { code: 'mail-message-changed' });
});

test('iCloud SMTP requires STARTTLS and full recipient acceptance and reports Sent-copy failure without another send', async () => {
  const calls = [];
  class ImapFlow {
    constructor() { this.mailbox = { uidValidity: 42n, exists: 0 }; }
    async connect() {}
    async list() { return [{ path: 'INBOX', specialUse: '\\Inbox', flags: new Set() },
      { path: 'Sent Messages', specialUse: '\\Sent', flags: new Set() }]; }
    async getMailboxLock() { return { release() {} }; }
    async append() { calls.push(['append']); throw new Error('synthetic sent-copy timeout'); }
    async logout() {}
    close() {}
  }
  const nodemailer = { createTransport(config) {
    calls.push(['smtp', config]);
    return { async sendMail(mail) {
      calls.push(['send', mail]);
      return { accepted: ['recipient@example.test', 'private@example.test'], rejected: [],
        messageId: '<synthetic-message@example.test>' };
    }, close() {} };
  } };
  const provider = createAppleMailProvider({ ImapFlow, nodemailer, simpleParser: async () => ({}) });
  const value = { ...account, provider: 'apple', apple: { username: 'owner@icloud.com', password: 'synthetic-only' } };
  const result = await provider.execute({ operation: 'send', draft: draft() }, value, context);
  const smtp = calls.find(row => row[0] === 'smtp')[1];
  assert.equal(smtp.host, 'smtp.mail.me.com'); assert.equal(smtp.requireTLS, true);
  assert.equal(smtp.port, 587); assert.equal(smtp.tls.rejectUnauthorized, true);
  assert.equal(calls.filter(row => row[0] === 'send').length, 1);
  assert.equal(result.accepted, true); assert.equal(result.sentCopySaved, false);
  assert.match(result.note, /Do not resend/);
});

test('iCloud saved reply replacement keeps the exact reference and locks the saved draft mailbox, not Inbox', async () => {
  const calls = [];
  class ImapFlow {
    constructor() { this.mailbox = { uidValidity: 42n, exists: 1 }; }
    async connect() {}
    async list() { return [{ path: 'INBOX', specialUse: '\\Inbox', flags: new Set() },
      { path: 'Drafts', specialUse: '\\Drafts', flags: new Set() }, { path: 'Trash', specialUse: '\\Trash', flags: new Set() }]; }
    async getMailboxLock(folder) { calls.push(['lock', folder]); this.mailbox.uidValidity = folder === 'Drafts' ? 99n : 42n; return { release() {} }; }
    async append(folder, source) { calls.push(['append', folder, source]); return { uid: 2, uidValidity: 99n }; }
    async messageMove(uid, target) { calls.push(['move', uid, target]); return true; }
    async logout() {}
    close() {}
  }
  const provider = createAppleMailProvider({ ImapFlow, nodemailer: {}, simpleParser: async () => { throw new Error('must not refetch original in wrong folder'); } });
  const value = { ...account, provider: 'apple', apple: { username: 'owner@icloud.com', password: 'synthetic-only' } };
  const saved = await provider.execute({ operation: 'saveDraft', draft: { ...draft(), mode: 'reply',
    messageId: '42:7', draftId: '99:1', folderId: 'Drafts', inReplyTo: '<original@example.test>' } }, value, context);
  assert.equal(saved.draftId, '99:2'); assert.equal(saved.folderId, 'Drafts');
  assert.deepEqual(calls.find(row => row[0] === 'lock'), ['lock', 'Drafts']);
  assert.deepEqual(calls.find(row => row[0] === 'move'), ['move', 1, 'Trash']);
  const parsed = await require('mailparser').simpleParser(calls.find(row => row[0] === 'append')[2]);
  assert.equal(parsed.inReplyTo, '<original@example.test>');
  assert.equal(parsed.bcc.value[0].address, 'private@example.test');
});

test('Email router enforces Athena sessions and projects only safe errors without credentials', async () => {
  let calls = 0;
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    if (req.headers['x-synthetic-auth'] === 'yes') req.session = { authenticated: true, username: 'owner', createdAt: Date.now() };
    if (req.headers['x-synthetic-native'] === 'yes') req.communicationActor = 'openclaw';
    next();
  });
  app.use('/mail', createMailRouter({ service: { async execute(input, ctx) {
    calls++; assert.equal(ctx.owner, 'owner');
    if (input.operation === 'accounts') return { source: 'communication-mail', operation: 'accounts', accounts: [] };
    throw new Error('secret synthetic credential must not leak');
  } } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/mail`;
  try {
    const denied = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"operation":"accounts"}' });
    assert.equal(denied.status, 401); assert.equal(calls, 0);
    const nativeDenied = await fetch(url, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-synthetic-native': 'yes' }, body: '{"operation":"accounts"}' });
    assert.equal(nativeDenied.status, 401); assert.equal(calls, 0);
    const allowed = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-synthetic-auth': 'yes' },
      body: '{"operation":"accounts"}' });
    assert.equal(allowed.status, 200); assert.equal(allowed.headers.get('cache-control'), 'no-store, private');
    const failure = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-synthetic-auth': 'yes' },
      body: '{"operation":"read"}' });
    assert.equal(failure.status, 502); assert.doesNotMatch(await failure.text(), /credential|secret/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('explicit Email owner resolver admits authenticated native actors without creating browser sessions and fails closed otherwise', async () => {
  const owners = [], resolved = [];
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    if (req.headers['x-synthetic-auth'] === 'yes') req.session = { authenticated: true, username: 'browser-owner' };
    if (req.headers['x-synthetic-native'] === 'yes') req.communicationActor = 'openclaw';
    next();
  });
  app.use('/mail', createMailRouter({
    owner(req) {
      resolved.push(req);
      if (req.communicationActor === 'openclaw') return 'native:communication';
      if (req.headers['x-synthetic-invalid-owner'] === 'blank') return '   ';
      return req.session?.authenticated ? req.session.username : null;
    },
    service: { async execute(input, ctx) {
      owners.push(ctx.owner);
      return { source: 'communication-mail', operation: input.operation, accounts: [] };
    } },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/mail`;
  const post = headers => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: '{"operation":"accounts","communicationActor":"openclaw"}' });
  try {
    const denied = await post({});
    assert.equal(denied.status, 401); assert.equal(owners.length, 0);
    const native = await post({ 'x-synthetic-native': 'yes' });
    assert.equal(native.status, 200);
    assert.equal(resolved[1].session, undefined);
    assert.deepEqual(owners, ['native:communication']);
    const browser = await post({ 'x-synthetic-auth': 'yes' });
    assert.equal(browser.status, 200);
    assert.deepEqual(owners, ['native:communication', 'browser-owner']);
    const invalid = await post({ 'x-synthetic-invalid-owner': 'blank' });
    assert.equal(invalid.status, 401); assert.equal(owners.length, 2);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

function mailDom() {
  const dom = fixtureDom();
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const source = (read('public/js/frost/widgetIcons.js') + '\n' + read('public/js/frost/resizeIcon.js') + '\n' + read('public/js/frost/dialogWindow.js') + '\n' + read('public/js/communication/providerIcon.js') + '\n' + read('public/js/communication/mail.js'))
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const exports = new Function(...Object.keys(dom.globals), source + '\nreturn { createMailView, replyMailDraft, mailDateGroup };')(...Object.values(dom.globals));
  return { ...dom, ...exports };
}

test('Email restores the selected account, folder and filters after reopening', async () => {
  const dom = mailDom(), values = new Map(), calls = [];
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) };
  const request = async input => {
    calls.push(structuredClone(input));
    const base = { source: 'communication-mail', operation: input.operation };
    if (input.operation === 'accounts') return { ...base, accounts: [
      { id: 'first', provider: 'microsoft', label: 'First', capabilities: CAPABILITIES },
      { id: 'second', provider: 'microsoft', label: 'Second', capabilities: CAPABILITIES },
    ] };
    if (input.operation === 'folders') return { ...base, folders: [
      { id: 'inbox', name: 'Inbox' }, { id: 'archive', name: 'Archive' },
    ] };
    if (input.operation === 'list') return { ...base, messages: [], nextCursor: null };
    throw new Error('unexpected operation');
  };
  const first = dom.createMailView({ document: dom.document, storage, request });
  dom.document.body.append(first.element); first.start(); await settle();
  const accountPicker = dom.button(first.element, 'Email account');
  accountPicker.value = 'second'; accountPicker.fire('change'); await settle();
  first.element.querySelector('[data-folder-id="archive"]').querySelector('button').fire('click'); await settle();
  const unread = first.element.querySelectorAll('input').find(input => input.type === 'checkbox');
  unread.checked = true; unread.fire('change'); await settle();
  const sort = dom.button(first.element, 'Sort email');
  sort.value = 'oldest'; sort.fire('change'); await settle();
  first.stop();
  calls.length = 0;
  const second = dom.createMailView({ document: dom.document, storage, request });
  dom.document.body.append(second.element); second.start(); await settle();
  const list = calls.find(input => input.operation === 'list');
  assert.equal(list.accountId, 'second');
  assert.equal(list.folderId, 'archive');
  assert.equal(list.unread, true);
  assert.equal(list.sort, 'oldest');
  second.stop();
});

test('shared Email UI uses injected transport, plain text, reply-all recipients and exact review before single send', async () => {
  const dom = mailDom(), calls = [];
  const message = { id: 'm1', subject: '<img src=x onerror=alert(1)>', from: [{ address: 'sender@example.test' }],
    to: [{ address: 'owner@example.test' }, { address: 'other@example.test' }], cc: [{ address: 'copy@example.test' }],
    date: '2026-01-01T00:00:00Z', text: '<script>untrusted text</script>', unread: true, attachments: [] };
  const view = dom.createMailView({ document: dom.document, request: async input => {
    calls.push(structuredClone(input));
    const response = { source: 'communication-mail', operation: input.operation };
    if (input.operation === 'accounts') return { ...response, accounts: [{ id: account.id, provider: 'microsoft',
      address: 'owner@example.test', label: 'Personal', capabilities: CAPABILITIES }] };
    if (input.operation === 'folders') return { ...response, folders: [{ id: 'inbox', name: 'Inbox' }], nextCursor: null };
    if (input.operation === 'list') return { ...response, messages: [message], nextCursor: null };
    if (input.operation === 'read') return { ...response, message };
    if (input.operation === 'review') return { ...response, from: 'owner@example.test', reviewId: 'review-once', draft: structuredClone(input.draft) };
    if (input.operation === 'send') throw new Error('synthetic ambiguous network failure');
    throw new Error('unexpected operation');
  } });
  dom.document.body.append(view.element); view.start(); await settle();
  assert.equal(calls[0].operation, 'accounts');
  dom.button(view.element, message.subject).fire('click'); await settle();
  assert.match(view.element.textContent, /<script>untrusted text<\/script>/);
  assert.equal(view.element.querySelectorAll('iframe,img,script').length, 0);
  dom.button(view.element, 'Reply all').fire('click');
  assert.equal(dom.button(view.element, 'Send this exact email'), null);
  assert.equal(view.element.querySelector('[aria-label="To"]').value, 'sender@example.test, other@example.test');
  dom.button(view.element, 'Review before sending').fire('click'); await settle();
  assert.deepEqual(calls.find(row => row.operation === 'review').draft.to, ['sender@example.test', 'other@example.test']);
  const send = dom.button(view.element, 'Send this exact email');
  send.fire('click'); await settle(); send.fire('click'); await settle();
  assert.equal(calls.filter(row => row.operation === 'send').length, 1);
  assert.match(view.element.textContent, /Do not resend/);
  view.stop();
  assert.doesNotMatch(view.element.textContent, /untrusted text/);
});

test('stopped shared Email view rejects late provider data and never starts another request', async () => {
  const dom = mailDom();
  let complete, calls = 0;
  const view = dom.createMailView({ document: dom.document, request: async () => {
    calls++;
    return new Promise(resolve => { complete = resolve; });
  } });
  dom.document.body.append(view.element); view.start(); view.stop();
  complete({ source: 'communication-mail', operation: 'accounts', accounts: [{ id: account.id, provider: 'microsoft',
    label: 'Must not appear', capabilities: CAPABILITIES }] });
  await settle();
  assert.equal(calls, 1); assert.doesNotMatch(view.element.textContent, /Must not appear/);
});
test('Email folder dropdowns expand in place, retain siblings and render rich mail in an isolated frame', async () => {
  const dom = mailDom(), calls = [];
  const message = { id: 'm1', subject: 'Formatted example', from: [], to: [], text: 'Hello', html: '<p><b>Hello</b></p>' };
  const view = dom.createMailView({ document: dom.document, request: async input => {
    calls.push(input);
    const base = { source: 'communication-mail', operation: input.operation };
    if (input.operation === 'accounts') return { ...base, accounts: [{ id: 'm', provider: 'microsoft', label: 'Personal', capabilities: CAPABILITIES }] };
    if (input.operation === 'folders') return { ...base, folders: input.folderId
      ? [{ id: 'child', name: 'Nested work', childCount: 0 }]
      : [{ id: 'inbox', name: 'Inbox', childCount: 1 }, { id: 'archive', name: 'Archive', childCount: 0 }] };
    if (input.operation === 'list') return { ...base, messages: [message] };
    if (input.operation === 'read') return { ...base, message };
    throw new Error('unexpected operation');
  } });
  dom.document.body.append(view.element); view.start(); await settle();
  const details = view.element.querySelector('details');
  assert(details); assert.equal(dom.button(view.element, 'Open folder Nested work'), null);
  details.open = true; details.fire('toggle'); await settle();
  assert(dom.button(view.element, 'Open folder Archive'));
  assert(dom.button(view.element, 'Open folder Nested work'));
  details.open = false; details.fire('toggle'); details.open = true; details.fire('toggle'); await settle();
  assert.equal(calls.filter(item => item.operation === 'folders' && item.folderId === 'inbox').length, 1);
  dom.button(view.element, 'Open folder Nested work').fire('click'); await settle();
  assert.equal(calls.at(-1).folderId, 'child');
  dom.button(view.element, message.subject).fire('click'); await settle();
  const frame = view.element.querySelector('iframe');
  assert(frame); assert.match(frame.srcdoc, /<p><b>Hello<\/b><\/p>/);
  assert.match(frame.srcdoc, /default-src 'none'/);
  assert.doesNotMatch(frame.getAttribute('sandbox'), /allow-scripts|allow-same-origin|allow-forms|allow-top-navigation/);
  assert.equal(frame.getAttribute('referrerpolicy'), 'no-referrer');
  assert.equal(dom.button(view.element, 'Reply').textContent, '');
  view.clear(); assert.equal(view.element.querySelector('iframe'), null);
});

test('folder, flag and RSVP inputs reject unsafe or incomplete mutations', () => {
  for (const input of [
    mailInput('flag', { messageId: 'm1', flagged: 'yes' }),
    mailInput('folderCreate', { name: '../escape' }),
    mailInput('folderRename', { folderId: 'f1', name: ' \r\n ' }),
    mailInput('folderMove', { folderId: 'f1', destination: 'f1' }),
    mailInput('folderDelete'),
    mailInput('rsvp', { messageId: 'm1', response: 'accept', confirmed: false, revision: '"v1"' }),
    mailInput('rsvp', { messageId: 'm1', response: 'accept', confirmed: true, revision: 'v1\r\nHeader: injected' }),
  ]) assert.throws(() => validateMailRequest(input));
  assert.equal(validateMailRequest(mailInput('folderCreate', { name: 'Projects',
    actionId: require('node:crypto').randomUUID() })).name, 'Projects');
});

test('Graph exposes real list status/count metadata and confirms flags and folder edits', async () => {
  const calls = [];
  let badReceipt = false;
  const providers = createMailProviders({ fetchImpl: async (url, init) => {
    calls.push({ url, init });
    if (init.method === 'PATCH' && url.endsWith('/messages/m1')) return json({ id: 'm1', flag: { flagStatus: badReceipt ? 'notFlagged' : 'flagged' } });
    if (init.method === 'POST' && url.endsWith('/childFolders')) return json({ id: 'new-folder', displayName: 'Projects' }, 201);
    if (init.method === 'PATCH') return json({ id: 'new-folder', displayName: 'Work' });
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    if (url.includes('/messages?')) return json({ value: [{ id: 'm1', hasAttachments: true, importance: 'high',
      flag: { flagStatus: 'flagged' }, '@odata.type': '#microsoft.graph.eventMessageRequest',
      singleValueExtendedProperties: [{ id: 'Integer 0x1081', value: '102' }] }] });
    return json({ value: [{ id: 'inbox', displayName: 'Inbox', totalItemCount: 19, unreadItemCount: 3 }] });
  } });
  const folders = await providers.microsoft.execute(mailInput('folders'), account, context);
  assert.equal(folders.folders[0].total, 19); assert.equal(folders.folders[0].unread, 3);
  const list = await providers.microsoft.execute(mailInput('list'), account, context);
  assert.equal(list.messages[0].replied, true); assert.equal(list.messages[0].flagged, true);
  assert.equal(list.messages[0].invitation, true); assert.equal(list.messages[0].hasAttachments, true);
  await providers.microsoft.execute(mailInput('flag', { messageId: 'm1', flagged: true }), account, context);
  badReceipt = true;
  await assert.rejects(providers.microsoft.execute(mailInput('flag', { messageId: 'm1', flagged: true }), account, context),
    { code: 'mail-write-not-confirmed' });
  await providers.microsoft.execute(mailInput('folderCreate', { folderId: 'inbox', name: 'Projects' }), account, context);
  await providers.microsoft.execute(mailInput('folderRename', { folderId: 'new-folder', name: 'Work' }), account, context);
  await providers.microsoft.execute(mailInput('folderDelete', { folderId: 'new-folder' }), account, context);
  assert.deepEqual(JSON.parse(calls.find(call => call.url.endsWith('/childFolders')).init.body), { displayName: 'Projects' });
  assert(calls.some(call => call.init.method === 'DELETE' && call.url.endsWith('/mailFolders/new-folder')));
});

test('Gmail list requests MIME metadata without attachment or body bytes', async () => {
  const calls = [];
  const providers = createMailProviders({ fetchImpl: async (url, init) => {
    calls.push({ url, init });
    if (url.includes('/messages?')) return json({ messages: [{ id: 'g1' }] });
    if (url.endsWith('/modify')) return json({ id: 'g1', labelIds: ['STARRED'] });
    if (url.endsWith('/labels')) return init.method === 'POST'
      ? json({ id: 'new', name: 'Projects/Notes' }) : json({ labels: [{ id: 'parent', name: 'Projects', type: 'user' }] });
    return json({ id: 'g1', labelIds: ['STARRED', 'IMPORTANT'], payload: { headers: [], parts: [
      { filename: 'note.txt', mimeType: 'text/plain', body: { attachmentId: 'a1', size: 12 } },
      { partId: '2', filename: 'inline.txt', mimeType: 'text/plain', body: { size: 4 } },
    ] } });
  } });
  const google = { ...account, provider: 'google' };
  const list = await providers.google.execute(mailInput('list'), google, context);
  assert.equal(list.messages[0].hasAttachments, true); assert.equal(list.messages[0].flagged, true);
  assert.equal(list.messages[0].attachments[1].id, 'part:2');
  const messageRequest = new URL(calls.find(call => call.url.includes('/messages/g1?')).url);
  assert.equal(messageRequest.searchParams.get('format'), 'full');
  assert.match(messageRequest.searchParams.get('fields'), /body\(size,attachmentId\)/);
  assert.doesNotMatch(messageRequest.searchParams.get('fields'), /\bdata\b/);
  await providers.google.execute(mailInput('flag', { messageId: 'g1', flagged: true }), google, context);
  assert.deepEqual(JSON.parse(calls.find(call => call.url.endsWith('/modify')).init.body), { addLabelIds: ['STARRED'] });
  await providers.google.execute(mailInput('folderCreate', { folderId: 'parent', name: 'Notes' }), google, context);
  await assert.rejects(providers.google.execute(mailInput('folderDelete', { folderId: 'INBOX' }), google, context),
    { code: 'mail-system-folder-protected' });
});

test('invitation agenda requires Calendar permission and RSVP binds revision and verifies provider state', async () => {
  const calls = [], grants = [];
  let revision = 'W/"v1"', response = 'notResponded', badReadback = false, declined = false;
  const event = () => ({ id: 'event-1', subject: 'Planning', '@odata.etag': revision,
    start: { dateTime: '2026-12-09T13:00:00', timeZone: 'UTC' }, end: { dateTime: '2026-12-09T13:30:00', timeZone: 'UTC' },
    responseStatus: { response } });
  const providers = createMailProviders({ fetchImpl: async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/accept')) { response = 'accepted'; return new Response(null, { status: 202 }); }
    if (url.endsWith('/decline')) { declined = true; return new Response(null, { status: 202 }); }
    if (url.includes('/calendarView?')) return json({ value: [event()] });
    if (url.includes('/events/event-1?')) return declined ? json({ error: 'gone' }, 404)
      : json({ id: 'event-1', responseStatus: { response: badReadback ? 'notResponded' : response } });
    return json(event());
  } });
  const service = createMailService({ accounts: { list: async () => [], withAccount: async (_id, grant, work) => {
    grants.push(grant); return work(account);
  } }, providers });
  const invitation = await service.execute(mailInput('invitation', { messageId: 'm1' }), context);
  assert.deepEqual(grants, ['mail', 'calendar']);
  assert.equal(invitation.invitation.start, '2026-12-09T13:00:00.000Z');
  assert.equal(invitation.invitation.agenda.length, 1);
  const input = mailInput('rsvp', { messageId: 'm1', response: 'accept', revision, confirmed: true });
  revision = 'W/"v2"';
  await assert.rejects(service.execute(input, context), { code: 'mail-write-unconfirmed-do-not-retry' });
  assert.equal(calls.filter(call => call.init.method === 'POST').length, 0);
  revision = input.revision;
  await service.execute(input, context);
  assert.equal(calls.find(call => call.url.endsWith('/accept')).init.headers['If-Match'], revision);
  badReadback = true;
  await assert.rejects(service.execute(input, context), { code: 'mail-write-unconfirmed-do-not-retry' });
  badReadback = false;
  assert.equal((await service.execute({ ...input, response: 'decline' }, context)).accepted, true,
    'A declined event may be removed from the calendar; a verified 404 after acceptance is expected');
  const denied = createMailService({ accounts: { list: async () => [], withAccount: async (_id, grant, work) => {
    if (grant === 'calendar') throw new Error('Calendar not enabled'); return work(account);
  } }, providers });
  await assert.rejects(denied.execute(mailInput('invitation', { messageId: 'm1' }), context), /Calendar not enabled/);
});

function interactiveMailFixture(overrides = {}) {
  const dom = mailDom(), calls = [], data = [
    { id: 'm1', subject: 'Zulu', from: [{ address: 'z@example.test' }], date: '2026-12-02T10:00:00', unread: true, hasAttachments: true, replied: true, importance: 'high' },
    { id: 'm2', subject: 'Alpha', from: [{ address: 'a@example.test' }], date: '2026-12-01T10:00:00', flagged: true },
    { id: 'm3', subject: 'Earlier', from: [], date: '2026-11-02T10:00:00' },
  ];
  const saved = new Map(), storage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  const view = dom.createMailView({ document: dom.document, storage, now: () => new Date('2026-12-02T12:00:00'),
    confirm: Object.hasOwn(overrides, 'confirm') ? overrides.confirm : () => true, request: async input => {
      calls.push(structuredClone(input));
      const base = { source: 'communication-mail', operation: input.operation };
      if (overrides.request) {
        const result = await overrides.request(input, base);
        if (result) return result;
      }
      if (input.operation === 'accounts') return { ...base, accounts: [{ id: account.id, provider: 'microsoft', label: 'Synthetic account',
        capabilities: { ...CAPABILITIES, invitation: true, rsvp: true } }] };
      if (input.operation === 'folders') return { ...base, folders: [{ id: 'inbox', name: 'Inbox', unread: 2, total: 3 },
        { id: 'work', name: 'Work', unread: 1, total: 9 }] };
      if (input.operation === 'list') return { ...base, messages: structuredClone(data), nextCursor: null };
      return { ...base, accepted: true, folderId: 'work' };
    } });
  dom.document.body.append(view.element);
  return { ...dom, calls, view, data, saved };
}

test('mail confirmation uses a themed dialog and cancels pending actions on close or stop', async () => {
  const dom = interactiveMailFixture({ confirm: null }); dom.view.start(); await settle();
  const panel = dom.view.element;
  dom.button(panel, 'Delete m1').fire('click');
  const dialog = panel.querySelector('.communication-mail-confirm');
  assert.equal(dialog.open, true);
  assert.match(dialog.textContent, /Move this message to Trash/);
  dom.button(dialog, 'Cancel').fire('click'); await settle();
  assert.equal(dom.calls.filter(call => call.operation === 'move').length, 0);
  dom.button(panel, 'Delete m1').fire('click');
  dom.button(dialog, 'Confirm').fire('click'); await settle();
  assert.deepEqual(dom.calls.filter(call => call.operation === 'move').map(call => call.messageId), ['m1']);
  dom.button(panel, 'Delete m2').fire('click');
  dom.view.stop(); await settle();
  assert.equal(dialog.open, false);
  assert.equal(dom.calls.filter(call => call.operation === 'move').length, 1);
});

test('mail list groups dates, shows truthful status icons and preserves selection across collapsing and loaded-column sorts', async () => {
  const dom = interactiveMailFixture(); dom.view.start(); await settle();
  const panel = dom.view.element;
  assert(dom.button(panel, 'Collapse Today')); assert(dom.button(panel, 'Collapse Yesterday')); assert(dom.button(panel, 'Collapse Last month'));
  assert(panel.querySelector('[aria-label="Has attachments"]')); assert(panel.querySelector('[aria-label="Replied"]'));
  assert(panel.querySelector('[aria-label="High importance"]'));
  const first = dom.button(panel, 'Select email m1'); first.checked = true; first.fire('click');
  const last = dom.button(panel, 'Select email m3'); last.checked = true; last.fire('click', { shiftKey: true });
  assert.equal(panel.querySelector('.communication-mail-selection').textContent, '3 selected');
  dom.button(panel, 'Collapse Today').fire('click');
  assert.equal(dom.button(panel, 'Zulu'), null);
  assert.equal(panel.querySelector('.communication-mail-selection').textContent, '3 selected');
  dom.button(panel, 'Sort by Subject').fire('click');
  assert.deepEqual(panel.querySelectorAll('.communication-mail-message').map(row => row.querySelector('.communication-mail-subject').textContent),
    ['Alpha', 'Earlier', 'Zulu']);
  assert.equal(dom.calls.filter(call => call.operation === 'list').length, 1, 'Loaded-column sorting must not pretend to be provider sorting');
  dom.view.stop();
});

test('bulk actions stop on ambiguous writes, retain unattempted selections and never retry confirmed messages', async () => {
  const dom = interactiveMailFixture({ request: async input => {
    if (input.operation === 'move' && input.messageId === 'm2') throw new Error('Synthetic timeout');
  } });
  dom.view.start(); await settle();
  const all = dom.button(dom.view.element, 'Select all loaded emails'); all.checked = true; all.fire('change');
  dom.button(dom.view.element, 'Archive selected emails').fire('click'); await settle();
  assert.deepEqual(dom.calls.filter(call => call.operation === 'move').map(call => call.messageId), ['m1', 'm2']);
  assert.equal(dom.button(dom.view.element, 'Select email m1'), null);
  assert.equal(dom.button(dom.view.element, 'Select email m3').checked, true);
  assert.match(dom.view.element.querySelector('[role="status"]').textContent, /1 of 3.*not confirmed/);
  dom.view.stop();
});

test('folder menus support right click, real edits, counts and saved local presentation; column widths persist', async () => {
  const dom = interactiveMailFixture(); dom.view.start(); await settle();
  const panel = dom.view.element;
  const work = dom.button(panel, 'Open folder Work');
  work.parent.fire('contextmenu');
  assert(dom.button(panel, 'Create subfolder')); assert(dom.button(panel, 'Rename folder'));
  assert.match(panel.querySelector('.communication-mail-popup').textContent, /9 items.*1 unread/);
  const count = panel.querySelector('[aria-label="Folder count"]'); count.value = 'total'; count.fire('change');
  assert.equal(work.querySelector('.communication-mail-folder-count').textContent, '9');
  dom.button(panel, 'Move up').fire('click');
  assert.equal(panel.querySelector('nav').children[0].dataset.folderId, 'work');
  dom.button(panel, 'Folder options for Work').fire('click');
  dom.button(panel, 'Rename folder').fire('click');
  const name = panel.querySelector('[aria-label="Folder name"]'); name.value = 'Projects';
  panel.querySelector('.communication-mail-popup').querySelector('form').fire('submit'); await settle();
  assert(dom.calls.some(call => call.operation === 'folderRename' && call.folderId === 'work' && call.name === 'Projects'));
  dom.button(panel, 'Mail list settings').fire('click');
  const width = panel.querySelector('[aria-label="From column width"]'); width.value = '220'; width.fire('change');
  const showTo = panel.querySelector('[aria-label="Show To column"]'); showTo.checked = true; showTo.fire('change');
  const saved = JSON.parse([...dom.saved.values()][0]);
  assert.equal(saved.widths.from, 220); assert(saved.columns.includes('to'));
  dom.button(panel, 'Close Mail list settings').fire('click');
  const divider = panel.querySelector('[aria-label="Resize From column"]');
  divider.fire('keydown', { key: 'ArrowRight' });
  assert.equal(JSON.parse([...dom.saved.values()][0]).widths.from, 230);
  dom.view.stop(); dom.view.start(); await settle();
  assert.equal(panel.querySelector('[aria-label="Resize From column"]').getAttribute('aria-valuenow'), '230');
  dom.view.stop();
});

test('RSVP popover shows real agenda conflicts and sends only the explicitly chosen response', async () => {
  const dom = interactiveMailFixture({ request: async (input, base) => {
    if (input.operation === 'list') return { ...base, messages: [{ id: 'invite', subject: 'Planning', invitation: true, from: [], date: '2026-12-02T10:00:00' }] };
    if (input.operation === 'invitation') return { ...base, invitation: { id: 'event-1', subject: 'Planning', revision: '"v1"', canRespond: true,
      response: 'notResponded', start: '2026-12-09T13:00:00', end: '2026-12-09T13:30:00', location: 'Room',
      agenda: [{ id: 'other', subject: 'Existing meeting', start: '2026-12-09T13:15:00', end: '2026-12-09T14:00:00' }] } };
  } });
  dom.view.start(); await settle();
  dom.button(dom.view.element, 'RSVP Planning').fire('click'); await settle();
  assert.match(dom.view.element.querySelector('.communication-mail-popup').textContent, /Existing meeting.*Overlaps this invitation/);
  assert.equal(dom.calls.filter(call => call.operation === 'rsvp').length, 0);
  dom.button(dom.view.element, 'Tentative').fire('click'); await settle();
  const response = dom.calls.find(call => call.operation === 'rsvp');
  assert.equal(response.response, 'tentativelyAccept'); assert.equal(response.revision, '"v1"'); assert.equal(response.confirmed, true);
  assert.equal(dom.view.element.querySelector('.communication-mail-popup').hidden, true);
  dom.view.stop();
});

test('date groups follow local calendar boundaries, including week/month overlap and invalid dates', () => {
  const { mailDateGroup } = mailDom(), now = new Date(2026, 11, 2, 12);
  for (const [value, expected] of [
    [new Date(2026, 11, 2, 1), 'Today'], [new Date(2026, 11, 1, 23), 'Yesterday'],
    [new Date(2026, 10, 30, 8), 'This week'], [new Date(2026, 10, 2), 'Last month'],
    [new Date(2026, 9, 31), 'Older'], [new Date(2026, 11, 3), 'Future'], ['bad', 'Undated'],
  ]) assert.equal(mailDateGroup(value, now), expected);
});

test('iCloud folder changes protect special mailboxes and flag writes require matching readback', async () => {
  const calls = [];
  let flagged = false, badReadback = false;
  class ImapFlow {
    constructor() { this.mailbox = { uidValidity: 42n }; }
    async connect() {}
    async list() { return [{ path: 'INBOX', specialUse: '\\Inbox', delimiter: '/', flags: new Set(), status: { messages: 7, unseen: 2 } },
      { path: 'Projects', name: 'Projects', delimiter: '/', flags: new Set() }, { path: 'Other', delimiter: '/', flags: new Set() }]; }
    async mailboxCreate(name) { calls.push(['create', name]); return { path: name }; }
    async mailboxRename(from, to) { calls.push(['rename', from, to]); return { path: to }; }
    async mailboxDelete(name) { calls.push(['delete', name]); return { path: name }; }
    async getMailboxLock() { return { release() {} }; }
    async messageFlagsAdd(uid, flags) { calls.push(['flag', uid, flags]); flagged = true; return true; }
    async fetchOne() { return { flags: new Set(flagged && !badReadback ? ['\\Flagged'] : []) }; }
    async logout() {}
    close() {}
  }
  const apple = createAppleMailProvider({ ImapFlow, nodemailer: {}, simpleParser: async () => ({}) });
  const value = { ...account, provider: 'apple', apple: { username: 'owner@example.test', password: 'synthetic-only' } };
  const folders = await apple.execute(mailInput('folders'), value, context);
  assert.equal(folders.folders[0].total, 7); assert.equal(folders.folders[0].unread, 2);
  await apple.execute(mailInput('folderCreate', { folderId: 'Projects', name: 'Notes' }), value, context);
  await apple.execute(mailInput('folderRename', { folderId: 'Projects', name: 'Work' }), value, context);
  await apple.execute(mailInput('folderMove', { folderId: 'Projects', destination: 'Other' }), value, context);
  await apple.execute(mailInput('folderDelete', { folderId: 'Projects' }), value, context);
  assert.deepEqual(calls.slice(0, 4), [['create', 'Projects/Notes'], ['rename', 'Projects', 'Work'],
    ['rename', 'Projects', 'Other/Projects'], ['delete', 'Projects']]);
  await assert.rejects(apple.execute(mailInput('folderDelete', { folderId: 'INBOX' }), value, context),
    { code: 'mail-system-folder-protected' });
  await apple.execute(mailInput('flag', { messageId: '42:7', flagged: true }), value, context);
  badReadback = true;
  await assert.rejects(apple.execute(mailInput('flag', { messageId: '42:7', flagged: true }), value, context),
    { code: 'mail-write-not-confirmed' });
});

test('mail scrolling loads real continuations and folder-wide actions refuse repeated pages before any mutation', async () => {
  let listCalls = 0;
  const dom = interactiveMailFixture({ request: async (input, base) => {
    if (input.operation === 'list') {
      listCalls++;
      return { ...base, messages: [{ id: 'm' + listCalls, subject: 'Page ' + listCalls, from: [], date: '2026-12-02T10:00:00' }],
        nextCursor: 'page-token' };
    }
  } });
  dom.view.start(); await settle();
  const pane = dom.view.element.querySelector('.communication-mail-list');
  pane.scrollTop = 300; pane.clientHeight = 200; pane.scrollHeight = 600;
  pane.fire('scroll'); await settle();
  assert.equal(dom.calls.filter(call => call.operation === 'list')[1].cursor, 'page-token');
  assert.equal(pane.querySelectorAll('.communication-mail-message').length, 2);
  dom.button(dom.view.element, 'Folder options for Work').fire('click');
  dom.button(dom.view.element, 'Mark all as read').fire('click'); await settle();
  assert.match(dom.view.element.querySelector('[role="status"]').textContent, /repeated a page.*no changes were made/);
  assert.equal(dom.calls.filter(call => call.operation === 'mark').length, 0);
  dom.view.stop();
});

test('mail fills a short visible list incrementally and stops on a repeated cursor', async () => {
  const dom = interactiveMailFixture({ request: async (input, base) => {
    if (input.operation === 'list') {
      const page = input.cursor ? 2 : 1;
      return { ...base, messages: [{ id: 'm' + page, subject: 'Page ' + page, from: [], date: '2026-12-02T10:00:00' }],
        nextCursor: 'same-cursor' };
    }
  } });
  const pane = dom.view.element.querySelector('.communication-mail-list');
  pane.clientHeight = 400; pane.scrollHeight = 300; pane.scrollTop = 0;
  dom.view.start(); await settle();
  const timer = [...dom.timers.entries()].find(([, task]) => task.delay === 0);
  assert(timer, 'A visible, underfilled list requests its next page');
  dom.timers.delete(timer[0]); timer[1].callback(); await settle();
  assert.deepEqual(dom.calls.filter(call => call.operation === 'list').map(call => call.cursor), [undefined, 'same-cursor']);
  assert.equal(pane.querySelectorAll('.communication-mail-message').length, 2);
  assert.equal([...dom.timers.values()].some(task => task.delay === 0), false,
    'A repeated provider cursor must not cause an automatic request loop');
  dom.view.stop();
});
