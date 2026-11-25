// ---------------------------------------------------------------------------
// The social composer schedules posts ACROSS A TIMEZONE BOUNDARY, and this
// suite pins the boundary.
//
// What was measured, in production, with three independent instruments
// agreeing:
//
//   * the author (Europe/Amsterdam, CEST = UTC+2) typed 14:41
//   * Postgres `SHOW TimeZone` reported Etc/UTC
//   * social_posts.scheduled_at held 2026-09-17 14:42:00+00
//   * the BullMQ delayed-job score decoded to 14:42 UTC = 16:42 CEST
//
// The post fired two hours late. The container having no TZ (so Node resolves
// to UTC) is CORRECT and is not the defect -- servers should run UTC. The
// defect was entirely client-side, and it had three parts:
//
//   1. getScheduledAt() returned a BARE "YYYY-MM-DDTHH:mm" with no offset.
//      ECMA-262 parses a date-time form without a designator as local to
//      whoever reads it, and the reader that matters is the UTC server. The
//      author's local wall-clock time was therefore reinterpreted as UTC.
//
//   2. Loading a post for edit took the DATE from toISOString() (UTC) and the
//      TIME from toTimeString() (local) -- two zones in one form. Combined
//      with (1) this made the stored instant drift by one whole UTC offset on
//      EVERY edit-and-save cycle: 14:41 -> 16:41 -> 18:41 -> 20:41.
//
//   3. The quick-schedule buttons derived the date with toISOString() from a
//      LOCAL clock, so between midnight and the UTC offset "tomorrow"
//      resolved to today -- a whole day wrong, not merely hours.
//
// A fourth site was NOT a defect and must not be "fixed" into one:
// updateScheduleLabel() parsed the same bare string, but it runs in the
// BROWSER, where bare means local -- so the label always showed what the
// author meant. The label was right while the stored value was wrong. Section
// 5 asserts they now agree, and agree STRUCTURALLY (same constructor) rather
// than by luck.
//
// Why these checks are driven with an explicit process.env.TZ: a suite that
// runs only in the machine's own zone proves nothing on a UTC CI box, where
// every one of these bugs is invisible because the offset is zero. Each zone
// block therefore asserts its own offset took effect BEFORE judging anything,
// so a TZ that failed to apply fails loudly instead of passing vacuously. Two
// of the zones (Asia/Tokyo, Asia/Kolkata) observe no DST at all, so a fix that
// merely hard-codes summer time cannot hide here; Kolkata is +05:30, so a fix
// that assumes whole-hour offsets cannot hide either.
//
// Run: node tests/social-schedule-timezone.js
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

console.log('\nsocial composer: scheduling across a timezone boundary\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// Lift the real source. Nothing here is a reimplementation: if a function is
// renamed or reindented the lift fails loudly rather than leaving the
// assertions below testing a copy that no longer ships.
// ---------------------------------------------------------------------------
function lift(re, label) {
  const hit = re.exec(APP_JS);
  ok(hit !== null, `${label} was lifted out of app.js`,
    'renamed or reindented -- the assertions that use it would be vacuous');
  return hit ? hit[0] : null;
}

const PAD_SRC = lift(/^    function pad2\(n\) \{.*\}$/m, 'pad2');
const TO_DATE_SRC = lift(/^    function toDateFieldValue\(d\) \{[^]*?^    \}$/m, 'toDateFieldValue');
const TO_TIME_SRC = lift(/^    function toTimeFieldValue\(d\) \{[^]*?^    \}$/m, 'toTimeFieldValue');
const FIELDS_SRC = lift(/^    function scheduleFieldsToDate\(dateStr, timeStr\) \{[^]*?^    \}$/m, 'scheduleFieldsToDate');
const GET_SRC = lift(/^    function getScheduledAt\(\) \{[^]*?^    \}$/m, 'getScheduledAt');
const LABEL_SRC = lift(/^    function updateScheduleLabel\(\) \{[^]*?^    \}$/m, 'updateScheduleLabel');
const LOAD_SRC = lift(/^      if \(post\.scheduled_at\) \{[^]*?^      \}$/m, 'the scheduled_at load block of setComposerFromPost');
const QUICK_SRC = lift(/^    document\.querySelectorAll\('\.social-quick-btn'\)\.forEach\(function\(btn\) \{[^]*?^    \}\);$/m, 'the quick-schedule button handler');

const READY = PAD_SRC && TO_DATE_SRC && TO_TIME_SRC && FIELDS_SRC && GET_SRC &&
  LABEL_SRC && LOAD_SRC && QUICK_SRC;

// ---------------------------------------------------------------------------
// The server, modelled exactly as deployed: Node with no TZ (so UTC) writing
// into a Postgres whose TimeZone is Etc/UTC.
//
// This is the piece that makes the defect visible from a test. A value that
// carries an offset means the same instant to everyone. A BARE value does not:
// the UTC server reads the author's wall-clock digits as UTC. Modelling that
// asymmetry honestly is the whole point -- if this helper just called
// Date.parse() under the test's own TZ, the bug would vanish and the suite
// would pass against the broken code.
// ---------------------------------------------------------------------------
const CARRIES_OFFSET = /(?:Z|[+-]\d{2}:\d{2})$/;

function serverInstantMs(sent) {
  if (sent === null || sent === undefined) return null;
  if (CARRIES_OFFSET.test(sent)) return Date.parse(sent);
  return Date.parse(sent + 'Z'); // a bare datetime, read by a UTC server
}
function serverStore(sent) {
  const ms = serverInstantMs(sent);
  return ms === null || Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

// A Date whose no-argument form is frozen, so the midnight edge case is
// reproducible rather than dependent on when the suite happens to run.
function frozenDate(nowMs) {
  function FakeDate(...args) {
    return args.length === 0 ? new Date(nowMs) : new Date(...args);
  }
  FakeDate.prototype = Date.prototype;
  FakeDate.now = () => nowMs;
  FakeDate.UTC = Date.UTC;
  FakeDate.parse = Date.parse;
  return FakeDate;
}

// A DOM only as large as the lifted code touches.
function makeForm(tz, opts) {
  opts = opts || {};
  process.env.TZ = tz; // set before any Date work in the context
  siteTime.configure({ siteTimeZone: tz, siteTimeFormat: '24' });

  const schedDate = { value: opts.date || '' };
  const schedTime = { value: opts.time === undefined ? '09:00' : opts.time };
  const schedLabel = { textContent: '' };
  const noop = () => {};
  const schedToggle = { classList: { add: noop, remove: noop, toggle: noop } };
  const handlers = [];

  const sandbox = {
    console, Number, String, JSON, Intl,
    window: { SNFXTime: siteTime },
    schedDate, schedTime, schedLabel, schedToggle,
    document: {
      querySelectorAll: () => [{
        dataset: { offset: String(opts.offset === undefined ? 1 : opts.offset) },
        addEventListener: (ev, fn) => { if (ev === 'click') handlers.push(fn); },
      }],
    },
  };
  if (opts.nowMs !== undefined) sandbox.Date = frozenDate(opts.nowMs);

  vm.createContext(sandbox);
  const bundle = [
    PAD_SRC, TO_DATE_SRC, TO_TIME_SRC, FIELDS_SRC, GET_SRC, LABEL_SRC,
    'function loadIntoForm(post) {\n' + LOAD_SRC + '\n}',
    QUICK_SRC,
  ].filter(Boolean).join('\n\n');

  let error = null;
  try { vm.runInContext(bundle, sandbox); } catch (e) { error = e; }
  return { sandbox, schedDate, schedTime, schedLabel, handlers, error };
}

// Asserts the requested zone really took effect. Without this a TZ that failed
// to apply would make every offset assertion below quietly agree with UTC.
function zoneGuard(tz, sampleUtcMs, expectedOffsetMin, label) {
  process.env.TZ = tz;
  const actual = new Date(sampleUtcMs).getTimezoneOffset();
  ok(actual === expectedOffsetMin, `TZ ${tz} is in effect ${label} (offset guard)`,
    `getTimezoneOffset() returned ${actual}, expected ${expectedOffsetMin} -- ` +
    'the zone did not apply, so the assertions in this block would prove nothing');
}

if (READY) {
  // -------------------------------------------------------------------------
  // 1. The primary defect. What is SENT for a given local wall-clock input
  //    must be the correct INSTANT, and must say so unambiguously.
  //
  //    Pre-fix this returned "2026-09-17T14:41", which the UTC server read as
  //    14:41Z -- two hours late, exactly as measured in production.
  // -------------------------------------------------------------------------
  const INSTANT_CASES = [
    {
      tz: 'Europe/Amsterdam', date: '2026-09-17', time: '14:41',
      expect: '2026-09-17T12:41:00.000Z', offsetMin: -120,
      label: 'CEST +02:00 (the measured case)',
    },
    {
      tz: 'Europe/Amsterdam', date: '2026-01-15', time: '14:41',
      expect: '2026-01-15T13:41:00.000Z', offsetMin: -60,
      label: 'CET +01:00 (winter, so the fix is not hard-coded to summer time)',
    },
    {
      tz: 'Asia/Tokyo', date: '2026-09-17', time: '14:41',
      expect: '2026-09-17T05:41:00.000Z', offsetMin: -540,
      label: 'JST +09:00 (a zone with no DST at all)',
    },
    {
      tz: 'Asia/Kolkata', date: '2026-09-17', time: '14:41',
      expect: '2026-09-17T09:11:00.000Z', offsetMin: -330,
      label: 'IST +05:30 (no DST, and a half-hour offset)',
    },
    {
      tz: 'America/Los_Angeles', date: '2026-09-17', time: '14:41',
      expect: '2026-09-17T21:41:00.000Z', offsetMin: 420,
      label: 'PDT -07:00 (behind UTC, so the sign cannot be assumed)',
    },
  ];

  for (const c of INSTANT_CASES) {
    zoneGuard(c.tz, Date.parse(c.expect), c.offsetMin, `for ${c.label}`);
    const f = makeForm(c.tz, { date: c.date, time: c.time });
    ok(!f.error, `the composer scheduling code evaluates under ${c.tz}`,
      f.error ? String(f.error && f.error.message) : undefined);
    if (f.error) continue;

    const sent = f.sandbox.getScheduledAt();

    ok(CARRIES_OFFSET.test(String(sent)),
      `the value SENT carries an explicit UTC offset -- ${c.label}`,
      `got ${JSON.stringify(sent)}; a bare datetime means whatever the reader's ` +
      'zone happens to be, and the reader is a UTC server');

    eq(serverStore(sent), c.expect,
      `the value SENT is the correct INSTANT as the UTC server stores it -- ${c.label}`);

    // Zone-independence: the same string must mean the same instant no matter
    // who parses it. This is the property a bare datetime lacks.
    const here = Date.parse(sent);
    process.env.TZ = 'Pacific/Kiritimati'; // +14:00, the furthest zone there is
    const elsewhere = Date.parse(sent);
    process.env.TZ = c.tz;
    ok(here === elsewhere && here === Date.parse(c.expect),
      `the value SENT denotes the same instant when parsed in ANY zone -- ${c.label}`,
      `parsed ${here} locally and ${elsewhere} at +14:00`);
  }

  // -------------------------------------------------------------------------
  // 2. The compounding defect, and the one that actually corrupted data: an
  //    edit-and-save ROUND TRIP must be IDEMPOTENT.
  //
  //    Load a stored instant into the form, save it without touching it, and
  //    the stored instant must come back BYTE-IDENTICAL. Pre-fix it drifted by
  //    one UTC offset per cycle, because the date came from UTC and the time
  //    came from local. Four cycles are run because a single cycle cannot
  //    distinguish "stable" from "drifting slowly".
  // -------------------------------------------------------------------------
  const ROUND_TRIPS = [
    { tz: 'Europe/Amsterdam', stored: '2026-09-17T12:41:00.000Z', offsetMin: -120,
      label: 'Europe/Amsterdam, summer (the measured case: 14:41 local)' },
    { tz: 'Europe/Amsterdam', stored: '2026-01-15T13:41:00.000Z', offsetMin: -60,
      label: 'Europe/Amsterdam, winter' },
    { tz: 'Asia/Kolkata', stored: '2026-09-17T09:11:00.000Z', offsetMin: -330,
      label: 'Asia/Kolkata, half-hour offset, no DST' },
    { tz: 'America/Los_Angeles', stored: '2026-09-17T21:41:00.000Z', offsetMin: 420,
      label: 'America/Los_Angeles, behind UTC' },
  ];

  for (const rt of ROUND_TRIPS) {
    zoneGuard(rt.tz, Date.parse(rt.stored), rt.offsetMin, `for the round trip in ${rt.label}`);
    let stored = rt.stored;
    let evalFailed = false;
    const trail = [];
    for (let cycle = 1; cycle <= 4; cycle++) {
      const f = makeForm(rt.tz);
      if (f.error) { ok(false, `round trip cycle ${cycle} evaluates -- ${rt.label}`, String(f.error.message)); evalFailed = true; break; }
      f.sandbox.loadIntoForm({ scheduled_at: stored });
      const shown = f.schedDate.value + ' ' + f.schedTime.value;
      const sent = f.sandbox.getScheduledAt();
      const next = serverStore(sent);
      trail.push(`cycle${cycle}: form showed ${shown} -> stored ${next}`);
      ok(next === rt.stored,
        `edit/save round trip is IDEMPOTENT, cycle ${cycle} -- ${rt.label}`,
        `started at ${JSON.stringify(rt.stored)}, after ${cycle} save cycle(s) it is ` +
        `${JSON.stringify(next)}\n      ` + trail.join('\n      ') + '\n      ' +
        'a post that moves one UTC offset further out on every edit is the ' +
        'measured defect: 14:41 -> 16:41 -> 18:41 -> 20:41');
      // Deliberately NOT breaking on failure: feeding the drifted value back in
      // is what exposes drift-per-cycle rather than a single wrong answer.
      stored = next;
    }
    if (!evalFailed) {
      ok(stored === rt.stored,
        `the stored instant is byte-identical after four cycles -- ${rt.label}`,
        `ended at ${JSON.stringify(stored)} instead of ${JSON.stringify(rt.stored)}`);
    }
  }

  // The form itself must show the author's own wall clock, both fields from
  // the same zone. This is the mixed-source defect stated directly.
  {
    zoneGuard('Europe/Amsterdam', Date.parse('2026-09-17T12:41:00.000Z'), -120, 'for the form-field check');
    const f = makeForm('Europe/Amsterdam');
    if (!f.error) {
      f.sandbox.loadIntoForm({ scheduled_at: '2026-09-17T12:41:00.000Z' });
      eq(f.schedDate.value, '2026-09-17', 'the loaded DATE field is the local calendar day');
      eq(f.schedTime.value, '14:41', 'the loaded TIME field is the local wall clock');
    }

    // The edge that proves both fields share a source: an instant that falls on
    // a DIFFERENT calendar day in UTC than it does locally. Pre-fix the date
    // came from UTC and the time from local, so the form read 2026-09-17 01:30
    // -- a day early, with the right time. That is not a rounding error, it is
    // two clocks in one form.
    const f2 = makeForm('Europe/Amsterdam');
    if (!f2.error) {
      f2.sandbox.loadIntoForm({ scheduled_at: '2026-09-17T23:30:00.000Z' });
      eq(f2.schedDate.value, '2026-09-18',
        'an instant whose UTC day differs from its LOCAL day loads the LOCAL day');
      eq(f2.schedTime.value, '01:30',
        'and the matching local time, from the same clock as the date');
    }
  }

  // -------------------------------------------------------------------------
  // 3. The latent defect: the quick-schedule buttons, at the midnight edge.
  //
  //    "Tomorrow" is a LOCAL calendar day. Between 00:00 and the UTC offset,
  //    toISOString() is still reporting yesterday, so "tomorrow" resolved to
  //    today -- the post went out a day early and nothing looked wrong.
  // -------------------------------------------------------------------------
  {
    // 2026-09-17T22:30:00Z is 2026-09-18 00:30 in Amsterdam: half an hour past
    // local midnight, and still "yesterday" in UTC. The whole defect lives in
    // that gap.
    const NOW = Date.parse('2026-09-17T22:30:00.000Z');
    zoneGuard('Europe/Amsterdam', NOW, -120, 'for the midnight edge case');

    const cases = [
      { offset: 1, expect: '2026-09-19', name: '"tomorrow"' },
      { offset: 2, expect: '2026-09-20', name: '"in two days"' },
      { offset: 7, expect: '2026-09-25', name: '"next week"' },
    ];
    for (const c of cases) {
      const f = makeForm('Europe/Amsterdam', { nowMs: NOW, offset: c.offset });
      if (f.error) { ok(false, `quick-schedule ${c.name} evaluates`, String(f.error.message)); continue; }
      ok(f.handlers.length === 1, `the quick-schedule ${c.name} handler was bound`,
        `found ${f.handlers.length} click handlers -- the assertion below would be vacuous`);
      f.handlers[0]();
      eq(f.schedDate.value, c.expect,
        `quick-schedule ${c.name} is the LOCAL calendar day at 00:30 local (midnight edge)`);
    }

    // The same buttons must still be right away from the edge, so the fix is
    // not merely trading one broken hour for another.
    const NOON = Date.parse('2026-09-17T10:00:00.000Z'); // 12:00 Amsterdam
    const fNoon = makeForm('Europe/Amsterdam', { nowMs: NOON, offset: 1 });
    if (!fNoon.error) {
      fNoon.handlers[0]();
      eq(fNoon.schedDate.value, '2026-09-18',
        'quick-schedule "tomorrow" is still correct at midday (control)');
    }

    // And the other side of UTC: a zone BEHIND UTC breaks at the opposite end
    // of the day, where toISOString() reports tomorrow rather than yesterday.
    const LA_NOW = Date.parse('2026-09-18T04:00:00.000Z'); // 21:00 on the 17th in LA
    zoneGuard('America/Los_Angeles', LA_NOW, 420, 'for the late-evening edge');
    const fLA = makeForm('America/Los_Angeles', { nowMs: LA_NOW, offset: 1 });
    if (!fLA.error) {
      fLA.handlers[0]();
      eq(fLA.schedDate.value, '2026-09-18',
        'quick-schedule "tomorrow" is the LOCAL day at 21:00 in a zone behind UTC');
    }

    // Offset 0 means "publish now" and must clear the field, not schedule
    // anything. Negative control: without this the assertions above could be
    // satisfied by a handler that always writes a date.
    const fNow = makeForm('Europe/Amsterdam', { nowMs: NOW, offset: 0 });
    if (!fNow.error) {
      fNow.handlers[0]();
      eq(fNow.schedDate.value, '', 'quick-schedule "now" clears the date (negative control)');
    }
  }

  // -------------------------------------------------------------------------
  // 4. The site that was NOT broken, and must not become broken.
  //
  //    updateScheduleLabel() renders in the browser, where a bare datetime is
  //    local -- so the label always showed what the author intended, while the
  //    value being sent did not. They agreed with the author's intent and
  //    disagreed with each other.
  //
  //    Now they must agree with each other AND with the author, and for the
  //    same reason: both derive from scheduleFieldsToDate. Asserted
  //    behaviourally (same instant) and structurally (same constructor), since
  //    a behavioural check alone would not notice the two drifting apart again
  //    via some new helper.
  // -------------------------------------------------------------------------
  {
    const LABEL_CASES = [
      { tz: 'Europe/Amsterdam', date: '2026-09-17', time: '14:41', offsetMin: -120, sample: '2026-09-17T12:41:00.000Z' },
      { tz: 'Europe/Amsterdam', date: '2026-01-15', time: '14:41', offsetMin: -60, sample: '2026-01-15T13:41:00.000Z' },
      { tz: 'Asia/Kolkata', date: '2026-09-17', time: '00:15', offsetMin: -330, sample: '2026-09-16T18:45:00.000Z' },
      { tz: 'America/Los_Angeles', date: '2026-09-17', time: '23:50', offsetMin: 420, sample: '2026-09-18T06:50:00.000Z' },
    ];

    for (const c of LABEL_CASES) {
      zoneGuard(c.tz, Date.parse(c.sample), c.offsetMin, `for the label check in ${c.tz}`);
      const f = makeForm(c.tz, { date: c.date, time: c.time });
      if (f.error) { ok(false, `the label code evaluates under ${c.tz}`, String(f.error.message)); continue; }

      f.sandbox.updateScheduleLabel();
      const label = f.schedLabel.textContent;
      const sent = f.sandbox.getScheduledAt();
      const instant = new Date(serverInstantMs(sent));

      // What the label SHOULD read if it denotes the very instant being sent,
      // rendered in the author's own zone.
      const expectedLabel =
        instant.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) +
        ' at ' + f.sandbox.toTimeFieldValue(instant) + ' (' + siteTime.preferences.siteTimeZone + ')';

      eq(label, expectedLabel,
        `the LABEL and the transmitted value denote the SAME instant -- ${c.tz} ${c.date} ${c.time}`);

      // ...and that instant is the one the author actually typed, so the two
      // agreeing is not two things being wrong together.
      eq(f.sandbox.toTimeFieldValue(instant), c.time,
        `and that instant is the wall-clock time the author typed -- ${c.tz} ${c.date} ${c.time}`);
      eq(f.sandbox.toDateFieldValue(instant), c.date,
        `and the calendar day the author chose -- ${c.tz} ${c.date} ${c.time}`);
    }

    ok(/var d = scheduleFieldsToDate\(schedDate\.value, schedTime\.value\);/.test(LABEL_SRC),
      'the label builds its Date with scheduleFieldsToDate, the same constructor as getScheduledAt',
      'if the label goes back to parsing a bare string it will agree with the author by ' +
      'luck again rather than by construction');
  }

  // -------------------------------------------------------------------------
  // 5. Source-level: the discarded patterns are GONE from the scheduling
  //    code, not merely bypassed. A behavioural suite cannot see a second copy
  //    of the old pattern added somewhere adjacent.
  // -------------------------------------------------------------------------
  ok(!/return schedDate\.value \+ 'T' \+/.test(GET_SRC),
    'getScheduledAt no longer returns a bare, offset-free datetime');
  ok(/toISOString\(\)/.test(GET_SRC),
    'getScheduledAt sends an ISO instant',
    'the transmitted value must be unambiguous to a UTC reader');
  ok(!/toISOString\(\)\.split\('T'\)\[0\]/.test(LOAD_SRC),
    'the edit-load block no longer takes the date from the UTC day');
  ok(!/toTimeString\(\)/.test(LOAD_SRC),
    'the edit-load block no longer mixes toTimeString with a UTC date');
  ok(!/toISOString\(\)\.split\('T'\)\[0\]/.test(QUICK_SRC),
    'the quick-schedule buttons no longer take a UTC day from a local clock');

  // The calendar range is built from LOCAL components too, so it must be read
  // with the local calendar day. Same mixed-source family as defect 3.
  const CAL_SRC = /function renderCalendar\(\) \{[^]*?^    \}$/m.exec(APP_JS);
  ok(CAL_SRC !== null, 'renderCalendar was lifted out of app.js');
  if (CAL_SRC) {
    ok(!/var startStr = start\.toISOString\(\)/.test(CAL_SRC[0]),
      'the calendar range start is a LOCAL calendar day, not a UTC one',
      'start is built with new Date(year, month, ...) -- local components -- so reading ' +
      'it back through toISOString() shifts the window a day for any zone ahead of UTC');
    ok(!/var endStr = end\.toISOString\(\)/.test(CAL_SRC[0]),
      'the calendar range end is a LOCAL calendar day, not a UTC one');
  }
  const ampm = makeForm('Europe/Amsterdam', { date: '2026-09-17', time: '2:41 PM' });
  siteTime.configure({ siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: '12' });
  eq(ampm.sandbox.getScheduledAt(), '2026-09-17T12:41:00.000Z',
    'AM/PM composer input saves the site-zone instant');
  ampm.sandbox.loadIntoForm({ scheduled_at: '2026-09-17T22:00:00.000Z' });
  eq(ampm.schedTime.value, '12:00 AM', 'editing midnight displays AM rather than a 24-hour value');
  eq(ampm.sandbox.getScheduledAt(), '2026-09-17T22:00:00.000Z',
    'AM/PM midnight roundtrips without drifting');
  siteTime.configure({});
}

console.log(`\npassed ${passed}   failed ${failed}`);
process.exit(failed === 0 ? 0 : 1);
