'use strict';

// Stack Pulse: the same commitment as tests/frost-telemetry-honesty.js and
// tests/frost-activity-honesty.js, applied to the vitals panel. Written to the
// standard those files set, not a new one:
//
//   - extract the REAL function from the shipped source by brace-matching,
//     never re-type a copy of the logic;
//   - run it against a mocked fetch for the success, failure, unauthorised and
//     empty-200 paths, and assert on what a row's `.set()` actually received;
//   - include a MUST-FAIL CONTROL for every property asserted.
//
// The properties under test, stated once:
//
//   1. A vital shows a value it measured, or says plainly that it did not
//      measure one. Never a zero, a dash, or a flat line standing in for
//      "no data".
//   2. A MEASURED ZERO IS NOT AN ABSENCE. `queue.depth === 0` is a real
//      reading and must render as 0. This is the inverse of property 1 and it
//      is just as load-bearing: a panel that renders "no data" for an idle
//      queue is lying in the other direction.
//   3. An idle vital and a dead vital must never be the same picture. Both
//      draw zero marks, so absence is published separately via renderMarks'
//      `measured` flag -- if that flag is dropped, a dead feed becomes
//      pixel-identical to a quiet one.
//   4. No magnitude is ever rendered as a percentage or a proportion. The host
//      core count could not be established from inside the container, so there
//      is no denominator; inventing one would fabricate a scale on a real
//      number.
//   5. GPU does not exist here. Not as a key, not as a row, not as a stub.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const frostSrc = fs.readFileSync(path.join(ROOT, 'public/js/frost/Frost.js'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(ROOT, 'public/ui/styles/frost-command-center.css'), 'utf8');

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

// Mirrors tests/frost-telemetry-honesty.js's `extract`: returns null when the
// function is renamed or removed, so the suite fails loudly rather than
// quietly testing an empty string.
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

// Deliberately NOT stripComments(serverSrc).
//
// server.js line 609 contains a Content-Security-Policy string with the origin
// "https://*.google-analytics.com". The "/*" inside that string looks exactly
// like the start of a block comment to the naive stripper above, which then
// runs to the next "*/" and swallows 75,490 characters of real code -- the
// pulse route among them. The route is present in the file and absent from the
// stripped copy, so every regex below would have been asserting against a void
// and passing for it.
//
// This is the house rule in miniature: a zero from a broken pattern and a zero
// from a real absence are indistinguishable, so the search must be proven to
// have found something before its result is trusted. The fix is to slice the
// route out of the RAW source and strip comments only from that slice -- which
// is also more correct, because the route's own explanatory comment mentions
// GPU and nvidia-smi by name while explaining why neither is obtainable, and
// those words must not be mistaken for an implementation of them.
function sliceRoute(raw, decl) {
  const start = raw.indexOf(decl);
  if (start === -1) return null;
  const end = raw.indexOf('\n});', start);
  if (end === -1) return null;
  return raw.slice(start, end + 4);
}

console.log('\nfrost-pulse-honesty');
console.log('  --- control: the extractor finds real code, not nothing ---');

check('CONTROL: stripping comments left Frost.js intact', function () {
  assert.ok(
    frostCode.includes('refreshStackPulse') && frostCode.length > 5000,
    `stripped source is ${frostCode.length} bytes -- an over-eager strip would ` +
    'make every extraction below run against nothing'
  );
});

const pulseSrc = extract(frostCode, 'refreshStackPulse');

check('refreshStackPulse was found in the shipped source', function () {
  assert.ok(pulseSrc, 'refreshStackPulse not found; extractor is broken or the function was renamed');
  assert.ok(pulseSrc.length > 400, `extracted only ${pulseSrc ? pulseSrc.length : 0} bytes`);
});

check('each pulse section places its own checked status beside its title', function () {
  const start = frostSrc.indexOf('    const feedPanels = { site: sitePanel');
  const end = frostSrc.indexOf('    function recordPulseSample(', start);
  assert.ok(start > 0 && end > start);
  const titles = ['Site', 'Services', 'Live vitals'].map(textContent => ({ textContent }));
  const panels = titles.map(() => ({
    insertBefore(header, title) { this.header = header; this.before = title; },
  }));
  const document = { createElement: () => ({ append(...nodes) { this.children = nodes; } }) };
  const checked = new Function('document', 'sitePanel', 'svcPanel', 'vitalsPanel',
    'siteTitle', 'svcTitle', 'vitalsTitle', `${frostSrc.slice(start, end)} return feedChecked;`)(
    document, ...panels, ...titles);
  for (const [index, id] of ['site', 'services', 'vitals'].entries()) {
    assert.strictEqual(panels[index].before, titles[index]);
    assert.deepStrictEqual(panels[index].header.children, [titles[index], checked[id]]);
    assert.equal(checked[id].textContent, 'Awaiting reading');
  }
  assert.match(cssSrc, /\.frost-cc-pulse-section-header\s*\{[^}]*display:\s*flex/);
});

// --- build a runnable copy of the real function against a mocked fetch -----
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function makePulse(surfaceEls, fetchImpl) {
  const factory = new AsyncFunction(
    'surfaceEls', 'fetchWithDeadline',
    `async ${pulseSrc}\nreturn refreshStackPulse();`
  );
  return () => factory(surfaceEls, fetchImpl);
}

function makeSurface() {
  const state = { marks: [], samples: [], attached: 0, glitched: 0 };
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
    pulseRows: {
      load: makeRow('load'),
      queue: makeRow('queue'),
      agents: makeRow('agents'),
      gateway: makeRow('gateway'),
    },
    agentMarks: { __name: 'agents' },
    queueMarks: { __name: 'queue' },
    renderMarks(group, count, y, measured) {
      state.marks.push({ group: group.__name, count, y, measured });
    },
    attachPulse() { state.attached++; },
    pulseGlitch() { state.glitched++; },
    recordPulseSample(feed, measured) { state.samples.push({ feed, measured }); },
    __state: state,
  };
}

function marksFor(state, name) {
  return state.marks.filter((m) => m.group === name).pop();
}

const okBody = {
  load: { avg1: 1.42, avg5: 0.97, avg15: 0.63 },
  queue: { xtts: { depth: 2, maxDepth: 7 } },
  agents: {
    reachable: true,
    latencyMs: 12,
    agents: [
      { id: 'a', name: 'alpha', sessionCount: 3 },
      { id: 'b', name: 'beta', sessionCount: 0 },
    ],
  },
};

async function run() {
  console.log('  --- a real sample renders real, unscaled values ---');

  const ok = makeSurface();
  await makePulse(ok, async () => ({ ok: true, status: 200, async json() { return okBody; } }))();

  check('load renders all three raw averages, not one and not a rounded blend', function () {
    const t = ok.__state.load.text;
    assert.ok(t.includes('1.42'), `load rendered as ${JSON.stringify(t)}`);
    assert.ok(t.includes('0.97'), `load rendered as ${JSON.stringify(t)}`);
    assert.ok(t.includes('0.63'), `load rendered as ${JSON.stringify(t)}`);
    assert.strictEqual(ok.__state.load.bad, false);
  });

  check('MUST-FAIL CONTROL: load is never rendered as a percentage', function () {
    // The container cannot establish the host core count, so there is no
    // denominator. A "%" here would mean one was invented.
    assert.ok(
      !/%/.test(ok.__state.load.text),
      `load rendered "${ok.__state.load.text}" -- a percentage implies a denominator ` +
      'this code does not have and cannot obtain'
    );
  });

  check('queue renders depth and labels the high-water mark as "peak since restart"', function () {
    const t = ok.__state.queue.text;
    assert.ok(t.includes('2'), `queue rendered as ${JSON.stringify(t)}`);
    assert.ok(
      t.includes('peak since restart'),
      `queue rendered "${t}" -- a bare "peak" implies a recency an undecaying ` +
      'high-water mark does not have'
    );
  });

  check('agents renders one count per reported agent and reports session holders', function () {
    assert.ok(/2/.test(ok.__state.agents.text), `agents rendered as ${JSON.stringify(ok.__state.agents.text)}`);
    assert.strictEqual(ok.__state.agents.bad, false);
  });

  check('a reachable gateway reports its real latency', function () {
    assert.ok(/12/.test(ok.__state.gateway.text), `gateway rendered as ${JSON.stringify(ok.__state.gateway.text)}`);
    assert.strictEqual(ok.__state.gateway.bad, false);
  });
  check('the unified card marks successful vitals as measured', function () {
    assert.deepStrictEqual(ok.__state.samples, [{ feed: 'vitals', measured: true }]);
  });

  check('one mark is drawn per real thing, flagged as measured', function () {
    const q = marksFor(ok.__state, 'queue');
    const a = marksFor(ok.__state, 'agents');
    assert.strictEqual(q.count, 2, 'queue marks must equal queue depth');
    assert.strictEqual(q.measured, true);
    assert.strictEqual(a.count, 2, 'agent marks must equal the number of agents reported');
    assert.strictEqual(a.measured, true);
  });

  check('a sample carrying real readings attaches the panel and fires exactly one glitch', function () {
    assert.strictEqual(ok.__state.attached, 1);
    assert.strictEqual(ok.__state.glitched, 1, 'the glitch is one-shot per sample, not a loop');
  });

  console.log('  --- a measured zero is a reading, not an absence ---');

  const idle = makeSurface();
  await makePulse(idle, async () => ({
    ok: true,
    status: 200,
    async json() {
      return Object.assign({}, okBody, { queue: { xtts: { depth: 0, maxDepth: 0 } } });
    },
  }))();

  check('MUST-FAIL CONTROL: an idle queue renders 0, never "no data"', function () {
    assert.notStrictEqual(
      idle.__state.queue.text, 'no data',
      'depth 0 is a real measurement of an idle queue. Rendering it as "no data" ' +
      'is the honesty rule inverted -- it hides a working subsystem'
    );
    assert.ok(/\b0\b/.test(idle.__state.queue.text), `idle queue rendered as ${JSON.stringify(idle.__state.queue.text)}`);
    assert.strictEqual(idle.__state.queue.bad, false, 'an idle queue is not a fault');
  });

  check('an idle queue is still flagged measured, so it is drawn as empty and not as absent', function () {
    assert.strictEqual(marksFor(idle.__state, 'queue').measured, true);
    assert.strictEqual(marksFor(idle.__state, 'queue').count, 0);
    assert.deepStrictEqual(idle.__state.samples, [{ feed: 'vitals', measured: true }]);
  });

  console.log('  --- the panel is honest when the route cannot answer ---');

  const dead = makeSurface();
  await makePulse(dead, async () => { throw new Error('fetch failed: ECONNREFUSED'); })();

  check('MUST-FAIL CONTROL: an unreachable route renders no number anywhere', function () {
    ['load', 'queue', 'agents', 'gateway'].forEach(function (k) {
      assert.strictEqual(
        dead.__state[k].text, 'no data',
        `${k} rendered ${JSON.stringify(dead.__state[k].text)} after a failed fetch -- ` +
        'this is the must-fail control: a route that never answered must drive every ' +
        'row to "no data", not to a zero, a dash, or a stale value'
      );
      assert.strictEqual(dead.__state[k].bad, true, `${k} must be flagged bad`);
      assert.notStrictEqual(dead.__state[k].text, '0');
      assert.notStrictEqual(dead.__state[k].text, '0%');
      assert.notStrictEqual(dead.__state[k].text, '-');
    });
  });

  check('an unreachable route draws absence, not an empty band', function () {
    // Property 3. Both an idle queue and a dead feed draw zero marks, so if
    // `measured` were dropped they would be the same picture.
    assert.strictEqual(marksFor(dead.__state, 'queue').measured, false);
    assert.strictEqual(marksFor(dead.__state, 'agents').measured, false);
    assert.deepStrictEqual(dead.__state.samples, [{ feed: 'vitals', measured: false }]);
  });

  check('an unreachable route neither attaches the panel nor animates it', function () {
    assert.strictEqual(dead.__state.attached, 0, 'an all-absent sample must not attach the panel');
    assert.strictEqual(
      dead.__state.glitched, 0,
      'animating on an all-absent sample is decoration over an absence -- the exact failure this panel exists to avoid'
    );
  });

  console.log('  --- being logged out is an absence, not a stack failure ---');

  const unauth = makeSurface();
  await makePulse(unauth, async () => ({ ok: false, status: 401, async json() { return {}; } }))();

  check('a 401 renders "no data" rather than inventing a reading', function () {
    assert.strictEqual(unauth.__state.load.text, 'no data');
    assert.strictEqual(unauth.__state.load.bad, true);
    assert.strictEqual(unauth.__state.attached, 0);
    assert.deepStrictEqual(unauth.__state.samples, [{ feed: 'vitals', measured: false }]);
  });

  console.log('  --- a 200 with no payload is still an absence ---');

  const empty = makeSurface();
  await makePulse(empty, async () => ({ ok: true, status: 200, async json() { return {}; } }))();

  check('MUST-FAIL CONTROL: an empty 200 body renders no fabricated defaults', function () {
    ['load', 'queue', 'agents', 'gateway'].forEach(function (k) {
      assert.strictEqual(
        empty.__state[k].text, 'no data',
        `${k} rendered ${JSON.stringify(empty.__state[k].text)} from an empty body`
      );
      assert.strictEqual(empty.__state[k].bad, true);
    });
  });

  check('an empty 200 body does not attach or animate the panel', function () {
    assert.strictEqual(empty.__state.attached, 0);
    assert.strictEqual(empty.__state.glitched, 0);
  });

  check('an empty 200 body draws absence on every band, not an empty one', function () {
    // The same property as the unreachable case, asserted on the OTHER code
    // path. The absence flag is passed at more than one call site, and a suite
    // that only exercises the catch block lets a mutation of the else-branch
    // survive -- which is exactly what the mutation run reported.
    assert.strictEqual(marksFor(empty.__state, 'queue').measured, false);
    assert.strictEqual(marksFor(empty.__state, 'agents').measured, false);
  });

  console.log('  --- a partial reading is not a reading ---');

  const partial = makeSurface();
  await makePulse(partial, async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        load: { avg1: 1.42 },
        queue: { xtts: { depth: 3 } },
        agents: { reachable: false, reason: 'ECONNREFUSED' },
      };
    },
  }))();

  check('MUST-FAIL CONTROL: a load triple missing two members is not rendered', function () {
    assert.strictEqual(
      partial.__state.load.text, 'no data',
      'rendering avg1 while avg5/avg15 are absent would present a partial ' +
      'reading as a complete one'
    );
  });
  check('a queue payload missing maxDepth is not rendered', function () {
    assert.strictEqual(partial.__state.queue.text, 'no data');
    assert.strictEqual(
      marksFor(partial.__state, 'queue').measured, false,
      'a partially-reported queue must be drawn as absent, not as an idle one'
    );
  });
  check('an unreachable gateway shows its real reason, flagged as a fault', function () {
    assert.ok(
      /ECONNREFUSED/.test(partial.__state.gateway.text),
      `gateway rendered ${JSON.stringify(partial.__state.gateway.text)} -- the reason is a real fact worth showing`
    );
    assert.strictEqual(partial.__state.gateway.bad, true);
    assert.strictEqual(partial.__state.agents.text, 'no data');
  });

  console.log('  --- the client never scales, guesses, or invents a denominator ---');

  check('MUST-FAIL CONTROL: refreshStackPulse contains no percent formatting', function () {
    assert.ok(
      !/%/.test(pulseSrc),
      'a percent sign in refreshStackPulse means a magnitude is being scaled against ' +
      'a denominator this code does not possess'
    );
  });
  check('refreshStackPulse maps nothing onto a 0-100 range', function () {
    assert.ok(!/\b100\b/.test(pulseSrc), 'a literal 100 suggests a percentage mapping');
    assert.ok(!/\bcores?\b/i.test(pulseSrc), 'a core count would be a denominator that was never measured');
  });
  check('MUST-FAIL CONTROL: the word "gpu" appears nowhere in the pulse client code', function () {
    assert.ok(
      !/gpu/i.test(pulseSrc),
      'GPU is not obtainable from inside this container. A GPU row, key or stub ' +
      'would be an instrument over an absence'
    );
  });
  check('the panel reads only from the pulse route, inventing no second source', function () {
    assert.ok(/\/api\/frost\/pulse/.test(pulseSrc), 'refreshStackPulse must call the real route');
    assert.ok(!/Math\.random/.test(pulseSrc), 'randomness in a vitals panel is fabricated data');
  });

  console.log('  --- the server route measures, and withholds what it cannot measure ---');

  check('CONTROL: the pulse route is present in the shipped server source', function () {
    assert.ok(
      serverSrc.includes("app.get('/api/frost/pulse'"),
      '/api/frost/pulse not found in server.js; the route was renamed or removed'
    );
  });

  const pulseRouteRaw = sliceRoute(serverSrc, "app.get('/api/frost/pulse'");
  assert.ok(pulseRouteRaw, 'could not slice the pulse route body; its closing "\\n});" was not found');
  const pulseRoute = stripComments(pulseRouteRaw);

  check('CONTROL: the extracted route body survived comment stripping', function () {
    assert.ok(
      pulseRoute.length > 300,
      `extracted only ${pulseRoute.length} bytes of route body from ${pulseRouteRaw.length} raw -- ` +
      'an over-eager strip would make every assertion below vacuous'
    );
    assert.ok(/res\.json/.test(pulseRoute), 'the stripped route body no longer contains its response call');
  });

  check('CONTROL: GPU is discussed in server.js, and never in the route body', function () {
    // Proves the must-fail control below is not vacuous. The word IS in the
    // file -- the comment above the route explains at length why GPU is not
    // obtainable from inside this container -- so a check that finds no "gpu"
    // in the route body is finding a real absence of implementation, not the
    // absence of the whole subject.
    assert.ok(
      /gpu/i.test(serverSrc),
      'expected server.js to document why GPU is absent; if this file never ' +
      'mentions GPU at all, the omission is undocumented rather than reasoned'
    );
    assert.ok(
      !/gpu/i.test(pulseRoute),
      'the route body itself must not mention GPU in any form'
    );
  });

  check('the pulse route is behind requireAuth, unlike the public status routes', function () {
    assert.ok(
      /requireAuth/.test(pulseRoute),
      'host load average describes the whole UNRAID host, not this app. It is ' +
      'measured (so the honesty rule is satisfied) but it must not be published ' +
      'anonymously (so the disclosure posture requires auth)'
    );
  });
  check('load comes from os.loadavg(), a real kernel reading', function () {
    assert.ok(/os\.loadavg\(\)/.test(pulseRoute), 'load must be read, not derived or estimated');
  });
  check('MUST-FAIL CONTROL: the route shells out to nothing', function () {
    assert.ok(
      !/child_process|execSync|spawn|nvidia-smi/.test(pulseRoute),
      'no GPU or host probe may be shelled out from this route'
    );
  });
  check('MUST-FAIL CONTROL: the route exposes no gpu key', function () {
    assert.ok(!/gpu/i.test(pulseRoute), 'GPU is not obtainable here and must not appear as a key');
  });
  check('MUST-FAIL CONTROL: the route publishes no core count to divide by', function () {
    assert.ok(
      !/os\.cpus\(\)/.test(pulseRoute),
      'the host core count could not be established from inside the container, so ' +
      'no denominator ships -- a withheld denominator is why the client cannot ' +
      'accidentally render a percentage'
    );
  });
  check('the route refuses to report load on platforms where it is a fake zero', function () {
    assert.ok(
      /process\.platform\s*===\s*'linux'/.test(pulseRoute),
      "os.loadavg() returns [0,0,0] on Windows -- a fake zero indistinguishable " +
      'from a genuinely idle Linux host. It must be withheld, not reported'
    );
  });
  check('queue depth is read from the real single-flight queue, not recounted', function () {
    assert.ok(
      /xttsSynthesisQueue/.test(pulseRoute),
      'depth must come from the process-wide queue that actually serialises XTTS work'
    );
    assert.ok(/maxDepth/.test(pulseRoute), 'the high-water mark must be reported alongside live depth');
  });
  check('the route is not cached, so a stale sample cannot be served as a live one', function () {
    assert.ok(/no-store/.test(pulseRoute), 'a cached vitals reading is a stale reading presented as current');
  });

  console.log('  --- the visual honours reduced motion and stays cheap ---');

  check('CONTROL: the stylesheet contains the pulse rules at all', function () {
    assert.ok(
      /frost-cc-pulse-marks/.test(cssSrc) && /frost-cc-pulse-absent/.test(cssSrc),
      'pulse styles not found in frost-command-center.css'
    );
  });
  check('the glitch is disabled under prefers-reduced-motion', function () {
    assert.ok(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.frost-cc-pulse\.is-glitching \.frost-cc-pulse-marks\[data-reading='measured'\]\s*\{\s*animation:\s*none;/.test(cssSrc),
      'the pulse glitch must be addressed inside the reduced-motion block'
    );
  });
  check('MUST-FAIL CONTROL: the glitch animates no per-frame filter', function () {
    const kf = cssSrc.slice(cssSrc.indexOf('@keyframes frost-cc-pulse-glitch'));
    const body = kf.slice(0, kf.indexOf('}\n}') + 3);
    assert.ok(body.length > 50, 'glitch keyframes not found');
    assert.ok(
      !/filter|feTurbulence|feDisplacementMap|blur/.test(body),
      'a filter animated per frame would cost measurable CPU to display CPU load'
    );
    assert.ok(/transform|opacity/.test(body), 'the glitch must animate compositor-friendly properties');
  });
  check('the animation is one-shot, not infinite', function () {
    assert.ok(
      !/frost-cc-pulse-glitch[^;]*infinite/.test(cssSrc),
      'an always-on animation in an always-present panel is a continuous cost for no information'
    );
  });

  console.log('\n  ' + checks + ' checks passed\n');
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
