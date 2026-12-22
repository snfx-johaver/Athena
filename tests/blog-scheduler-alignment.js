// Blog/scheduler alignment: the LinkedIn URL write-back and the shared title.
//
// TWO DEFECTS, ONE SUITE. They are here together because they are the same
// defect seen from two ends -- the scheduler's "Blog" target and the admin blog
// creator write to the SAME `blog_posts` table by different routes, and the
// routes disagreed:
//
//   1. THE EMPTY linkedin_url. Verified in production on 2026-09-02: blog post
//      bc6636cf ("AI Loop #9") was created at 21:52:04.107 with linkedin_url
//      EMPTY, its social twin 37c227dd published two seconds later, and
//      publish_logs recorded provider_post_id 'urn:li:share:7501034244648062976'.
//      The URL existed. Nothing wrote it back.
//
//      It CANNOT be fixed in either save handler. POST /publish-now only
//      enqueues a BullMQ job; the real publish happens later in the worker. At
//      save time the URL does not exist yet. So the fix is a write-back in the
//      worker, and it needs the blog post's id to have survived the trip --
//      which is why the id now rides in social_posts.metadata.
//
//   2. THE DERIVED TITLE. The scheduler had no Title field and split one off
//      the first line of the content; the admin creator has had one all along
//      and composes it INTO the first line with composeLinkedInPost. Same
//      table, two rules. Now both compose, and the server prefers a supplied
//      title while still deriving one for clients that send none.
//
// WHY SOME ASSERTIONS ARE STRUCTURAL. The no-clobber guard is a SQL WHERE
// clause; no fake pool can enforce it, because a fake that enforced it would be
// testing the fake. So the guard is pinned as source text on the real query,
// and the surrounding behaviour -- convert, skip, contain failures -- is
// exercised against the real exported function. Where source is matched it is
// matched structurally rather than by literal prose, because a literal-text
// probe in this repo once degraded to green while skipping 13 assertions.
//
// Run: node tests/blog-scheduler-alignment.js

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createRequire } = require('node:module');

async function testCanonicalSocialSchema() {
  const { PGlite } = require('@electric-sql/pglite');
  const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
  const { socialSchemaSection } = require('../migrate/socialSchema');
  const schema = fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8');
  const filename = path.join(__dirname, '..', 'social', 'db.js');
  const source = fs.readFileSync(filename, 'utf8');
  for (const broken of [
    schema.replace('-- >>> SOCIAL BLOG BEGIN', '-- missing'),
    schema + '\n-- >>> SOCIAL BLOG BEGIN',
    schema + '\n-- <<< SOCIAL BLOG END',
    '-- <<< SOCIAL BLOG END\n-- >>> SOCIAL BLOG BEGIN\nSELECT 1;',
    '-- >>> SOCIAL BLOG BEGIN\n-- <<< SOCIAL BLOG END',
  ]) assert.throws(() => socialSchemaSection('BLOG', broken), /canonical social schema section/);
  assert.throws(() => socialSchemaSection('PLATFORM'), /Unknown social schema section/);

  for (const scenario of ['boot-first', 'central-first', 'legacy', 'vector-denied']) {
    const db = new PGlite({ extensions: { uuid_ossp } });
    const queries = [], warnings = [];
    try {
      await db.waitReady;
      if (scenario === 'central-first') await db.exec(schema);
      if (scenario === 'legacy') {
        await db.exec(`CREATE EXTENSION "uuid-ossp";
          CREATE TABLE social_users (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
            session_username VARCHAR(255) UNIQUE NOT NULL, display_name VARCHAR(255),
            created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW());
          CREATE TABLE blog_posts (id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
            user_id UUID REFERENCES social_users(id) ON DELETE SET NULL,
            title VARCHAR(500) NOT NULL, slug VARCHAR(500) UNIQUE, excerpt TEXT, content TEXT,
            published BOOLEAN DEFAULT false, published_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW());
          INSERT INTO blog_posts(title,content) VALUES ('Retained','Existing content');`);
      }
      const context = {
        module: { exports: {} }, process,
        console: { log() {}, warn: (...args) => warnings.push(args.join(' ')), error: console.error },
        require: name => name === 'pg' ? { Pool: class {
          on() {}
          async query(sql) {
            queries.push(sql);
            if (scenario === 'vector-denied' && sql.includes('CREATE EXTENSION IF NOT EXISTS "vector"')) {
              throw new Error('planted extension permission denial');
            }
            await db.exec(sql);
            return { rows: [] };
          }
        } } : createRequire(filename)(name),
      };
      vm.runInNewContext(source, context, { filename });
      await context.module.exports.migrate();
      await context.module.exports.migrate();
      assert.equal(queries[0], 'CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
      assert.equal(queries[1], 'CREATE EXTENSION IF NOT EXISTS "vector"');
      assert.equal(queries[2], socialSchemaSection('USERS'));
      assert(queries.indexOf(socialSchemaSection('BLOG')) > queries.findIndex(sql => sql.includes('CREATE TABLE IF NOT EXISTS publish_logs')));
      assert(queries.indexOf(socialSchemaSection('BLOG UPGRADE')) > queries.indexOf(socialSchemaSection('BLOG')));
      for (const table of ['reader_feeds', 'reader_entries', 'reader_editions', 'reader_books', 'reader_book_notes', 'social_accounts', 'social_posts', 'publish_logs']) {
        assert.equal((await db.query('SELECT to_regclass($1)::text AS name', [table])).rows[0].name, table);
      }
      if (scenario !== 'central-first') {
        assert.equal((await db.query("SELECT to_regclass('frost_boards') AS name")).rows[0].name, null,
          'Social startup must not apply platform DDL');
      }
      assert.equal((await db.query("SELECT to_regclass('embeddings') AS name")).rows[0].name, null);
      assert.equal(warnings.length, 2, 'Optional extension failure stays explicit on every boot');
      if (scenario === 'legacy') {
        assert.equal((await db.query("SELECT content FROM blog_posts WHERE title='Retained'")).rows[0].content, 'Existing content');
      }
      await db.query("INSERT INTO blog_posts(title,linkedin_url,author_id,metadata) VALUES ($1,$2,NULL,$3)",
        ['New post', 'https://example.invalid/post', { retained: true }]);
      await db.exec(schema);
      await context.module.exports.migrate();
      assert.deepEqual((await db.query("SELECT metadata FROM blog_posts WHERE title='New post'")).rows[0].metadata, { retained: true });
      await assert.rejects(db.exec('CREATE TABLE planted_broken (id missing_social_type)'));
    } finally {
      await db.close();
    }
  }
  // Record SQL dispatch only; the offline PostgreSQL engine does not bundle pgvector.
  const dispatched = [];
  let rejectSql = '';
  const context = {
    module: { exports: {} }, process, console: { log() {}, warn() {}, error: console.error },
    require: name => name === 'pg' ? { Pool: class {
      on() {}
      async query(sql) {
        dispatched.push(sql);
        if (sql === rejectSql) throw new Error('planted required DDL failure');
        return { rows: [] };
      }
    } } : createRequire(filename)(name),
  };
  vm.runInNewContext(source, context, { filename });
  await context.module.exports.migrate();
  assert(dispatched.includes(socialSchemaSection('EMBEDDINGS')));
  assert(dispatched.indexOf(socialSchemaSection('EMBEDDINGS INDEXES')) > dispatched.indexOf(socialSchemaSection('EMBEDDINGS')));
  rejectSql = socialSchemaSection('BLOG UPGRADE');
  await assert.rejects(context.module.exports.migrate(), /planted required DDL failure/);
  rejectSql = 'CREATE EXTENSION IF NOT EXISTS "uuid-ossp"';
  await assert.rejects(context.module.exports.migrate(), /planted required DDL failure/);
}

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`); }
}
function eq(actual, expected, name) {
  ok(actual === expected, name, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const { recordLinkedInUrl } = require('../social/queue');
const { createBlogCrossPost, resolveBlogTitleAndContent } = require('../social/router');
const formatter = require('../public/utils/linkedinFormatter');

const PROD_URN = 'urn:li:share:7501034244648062976';
const PROD_URL = 'https://www.linkedin.com/feed/update/' + PROD_URN;
const BLOG_ID = 'bc6636cf-0000-4000-8000-000000000000';

// A pool stand-in that records what it was asked to do. It deliberately does
// NOT interpret SQL: the guard is asserted as text below, and a fake that
// pretended to apply WHERE clauses would only be testing itself.
function fakeDb(behaviour) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (behaviour === 'throw') throw new Error('connection terminated unexpectedly');
      // Postgres reports 0 rows when the guard rejects the update.
      return { rowCount: behaviour === 'guarded' ? 0 : 1, rows: [] };
    },
  };
}

async function main() {
  console.log('\nBlog/scheduler alignment\n' + '\u2500'.repeat(52));

  // Anti-vacuous. All three are reached through module exports that a refactor
  // could quietly drop, leaving every assertion below calling `undefined`.
  ok(typeof recordLinkedInUrl === 'function', 'social/queue.js exports recordLinkedInUrl');
  ok(typeof resolveBlogTitleAndContent === 'function', 'social/router.js exports resolveBlogTitleAndContent');
  ok(typeof createBlogCrossPost === 'function', 'social/router.js exports createBlogCrossPost');
  ok(typeof formatter.composeLinkedInPost === 'function', 'the shared formatter exposes composeLinkedInPost');

  // -------------------------------------------------------------------------
  // A. recordLinkedInUrl -- the write-back itself
  // -------------------------------------------------------------------------
  console.log('\n  A. recordLinkedInUrl');

  {
    const db = fakeDb();
    const written = await recordLinkedInUrl(db, BLOG_ID, PROD_URN);
    eq(written, PROD_URL, 'the production URN is written back as its canonical URL');
    eq(db.calls.length, 1, 'exactly one statement is issued');
    if (db.calls.length) {
      const { sql, params } = db.calls[0];
      ok(/UPDATE\s+blog_posts/i.test(sql), 'the statement updates blog_posts');
      ok(/SET[\s\S]*linkedin_url\s*=\s*\$1/i.test(sql), 'linkedin_url is set from $1');
      ok(/updated_at\s*=\s*NOW\(\)/i.test(sql), 'updated_at is bumped alongside it');
      ok(/WHERE[\s\S]*\bid\s*=\s*\$2/i.test(sql), 'the row is selected by id from $2');
      eq(params[0], PROD_URL, '$1 is the converted URL, not the raw URN');
      eq(params[1], BLOG_ID, '$2 is the blog post id');

      // THE GUARD, on the query the function actually ran. This is the
      // "never clobber a non-empty linkedin_url" case: a hand-pasted URL, or
      // one written by an earlier attempt of this same job, must survive. The
      // worker retries with backoff, so a repeat run is normal, not an edge
      // case. Whitespace is collapsed so reformatting the SQL is fine and
      // deleting the clause is not.
      const flat = String(sql).replace(/\s+/g, ' ');
      ok(/AND \(linkedin_url IS NULL OR linkedin_url = ''\)/.test(flat),
        "the UPDATE carries the AND (linkedin_url IS NULL OR linkedin_url = '') guard",
        'without it a hand-pasted URL is clobbered on every publish and every retry');
    }
  }

  console.log('\n  A2. the cases where nothing may be written');

  // Each of these must issue NO statement at all. "Writes the wrong thing" and
  // "writes an empty string over a good value" are the two ways this feature
  // could be worse than not existing.
  const SKIPS = [
    ['no blog post id -- a scheduler-only post', fakeDb(), null, PROD_URN],
    ['an undefined blog post id', fakeDb(), undefined, PROD_URN],
    ['an empty blog post id', fakeDb(), '', PROD_URN],
    ['no db handle', null, BLOG_ID, PROD_URN],
    ['a provider id that is not a URN', fakeDb(), BLOG_ID, '12345'],
    ['a provider id that merely contains a URN', fakeDb(), BLOG_ID, 'created ' + PROD_URN],
    ['an empty provider id', fakeDb(), BLOG_ID, ''],
    ['a null provider id', fakeDb(), BLOG_ID, null],
    ['a URL where a URN was expected', fakeDb(), BLOG_ID, PROD_URL],
    ['a person URN', fakeDb(), BLOG_ID, 'urn:li:person:7501034244648062976'],
  ];
  for (const [name, db, blogId, providerId] of SKIPS) {
    const written = await recordLinkedInUrl(db, blogId, providerId);
    eq(written, '', `${name}: nothing is written`);
    if (db && db.calls) eq(db.calls.length, 0, `${name}: no statement is issued`);
  }

  console.log('\n  A3. a failed write-back must not fail the publish');

  {
    // The post really did go out. Rejecting here would fail the BullMQ job, and
    // the retry would publish to LinkedIn a SECOND time -- turning a cosmetic
    // missing link into a duplicate public post.
    const db = fakeDb('throw');
    let threw = false;
    let written = 'unset';
    try { written = await recordLinkedInUrl(db, BLOG_ID, PROD_URN); } catch { threw = true; }
    ok(!threw, 'a throwing database does not propagate out of recordLinkedInUrl',
      'the publish job would retry and post to LinkedIn twice');
    eq(written, '', 'a failed write-back reports that it wrote nothing');
    eq(db.calls.length, 1, 'the failure happened at the statement, not before it');
  }

  {
    // Postgres applies the guard and reports 0 rows. That is a normal outcome --
    // the author already had a URL there -- not an error.
    const db = fakeDb('guarded');
    let threw = false;
    try { await recordLinkedInUrl(db, BLOG_ID, PROD_URN); } catch { threw = true; }
    ok(!threw, 'a guard-rejected update (0 rows) is not treated as a failure',
      'a post whose URL was pasted by hand publishes normally');
  }

  // -------------------------------------------------------------------------
  // B. The worker call site -- the write-back is useless if nothing calls it
  // -------------------------------------------------------------------------
  console.log('\n  B. the worker call site (social/queue.js)');

  const QUEUE_SRC = fs.readFileSync(path.join(ROOT, 'social/queue.js'), 'utf8');

  // Located by the call rather than by surrounding prose, then read as a whole
  // line so the arguments can be checked.
  const CALL_LINE = (/^.*await recordLinkedInUrl\(.*$/m.exec(QUEUE_SRC) || [''])[0];
  ok(CALL_LINE.includes('recordLinkedInUrl('),
    'the write-back is called from the worker',
    'the function exists but nothing invokes it -- the bug would be unfixed');
  ok(/post\.metadata\s*&&\s*post\.metadata\.blogPostId/.test(CALL_LINE),
    'the blog post id comes from social_posts.metadata.blogPostId',
    'that is the only place the link between the two rows is recorded');
  ok(/result\.postId/.test(CALL_LINE),
    'the provider post id comes from the publish result');

  // The call must be inside the success path and gated on the platform.
  // Instagram returns a postId too, and it is not a LinkedIn URN.
  const callAt = QUEUE_SRC.indexOf(CALL_LINE);
  const GATE = QUEUE_SRC.slice(Math.max(0, callAt - 400), callAt);
  ok(/result\.platform\s*===\s*'linkedin'/.test(GATE),
    "the write-back is gated on result.platform === 'linkedin'",
    'an Instagram post id would otherwise be handed to a LinkedIn URN parser');

  // Ordering rather than a fixed window: the success log must already have run.
  // A write-back before it would link to a post whose publish had not yet been
  // confirmed, and one in the catch block would link to a post that never went out.
  const successLogAt = QUEUE_SRC.search(/INSERT INTO publish_logs[^`]*'published'/i);
  ok(successLogAt > -1 && callAt > successLogAt,
    'the write-back sits after the success log, not in the failure path',
    'a failed publish must not produce a link to a post that does not exist');

  // -------------------------------------------------------------------------
  // C. The id has to be recorded in the first place (social/router.js)
  // -------------------------------------------------------------------------
  console.log('\n  C. recording the blog post id (social/router.js)');

  const ROUTER_SRC = fs.readFileSync(path.join(ROOT, 'social/router.js'), 'utf8');

  // The POST /api/posts handler, lifted from its declaration to the matching
  // close at the same indent.
  const POST_HANDLER = (/^router\.post\('\/api\/posts',[^]*?^\}\);$/m.exec(ROUTER_SRC) || [''])[0];
  ok(POST_HANDLER.length > 500,
    'POST /api/posts was lifted out of social/router.js',
    'the assertions below would be vacuous');

  const BLOG_HELPER = (/^async function createBlogCrossPost\([^]*?^\}$/m.exec(ROUTER_SRC) || [''])[0];
  ok(BLOG_HELPER.length > 500,
    'the shared blog cross-post creator was lifted out of social/router.js',
    'the assertions below would be vacuous');
  ok(/INSERT INTO blog_posts[^`]*RETURNING id/i.test(BLOG_HELPER),
    'the blog_posts INSERT returns the new id',
    'without it there is nothing to record and the write-back can never fire');
  ok(/INSERT INTO blog_posts \([^)]*linkedin_url/i.test(BLOG_HELPER),
    'the blog_posts INSERT persists linkedin_url',
    'the scheduler path never set it at all -- that was half the original defect');
  ok(/metadata\.blogPostId\s*=\s*blogPostId/.test(POST_HANDLER),
    'the blog post id is put into social_posts.metadata',
    'this is the link the worker reads back');
  ok(/validateLinkedInUrl\(linkedInUrl\)/.test(POST_HANDLER),
    'the supplied LinkedIn URL goes through the shared validator',
    'this path had no validation at all');

  // ORDERING. The blog insert must come BEFORE the social insert, because the
  // id rides in the social insert's metadata. If they are ever swapped back the
  // metadata silently loses blogPostId and the write-back stops firing, with no
  // error anywhere.
  const blogAt = POST_HANDLER.search(/createBlogCrossPost\(/);
  const socialAt = POST_HANDLER.search(/INSERT INTO social_posts/i);
  ok(blogAt > -1 && socialAt > -1 && blogAt < socialAt,
    'the blog_posts INSERT runs before the social_posts INSERT',
    'the id must exist before the metadata that carries it is written');

  // ...and the admin path, which is the one that produced the production bug,
  // supplies an id for an ALREADY-SAVED post.
  ok(/validateBlogPostId\(req\.body\.blogPostId\)/.test(POST_HANDLER),
    'a client-supplied blogPostId is accepted and validated',
    'the admin editor cross-posts a post it has already saved');
  ok(/function validateBlogPostId/.test(ROUTER_SRC) && /UUID_PATTERN/.test(ROUTER_SRC),
    'the supplied id is constrained to a UUID',
    'it reaches a query as the identifier of a row the caller names');

  // EDITING must not sever the link. PUT /api/posts/:id replaces the whole
  // metadata document, so a blogPostId that is not explicitly carried forward
  // is dropped -- and then the write-back silently stops working for any post
  // the author touched before it went out, which is the common case.
  const PUT_HANDLER = (/^router\.put\('\/api\/posts\/:id',[^]*?^\}\);$/m.exec(ROUTER_SRC) || [''])[0];
  ok(PUT_HANDLER.length > 500,
    'PUT /api/posts/:id was lifted out of social/router.js',
    'the assertions below would be vacuous');
  ok(/if \(blogPostId\) metadata\.blogPostId\s*=\s*blogPostId/.test(PUT_HANDLER),
    'editing a post carries its blogPostId forward',
    'the metadata document is replaced wholesale; an unlisted key is dropped');
  ok(/\bpostToBlog\b/.test(PUT_HANDLER)
    && /postToBlog\s*&&\s*!blogPostId/.test(PUT_HANDLER)
    && /createBlogCrossPost\(/.test(PUT_HANDLER),
    'editing an unlinked draft with Blog selected creates and records the blog cross-post',
    'Frost-created drafts otherwise publish socially with no blog row for the worker to reveal');
  ok(/title:\s*normalizeBlogTitle\(title\)/.test(PUT_HANDLER)
    && /linkedInUrl:\s*validateLinkedInUrl\(linkedInUrl\)/.test(PUT_HANDLER),
    'editing a post persists the title and the validated LinkedIn URL');

  {
    const calls = [];
    const id = '9d37f0aa-0000-4000-8000-000000000000';
    const db = {
      async query(sql, params) {
        calls.push({ sql, params });
        return { rows: [{ id }] };
      },
    };
    const created = await createBlogCrossPost(db, {
      userId: 'user-1',
      text: 'A linked draft\n\nBody text.',
      title: 'A linked draft',
      mediaUrls: ['/uploads/draft.png'],
      scheduledAt: '2026-10-07T07:00:00.000Z',
      linkedInUrl: '',
    });
    eq(created, id, 'creating a blog cross-post returns the durable row id');
    eq(calls.length, 1, 'creating a blog cross-post issues one insert');
    if (calls.length) {
      ok(/INSERT INTO blog_posts/i.test(calls[0].sql), 'the helper inserts into blog_posts');
      eq(calls[0].params[5], false, 'a scheduled blog cross-post starts unpublished');
      eq(calls[0].params[6], null, 'a scheduled blog cross-post has no premature publication date');
    }
  }

  // -------------------------------------------------------------------------
  // D. Title composition -- one rule for both write paths
  // -------------------------------------------------------------------------
  console.log('\n  D. title composition');

  // The rule, stated once: LinkedIn has no title field, so the title IS the
  // first line. composeLinkedInPost is what puts it there, and splitLinkedInPost
  // is the inverse the server used to apply blindly.
  const TITLE = 'AI Loop #9';
  const BODY = 'The ninth loop.\n\nStill looping.';
  const composed = formatter.composeLinkedInPost({ title: TITLE, content: BODY });
  eq(composed.split('\n')[0], TITLE, 'the composed post opens with the title');

  {
    const r = resolveBlogTitleAndContent(composed, TITLE);
    eq(r.title, TITLE, 'a supplied title is used verbatim');
    eq(r.content, formatter.normalizeForLinkedIn(BODY),
      'the title is not duplicated into the body when it was composed in');
  }

  {
    // No title supplied: the old derivation still applies, so a client that has
    // not been updated keeps working.
    const r = resolveBlogTitleAndContent(composed, '');
    eq(r.title, TITLE, 'with no supplied title the first line is still derived as the title');
    eq(r.content, formatter.normalizeForLinkedIn(BODY), 'and the rest is still the body');
  }

  {
    // A supplied title that is NOT the first line means the caller did not
    // compose. Dropping the first line here would silently eat a sentence, so
    // the whole text is kept as the body.
    const r = resolveBlogTitleAndContent('Some body text that stands alone.\n\nMore.', 'A Different Title');
    eq(r.title, 'A Different Title', 'an uncomposed supplied title is still used');
    ok(r.content.startsWith('Some body text that stands alone.'),
      'no line is discarded when the supplied title is not the first line',
      'the first sentence would vanish from the blog post');
  }

  {
    // Multi-line titles cannot exist on LinkedIn; only the first line survives.
    const r = resolveBlogTitleAndContent(composed, 'AI Loop #9\nsecond line');
    eq(r.title, 'AI Loop #9', 'a multi-line supplied title collapses to its first line');
  }

  eq(resolveBlogTitleAndContent('', '').title, '', 'empty in, empty out');

  // -------------------------------------------------------------------------
  // E. Both clients compose the same way
  // -------------------------------------------------------------------------
  console.log('\n  E. both write paths compose identically');

  const APP_JS = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');
  const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');

  for (const [name, src] of [['app.js (scheduler)', APP_JS], ['admin.js (blog creator)', ADMIN_JS]]) {
    // The whole composition statement, from the declaration to its semicolon --
    // both files write it as a `window.linkedinFormatter ? ... : ...` ternary.
    const COMPOSE = (/(?:var|const|let)\s+\w+\s*=\s*window\.linkedinFormatter\s*\n?[^;]*composeLinkedInPost[^;]*;/
      .exec(src) || [''])[0];
    ok(COMPOSE.length > 60,
      `${name}: the composition statement was located`,
      'the assertions below would be vacuous');
    ok(/composeLinkedInPost\(\{\s*title:[^}]*content:/.test(COMPOSE),
      `${name} composes the outgoing text with composeLinkedInPost({ title, content })`,
      'the two paths would produce differently-shaped posts from the same input');
    // The fallback matters: if the formatter script fails to load, the title
    // must still reach the first line rather than disappear.
    ok(COMPOSE.includes("'\\n\\n'") && /\.trim\(\)/.test(COMPOSE),
      `${name} has a no-formatter fallback that still puts the title first`,
      'without it a formatter load failure silently drops the title');
  }

  // The composer needs the fields before it can send them.
  ok(/id="socialPostTitle"/.test(INDEX_HTML), 'the scheduler composer has a Title input');
  ok(/id="socialPostLinkedInUrl"/.test(INDEX_HTML), 'the scheduler composer has a LinkedIn Post URL input');
  ok(/id="socialPostLinkedInUrl"[^>]*type="url"/.test(INDEX_HTML)
    || /type="url"[^>]*id="socialPostLinkedInUrl"/.test(INDEX_HTML),
    'the LinkedIn URL input is type="url"');

  // ...and must read, send and repopulate them.
  for (const fn of ['getComposerTitle', 'setComposerTitle', 'getComposerLinkedInUrl', 'setComposerLinkedInUrl']) {
    ok(new RegExp(`function ${fn}\\(`).test(APP_JS), `app.js defines ${fn}`);
  }
  const PAYLOAD = (/var payload = \{[^]*?\n {6}\};/.exec(APP_JS) || [''])[0];
  ok(PAYLOAD.length > 40, 'the publish payload was located in app.js', 'the assertions below would be vacuous');
  ok(/\btitle:\s*title\b/.test(PAYLOAD), 'the payload carries the title');
  ok(/\blinkedInUrl:\s*linkedInUrl\b/.test(PAYLOAD), 'the payload carries the LinkedIn URL');

  const SET_FROM_POST = (/^ {4}function setComposerFromPost\([^]*?^ {4}\}$/m.exec(APP_JS) || [''])[0];
  ok(SET_FROM_POST.length > 100, 'setComposerFromPost was located in app.js', 'the assertions below would be vacuous');
  ok(/setComposerTitle\(/.test(SET_FROM_POST), 'editing a post repopulates the title field');
  ok(/setComposerLinkedInUrl\(/.test(SET_FROM_POST), 'editing a post repopulates the LinkedIn URL field');
  ok(/socialTargetBlog'\)\.checked\s*=\s*Boolean\(meta\.blogPostId\)/.test(SET_FROM_POST),
    'editing a linked post keeps the Blog destination selected');

  // The admin cross-post used to discard the saved post's id. That discard is
  // the production bug: without the id the worker has nothing to write back to.
  const ADMIN_CROSSPOST = (/fetch\('\/social\/api\/posts'[^]*?\n {10}\}\);/.exec(ADMIN_JS) || [''])[0];
  ok(ADMIN_CROSSPOST.length > 60, 'the admin cross-post was located in admin.js', 'the assertions below would be vacuous');
  ok(/blogPostId:/.test(ADMIN_CROSSPOST),
    'the admin cross-post sends the saved post id',
    'discarding it is exactly why blog post bc6636cf never linked to its LinkedIn twin');

  // -------------------------------------------------------------------------
  // F. The column has to exist on a fresh database (trap B)
  // -------------------------------------------------------------------------
  console.log('\n  F. linkedin_url exists whichever schema path runs first');

  // social/db.js migrate() runs on EVERY server boot; migrate/schema.sql is a
  // separate manual step. On a fresh database the boot path wins, so a
  // CREATE TABLE there that omits linkedin_url makes the write-back throw
  // 'column does not exist' -- caught and logged, so the feature would simply
  // never work and nobody would see why.
  const { socialSchemaSection } = require('../migrate/socialSchema');
  const CREATE_BLOG = socialSchemaSection('BLOG');
  ok(CREATE_BLOG.length > 100, 'the canonical blog_posts CREATE was located', 'the assertions below would be vacuous');
  for (const col of ['linkedin_url', 'metadata', 'author_id']) {
    ok(new RegExp(`\\b${col}\\b`).test(CREATE_BLOG),
      `social/db.js provides blog_posts.${col}`,
      'the boot-time schema can win the race against migrate/schema.sql');
  }

  const SCHEMA_SQL = fs.readFileSync(path.join(ROOT, 'migrate/schema.sql'), 'utf8');
  ok(/linkedin_url/i.test(SCHEMA_SQL), 'migrate/schema.sql still provides linkedin_url too',
    'the two schema paths must agree, not take turns');
  await testCanonicalSocialSchema();
  ok(true, 'canonical startup preserves fresh orders, legacy content, optional-extension denial and platform boundaries; vector SQL dispatch and required-failure controls pass');

  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('\n  \u2717 the suite itself threw --', err && err.stack ? err.stack : err);
  process.exit(1);
});
