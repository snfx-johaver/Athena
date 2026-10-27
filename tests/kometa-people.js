// Regression probe for the Kometa people editor and log reader.
//
// These modules replace `kometa-web`, a LAN-only Python service that edited the
// same YAML file. Three classes of bug are in scope here, and each one is
// silent in a different way.
//
//   1. LOST MIRRORING. Each list is written to TWO blocks: the favourites go
//      into `Favourite <Kind>: include` AND into `Top <Kind>: exclude`. Every
//      favourite gets its own smart collection, so the generic Top collection
//      has to exclude those same people or Plex shows the same person twice.
//      Nothing in this repo can observe that. The only symptom is duplicate
//      collections in a media library, days later, and the natural "clean up"
//      refactor -- write the list once -- is exactly the bug.
//
//   2. COLLATERAL DAMAGE TO THE FILE. The file is hand-edited far more often
//      than it is edited by this UI. Parsing it with a YAML library and
//      re-serialising would produce semantically identical YAML and destroy the
//      `# ---` separators, the block comments and the key ordering, and the
//      diff would be several hundred lines wide. So the edit is a splice of a
//      located line range, and the assertions below are byte-identity
//      assertions on everything outside that range -- not "the result parses".
//
//   3. YAML INJECTION. The original wrote `indent + "- " + name` with no
//      escaping and no validation, from an endpoint that accepted any string.
//      "foo\n    - bar" silently added an entry; a longer payload could close
//      the list and redefine collection keys. That was survivable only because
//      the port was LAN-only and unauthenticated behind the LAN boundary. This
//      one is reachable from the internet -- authenticated, but reachable --
//      so the adversarial fixtures below are the point of the file, not a
//      footnote to it.
//
// Assertions are structural on purpose: they compare the parsed list against
// the exact expected array rather than counting entries, because a count is
// satisfied by the right number of wrong names.
//
// server.js calls server.listen() at module scope and cannot be required, so
// route hardening is asserted statically against the file's own text, which is
// the pattern the rest of the suite uses.
//
// Run: node tests/kometa-people.js

const fs = require('fs');
const path = require('path');

const people = require('../lib/kometaPeople');

const {
  MAX_NAME_LENGTH,
  MAX_LIST_LENGTH,
  PEOPLE_TARGETS,
  validateName,
  validateList,
  locateList,
  getList,
  setList,
  readPeople,
  setPeople,
  splitLines,
} = people;

let pass = 0, fail = 0;

function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? '\n      ' + detail : ''}`); }
}

function eq(actual, expected, name) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`); }
}

function same(actual, expected, name) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${b}\n      actual   ${a}`); }
}

const ROOT = path.join(__dirname, '..');
const SERVER_PATH = path.join(ROOT, 'server.js');

// ---------------------------------------------------------------------------
// The fixture. Shaped like the real file: external_templates preamble, banner
// comments, blank lines between collections, sibling keys above and below every
// list, and both the Favourite and the Top block for each kind.
// ---------------------------------------------------------------------------

const FIXTURE = [
  'external_templates:',
  '  file: config/workit/templates/templates.yml',
  '  template_variables:',
  '    collection_mode: hide',
  '',
  'dynamic_collections:',
  '  # -------------------------------------------------------',
  '  # FAVOURITE ACTORS (_131)',
  '  # -------------------------------------------------------',
  '  Favourite Actors:',
  '    type: actor',
  '    data:',
  '      depth: 5',
  '      limit: 1',
  '    include:',
  '      - Matthew Broderick',
  '      - Steve Buscemi',
  '      - Bill Murray',
  '    title_format: <<key_name>>',
  '    template:',
  '      - tmdb_person',
  '',
  '  # -------------------------------------------------------',
  '  # TOP ACTORS',
  '  # -------------------------------------------------------',
  '  Top Actors:',
  '    type: actor',
  '    data:',
  '      depth: 5',
  '      limit: 25',
  '    exclude:',
  '      - Matthew Broderick',
  '      - Steve Buscemi',
  '      - Bill Murray',
  '    title_format: <<key_name>>',
  '',
  '  # -------------------------------------------------------',
  '  # FAVOURITE DIRECTORS',
  '  # -------------------------------------------------------',
  '  Favourite Directors:',
  '    type: director',
  '    include:',
  '      - Wes Anderson',
  '      - Denis Villeneuve',
  '    title_format: <<key_name>>',
  '',
  '  Top Directors:',
  '    type: director',
  '    exclude:',
  '      - Wes Anderson',
  '      - Denis Villeneuve',
  '    title_format: <<key_name>>',
  '',
].join('\n');

const ACTORS = ['Matthew Broderick', 'Steve Buscemi', 'Bill Murray'];
const DIRECTORS = ['Wes Anderson', 'Denis Villeneuve'];

console.log('\nkometa people editor & log reader\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// Layer 1 -- reading.
// ---------------------------------------------------------------------------

const lines = splitLines(FIXTURE);

same(getList(lines, 'Favourite Actors', 'include'), ACTORS,
  'getList reads the favourite actors past the banner comments and nested keys');
same(getList(lines, 'Favourite Directors', 'include'), DIRECTORS,
  'getList reads the favourite directors');
same(getList(lines, 'Top Actors', 'exclude'), ACTORS,
  'getList reads the mirrored Top Actors exclusion');
same(readPeople(FIXTURE), { actors: ACTORS, directors: DIRECTORS },
  'readPeople returns exactly the two Favourite lists');

// `template:` is a sibling list one line below `title_format`. If locateList
// stopped at the first `- ` line after the key rather than at the key itself,
// the include range would swallow it and a save would delete the template.
same(getList(lines, 'Favourite Actors', 'template'), ['tmdb_person'],
  'a sibling list in the same collection is read on its own, not merged into include');

// --- The range must not run past the end of its own collection. `Top Actors`
// has no `include:`; the next `include:` in the file belongs to `Favourite
// Directors`. Finding it would silently edit the wrong collection. ---
eq(locateList(lines, 'Top Actors', 'include'), null,
  'a key absent from a collection is not satisfied by the next collection that has it');
eq(locateList(lines, 'Nonexistent Collection', 'include'), null,
  'an absent collection locates nothing');
same(getList(lines, 'Nonexistent Collection', 'include'), [],
  'reading an absent collection yields an empty list, not a throw');

// Quoting is legal YAML and appears in hand-edited files.
const QUOTED = splitLines([
  'dynamic_collections:',
  '  Favourite Actors:',
  '    include:',
  '      - "Peter O\'Toole"',
  "      - 'Bill Murray'",
  '      - Zoë Kravitz',
  '    title_format: <<key_name>>',
].join('\n'));
same(getList(QUOTED, 'Favourite Actors', 'include'), ["Peter O'Toole", 'Bill Murray', 'Zoë Kravitz'],
  'surrounding quotes are stripped and an accented name survives the round trip');

// ---------------------------------------------------------------------------
// Layer 2 -- writing is a splice, and everything else is untouched.
// ---------------------------------------------------------------------------

const REPLACEMENT = ['Tilda Swinton', 'Mads Mikkelsen'];
const spliced = setList(lines, 'Favourite Actors', 'include', REPLACEMENT);
const loc = locateList(lines, 'Favourite Actors', 'include');

same(spliced.slice(loc.itemStart, loc.itemStart + REPLACEMENT.length),
  ['      - Tilda Swinton', '      - Mads Mikkelsen'],
  'setList writes the new items at the indentation it found, not a guessed one');

// The byte-identity assertions. Everything above the splice and everything
// below it must survive character for character -- comments, separators,
// blank lines, sibling keys and the other three blocks.
ok(spliced.slice(0, loc.itemStart).join('\n') === lines.slice(0, loc.itemStart).join('\n'),
  'every line above the spliced range is byte-identical');
ok(spliced.slice(loc.itemStart + REPLACEMENT.length).join('\n') === lines.slice(loc.itemEnd).join('\n'),
  'every line below the spliced range is byte-identical');
ok(spliced.join('\n').includes('  # FAVOURITE ACTORS (_131)'),
  'the banner comment above the edited block survives');
ok(spliced.join('\n').includes('  # -------------------------------------------------------'),
  'the # --- separators survive');
same(getList(spliced, 'Favourite Actors', 'template'), ['tmdb_person'],
  'the sibling template list below the edited range is untouched');
same(getList(spliced, 'Top Actors', 'exclude'), ACTORS,
  'setList edits ONE block -- it does not mirror on its own');

// --- Defensive behaviour ported deliberately: an absent block leaves the file
// alone rather than creating it. A file restructured by hand should not
// silently acquire a block from a UI that guessed where it goes. ---
ok(setList(lines, 'Nonexistent Collection', 'include', REPLACEMENT).join('\n') === FIXTURE,
  'an absent collection leaves the document completely untouched');
ok(setList(lines, 'Top Actors', 'include', REPLACEMENT).join('\n') === FIXTURE,
  'an absent key leaves the document completely untouched');

// Growing and shrinking the list, since the splice length differs from the range.
const grown = setList(lines, 'Favourite Directors', 'include', ['A Name', 'B Name', 'C Name', 'D Name']);
same(getList(grown, 'Favourite Directors', 'include'), ['A Name', 'B Name', 'C Name', 'D Name'],
  'a longer list splices cleanly');
same(getList(grown, 'Top Directors', 'exclude'), DIRECTORS,
  'growing one block does not disturb the block below it');
const emptied = setList(lines, 'Favourite Directors', 'include', []);
same(getList(emptied, 'Favourite Directors', 'include'), [],
  'emptying a list removes every item');
ok(emptied.join('\n').includes('  Top Directors:'),
  'emptying a list does not consume the following collection');

// ---------------------------------------------------------------------------
// Layer 3 -- MIRRORING. All four blocks, or the change is wrong in Plex.
// ---------------------------------------------------------------------------

const NEW_ACTORS = ['Toni Collette', 'Brendan Gleeson', 'Zoë Kravitz'];
const NEW_DIRECTORS = ['Céline Sciamma', 'Bong Joon-ho'];
const mirrored = setPeople(FIXTURE, { actors: NEW_ACTORS, directors: NEW_DIRECTORS });
const mirroredLines = splitLines(mirrored.text);

same(getList(mirroredLines, 'Favourite Actors', 'include'), NEW_ACTORS,
  'mirroring writes Favourite Actors -> include');
same(getList(mirroredLines, 'Top Actors', 'exclude'), NEW_ACTORS,
  'mirroring writes Top Actors -> exclude (the duplicate-collection guard)');
same(getList(mirroredLines, 'Favourite Directors', 'include'), NEW_DIRECTORS,
  'mirroring writes Favourite Directors -> include');
same(getList(mirroredLines, 'Top Directors', 'exclude'), NEW_DIRECTORS,
  'mirroring writes Top Directors -> exclude (the duplicate-collection guard)');
same(mirrored.skipped, [], 'nothing is reported skipped when all four blocks exist');

// The pairing is as load-bearing as the count: an `include` written into a Top
// collection would exclude nobody and collect everybody.
same(PEOPLE_TARGETS.actors, [
  { collection: 'Favourite Actors', key: 'include' },
  { collection: 'Top Actors', key: 'exclude' },
], 'the actor mirror targets are Favourite/include and Top/exclude');
same(PEOPLE_TARGETS.directors, [
  { collection: 'Favourite Directors', key: 'include' },
  { collection: 'Top Directors', key: 'exclude' },
], 'the director mirror targets are Favourite/include and Top/exclude');

// A partial file must report what it could not apply rather than implying a
// full write.
const NO_TOP = FIXTURE.split('\n').filter((l, i, all) => {
  const start = all.indexOf('  Top Actors:');
  return i < start || i > all.indexOf('    title_format: <<key_name>>', start);
}).join('\n');
const partial = setPeople(NO_TOP, { actors: NEW_ACTORS, directors: NEW_DIRECTORS });
same(partial.skipped, ['Top Actors.exclude'],
  'a missing mirror block is named in `skipped`, not silently ignored');
same(getList(splitLines(partial.text), 'Favourite Actors', 'include'), NEW_ACTORS,
  'the blocks that do exist are still written when a mirror block is missing');

// Ordering is the whole point of a list the user drags around.
const REORDERED = ['Bill Murray', 'Matthew Broderick', 'Steve Buscemi'];
const reordered = setPeople(FIXTURE, { actors: REORDERED });
same(getList(splitLines(reordered.text), 'Favourite Actors', 'include'), REORDERED,
  'reordering is preserved exactly, in the order given');
same(getList(splitLines(reordered.text), 'Top Actors', 'exclude'), REORDERED,
  'the mirrored block is reordered identically');
same(getList(splitLines(reordered.text), 'Favourite Directors', 'include'), DIRECTORS,
  'omitting a list from the payload leaves that list alone');

// Line endings must survive: flipping the file to LF would rewrite every line
// in the diff and bury the actual change.
const crlf = setPeople(FIXTURE.replace(/\n/g, '\r\n'), { actors: NEW_ACTORS });
ok(crlf.text.includes('\r\n') && !/[^\r]\n/.test(crlf.text),
  'a CRLF document stays CRLF throughout');
ok(!setPeople(FIXTURE, { actors: NEW_ACTORS }).text.includes('\r'),
  'an LF document stays LF');

// ---------------------------------------------------------------------------
// Layer 4 -- ADVERSARIAL. The injection the original was open to.
// ---------------------------------------------------------------------------

// The exact payload from the threat model. Written raw it becomes two YAML
// entries; a longer one closes the list and redefines collection keys.
const INJECTION = 'foo\n    - bar';
eq(validateName(INJECTION).ok, false, 'a name containing a newline is refused');
eq(validateName(INJECTION).reason, 'contains a control character or line break',
  'the newline rejection names the newline, not "disallowed character"');
eq(validateName('foo\r\n- bar').ok, false, 'a CRLF injection is refused');
eq(validateName('foo\rbar').ok, false, 'a bare carriage return is refused');
eq(validateName('foo\tbar').ok, false, 'a tab is refused');
eq(validateName('foo\u0000bar').ok, false, 'a NUL byte is refused');
eq(validateName('foo\u001bbar').ok, false, 'an ESC byte is refused');
eq(validateName('foo\u0085bar').ok, false, 'a C1 control character (NEL) is refused');

// Proof rather than assertion: run the payload through the writer and show the
// list did not grow. validateList is the gate, so this asserts the gate holds.
const injected = validateList([...ACTORS, INJECTION]);
eq(injected.ok, false, 'a list containing an injection payload fails validation as a whole');
eq(injected.errors[0].index, 3, 'the failing entry is reported by index');
ok(injected.errors[0].value.length <= 120,
  'the rejected value is truncated before being echoed back');

// --- Leading YAML structural characters. The allowlist refuses these by
// requiring a letter or digit first, so it holds for characters nobody thought
// to enumerate. ---
for (const ch of ['-', ':', '#', '?', '&', '*', '!', '|', '>', '%', '@', '`', '"', "'", '[', '{', ',']) {
  eq(validateName(ch + 'Bill Murray').ok, false, `a name starting with ${JSON.stringify(ch)} is refused`);
}
// The same characters are also refused in the middle, which is where a
// leading-character-only check would let them through.
for (const ch of [':', '#', '&', '*', '!', '|', '>', '%', '@', '`', '"', '[', '{', ',']) {
  eq(validateName('Bill' + ch + 'Murray').ok, false, `a name containing ${JSON.stringify(ch)} is refused`);
}

eq(validateName('').ok, false, 'an empty name is refused');
eq(validateName('   ').ok, false, 'a whitespace-only name is refused');
eq(validateName('   ').reason, 'empty', 'a whitespace-only name is refused as empty');
eq(validateName(null).ok, false, 'a null name is refused');
eq(validateName(42).ok, false, 'a non-string name is refused');
eq(validateName({}).ok, false, 'an object name is refused');

eq(validateName('A'.repeat(MAX_NAME_LENGTH)).ok, true, `a name of exactly ${MAX_NAME_LENGTH} characters is accepted`);
eq(validateName('A'.repeat(MAX_NAME_LENGTH + 1)).ok, false, 'a name one character over the cap is refused');
eq(validateList(new Array(MAX_LIST_LENGTH).fill('Bill Murray')).ok, true,
  `a list of exactly ${MAX_LIST_LENGTH} entries is accepted`);
eq(validateList(new Array(MAX_LIST_LENGTH + 1).fill('Bill Murray')).ok, false,
  'a list one entry over the cap is refused');
eq(validateList('not an array').ok, false, 'a non-array list is refused');
eq(validateList({ 0: 'Bill Murray', length: 1 }).ok, false, 'an array-like object is refused');

// Real names must not be collateral damage -- a validator that refuses the
// user's actual data gets removed, and then so does the protection.
for (const name of [
  'Bill Murray', "Peter O'Toole", 'Zoë Kravitz', 'Renée Zellweger', 'Björn Andrésen',
  'Joseph Gordon-Levitt', 'Samuel L. Jackson', 'Bong Joon-ho', 'Céline Sciamma',
  '50 Cent', 'Robert Downey Jr.', 'Chloë Grace Moretz', '三池 崇史',
]) {
  eq(validateName(name).ok, true, `a real name is accepted: ${name}`);
}
eq(validateName('  Bill   Murray  ').name, 'Bill Murray',
  'surrounding whitespace is trimmed and internal runs collapsed');
same(validateList(['  Bill Murray  ', 'Tilda Swinton']).names, ['Bill Murray', 'Tilda Swinton'],
  'validateList returns the normalised names, which is what gets written');

// The end-to-end guarantee: a validated list cannot produce a document whose
// item count differs from the list length.
const clean = validateList(['Tilda Swinton', 'Mads Mikkelsen']);
const written = setPeople(FIXTURE, { actors: clean.names });
same(getList(splitLines(written.text), 'Favourite Actors', 'include'), clean.names,
  'a validated list writes exactly its own entries, one line each');

// ---------------------------------------------------------------------------
// Layer 7 -- route hardening, asserted against server.js itself.
// ---------------------------------------------------------------------------

const serverSrc = fs.readFileSync(SERVER_PATH, 'utf8');
const ROUTE_RE = /app\.(get|put|post|patch|delete)\(\s*'(\/api\/kometa[^']*)'\s*,([^)]*?)(?:async\s*)?\(req/g;

const routes = [];
let m;
while ((m = ROUTE_RE.exec(serverSrc)) !== null) {
  routes.push({ method: m[1], route: m[2], middleware: m[3] });
}

eq(routes.length, 24, 'all directly declared Kometa routes are found in server.js');
same(routes.map((r) => `${r.method.toUpperCase()} ${r.route}`), [
  'GET /api/kometa/people',
  'PUT /api/kometa/people',
  'GET /api/kometa/people-metrics',
  'GET /api/kometa/separators',
  'GET /api/kometa/separators/:filename',
  'GET /api/kometa/logs',
  'GET /api/kometa/logs/:name',
  'GET /api/kometa/collections',
  'GET /api/kometa/plex/status',
  'GET /api/kometa/plex/collection-index',
  'GET /api/kometa/definitions',
  'GET /api/kometa/config-summary',
  'GET /api/kometa/definitions/editor',
  'GET /api/kometa/definitions/editor/:id',
  'POST /api/kometa/definitions/editor/:id/preview',
  'PUT /api/kometa/definitions/editor/:id',
  'GET /api/kometa/jobs',
  'POST /api/kometa/jobs',
  'GET /api/kometa/jobs/:id',
  'GET /api/kometa/jobs/:id/log',
  'POST /api/kometa/jobs/:id/cancel',
  'GET /api/kometa/plex/library',
  'GET /api/kometa/plex/items',
  'GET /api/kometa/plex/poster',
], 'the directly parsed Kometa surface is exact; the multiline separator PUT is guarded separately');

for (const r of routes) {
  ok(/\brequireAuth\b/.test(r.middleware),
    `${r.method.toUpperCase()} ${r.route} carries requireAuth`);
  const startupRegistration = new RegExp(
    `^app\\.${r.method}\\(\\s*'${r.route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`,
    'm',
  );
  ok(startupRegistration.test(serverSrc),
    `${r.method.toUpperCase()} ${r.route} is registered at startup, not inside another request handler`);
}

// --- CSRF is only meaningful on state change, but it is REQUIRED there: the
// session cookie is sent automatically on a cross-site form post. ---
const mutating = routes.filter((r) => r.method !== 'get');
ok(mutating.length > 0, 'there is at least one mutating route to check');
for (const r of mutating) {
  ok(/\bverifyCsrf\b/.test(r.middleware),
    `${r.method.toUpperCase()} ${r.route} additionally carries verifyCsrf`);
}

// The read routes deliberately do not carry it; asserting that keeps the split
// intentional rather than accidental.
for (const r of routes.filter((x) => x.method === 'get')) {
  ok(!/\bverifyCsrf\b/.test(r.middleware),
    `${r.method.toUpperCase()} ${r.route} does not require CSRF (it is a read)`);
}

// --- The run trigger and the status poll were NOT ported. The original drove
// them through the Docker socket, which is root-equivalent on the NAS; that
// was tolerable on a LAN-only port and is not tolerable on an internet-facing
// host. This asserts the decision so a later "restore parity" change has to
// delete an assertion that explains why. ---
ok(!/\/api\/kometa\/run/.test(serverSrc),
  'no /api/kometa/run route exists -- the Docker-socket run trigger was deliberately not ported');
ok(!/\/api\/kometa\/status/.test(serverSrc),
  'no /api/kometa/status route exists -- the busy poll went with it');
ok(!/dockerode|\/var\/run\/docker\.sock/.test(serverSrc),
  'server.js has no Docker socket dependency');

// The three paths must be environment-driven, or a fresh clone and CI break on
// files that only exist on the NAS.
for (const key of ['KOMETA_PEOPLE_FILE', 'KOMETA_LOGS_DIR', 'KOMETA_BACKUP_DIR']) {
  ok(new RegExp(`process\\.env\\.${key}`).test(serverSrc), `${key} is read from the environment`);
  ok(fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8').includes(key),
    `${key} is documented in .env.example`);
}

// ---------------------------------------------------------------------------
// Layer 8 -- the admin template picker.
//
// The first version of this feature shipped every server route, the client
// module, the CSS and 185 assertions, and was still unusable: the section it
// renders can only be created from the admin UI's template picker, the picker
// is a static list of cards in public/admin/index.html, and no admin file was
// touched at all. The page could not be added. Nothing failed, because nothing
// looked.
//
// A template is only reachable if THREE things line up, so all three are
// asserted. The authOnly default is the one that matters most: a Kometa section
// created without it is served to anonymous visitors by publicContentView(),
// and it exposes a Plex library editor.
// ---------------------------------------------------------------------------

const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'public/admin/index.html'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');

ok(/data-template="kometa"/.test(ADMIN_HTML),
  'the picker offers the Media card under the stable kometa template key',
  'without a card the section cannot be created and the feature is unreachable');
ok(/data-template="kometa"[\s\S]{0,500}<span class="template-name">Media<\/span>/.test(ADMIN_HTML),
  'the admin template is visibly named Media');
ok(/\bkometa:\s*\{[\s\S]{0,120}title:\s*'<p>Media<\/p>'/.test(ADMIN_JS),
  'new Media sections receive the Media default title without rekeying kometa');

const KOMETA_CARD = /<div class="template-card" data-template="kometa"([^>]*)>/.exec(ADMIN_HTML);
ok(KOMETA_CARD, 'the Kometa card is a .template-card, which is what the click handler matches');
ok(KOMETA_CARD && !/data-builtin-id/.test(KOMETA_CARD[1]),
  'the Kometa card carries no data-builtin-id, matching Command',
  'data-builtin-id would make it a fixed-id singleton and suppress its editor block');

// Deliberate: Command has no data-builtin-id either. Assert the precedent so
// this stays a matched pair rather than a coincidence.
const COMMAND_CARD = /<div class="template-card" data-template="command"([^>]*)>/.exec(ADMIN_HTML);
ok(COMMAND_CARD && !/data-builtin-id/.test(COMMAND_CARD[1]),
  'Command carries no data-builtin-id either -- Kometa follows it, not the builtins');

const AUTH_ONLY = /const authOnlyTemplates = new Set\(\[([^\]]*)\]\)/.exec(ADMIN_JS);
ok(AUTH_ONLY, 'admin.js declares the authOnly template set');
ok(AUTH_ONLY && /'kometa'/.test(AUTH_ONLY[1]),
  'a new Kometa section defaults to authOnly',
  'SECURITY: without this the Plex people editor is created as a public section');
ok(AUTH_ONLY && /'command'/.test(AUTH_ONLY[1]),
  'Command is still in the authOnly set, so the addition did not displace it');

ok(/\bkometa:\s*\{/.test(ADMIN_JS),
  'admin.js has templateDefaults for kometa',
  'without an entry it silently falls back to templateDefaults.text');

// The client must exempt kometa from having its stored body painted over the
// rendered UI, exactly as it does for command.
const APP_JS = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
const SELF_RENDERING = /SELF_RENDERING_TEMPLATES\s*=\s*new Set\(\[([^\]]*)\]\)/.exec(APP_JS);
ok(SELF_RENDERING, 'app.js declares the self-rendering template set');
ok(SELF_RENDERING && /'kometa'/.test(SELF_RENDERING[1]),
  'kometa is self-rendering, so its stored body is not painted over the UI');
ok(SELF_RENDERING && /'command'/.test(SELF_RENDERING[1]),
  'command is still self-rendering');

// --- The asset-versioning guard is bidirectional in spirit: changing admin.js
// without bumping its ?v= leaves every admin browser on the cached copy, which
// for this change means the picker card exists but clicking it creates a
// PUBLIC section. Assert the reference exists at all, so a future edit that
// drops it is caught here as well as by the guard. ---
ok(/\/js\/admin\.js\?v=\d+/.test(ADMIN_HTML),
  'admin.js is referenced with a ?v= so the picker change can actually reach a browser');

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
