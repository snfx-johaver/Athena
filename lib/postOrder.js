'use strict';

/**
 * Blog post ordering — one definition, shared by the reader and the writer.
 *
 * Blog posts had no order of their own. Every list came back newest-first and
 * that was the whole story: the only way to move a post up the page was to
 * publish a newer one. This module adds an explicit position and owns the two
 * halves of that:
 *
 *   READ  — ORDER_BY_SQL, the single ORDER BY clause every query that lists
 *           posts must use. It lives here rather than being typed out at each
 *           call site so the admin list and the public list cannot drift apart
 *           and start disagreeing about what "first" means.
 *
 *   WRITE — reorderIds(), the move-up / move-down arithmetic, as a pure
 *           function over an array of ids. The database work around it is a
 *           transaction that rewrites positions; the decision about WHICH ids
 *           end up where is made here, where it can be tested without a
 *           PostgreSQL instance.
 *
 * WHY THE POSITION LIVES IN metadata AND NOT IN A COLUMN OF ITS OWN
 *
 * A dedicated `sort_order INTEGER` would be the textbook answer, and it was the
 * first implementation. It is wrong here for a deployment reason rather than a
 * modelling one. The live blog_posts table has no ordering column, and adding
 * one means an ALTER that has to have run before any code that SELECTs the new
 * column reaches production. migrate/schema.sql is only applied by hand, and
 * social/db.js's CREATE TABLE is demonstrably not the source of truth for the
 * deployed table either — the live table carries columns (linkedin_url,
 * author_id, metadata) that a fresh CREATE from that file would not produce.
 * So the ALTER cannot be assumed to have run, and a SELECT naming a column that
 * does not exist does not degrade: it throws, and every blog read 500s.
 *
 * metadata (jsonb, DEFAULT '{}') already exists on the deployed table and is
 * already selected by posts.list(). Storing the position there needs no
 * deployment step and cannot fail on a database that has not been migrated,
 * which makes it strictly safer than being right in principle and broken in
 * production. It is also the pattern the blog cover picture uses, so the blog's
 * two pieces of side-data stay in one mechanism instead of two.
 *
 * Three details worth keeping:
 *
 *   The position is read through a jsonb_typeof guard, not a bare
 *   `(metadata->>'position')::int`. A plain cast throws on any row whose
 *   position is not numeric — a hand-edited record, a string "3", anything — and
 *   because this expression sits in the ORDER BY, one bad row would take down
 *   the entire blog listing rather than sorting itself somewhere silly. The
 *   guard makes a malformed value sort as "unpositioned" instead of fatal.
 *
 *   NULLS LAST is not cosmetic. Nothing back-fills a position, so before the
 *   first reorder every row is unpositioned, and rows created afterwards by
 *   anything that predates this change still arrive without one. Postgres sorts
 *   NULL FIRST for ASC, so without the override a single unpositioned row
 *   silently jumps to the top of the site's blog. Unpositioned rows belong at
 *   the end, behind everything deliberately placed, and comparePosts mirrors
 *   that exactly so the JS and SQL orderings are the same ordering.
 *
 *   Positions are rewritten as a dense 1..N sequence on every move rather than
 *   swapping the two affected rows. Swapping preserves whatever gaps, ties and
 *   absences the table already had, and a tie between two rows makes the
 *   resulting order depend on the date tiebreak — so the same click can appear
 *   to do nothing. Renumbering normalises the table as a side effect of using
 *   it, and it is what seeds the initial order: the first move positions every
 *   post from the order the site was already showing.
 */

// Reading the position out of jsonb, guarded so a non-numeric value sorts as
// absent instead of throwing. Yields NULL for a missing key, a null, a string,
// or anything else that is not a JSON number.
const POSITION_SQL =
  "CASE WHEN jsonb_typeof(metadata->'position') = 'number' " +
  "THEN (metadata->>'position')::numeric END";

// The ordering contract. Anything that lists blog posts uses this and nothing
// else; tests assert that no other ORDER BY reaches blog_posts.
//
// The fallback is COALESCE(published_at, created_at) DESC rather than a bare
// published_at DESC because published_at is NULL on an unpublished draft, and
// "newest first" has to stay total: two drafts with no publish date must still
// have a defined relative order, or the list can shuffle between reads. It is
// also exactly the date the DAL already exposes on each post, which is what
// lets comparePosts below be a true mirror of this clause rather than an
// approximation of it.
const ORDER_BY_SQL =
  `ORDER BY ${POSITION_SQL} ASC NULLS LAST, COALESCE(published_at, created_at) DESC`;

// One above the current top, for a newly created post. COALESCE(..., 1) - 1
// makes the first post in an empty table position 0, and every later insert
// lands above whatever is currently first without renumbering the table.
const MIN_POSITION_SQL =
  `(SELECT COALESCE(MIN(${POSITION_SQL}), 1) - 1 FROM blog_posts)`;

const DIRECTIONS = ['up', 'down'];

function isDirection(value) {
  return DIRECTIONS.includes(value);
}

/**
 * JS mirror of the guarded read above: the position out of a metadata object,
 * or null if there isn't a usable one. Mirrors jsonb_typeof = 'number', so a
 * string "3" is NOT a position here either — the two readers agree about what
 * counts, which is the point of having one module own both.
 */
function positionFrom(metadata) {
  if (!metadata || typeof metadata !== 'object') return null;
  const raw = metadata.position;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return raw;
}

// JS mirror of ORDER_BY_SQL, for ordering posts already in memory and for
// proving the two agree. `position` is the mapped metadata position; `date` is
// the mapped COALESCE(published_at, created_at) the DAL exposes.
function comparePosts(a, b) {
  const ap = normalisePosition(a && a.position);
  const bp = normalisePosition(b && b.position);
  if (ap !== bp) {
    // NULLS LAST: an absent position always loses to a present one.
    if (ap === null) return 1;
    if (bp === null) return -1;
    return ap - bp;
  }
  // Equal (or both absent) positions fall back to newest first, as before.
  const ad = String((a && a.date) || '');
  const bd = String((b && b.date) || '');
  if (ad === bd) return 0;
  return ad < bd ? 1 : -1;
}

function normalisePosition(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Move one id one step through an ordered list.
 *
 * Returns a verdict rather than throwing, because "already at the top" is a
 * normal thing for a user to click and not an error: the caller answers 200
 * with moved:false and the list is left exactly as it was.
 */
function reorderIds(ids, id, direction) {
  const order = Array.isArray(ids) ? ids.map(String) : [];
  if (!isDirection(direction)) {
    return { moved: false, reason: 'bad_direction', from: -1, to: -1, ids: order };
  }
  const from = order.indexOf(String(id));
  if (from === -1) {
    return { moved: false, reason: 'not_found', from: -1, to: -1, ids: order };
  }
  const to = from + (direction === 'up' ? -1 : 1);
  if (to < 0 || to >= order.length) {
    return { moved: false, reason: 'at_edge', from, to: from, ids: order };
  }
  const next = order.slice();
  next.splice(to, 0, next.splice(from, 1)[0]);
  return { moved: true, reason: 'ok', from, to, ids: next };
}

// The dense 1..N positions that go with an ordered id list. Positions start at
// 1 so that a new post can always be placed above everything with MIN - 1
// without needing a rewrite of the whole table.
function positionsFor(ids) {
  return (Array.isArray(ids) ? ids : []).map((_, i) => i + 1);
}

module.exports = {
  POSITION_SQL,
  ORDER_BY_SQL,
  MIN_POSITION_SQL,
  DIRECTIONS,
  isDirection,
  positionFrom,
  comparePosts,
  reorderIds,
  positionsFor,
};
