'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { socialSchemaSection } = require('../migrate/socialSchema');
const { createReaderRouter, saveFeed } = require('../social/reader');
const { evaluateRules, validRules } = require('../social/readerSources');

async function main() {
  const rules = [{ action: 'block', term: 'sale' }, { action: 'mute', term: 'update' },
    { action: 'keep', term: 'important' }];
  assert.ok(validRules(rules));
  assert.equal(evaluateRules(rules, { title: 'SALE update', content: '' }), 'blocked');
  assert.equal(evaluateRules(rules, { title: 'Important sale', content: '' }), 'normal');
  assert.equal(evaluateRules(rules, { title: 'Update', content: '' }), 'muted');
  assert.equal(evaluateRules(rules, { content: 'x'.repeat(20000) + 'sale' }), 'normal');
  assert.equal(validRules([{ action: 'block', term: '.*', flags: 'regex' }]), false);
  assert.equal(validRules(Array(51).fill({ action: 'block', term: 'sale' })), false);
  assert.throws(() => evaluateRules([{ action: 'bad', term: 'sale' }], {}), /invalid/);
  const db = new PGlite();
  await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
    CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);`);
  await db.exec(socialSchemaSection('READER'));
  await db.exec(socialSchemaSection('READER'));
  const alice = '11111111-1111-4111-8111-111111111111';
  const bob = '22222222-2222-4222-8222-222222222222';
  const feed = '33333333-3333-4333-8333-333333333333';
  const other = '44444444-4444-4444-8444-444444444444';
  await db.query('INSERT INTO social_users VALUES ($1, $2), ($3, $4)', [alice, 'alice', bob, 'bob']);
  await db.query(`INSERT INTO reader_feeds (id, user_id, url, title, publisher_title, folder, kind)
    VALUES ($1,$3,'https://a.example/feed','The Verge','The Verge','News','article'),
           ($2,$4,'https://b.example/feed','The Verge','The Verge','News','article')`, [feed, other, alice, bob]);
  await db.query(`INSERT INTO reader_entries (feed_id, entry_key, title, content, published_at)
    SELECT $1, i::text, 'Story ' || i, CASE WHEN i = 1 THEN 'unicorn rust' ELSE 'ordinary' END,
      '2026-01-01T00:00:00Z'::timestamptz + i * interval '1 minute' FROM generate_series(1, 250) AS i`, [feed]);
  await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,content,published_at)
    VALUES ($1,'bob','Private','unicorn rust','2026-01-02')`, [other]);
  const pool = { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  let identity = alice;
  const app = express();
  app.use(express.json());
  app.use('/reader', createReaderRouter({ getPool: () => pool, getUser: async () => ({ id: identity }) }));
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  const request = async (path, method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/reader${path}`, {
      method, headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    let source = await request(`/source-settings/${feed}`);
    assert.equal(source.body.source_revision, 0);
    source = await request(`/source-settings/${feed}`, 'PATCH', { revision: 0, title: 'My News', color: '#123abc', rules });
    assert.equal(source.status, 200);
    assert.equal(source.body.title, 'My News');
    assert.deepEqual(source.body.source_rules, rules);
    assert.equal((await request(`/source-settings/${feed}`, 'PATCH', { revision: 0, color: '' })).status, 409);
    assert.equal((await request(`/source-settings/${feed}`, 'PATCH', { revision: 1, rules: [{ action: 'block', term: '' }] })).status, 400);
    identity = bob;
    assert.equal((await request(`/source-settings/${feed}`)).status, 404);
    assert.equal((await request(`/source-settings/${feed}`, 'PATCH', { revision: 1, color: '' })).status, 404);
    identity = alice;
    source = await request(`/source-settings/${feed}`, 'PATCH', { revision: 1, title: null, color: '', rules: [] });
    assert.equal(source.body.title, 'The Verge');
    let layout = await request('/view-layout', 'PATCH', { revision: 0, key: 'all', list: 'list', reader: 'beside' });
    assert.equal(layout.status, 200);
    assert.deepEqual(layout.body.layouts.all, { list: 'list', reader: 'beside' });
    assert.equal((await request('/view-layout', 'PATCH', { revision: 0, key: 'all', list: 'cards', reader: 'paged' })).status, 409);
    assert.equal((await request('/view-layout', 'PATCH', { revision: 1, key: `view:${other}`, list: 'list', reader: 'full' })).status, 404);
    assert.deepEqual((await request('/preferences')).body.preferences.view_layouts, layout.body.layouts);
    await db.query("INSERT INTO reader_saved_views (id,user_id,name,query) VALUES ($1,$2,'Topic','news')", [other, alice]);
    layout = await request('/view-layout', 'PATCH', { revision: 1, key: `view:${other}`, list: 'cards', reader: 'full' });
    assert.deepEqual(layout.body.layouts.all, { list: 'list', reader: 'beside' });
    assert.deepEqual(layout.body.layouts[`view:${other}`], { list: 'cards', reader: 'full' });
    await db.query('DELETE FROM reader_saved_views WHERE id = $1', [other]);
    layout = await request('/view-layout', 'PATCH', { revision: 2, key: 'saved', list: 'cards', reader: 'paged' });
    assert.equal(layout.body.layouts[`view:${other}`], undefined, 'deleted view layouts are pruned on the next save');
    assert.equal((await request('/view-layout', 'PATCH', { revision: 3, key: `feed:${other}`, list: 'cards', reader: 'full' })).status, 404);
    layout = await request('/view-layout', 'PATCH', { revision: 3, key: `feed:${feed}`, list: 'cards', reader: 'full' });
    layout = await request('/view-layout', 'PATCH', { revision: 4, key: 'folder:News', list: 'list', reader: 'paged' });
    assert.deepEqual(layout.body.layouts[`feed:${feed}`], { list: 'cards', reader: 'full' });
    assert.deepEqual(layout.body.layouts['folder:News'], { list: 'list', reader: 'paged' });
    assert.equal((await request('/view-layout', 'PATCH', { revision: 5, key: 'folder:Missing', list: 'cards', reader: 'full' })).status, 404);
    const temporaryFeed = '77777777-7777-4777-8777-777777777777';
    await db.query("INSERT INTO reader_feeds (id,user_id,url,title,folder) VALUES ($1,$2,'https://temporary.example/feed','Temporary','Temporary')", [temporaryFeed, alice]);
    await request('/view-layout', 'PATCH', { revision: 5, key: `feed:${temporaryFeed}`, list: 'cards', reader: 'full' });
    await request('/view-layout', 'PATCH', { revision: 6, key: 'folder:Temporary', list: 'cards', reader: 'full' });
    await db.query('DELETE FROM reader_feeds WHERE id=$1', [temporaryFeed]);
    layout = await request('/view-layout', 'PATCH', { revision: 7, key: 'all', list: 'list', reader: 'beside' });
    assert.equal(layout.body.layouts[`feed:${temporaryFeed}`], undefined);
    assert.equal(layout.body.layouts['folder:Temporary'], undefined);
    await db.query('DELETE FROM reader_preferences WHERE user_id = $1', [alice]);
    const bulkRows = (await db.query("SELECT id, revision FROM reader_entries WHERE feed_id = $1 AND entry_key IN ('1','2') ORDER BY entry_key", [feed])).rows;
    let bulk = await request('/bulk/saved', 'POST', { entries: bulkRows });
    assert.equal(bulk.status, 200);
    assert.equal(bulk.body.changed, 2);
    identity = bob;
    assert.equal((await request('/bulk-undo', 'POST', { token: bulk.body.undo.token })).status, 404);
    identity = alice;
    assert.equal((await request('/bulk-undo', 'POST', { token: bulk.body.undo.token })).status, 200);
    assert.equal((await request('/bulk-undo', 'POST', { token: bulk.body.undo.token })).status, 404);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM reader_entries WHERE id = ANY($1::uuid[]) AND is_saved', [bulkRows.map(row => row.id)])).rows[0].count, 0);
    const refreshedRows = (await db.query('SELECT id, revision FROM reader_entries WHERE id = ANY($1::uuid[]) ORDER BY id', [bulkRows.map(row => row.id)])).rows;
    bulk = await request('/bulk/saved', 'POST', { entries: refreshedRows });
    await db.query('UPDATE reader_entries SET revision = revision + 1 WHERE id = $1', [refreshedRows[0].id]);
    assert.equal((await request('/bulk-undo', 'POST', { token: bulk.body.undo.token })).status, 409);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM reader_entries WHERE id = ANY($1::uuid[]) AND is_saved', [bulkRows.map(row => row.id)])).rows[0].count, 2);
    await db.query("UPDATE reader_entries SET is_saved = false, audio_url = 'https://audio.example/item.mp3' WHERE id = ANY($1::uuid[])", [bulkRows.map(row => row.id)]);
    const listenRows = (await db.query('SELECT id, revision FROM reader_entries WHERE id = ANY($1::uuid[]) ORDER BY id', [bulkRows.map(row => row.id)])).rows;
    bulk = await request('/bulk/listen', 'POST', { entries: listenRows, queueRevision: 0 });
    assert.equal(bulk.status, 200);
    assert.equal(bulk.body.changed, 2);
    assert.equal((await request('/bulk/listen', 'POST', { entries: listenRows, queueRevision: 0 })).status, 409);
    assert.equal((await request('/bulk-undo', 'POST', { token: bulk.body.undo.token })).status, 200);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM reader_podcast_queue WHERE user_id = $1', [alice])).rows[0].count, 0);
    bulk = await request('/bulk/listen', 'POST', { entries: listenRows, queueRevision: 2 });
    await db.query('UPDATE reader_podcast_queue_revisions SET revision = revision + 1 WHERE user_id = $1', [alice]);
    assert.equal((await request('/bulk-undo', 'POST', { token: bulk.body.undo.token })).status, 409);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM reader_podcast_queue WHERE user_id = $1', [alice])).rows[0].count, 2);
    await db.query('DELETE FROM reader_podcast_queue WHERE user_id = $1', [alice]);
    await db.query("UPDATE reader_entries SET audio_url = '' WHERE id = ANY($1::uuid[])", [bulkRows.map(row => row.id)]);
    let response = await request('/entries?search=unicorn');
    assert.equal(response.body.total, 1);
    assert.equal(response.body.entries[0].title, 'Story 1', 'finds entries beyond the most recent 200');
    assert.ok(response.body.entries[0].reading_content);
    await db.query("UPDATE reader_entries SET source_visibility = 'blocked' WHERE feed_id = $1 AND entry_key = '1'", [feed]);
    assert.equal((await request('/entries?search=unicorn')).body.total, 0);
    const blocked = (await db.query("SELECT id FROM reader_entries WHERE feed_id = $1 AND entry_key = '1'", [feed])).rows[0].id;
    assert.equal((await request(`/entries?entry_ids=${blocked}`)).body.total, 1);
    await db.query("UPDATE reader_entries SET is_saved = true WHERE id = $1", [blocked]);
    assert.equal((await request('/entries?search=unicorn')).body.total, 1, 'saved stories remain accessible');
    await db.query("UPDATE reader_entries SET source_visibility = 'normal', is_saved = false WHERE id = $1", [blocked]);
    await db.exec('SET enable_seqscan = off');
    const entryPlan = (await db.query(`EXPLAIN SELECT id FROM reader_entries WHERE
      to_tsvector('simple'::regconfig, title || ' ' || content || ' ' || full_content) @@ plainto_tsquery('simple'::regconfig, $1)`, ['unicorn']))
      .rows.map(row => Object.values(row)[0]).join('\n');
    const feedPlan = (await db.query(`EXPLAIN SELECT id FROM reader_feeds WHERE
      to_tsvector('simple'::regconfig, title) @@ plainto_tsquery('simple'::regconfig, $1)`, ['verge']))
      .rows.map(row => Object.values(row)[0]).join('\n');
    assert.match(entryPlan, /idx_reader_entries_search/);
    assert.match(feedPlan, /idx_reader_feeds_search/);
    await db.exec('RESET enable_seqscan');
    response = await request(`/entries?search=${encodeURIComponent('rust feed:verge is:unread after:2026-01-01')}`);
    assert.equal(response.body.total, 1);
    assert.equal((await request('/entries?search=rust%20verge')).body.total, 1, 'terms can span source and entry');
    assert.equal((await request('/entries?search=unsupported%3Avalue')).status, 400);
    assert.equal((await request('/entries?search=rust&kind=podcast')).body.total, 0);
    assert.equal((await request('/entries?folder=News&read=false&saved=false&limit=5&offset=2')).body.entries.length, 5);
    const pageA = await request('/entries?limit=2&offset=0');
    const pageB = await request('/entries?limit=2&offset=2');
    assert.equal(pageA.body.total, 250);
    assert.equal(new Set([...pageA.body.entries, ...pageB.body.entries].map(entry => entry.id)).size, 4);
    await db.query("UPDATE reader_entries SET full_content = 'extracted quokka' WHERE feed_id = $1 AND entry_key = '1'", [feed]);
    assert.equal((await request('/entries?search=quokka')).body.total, 1);
    await db.query("UPDATE reader_feeds SET fulltext_policy = 'rss_only' WHERE id = $1", [feed]);
    assert.equal((await request('/entries?search=quokka')).body.total, 0, 'disabled extracted text must not produce search hits');
    await db.query("UPDATE reader_feeds SET fulltext_policy = 'on_demand' WHERE id = $1", [feed]);
    await saveFeed(pool, alice, { title: 'The Verge', kind: 'article', entries: [
      { key: '1', title: 'Fresh hedgehog', url: '', content: 'updated badger', published: '2026-01-01' },
    ] }, { feedId: feed });
    assert.equal((await request('/entries?search=badger')).body.total, 1);
    assert.equal((await request('/entries?search=unicorn')).body.total, 0);
    assert.equal((await request('/entries?search=quokka')).body.total, 1);
    await db.query(`INSERT INTO reader_feeds (user_id,url,title,folder) VALUES ($1,'https://c.example/feed','The Verge','Elsewhere')`, [alice]);
    assert.equal((await request('/entries?search=feed%3Averge')).status, 400);
    assert.equal((await request(`/entries?feed_id=${feed}&search=badger`)).body.total, 1);
    assert.equal((await request(`/entries?feed_id=${other}`)).body.total, 0);
    await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,content,published_at,is_read,is_saved)
      VALUES ($1,'rank-low','Low','rankword',NOW(),true,false),
        ($1,'rank-high','High','rankword rankword rankword rankword',NOW() - interval '1 minute',false,true)`, [feed]);
    response = await request('/entries?search=rankword');
    assert.deepEqual(response.body.entries.map(entry => entry.title), ['High', 'Low']);
    assert.deepEqual((await request(`/entries?search=${encodeURIComponent('rankword is:saved after:7d')}`)).body.entries.map(entry => entry.title), ['High']);
    assert.equal((await request('/entries?search=rankword&read=true')).body.total, 1);
    assert.equal((await request('/entries?search=rankword&before=2020-01-01')).body.total, 0);
    const savedFeed = '77777777-7777-4777-8777-777777777777';
    const savedEntry = '88888888-8888-4888-8888-888888888888';
    await db.query(`INSERT INTO reader_feeds (id,user_id,url,title,folder,source_type)
      VALUES ($1,$2,'https://saved.example/internal','Saved','News','saved')`, [savedFeed, alice]);
    await db.query(`INSERT INTO reader_entries (id,feed_id,entry_key,title,content,is_saved)
      VALUES ($1,$2,'s','Bookmark','platypus',true)`, [savedEntry, savedFeed]);
    assert.equal((await request('/entries')).body.total, 252);
    assert.equal((await request('/entries?saved=true')).body.total, 2);
    assert.equal((await request(`/entries?feed_id=${savedFeed}`)).body.total, 1);
    assert.equal((await request(`/entries?entry_ids=${savedEntry}`)).body.total, 1);
    assert.equal((await request('/entries?search=platypus')).body.total, 1);
    assert.equal((await request('/entries?entry_ids=not-a-uuid')).status, 400);
    assert.equal((await request('/feeds?folder=News')).body.feeds.some(item => item.id === savedFeed), false);
    assert.equal((await request('/feeds/' + savedFeed, 'PATCH', { folder: 'Changed' })).status, 404);
    assert.equal((await request('/feeds/' + savedFeed, 'DELETE')).status, 404);
    assert.equal((await request('/feeds', 'POST', { url: 'https://a.example/feed', source_type: 'saved' })).status, 400);
    const opml = await fetch(`http://127.0.0.1:${server.address().port}/reader/opml`);
    assert.doesNotMatch(await opml.text(), /saved\.example/);
    await assert.rejects(saveFeed(pool, alice, {
      url: 'https://saved.example/internal', title: 'No', kind: 'article', entries: [],
    }), /cannot be used/);
    identity = bob;
    assert.equal((await request('/entries?search=unicorn')).body.total, 1);
    identity = alice;

    const id = '55555555-5555-4555-8555-555555555555';
    const view = { id, name: 'Rust', query: 'rust feed:verge is:unread after:7d' };
    assert.equal((await request('/views', 'POST', view)).status, 201);
    assert.equal((await request('/views', 'POST', view)).status, 200);
    assert.equal((await request('/views', 'POST', { ...view, query: 'other' })).status, 409);
    identity = bob;
    assert.equal((await request(`/views/${id}`, 'PATCH', { revision: 0, name: 'Other' })).status, 404);
    assert.equal((await request('/views')).body.views.length, 0);
    identity = alice;
    assert.equal((await request(`/views/${id}`, 'PATCH', { revision: 0, name: 'Updated' })).body.revision, 1);
    assert.equal((await request(`/views/${id}`, 'PATCH', { revision: 0, name: 'Stale' })).status, 409);
    assert.equal((await request(`/views/${id}`, 'DELETE', { revision: 0 })).status, 409);
    assert.equal((await request(`/views/${id}`, 'DELETE', { revision: 1 })).status, 200);
    const filterView = { name: 'Unread News', query: '', filters: { feed_id: feed, folder: 'g:News', kind: 'article', read: 'false', saved: 'false' } };
    const createdFilter = await request('/views', 'POST', filterView);
    assert.equal(createdFilter.status, 201);
    assert.deepEqual(createdFilter.body.filters, filterView.filters);
    assert.equal((await request('/views', 'POST', { name: 'Empty', query: '' })).status, 400);
    assert.equal((await request('/views', 'POST', { ...filterView, filters: { folder: 'invalid' } })).status, 400);
    const scopedView = { name: 'Rust News', query: 'rust', filters: { feed_id: feed, folder: 'g:News', kind: 'article', read: 'false' } };
    const createdScoped = await request('/views', 'POST', scopedView);
    assert.equal(createdScoped.status, 201);
    assert.deepEqual((await request('/views')).body.views.find(row => row.id === createdScoped.body.id).filters, scopedView.filters);
    assert.equal((await request(`/views/${createdScoped.body.id}`, 'PATCH', { revision: 0, name: 'Renamed' })).body.query, 'rust');
    assert.equal((await request(`/views/${createdFilter.body.id}`, 'PATCH', { revision: 0, filters: {} })).status, 400);

    await db.query(`INSERT INTO reader_preferences (user_id, preferences) VALUES ($1, $2::jsonb)`,
      [alice, JSON.stringify({ today: { excluded_folders: ['News'], excluded_feed_ids: [] },
        view_layouts: { 'folder:News': { list: 'list', reader: 'beside' } } })]);
    const issueId = '66666666-6666-4666-8666-666666666666';
    await db.query(`INSERT INTO reader_issues (id,user_id,edition_date,kind,timezone,seed,entry_ids,sections,cards)
      VALUES ($1,$2,'2026-01-01','morning','UTC',1,ARRAY[]::uuid[],'[]'::jsonb,$3::jsonb)`,
    [issueId, alice, JSON.stringify({ snapshot: { folder: 'News' } })]);
    assert.equal((await request('/folders', 'PATCH', { from: 'News', to: 'World' })).body.updated, 1);
    let pref = (await db.query('SELECT preferences, revision FROM reader_preferences WHERE user_id = $1', [alice])).rows[0];
    assert.deepEqual(pref.preferences.today.excluded_folders, ['World']);
    assert.deepEqual(pref.preferences.view_layouts['folder:World'], { list: 'list', reader: 'beside' });
    assert.equal(pref.preferences.view_layouts['folder:News'], undefined);
    assert.equal((await request('/views')).body.views.find(row => row.id === createdFilter.body.id).filters.folder, 'g:World');
    assert.equal(pref.revision, 1);
    assert.deepEqual((await db.query('SELECT cards FROM reader_issues WHERE id = $1', [issueId])).rows[0].cards, { snapshot: { folder: 'News' } });
    assert.equal((await request('/folders', 'PATCH', { from: 'World', to: 'Elsewhere' })).status, 409);
    assert.equal((await request('/folders', 'PATCH', { from: 'World', to: '' })).body.updated, 1);
    pref = (await db.query('SELECT preferences FROM reader_preferences WHERE user_id = $1', [alice])).rows[0];
    assert.deepEqual(pref.preferences.today.excluded_folders, []);
    assert.deepEqual(pref.preferences.today.excluded_feed_ids, [feed]);
    assert.deepEqual(pref.preferences.view_layouts['folder:'], { list: 'list', reader: 'beside' });
    assert.equal((await request('/entries?feed_id=' + feed)).body.total, 252, 'ungrouping does not remove stories');
    assert.equal((await request('/feeds?folder=')).body.feeds[0].id, feed);
    const ruleFeed = await saveFeed(pool, alice, { url: 'https://rules.example/feed', title: 'Publisher', entries: [] });
    const settings = await request(`/source-settings/${ruleFeed}`, 'PATCH', { revision: 0, title: 'Custom', color: '#123abc', rules });
    assert.equal(settings.status, 200);
    await saveFeed(pool, alice, { title: 'New publisher', entries: [
      { key: 'a', title: 'sale', content: '', url: '', published: null },
      { key: 'b', title: 'update', content: '', url: '', published: null },
      { key: 'c', title: 'important sale', content: '', url: '', published: null },
    ] }, { feedId: ruleFeed });
    const classified = await db.query(`SELECT entry_key, source_visibility FROM reader_entries WHERE feed_id = $1 ORDER BY entry_key`, [ruleFeed]);
    assert.deepEqual(classified.rows.map(row => row.source_visibility), ['blocked', 'muted', 'normal']);
    const sourceInfo = (await request(`/source-settings/${ruleFeed}`)).body;
    assert.equal(sourceInfo.title, 'Custom');
    assert.equal(sourceInfo.publisher_title, 'New publisher');
    assert.equal(sourceInfo.rules_blocked, 1);
    assert.equal(sourceInfo.rules_muted, 1);
    assert.equal((await request('/feeds')).body.feeds.find(row => row.id === ruleFeed).source_color, '#123abc');
    const show = await saveFeed(pool, alice, { url: 'https://show.example/feed', title: 'Show', kind: 'podcast', entries: [] });
    assert.equal((await request(`/source-settings/${show}`, 'PATCH', { revision: 0, rules })).status, 200);
    await db.query("INSERT INTO reader_show_media_settings (feed_id, arrival) VALUES ($1, 'up_next')", [show]);
    const episode = (key, title, published) => ({ key, title, content: '', url: '', published, audio: `https://show.example/${key}.mp3` });
    const episodes = [episode('blocked', 'sale', '2026-03-03'), episode('muted', 'update', '2026-03-02'),
      episode('kept', 'important sale', '2026-03-01')];
    await saveFeed(pool, alice, { title: 'Show', kind: 'podcast', entries: episodes }, { feedId: show });
    let queued = (await request('/podcasts/queue')).body.episodes.filter(row => row.feed_id === show);
    assert.deepEqual(queued.map(row => row.title), ['important sale'], 'only visible arrivals are automatically queued');
    let downloads = (await request('/media/download-candidates')).body.episodes.filter(row => row.feed_id === show);
    assert.deepEqual(downloads.map(row => row.id), queued.map(row => row.id), 'latest downloads exclude muted and blocked arrivals');
    await request(`/source-settings/${show}`, 'PATCH', { revision: 1, rules: [{ action: 'mute', term: 'important' }] });
    await saveFeed(pool, alice, { title: 'Show', kind: 'podcast', entries: episodes }, { feedId: show });
    queued = (await request('/podcasts/queue')).body.episodes.filter(row => row.feed_id === show);
    assert.equal(queued.length, 1, 'reclassification does not remove existing queue entries');
    await db.query("UPDATE reader_show_media_settings SET keep_downloads = 'queue' WHERE feed_id = $1", [show]);
    downloads = (await request('/media/download-candidates')).body.episodes.filter(row => row.feed_id === show);
    assert.deepEqual(downloads.map(row => row.id), queued.map(row => row.id), 'queue downloads retain explicitly queued items');
    const newShow = await saveFeed(pool, alice, { url: 'https://new-show.example/feed', title: 'New show', kind: 'podcast', entries: [] });
    await request(`/source-settings/${newShow}`, 'PATCH', { revision: 0, rules });
    await saveFeed(pool, alice, { title: 'New show', kind: 'podcast', entries: episodes }, { feedId: newShow });
    await saveFeed(pool, alice, { title: 'New show', kind: 'podcast', entries: [episode('later', 'update', '2026-03-04')] }, { feedId: newShow });
    const newItems = (await request('/podcasts/new')).body.episodes.filter(row => row.feed_id === newShow);
    assert.deepEqual(newItems.map(row => row.title), ['important sale'], 'New excludes muted and blocked episodes');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
  console.log('Reader indexed search, views and folder tests passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
