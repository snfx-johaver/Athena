'use strict';

// The site-telemetry panel, and the broadened activity rail: the same
// commitment as tests/frost-activity-honesty.js and
// tests/frost-error-honesty.js, applied to the two surfaces added for the
// Clock/Site/Activity work. Written to the same standard those two files
// set, not a new one:
//
//   - extract the REAL function from the shipped source by brace-matching,
//     never re-type a copy of the logic, so a future edit to the real
//     function is what this test exercises;
//   - run it against a mocked fetch for both the success and the failure
//     path, and assert on the DOM-level result (what a row's `.set()` was
//     called with), not on "the promise resolved";
//   - include a MUST-FAIL CONTROL for every property asserted, so a reader
//     can see the check is not vacuously green.
//
// The property under test, stated once: a row must show a value it
// measured, or say plainly that it did not measure one. It must never show
// a zero, a dash, or a stale-looking number standing in for "no data" --
// that reads as a real measurement to the one person who will act on it.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const frostSrc = fs.readFileSync(path.join(ROOT, 'public/js/frost/Frost.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public/ui/styles/frost-command-center.css'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const voiceSrc = fs.readFileSync(path.join(ROOT, 'public/js/frost/VoiceController.js'), 'utf8');

let checks = 0;
function check(label, fn) {
  fn();
  checks++;
  console.log('  ok  ' + label);
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

// Slice a named function out of a source file by brace matching. Mirrors
// tests/frost-error-honesty.js's `extract`: if the function is renamed or
// removed this returns null and the suite fails loudly instead of quietly
// testing an empty string.
function extract(src, fnName) {
  const start = src.indexOf(`function ${fnName}(`);
  if (start === -1) return null;
  let depth = 0;
  let seenBrace = false;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') { depth++; seenBrace = true; }
    else if (src[i] === '}') {
      depth--;
      if (seenBrace && depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

const frostCode = stripComments(frostSrc);
const serverCode = stripComments(serverSrc);
const voiceCode = stripComments(voiceSrc);

console.log('\nfrost-telemetry-honesty');
console.log('  --- control: the extractor finds real code, not nothing ---');

check('CONTROL: stripping comments left Frost.js intact', function () {
  assert.ok(
    frostCode.includes('refreshSiteTelemetry') && frostCode.length > 5000,
    `stripped source is ${frostCode.length} bytes -- an over-eager strip would ` +
    'make every extraction below run against nothing'
  );
});

check('the Clock panel renders a real analogue face beside the digital rows', function () {
  assert.ok(frostCode.includes("clockLayout.className = 'frost-cc-clock-layout'"));
  assert.ok(frostCode.includes("analogClock.className = 'frost-cc-analog-clock'"));
  assert.ok(frostCode.includes('analogClock.append(hourHand, minuteHand, secondHand, clockPin)'));
  assert.ok(frostCode.includes('clockLayout.appendChild(clockKv)'));
});

check('renderClock drives all three hands from the same Date as the digital time', function () {
  const clockSrc = extract(frostCode, 'renderClock');
  assert.ok(clockSrc, 'renderClock not found');
  assert.ok(/hourHand\.style\.transform/.test(clockSrc));
  assert.ok(/minuteHand\.style\.transform/.test(clockSrc));
  assert.ok(/secondHand\.style\.transform/.test(clockSrc));
  assert.strictEqual((clockSrc.match(/new Date\(\)/g) || []).length, 1,
    'analogue and digital clocks must not read different Date instances');
});

const refreshSrc = extract(frostCode, 'refreshSiteTelemetry');
const formatUptimeSrc = extract(frostCode, 'formatUptime');

check('refreshSiteTelemetry and formatUptime were found in the shipped source', function () {
  assert.ok(refreshSrc, 'refreshSiteTelemetry not found; extractor is broken or the function was renamed');
  assert.ok(formatUptimeSrc, 'formatUptime not found; extractor is broken or the function was renamed');
});

// --- build a runnable copy of the real function against a mocked fetch -----
//
// refreshSiteTelemetry closes over `surfaceEls` and `fetchWithDeadline` from
// Frost.js's module scope, and calls the real `formatUptime` as a sibling
// top-level function. Rather than re-implement any of this (which would test
// a copy, not the shipped code), both are compiled together with
// `surfaceEls`/`fetchWithDeadline` as free parameters -- the same technique
// frost-error-honesty.js uses to make describeProbeFailure/chatFailureMessage
// runnable in isolation.
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function makeRefresh(surfaceEls, fetchImpl) {
  // refreshSiteTelemetry is declared `async function`; `new Function` cannot
  // parse a body containing `await`, so this must be built via the
  // AsyncFunction constructor instead. Wrapping it to `return` the function
  // (rather than making the whole thing the async body) keeps the extracted
  // source byte-for-byte what shipped, with only the two free names bound.
  const factory = new AsyncFunction(
    'surfaceEls', 'fetchWithDeadline',
    `${formatUptimeSrc}\nasync ${refreshSrc}\nreturn refreshSiteTelemetry();`
  );
  return () => factory(surfaceEls, fetchImpl);
}

function makeRows() {
  const state = {};
  function makeRow(key) {
    state[key] = { text: undefined, bad: undefined, calls: 0 };
    return {
      set(text, bad) {
        state[key].text = text;
        state[key].bad = Boolean(bad);
        state[key].calls++;
      },
    };
  }
  return {
    version: makeRow('version'),
    node: makeRow('node'),
    uptime: makeRow('uptime'),
    db: makeRow('db'),
    __state: state,
  };
}

async function run() {
  console.log('  --- the panel renders real values after a real fetch ---');

  const rowsSuccess = makeRows();
  const okFetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        uptime: 12345,
        version: '5.8.7',
        node: 'v20.11.0',
        platform: 'linux',
        arch: 'x64',
        db: { connected: true },
      };
    },
  });
  const refreshOk = makeRefresh({ siteRows: rowsSuccess }, okFetch);
  await refreshOk();

  check('a successful fetch renders the real version string', function () {
    assert.strictEqual(rowsSuccess.__state.version.text, '5.8.7');
  });
  check('a successful fetch renders the real node version', function () {
    assert.strictEqual(rowsSuccess.__state.node.text, 'v20.11.0');
  });
  check('a successful fetch renders a computed, non-empty uptime', function () {
    assert.ok(
      typeof rowsSuccess.__state.uptime.text === 'string' && rowsSuccess.__state.uptime.text.length > 0,
      `uptime rendered as ${JSON.stringify(rowsSuccess.__state.uptime.text)}`
    );
    assert.notStrictEqual(rowsSuccess.__state.uptime.text, '0s', 'a 12345s uptime must not round to 0s');
  });
  check('a connected DB renders as connected, not flagged bad', function () {
    assert.strictEqual(rowsSuccess.__state.db.text, 'connected');
    assert.strictEqual(rowsSuccess.__state.db.bad, false);
  });

  console.log('  --- the panel is honest when the upstream is down ---');

  const rowsDown = makeRows();
  const deadFetch = async () => { throw new Error('fetch failed: ECONNREFUSED'); };
  const refreshDown = makeRefresh({ siteRows: rowsDown }, deadFetch);
  await refreshDown();

  check('MUST-FAIL CONTROL: an unreachable telemetry route does not render a version', function () {
    assert.strictEqual(
      rowsDown.__state.version.text, null,
      'a route that never answered must not leave a version string on screen -- ' +
      'this is the must-fail control: pointing the fetch at a route that cannot ' +
      'answer must drive the row to null, not to whatever the mock happened to return'
    );
  });
  check('an unreachable telemetry route renders no uptime, not a zero or a dash', function () {
    assert.strictEqual(rowsDown.__state.uptime.text, null);
    assert.notStrictEqual(rowsDown.__state.uptime.text, '0s');
    assert.notStrictEqual(rowsDown.__state.uptime.text, '-');
  });
  check('an unreachable telemetry route reports the database with no data, flagged bad', function () {
    assert.strictEqual(rowsDown.__state.db.text, 'no data');
    assert.strictEqual(rowsDown.__state.db.bad, true);
  });
  check('the down-state text never claims a measurement ("connected")', function () {
    assert.notStrictEqual(rowsDown.__state.db.text, 'connected');
  });

  // A 200 with an unexpected/empty body (the "both are 200" case the
  // reviewer named directly) must not be indistinguishable from a real
  // reading either -- a field that was never in the payload renders null,
  // it does not fall back to a fabricated default.
  console.log('  --- a 200 with no real data still renders nothing, not a fabricated default ---');

  const rowsEmpty = makeRows();
  const emptyOkFetch = async () => ({ ok: true, status: 200, async json() { return {}; } });
  const refreshEmpty = makeRefresh({ siteRows: rowsEmpty }, emptyOkFetch);
  await refreshEmpty();

  check('an empty 200 body renders no version rather than a fabricated one', function () {
    assert.strictEqual(rowsEmpty.__state.version.text, null);
  });
  check('an empty 200 body renders no uptime rather than "0s"', function () {
    assert.strictEqual(rowsEmpty.__state.uptime.text, null);
    assert.notStrictEqual(rowsEmpty.__state.uptime.text, '0s');
  });
  check('an empty 200 body reports the database as disconnected, not connected', function () {
    assert.strictEqual(rowsEmpty.__state.db.text, 'disconnected');
    assert.strictEqual(rowsEmpty.__state.db.bad, true);
  });

  console.log('  --- the server route reports only in-process facts, nothing invented ---');

  check('CONTROL: stripping comments left server.js intact', function () {
    assert.ok(
      serverCode.includes("app.get('/api/telemetry'") && serverCode.length > 50000,
      `stripped source is ${serverCode.length} bytes`
    );
  });

  const telemetryStart = serverCode.indexOf("app.get('/api/telemetry'");
  assert.ok(telemetryStart > -1, '/api/telemetry route not found; route was renamed or removed');
  const telemetryEnd = serverCode.indexOf('\n});', telemetryStart) + 4;
  const telemetryRoute = serverCode.slice(telemetryStart, telemetryEnd);

  check('MUST-FAIL CONTROL: the telemetry route names fields that do not exist', function () {
    // A field the app has never tracked anywhere. If this ever matches, the
    // route started fabricating a metric -- exactly what item 2's brief
    // forbids ("do not invent metrics").
    assert.ok(
      !/requestCount|hostname|cpuUsage|activeConnections/.test(telemetryRoute),
      'the route mentions a metric this app does not track in-process'
    );
  });
  check('the telemetry route\'s db.connected field is read from the real DAL flag', function () {
    assert.ok(
      /dal\.pgAvailable/.test(telemetryRoute),
      'db.connected must come from dal.pgAvailable (the DAL\'s own SELECT-1-derived ' +
      'flag), not a hardcoded true or a fresh unrelated probe'
    );
  });
  check('the telemetry route is public and unauthenticated like /api/health', function () {
    const healthStart = serverCode.indexOf("app.get('/api/health'");
    const healthEnd = serverCode.indexOf('\n});', healthStart) + 4;
    const healthRoute = serverCode.slice(healthStart, healthEnd);
    assert.ok(!/requireAuth|requireSession|checkAuth/.test(healthRoute) === !/requireAuth|requireSession|checkAuth/.test(telemetryRoute),
      'the two public status routes should have the same auth posture');
  });

  // Added with the Stack Pulse panel, which introduced the first route in this
  // app that reports host-level facts (os.loadavg()). That route is behind
  // requireAuth deliberately, for a reason distinct from the honesty rule this
  // file otherwise enforces:
  //
  //   honesty   -- do not report what you did not measure.
  //   disclosure -- do not publish facts about the HOST to anonymous callers.
  //
  // os.loadavg() satisfies honesty (it is a real kernel reading) and fails
  // disclosure (it describes the whole UNRAID box, every container and VM on
  // it, not this app). /api/telemetry is asserted public a few lines above, so
  // it is precisely the wrong place for such a value, and the pressure to
  // "just add it here, the panel already fetches this" is exactly how it would
  // arrive. This check is additive and weakens nothing above it.
  check('MUST-FAIL CONTROL: no host-level metric leaked onto the public telemetry route', function () {
    assert.ok(
      telemetryRoute.length > 100,
      `telemetry route slice is ${telemetryRoute.length} bytes -- too small to be asserting on anything`
    );
    assert.ok(
      !/loadavg|os\.cpus|totalmem|freemem|networkInterfaces/.test(telemetryRoute),
      'a host-level metric appeared on the public, unauthenticated telemetry route. ' +
      'Host load belongs on /api/frost/pulse, which requires auth for this reason'
    );
  });

  console.log('  --- the voice pipeline reports real tool activity honestly, same as app.js ---');

  check('CONTROL: stripping comments left VoiceController.js intact', function () {
    assert.ok(
      voiceCode.includes('recordVoiceActivity') && voiceCode.length > 5000,
      `stripped source is ${voiceCode.length} bytes`
    );
  });

  check('recordVoiceActivity passes through a rounded duration or null, never a guess', function () {
    assert.ok(
      /ms:\s*typeof ms === 'number' && isFinite\(ms\)\s*\?\s*Math\.round\(ms\)\s*:\s*null/.test(voiceCode),
      'recordVoiceActivity must mirror app.js\'s recordActivity: a real number or ' +
      'null, never a substituted zero standing in for "not measured"'
    );
  });
  check('transcription durations come from performance.now() around the real request', function () {
    assert.ok(
      /transcribeStarted\s*=\s*\(typeof performance/.test(voiceCode),
      'the transcribe duration is not taken from a clock reading before the fetch'
    );
  });
  check('voice-chat durations come from performance.now() around the real request', function () {
    assert.ok(
      /chatStarted\s*=\s*\(typeof performance/.test(voiceCode),
      'the voice-chat duration is not taken from a clock reading before the fetch'
    );
  });
  check('MUST-FAIL CONTROL: a failed transcription is still recorded, not silently dropped', function () {
    const failing = voiceCode.match(/recordVoiceActivity\([^;]*?,\s*false\s*\)/g) || [];
    assert.ok(
      failing.length >= 2,
      `found ${failing.length} failure records in VoiceController.js. Both the ` +
      'no-speech and hard-failure paths must record false, or a broken voice ' +
      'pipeline reports itself as simply quiet'
    );
  });

  console.log('  --- command-centre widget layout controls ---');

  check('every command-centre panel is registered as a movable widget', function () {
    for (const id of ['clock', 'weather', 'pulse', 'activity']) {
      assert.ok(
        new RegExp(`registerWidget\\([^,]+, '${id}',`).test(frostCode),
        `${id} is not registered with the shared widget manager`
      );
    }
  });
  check('widget headers use pointer dragging while compact controls expose minimize, resize and remove actions', function () {
    assert.ok(/heading\.draggable = false/.test(frostCode),
      'native HTML drag must remain disabled so it cannot compete with pointer dragging');
    assert.ok(/addEventListener\('pointerdown'/.test(frostCode)
      && /addEventListener\('pointermove'/.test(frostCode)
      && /addEventListener\('pointerup'/.test(frostCode)
      && /setPointerCapture\(event\.pointerId\)/.test(frostCode),
    'the widget manager does not implement the pointer drag lifecycle');
    assert.ok(!/surface\.addEventListener\('dragstart'/.test(frostCode),
      'the competing native drag lifecycle was reintroduced');
    assert.ok(/classList\.add\('is-widget-dragging'\)/.test(frostCode)
      && /classList\.remove\('is-widget-dragging'\)/.test(frostCode)
      && /\.frost-cc-surface\.is-widget-dragging \.frost-cc-rail:empty,\s*\.frost-cc-surface\.is-widget-dragging \.frost-cc-rail\.is-empty\s*\{[^}]*display:\s*flex/.test(css),
    'an empty rail is not exposed as a reversible drop target while dragging');
    assert.ok(/\['toggle', '−', 'Minimize widget'\][\s\S]*\['resize', '', 'Resize docked widget\. Drag or use arrow keys\.'\][\s\S]*\['remove', '×', 'Remove widget'\]/.test(frostCode)
      && /button\.dataset\.widgetAction = action/.test(frostCode)
      && /if \(action === 'resize'\) button\.appendChild\(resizeIcon\(widgetIcon\)\)/.test(frostCode),
    'the accessible minimize/resize/remove controls are missing');
    for (const action of ['up', 'down', 'left', 'right', 'move-up', 'move-down']) {
      assert.ok(!new RegExp(`dataset\\.widgetAction = '${action}'`).test(frostCode),
        `the obsolete ${action} button is still rendered`);
    }
    assert.ok(/createWidgetLayoutStore/.test(frostCode) && /layoutStore\.save/.test(frostCode),
      'widget layout is not persisted');
  });
  check('constrained desktop and mobile widths keep chat first with usable widget rails', function () {
    assert.ok(/@media \(max-width: 1120px\)[^]*?grid-template-columns:\s*1fr;[^]*?grid-template-rows:\s*calc\(var\(--frost-cc-viewport-height, 100dvh\) - var\(--frost-cc-nav-offset, 0px\) - 48px\)\s*max-content\s*max-content/.test(css),
      'the layout still compresses three tracks below their usable minimum width');
    assert.ok(/@media \(max-width: 560px\)[^]*?\.frost-cc-main\s*\{[^}]*height:\s*100%[^}]*min-height:\s*0/.test(css),
      'phone chat does not stay bounded to the visual viewport');
    assert.ok(!/@media \(max-width: 1120px\)[^]*?max-height:\s*34vh/.test(css),
      'mobile widget rails are still clipped');
    assert.ok(/@media \(max-width: 560px\)[^]*?\.frost-cc-rail\s*\{[^}]*display:\s*flex/.test(css),
      'mobile still removes the widgets instead of placing them below chat');
    assert.ok(/\.frost-cc-widget-heading\s*\{[^}]*cursor:\s*grab/.test(css),
      'the draggable header has no visual affordance');
    assert.ok(/@container \(max-width: 280px\)[^]*?\.frost-cc-widget \.frost-cc-widget-heading,[^]*?padding-right:\s*62px/.test(css)
      && !/@container \(max-width: 280px\)[^]*?\.frost-cc-widget > \.frost-cc-widget-controls\s*\{[^}]*position:\s*static/.test(css),
    'compact widget controls are not reserved at the top right');
    assert.ok(/\.frost-cc-active\.frost-cc-mode-command-center #nav\s*\{[^}]*z-index:\s*9002/.test(css),
      'the command-centre surface still intercepts the navigation controls');
  });
  check('Stack Pulse uses compact icon-labelled rows and restrained motion', function () {
    for (const label of ['⌁ Host load', '◌ Voice queue', '◇ Agents', '↔ Gateway']) {
      assert.ok(frostSrc.includes(`pulseRow('${label}')`), `missing compact pulse label ${label}`);
    }
    assert.ok(/\.frost-cc-pulse-section\s*\{[^}]*padding:\s*12px/.test(css),
      'Stack Pulse sections must retain compact spacing');
    assert.ok(!/\.frost-cc-pulse[^{}]*\.frost-cc-kv\s*\{[^}]*font-size:/.test(css),
      'Stack Pulse must use the shared widget typography rather than a private small-text scale');
    assert.ok(/translate3d\(-0\.8%/.test(css) && /translate3d\(1%/.test(css),
      'Stack Pulse animation is still using the previous large displacement');
  });

  console.log('\n  ' + checks + ' checks passed\n');
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
