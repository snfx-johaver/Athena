'use strict';

const assert = require('node:assert/strict');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { socialSchemaSection } = require('../migrate/socialSchema');
const { createReaderRouter, parseFeed, saveFeed } = require('../social/reader');
const { bindDueEditions, runReaderRefresh } = require('../social/readerRefresh');
const { candidates } = require('../social/readerEditions');

async function main() {
  let feedRefreshAttempted = false;
  await assert.rejects(runReaderRefresh({
    pool: { query: async () => { feedRefreshAttempted = true; return { rows: [] }; } },
    getTimeZone: () => { throw new RangeError('Invalid timezone'); }, active: () => true,
  }), /Invalid timezone/);
  assert.equal(feedRefreshAttempted, true);
  const db = new PGlite();
  const alice = '11111111-1111-4111-8111-111111111111';
  const bob = '22222222-2222-4222-8222-222222222222';
  const charlie = '99999999-9999-4999-8999-999999999999';
  const legacyOwner = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const legacyId = '33333333-3333-4333-8333-333333333333';
  const legacyEntry = '44444444-4444-4444-8444-444444444444';
  await db.exec(`CREATE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE SQL AS 'SELECT gen_random_uuid()';
    CREATE TABLE social_users (id uuid PRIMARY KEY, session_username text NOT NULL);
    CREATE TABLE reader_editions (user_id uuid NOT NULL REFERENCES social_users(id), edition_date date NOT NULL,
      entry_ids uuid[] NOT NULL, PRIMARY KEY (user_id, edition_date));`);
  await db.query('INSERT INTO social_users VALUES ($1, $2), ($3, $4)', [alice, 'alice', bob, 'bob']);
  await db.query('INSERT INTO social_users VALUES ($1, $2)', [charlie, 'charlie']);
  await db.query('INSERT INTO social_users VALUES ($1, $2)', [legacyOwner, 'legacy-owner']);
  await db.query('INSERT INTO reader_editions VALUES ($1, $2, $3::uuid[])', [bob, '2025-01-01', [legacyEntry]]);
  await db.query(`INSERT INTO reader_editions SELECT $1, DATE '2025-01-01' + day, ARRAY[]::uuid[]
    FROM generate_series(0, 16) AS day`, [legacyOwner]);
  await db.exec(socialSchemaSection('READER'));
  const migrated = await db.query('SELECT id, bound_at, entry_ids FROM reader_issues WHERE user_id = $1', [bob]);
  assert.equal(migrated.rows[0].bound_at, null);
  assert.deepEqual(migrated.rows[0].entry_ids, [legacyEntry]);
  await db.exec(socialSchemaSection('READER'));
  assert.equal((await db.query('SELECT id FROM reader_issues WHERE user_id = $1', [bob])).rows[0].id, migrated.rows[0].id);
  const retainedLegacy = await db.query(`SELECT edition_date FROM reader_issues WHERE user_id = $1 ORDER BY edition_date`, [legacyOwner]);
  assert.equal(retainedLegacy.rows.length, 15);
  assert.equal(new Date(retainedLegacy.rows[0].edition_date).toISOString().slice(0, 10), '2025-01-03');
  const pool = { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  await db.query(`INSERT INTO reader_feeds (id, user_id, url, title) VALUES ($1, $2, 'https://legacy.example/feed', 'Legacy')`,
    [legacyId, bob]);
  await db.query(`INSERT INTO reader_entries (id, feed_id, entry_key, title) VALUES ($1, $2, 'legacy', 'Legacy')`,
    [legacyEntry, legacyId]);
  const legacyPodcast = '77777777-7777-4777-8777-777777777777';
  const legacyYoutube = '88888888-8888-4888-8888-888888888888';
  await db.query(`INSERT INTO reader_feeds (id,user_id,url,title) VALUES
    ($1,$3,'https://podcast.example/feed','Podcast'),
    ($2,$3,'https://www.youtube.com/feeds/videos.xml?channel_id=test','Video')`,
  [legacyPodcast, legacyYoutube, bob]);
  await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,audio_url) VALUES
    ($1,'a','A','https://audio.example/a'), ($1,'b','B','https://audio.example/b'),
    ($1,'c','C','https://audio.example/c')`, [legacyPodcast]);
  await db.exec(socialSchemaSection('READER'));
  assert.deepEqual((await db.query('SELECT kind,kind_source FROM reader_feeds WHERE id = $1', [legacyPodcast])).rows[0],
    { kind: 'podcast', kind_source: 'auto' });
  assert.deepEqual((await db.query('SELECT kind,kind_source FROM reader_feeds WHERE id = $1', [legacyYoutube])).rows[0],
    { kind: 'youtube', kind_source: 'auto' });
  assert.deepEqual((await db.query('SELECT kind,kind_source FROM reader_feeds WHERE id = $1', [legacyId])).rows[0],
    { kind: 'article', kind_source: 'legacy' });
  let identity = charlie;
  let instant = new Date('2026-03-29T04:00:00Z');
  let timezone = 'Europe/Amsterdam';
  const openedImages = [];
  const app = express();
  app.use(express.json());
  app.use('/reader', createReaderRouter({ getPool: () => pool, getUser: async () => ({ id: identity }),
    getTimeZone: () => timezone, now: () => instant, resourceOpener: async url => {
      openedImages.push(url);
      return { response: new Response(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        { headers: { 'content-type': 'image/png' } }), close: async () => {} };
    } }));
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  const request = (path, method = 'GET', body) => fetch(`http://127.0.0.1:${server.address().port}/reader${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  try {
    const empty = await (await request('/edition')).json();
    assert.equal(empty.edition.kind, 'morning');
    assert.deepEqual(empty.entries, []);
    assert.deepEqual(empty.edition.sections, []);
    identity = alice;
    const feedId = '55555555-5555-4555-8555-555555555555';
    const showId = '66666666-6666-4666-8666-666666666666';
    await db.query(`INSERT INTO reader_feeds (id,user_id,url,title,folder,kind,kind_source) VALUES
      ($1,$3,'https://news.example/feed','News','World','article','manual'),
      ($2,$3,'https://show.example/feed','Show','','podcast','manual')`, [feedId, showId, alice]);
    for (let i = 0; i < 65; i++) {
      await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,content,created_at,published_at)
        VALUES ($1,$2,$3,$4,'2026-03-29T03:00:00Z',$5)`,
      [feedId, `story-${i}`, `Story ${i}`, 'Article text '.repeat(200), new Date(Date.UTC(2026, 2, 28, 0, i))]);
    }
    await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,audio_url,created_at)
      VALUES ($1,'audio','Audio','https://audio.example/item.mp3','2026-03-29T03:00:00Z'),
        ($2,'show','Show','','2026-03-29T03:00:00Z')`, [feedId, showId]);
    await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,url,created_at)
      VALUES ($1,'video','Video','https://www.youtube.com/watch?v=example','2026-03-29T03:00:00Z')`, [feedId]);
    await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,media_kind,created_at)
      VALUES ($1,'enclosure-video','Enclosure video','video','2026-03-29T03:00:00Z')`, [feedId]);
    await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,content,published_at,created_at) VALUES
      ($1,'long','Long',$2,'2026-03-28T01:01:30Z','2026-03-29T03:00:00Z'),
      ($1,'brief','Brief','Short','2026-03-28T01:01:15Z','2026-03-29T03:00:00Z')`,
    [feedId, 'word '.repeat(1600)]);
    await db.query(`UPDATE reader_entries SET image_url = 'https://images.example/original.png',
      url = 'https://news.example/original' WHERE feed_id = $1 AND entry_key = 'story-64'`, [feedId]);
    const initial = await (await request('/edition')).json();
    assert.equal(initial.entries.length, 60);
    assert.equal((await (await request('/edition')).json()).edition.id, initial.edition.id);
    instant = new Date('2026-03-29T04:01:00Z');
    const issue = await (await request('/edition/refresh', 'POST')).json();
    assert.equal(issue.entries.length, 60);
    const ids = issue.edition.sections.flatMap(section => section.entry_ids);
    assert.equal(new Set(ids).size, 60);
    assert.deepEqual(ids, issue.entries.map(entry => entry.id));
    assert.ok(issue.entries.every(entry => !['Audio', 'Show', 'Video', 'Enclosure video'].includes(entry.title)));
    assert.deepEqual(issue.edition.sections.map(section => section.kind), ['top', 'folder', 'long', 'briefing']);
    assert.equal(issue.new_count, 0);
    const outside = (await db.query(`SELECT id, revision FROM reader_entries WHERE feed_id = $1 AND id <> ALL($2::uuid[]) LIMIT 1`,
      [feedId, ids])).rows[0];
    const selected = issue.entries[0];
    await db.query("UPDATE reader_entries SET source_visibility = 'muted' WHERE id = $1", [selected.id]);
    const future = await candidates(pool, alice, { local_date: '2026-03-29' });
    assert.ok(!future.entries.some(entry => entry.id === selected.id), 'muted stories are excluded from future editions');
    assert.ok((await (await request(`/edition?issue=${issue.edition.id}`)).json()).entries.some(entry => entry.id === selected.id),
      'frozen editions keep previously selected stories');
    await db.query("UPDATE reader_entries SET source_visibility = 'normal' WHERE id = $1", [selected.id]);
    assert.equal(selected.feed_id, feedId);
    assert.equal(selected.card.feed_id, feedId);
    assert.ok(selected.card.image_url);
    const key = (await db.query('SELECT entry_key FROM reader_entries WHERE id = $1', [selected.id])).rows[0].entry_key;
    await saveFeed(pool, alice, { title: 'Updated feed', kind: 'article', entries: [{
      key, title: 'Updated headline', url: 'https://news.example/updated', content: 'Updated body',
      image: 'https://images.example/updated.png', published: '2026-03-29T05:00:00Z',
    }] }, { feedId });
    const refreshedEntry = (await (await request(`/edition?issue=${issue.edition.id}`)).json())
      .entries.find(entry => entry.id === selected.id);
    assert.deepEqual(refreshedEntry.card, selected.card);
    assert.equal(refreshedEntry.title, selected.title);
    assert.equal(refreshedEntry.feed_title, selected.feed_title);
    assert.equal(refreshedEntry.content, 'Updated body');
    assert.notEqual(refreshedEntry.reading_content.revision, selected.reading_content.revision);
    assert.equal((await request(`/entries/${selected.id}/image?edition=${issue.edition.id}`)).status, 200);
    assert.equal(openedImages.at(-1), 'https://images.example/original.png');
    assert.equal((await request(`/entries/${selected.id}/image`)).status, 200);
    assert.equal(openedImages.at(-1), 'https://images.example/updated.png');
    assert.equal((await request('/entries/read-batch', 'POST', { edition_id: issue.edition.id, read: true,
      entries: [{ id: selected.id, revision: selected.revision }, outside] })).status, 409);
    assert.equal((await db.query('SELECT is_read FROM reader_entries WHERE id = $1', [selected.id])).rows[0].is_read, false);
    identity = bob;
    assert.equal((await request(`/entries/${selected.id}/image?edition=${issue.edition.id}`)).status, 404);
    assert.equal((await request(`/edition?issue=${issue.edition.id}`)).status, 404);
    assert.equal((await request('/entries/read-batch', 'POST', { edition_id: issue.edition.id, read: true,
      entries: [{ id: selected.id, revision: selected.revision }] })).status, 404);
    const legacy = await (await request(`/edition?issue=${migrated.rows[0].id}`)).json();
    assert.equal(legacy.edition.bound_at, null);
    assert.equal(legacy.new_count, null);
    assert.deepEqual(legacy.entries.map(row => row.id), [legacyEntry]);
    identity = alice;
    const batch = await (await request('/entries/read-batch', 'POST', { edition_id: issue.edition.id, read: true,
      entries: [{ id: selected.id, revision: selected.revision }] })).json();
    assert.equal(batch.entries[0].is_read, true);
    await db.query("UPDATE reader_entries SET read_at = '2026-03-29T04:05:00Z' WHERE id = $1", [selected.id]);
    assert.equal((await (await request(`/edition?issue=${issue.edition.id}`)).json()).reading_week.at(-1).read, 1);
    assert.equal((await request('/entries/read-batch/undo', 'POST', { token: batch.undo.token })).status, 200);
    const lead = await (await request('/edition/lead', 'POST', {
      edition_id: issue.edition.id, revision: issue.edition.revision, entry_id: issue.entries[1].id,
    })).json();
    assert.equal(lead.edition.cover_entry_id, issue.entries[1].id);
    const hold = await (await request('/edition/hold', 'POST', {
      edition_id: lead.edition.id, revision: lead.edition.revision, entry_id: issue.entries[1].id,
    })).json();
    assert.ok(!hold.entries.some(row => row.id === issue.entries[1].id));
    assert.equal(hold.held_for_tomorrow[0].entry_id, issue.entries[1].id);
    const unhold = await (await request('/edition/unhold', 'POST', {
      edition_id: hold.edition.id, revision: hold.edition.revision, entry_id: issue.entries[1].id,
    })).json();
    assert.equal(unhold.edition.sections[0].entry_ids[0], issue.entries[1].id);
    assert.equal((await request('/edition/lead', 'POST', {
      edition_id: issue.edition.id, revision: 0, entry_id: issue.entries[0].id,
    })).status, 409);
    await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,created_at)
      VALUES ($1,'arrival1','Arrival 1','2026-03-28T04:02:00Z'),
        ($1,'arrival2','Arrival 2','2026-03-29T04:02:00Z')`, [feedId]);
    const prefs = await (await request('/preferences')).json();
    assert.equal((await request('/preferences', 'PATCH', {
      revision: prefs.revision, changes: { today: { evening: true, excluded_feed_ids: [legacyId] } },
    })).status, 400);
    assert.equal((await request('/preferences', 'PATCH', {
      revision: prefs.revision, changes: { today: { evening: true, weekend: true } },
    })).status, 200);
    instant = new Date('2026-03-29T15:00:00Z');
    await bindDueEditions({ pool, getTimeZone: () => 'Europe/Amsterdam', active: () => true, now: () => instant });
    assert.equal((await (await request('/edition')).json()).edition.id, issue.edition.id, 'two arrivals do not trigger evening');
    await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,created_at)
      VALUES ($1,'arrival3','Arrival 3','2026-03-29T15:00:01Z')`, [feedId]);
    instant = new Date('2026-03-29T15:00:02Z');
    assert.equal((await (await request(`/edition?issue=${issue.edition.id}`)).json()).new_count, 3);
    const added = await (await request('/edition/add', 'POST', {
      edition_id: issue.edition.id, revision: unhold.edition.revision,
    })).json();
    assert.equal(added.edition.sections.at(-1).kind, 'arrivals');
    assert.equal(added.entries.length, 63);
    assert.equal(added.new_count, 0);
    const arrival = added.entries.find(entry => entry.title === 'Arrival 1');
    await db.query("UPDATE reader_entries SET title = 'Changed arrival' WHERE id = $1", [arrival.id]);
    assert.equal((await (await request(`/edition?issue=${issue.edition.id}`)).json())
      .entries.find(entry => entry.id === arrival.id).card.title, 'Arrival 1');
    await bindDueEditions({ pool, getTimeZone: () => 'Europe/Amsterdam', active: () => true, now: () => instant });
    const evening = await (await request('/edition')).json();
    assert.equal(evening.edition.kind, 'evening');
    const stillOpen = await (await request(`/edition?issue=${issue.edition.id}`)).json();
    assert.equal(stillOpen.edition.id, issue.edition.id);
    assert.equal(stillOpen.new_edition.id, evening.edition.id);
    assert.equal(stillOpen.entries.length, 63);
    let preference = await (await request('/preferences')).json();
    assert.equal((await request('/preferences', 'PATCH', { revision: preference.revision,
      changes: { today: { excluded_folders: ['World'] } } })).status, 200);
    assert.equal((await request('/edition/refresh', 'POST')).status, 409);
    preference = await (await request('/preferences')).json();
    assert.equal((await request('/preferences', 'PATCH', { revision: preference.revision,
      changes: { today: { excluded_folders: [], feed_weights: { [feedId]: 0 } } } })).status, 200);
    assert.equal((await request('/edition/refresh', 'POST')).status, 409);
    preference = await (await request('/preferences')).json();
    assert.equal((await request('/preferences', 'PATCH', { revision: preference.revision,
      changes: { today: { feed_weights: { [feedId]: 1 } } } })).status, 200);
    preference = await (await request('/preferences')).json();
    const less = await (await request('/edition/weights', 'PUT', {
      feed_id: feedId, revision: preference.revision, bump: true,
    })).json();
    assert.equal(less.before, 1);
    assert.equal(less.preferences.today.feed_weights[feedId], 0.75);
    assert.equal((await request('/edition/weights', 'PUT', {
      feed_id: feedId, revision: preference.revision, weight: less.before,
    })).status, 409);
    const undoWeight = await (await request('/edition/weights', 'PUT', {
      feed_id: feedId, revision: less.revision, weight: less.before,
    })).json();
    assert.equal(undoWeight.preferences.today.feed_weights[feedId], 1);
    assert.equal((await request('/edition/weights', 'PUT', {
      feed_id: legacyId, revision: undoWeight.revision, bump: true,
    })).status, 404);
    const resetWeights = await (await request('/edition/weights', 'DELETE', { revision: undoWeight.revision })).json();
    assert.deepEqual(resetWeights.preferences.today.feed_weights, {});
    assert.equal((await request('/edition/weights', 'PUT', {
      feed_id: feedId, revision: resetWeights.revision, weight: 0.5,
    })).status, 200);
    const reduced = await (await request('/edition/refresh', 'POST')).json();
    assert.equal(reduced.entries.length, 35, 'reduced weight selects fewer eligible stories from the feed');
    const reducedPreferences = await (await request('/preferences')).json();
    assert.equal((await request('/edition/weights', 'DELETE', { revision: reducedPreferences.revision })).status, 200);
    const show = parseFeed('<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><itunes:type>episodic</itunes:type><item><guid>x</guid><enclosure type="audio/mpeg" url="https://audio.example/x.mp3"/></item></channel></rss>', 'https://show.example/feed');
    assert.equal(show.kind, 'podcast');
    assert.equal(show.entries[0].media_kind, 'audio');
    const video = parseFeed('<rss><channel><item><guid>x</guid><enclosure type="video/mp4" url="https://video.example/x.mp4"/></item></channel></rss>', 'https://video.example/feed');
    assert.equal(video.entries[0].media_kind, 'video');
    assert.equal((await request(`/feeds/${feedId}`, 'PATCH', { kind: 'podcast' })).status, 200);
    await saveFeed(pool, alice, { url: 'https://news.example/feed', title: 'News', kind: 'podcast', entries: [] }, { feedId });
    const manual = (await db.query('SELECT kind,kind_source FROM reader_feeds WHERE id = $1', [feedId])).rows[0];
    assert.deepEqual(manual, { kind: 'podcast', kind_source: 'manual' });
    assert.equal((await request(`/feeds/${feedId}`, 'PATCH', { kind: 'article' })).status, 200);
    await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,created_at)
      SELECT $1, 'bulk-' || n, 'Bulk ' || n, '2026-03-29T15:00:03Z'
      FROM generate_series(1,205) n`, [feedId]);
    instant = new Date('2026-03-29T15:00:04Z');
    assert.equal((await (await request(`/edition?issue=${issue.edition.id}`)).json()).new_count, 205,
      'arrival counts are exact beyond the bounded selected rows');
    for (let index = 0; index < 16; index++) {
      instant = new Date(instant.getTime() + 1000);
      assert.equal((await request('/edition/refresh', 'POST')).status, 200);
    }
    assert.equal((await (await request('/editions')).json()).editions.length, 14);
    const newest = (await (await request('/edition')).json()).edition.id;
    await bindDueEditions({ pool, getTimeZone: () => 'Europe/Amsterdam', active: () => true, now: () => instant });
    assert.equal((await (await request('/edition')).json()).edition.id, newest,
      'pruning the morning issue does not schedule another morning');
    const beforeHold = await (await request('/edition')).json();
    const heldId = beforeHold.entries[0].id;
    const held = await (await request('/edition/hold', 'POST', {
      edition_id: beforeHold.edition.id, revision: beforeHold.edition.revision, entry_id: heldId,
    })).json();
    const sameDay = await (await request('/edition/refresh', 'POST')).json();
    assert.ok(!sameDay.entries.some(row => row.id === heldId));
    instant = new Date('2026-03-30T06:00:00Z');
    const nextDay = await (await request('/edition/refresh', 'POST')).json();
    assert.ok(nextDay.entries.some(row => row.id === heldId), 'held stories become eligible the next local date');
    const expiredUndo = await (await request('/edition/unhold', 'POST', {
      edition_id: held.edition.id, revision: held.edition.revision, entry_id: heldId,
    })).json();
    assert.ok(!expiredUndo.entries.some(row => row.id === heldId), 'an expired hold cannot rewrite its old issue');
    assert.deepEqual(expiredUndo.held_for_tomorrow, []);
    timezone = 'invalid/timezone';
    const invalidTimezone = await request('/edition');
    assert.equal(invalidTimezone.status, 503);
    assert.match((await invalidTimezone.json()).error, /timezone/i);
    timezone = 'Europe/Amsterdam';
    await db.query('DELETE FROM reader_issues WHERE id = $1', [migrated.rows[0].id]);
    await db.exec(socialSchemaSection('READER'));
    assert.equal((await db.query('SELECT count(*)::integer AS count FROM reader_issues WHERE user_id = $1', [alice])).rows[0].count, 15);
    assert.equal((await db.query('SELECT count(*)::integer AS count FROM reader_issues WHERE id = $1',
      [migrated.rows[0].id])).rows[0].count, 0, 'pruned legacy issues are not reimported');
    identity = charlie;
    const weekendFeed = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    await db.query(`INSERT INTO reader_feeds (id,user_id,url,title) VALUES ($1,$2,'https://weekend.example/feed','Weekend')`,
      [weekendFeed, charlie]);
    await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,content,published_at)
      SELECT $1,'short-' || n,'Short ' || n,'Short text','2026-04-03T00:00:00Z'::timestamptz + n * INTERVAL '1 minute'
      FROM generate_series(1,61) n`, [weekendFeed]);
    await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,content,published_at)
      VALUES ($1,'long-weekend','Older long read',$2,'2026-03-30T00:00:00Z')`,
    [weekendFeed, 'word '.repeat(1600)]);
    await db.query(`INSERT INTO reader_entries (feed_id,entry_key,title,content,published_at)
      VALUES ($1,'long-stale','Stale long read',$2,'2026-03-01T00:00:00Z')`,
    [weekendFeed, 'word '.repeat(1600)]);
    const weekendPrefs = await (await request('/preferences')).json();
    assert.equal((await request('/preferences', 'PATCH', {
      revision: weekendPrefs.revision, changes: { today: { weekend: true } },
    })).status, 200);
    instant = new Date('2026-04-04T04:00:00Z');
    const weekend = await (await request('/edition')).json();
    assert.equal(weekend.edition.kind, 'weekend');
    const longSection = weekend.edition.sections.find(section => section.kind === 'long');
    assert.ok(longSection);
    assert.ok(weekend.entries.some(entry => entry.title === 'Older long read' && longSection.entry_ids.includes(entry.id)),
      'Saturday prioritizes long reads even when more than 60 newer stories exist');
    assert.ok(!weekend.entries.some(entry => entry.title === 'Stale long read'),
      'long reads outside the local week do not outrank recent stories');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
  console.log('Reader bound editions: ownership, history, scheduling and controls passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
