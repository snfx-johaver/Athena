'use strict';

const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DB_PATH = path.join(ROOT, 'social', 'db.js');
const ROUTER_SOURCE = fs.readFileSync(path.join(ROOT, 'social', 'router.js'), 'utf8');
const APP_SOURCE = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');
const POSTS_ROUTE = (
  /router\.get\('\/api\/posts'[\s\S]*?\n\}\);/.exec(ROUTER_SOURCE) || ['']
)[0];

let storedUser = null;
let initialSelects = 0;
let releaseInitialSelects;
const bothSelected = new Promise(resolve => {
  releaseInitialSelects = resolve;
});

class FakePool {
  on() {}

  async query(sql, params) {
    const statement = String(sql).replace(/\s+/g, ' ').trim();

    if (/^SELECT \* FROM social_users WHERE session_username/.test(statement)) {
      if (!storedUser && initialSelects < 2) {
        initialSelects += 1;
        if (initialSelects === 2) releaseInitialSelects();
        await bothSelected;
        return { rows: [] };
      }
      return { rows: storedUser ? [storedUser] : [] };
    }

    if (/^INSERT INTO social_users/.test(statement)) {
      assert.match(
        statement,
        /ON CONFLICT \(session_username\) DO NOTHING/,
        'social user creation must tolerate concurrent requests'
      );
      if (storedUser) return { rows: [] };
      storedUser = {
        id: 'user-1',
        session_username: params[0],
        display_name: params[1],
      };
      return { rows: [storedUser] };
    }

    throw new Error(`Unexpected SQL in test: ${statement}`);
  }

  async end() {}
}

async function main() {
  const originalLoad = Module._load;
  Module._load = function(request, parent, isMain) {
    if (request === 'pg') return { Pool: FakePool };
    return originalLoad.call(this, request, parent, isMain);
  };

  delete require.cache[require.resolve(DB_PATH)];
  const { getOrCreateSocialUser, close } = require(DB_PATH);
  Module._load = originalLoad;

  const [first, second] = await Promise.all([
    getOrCreateSocialUser('admin'),
    getOrCreateSocialUser('admin'),
  ]);
  assert.deepStrictEqual(first, storedUser);
  assert.deepStrictEqual(second, storedUser);
  assert.strictEqual(initialSelects, 2, 'the test exercised the concurrent initial-miss race');
  await close();

  assert.match(
    ROUTER_SOURCE,
    /getOrCreateSocialUser\(session && session\.username\)/,
    'the Social router delegates user creation to the conflict-safe database helper'
  );
  assert.doesNotMatch(
    ROUTER_SOURCE,
    /INSERT INTO social_users \(session_username, display_name\) VALUES/,
    'the Social router has no racy duplicate user insert'
  );
  assert.match(
    POSTS_ROUTE,
    /console\.error\('\[Social\] Failed to load posts:', err\.message\);[\s\S]*?Posts are temporarily unavailable/,
    'post failures are logged internally and return a stable non-sensitive error'
  );
  assert.doesNotMatch(
    POSTS_ROUTE,
    /res\.status\(500\)\.json\(\{ error: err\.message \}\)/,
    'the posts route does not expose database error details'
  );

  assert.match(
    APP_SOURCE,
    /fetch\('\/social\/api\/posts'\)\.then\(function\(r\) \{\s*if \(!r\.ok\) throw new Error\('Post data unavailable'\)/,
    'post statistics reject HTTP errors before reading JSON'
  );
  assert.match(
    APP_SOURCE,
    /stat\.textContent = '—'/,
    'failed post measurements render as unavailable rather than zero'
  );
  assert.match(
    APP_SOURCE,
    /data-status-state="unknown"[^>]*><\/span> Post data unavailable/,
    'failed post measurements use the shared unknown state'
  );
  assert.doesNotMatch(
    APP_SOURCE,
    /social-status-dot red"><\/span> Unable to reach server/,
    'an unmeasured Social status is not presented as a confirmed outage'
  );

  console.log('social-runtime-honesty: 13 checks passed');
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
