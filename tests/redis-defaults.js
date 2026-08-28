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

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
