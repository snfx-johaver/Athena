// Regression probe for the Redis endpoint default.
//
// The bug this defends against: the host port mapping "9998:6379" was removed
// from the Redis container, because Redis runs with no password and publishing
// it exposed the whole keyspace to the LAN unauthenticated. But the literals
// `192.168.1.5` and `9998` were written out in seven separate places across
// config.js, server.js, social/queue.js and social/router.js.
//
// The dangerous one was the admin "save integrations" handler: when the posted
// redis block had an empty host/port it fell back to those literals, wrote them
// to data/social-settings.json AND assigned them to process.env at runtime.
// Saving that form would have pointed the live publish queue at a port that no
// longer exists, with no restart and no error at save time.
//
// So: exactly one definition of the default, and an empty value must resolve to
// the compose alias rather than the dead endpoint.
//
// Run: node tests/redis-defaults.js

const fs = require('fs');
const path = require('path');
const {
  DEFAULT_REDIS_HOST,
  DEFAULT_REDIS_PORT,
  resolveRedisHost,
  resolveRedisPort,
} = require('../lib/redisDefaults');

let pass = 0, fail = 0;
function eq(actual, expected, name) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${expected}\n      actual   ${actual}`); }
}

console.log('\nredis endpoint defaults\n' + '\u2500'.repeat(52));

// The default is the compose alias, never the withdrawn LAN endpoint.
eq(DEFAULT_REDIS_HOST, 'redis', 'default host is the compose alias');
eq(DEFAULT_REDIS_PORT, 6379, 'default port is the standard redis port');

// The exact shapes the admin save handler produced before the fix.
eq(resolveRedisHost(''), 'redis', 'empty host falls back to the alias, not 192.168.1.5');
eq(resolveRedisPort(''), 6379, 'empty port falls back to 6379, not 9998');
eq(resolveRedisPort(undefined), 6379, 'missing port falls back to 6379');
eq(resolveRedisHost(undefined), 'redis', 'missing host falls back to the alias');
eq(resolveRedisHost(null), 'redis', 'null host falls back to the alias');
eq(resolveRedisPort(null), 6379, 'null port falls back to 6379');

// A whitespace-only field is what an admin form actually submits when cleared.
eq(resolveRedisHost('   '), 'redis', 'whitespace-only host is treated as empty');

// Real values must still win, and be trimmed.
eq(resolveRedisHost('127.0.0.1'), '127.0.0.1', 'an explicit host is honoured');
eq(resolveRedisHost('  10.0.0.4  '), '10.0.0.4', 'an explicit host is trimmed');
eq(resolveRedisPort(6380), 6380, 'an explicit numeric port is honoured');
eq(resolveRedisPort('6380'), 6380, 'a numeric string port is coerced');

// Precedence: first usable candidate wins, and an unusable one is skipped
// rather than swallowing the candidates behind it.
eq(resolveRedisHost('', 'saved-host'), 'saved-host', 'an empty candidate defers to the next');
eq(resolveRedisHost('env-host', 'saved-host'), 'env-host', 'the first usable candidate wins');
eq(resolveRedisPort('', 6381), 6381, 'an empty port defers to the next candidate');
eq(resolveRedisPort(undefined, undefined, 6382), 6382, 'the last candidate is still reached');

// parseInt('abc') is NaN. The old code passed that straight to
// net.createConnection, which is a much worse failure than falling back.
eq(resolveRedisPort('not-a-port'), 6379, 'a non-numeric port never yields NaN');
eq(resolveRedisPort('not-a-port', 6383), 6383, 'a non-numeric port defers to the next candidate');

// parseInt('9998abc') is 9998 — a truncating parse must not resurrect the
// withdrawn port from a malformed value.
eq(resolveRedisPort('0'), 6379, 'port 0 is rejected as out of range');
eq(resolveRedisPort('-1'), 6379, 'a negative port is rejected');
eq(resolveRedisPort('70000'), 6379, 'a port above 65535 is rejected');

// The whole point: nothing resolves to the removed mapping by default.
eq(resolveRedisPort('') === 9998, false, 'the withdrawn port is never a default');
eq(resolveRedisHost('') === '192.168.1.5', false, 'the withdrawn host is never a default');

// ---------------------------------------------------------------------------
// The compose topology itself.
//
// Everything above defends the CODE against the withdrawn endpoint. This
// section defends the one line that actually publishes it. Redis has no
// password, so a ports: mapping on that service exposes the whole keyspace to
// the LAN -- DBSIZE and the full keyspace were readable from the LAN interface
// while "9998:6379" was published.
//
// This is also why docker-compose.yml is tracked: an untracked file cannot be
// reviewed and cannot be tested. It was untracked until the hole was found, and
// a fresh clone would not have contained it, so this test would have passed
// vacuously forever while the hole sat open. Hence the existence assertion
// below -- if the file stops being tracked, or moves without this test moving
// with it, this must go RED, not quietly green.
// ---------------------------------------------------------------------------

const COMPOSE_PATH = path.join(__dirname, '..', 'docker-compose.legacy.yml');

// Minimal indentation-aware reader. Deliberately dependency-free: js-yaml is
// only present transitively here, so importing it would make this test vanish
// on an unrelated dependency change.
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
      if (current) services[current] = { keys: new Set(), body: [] };
      continue;
    }

    if (!current) continue;
    services[current].body.push(line.trim());
    if (indent === 4) {
      const m = line.trim().match(/^([A-Za-z0-9._-]+):/);
      if (m) services[current].keys.add(m[1]);
    }
  }
  return services;
}

eq(fs.existsSync(COMPOSE_PATH), true, 'docker-compose.legacy.yml is tracked at the repo root and readable');

if (fs.existsSync(COMPOSE_PATH)) {
  const services = parseComposeServices(fs.readFileSync(COMPOSE_PATH, 'utf8'));

  // Control assertions. If the parser silently stopped understanding the file,
  // the redis check below would pass for the wrong reason.
  eq(Object.prototype.hasOwnProperty.call(services, 'redis'), true, 'the redis service is found');
  eq(Object.prototype.hasOwnProperty.call(services, 'snfx-online'), true, 'the app service is found');
  eq(services['snfx-online'].keys.has('ports'), true, 'the parser does detect a ports: block (app publishes one)');
  // 9900 -> 3000 still, but the host interface now comes from BIND_ADDR rather
  // than being omitted. An omitted address binds 0.0.0.0, which is the same
  // hazard this file guards on the redis service; tests/compose-bind-address.js
  // owns that argument in full. This control assertion only needs to keep
  // proving the parser can see the app's published port.
  eq(services['snfx-online'].body.some((l) => /^- "\$\{BIND_ADDR:-[^}]+\}:9900:3000"$/.test(l)), true,
    'the app is still published on 9900:3000, with its host address from BIND_ADDR');

  // The actual regression guard.
  eq(services.redis.keys.has('ports'), false, 'the redis service declares no ports: block');
  eq(services.redis.body.some((l) => /6379/.test(l) && /^-\s*["']?\d+:/.test(l)), false, 'nothing publishes 6379 to the host');
  eq(services.redis.body.some((l) => /9998/.test(l)), false, 'the withdrawn 9998 mapping is absent');

  // The rest of the service must survive: this test must not be satisfiable by
  // deleting the redis service outright.
  for (const key of ['image', 'volumes', 'command', 'healthcheck', 'mem_limit', 'security_opt', 'logging']) {
    eq(services.redis.keys.has(key), true, `the redis service still declares ${key}`);
  }

  // allkeys-lru would silently evict queued BullMQ jobs under memory pressure,
  // which is the same silent-omission failure the boot reconciler exists to
  // catch. noeviction makes Redis refuse writes instead of dropping jobs.
  eq(services.redis.body.some((l) => /--maxmemory-policy noeviction/.test(l)), true, 'redis refuses writes rather than evicting queued jobs');
}

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
