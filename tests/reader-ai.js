'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { socialSchemaSection } = require('../migrate/socialSchema');
const { createReaderRouter } = require('../social/reader');
const { clusterStories, rebuildClusters } = require('../social/readerClusters');
const { citedLines } = require('../social/readerAi');
const { runAiWork } = require('../social/readerRefresh');

async function main() {
  const db = new PGlite();
  let server;
  try {
    await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
      CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);`);
    await db.exec(socialSchemaSection('READER'));
    await db.exec(socialSchemaSection('READER'));
    const alice = '11111111-1111-4111-8111-111111111111';
    const bob = '22222222-2222-4222-8222-222222222222';
    await db.query('INSERT INTO social_users VALUES ($1, $2), ($3, $4)', [alice, 'alice', bob, 'bob']);
    const ids = [];
    for (const title of ['Alpha', 'Beta', 'Gamma', 'Delta']) {
      const feed = (await db.query('INSERT INTO reader_feeds (user_id, url, title) VALUES ($1, $2, $3) RETURNING id',
        [alice, `https://${title.toLowerCase()}.example/feed`, title])).rows[0].id;
      const entry = (await db.query(`INSERT INTO reader_entries (feed_id, entry_key, title, content, published_at)
        VALUES ($1, $2, $2, $3, NOW()) RETURNING id`, [feed, title, `${title} report`])).rows[0];
      ids.push(entry.id);
    }
    let available = true, invalid = false, calls = 0, embeddings = true, lastSource = '';
    const ai = { async transform({ source }) {
      calls++;
      lastSource = source;
      const id = invalid ? bob : source.match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i)[0];
      return { text: JSON.stringify({ lines: [{ text: 'A cited sentence.', ids: [id] }] }), model: 'test-model' };
    }, errorResponse: () => ({ status: 502, error: 'AI unavailable' }) };
    const pool = { query: (...args) => db.query(...args),
      connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.session = { username: req.get('X-User') || 'alice' }; next(); });
    const makeRouter = () => createReaderRouter({ getPool: () => pool,
      getUser: async session => ({ id: session.username === 'alice' ? alice : bob }),
      getAi: () => available ? ai : null,
      getEmbeddings: () => embeddings ? { model: 'test-embedding', embed: async input => {
        if (input.startsWith('Alpha')) return [1, 0, 0];
        if (input.startsWith('Beta')) return [0.99, 0.1, 0];
        if (input.startsWith('Gamma')) return [0, 1, 0];
        return [0, 0, 1];
      } } : null });
    app.use('/reader', makeRouter());
    app.use('/social/api/reader', makeRouter());
    app.get('/fixture', (_req, res) => res.type('html').send(`<!doctype html><html data-theme="light"><head>
      <meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ui/styles/tokens.css">
      <link rel="stylesheet" href="/ui/styles/base.css"><link rel="stylesheet" href="/css/social-reader.css">
      <link rel="stylesheet" href="/css/social-reader-books.css"></head><body><main id="reader"></main>
      <script>window.SNFXAccountScope='fixture';window.snfxRefreshCsrfToken=async()=> 'fixture';</script>
      <script src="/js/reader-media.js"></script><script src="/js/social-reader-edition.js"></script>
      <script src="/js/social-reader-today.js"></script><script src="/js/social-reader-flow.js"></script>
      <script src="/js/social-reader-story.js"></script><script src="/js/social-reader-book-content.js"></script>
      <script src="/js/social-reader-book-tools.js"></script><script src="/js/social-reader-library.js"></script>
      <script src="/js/social-reader.js"></script><script>SNFXSocialReader.mount(document.querySelector('#reader'));</script></body></html>`));
    app.use(express.static(path.join(__dirname, '../public'), { index: false }));
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}/reader`;
    const request = (path, method = 'GET', body, user = 'alice') => fetch(base + path, { method,
      headers: { 'Content-Type': 'application/json', 'X-User': user }, ...(body ? { body: JSON.stringify(body) } : {}) });

    const issue = (await (await request('/edition')).json()).edition;
    assert.ok(issue.id);
    invalid = true;
    assert.equal((await request('/ai/edition-note', 'POST', { issue_id: issue.id })).status, 502);
    assert.equal((await db.query('SELECT ai_note FROM reader_issues WHERE id = $1', [issue.id])).rows[0].ai_note, null);
    invalid = false;
    assert.equal((await request(`/edition?issue=${issue.id}`, 'GET', null, 'bob')).status, 404);
    const note = await (await request('/ai/edition-note', 'POST', { issue_id: issue.id })).json();
    assert.equal(note.generated, true);
    assert.ok(ids.includes(note.lines[0].ids[0]));
    available = false;
    assert.deepEqual((await (await request('/edition')).json()).edition.ai_note, note);
    let pref = await (await request('/preferences')).json();
    assert.equal((await request('/preferences', 'PATCH', { revision: pref.revision,
      changes: { ai: { hidden: ['today', 'digest'] } } })).status, 200);
    assert.equal((await (await request('/edition')).json()).edition.ai_note, undefined);
    assert.equal((await request('/ai/edition-note', 'POST', { issue_id: issue.id })).status, 409);
    assert.equal((await request('/ai/away-digest', 'POST', { since: 0 })).status, 409);
    pref = await (await request('/preferences')).json();
    assert.equal((await request('/preferences', 'PATCH', { revision: pref.revision,
      changes: { ai: { hidden: [] } } })).status, 200);
    assert.deepEqual((await (await request('/edition')).json()).edition.ai_note, note);

    assert.equal((await request('/ai/clusters', 'POST', {})).status, 200);
    assert.deepEqual((await (await request(`/entries/${ids[0]}`)).json()).also.map(row => row.id), [ids[1]]);
    await assert.rejects(rebuildClusters({ pool, userId: alice,
      embedding: { model: 'failure', async embed() { throw new Error('unavailable'); } },
      signal: new AbortController().signal }), /unavailable/);
    assert.deepEqual((await (await request(`/entries/${ids[0]}`)).json()).also.map(row => row.id), [ids[1]],
      'failed grouping never replaces the previous groups');
    const aborted = new AbortController();
    await assert.rejects(rebuildClusters({ pool, userId: alice,
      embedding: { model: 'abort', async embed() { aborted.abort(); return [1, 0]; } },
      signal: aborted.signal }), error => error.name === 'AbortError');
    assert.equal((await (await request(`/entries/${ids[0]}`)).json()).also.length, 1,
      'cancelled grouping leaves stored membership intact');
    let arrival;
    await assert.rejects(rebuildClusters({ pool, userId: alice,
      embedding: { model: 'arrival', async embed() {
        if (!arrival) arrival = (await db.query(`INSERT INTO reader_entries (feed_id, entry_key, title)
          SELECT feed_id, 'new-arrival', 'New arrival' FROM reader_entries WHERE id = $1 RETURNING id`, [ids[0]])).rows[0].id;
        return [1, 0];
      } }, signal: new AbortController().signal }), error => error.status === 409);
    await db.query('DELETE FROM reader_entries WHERE id = $1', [arrival]);
    assert.equal((await (await request(`/entries/${ids[0]}`)).json()).also.length, 1,
      'an arrival during grouping cannot replace the last complete grouping');
    assert.equal((await request(`/entries/${ids[0]}`, 'GET', null, 'bob')).status, 404);
    embeddings = false;
    assert.equal((await request('/ai/clusters', 'POST', {})).status, 503);
    assert.equal((await (await request(`/entries/${ids[0]}`)).json()).also.length, 1);
    await db.query("UPDATE reader_entries SET content = content || ' changed' WHERE id = $1", [ids[1]]);
    assert.deepEqual((await (await request(`/entries/${ids[0]}`)).json()).also, []);
    await db.query("UPDATE reader_entries SET content = 'Beta report' WHERE id = $1", [ids[1]]);

    const since = Date.now() - 86400000;
    available = true;
    const digest = await (await request('/ai/away-digest', 'POST', { since })).json();
    assert.equal(digest.lines.length, 1);
    assert.equal(digest.stories.length, 3, 'two grouped reports count as one story');
    assert.ok(digest.stories.some(story => story.id === digest.lines[0].ids[0]));
    const generatedCalls = calls;
    available = false;
    assert.deepEqual(await (await request('/ai/away-digest', 'POST', { since })).json(), digest);
    assert.equal(calls, generatedCalls);
    assert.equal((await (await request('/ai/away-digest', 'POST', { since: Date.now() })).json()).lines.length, 0);
    assert.equal((await request('/ai/away-digest', 'POST', { since: -1 })).status, 400);
    assert.deepEqual(await (await request('/ai/visit', 'POST', {})).json(), { since: null });
    await db.query("UPDATE reader_ai_visits SET visited_at = NOW() - INTERVAL '4 days' WHERE user_id = $1", [alice]);
    assert.ok((await (await request('/ai/visit', 'POST', {})).json()).since < Date.now() - 3 * 86400000);
    assert.deepEqual(await (await request('/ai/visit', 'POST', {}, 'bob')).json(), { since: null });
    await db.query('UPDATE reader_issues SET ai_note = NULL, ai_note_attempt_at = NULL WHERE id = $1', [issue.id]);
    available = true;
    await db.query(`UPDATE reader_preferences SET preferences = jsonb_set(preferences, '{ai}', '{"hidden":["today"]}') WHERE user_id = $1`, [alice]);
    const beforeHiddenWork = calls;
    await runAiWork({ pool, getAi: () => ai, getEmbeddings: () => null, active: () => true,
      signal: new AbortController().signal });
    assert.equal(calls, beforeHiddenWork, 'hidden notes are not generated in the background');
    await db.query(`UPDATE reader_preferences SET preferences = jsonb_set(preferences, '{ai}', '{"hidden":[]}') WHERE user_id = $1`, [alice]);
    await runAiWork({ pool, getAi: () => ai, getEmbeddings: () => null, active: () => true,
      signal: new AbortController().signal });
    assert.ok((await db.query('SELECT ai_note FROM reader_issues WHERE id = $1', [issue.id])).rows[0].ai_note,
      'the existing Reader worker writes an edition-bound note');
    assert.notEqual(lastSource.includes(ids[0]), lastSource.includes(ids[1]),
      'the editor receives one representative from a persistent story group');
    await runAiWork({ pool, getAi: () => null, getEmbeddings: () => ({ model: 'worker',
      embed: async input => input.startsWith('Alpha') ? [1, 0, 0] : input.startsWith('Beta') ? [0.99, 0.1, 0]
        : input.startsWith('Gamma') ? [0, 1, 0] : [0, 0, 1] }), active: () => true,
    signal: new AbortController().signal });
    assert.ok((await db.query('SELECT completed_at FROM reader_ai_group_jobs WHERE user_id = $1', [alice])).rows[0].completed_at,
      'the existing Reader worker persists group refreshes');
    if (process.argv.includes('--headed-ui')) {
      const { chromium } = require('playwright-core');
      const browser = await chromium.launch({ executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: false });
      try {
        await db.query("UPDATE reader_ai_visits SET visited_at = NOW() - INTERVAL '4 days', pending_since = NULL WHERE user_id = $1", [alice]);
        available = false;
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        const page = await context.newPage(), errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(`http://127.0.0.1:${server.address().port}/fixture`);
        await page.locator('[data-ai-panel] summary').click();
        await page.getByText('AI-generated editor’s note').waitFor();
        await page.getByRole('button', { name: 'While you were away' }).waitFor();
        available = true;
        await page.getByRole('button', { name: 'While you were away' }).click();
        await page.getByText('AI-generated away digest').waitFor();
        await page.locator('[data-ai-preferences] summary').click();
        await page.getByLabel('Hide Today’s editor’s note').check();
        await page.getByRole('button', { name: 'Save AI preferences' }).click();
        await page.waitForFunction(() => !document.querySelector('[data-ai-panel]')?.textContent.includes('AI-generated editor’s note'));
        const updated = (await db.query('SELECT preferences FROM reader_preferences WHERE user_id = $1', [alice])).rows[0].preferences;
        assert.ok(updated.ai.hidden.includes('today'));
        await page.getByLabel('Hide Today’s editor’s note').uncheck();
        await page.getByRole('button', { name: 'Save AI preferences' }).click();
        await page.getByText('AI-generated editor’s note').waitFor();
        assert.deepEqual(errors, []);
        await context.close();
      } finally { await browser.close(); }
    }

    assert.throws(() => citedLines('{"lines":[{"text":"x","ids":["not-owned"]}]}', [{ id: ids[0] }], 5), /citation/);
    const sameFeedRows = [{ feed_id: 'a', created_at: new Date() }, { feed_id: 'a', created_at: new Date() }];
    assert.deepEqual(clusterStories(sameFeedRows, [[1, 0], [1, 0]]), []);
    console.log('Reader optional AI: citations, privacy, hiding, stored output and groups passed');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
