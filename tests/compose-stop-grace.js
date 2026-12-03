// Regression probe for stop_grace_period in docker-compose.yml.
//
// The hazard this defends against is not a bug that was observed. It is a
// number that was depended on and never written down.
//
// PR #250 gave server.js a SIGTERM handler, because node running as PID 1 with
// no listener has its SIGTERM DISCARDED by the kernel and is SIGKILLed at the
// end of the grace period -- exit 137, and up to five seconds of batched log
// rows lost with it. lib/gracefulShutdown.js carries that argument in full. The
// part that matters here is the watchdog: it is armed at
// DEFAULT_TIMEOUT_MS = 8000, and the comment justifying that figure says it is
// "under compose's default 10s grace", because a watchdog that cannot fire
// before SIGKILL arrives is decoration.
//
// That reasoning was correct and it was anchored to a number docker-compose.yml
// did not declare. Docker's 10s default lives in the daemon; it is changeable
// by `docker stop -t`, it is not reviewable in a diff, and a reader auditing
// the shutdown path finds nothing in the compose file to read. So two files
// agreed about a value that appeared in neither of them.
//
// Both services now declare it at 30s, and this test guards the three ways that
// silently comes undone. Every one of them leaves a container that still stops,
// which is why none is observable at runtime:
//
//   1. THE KEY GOES MISSING FROM ONE SERVICE. stop_grace_period is per-service:
//      Docker applies it to one container and infers nothing for the others. An
//      edit that drops it from redis leaves that container on the invisible
//      default while the file looks settled -- the same half-applied shape the
//      icon label guard was written for. Both services are checked, by name.
//
//   2. THE VALUE GOES EMPTY, or loses its unit. An empty value falls back to
//      the default, and the key still being present is what makes that look
//      handled rather than absent.
//
//   3. THE VALUE DROPS TO OR BELOW THE WATCHDOG. This is the one with teeth,
//      and the reason this test reads lib/gracefulShutdown.js rather than
//      pattern-matching YAML alone. A grace period of 5s does not merely
//      shorten the window: it puts SIGKILL BEFORE the 8s deadline, so the
//      watchdog can never fire, and the container is back to being killed at
//      137 with the log buffer discarded -- the exact defect #250 removed,
//      reintroduced from the other side and with no change to server.js at all.
//      The two files have to be read together or the invariant is unguarded.
//
// Worth being straight about what is NOT being claimed. Measured on the NAS,
// the deployed 5.29.14 container shut down in 307 ms and exited 143, so the
// 10s default was already sufficient and this is defence in depth rather than a
// fix. A guard for a value that is comfortable today is still worth having --
// it is precisely the comfortable values that get trimmed by someone who cannot
// see what they were holding up.
//
// Run: node tests/compose-stop-grace.js

const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function eq(actual, expected, name, detail) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : `\n      expected ${expected}\n      actual   ${actual}`}`); }
}

console.log('\ncompose stop grace period\n' + '\u2500'.repeat(52));

const ROOT = path.join(__dirname, '..');
const COMPOSE_PATH = path.join(ROOT, 'docker-compose.legacy.yml');

const GRACE_KEY = 'stop_grace_period';
const SERVICES = ['snfx-online', 'redis'];

// A ceiling on the ceiling. A grace period is how long ONE container may delay
// a deploy after it stops responding, so an enormous value does not make the
// shutdown safer -- it converts a hung process into a stalled deploy, which is
// a worse failure than the one being defended against because it looks like the
// deploy tool is broken.
const MAX_REASONABLE_MS = 120000;

// Minimal indentation-aware reader, deliberately dependency-free for the same
// reason as tests/redis-defaults.js, tests/compose-db-endpoint.js,
// tests/compose-bind-address.js and tests/compose-icon-label.js: js-yaml is
// only present transitively, so importing it would make this test vanish on an
// unrelated dependency change. This one keeps each service's scalar key/value
// pairs, since the value is the whole subject here and not just the key.
function parseComposeServices(text) {
  const services = {};
  let inServices = false;
  let current = null;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\t/g, '    ');
    if (!line.trim() || /^\s*#/.test(line)) continue;

    const indent = line.length - line.trimStart().length;

    // A key at column 0 ends the services block (e.g. the top-level volumes:).
    if (indent === 0) {
      inServices = line.trim() === 'services:';
      current = null;
      continue;
    }
    if (!inServices) continue;

    if (indent === 2) {
      const m = line.trim().match(/^([A-Za-z0-9._-]+):\s*$/);
      current = m ? m[1] : null;
      if (current) services[current] = { keys: new Set(), body: [], scalars: {} };
      continue;
    }

    if (!current) continue;
    services[current].body.push(line.trim());

    if (indent === 4) {
      const m = line.trim().match(/^([A-Za-z0-9._-]+):\s*(.*)$/);
      if (m) {
        services[current].keys.add(m[1]);
        // A block key (healthcheck:, volumes:) records as an empty string. That
        // is deliberate: it is indistinguishable from an emptied scalar, which
        // is hazard 2 above, and presence is tracked separately in keys.
        services[current].scalars[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
      }
    }
  }
  return services;
}

// Go's time.ParseDuration, which is what Compose uses for this field. Returns
// null for anything it does not fully understand -- including a bare number,
// which has no unit and is therefore not a duration at all.
function parseDurationMs(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!/^(\d+(\.\d+)?(ns|us|\u00b5s|ms|s|m|h))+$/.test(text)) return null;
  const UNITS = { ns: 1e-6, us: 1e-3, '\u00b5s': 1e-3, ms: 1, s: 1000, m: 60000, h: 3600000 };
  let total = 0;
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)(ns|us|\u00b5s|ms|s|m|h)/g)) {
    total += parseFloat(m[1]) * UNITS[m[2]];
  }
  return total;
}

// ---------------------------------------------------------------------------
// The other half of the invariant, read from the module that owns it rather
// than copied as a literal. A copied 8000 here would go stale the moment
// DEFAULT_TIMEOUT_MS changed, and would then assert the old relationship while
// reporting the new one as fine.
// ---------------------------------------------------------------------------
let watchdogMs = null;
try {
  ({ DEFAULT_TIMEOUT_MS: watchdogMs } = require('../lib/gracefulShutdown'));
} catch (err) {
  eq(false, true, 'lib/gracefulShutdown.js can be required for its watchdog deadline',
    `require failed: ${err && err.message}\n`
    + '      The grace period below exists to give that watchdog room to fire. Without the\n'
    + '      module there is no invariant to check, only a string in a YAML file.');
}

// Anti-vacuous. If the export is renamed or removed, every comparison against
// it becomes NaN -- and `30000 > NaN` is false, so the guard would go red for
// an honest-looking but wrong reason. Name it here so the failure says so.
eq(typeof watchdogMs === 'number' && watchdogMs > 0, true,
  `lib/gracefulShutdown.js exports a positive DEFAULT_TIMEOUT_MS (${watchdogMs})`,
  'the shutdown watchdog deadline is the number this grace period has to clear. If it\n'
  + '      is not readable, the comparison below is vacuous rather than passing.');

// Anti-vacuous: an untracked or moved compose file would make every assertion
// below trivially true, which is the same failure the sibling compose guards
// each open with. If this file stops being tracked, or moves without this test
// moving with it, this must go RED rather than quietly green.
eq(fs.existsSync(COMPOSE_PATH), true, 'docker-compose.legacy.yml is tracked at the repo root and readable',
  `expected a file at ${COMPOSE_PATH}`);

if (fs.existsSync(COMPOSE_PATH)) {
  const services = parseComposeServices(fs.readFileSync(COMPOSE_PATH, 'utf8'));

  // Control assertions. If the parser stopped understanding the file, every
  // guard below would pass -- or fail -- for the wrong reason.
  for (const name of SERVICES) {
    eq(Object.prototype.hasOwnProperty.call(services, name), true, `the ${name} service is found`);
  }
  eq(Boolean(services['snfx-online']) && services['snfx-online'].keys.has('healthcheck'), true,
    'the parser does detect service-level keys on the app (healthcheck: is visible)');

  // Control: the parser really does read VALUES, not just key names. Without
  // this, an emptied stop_grace_period and a parser that discards every value
  // would be indistinguishable -- both report ''.
  eq(Boolean(services['snfx-online']) && services['snfx-online'].scalars.restart === 'unless-stopped', true,
    'the parser reads scalar values out of a service (restart: unless-stopped is visible)',
    'if values were being dropped, an empty stop_grace_period below would look identical\n'
    + '      to a correctly read one, and hazard 2 would be unguarded.');
  eq(Boolean(services.redis) && services.redis.scalars.image === 'redis:8.12.0-alpine', true,
    'the parser reads scalar values out of the redis service too (image: is visible)');

  for (const name of SERVICES) {
    const svc = services[name];
    if (!svc) continue;

    // 1. Present on BOTH services. Docker infers nothing across services.
    const declared = svc.keys.has(GRACE_KEY);
    eq(declared, true, `the ${name} service declares ${GRACE_KEY}`,
      `no ${GRACE_KEY} on ${name}. Docker then applies its built-in 10s default, which\n`
      + '      lives in the daemon rather than in this repository: it is changeable by\n'
      + '      `docker stop -t`, invisible in a diff, and the container still stops, so\n'
      + '      nothing about the deployment looks wrong. The key is per-service, so setting\n'
      + '      it on the other service does nothing for this one.');

    if (!declared) continue;

    const value = svc.scalars[GRACE_KEY];

    // 2a. Non-empty. An empty value falls back to the default in silence, and
    //     the key being present is exactly what makes that look handled.
    eq(typeof value === 'string' && value.length > 0, true,
      `the ${name} ${GRACE_KEY} has a non-empty value`,
      `${GRACE_KEY} is present on ${name} but empty. Compose falls back to the default\n`
      + '      and reports nothing, so this is the "looks decided, is not" state rather than\n'
      + '      a visible failure.');

    // 2b. A real duration with a unit. Compose parses this field with Go's
    //     time.ParseDuration, which has no notion of a unitless quantity.
    const ms = parseDurationMs(value);
    eq(ms !== null, true, `the ${name} ${GRACE_KEY} is a duration with an explicit unit`,
      `${GRACE_KEY} on ${name} is "${value}". This field is parsed as a Go duration --\n`
      + '      "30s", "1m30s", "500ms". A bare number carries no unit and a reader cannot\n'
      + '      tell seconds from milliseconds from the line itself.');

    if (ms === null) continue;

    eq(ms > 0, true, `the ${name} ${GRACE_KEY} is a positive duration`,
      `${GRACE_KEY} on ${name} resolves to ${ms}ms. Zero means SIGKILL immediately, with\n`
      + '      no SIGTERM window at all -- strictly worse than the default this replaces.');

    // 3. THE ONE WITH TEETH. Below the watchdog deadline, SIGKILL lands first,
    //    the watchdog can never fire, and exit 137 comes back.
    if (typeof watchdogMs === 'number' && watchdogMs > 0) {
      eq(ms > watchdogMs, true,
        `the ${name} ${GRACE_KEY} (${ms}ms) outlasts the shutdown watchdog (${watchdogMs}ms)`,
        `${GRACE_KEY} on ${name} is "${value}" -- ${ms}ms -- and lib/gracefulShutdown.js arms\n`
        + `      its watchdog at ${watchdogMs}ms. SIGKILL would therefore arrive FIRST and the\n`
        + '      watchdog could never fire: the container goes back to exiting 137 with the\n'
        + '      batched log rows discarded, which is the defect PR #250 removed. Note that\n'
        + '      server.js would need no edit at all for this to happen -- the regression is\n'
        + '      entirely in this one YAML value. Raise the grace period, or lower\n'
        + '      DEFAULT_TIMEOUT_MS to match and say why there.');
    }

    // The ceiling on the ceiling.
    eq(ms <= MAX_REASONABLE_MS, true,
      `the ${name} ${GRACE_KEY} (${ms}ms) stays within a deploy-shaped bound`,
      `${GRACE_KEY} on ${name} is "${value}" -- ${ms}ms, over ${MAX_REASONABLE_MS}ms. A grace\n`
      + '      period is the ceiling on how long one unresponsive container may hold up a\n'
      + '      deploy. A long one does not make shutdown safer; it turns a hung process into\n'
      + '      a stalled deploy that reads as broken tooling.');
  }

  // The rest of both services must survive: none of the above may be satisfied
  // by deleting a service, or by reducing one to a lone stop_grace_period.
  for (const key of ['build', 'ports', 'volumes', 'env_file', 'environment', 'healthcheck', 'security_opt', 'logging', 'labels']) {
    eq(Boolean(services['snfx-online']) && services['snfx-online'].keys.has(key), true,
      `the app service still declares ${key}`);
  }
  for (const key of ['image', 'volumes', 'command', 'healthcheck', 'mem_limit', 'security_opt', 'logging', 'labels']) {
    eq(Boolean(services.redis) && services.redis.keys.has(key), true,
      `the redis service still declares ${key}`);
  }

  // The reason redis is given a bounded window rather than left to the default:
  // it has on-disk state to write on the way out. If the AOF flag ever goes
  // away the argument in the compose comment stops being true, and a comment
  // that has quietly stopped being true is worse than no comment.
  eq(Boolean(services.redis) && /--appendonly\s+yes/.test(services.redis.scalars.command || ''), true,
    'redis still runs --appendonly yes, which is why its stop window is bounded deliberately',
    'the compose comment justifies redis\'s grace period by the AOF write it performs on\n'
    + '      shutdown. If --appendonly yes is gone, that justification no longer holds and the\n'
    + '      comment needs rewriting rather than silently outliving its reason.');
}

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
