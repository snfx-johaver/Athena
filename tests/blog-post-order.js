// Blog post ordering -- the arrows in the admin editor, and the order a
// reader actually sees.
//
// Ordering is one decision written in five places: the SQL that reads posts,
// the SQL that seeds a new one, the arithmetic that moves a post one step, the
// route that authorises the move, and the list the editor draws. Any one of
// them can disagree with the others silently, and the failure is always the
// same shape -- the editor shows an order the site does not have. So the
// assertions here run the SHIPPED code (lib/postOrder.js directly, and the
// admin closures lifted out of public/js/admin.js into a vm sandbox) rather
// than a re-implementation, which would pass forever while the real code was
// broken. The same reason tests/kometa-sort.js and tests/music-logged-in.js
// are written this way.
//
// Five traps this file exists to catch:
//
//   1. NULLS SORT FIRST IN POSTGRES. `ORDER BY position ASC` puts every
//      unpositioned row at the TOP -- so a post that has never been reordered,
//      or one inserted by anything that skips the position, jumps the queue
//      on the public blog. The read clause must say NULLS LAST, and the JS
//      comparator that mirrors it must agree, or the editor and the site
//      disagree about the same list.
//
//   2. A SWAP IS NOT A MOVE. Swapping two rows' positions preserves ties and
//      gaps; with a tie the result falls back on the date tiebreak, and
//      the arrow appears to do nothing at all. The move renumbers densely.
//
//   3. NEW POSTS MUST STILL LAND AT THE TOP. Before this change the list was
//      newest-first, so the newest post led. An insert that leaves the
//      position absent, or sets it to MAX+1, silently moves new posts to the
//      bottom -- a behaviour change nobody asked for. That applies to every
//      path that inserts a blog post, not just the admin one.
//
//   4. THE WRITE PATH IS A MUTATION. It must carry requireAuth and verifyCsrf
//      like every other admin write, not just requireAuth.
//
//   5. THE POSITION MUST NOT BE CAST BLINDLY. It lives in jsonb, so
//      `(metadata->>'position')::int` throws on any row holding a non-numeric
//      value -- and because the expression is in the ORDER BY, one bad row
//      takes down the whole blog listing instead of sorting itself somewhere
//      silly. The read must be guarded by jsonb_typeof.
//
// Note there is deliberately NO migration to assert here. The position is
// stored in the metadata jsonb column that already exists on the deployed
// table, precisely so that no ALTER has to have run before this code ships.
// A test asserting a migration would be asserting the thing we chose not to do.
//
// Run: node tests/blog-post-order.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`); }
}
function same(a, b, name, detail) {
  ok(JSON.stringify(a) === JSON.stringify(b), name,
    detail || `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}

console.log('\nblog post ordering\n' + '\u2500'.repeat(52));

const postOrder = require('../lib/postOrder');

const DAL_JS = fs.readFileSync(path.join(ROOT, 'migrate/dal.js'), 'utf8');
const SERVER_JS = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const SOCIAL_ROUTER_JS = fs.readFileSync(path.join(ROOT, 'social/router.js'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');
const ADMIN_HTML = fs.readFileSync(path.join(ROOT, 'public/admin/index.html'), 'utf8');

// ---------------------------------------------------------------------------
// A. The read order -- traps 1 and 5
// ---------------------------------------------------------------------------
console.log('\n  the read order (lib/postOrder.js)');

ok(/ORDER BY/i.test(postOrder.ORDER_BY_SQL),
  'ORDER_BY_SQL is an ORDER BY clause (positive control)',
  'the assertions below would be checking an empty string');
ok(/NULLS\s+LAST/i.test(postOrder.ORDER_BY_SQL),
  'the read clause spells NULLS LAST',
  `Postgres sorts NULL FIRST for ASC, so an unpositioned post would lead the blog: ${postOrder.ORDER_BY_SQL}`);
ok(/metadata->>'position'/.test(postOrder.ORDER_BY_SQL),
  'the read clause takes the position out of the metadata jsonb',
  'a dedicated column would need an ALTER that cannot be assumed to have run in production');
ok(/ASC\s+NULLS\s+LAST/i.test(postOrder.ORDER_BY_SQL),
  'the position is ordered ascending');

// Trap 5: the cast has to be guarded. A bare ::int in an ORDER BY turns one
// malformed row into a 500 for the whole blog listing.
ok(/jsonb_typeof\(\s*metadata->'position'\s*\)\s*=\s*'number'/.test(postOrder.ORDER_BY_SQL),
  'the position cast is guarded by jsonb_typeof = number',
  `an unguarded cast throws on any non-numeric position and takes the blog down: ${postOrder.ORDER_BY_SQL}`);
ok(!/(?<!jsonb_typeof\([^)]*\)[^)]*)\(metadata->>'position'\)::(int|integer)\b/.test(postOrder.ORDER_BY_SQL),
  'the position is never cast to a bare int',
  'numeric tolerates a fractional position; int errors on one');

// The JS reader must agree with the SQL guard about what counts as a position,
// or the editor and the site disagree about which posts are placed.
same(postOrder.positionFrom({ position: 3 }), 3,
  'positionFrom reads a numeric position');
same(postOrder.positionFrom({ position: '3' }), null,
  'positionFrom rejects a string position, exactly as jsonb_typeof does',
  'the SQL guard skips a string "3"; if the JS accepted it the two would order differently');
same(postOrder.positionFrom({}), null, 'positionFrom tolerates metadata with no position');
same(postOrder.positionFrom(null), null, 'positionFrom tolerates null metadata');
same(postOrder.positionFrom({ position: null }), null, 'positionFrom tolerates a null position');

ok(/COALESCE\(published_at,\s*created_at\)\s+DESC/i.test(postOrder.ORDER_BY_SQL),
  'the read clause falls back to newest-first on published_at, then created_at',
  'published_at is NULL on a draft, so a bare published_at DESC leaves drafts in planner order');

// The comparator is the same rule expressed in JS. It has to agree with the SQL
// or the two halves of the feature order the same posts differently.
{
  const posts = [
    { id: 'c', position: null, date: '2024-03-01' },
    { id: 'a', position: 2, date: '2024-01-01' },
    { id: 'd', position: null, date: '2024-05-01' },
    { id: 'b', position: 1, date: '2024-02-01' },
  ];
  const sorted = posts.slice().sort(postOrder.comparePosts).map(p => p.id);
  same(sorted, ['b', 'a', 'd', 'c'],
    'comparePosts puts positioned posts first, then unpositioned newest-first',
    `NULLS LAST in SQL but not in JS means the editor and the site disagree: got ${sorted.join(',')}`);

  // Stated separately so a failure names the property rather than one row.
  const nullsLast = sorted.indexOf('a') < sorted.indexOf('c');
  ok(nullsLast, 'an unpositioned post never outranks a positioned one',
    'this is trap 1: NULL would sort to the very top of the public blog');
}

// ---------------------------------------------------------------------------
// B. The move arithmetic -- trap 2
// ---------------------------------------------------------------------------
console.log('\n  the move arithmetic (lib/postOrder.js)');

{
  const ids = ['a', 'b', 'c', 'd'];

  const up = postOrder.reorderIds(ids, 'c', 'up');
  ok(up.moved === true, 'moving up reports moved');
  same(up.ids, ['a', 'c', 'b', 'd'], 'moving up swaps with the previous entry');
  ok(up.from === 2 && up.to === 1, 'moving up reports the from/to indexes',
    `got from=${up.from} to=${up.to}`);

  const down = postOrder.reorderIds(ids, 'b', 'down');
  same(down.ids, ['a', 'c', 'b', 'd'], 'moving down swaps with the next entry');

  // The input must not be mutated: the DAL reads a locked list and then decides
  // whether to write, so a mutation before that decision would persist a move
  // the caller declined.
  same(ids, ['a', 'b', 'c', 'd'], 'reorderIds does not mutate its input');

  const top = postOrder.reorderIds(ids, 'a', 'up');
  ok(top.moved === false && top.reason === 'at_edge',
    'moving the first post up is a no-op, not an error',
    `got moved=${top.moved} reason=${top.reason}`);
  const bottom = postOrder.reorderIds(ids, 'd', 'down');
  ok(bottom.moved === false && bottom.reason === 'at_edge',
    'moving the last post down is a no-op, not an error',
    `got moved=${bottom.moved} reason=${bottom.reason}`);

  const missing = postOrder.reorderIds(ids, 'zzz', 'up');
  ok(missing.moved === false && missing.reason === 'not_found',
    'an unknown id is reported as not_found, so the route can answer 404',
    `got reason=${missing.reason}`);

  const bogus = postOrder.reorderIds(ids, 'a', 'sideways');
  ok(bogus.moved === false && bogus.reason === 'bad_direction',
    'an unknown direction is rejected, so the route can answer 400',
    `got reason=${bogus.reason}`);

  ok(postOrder.isDirection('up') && postOrder.isDirection('down'),
    'up and down are accepted directions (positive control)');
  ok(!postOrder.isDirection('UP') && !postOrder.isDirection('') && !postOrder.isDirection(null),
    'anything else is not a direction');
}

// Trap 2 in its own terms: after a move the positions must be dense 1..N, so
// there are no ties left for the created_at tiebreak to resolve unpredictably.
{
  const positions = postOrder.positionsFor(['x', 'y', 'z']);
  same(positions, [1, 2, 3], 'positionsFor renumbers densely from 1',
    'gaps and ties are what make a second click on the same arrow do nothing');
}

// A move followed by a re-read must be stable: applying the same move twice
// from the reordered list must not oscillate the post back.
{
  let ids = ['a', 'b', 'c'];
  ids = postOrder.reorderIds(ids, 'c', 'up').ids;   // a c b
  ids = postOrder.reorderIds(ids, 'c', 'up').ids;   // c a b
  same(ids, ['c', 'a', 'b'], 'repeated moves walk the post up one step at a time');
  const again = postOrder.reorderIds(ids, 'c', 'up');
  ok(again.moved === false, 'a post that reached the top stops there');
}

// ---------------------------------------------------------------------------
// C. The DAL -- one definition of the order, and trap 3
// ---------------------------------------------------------------------------
console.log('\n  the data layer (migrate/dal.js)');

ok(/require\(['"]\.\.\/lib\/postOrder['"]\)/.test(DAL_JS),
  'the DAL imports lib/postOrder rather than restating the clause',
  'a second copy of the ORDER BY is how the two halves drift apart');

// The posts.list() body, lifted so the assertions below cannot accidentally
// match some other query in the file.
const LIST_SRC = (/async list\(\)(?:(?!^  \},$)[^])*?FROM blog_posts[^]*?^  \},$/m.exec(DAL_JS) || [null])[0];
ok(typeof LIST_SRC === 'string' && /FROM blog_posts/.test(LIST_SRC),
  'posts.list() was lifted out of dal.js',
  'the method was renamed or reindented -- the assertions below would be vacuous');
if (LIST_SRC) {
  ok(/\$\{postOrder\.ORDER_BY_SQL\}/.test(LIST_SRC),
    'posts.list() orders by the shared clause',
    'an inline ORDER BY here is a second definition of the order');
  ok(/metadata/.test(LIST_SRC),
    'posts.list() selects metadata, which is where the position lives');
  ok(!/sort_order/.test(LIST_SRC),
    'posts.list() does not name a sort_order column',
    'that column does not exist on the deployed table; selecting it 500s every blog read');
}

// No stray ordering left anywhere near blog_posts. This is the assertion that
// catches a future edit that "helpfully" re-adds created_at DESC.
{
  // Comments are stripped first: this file and dal.js both discuss the old
  // `ORDER BY created_at DESC` in prose, and a scanner that reads prose as code
  // fails on its own documentation.
  const scanStrays = (src) => {
    const code = src.replace(/^\s*\/\/.*$/gm, '');
    const out = [];
    const re = /ORDER BY[^`'";]*/gi;
    let m;
    while ((m = re.exec(code)) !== null) {
      const before = code.slice(Math.max(0, m.index - 400), m.index);
      if (/blog_posts/.test(before) && !/postOrder\.ORDER_BY_SQL/.test(m[0])) {
        out.push(m[0].trim().slice(0, 60));
      }
    }
    return out;
  };

  // Anti-vacuous: a scanner that finds nothing in anything would make the real
  // assertion below green forever.
  ok(scanStrays('q(`SELECT * FROM blog_posts ORDER BY created_at DESC`)').length === 1,
    'the stray-order scanner detects an inline blog_posts ORDER BY (positive control)');
  ok(scanStrays('q(`SELECT * FROM frost_agents ORDER BY sort_order ASC`)').length === 0,
    'the stray-order scanner ignores other tables (negative control)');

  const strays = scanStrays(DAL_JS);
  ok(strays.length === 0,
    'no blog_posts query orders itself independently of the shared clause',
    `found: ${strays.join(' | ')}`);
}

// Trap 3.
const CREATE_SRC = (/async create\(post\)[^]*?^  \},$/m.exec(DAL_JS) || [null])[0];
ok(typeof CREATE_SRC === 'string' && /INSERT INTO blog_posts/.test(CREATE_SRC),
  'posts.create() was lifted out of dal.js');
if (CREATE_SRC) {
  ok(/position/.test(CREATE_SRC),
    'posts.create() sets a position instead of leaving it absent',
    'an absent position would drop new posts to the bottom of the list (NULLS LAST)');
  ok(/postOrder\.MIN_POSITION_SQL/.test(CREATE_SRC),
    'a new post is positioned above every existing one, via the shared expression',
    'the list used to be newest-first; new posts must still appear first');
  ok(/jsonb_set/.test(CREATE_SRC),
    'the position is merged into metadata rather than replacing it',
    'a plain assignment would wipe any other metadata the post carries');
  ok(!/MAX\(/i.test(CREATE_SRC),
    'a new post is NOT appended to the end',
    'that is trap 3 -- a silent change to where new posts land');
}

// The move must be atomic. Read-then-write without a lock lets two clicks
// interleave and produce an order neither of them asked for.
const MOVE_SRC = (/async move\(id, direction\)[^]*?^  \},$/m.exec(DAL_JS) || [null])[0];
ok(typeof MOVE_SRC === 'string' && MOVE_SRC.length > 100,
  'posts.move() was lifted out of dal.js');
if (MOVE_SRC) {
  ok(/BEGIN/.test(MOVE_SRC) && /COMMIT/.test(MOVE_SRC),
    'the move runs in a transaction');
  ok(/ROLLBACK/.test(MOVE_SRC),
    'the move rolls back when it cannot complete');
  ok(/FOR UPDATE/.test(MOVE_SRC),
    'the move locks the rows it read before renumbering them',
    'two concurrent clicks would otherwise both act on the same stale order');
  ok(/postOrder\.reorderIds/.test(MOVE_SRC),
    'the move delegates the arithmetic to the shared module',
    'a second copy of the swap is a second thing to keep in step');
}

// ---------------------------------------------------------------------------
// D. The route -- trap 4
// ---------------------------------------------------------------------------
console.log('\n  the write path (server.js)');

const ROUTE_SRC = (/app\.post\('\/api\/admin\/posts\/:id\/move'[^]*?^\}\);$/m.exec(SERVER_JS) || [null])[0];
ok(typeof ROUTE_SRC === 'string' && ROUTE_SRC.length > 80,
  'the move route was lifted out of server.js',
  'renamed or removed -- the guard assertions below would be vacuous');
if (ROUTE_SRC) {
  const head = ROUTE_SRC.slice(0, ROUTE_SRC.indexOf('=>'));
  ok(/requireAuth/.test(head),
    'the move route requires authentication',
    'reordering the public blog is a mutation; it cannot be open');
  ok(/verifyCsrf/.test(head),
    'the move route verifies CSRF like every other admin mutation',
    'trap 4: a cookie-authenticated POST with no CSRF check is forgeable cross-site');
  ok(/postOrder\.isDirection/.test(ROUTE_SRC),
    'the route validates the direction against the shared list');
  ok(/404/.test(ROUTE_SRC), 'an unknown post id answers 404');
  ok(/400/.test(ROUTE_SRC), 'a bad direction answers 400');
  ok(/audit\.log/.test(ROUTE_SRC),
    'a reorder is written to the audit log like other admin writes');
}

// Every other admin post mutation pairs the same two guards; this checks the new
// one did not become the odd one out.
{
  const guards = [...SERVER_JS.matchAll(/app\.(post|put|patch|delete)\('\/api\/admin\/posts[^']*',([^=]*)=>/g)]
    .map(m => ({ route: m[0].slice(0, 60), mw: m[2] }));
  const unguarded = guards.filter(g => !/requireAuth/.test(g.mw) || !/verifyCsrf/.test(g.mw));
  ok(guards.length >= 3 && unguarded.length === 0,
    'every /api/admin/posts mutation carries requireAuth + verifyCsrf',
    unguarded.length ? `unguarded: ${unguarded.map(u => u.route).join(' | ')}` : 'no routes matched -- the pattern needs updating');
}

// The public endpoint must not re-sort what the DAL ordered.
{
  const publicRoute = (/app\.get\('\/api\/posts'[^]*?^\}\);$/m.exec(SERVER_JS) || [null])[0];
  ok(typeof publicRoute === 'string', 'the public /api/posts route was located');
  ok(publicRoute && !/\.sort\(/.test(publicRoute),
    'the public posts endpoint does not re-sort the DAL result',
    'a second sort here is the editor and the site disagreeing, by construction');
}

// ---------------------------------------------------------------------------
// E. No migration -- the whole point of storing the position in metadata
// ---------------------------------------------------------------------------
console.log('\n  no migration is required');

// This is the inverse of a normal schema test. The deployed blog_posts table
// has no ordering column, and migrate/schema.sql is only applied by hand -- so
// code that SELECTs a new column can ship before the ALTER that creates it has
// ever run, and every blog read 500s. The metadata jsonb column already exists,
// which is why it was chosen. These assertions fail if someone "tidies up" by
// reintroducing a column.
{
  const SCHEMA_SQL = fs.readFileSync(path.join(ROOT, 'migrate/schema.sql'), 'utf8');
  ok(!/sort_order/i.test(SCHEMA_SQL.replace(/^\s*--.*$/gm, '')) || !/blog_posts[^;]*sort_order/is.test(SCHEMA_SQL),
    'schema.sql does not add an ordering column to blog_posts',
    'a column would have to have been migrated before this code shipped -- it cannot be assumed');
  ok(!/ALTER TABLE blog_posts[^;]*ADD COLUMN[^;]*(sort_order|position|display_order)/is.test(SCHEMA_SQL),
    'no ALTER introduces an ordering column',
    'the deployed table has none, and this feature must not depend on one appearing');
}

// Every path that INSERTs a blog post must seed a position, not just the admin
// one. An insert that skips it leaves the post unpositioned, and unpositioned
// sorts LAST -- so a post created through the social module would silently
// appear at the bottom of the public blog instead of the top.
{
  const inserts = [...SOCIAL_ROUTER_JS.matchAll(/INSERT INTO blog_posts[^`]*/g)].map(m => m[0]);
  ok(inserts.length >= 2,
    `the social module's blog_posts inserts were located (${inserts.length})`,
    'the pattern needs updating -- the assertion below would be vacuous');
  const unseeded = inserts.filter(sql => !/position/.test(sql));
  ok(unseeded.length === 0,
    'every social-module blog insert seeds a position',
    unseeded.length ? `unseeded: ${unseeded.map(s => s.slice(0, 70)).join(' | ')}` : '');

  ok(/postOrder\.MIN_POSITION_SQL/.test(SOCIAL_ROUTER_JS),
    'the social module seeds positions with the shared expression',
    'a second copy of "one above the top" is a second thing to keep in step');
  ok(/postOrder\.ORDER_BY_SQL/.test(SOCIAL_ROUTER_JS),
    "the social module's own blog list uses the shared order",
    'two admin surfaces listing the same posts in different orders is the drift this module exists to stop');
}

// ---------------------------------------------------------------------------
// F. The editor list, EXECUTED (public/js/admin.js)
//
// Reading the source is not enough here: the thing that breaks is the rendered
// list, so the shipped closures are run against stubs.
// ---------------------------------------------------------------------------
console.log('\n  the editor list, executed (public/js/admin.js)');

function lift(src, re, label) {
  const hit = re.exec(src);
  ok(hit !== null, `${label} was lifted out of admin.js`,
    'renamed or reindented -- the assertions that use it would be vacuous');
  return hit ? hit[0] : null;
}

const LOAD_POSTS_SRC = lift(ADMIN_JS, /^  async function loadPosts\(\)[^]*?^  \}$/m, 'loadPosts');
const MOVE_POST_SRC = lift(ADMIN_JS, /^  window\.movePost = async function[^]*?^  \};$/m, 'movePost');
const HEADERS_SRC = lift(ADMIN_JS, /^  function headers\(\)[^]*?^  \}$/m, 'headers');
const ESCAPE_SRC = lift(ADMIN_JS, /^  function escapeHtml\(str\)[^]*?^  \}$/m, 'escapeHtml');

// A DOM small enough to be obviously honest: innerHTML is captured as a string,
// and the buttons are recovered from it by pattern.
function editorSandbox(posts, opts) {
  const options = opts || {};
  const calls = [];
  const listEl = {
    innerHTML: '',
    querySelectorAll() {
      // The disable sweep in movePost. Return one stub per rendered arrow.
      const n = (listEl.innerHTML.match(/class="btn btn-secondary btn-move"/g) || []).length;
      return Array.from({ length: n }, () => ({ disabled: false }));
    },
  };
  const sandbox = {
    calls,
    csrfToken: 'test-csrf-token',
    console,
    JSON,
    document: {
      getElementById: (id) => (id === 'posts-list' ? listEl : null),
      createElement: () => {
        let text = '';
        return {
          set textContent(v) { text = String(v); },
          get innerHTML() {
            return text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
              .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
          },
        };
      },
    },
    fetch: (url, init) => {
      calls.push({ url, init });
      if (options.failMove && /\/move$/.test(url)) return Promise.reject(new Error('boom'));
      return Promise.resolve({ ok: true, json: async () => posts });
    },
    window: {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext([HEADERS_SRC, ESCAPE_SRC, LOAD_POSTS_SRC, MOVE_POST_SRC].join('\n'), sandbox);
  sandbox.listEl = listEl;
  return sandbox;
}

const READY = LOAD_POSTS_SRC && MOVE_POST_SRC && HEADERS_SRC && ESCAPE_SRC;

if (READY) {
  const POSTS = [
    { id: 'p1', title: 'First', date: '2024-01-01', published: true, position: 1 },
    { id: 'p2', title: 'Second', date: '2024-06-01', published: false, position: 2 },
    { id: 'p3', title: 'Third', date: '2024-03-01', published: true, position: 3 },
  ];

  const box = editorSandbox(POSTS);
  box.loadPosts().then(() => {
    const html = box.listEl.innerHTML;

    ok(/data-id="p1"/.test(html) && /data-id="p3"/.test(html),
      'the editor rendered the posts (positive control)',
      'nothing rendered -- the order assertions below would be vacuous');

    // THE assertion: the rendered order is the server's order, untouched. The
    // fixture's dates deliberately disagree with its positions, so a client
    // that sorted by date would produce p2, p3, p1 and fail here.
    const order = [...html.matchAll(/data-id="(p\d)"/g)].map(m => m[1]);
    same(order, ['p1', 'p2', 'p3'],
      'the editor list is rendered in the order the server sent',
      'a client-side sort makes the editor disagree with the public blog');

    ok(/movePost\('p1', 'up'\)/.test(html) && /movePost\('p1', 'down'\)/.test(html),
      'each row has an up and a down control');

    // The first row's up arrow and the last row's down arrow lead nowhere, and
    // an enabled control that does nothing reads as a bug.
    const rows = html.split('data-id=').slice(1);
    const firstUp = /movePost\('p1', 'up'\)[^>]*disabled/.test(rows[0]);
    const lastDown = /movePost\('p3', 'down'\)[^>]*disabled/.test(rows[2]);
    ok(firstUp, 'the first post cannot be moved up', 'the control is enabled but cannot do anything');
    ok(lastDown, 'the last post cannot be moved down', 'the control is enabled but cannot do anything');
    ok(!/movePost\('p2', 'up'\)[^>]*disabled/.test(rows[1]),
      'a middle post can be moved in both directions (positive control)');

    // A title with markup in it must not become markup in an aria-label.
    const evil = [{ id: 'x1', title: '<img src=x onerror=alert(1)>', date: '2024-01-01', published: false }];
    const evilBox = editorSandbox(evil);
    return evilBox.loadPosts().then(() => {
      ok(!/<img src=x/.test(evilBox.listEl.innerHTML),
        'a post title is escaped before it reaches the arrow labels',
        'the new aria-label interpolates the title -- unescaped it is stored XSS in the admin panel');
    });
  }).then(() => {
    // The move itself.
    const box2 = editorSandbox(POSTS);
    return box2.loadPosts()
      .then(() => { box2.calls.length = 0; return box2.movePost('p2', 'up'); })
      .then(() => {
        const move = box2.calls.find(c => /\/move$/.test(c.url));
        ok(!!move, 'movePost called the move endpoint (positive control)');
        if (move) {
          ok(move.url === '/api/admin/posts/p2/move',
            'the move goes to the post-specific endpoint', `got ${move.url}`);
          ok(move.init.method === 'POST', 'the move is a POST');
          ok(move.init.headers && move.init.headers['X-CSRF-Token'] === 'test-csrf-token',
            'the move carries the CSRF token',
            'the server verifies it -- a request without it is rejected and the arrow silently fails');
          same(JSON.parse(move.init.body), { direction: 'up' },
            'the move sends the direction the arrow means');
        }
        const reload = box2.calls.filter(c => c.url === '/api/admin/posts');
        ok(reload.length === 1,
          'the list is re-read from the server after a move',
          'an optimistic local swap would show an order the server may not have accepted');
      });
  }).then(() => {
    // And when the request fails, the editor must not be left showing a move
    // that never happened -- or with every arrow stuck disabled.
    const box3 = editorSandbox(POSTS, { failMove: true });
    return box3.loadPosts()
      .then(() => { box3.calls.length = 0; return box3.movePost('p2', 'up'); })
      .then(() => ok(false, 'a failed move should not reject into the caller'),
            () => {
              const reload = box3.calls.filter(c => c.url === '/api/admin/posts');
              ok(reload.length === 1,
                'a failed move still re-reads the list, so the editor shows the truth',
                'the finally block is what stops a rejected move leaving a half-updated list');
            });
  }).then(finish, (err) => {
    ok(false, 'the executed-editor section completed', err && err.message);
    finish();
  });
} else {
  finish();
}

// ---------------------------------------------------------------------------
// G. Cache busting -- the shipped bytes actually reach the browser
// ---------------------------------------------------------------------------
function finish() {
  console.log('\n  cache busting (public/admin/index.html)');

  const adminJs = /\/js\/admin\.js\?v=(\d+)/.exec(ADMIN_HTML);
  const adminCss = /\/css\/admin\.css\?v=(\d+)/.exec(ADMIN_HTML);
  ok(adminJs && Number(adminJs[1]) >= 33,
    'admin.js is referenced at v=33 or later',
    `this change edits admin.js; without a bump the browser keeps the cached copy (found v=${adminJs && adminJs[1]})`);
  ok(adminCss && Number(adminCss[1]) >= 15,
    'admin.css is referenced at v=15 or later',
    `this change edits admin.css (post-item-order, logs-table--compact) (found v=${adminCss && adminCss[1]})`);

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
}
