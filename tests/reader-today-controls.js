'use strict';

const assert = require('node:assert/strict');
require('../public/js/social-reader-today');

async function main() {
  const calls = [], applied = [], saved = new Map(), pending = [], observedAi = [];
  let live = true, connected = true, currentAnchor = { kind: 'story', id: 'one' };
  let preferences = { revision: 3, preferences: { today: {
    evening: false, weekend: false, excluded_feed_ids: [], excluded_folders: [], feed_weights: {},
  } } };
  const first = { edition: { id: 'first', revision: 1 }, entries: [{ id: 'one', title: '<Headline>', feed_id: 'feed' }],
    new_count: 2, completion: { read: 0, total: 1 }, reading_week: [], held_for_tomorrow: [] };
  const second = { ...first, edition: { id: 'second', revision: 1 }, new_count: 0 };
  let results = [];
  const controller = globalThis.SNFXReaderToday.create({
    accountScope: 'alice', active: () => live, online: () => connected,
    anchor: () => currentAnchor, apply: (result, anchor) => applied.push({ result, anchor }),
    changed() {}, aiChanged: edition => observedAi.push(edition.ai_note),
    preferences: () => preferences, setPreferences: result => { preferences = result; },
    storage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) },
    storageError(error) { throw error; },
    async request(path, method, body) {
      calls.push({ path, method, body });
      const next = results.shift();
      return typeof next === 'function' ? next() : next;
    },
  });
  controller.initial(first);
  assert.match(controller.markup([{ id: 'feed', title: '<Feed>', folder: 'News' }]), /&lt;Headline&gt;/);
  assert.doesNotMatch(controller.markup([]), /<Headline>/);
  results.push({ editions: [{ id: 'second', date: '2026-01-01', kind: 'morning', stories: 1 }] });
  await controller.loadHistory();
  results.push(second);
  await controller.open('second');
  assert.equal(controller.past, true);
  assert.deepEqual(JSON.parse(saved.get('snfx-reader-places:alice')).first, currentAnchor);
  const otherApplied = [];
  const other = globalThis.SNFXReaderToday.create({
    accountScope: 'bob', active: () => true, online: () => true, anchor: () => null,
    apply: (_result, anchor) => otherApplied.push(anchor), changed() {},
    storage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) },
    storageError(error) { throw error; },
  });
  other.initial(first);
  assert.equal(otherApplied[0], null, 'another account must not restore Alice\'s place');
  await assert.rejects(controller.refresh(), /current edition/);
  currentAnchor = { kind: 'end' };
  results.push(first);
  await controller.current();
  assert.deepEqual(applied.at(-1).anchor, { kind: 'story', id: 'one' });
  assert.equal(controller.past, false);
  results.push({ ...first, edition: { id: 'first', revision: 2 } });
  await controller.add();
  assert.deepEqual(calls.at(-1), { path: '/edition/add', method: 'POST', body: { edition_id: 'first', revision: 1 } });
  results.push({ ...first, edition: { id: 'first', revision: 3 } });
  await controller.hold('one');
  assert.deepEqual(calls.at(-1).body, { edition_id: 'first', revision: 2, entry_id: 'one' });
  results.push({ ...first, edition: { id: 'first', revision: 4 }, new_edition: second.edition });
  await controller.reload();
  assert.equal(calls.at(-1).path, '/edition?issue=first');
  assert.equal(controller.snapshot.edition.id, 'first');
  assert.match(controller.markup([]), /A new edition is ready/);
  await assert.rejects(controller.refresh(), /current edition/);
  assert.match(controller.markup([]), /data-today-refresh disabled/);
  results.push({ revision: 4, preferences: { today: {
    ...preferences.preferences.today, evening: true, excluded_folders: ['News'],
  } } });
  await controller.savePreferences({ evening: true, excluded_folders: ['News'] });
  assert.deepEqual(calls.at(-1), { path: '/preferences', method: 'PATCH', body: {
    revision: 3, changes: { today: { evening: true, excluded_folders: ['News'] } },
  } });
  assert.match(controller.markup([{ id: 'feed', title: 'Source', folder: 'News' }]), /name="evening" checked/);
  results.push({ before: 1, revision: 5, preferences: preferences.preferences });
  await controller.less('feed');
  assert.match(controller.markup([]), /Undo less like this/);
  results.push({ revision: 6, preferences: preferences.preferences });
  await controller.undoLess();
  assert.deepEqual(calls.at(-1).body, { feed_id: 'feed', weight: 1, revision: 5 });
  const conflict = Object.assign(new Error('Reader preferences changed on another device.'), { status: 409 });
  results.push(() => { throw conflict; });
  await assert.rejects(controller.savePreferences({ evening: true }), error => error === conflict);
  assert.equal(preferences.revision, 6);
  connected = false;
  await assert.rejects(controller.add(), /offline/);
  connected = true;
  results.push(() => new Promise(resolve => pending.push(resolve)));
  const observation = controller.observe();
  results.push({ ...first, edition: { id: 'first', revision: 5 }, new_count: 7 });
  await controller.lead('one');
  pending.shift()({ ...first, edition: { id: 'first', revision: 4 }, new_count: 99 });
  await observation;
  assert.equal(controller.snapshot.new_count, 7, 'a stale observation must not overwrite an edition mutation');
  const note = { lines: [{ text: 'Note', ids: ['one'] }] };
  results.push({ ...first, edition: { id: 'first', revision: 5, ai_note: note } });
  await controller.observe();
  assert.deepEqual(observedAi, [note], 'fresh background notes reach the open edition without changing its layout');
  results.push({ ...first, edition: { id: 'first', revision: 5 } });
  await controller.observe();
  assert.equal(controller.snapshot.edition.ai_note, undefined, 'a hidden or removed note is cleared');
  results.push(() => new Promise(resolve => pending.push(resolve)));
  const request = controller.reload();
  controller.stop();
  live = false;
  pending[0](first);
  await assert.rejects(request, /session changed/);
  assert.equal(applied.at(-1).result.edition.revision, 5);
  console.log('Reader Today controls passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
