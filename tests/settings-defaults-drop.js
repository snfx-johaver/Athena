'use strict';

// Guards the settings paths that used to discard data silently.
//
// Three defects, all of the same shape - a mechanism that reported success
// while dropping something:
//
//   1. /api/settings/public did `settings.defaults || {…}`. All or nothing.
//      Once any stored defaults existed, a key added to the code afterwards
//      was simply missing from the payload. That is exactly what happened to
//      musicLoggedIn: the client read undefined, coerced it to false, and
//      because false was also the intended default nothing looked wrong.
//   2. The settings PUT rebuilt defaults from a hand-written list, so a key
//      not named there was dropped on every save while the route answered
//      {success: true}.
//   3. The read fallback typed music as a boolean while the write path stores
//      a string. Live data is the string "off".
//
// The fix is one module both paths derive from, plus reporting what the
// allowlist refuses rather than discarding it quietly.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const {
  FEATURE_DEFAULTS,
  THEMES,
  resolveDefaults,
  sanitizeDefaults,
} = require(path.join(ROOT, 'lib/featureDefaults.js'));

let passed = 0;
let failed = 0;
function ok(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  \u2713 ${name}`);
  } else {
    failed++;
    console.log(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}
function section(title) {
  console.log(`\n-- ${title}`);
}

const serverJs = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

// ---------------------------------------------------------------------------
section('1. a key added to the code reaches the client without a manual save');

const storedWithoutNewKey = { jellyfish: false, bubbles: true, theme: 'light', music: 'random' };
const merged = resolveDefaults(storedWithoutNewKey);

ok(
  'a stored object missing musicLoggedIn still yields musicLoggedIn',
  'musicLoggedIn' in merged,
  'this is the exact live symptom: the key was absent from /api/settings/public'
);
ok(
  'every declared default survives the merge',
  Object.keys(FEATURE_DEFAULTS).every((k) => k in merged),
  `missing: ${Object.keys(FEATURE_DEFAULTS).filter((k) => !(k in merged)).join(', ')}`
);
ok('a stored value wins over the code default', merged.jellyfish === false);
ok('a stored value wins for strings too', merged.theme === 'light');
ok('an absent key falls back to the code default', merged.snowflakes === FEATURE_DEFAULTS.snowflakes);
ok('null stored defaults do not throw', typeof resolveDefaults(null) === 'object');
ok('undefined stored defaults yield the full set',
  Object.keys(resolveDefaults(undefined)).length === Object.keys(FEATURE_DEFAULTS).length);
ok(
  'a junk stored value is coerced, not passed through',
  resolveDefaults({ theme: 'neon' }).theme === FEATURE_DEFAULTS.theme,
  'an unknown theme must not reach the client'
);

// ---------------------------------------------------------------------------
section('2. music is a string on both sides');

ok(
  'the declared music default is a string',
  typeof FEATURE_DEFAULTS.music === 'string',
  'the old read fallback said `music: true` while the store holds "off"'
);
ok('resolveDefaults keeps music a string', typeof resolveDefaults({}).music === 'string');
ok('a boolean stored music is coerced to a string', typeof resolveDefaults({ music: true }).music === 'string');

// ---------------------------------------------------------------------------
section('3. the write path cannot silently forget a key');

const s1 = sanitizeDefaults({ jellyfish: true, theme: 'auto', music: 'random', extra: 'nope' });
ok(
  'the sanitised object carries every declared key',
  Object.keys(FEATURE_DEFAULTS).every((k) => k in s1.value),
  `missing: ${Object.keys(FEATURE_DEFAULTS).filter((k) => !(k in s1.value)).join(', ')}`
);
ok('an unknown key is reported, not just dropped', s1.ignored.includes('extra'));
ok('a known key is not reported as ignored', !s1.ignored.includes('jellyfish'));
ok('a valid theme is kept', s1.value.theme === 'auto');
ok('an absent boolean reads as false', sanitizeDefaults({}).value.jellyfish === false,
  'an unchecked box sends nothing; inheriting the old value would make it un-turn-off-able');
ok('an invalid theme falls back', sanitizeDefaults({ theme: 'neon' }).value.theme === FEATURE_DEFAULTS.theme);
ok('music is length-capped', sanitizeDefaults({ music: 'x'.repeat(500) }).value.music.length === 100);
ok('nothing ignored when the body is clean',
  sanitizeDefaults({ jellyfish: true }).ignored.length === 0);

// Anti-vacuous: prove ignored can actually be non-empty in a realistic case.
ok(
  'several unknown keys are all reported',
  sanitizeDefaults({ a: 1, b: 2, c: 3 }).ignored.length === 3,
  'if this ever reads 0 the reporting has become decorative'
);

// A default with no coercer must throw rather than quietly vanish.
ok(
  'every declared default has a coercer',
  (() => {
    try {
      sanitizeDefaults({});
      return true;
    } catch {
      return false;
    }
  })(),
  'sanitizeDefaults throws when a FEATURE_DEFAULTS key has no coercer'
);

// ---------------------------------------------------------------------------
section('4. server.js actually uses the shared module');

ok('server.js requires lib/featureDefaults', /require\(['"]\.\/lib\/featureDefaults['"]\)/.test(serverJs));
ok('the read path calls resolveDefaults', /resolveDefaults\(\s*settings\.defaults\s*\)/.test(serverJs));
ok('the write path calls sanitizeDefaults', /sanitizeDefaults\(\s*req\.body\.defaults\s*\)/.test(serverJs));
ok(
  'the old all-or-nothing fallback is gone',
  !/settings\.defaults\s*\|\|\s*\{/.test(serverJs),
  'that expression is what made a newly added key invisible until a save'
);
ok(
  'the settings PUT no longer answers an unqualified success',
  /res\.json\(\{\s*success:\s*true,\s*ignored/.test(serverJs),
  'reporting {success:true} while discarding fields is the pattern being removed'
);
ok('discarded top-level keys are computed', /ignoredKeys\s*=\s*Object\.keys\(req\.body\)/.test(serverJs));
ok('discarded keys are logged server-side', /Settings keys ignored/.test(serverJs));
ok(
  'the allowlist itself is retained',
  /ALLOWED_SETTINGS_KEYS/.test(serverJs),
  'the fix is to report the drop, not to stop filtering -- that would be mass assignment'
);
ok(
  'the CSRF token is not reported as an ignored setting',
  /TRANSPORT_KEYS/.test(serverJs),
  'otherwise every save would warn about a field it was never meant to store'
);

// ---------------------------------------------------------------------------
section('5. the client never reads a key the server does not send');

// Both the app and shared controls read resolved defaults. Every consumed key
// must exist server-side or silently becomes undefined, as musicLoggedIn did.
const clients = ['public/js/app.js', 'public/ui/animations.js'].map(file => ({
  file, source: fs.readFileSync(path.join(ROOT, file), 'utf8'),
}));
function clientReadKeys(source) {
  return [...new Set([...source.matchAll(/featureDefaults\.(\w+)/g)].map(match => match[1]))];
}
function undeclaredClientReads(source) {
  return clientReadKeys(source).filter(key => !Object.hasOwn(FEATURE_DEFAULTS, key));
}
const uniqueReads = [...new Set(clients.flatMap(client => clientReadKeys(client.source)))];

ok(
  'the scan found client reads to check',
  uniqueReads.length >= 3,
  `found ${uniqueReads.length} -- a scan matching nothing would pass the next assertion trivially`
);
for (const { file, source } of clients) {
  ok(`${file} has default reads to check`, clientReadKeys(source).length > 0);
  ok(
    `${file} only reads defaults declared by the server`,
    undeclaredClientReads(source).length === 0,
    `undeclared: ${undeclaredClientReads(source).join(', ')}`
  );
}
ok('CONTROL: an undeclared default in the shared runtime is rejected',
  undeclaredClientReads(clients[1].source + '\nfeatureDefaults.unregisteredDefault;')
    .includes('unregisteredDefault'));

ok('THEMES is the single list of valid themes', Array.isArray(THEMES) && THEMES.includes('dark'));
ok(
  'server.js does not keep its own theme list for defaults',
  !/\['light',\s*'dark',\s*'auto'\]\.includes\(req\.body\.defaults\.theme\)/.test(serverJs),
  'two theme lists that can disagree is the same drift in miniature'
);

// ---------------------------------------------------------------------------
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed === 0 ? 0 : 1;
