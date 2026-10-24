// Regression probe for the hardcoded database endpoint in docker-compose.yml.
//
// The bug this defends against: the snfx-online service listed the production
// database in its environment: block --
//
//   - PG_HOST=192.168.1.5
//   - PG_PORT=9999
//   - PG_DATABASE=snfx
//   - PG_USER=homeadmin
//
// alongside an env_file: .env. In Compose, environment: WINS over env_file:, so
// those literals silently overrode whatever the checkout's own .env said. The
// one setting that must vary per environment was the one setting that could not
// be changed: every checkout, on every machine, connected to the single live
// production database, and editing .env to point somewhere safe did nothing and
// said nothing.
//
// Removing them was a provable no-op in production -- the deployed .env already
// carried identical values, so the same endpoint simply arrives via env_file
// instead. The point is not the values, it is where they come from.
//
// So: network topology (the `redis` service alias) stays in the compose file,
// because it is correct in every deployment. Real endpoints come from .env.
// This test fails the build if a database endpoint reappears in environment:.
//
// Run: node tests/compose-db-endpoint.js

const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function eq(actual, expected, name, detail) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : `\n      expected ${expected}\n      actual   ${actual}`}`); }
}

console.log('\ncompose database endpoint\n' + '\u2500'.repeat(52));

const COMPOSE_PATH = path.join(__dirname, '..', 'docker-compose.legacy.yml');

// Minimal indentation-aware reader, deliberately dependency-free for the same
// reason as tests/redis-defaults.js: js-yaml is only present transitively, so
// importing it would make this test vanish on an unrelated dependency change.
// This one descends one level further, into each service's environment: list.
function parseComposeServices(text) {
  const services = {};
  let inServices = false;
  let current = null;
  let currentKey = null;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\t/g, '    ');
    if (!line.trim() || /^\s*#/.test(line)) continue;

    const indent = line.length - line.trimStart().length;

    // A key at column 0 ends the services block (e.g. the top-level volumes:).
    if (indent === 0) {
      inServices = line.trim() === 'services:';
      current = null;
      currentKey = null;
      continue;
    }
    if (!inServices) continue;

    if (indent === 2) {
      const m = line.trim().match(/^([A-Za-z0-9._-]+):\s*$/);
      current = m ? m[1] : null;
      currentKey = null;
      if (current) services[current] = { keys: new Set(), body: [], environment: [] };
      continue;
    }

    if (!current) continue;
    services[current].body.push(line.trim());

    if (indent === 4) {
      const m = line.trim().match(/^([A-Za-z0-9._-]+):/);
      currentKey = m ? m[1] : null;
      if (m) services[current].keys.add(m[1]);
      continue;
    }

    // Deeper than a service key: a list item under whichever key we are in.
    if (currentKey === 'environment') {
      const m = line.trim().match(/^-\s*(.*)$/);
      if (m) services[current].environment.push(m[1].replace(/^["']|["']$/g, ''));
    }
  }
  return services;
}

// Anti-vacuous: an untracked or moved compose file would make every assertion
// below trivially true, which is exactly how this hazard sat open unnoticed.
eq(fs.existsSync(COMPOSE_PATH), true, 'docker-compose.legacy.yml is tracked at the repo root and readable',
  `expected a file at ${COMPOSE_PATH}`);

if (fs.existsSync(COMPOSE_PATH)) {
  const text = fs.readFileSync(COMPOSE_PATH, 'utf8');
  const services = parseComposeServices(text);

  // Control assertions. If the parser stopped understanding the file, the guard
  // below would pass for the wrong reason.
  eq(Object.prototype.hasOwnProperty.call(services, 'snfx-online'), true, 'the app service is found');
  eq(services['snfx-online'].keys.has('environment'), true, 'the parser does detect the app environment: block');
  eq(services['snfx-online'].keys.has('env_file'), true, 'the app still reads its configuration from env_file');
  eq(services['snfx-online'].body.includes('- .env'), true, 'env_file still points at .env');

  // Control: the parser really does read entries out of environment:, so an
  // empty result below means "absent", not "unparsed".
  eq(services['snfx-online'].environment.includes('NODE_ENV=production'), true,
    'the parser reads entries out of environment: (NODE_ENV is visible)');

  // The actual regression guard, across every service -- a database endpoint
  // pinned on any of them is the same hazard.
  const DB_KEYS = ['PG_HOST', 'PG_PORT', 'PG_DATABASE', 'PG_USER', 'PG_PASSWORD'];
  for (const [name, svc] of Object.entries(services)) {
    for (const key of DB_KEYS) {
      const offenders = svc.environment.filter((e) => new RegExp(`^${key}(=|$)`).test(e));
      eq(offenders.length, 0, `the ${name} service does not pin ${key} in environment:`,
        `found ${offenders.map((o) => `"${o}"`).join(', ')} in the ${name} environment: block.\n`
        + '      environment: OVERRIDES env_file:, so this pins every checkout to whatever\n'
        + '      endpoint is written here -- in practice the live production database --\n'
        + `      and editing a checkout's own .env silently has no effect. Put ${key} in\n`
        + '      .env instead; the deployed .env already carries it.');
    }
  }

  // The withdrawn literals specifically, named so the failure says what came
  // back rather than just "a key matched".
  const envAll = Object.values(services).flatMap((s) => s.environment);
  eq(envAll.some((e) => /192\.168\.1\.5/.test(e)), false,
    'the production database host is not written into any environment: block',
    'the literal 192.168.1.5 is back in a compose environment: entry -- that address\n'
    + '      is the single live production database, and hardcoding it here overrides .env.');
  eq(envAll.some((e) => /^PG_PORT=9999$/.test(e)), false,
    'the production database port is not written into any environment: block');

  // Topology stays. `redis` is a compose service alias, correct in every
  // deployment, so it is NOT an environment-specific endpoint and belongs here.
  // This test must not be satisfiable by emptying the environment: block, nor
  // read as an argument for stripping it.
  eq(services['snfx-online'].environment.includes('REDIS_HOST=redis'), true,
    'the redis service alias stays in environment: (topology, not an endpoint)',
    'REDIS_HOST=redis names a service on the compose network -- it is correct in every\n'
    + '      deployment, and keeping it leaves the compose file self-describing about its\n'
    + '      own network. It is not the same kind of value as PG_HOST.');
  eq(services['snfx-online'].environment.includes('REDIS_PORT=6379'), true,
    'the redis port stays in environment: (topology, not an endpoint)');
  eq(services['snfx-online'].environment.includes('NODE_ENV=production'), true,
    'NODE_ENV stays in environment:');

  // The rest of the service must survive: this must not be satisfiable by
  // deleting the app service outright.
  for (const key of ['build', 'ports', 'volumes', 'env_file', 'environment', 'healthcheck', 'security_opt', 'logging']) {
    eq(services['snfx-online'].keys.has(key), true, `the app service still declares ${key}`);
  }
}

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
