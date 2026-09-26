// Regression probe for the published bind address and the Kometa host mounts
// in docker-compose.yml.
//
// The bug this defends against: the deployed compose file on the NAS was main
// PLUS two edits that existed in no commit --
//
//   - "192.168.1.5:9900:3000"                          instead of "9900:3000"
//   - /mnt/user/appdata/kometa/config/workit/...yml:/app/kometa/workit/...:rw
//   - /mnt/user/appdata/kometa/config/logs:/app/kometa/logs:ro
//
// so the file in git could not reproduce the running deployment, and deploying
// main OVER production would have silently undone both. The bind address is the
// dangerous half. Every service on that host was audited and moved off wildcard
// binds onto an explicit LAN address; "9900:3000" with no address binds
// 0.0.0.0, so a deploy from main would have re-widened the listener to every
// interface without a word. That is the same failure mode as the published
// Redis port -- see tests/redis-defaults.js -- and it is invisible for exactly
// the same reason: a wildcard bind looks like a shorter line, not like a
// decision.
//
// The Kometa half is the other direction: those two host paths exist only on
// the NAS, so writing them literally into a tracked file makes a checkout that
// is not the NAS either mount the wrong thing or create it. Both now come from
// .env -- BIND_ADDR, KOMETA_WORKIT_FILE, KOMETA_LOGS_DIR -- which the deployed
// .env already carries, so the resolved config is byte-identical to what is
// running today. The point, as with the PG_* endpoint before it, is not the
// values: it is where they come from.
//
// The two are guarded together because they are one commit and one hazard:
// "the compose file drifted from production and nothing noticed".
//
// Run: node tests/compose-bind-address.js

const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function eq(actual, expected, name, detail) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : `\n      expected ${expected}\n      actual   ${actual}`}`); }
}

console.log('\ncompose bind address and kometa mounts\n' + '\u2500'.repeat(52));

const ROOT = path.join(__dirname, '..');
const COMPOSE_PATH = path.join(ROOT, 'docker-compose.yml');
const ENV_EXAMPLE_PATH = path.join(ROOT, '.env.example');

// Minimal indentation-aware reader, deliberately dependency-free for the same
// reason as tests/redis-defaults.js and tests/compose-db-endpoint.js: js-yaml
// is only present transitively, so importing it would make this test vanish on
// an unrelated dependency change. This one collects the ports: and volumes:
// lists as well as environment:.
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
      if (current) services[current] = { keys: new Set(), body: [], ports: [], volumes: [], environment: [] };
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
    if (['ports', 'volumes', 'environment'].includes(currentKey)) {
      const m = line.trim().match(/^-\s*(.*)$/);
      if (m) services[current][currentKey].push(m[1].replace(/^["']|["']$/g, ''));
    }
  }
  return services;
}

// Anti-vacuous: an untracked or moved compose file would make every assertion
// below trivially true, which is exactly how the drift sat unnoticed. If this
// file stops being tracked, or moves without this test moving with it, this
// must go RED rather than quietly green.
eq(fs.existsSync(COMPOSE_PATH), true, 'docker-compose.yml is tracked at the repo root and readable',
  `expected a file at ${COMPOSE_PATH}`);

if (fs.existsSync(COMPOSE_PATH)) {
  const text = fs.readFileSync(COMPOSE_PATH, 'utf8');
  const services = parseComposeServices(text);
  const app = services['snfx-online'];

  // Control assertions. If the parser stopped understanding the file, every
  // guard below would pass for the wrong reason.
  eq(Object.prototype.hasOwnProperty.call(services, 'snfx-online'), true, 'the app service is found');
  eq(Boolean(app) && app.keys.has('ports'), true, 'the parser does detect the app ports: block');
  eq(Boolean(app) && app.keys.has('volumes'), true, 'the parser does detect the app volumes: block');
  eq(Boolean(app) && app.ports.length > 0, true, 'the parser reads entries out of ports:');
  eq(Boolean(app) && app.volumes.includes('./data:/app/data'), true,
    'the parser reads entries out of volumes: (the data mount is visible)');

  if (app) {
    // ---------------------------------------------------------------------
    // The bind address.
    // ---------------------------------------------------------------------

    // The withdrawn form, named explicitly so the failure says what came back.
    eq(app.ports.includes('9900:3000'), false,
      'the app is not published with a bare "9900:3000" wildcard mapping',
      'a ports: entry with no host address binds 0.0.0.0 -- every interface on the host,\n'
      + '      including the LAN. Production deliberately binds one explicit address, and this\n'
      + '      form silently undoes that on the next deploy. Use "${BIND_ADDR:-127.0.0.1}:9900:3000".');

    // The general case: no published port on ANY service may omit the host
    // address. "3000:3000" and "9900:3000" are the same hazard.
    for (const [name, svc] of Object.entries(services)) {
      const wildcard = svc.ports.filter((p) => /^\d+:\d+(\/\w+)?$/.test(p));
      eq(wildcard.length, 0, `the ${name} service publishes no address-less port mapping`,
        `found ${wildcard.map((p) => `"${p}"`).join(', ')} on ${name}. A "host:container" pair with\n`
        + '      no interface in front of it binds 0.0.0.0. Put an explicit address first.');
    }

    // The port must come from .env rather than being pinned here, and the
    // container port must still be the app's.
    const published = app.ports.join('\n');
    eq(/\$\{BIND_ADDR(:-[^}]*)?\}/.test(published), true,
      'the published port takes its host address from BIND_ADDR',
      'the host interface is an endpoint, not topology: it is a property of the machine.\n'
      + '      It belongs in .env, the same as PG_HOST. See tests/compose-db-endpoint.js.');
    eq(/\$\{BIND_ADDR:-127\.0\.0\.1\}:9900:3000/.test(published), true,
      'BIND_ADDR defaults to loopback and still publishes 9900 -> 3000',
      'an unset BIND_ADDR must resolve to the NARROWEST interface, not the widest. A\n'
      + '      default of 0.0.0.0, an empty default (${BIND_ADDR:-}) or no default at all\n'
      + '      each reintroduce the wildcard bind in a checkout that forgot to set it.');

    // An empty default is a wildcard wearing a variable's clothes: "${X:-}"
    // resolves to ":9900:3000", which Docker treats as all interfaces.
    eq(/\$\{BIND_ADDR:-\}/.test(published), false,
      'BIND_ADDR does not fall back to an empty string',
      '"${BIND_ADDR:-}" resolves to ":9900:3000" -- still a wildcard bind, just a\n'
      + '      less obvious one.');

    // The LAN address is production-specific and must live in .env, never here.
    eq(/192\.168\.1\.5/.test(text), false,
      'the production LAN address is not written into the compose file',
      'the literal 192.168.1.5 is back in docker-compose.yml. That address is one specific\n'
      + '      machine; hardcoding it makes every other checkout publish on an interface it\n'
      + '      does not have. It belongs in .env, which production already carries.');

    // ---------------------------------------------------------------------
    // The Kometa mounts.
    // ---------------------------------------------------------------------

    const kometaMounts = app.volumes.filter((v) => /\/app\/kometa\//.test(v));
    eq(kometaMounts.length, 4, 'all Kometa mounts are present',
      `expected config, workit directory, people file overlay and logs directory, found ${kometaMounts.length}:\n`
      + `      ${kometaMounts.join('\n      ') || '(none)'}`);

    // The headline guard: NAS-only paths must not be baked into a tracked file.
    for (const mount of app.volumes) {
      eq(/\/mnt\/user\/appdata/.test(mount), false,
        `the mount "${mount.slice(0, 48)}${mount.length > 48 ? '\u2026' : ''}" carries no /mnt/user/appdata literal`,
        '/mnt/user/appdata exists only on the NAS. Written here, every other checkout either\n'
        + '      mounts the wrong thing or has Docker CREATE the path -- and for a file mount that\n'
        + '      means a DIRECTORY where the app expects YAML. Use ${KOMETA_WORKIT_FILE} and\n'
        + '      ${KOMETA_LOGS_DIR}; the deployed .env already carries both.');
    }

    const workit = kometaMounts.find((v) => /MovieDefaultCollection-People\.yml/.test(v)) || '';
    const workitDirectory = kometaMounts.find((v) => /:\/app\/kometa\/workit:/.test(v)) || '';
    const config = kometaMounts.find((v) => /:\/app\/kometa\/config\.yml:/.test(v)) || '';
    const logs = kometaMounts.find((v) => /:\/app\/kometa\/logs/.test(v)) || '';

    eq(/^\$\{KOMETA_CONFIG_FILE[:?]/.test(config), true,
      'the Kometa config mount takes its host path from KOMETA_CONFIG_FILE');
    eq(/^\$\{KOMETA_WORKIT_DIR[:?]/.test(workitDirectory), true,
      'the workit directory mount takes its host path from KOMETA_WORKIT_DIR');
    eq(/^\$\{KOMETA_WORKIT_FILE[:?]/.test(workit), true,
      'the people file mount takes its host path from KOMETA_WORKIT_FILE');
    eq(/^\$\{KOMETA_LOGS_DIR[:?]/.test(logs), true,
      'the logs mount takes its host path from KOMETA_LOGS_DIR');

    // Required, not defaulted. Docker creates a missing host path rather than
    // refusing, so a stand-in default manufactures the EISDIR failure that the
    // app's ENOENT "not configured" path was written to avoid.
    eq(/^\$\{KOMETA_CONFIG_FILE:\?[^}]+\}/.test(config), true,
      'KOMETA_CONFIG_FILE is required with an explanatory message, not defaulted');
    eq(/^\$\{KOMETA_WORKIT_DIR:\?[^}]+\}/.test(workitDirectory), true,
      'KOMETA_WORKIT_DIR is required with an explanatory message, not defaulted');
    eq(/^\$\{KOMETA_WORKIT_FILE:\?[^}]+\}/.test(workit), true,
      'KOMETA_WORKIT_FILE is required with an explanatory message, not defaulted',
      'use ${KOMETA_WORKIT_FILE:?...}. A default path that does not exist is CREATED by\n'
      + '      Docker as a directory, and readFile then fails EISDIR instead of ENOENT -- a 500\n'
      + '      instead of the calm "not configured on this host" state the app already has.');
    eq(/^\$\{KOMETA_LOGS_DIR:\?[^}]+\}/.test(logs), true,
      'KOMETA_LOGS_DIR is required with an explanatory message, not defaulted');

    // Access modes are part of the security posture, not incidental: the app
    // gets exactly one writable file and cannot touch the rest of Kometa.
    eq(/:ro$/.test(config), true, 'the Kometa config is mounted read-only');
    eq(/:ro$/.test(workitDirectory), true,
      'the workit directory is mounted read-only for inventory and validation');
    eq(/:rw$/.test(workit), true, 'the people file is mounted read-write (the page edits it)');
    eq(/:ro$/.test(logs), true, 'the logs directory is mounted read-only (the page only displays it)',
      'the Kometa page never writes logs. A read-write mount here would hand the container\n'
      + '      write access to Kometa\'s own log directory for no reason.');
    eq(/:\/app\/kometa\/workit\/MovieDefaultCollection-People\.yml:/.test(workit), true,
      'the people file is mounted as a single FILE, not its parent directory',
      'mounting config/workit/ would grant write access to every collection file in it.');

    // ---------------------------------------------------------------------
    // The name collision. KOMETA_LOGS_DIR is a HOST path in .env and a
    // CONTAINER path in server.js, and .env is also the env_file -- so without
    // this pin the container is told its logs live at a NAS path it cannot
    // see, and the panel reports "not configured" forever.
    // ---------------------------------------------------------------------
    eq(app.environment.includes('KOMETA_LOGS_DIR=/app/kometa/logs'), true,
      'the container-side KOMETA_LOGS_DIR is pinned to the mount target',
      '.env carries KOMETA_LOGS_DIR as the HOST directory for the bind mount, and .env is\n'
      + '      also the env_file, so that host path reaches the container unless this line\n'
      + '      overrides it. server.js reads KOMETA_LOGS_DIR expecting the CONTAINER path.\n'
      + '      A mount target declared by this file is topology, so it belongs in this file.');
    eq(app.environment.includes('KOMETA_WORKIT_DIR=/app/kometa/workit'), true,
      'the container-side KOMETA_WORKIT_DIR is pinned to the mount target');
    eq(app.environment.includes('KOMETA_CONFIG_FILE=/app/kometa/config.yml'), true,
      'the container-side KOMETA_CONFIG_FILE is pinned to the mount target');

    // Control: this must not be satisfiable by emptying environment:, and the
    // PG_* lesson must not be re-learned by pinning a host path here.
    eq(app.environment.includes('REDIS_HOST=redis'), true,
      'the redis service alias still stays in environment: (topology, not an endpoint)');
    eq(app.environment.some((e) => /^KOMETA_\w+=\/mnt\//.test(e)), false,
      'no Kometa host path is pinned in environment:',
      'environment: OVERRIDES env_file:, so a host path pinned here cannot be changed by a\n'
      + '      checkout editing its own .env -- the exact shape of the PG_* bug.');

    // The rest of the service must survive: none of the above may be satisfied
    // by deleting the app service, its ports or its volumes.
    for (const key of ['build', 'ports', 'volumes', 'env_file', 'environment', 'healthcheck', 'security_opt', 'logging']) {
      eq(app.keys.has(key), true, `the app service still declares ${key}`);
    }
    eq(app.body.includes('- .env'), true, 'env_file still points at .env');
  }
}

// The three keys must be documented, or the required-variable failure above is
// a dead end for whoever hits it.
if (fs.existsSync(ENV_EXAMPLE_PATH)) {
  const envExample = fs.readFileSync(ENV_EXAMPLE_PATH, 'utf8');
  for (const key of ['BIND_ADDR', 'KOMETA_CONFIG_FILE', 'KOMETA_WORKIT_DIR', 'KOMETA_WORKIT_FILE', 'KOMETA_LOGS_DIR']) {
    eq(new RegExp(`^${key}=`, 'm').test(envExample), true, `${key} is documented in .env.example`,
      `docker-compose.yml reads ${key}, so a checkout needs to be told it exists.`);
  }
} else {
  eq(false, true, '.env.example exists to be checked');
}

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
