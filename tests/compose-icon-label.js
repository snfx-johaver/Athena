// Regression probe for the Unraid Docker icon label in docker-compose.yml.
//
// The bug this defends against: the Unraid Docker page showed a generic
// placeholder for snfx-online and snfx-redis, because Unraid 7.3.2's
// DockerClient::getIcon() had nothing to resolve for either container. The fix
// is one label per service --
//
//   net.unraid.docker.icon: "file:///boot/config/plugins/dockerMan/images/snfx-icon.png"
//
// -- and every part of that value is load-bearing in a way the line itself does
// not advertise. The compose file carries the full argument; this test carries
// the three ways it silently comes undone.
//
//   1. THE LABEL GOES MISSING FROM ONE SERVICE. Unraid resolves an icon per
//      container, so half-applying this leaves snfx-redis on the placeholder
//      while snfx-online looks right -- a change that reads as done at a glance
//      and is not. Both services are therefore checked, by name.
//
//   2. THE VALUE STOPS BEING A .png. getIcon() caches to
//      sprintf('%s/%s-%s.png', dir, containerName, 'icon'): the extension is
//      HARDCODED regardless of what was downloaded. Swapping in the site's own
//      https://www.snfx.nl/images/favicon.svg -- which looks like the obvious
//      tidy-up, since that is the real favicon -- writes SVG bytes into a file
//      named .png, which is then served as PNG and renders broken. This is the
//      specific documented failure, so .svg gets an assertion of its own rather
//      than only being caught by the general suffix rule.
//
//   3. THE VALUE GOES EMPTY. getIcon() returns '' for an empty label and falls
//      back to the placeholder without complaint, so an emptied value is
//      indistinguishable from never having added one -- except that the key is
//      still present, which makes it look handled.
//
// And the reason none of this self-heals: download_url() ends with
// file_put_contents($path, $out) where $out is FALSE on failure, so a failed
// download writes a ZERO-BYTE file, and getIcon() only downloads when the cache
// file does not exist (`if (!is_file($icon))`). A single bad fetch is cached
// permanently and never retried. There is no second chance to get this right at
// runtime, which is why it is guarded at build time.
//
// Run: node tests/compose-icon-label.js

const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function eq(actual, expected, name, detail) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : `\n      expected ${expected}\n      actual   ${actual}`}`); }
}

console.log('\ncompose unraid icon label\n' + '\u2500'.repeat(52));

const COMPOSE_PATH = path.join(__dirname, '..', 'docker-compose.legacy.yml');

const ICON_KEY = 'net.unraid.docker.icon';
const SERVICES = ['snfx-online', 'redis'];

// Minimal indentation-aware reader, deliberately dependency-free for the same
// reason as tests/redis-defaults.js, tests/compose-db-endpoint.js and
// tests/compose-bind-address.js: js-yaml is only present transitively, so
// importing it would make this test vanish on an unrelated dependency change.
//
// This one collects each service's labels: block, and accepts BOTH forms
// Compose allows -- the mapping `key: value` and the list `- key=value`. They
// are equivalent to Docker, so a guard that only understood one of them could
// be defeated by a reformat that changed nothing about the deployment.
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
      if (current) services[current] = { keys: new Set(), body: [], labels: {} };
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

    // Deeper than a service key: an entry under whichever key we are in.
    if (currentKey === 'labels') {
      const trimmed = line.trim();
      // List form: - key=value
      const list = trimmed.match(/^-\s*(.*)$/);
      if (list) {
        const entry = list[1].replace(/^["']|["']$/g, '');
        const split = entry.indexOf('=');
        if (split !== -1) {
          services[current].labels[entry.slice(0, split).trim()] =
            entry.slice(split + 1).trim().replace(/^["']|["']$/g, '');
        } else {
          services[current].labels[entry.trim()] = '';
        }
        continue;
      }
      // Mapping form: key: value
      const map = trimmed.match(/^([^:]+):\s*(.*)$/);
      if (map) {
        services[current].labels[map[1].trim().replace(/^["']|["']$/g, '')] =
          map[2].trim().replace(/^["']|["']$/g, '');
      }
    }
  }
  return services;
}

// Anti-vacuous: an untracked or moved compose file would make every assertion
// below trivially true. If this file stops being tracked, or moves without this
// test moving with it, this must go RED rather than quietly green -- the same
// reasoning as the sibling compose guards.
eq(fs.existsSync(COMPOSE_PATH), true, 'docker-compose.legacy.yml is tracked at the repo root and readable',
  `expected a file at ${COMPOSE_PATH}`);

if (fs.existsSync(COMPOSE_PATH)) {
  const services = parseComposeServices(fs.readFileSync(COMPOSE_PATH, 'utf8'));

  // Control assertions. If the parser stopped understanding the file, every
  // guard below would pass -- or fail -- for the wrong reason.
  for (const name of SERVICES) {
    eq(Object.prototype.hasOwnProperty.call(services, name), true, `the ${name} service is found`);
  }
  eq(Boolean(services['snfx-online']) && services['snfx-online'].keys.has('labels'), true,
    'the parser does detect the app labels: block');
  eq(Boolean(services['snfx-online']) && Object.keys(services['snfx-online'].labels).length > 0, true,
    'the parser reads entries out of labels: (an empty result below would mean "absent", not "unparsed")');

  for (const name of SERVICES) {
    const svc = services[name];
    if (!svc) continue;

    const value = svc.labels[ICON_KEY];

    // 1. Present on BOTH services. Unraid resolves an icon per container.
    eq(typeof value === 'string', true, `the ${name} service declares ${ICON_KEY}`,
      `no ${ICON_KEY} label on ${name}. Unraid resolves an icon per CONTAINER, so a label\n`
      + '      on one service does nothing for the other -- the second one keeps the generic\n'
      + '      placeholder while the first looks correct. Add the label to both.');

    if (typeof value !== 'string') continue;

    // 3. Non-empty. getIcon() returns '' for an empty label and falls back to
    //    the placeholder silently, so the key being present proves nothing.
    eq(value.trim().length > 0, true, `the ${name} icon label has a non-empty value`,
      `${ICON_KEY} is present on ${name} but empty. getIcon() returns '' for an empty\n`
      + '      value and falls straight back to the generic placeholder without complaint, so\n'
      + '      this is the "looks handled, is not" state rather than a visible failure.');

    // 2. A real .png, because getIcon() hardcodes the cached extension.
    eq(/\.png$/i.test(value.trim()), true, `the ${name} icon label points at a .png`,
      `${ICON_KEY} on ${name} is "${value}". getIcon() caches to\n`
      + "      sprintf('%s/%s-%s.png', dir, containerName, 'icon') -- the extension is HARDCODED\n"
      + '      regardless of what was fetched, so any other format is written into a file named\n'
      + '      .png and served as PNG. Rasterise the artwork and point this at the PNG.');

    // The named case, so the failure says what came back rather than just
    // "a suffix did not match". The site's own favicon is an SVG, which makes
    // it the obvious and wrong thing to reach for.
    eq(/\.svg$/i.test(value.trim()), false, `the ${name} icon label is not the site's .svg favicon`,
      `${ICON_KEY} on ${name} is "${value}". favicon.svg is the real brand mark, but SVG\n`
      + '      bytes cached under a hardcoded .png filename render broken. Use the rasterised\n'
      + '      PNG on the Unraid FLASH instead.');

    // Not required by Unraid, but required by the argument in the compose file:
    // a network-bound source can fail transiently, and download_url() caches a
    // failed fetch as a permanent zero-byte file that getIcon() never retries.
    // This repository is also private, so raw.githubusercontent.com is not
    // anonymously reachable in the first place.
    eq(/^file:\/\//.test(value.trim()), true, `the ${name} icon label is a local file:// path`,
      `${ICON_KEY} on ${name} is "${value}". download_url() ends in\n`
      + '      file_put_contents($path, $out) with $out === false on failure, so a failed fetch\n'
      + '      writes a ZERO-BYTE file -- and getIcon() only downloads when the cache file does\n'
      + '      not exist, so that failure is cached forever and never retried. A private repo,\n'
      + '      a down site or a proxy login page each turn into a permanently broken icon. The\n'
      + '      master lives on the Unraid FLASH, which needs no network, DNS or auth.');
  }

  // The rest of both services must survive: none of the above may be satisfied
  // by deleting a service, or by replacing its body with a lone labels: block.
  for (const key of ['build', 'ports', 'volumes', 'env_file', 'environment', 'healthcheck', 'security_opt', 'logging']) {
    eq(Boolean(services['snfx-online']) && services['snfx-online'].keys.has(key), true,
      `the app service still declares ${key}`);
  }
  for (const key of ['image', 'volumes', 'command', 'healthcheck', 'mem_limit', 'security_opt', 'logging']) {
    eq(Boolean(services.redis) && services.redis.keys.has(key), true,
      `the redis service still declares ${key}`);
  }

  // A labels: block is not a licence to publish Redis. tests/redis-defaults.js
  // owns that argument in full; this line only makes sure the service edited
  // here did not quietly grow a ports: block alongside the label.
  eq(Boolean(services.redis) && services.redis.keys.has('ports'), false,
    'the redis service still declares no ports: block',
    'Redis runs with no password -- see tests/redis-defaults.js for why publishing it\n'
    + '      exposes the whole keyspace to the LAN unauthenticated.');
}

console.log('\u2500'.repeat(52));
console.log(`passed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
