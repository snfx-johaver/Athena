// ---------------------------------------------------------------------------
// The social calendar draws its GRID in local calendar days and must draw its
// DOTS on the same days. This suite pins that agreement.
//
// Provenance. PR #222 (tests/social-schedule-timezone.js) fixed the scheduled
// INSTANT and it fixed the calendar WINDOW -- renderCalendar's start/end are
// now rendered with toDateFieldValue() because they are built from local
// components. That PR explicitly did NOT fix the dots, and left the comment at
// the window saying so. This is the remainder.
//
// What the defect was, measured rather than described:
//
//   * social_posts.scheduled_at is TIMESTAMPTZ (social/db.js, migrate/
//     schema.sql). node-postgres hands that back as a JS Date, and
//     res.json() in social/router.js GET /api/calendar serialises a Date
//     through Date.prototype.toJSON -- i.e. a UTC ISO instant ending in Z.
//     The client therefore receives an INSTANT, never a day string.
//
//   * renderCalendar keyed its dots with (p.scheduled_at || '').split('T')[0],
//     which reads the UTC day off that instant.
//
//   * buildCalGrid keys its cells with year + month + d taken from
//     new Date(year, month, 1) -- LOCAL components.
//
//   * So for an author in Europe/Amsterdam (CEST, UTC+2) a post scheduled at
//     00:00-01:59 local carries an instant on the PREVIOUS UTC day, and its
//     dot was drawn one cell early. The composer said the 18th; the calendar
//     dotted the 17th.
//
// Why this is not the same suite as #222: that one exercises the composer's
// write path (what instant leaves the browser). This one exercises the
// calendar's read path (which cell lights up for an instant that comes back).
// A fix to one cannot pass for the other, and section 4 asserts the two agree
// with each other end to end rather than each being self-consistently wrong.
//
// Both directions of the boundary are checked on purpose. A "fix" that adds
// the UTC offset, or that only ever moves the dot forward, is correct for
// Amsterdam and wrong for New York -- where the error runs the other way, a
// post at 20:00-23:59 local carrying the NEXT UTC day. Asia/Kolkata (+05:30,
// no DST) is here so a fix that assumes whole-hour offsets cannot hide, and
// UTC itself is here so the suite is not merely asserting "something moved".
//
// Each zone block asserts its own offset took effect BEFORE judging anything.
// On a UTC CI box an un-applied TZ makes every one of these bugs invisible,
// and the suite would pass vacuously against the broken code.
//
// Run: node tests/social-calendar-local-day.js
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const siteTime = require('../public/utils/siteTime');

const ROOT = path.join(__dirname, '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, name, detail) {
  if (cond) { passed++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.log(`  \u2717 ${name}${detail ? ' -- ' + detail : ''}`); }
}
function eq(actual, expected, name) {
  ok(actual === expected, name,
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

console.log('\nsocial calendar: dots land on the local calendar day\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// Lift the real source. Nothing below is a reimplementation: if a function is
// renamed or reindented the lift fails loudly rather than leaving every
// assertion testing a copy that no longer ships.
// ---------------------------------------------------------------------------
function lift(re, label) {
  const hit = re.exec(APP_JS);
  ok(hit !== null, `${label} was lifted out of app.js`,
    'renamed or reindented -- the assertions that use it would be vacuous');
  return hit ? hit[0] : null;
}

const PAD_SRC = lift(/^    function pad2\(n\) \{.*\}$/m, 'pad2');
const TO_DATE_SRC = lift(/^    function toDateFieldValue\(d\) \{[^]*?^    \}$/m, 'toDateFieldValue');
const FIELDS_SRC = lift(/^    function scheduleFieldsToDate\(dateStr, timeStr\) \{[^]*?^    \}$/m, 'scheduleFieldsToDate');
const GET_SRC = lift(/^    function getScheduledAt\(\) \{[^]*?^    \}$/m, 'getScheduledAt');
const RENDER_SRC = lift(/^    function renderCalendar\(\) \{[^]*?^    \}$/m, 'renderCalendar');
const GRID_SRC = lift(/^    function buildCalGrid\(year, month, firstDay, daysInMonth, today, postDays\) \{[^]*?^    \}$/m, 'buildCalGrid');

const READY = PAD_SRC && TO_DATE_SRC && FIELDS_SRC && GET_SRC && RENDER_SRC && GRID_SRC;

// ---------------------------------------------------------------------------
// The server, modelled as deployed. This is the piece that makes the defect
// visible from a test, so it is derived from the schema rather than guessed:
// scheduled_at is TIMESTAMPTZ, pg yields a Date, res.json() stringifies it as
// a UTC ISO instant. Nothing on the wire carries the author's zone.
// ---------------------------------------------------------------------------
function serverRow(instantMs) {
  return { id: 1, status: 'scheduled', scheduled_at: new Date(instantMs).toJSON() };
}

// A DOM only as large as the lifted code touches. innerHTML is a setter so the
// test learns when the async fetch chain has actually finished, instead of
// sleeping and hoping.
function renderWith(tz, monthDate, posts) {
  process.env.TZ = tz; // set before any Date work in the context
  siteTime.configure({ siteTimeZone: tz, siteTimeFormat: '24' });

  const monthLabel = { textContent: '' };
  const grid = {};
  let settle;
  const done = new Promise((resolve) => { settle = resolve; });
  let html = null;
  Object.defineProperty(grid, 'innerHTML', {
    set(v) { html = v; settle(); },
    get() { return html; },
  });

  const requested = [];
  const sandbox = {
    console, Number, String, JSON, Date, Promise, isNaN, Math,
    window: { SNFXTime: siteTime },
    calDate: monthDate,
    document: {
      getElementById(id) {
        if (id === 'socialCalMonth') return monthLabel;
        if (id === 'socialCalGrid') return grid;
        return null;
      },
    },
    fetch(url) {
      requested.push(url);
      return Promise.resolve({ json: () => Promise.resolve(posts) });
    },
  };

  vm.createContext(sandbox);
  const bundle = [PAD_SRC, TO_DATE_SRC, RENDER_SRC, GRID_SRC].filter(Boolean).join('\n\n');

  let error = null;
  try {
    vm.runInContext(bundle + '\nrenderCalendar();', sandbox);
  } catch (e) { error = e; }

  return done.then(() => ({ html, requested, monthLabel, error, sandbox }));
}

// Which in-month cells carry a dot, as day numbers. Padding cells are excluded
// because they belong to a neighbouring month and carry no dot either way.
function dottedDays(html) {
  const days = [];
  const cell = /<div class="([^"]*)">(\d+)<\/div>/g;
  let m;
  while ((m = cell.exec(html || '')) !== null) {
    if (/\bother-month\b/.test(m[1])) continue;
    if (/\bhas-posts\b/.test(m[1])) days.push(Number(m[2]));
  }
  return days;
}

// Asserts the requested zone really took effect. Without this a TZ that failed
// to apply would make every assertion below quietly agree with UTC, which is
// exactly the configuration in which the defect does not exist.
function zoneGuard(tz, sampleUtcMs, expectedOffsetMin, label) {
  process.env.TZ = tz;
  const actual = new Date(sampleUtcMs).getTimezoneOffset();
  ok(actual === expectedOffsetMin, `TZ ${tz} is in effect ${label} (offset guard)`,
    `getTimezoneOffset() returned ${actual}, expected ${expectedOffsetMin} -- ` +
    'the zone did not apply, so the assertions in this block would be vacuous');
  return actual === expectedOffsetMin;
}

const ORIGINAL_TZ = process.env.TZ;

// ---------------------------------------------------------------------------
// The cases. Each names an instant that a real composer would have produced
// and the LOCAL day the author sees in the composer for that instant.
//
// The instants are written as UTC epoch ms via Date.UTC so they are fixed
// points that do not depend on the zone the suite happens to run in.
// ---------------------------------------------------------------------------
const CASES = [
  {
    tz: 'Europe/Amsterdam', offsetMin: -120, label: 'for the reporting author',
    // 2026-09-18 01:00 CEST == 2026-09-17 23:00 UTC. The reported symptom.
    instantMs: Date.UTC(2026, 8, 17, 23, 0),
    month: new Date(2026, 8, 15), expectDay: 18, utcDay: 17,
    note: '01:00 local on the 18th sits on the 17th in UTC',
  },
  {
    tz: 'Europe/Amsterdam', offsetMin: -120, label: 'for the reporting author',
    // 2026-09-01 00:30 CEST == 2026-08-31 22:30 UTC: the UTC day is in the
    // PREVIOUS MONTH, so a UTC-keyed dot vanishes from the grid entirely
    // rather than merely moving one cell.
    instantMs: Date.UTC(2026, 7, 31, 22, 30),
    month: new Date(2026, 8, 15), expectDay: 1, utcDay: null,
    note: '00:30 local on the 1st sits in the previous month in UTC',
  },
  {
    tz: 'America/New_York', offsetMin: 240, label: 'behind UTC',
    // 2026-09-17 22:00 EDT == 2026-09-18 02:00 UTC. The error runs the OTHER
    // way here, so a fix that only ever moves dots forward dies on this case.
    instantMs: Date.UTC(2026, 8, 18, 2, 0),
    month: new Date(2026, 8, 15), expectDay: 17, utcDay: 18,
    note: '22:00 local on the 17th sits on the 18th in UTC',
  },
  {
    tz: 'Asia/Kolkata', offsetMin: -330, label: 'on a half-hour offset',
    // 2026-09-18 05:00 IST == 2026-09-17 23:30 UTC.
    instantMs: Date.UTC(2026, 8, 17, 23, 30),
    month: new Date(2026, 8, 15), expectDay: 18, utcDay: 17,
    note: '05:00 local on the 18th sits on the 17th in UTC (+05:30)',
  },
  {
    tz: 'UTC', offsetMin: 0, label: 'where local and UTC coincide',
    // The control. A fix must not move the dot in a zone that has no offset.
    instantMs: Date.UTC(2026, 8, 18, 1, 0),
    month: new Date(2026, 8, 15), expectDay: 18, utcDay: 18,
    note: 'no offset, so the dot must not move at all',
  },
];

async function main() {
  if (!READY) {
    console.log('\n  source lift failed -- refusing to report a result on code that was not read');
    console.log(`\npassed ${passed}   failed ${failed}`);
    process.exit(1);
  }

  // -------------------------------------------------------------------------
  // 1. The dot lands on the author's LOCAL calendar day, in both directions
  //    across the boundary.
  // -------------------------------------------------------------------------
  console.log('\n1. the dot lands on the local calendar day');
  for (const c of CASES) {
    if (!zoneGuard(c.tz, c.instantMs, c.offsetMin, c.label)) continue;

    const r = await renderWith(c.tz, new Date(c.month.getTime()), [serverRow(c.instantMs)]);
    ok(r.error === null, `renderCalendar ran without throwing -- ${c.tz}`,
      r.error && r.error.message);

    const days = dottedDays(r.html);
    eq(days.length, 1,
      `exactly one day is dotted -- ${c.tz}, ${c.note}`);
    eq(days[0], c.expectDay,
      `the dot is on the ${c.expectDay}th, the day the composer shows -- ${c.tz}`);
    if (c.utcDay !== null && c.utcDay !== c.expectDay) {
      ok(!days.includes(c.utcDay),
        `the dot is NOT on the ${c.utcDay}th, the UTC day -- ${c.tz}`,
        'the dots are keyed by the UTC day while the grid is keyed by the local day');
    }
  }

  // -------------------------------------------------------------------------
  // 2. The window the dots are read into is still the LOCAL one. This is
  //    #222's fix; it is re-measured here rather than assumed, because the
  //    dot fix lives three lines away from it and a regression there would
  //    silently shrink the set of posts the dots can be drawn from.
  // -------------------------------------------------------------------------
  console.log('\n2. the request window stays local (the #222 fix, measured)');
  {
    const tz = 'Europe/Amsterdam';
    if (zoneGuard(tz, Date.UTC(2026, 8, 17, 23, 0), -120, 'for the window')) {
      const r = await renderWith(tz, new Date(2026, 8, 15), []);
      const url = r.requested[0] || '';
      ok(/start=2026-08-30&end=2026-09-30$/.test(url),
        'the calendar is requested for the local window of September 2026',
        `got ${JSON.stringify(url)} -- a UTC-rendered window would ask for 2026-08-29/2026-09-29`);
      eq(r.monthLabel.textContent, 'September 2026', 'the month label agrees with the window');
    }
  }

  // -------------------------------------------------------------------------
  // 3. Rows the server returns that carry no instant must not dot anything,
  //    and must not crash the render. GET /api/calendar filters on
  //    COALESCE(scheduled_at, created_at), so drafts with a NULL scheduled_at
  //    DO come back in the payload. Before the fix they keyed the empty
  //    string, which is harmless; an unguarded new Date(null) would key
  //    "1970-01-01" and an unguarded new Date(undefined) would key
  //    "NaN-NaN-NaN". Neither may appear.
  // -------------------------------------------------------------------------
  console.log('\n3. rows with no instant are skipped, not mis-keyed');
  {
    const tz = 'Europe/Amsterdam';
    if (zoneGuard(tz, Date.UTC(2026, 8, 17, 23, 0), -120, 'for the null rows')) {
      const r = await renderWith(tz, new Date(2026, 8, 15), [
        { id: 1, status: 'draft', scheduled_at: null },
        { id: 2, status: 'draft' },
        { id: 3, status: 'draft', scheduled_at: '' },
        { id: 4, status: 'scheduled', scheduled_at: serverRow(Date.UTC(2026, 8, 17, 23, 0)).scheduled_at },
      ]);
      ok(r.error === null, 'renderCalendar survives rows with a null scheduled_at',
        r.error && r.error.message);
      eq(dottedDays(r.html).join(','), '18',
        'only the row that carries an instant is dotted');
      ok(!/NaN/.test(r.html || ''), 'no NaN key reaches the grid');
    }
  }

  // -------------------------------------------------------------------------
  // 4. End to end against the COMPOSER, not against a hand-written instant.
  //    getScheduledAt is the function that produces what the server stores, so
  //    running it and feeding its output straight back through the calendar
  //    proves the write path and the read path share one notion of a day.
  //    Each half could be self-consistently wrong; this is the assertion that
  //    they cannot be wrong in the same direction and still pass.
  // -------------------------------------------------------------------------
  console.log('\n4. composer and calendar agree end to end');
  for (const c of [
    { tz: 'Europe/Amsterdam', offsetMin: -120, date: '2026-09-18', time: '01:00', day: 18 },
    { tz: 'America/New_York', offsetMin: 240, date: '2026-09-17', time: '22:00', day: 17 },
  ]) {
    if (!zoneGuard(c.tz, Date.UTC(2026, 8, 18, 2, 0), c.offsetMin, 'end to end')) continue;

    siteTime.configure({ siteTimeZone: c.tz, siteTimeFormat: '24' });
    const box = { schedDate: { value: c.date }, schedTime: { value: c.time }, Number, String, Date,
      window: { SNFXTime: siteTime } };
    vm.createContext(box);
    vm.runInContext([PAD_SRC, TO_DATE_SRC, FIELDS_SRC, GET_SRC].join('\n\n'), box);
    const sent = vm.runInContext('getScheduledAt()', box);

    ok(/Z$/.test(String(sent)), `the composer sends a UTC instant -- ${c.tz}`,
      `got ${JSON.stringify(sent)}`);

    const r = await renderWith(c.tz, new Date(2026, 8, 15),
      [{ id: 1, status: 'scheduled', scheduled_at: sent }]);
    eq(dottedDays(r.html).join(','), String(c.day),
      `what the composer scheduled for ${c.date} ${c.time} is dotted on the ${c.day}th -- ${c.tz}`);
  }

  // -------------------------------------------------------------------------
  // 5. Source-level: the discarded pattern is GONE, and the fix uses the SAME
  //    notion of a day as the window three lines above it. A behavioural suite
  //    cannot see a second, different definition of "day" added to the same
  //    function -- which is the thing that produced this defect in the first
  //    place.
  // -------------------------------------------------------------------------
  console.log('\n5. one notion of a day in renderCalendar');
  process.env.TZ = ORIGINAL_TZ;

  // Judged against EXECUTABLE source only. #222 left a comment in this very
  // function explaining why toISOString() is wrong here, and a check that
  // cannot tell prose from code would read that explanation as the defect it
  // warns about -- red forever, for the wrong reason.
  const RENDER_CODE = RENDER_SRC.replace(/^\s*\/\/.*$/gm, '');
  ok(!/toISOString/.test(RENDER_CODE),
    'calendar day code never converts grid dates to UTC instants');

  ok(!/scheduled_at \|\| ''\)\.split\('T'\)\[0\]/.test(RENDER_CODE),
    'the dot key is no longer the UTC day sliced off the ISO string');
  ok(!/toISOString\(\)/.test(RENDER_CODE),
    'renderCalendar does not CALL toISOString for any day',
    'every day in this function is a LOCAL calendar day');

  const dotKey = /postDays\[([^\]]+)\]\s*=\s*true/.exec(RENDER_SRC);
  ok(dotKey !== null, 'the dot key expression was located');
  if (dotKey) {
    ok(/toDateFieldValue\(/.test(dotKey[1]),
      'the dot key is built with the site-time date helper',
      `key expression is ${JSON.stringify(dotKey[1].trim())} -- a second notion of ` +
      '"day" in this function is how the dots and the grid disagreed');
  }
  ok(/start\.getFullYear\(\)/.test(RENDER_SRC) && /end\.getFullYear\(\)/.test(RENDER_SRC),
    'grid window dates retain their calendar components instead of converting instants');
}

main().then(() => {
  process.env.TZ = ORIGINAL_TZ;
  console.log(`\npassed ${passed}   failed ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
}).catch((e) => {
  process.env.TZ = ORIGINAL_TZ;
  console.error('\n  suite crashed -- ' + (e && e.stack ? e.stack : e));
  console.log(`\npassed ${passed}   failed ${failed + 1}`);
  process.exit(1);
});
