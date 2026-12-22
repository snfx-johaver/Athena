'use strict';

const assert = require('node:assert/strict');
const { dueEdition } = require('../social/readerEditionSchedule');

const options = { evening: true, weekend: true };
const state = { hasMorning: false, hasEvening: false, newCount: 0 };
const due = (instant, zone = 'Europe/Amsterdam', opts = options, current = state) =>
  dueEdition(new Date(instant), zone, opts, current);

assert.equal(due('2026-03-28T04:59:59Z'), null);
assert.deepEqual(due('2026-03-28T05:00:00Z'), { date: '2026-03-28', kind: 'weekend' });
assert.deepEqual(due('2026-03-29T04:00:00Z'), { date: '2026-03-29', kind: 'morning' });
assert.deepEqual(due('2026-10-25T05:00:00Z'), { date: '2026-10-25', kind: 'morning' });
assert.equal(due('2026-12-21T18:30:00Z', 'Asia/Kolkata'), null);
assert.deepEqual(due('2026-12-22T00:30:00Z', 'Asia/Kolkata'),
  { date: '2026-12-22', kind: 'morning' });
assert.equal(due('2026-03-29T14:59:59Z', undefined, options,
  { hasMorning: true, hasEvening: false, newCount: 3 }), null);
assert.equal(due('2026-03-29T15:00:00Z', undefined, options,
  { hasMorning: true, hasEvening: false, newCount: 2 }), null);
assert.deepEqual(due('2026-03-29T15:00:00Z', undefined, options,
  { hasMorning: true, hasEvening: false, newCount: 3 }), { date: '2026-03-29', kind: 'evening' });
assert.equal(due('2026-03-29T15:00:00Z', undefined, options,
  { hasMorning: true, hasEvening: true, newCount: 10 }), null);
assert.deepEqual(due('2026-03-29T15:00:00Z'), { date: '2026-03-29', kind: 'morning' });
assert.deepEqual(due('2026-03-28T05:00:00Z', undefined, { ...options, weekend: false }),
  { date: '2026-03-28', kind: 'morning' });
assert.equal(due('2026-03-29T15:00:00Z', undefined, { ...options, evening: false },
  { hasMorning: true, hasEvening: false, newCount: 10 }), null);
assert.throws(() => due('2026-03-29T15:00:00Z', 'invalid/timezone'), /timezone/);
console.log('Reader edition schedule controls passed.');
