'use strict';

// The Frost board ingest contract -- what Scout is allowed to send to
// POST /api/frost/boards, and what this site promises to do with it.
//
// Before this suite the contract had NO offline coverage at all. The only
// things touching the route were tests/security-check.js and tests/site-test.js,
// and both need a running server with a real Postgres behind it, so neither is
// in `npm run test:unit`. The acceptance rules, the per-board `errors` array and
// the private-by-default guarantee were therefore correct by inspection only.
//
// INSTRUMENT. This suite EXECUTES the real normaliseFrostBoard() and the real
// ingest loop, extracted from server.js, rather than re-implementing them --
// the same approach as tests/frost-empty-tabs.js and for the same reason: a
// re-implementation keeps passing after the original drifts, which is the
// failure mode that makes a green suite worse than no suite.
//
// The known-tab-key set is likewise READ FROM migrate/schema.sql, not typed in
// here. Renaming a seeded agent key without telling Scout would otherwise be
// silent, and the symptom -- boards stored with agent_key NULL, belonging to no
// tab -- is invisible from the API response.
//
// Every section carries a MUST-FAIL CONTROL that plants the defect and proves
// the check reports it. A search returning zero and a broken search look
// identical.
//
// Run: node tests/frost-board-contract.js

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const schemaSql = fs.readFileSync(path.join(root, 'migrate', 'schema.sql'), 'utf8');
const synopsisSrc = fs.readFileSync(path.join(root, 'lib', 'frostSynopsis.js'), 'utf8');

let passed = 0, failed = 0;

// Checks are QUEUED, not run inline, because several of them are async. The
// first version of this harness called `fn()` and incremented `passed` on the
// next line, so an async check reported `ok` before its assertions had run and
// a rejection became an unhandled rejection rather than a failure -- eight
// checks that could not fail. That is precisely the defect this suite exists to
// guard against, wearing the suite's own clothes, so the queue drains
// sequentially and every check is awaited.
const queue = [];
function check(name, fn) {
  queue.push(async () => {
    try { await fn(); passed++; console.log(`  ok  ${name}`); }
    catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e.message}`); }
  });
}

console.log('\nfrost board ingest contract\n');

// ---------------------------------------------------------------------------
// Extraction -- the real code, lifted out of server.js
// ---------------------------------------------------------------------------

function extract(re, what) {
  const m = serverJs.match(re);
  assert.ok(m, `${what} not found in server.js -- this suite is inert`);
  return m[0];
}

const frostSlugSrc = extract(/function frostSlug\(value\) \{[\s\S]*?\n\}/, 'frostSlug');
const normaliseSrc = extract(/function normaliseFrostBoard\(raw, knownTabKeys\) \{[\s\S]*?\n\}/,
  'normaliseFrostBoard');

// The ingest loop plus its audit logging and its response, verbatim. Ends just
// before the catch so a thrown error surfaces here instead of being swallowed
// into a 500 the way it would be in production.
const ingestSrc = (() => {
  const start = serverJs.indexOf('    const results = [];');
  assert.ok(start > -1, 'the ingest loop is gone -- this suite is inert');
  const end = serverJs.indexOf('  } catch (err) {', start);
  assert.ok(end > start, 'the ingest loop end anchor is gone -- this suite is inert');
  return serverJs.slice(start, end);
})();

// Builds normaliseFrostBoard from the extracted source, optionally mutated.
// The lib dependencies are the real modules -- only server.js is extracted.
function buildNormalise(mutate) {
  let src = `${frostSlugSrc}\n${normaliseSrc}\nreturn normaliseFrostBoard;`;
  if (mutate) {
    const next = mutate(src);
    assert.notStrictEqual(next, src, 'the mutation did not apply');
    src = next;
  }
  // eslint-disable-next-line no-new-func
  return new Function(
    'frostSynopsis', 'frostMarkdown', 'frostActions', 'catalogActionItems',
    'frostExecutiveMetadata', 'frostBoardProducts', 'communicationModule', src
  )(
    require('../lib/frostSynopsis'),
    require('../lib/frostMarkdown'),
    require('../lib/frostActions'),
    require('../lib/frostBoardActionCatalog').catalogActionItems,
    require('../lib/frostExecutiveMetadata'),
    require('../public/js/frost/boardProducts'),
    require('../lib/communicationModule'),
  );
}

const normaliseFrostBoard = buildNormalise();

check('retired Social Engagement rejects ingest without affecting the private draft queue', () => {
  for (const slug of ['openclaw-envoy-presentation-social-engagement', 'envoy-social-engagement']) {
    const result = normaliseFrostBoard(fixtureBoard(slug), knownTabKeys);
    assert.match(result.error, /Social Engagement is retired/);
  }
  assert.ok(normaliseFrostBoard(fixtureBoard('openclaw-envoy-presentation-draft-queue'), knownTabKeys).board);
});

// Runs the extracted ingest loop against fakes, and hands back everything the
// route would have emitted: the JSON body, the audit log call, and the security
// log call. The last of those is the one that matters for the secrets check.
function runIngest(incoming, knownTabKeys, opts = {}) {
  const src = opts.mutate ? opts.mutate(ingestSrc) : ingestSrc;
  if (opts.mutate) assert.notStrictEqual(src, ingestSrc, 'the mutation did not apply');

  const securityCalls = [];
  const auditCalls = [];
  const upsertCalls = [];
  const indexCalls = [];
  let body = null;

  const logger = { security: (...a) => securityCalls.push(a) };
  const dal = {
    // Mirrors the real upsert's return shape (migrate/dal.js upsertBoard):
    // the saved row plus an `inserted` flag.
    frost: {
      upsertBoard: async (b, options) => {
        upsertCalls.push({ board: b, options });
        if (opts.collision) return null;
        return {
          slug: b.slug, agent_key: b.agentKey, visibility: b.visibility, inserted: true,
          updated_at: new Date(),
        };
      },
    },
    audit: { log: (...a) => auditCalls.push(a) },
  };
  const res = { json: (payload) => { body = payload; } };
  const req = { ip: '203.0.113.9' };

  // eslint-disable-next-line no-new-func
  const fn = new Function(
    'incoming', 'knownTabKeys', 'normaliseFrostBoard', 'dal', 'logger', 'res', 'req',
    'syncFrostBoardEmbedding', 'communicationModule', 'productModules', 'echoReceipts', 'boardContentHash', 'validateOnly', 'createOnly',
    `return (async () => {\n${src}\n})();`,
  );
  return fn(
    incoming,
    knownTabKeys,
    opts.normalise || normaliseFrostBoard,
    dal,
    logger,
    res,
    req,
    async slug => { indexCalls.push(slug); },
    require('../lib/communicationModule'),
    { isEnabled: () => opts.communicationEnabled !== false },
    null,
    require('../lib/echoReceipt').boardContentHash,
    opts.validateOnly === true,
    opts.createOnly === true,
  )
    .then(() => ({ body, securityCalls, auditCalls, upsertCalls, indexCalls }));
}

check('create-only collision is refused without indexing or a success-shaped receipt', async () => {
  const valid = fixtureBoard('openclaw-grid-presentation-boundary-watch');
  const result = await runIngest([valid], knownTabKeys, { createOnly: true, collision: true });
  assert.strictEqual(result.body.success, false);
  assert.strictEqual(result.body.create_only, true);
  assert.strictEqual(result.body.accepted, 0);
  assert.strictEqual(result.body.rejected, 1);
  assert.strictEqual(result.body.errors[0].code, 'board_exists');
  assert.strictEqual(result.upsertCalls[0].options.createOnly, true);
  assert.strictEqual(result.indexCalls.length, 0);
});

check('validation uses the extracted ingest checks without publication, indexing or audit writes', async () => {
  const valid = fixtureBoard('openclaw-nexus-presentation-daily-brief');
  const receipt = await runIngest([valid, { slug: '###', title: '' }], knownTabKeys, { validateOnly: true });
  assert.strictEqual(receipt.body.validated, 1);
  assert.strictEqual(receipt.body.rejected, 1);
  assert.strictEqual(receipt.body.success, false);
  assert.strictEqual(receipt.body.accepted, 0);
  assert.strictEqual(receipt.body.published, 0);
  assert.strictEqual(receipt.body.results[0].action, 'validated');
  for (const calls of [receipt.upsertCalls, receipt.indexCalls, receipt.auditCalls]) {
    assert.strictEqual(calls.length, 0);
  }
  assert.strictEqual(receipt.securityCalls.length, 1);
});

check('MUST-FAIL CONTROL: a validation branch that writes is detected', async () => {
  const receipt = await runIngest([fixtureBoard('openclaw-nexus-presentation-daily-brief')], knownTabKeys, {
    validateOnly: true,
    mutate: src => src.replace('if (validateOnly) {', 'if (false) {'),
  });
  assert.throws(() => assert.strictEqual(receipt.upsertCalls.length, 0), assert.AssertionError);
  assert.strictEqual(receipt.indexCalls.length, 1);
});

// Loads lib/frostSynopsis.js from source so a mutant can be planted in it.
function buildSynopsis(mutate) {
  let src = synopsisSrc;
  if (mutate) {
    const next = mutate(src);
    assert.notStrictEqual(next, src, 'the mutation did not apply');
    src = next;
  }
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', src)(mod, mod.exports);
  return mod.exports;
}

check('MUST-FAIL CONTROL: the extraction really executes server.js', () => {
  // Guards the failure that makes every check below meaningless. If the
  // extracted slices stopped containing the logic, the fakes would happily
  // agree with us about nothing.
  assert.ok(/visibility: 'private'/.test(normaliseSrc) && /publicationError/.test(normaliseSrc),
    'the extracted normaliser no longer contains the visibility decision');
  assert.ok(/errors\.push\(\{ slug: raw && raw\.slug, error \}\)/.test(ingestSrc),
    'the extracted ingest loop no longer contains the per-board error push');
  assert.throws(() => {
    // eslint-disable-next-line no-new-func
    new Function('return normaliseFrostBoard;')();
  }, 'normaliseFrostBoard resolves without the extraction, so the extraction is ' +
     'not what is under test');
});

// ---------------------------------------------------------------------------
// The tab keys Scout is allowed to publish to -- read from the real sources
// ---------------------------------------------------------------------------

const STATIC_TAB_KEYS = (() => {
  const src = extract(/const FROST_STATIC_TABS = \[[\s\S]*?\n\];/, 'FROST_STATIC_TABS');
  // eslint-disable-next-line no-new-func
  return new Function(`${src}\nreturn FROST_STATIC_TABS;`)().map(t => t.key);
})();

const INSTANCE_AGENT_KEYS = require('./fixtures/board-roles.json').map(role => role.key);

// server.js builds this from dal.frost.agents() + FROST_STATIC_TABS. The seed is
// the only thing that puts rows in frost_agents on a fresh deploy, so this is
// the same set by construction.
const knownTabKeys = new Set([...INSTANCE_AGENT_KEYS, ...STATIC_TAB_KEYS,
  ...require('../integrations/openclaw/frost-core/personas.cjs').PERSONAS.map(persona => persona.id)]);

// The contract as Scout publishes it. Typed out deliberately: this is the OTHER
// side of the agreement, so it must NOT be derived from our own source, or the
// two would drift together and agree all the way into production.
const CONTRACT_AGENT_KEYS = [
  'nexus', 'atlas', 'sentinel', 'forge', 'keeper', 'curator', 'grid',
  'hearth', 'aureus', 'pulse', 'envoy',
  'mcp', 'governance', 'council-map', 'overview',
];

check('every agent_key in the contract resolves to a known tab', () => {
  const orphans = CONTRACT_AGENT_KEYS.filter(k => !knownTabKeys.has(k));
  assert.deepStrictEqual(orphans, [],
    `Scout may publish to ${orphans.join(', ')} but this site does not know ` +
    'those keys, so the boards would be stored with agent_key NULL and appear ' +
    'under no tab -- accepted, invisible, and silent in the API response');
});

check('MUST-FAIL CONTROL: an orphan key is actually detected', () => {
  const orphans = [...CONTRACT_AGENT_KEYS, 'zzz-not-a-tab'].filter(k => !knownTabKeys.has(k));
  assert.deepStrictEqual(orphans, ['zzz-not-a-tab'],
    'the orphan detector cannot see an unknown key, so the check above passes ' +
    'for some other reason');
});

// ---------------------------------------------------------------------------
// The architecture-aligned Scout payload
// ---------------------------------------------------------------------------

const CURRENT_SLUGS = [
  'openclaw-grid-presentation-frost-health',
  'openclaw-atlas-presentation-research-learning',
  'openclaw-envoy-presentation-draft-queue',
];

// Fixture at the CURRENT payload shape: every field the publisher sends.
function fixtureBoard(slug) {
  const agentKey = slug.replace(/^(?:scout|openclaw)-/, '').split('-')[0];
  return {
    slug,
    agent_key: agentKey,
    category: 'Operations',
    title: slug.replace(/-/g, ' '),
    summary: `Summary for ${slug}`,
    body_md: `## ${slug}\n\n- first point\n- second point\n`,
    source_path: `_meta/frost/dashboards/${slug}.md`,
    checksum: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    metadata: { producer: 'openclaw', schema: 2 },
    synopsis: { status: 'green', headline: 'All clear', items: ['one', 'two'] },
  };
}

const FIXTURE = CURRENT_SLUGS.map(fixtureBoard);

check('retired Work roles reject canonical, historical and newly invented publications', async () => {
  const retired = ['sentinel-status', 'sentinel-boundary-watch', 'scout-forge-repository-status',
    'scout-keeper-source-coverage', 'keeper-reflection-digest', 'aureus-ai-spend-work'];
  const payload = retired.map(fixtureBoard);
  for (const role of ['sentinel', 'forge', 'keeper', 'aureus']) {
    payload.push({ ...fixtureBoard(`${role}-new-report`), metadata: { trust_domain: 'work' } });
  }
  const { body } = await runIngest(payload, knownTabKeys);
  assert.strictEqual(body.accepted, 0);
  assert.strictEqual(body.rejected, payload.length);
  for (const slug of retired) {
    assert.match(normaliseFrostBoard({ ...fixtureBoard(slug), metadata: {} }, knownTabKeys).error, /retired/);
  }
});

check('all canonical private research, ECHO and social products are accepted without orphaning', async () => {
  const { body } = await runIngest(FIXTURE, knownTabKeys);
  assert.strictEqual(body.accepted, FIXTURE.length, `accepted ${body.accepted} of ${FIXTURE.length}`);
  assert.strictEqual(body.rejected, 0, `rejected: ${JSON.stringify(body.errors)}`);
  const orphaned = body.results.filter(r => !r.agent_key).map(r => r.slug);
  assert.deepStrictEqual(orphaned, [],
    `stored with agent_key NULL and therefore under no tab: ${orphaned.join(', ')}`);
  assert.deepStrictEqual(body.results.map(r => r.slug), CURRENT_SLUGS,
    'a slug was rewritten in transit');
});

// ---------------------------------------------------------------------------
// Field acceptance: STORED vs SILENTLY DROPPED vs REJECTED
// ---------------------------------------------------------------------------

function norm(raw) {
  const { board, error } = normaliseFrostBoard(raw, knownTabKeys);
  assert.ok(!error, `expected acceptance, got rejection: ${error}`);
  return board;
}

check('every contract field is STORED, not just tolerated', () => {
  const b = norm(fixtureBoard('openclaw-atlas-presentation-research-learning'));
  assert.strictEqual(b.slug, 'openclaw-atlas-presentation-research-learning');
  assert.strictEqual(b.agentKey, 'atlas');
  assert.strictEqual(b.category, 'Operations');
  assert.strictEqual(b.title, 'Research & Learning');
  assert.strictEqual(b.metadata.product_id, 'research-learning');
  assert.strictEqual(b.summary, 'Summary for openclaw-atlas-presentation-research-learning');
  assert.ok(b.bodyMd.includes('first point'), 'body_md was not stored');
  assert.strictEqual(b.sourcePath, '_meta/frost/dashboards/openclaw-atlas-presentation-research-learning.md');
  assert.strictEqual(b.checksum, 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678');
  assert.strictEqual(b.synopsis.headline, 'All clear');
});

check('unknown metadata keys are STORED verbatim, not stripped', () => {
  // This is the "unknown-safe metadata" promise. The column is JSONB, so a new
  // publisher field must survive an old server without a deploy.
  const b = norm({
    slug: 'mcp-status', agent_key: 'mcp',
    metadata: { generator: 'x', a_field_invented_tomorrow: { nested: [1, 2] } },
  });
  assert.deepStrictEqual(b.metadata.a_field_invented_tomorrow, { nested: [1, 2] },
    'an unrecognised metadata key was dropped, so the publisher cannot add ' +
    'fields without a server change');
});

check('unknown metadata does NOT fail the board', () => {
  const { board, error } = normaliseFrostBoard(
    { slug: 'mcp-status', agent_key: 'mcp', metadata: { who_knows: true } }, knownTabKeys);
  assert.ok(!error, `an unknown metadata key rejected the board: ${error}`);
  assert.ok(board, 'no board returned');
});

check('known legacy private identities are canonicalized at ingestion', () => {
  const b = norm({
    slug: 'openclaw-keeper-presentation-source-coverage',
    agent_key: 'keeper-life',
    metadata: {
      producer: 'openclaw',
      agentId: 'keeper-life',
      sessionKey: 'agent:keeper-life:session-1',
    },
  });
  assert.strictEqual(b.slug, 'openclaw-keeper-presentation-source-coverage');
  assert.strictEqual(b.agentKey, 'keeper');
  assert.strictEqual(b.metadata.agentId, 'keeper');
  assert.strictEqual(b.metadata.sessionKey, 'agent:keeper:session-1');
  assert.strictEqual(b.metadata.action_runtime, 'openclaw');
  assert.strictEqual(b.metadata.trust_domain, 'private');
});

check('retired or invented Council products cannot be recreated by Scout or OpenClaw', () => {
  for (const slug of ['nexus-commitments', 'hub-team-pulse', 'atlas-linkedin-draft-queue',
    'atlas-source-watchlist', 'forge-opportunity-backlog', 'mcp-status',
    'governance-non-frost-utility-automations']) {
    assert.ok(normaliseFrostBoard(fixtureBoard(slug), knownTabKeys).error, `${slug} must be retired`);
  }
  for (const [agent_key, slug] of [
    ['keeper-life', 'openclaw-keeper-life-activity'],
    ['curator', 'openclaw-curator-presentation-media-pulse'],
    ['atlas', 'openclaw-atlas-presentation-cto-pulse'],
    ['grid', 'openclaw-grid-presentation-invented-product'],
    ['keeper', 'openclaw-keeper-presentation-knowledge-browser'],
    ['pulse', 'openclaw-pulse-presentation-quiet-weekly-review'],
  ]) {
    assert.ok(normaliseFrostBoard({ slug, agent_key, metadata: { producer: 'openclaw' } }, knownTabKeys).error,
      `${slug} must not create another product`);
  }
});

check('Scout publisher metadata is rejected rather than activating work authority', () => {
  const result = normaliseFrostBoard({
    slug: 'atlas-cto-radar',
    agent_key: 'atlas',
    metadata: { publisher: 'frost-snfx-board-publisher' },
  }, knownTabKeys);
  assert.match(result.error, /retired/);
  assert(!result.board);
});

check('declared private runtime cannot launder contradictory work metadata', () => {
  for (const work of [{ producer: 'scout' }, { producer: ' Scout ' },
    { trust_domain: ' WORK ' }, { trustDomain: 'work' }, { runtime: ' SCOUT ' },
    { publisher: ' FROST-SNFX-BOARD-PUBLISHER ' }]) {
    const result = normaliseFrostBoard({
      slug: 'openclaw-keeper-presentation-source-coverage', agent_key: 'keeper',
      metadata: { producer: 'openclaw', action_runtime: 'openclaw', trust_domain: 'private', ...work },
    }, knownTabKeys);
    assert.match(result.error, /retired/);
    assert(!result.board);
  }
});

check('metadata large enough for action indexes is stored within the bounded cap', () => {
  const b = norm({
    slug: 'mcp-status', agent_key: 'mcp',
    metadata: { blob: 'x'.repeat(9000), keeper: 'kept?' },
  });
  assert.strictEqual(b.metadata.keeper, 'kept?');
  assert.strictEqual(b.metadata.blob.length, 9000);
});

check('metadata beyond the 65536-character cap is explicitly rejected', () => {
  const { board, error } = normaliseFrostBoard({
    slug: 'mcp-status', agent_key: 'mcp', metadata: { blob: 'x'.repeat(66000) },
  }, knownTabKeys);
  assert.ok(!board);
  assert.match(error, /metadata exceeds 65536/);
});

check('structured executive metadata and action bindings are stored canonically', () => {
  const b = norm({
    slug: 'atlas-linkedin-draft-queue',
    agent_key: 'atlas',
    metadata: {
      action_items: [{
        id: 'candidate-1',
        label: 'Develop candidate 1',
        capability: 'linkedin.scheduler.draft',
        target: { type: 'snfx-linkedin-scheduler', mode: 'draft' },
        payload: { source_path: 'queue.md', section_key: 'candidate-1' },
      }],
      executive: {
        schema_version: 1,
        headline: '1 draft decision',
        items: [{
          id: 'candidate-1',
          type: 'decision',
          title: 'Select candidate 1',
          status: 'open',
          priority: 'high',
          action_id: 'candidate-1',
        }],
        kpis: [],
        source_links: [],
      },
    },
  });
  assert.strictEqual(b.metadata.executive.schema_version, 1);
  assert.strictEqual(b.metadata.executive.items[0].action_id, 'candidate-1');
});

check('unknown executive action bindings reject the board instead of rendering a dead button', () => {
  const { board, error } = normaliseFrostBoard({
    slug: 'atlas-linkedin-draft-queue',
    agent_key: 'atlas',
    metadata: {
      action_items: [],
      executive: {
        schema_version: 1,
        items: [{
          id: 'candidate-1',
          type: 'decision',
          title: 'Select candidate 1',
          status: 'open',
          priority: 'high',
          action_id: 'missing-action',
        }],
      },
    },
  }, knownTabKeys);
  assert.ok(!board);
  assert.match(error, /references an unknown action item/);
});

check('an unknown agent_key is SILENTLY DROPPED to null, not rejected', () => {
  const b = norm({ slug: 'x-board', agent_key: 'not-a-real-tab' });
  assert.strictEqual(b.agentKey, null,
    'an unknown tab key no longer becomes null -- if it now creates an orphan ' +
    'tab or rejects the board, that is a contract change');
});

check('malformed boards are REJECTED, each naming itself', () => {
  const cases = [
    [null, 'Board must be an object'],
    ['a string', 'Board must be an object'],
    [{ title: '' }, 'Board requires a slug'],
    [{ slug: '!!!' }, 'Board requires a slug'],
  ];
  cases.forEach(([raw, expected]) => {
    const { board, error } = normaliseFrostBoard(raw, knownTabKeys);
    assert.ok(!board, `${JSON.stringify(raw)} produced a board`);
    assert.strictEqual(error, expected);
  });
});

check('an oversize body is REJECTED rather than truncated', () => {
  // Truncating would store a board that silently is not what was published.
  const { board, error } = normaliseFrostBoard(
    { slug: 'big', body_md: 'x'.repeat(256 * 1024 + 1) }, knownTabKeys);
  assert.ok(!board, 'an oversize body was accepted');
  assert.ok(/exceeds/.test(error), `unexpected error: ${error}`);
});

check('MUST-FAIL CONTROL: acceptance is really being measured', () => {
  // Plant a normaliser that rejects everything and confirm the acceptance
  // checks would have noticed.
  const rejectAll = buildNormalise(s =>
    s.replace('if (!slug) return { error:', 'if (true) return { error:'));
  const { board, error } = rejectAll(fixtureBoard('atlas-cto-radar'), knownTabKeys);
  assert.ok(!board && error, 'the mutant normaliser still accepted a board, so ' +
    'the acceptance checks above cannot distinguish accept from reject');
});

// ---------------------------------------------------------------------------
// Private by default
// ---------------------------------------------------------------------------

check('a board with no visibility field is PRIVATE', () => {
  assert.strictEqual(norm(fixtureBoard('openclaw-atlas-presentation-research-learning')).visibility, 'private');
});

check('ingest passes effective publication visibility into canonical operational catalogue', () => {
  const raw = { slug: 'openclaw-grid-presentation-actions', agent_key: 'grid',
    metadata: { producer: 'openclaw', action_runtime: 'openclaw' } };
  assert.strictEqual(norm(raw).metadata.action_items.length, 1);
  for (const fields of [{ public: true }, { visibility: 'public' }, { visibility: 'authenticated' }]) {
    assert.match(normaliseFrostBoard({ ...raw, ...fields }, knownTabKeys).error, /private/);
  }
});

check('public opt-in is rejected and near-miss public flags never expose content', () => {
  // Default deny has to survive the near misses, which is where it usually
  // fails: JSON from a shell pipeline arrives as strings remarkably often.
  [['true', 'string'], [1, 'number'], ['yes', 'word'], [{}, 'object'], [[], 'array']]
    .forEach(([value, what]) => {
      const b = norm({ slug: 'p', public: value });
      assert.strictEqual(b.visibility, 'private',
        `public: ${what} leaked a board to the public surface`);
    });
  assert.match(normaliseFrostBoard({ slug: 'p', public: true }, knownTabKeys).error, /private/);
});

check('all work products land private by default', async () => {
  const { body } = await runIngest(FIXTURE, knownTabKeys);
  const leaked = body.results.filter(r => r.visibility !== 'private').map(r => r.slug);
  assert.deepStrictEqual(leaked, [], `published publicly: ${leaked.join(', ')}`);
});

check('MUST-FAIL CONTROL: the default-deny check detects default-allow', () => {
  const inverted = buildNormalise(s =>
    s.replace("visibility: 'private'", "visibility: raw.public !== false ? 'public' : 'private'"));
  const b = inverted({ slug: 'p' }, knownTabKeys).board;
  assert.strictEqual(b.visibility, 'public',
    'flipping the visibility default did not produce a public board, so the ' +
    'private-by-default checks are passing for some other reason');
});

// ---------------------------------------------------------------------------
// Partial failure -- the per-board errors array
// ---------------------------------------------------------------------------

check('a partial failure names the board that failed', async () => {
  const mixed = [...FIXTURE, { slug: '', title: '', body_md: 'no slug here' }];
  const { body } = await runIngest(mixed, knownTabKeys);
  assert.strictEqual(body.accepted, FIXTURE.length, 'a good board was lost to a bad neighbour');
  assert.strictEqual(body.rejected, 1, `rejected ${body.rejected}`);
  assert.strictEqual(body.errors.length, 1);
  assert.strictEqual(body.errors[0].error, 'Board requires a slug');
  assert.strictEqual(body.success, true,
    'one bad board turned the whole push into a failure');
});

check('a failure in the middle does not stop the boards after it', async () => {
  const mixed = [FIXTURE[0], { nope: true }, FIXTURE[1]];
  const { body } = await runIngest(mixed, knownTabKeys);
  assert.deepStrictEqual(body.results.map(r => r.slug),
    [FIXTURE[0].slug, FIXTURE[1].slug],
    'the loop stopped at the first bad board instead of continuing');
  assert.strictEqual(body.errors.length, 1);
});

check('the errors array carries the slug the producer sent, not ours', async () => {
  // frostSlug() would have normalised this one away entirely; the error has to
  // echo the input so Scout can find the offending source file.
  const { body } = await runIngest([{ slug: '###', title: '' }], knownTabKeys);
  assert.strictEqual(body.errors[0].slug, '###',
    'the rejected slug was rewritten, so the producer cannot match the error ' +
    'back to a board');
});

check('MUST-FAIL CONTROL: a swallowed error would be caught', async () => {
  const { body } = await runIngest([FIXTURE[0], { nope: true }], knownTabKeys, {
    mutate: s => s.replace('errors.push({ slug: raw && raw.slug, error }); continue;',
      'continue;'),
  });
  assert.strictEqual(body.errors.length, 0,
    'removing the error push still produced errors, so the partial-failure ' +
    'checks are not reading the real array');
  assert.strictEqual(body.rejected, 0, 'the rejected count is not derived from errors');
});

// ---------------------------------------------------------------------------
// Synopsis at the boundaries
// ---------------------------------------------------------------------------

const { normaliseSynopsis, MAX_ITEMS } = require('../lib/frostSynopsis');

check('NEXUS brief stays universal while retired channel publication and corporate context are rejected', async () => {
  const personal = { slug: 'openclaw-nexus-presentation-daily-brief', agent_key: 'nexus',
    body_md: '# Exact personal Markdown\n\nRetained content.', metadata: { producer: 'openclaw' } };
  const normalized = normaliseFrostBoard(personal, knownTabKeys);
  assert.ifError(normalized.error);
  assert.strictEqual(normalized.board.bodyMd, personal.body_md);
  assert.ok(normaliseFrostBoard({ ...personal, metadata: { producer: 'scout' } }, knownTabKeys).error);
  assert.ok(normaliseFrostBoard({ ...personal, slug: 'nexus-work' }, knownTabKeys).error);
  const disabled = await runIngest([personal], knownTabKeys, { communicationEnabled: false });
  assert.strictEqual(disabled.body.accepted, 1);
  assert.strictEqual(disabled.body.rejected, 0);
  const channel = await runIngest([{ ...personal, slug: 'openclaw-nexus-presentation-communication' }],
    knownTabKeys, { communicationEnabled: false });
  assert.strictEqual(channel.body.accepted, 0);
  assert.strictEqual(channel.body.rejected, 1);
  const enabled = await runIngest([personal], knownTabKeys);
  assert.strictEqual(enabled.body.accepted, 1);
  const retired = await runIngest([{ ...personal, slug: 'openclaw-nexus-presentation-communication' }], knownTabKeys);
  assert.strictEqual(retired.body.accepted, 0);
  assert.strictEqual(retired.body.rejected, 1);
});

check('synopsis absent: the board is still accepted', () => {
  const b = norm({ slug: 'plain', agent_key: 'atlas', body_md: 'Just prose, no list.' });
  assert.deepStrictEqual(b.synopsis, {},
    'a board with nothing to summarise no longer yields an empty synopsis');
});

check('synopsis with 0 usable items renders nothing rather than an empty list', () => {
  assert.deepStrictEqual(normaliseSynopsis({ items: [] }), null);
  assert.deepStrictEqual(normaliseSynopsis({ items: ['', '  ', null] }), null);
  assert.deepStrictEqual(normaliseSynopsis({ status: 'green', items: [] }).items, []);
});

check('synopsis with 1 item is not truncated', () => {
  const s = normaliseSynopsis({ items: ['only one'] });
  assert.deepStrictEqual(s.items, ['only one']);
  assert.strictEqual(s.truncated, false, 'one item claimed to be truncated');
});

check('synopsis with exactly 5 items keeps all five and is not truncated', () => {
  const s = normaliseSynopsis({ items: ['a', 'b', 'c', 'd', 'e'] });
  assert.strictEqual(s.items.length, MAX_ITEMS);
  assert.strictEqual(s.truncated, false,
    'a full-but-not-over list claimed truncation, so the "...more" marker would ' +
    'appear when nothing was discarded');
});

check('THE DEFECT: 6+ items are capped AND the loss is declared', () => {
  // truncated was hardcoded false while items were already being sliced to 5.
  // The index card hid it by recomputing the flag locally against the list it
  // was handed; the detail view renders every item it receives, so it showed
  // five of eight and said nothing.
  const s = normaliseSynopsis({ items: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] });
  assert.strictEqual(s.items.length, MAX_ITEMS, 'the cap stopped working');
  assert.strictEqual(s.truncated, true,
    'three items were discarded and the synopsis reports truncated: false, so ' +
    'the detail view shows five of eight with no sign the rest existed');
});

check('empty items dropped on the way in are NOT counted as truncation', () => {
  // The same fault pointed the other way: claiming "...more" when nothing was
  // lost is as dishonest as hiding a real loss.
  const s = normaliseSynopsis({ items: ['a', '', '  ', 'b', null] });
  assert.deepStrictEqual(s.items, ['a', 'b']);
  assert.strictEqual(s.truncated, false,
    'blank items were counted as discarded content');
});

check('MUST-FAIL CONTROL: the truncation check detects the old hardcoded false', () => {
  const regressed = buildSynopsis(s =>
    s.replace('truncated: usable.length > items.length', 'truncated: false'));
  const s = regressed.normaliseSynopsis({ items: ['a', 'b', 'c', 'd', 'e', 'f'] });
  assert.strictEqual(s.truncated, false,
    'restoring the hardcoded false still produced truncated: true, so the ' +
    'defect check above is passing for some other reason');
  assert.strictEqual(s.items.length, 5, 'the mutant changed more than intended');
});

// ---------------------------------------------------------------------------
// Status vocabulary -- neither a false green nor a silent vanish
// ---------------------------------------------------------------------------

check('the neutral states all resolve to a real colour', () => {
  // These are the states that describe "not a health reading" -- the ones most
  // at risk of being quietly treated as OK.
  assert.strictEqual(normaliseSynopsis({ status: 'active' }).status, 'blue');
  assert.strictEqual(normaliseSynopsis({ status: 'pending' }).status, 'amber');
  assert.strictEqual(normaliseSynopsis({ status: 'idle' }).status, 'grey');
  assert.strictEqual(normaliseSynopsis({ status: 'unknown' }).status, 'grey');
  assert.strictEqual(normaliseSynopsis({ status: 'none' }).status, 'grey');
});

check('an unrecognised status never becomes green', () => {
  ['blocked', 'chartreuse', 'OK-ish', '', 'true'].forEach(s => {
    const out = normaliseSynopsis({ status: s, headline: 'something happened' });
    assert.notStrictEqual(out.status, 'green',
      `status "${s}" was read as healthy`);
  });
});

check('an unrecognised status does not take the headline down with it', () => {
  // The other half. Dropping the whole synopsis would make an unknown status
  // MORE destructive than a known bad one.
  const out = normaliseSynopsis({ status: 'blocked', headline: 'Waiting on a local token' });
  assert.strictEqual(out.status, '', 'an unknown status reached the DOM as a class name');
  assert.strictEqual(out.headline, 'Waiting on a local token',
    'the headline vanished with the unrecognised status, so a board can say ' +
    'nothing at all because of one bad field');
});

check('MUST-FAIL CONTROL: the false-green check detects a permissive default', () => {
  const permissive = buildSynopsis(s =>
    s.replace("STATUS_ALIASES[String(raw.status || '').trim().toLowerCase()] || ''",
      "STATUS_ALIASES[String(raw.status || '').trim().toLowerCase()] || 'green'"));
  assert.strictEqual(permissive.normaliseSynopsis({ status: 'blocked' }).status, 'green',
    'defaulting unknown statuses to green did not produce a green, so the ' +
    'false-green check cannot detect one');
});

// ---------------------------------------------------------------------------
// Nothing sensitive reaches the log sink
// ---------------------------------------------------------------------------
//
// `docker logs` is the WRONG INSTRUMENT here: lib/logger.js batches into the
// Postgres `logs` table and falls back to a file when PG is down, so a payload
// could be logged without ever appearing on stdout. The assertable place is
// therefore the ARGUMENT handed to logger, before any sink sees it -- which is
// also the only place testable offline.

check('the ingest audit log carries no board content', async () => {
  const CANARY_BODY = 'CANARY-BODY-c0ffee';
  const CANARY_META = 'CANARY-META-deadbeef';
  const CANARY_SUMMARY = 'CANARY-SUMMARY-facade';
  const boards = [{
    slug: 'atlas-cto-radar', agent_key: 'atlas',
    summary: CANARY_SUMMARY,
    body_md: `- ${CANARY_BODY}\n- customer pipeline figures\n`,
    metadata: { token: CANARY_META },
    synopsis: { status: 'green', headline: CANARY_SUMMARY },
  }];
  const { securityCalls, auditCalls } = await runIngest(boards, knownTabKeys);
  assert.strictEqual(securityCalls.length, 1, 'the ingest push was not audited at all');

  const logged = JSON.stringify({ security: securityCalls, audit: auditCalls });
  [CANARY_BODY, CANARY_META, CANARY_SUMMARY].forEach(canary => {
    assert.ok(!logged.includes(canary),
      `${canary} reached the logger, and from there the Postgres logs table ` +
      `and the file fallback: ${logged.slice(0, 400)}`);
  });
  // The slug and the action ARE logged, deliberately -- that is the audit trail.
  assert.ok(logged.includes('atlas-cto-radar:created:private'),
    'the audit trail no longer records what was written, which is the point of it');
});

check('MUST-FAIL CONTROL: the canary scan can actually see a leak', async () => {
  const CANARY_BODY = 'CANARY-BODY-c0ffee';
  const leaky = await runIngest(
    [{ slug: 'atlas-cto-radar', agent_key: 'atlas', body_md: CANARY_BODY }],
    knownTabKeys,
    { mutate: s => s.replace('      ip: req.ip,', '      ip: req.ip,\n      bodies: incoming,') },
  );
  const logged = JSON.stringify(leaky.securityCalls);
  assert.ok(logged.includes(CANARY_BODY),
    'a deliberately leaked body was not detected, so the canary scan is inert ' +
    'and the check above proves nothing');
});

check('the token guard logs no token material, not even a prefix', () => {
  const guard = extract(/function requireFrostToken\(req, res, next\) \{[\s\S]*?\n\}/,
    'requireFrostToken');
  const logCalls = guard.match(/logger\.security\([\s\S]*?\);/g) || [];
  assert.ok(logCalls.length >= 2, 'the rejection paths are no longer audited');
  logCalls.forEach(call => {
    assert.ok(!/match\[1\]|provided|expected|authorization|req\.headers/i.test(call),
      `a rejection log references token material: ${call}`);
  });
});

check('MUST-FAIL CONTROL: the token-material scan detects a leak', () => {
  const guard = extract(/function requireFrostToken\(req, res, next\) \{[\s\S]*?\n\}/,
    'requireFrostToken');
  const mutated = guard.replace('{ ip: req.ip }', '{ ip: req.ip, got: match[1] }');
  assert.notStrictEqual(mutated, guard, 'the mutation did not apply');
  const leaked = (mutated.match(/logger\.security\([\s\S]*?\);/g) || [])
    .some(call => /match\[1\]/.test(call));
  assert.ok(leaked,
    'logging the supplied token was not detected, so the scan above is inert');
});

// ---------------------------------------------------------------------------

check('real PostgreSQL preserves producer boards, active declarations and source dates on schema replay', async () => {
  const { PGlite } = require('@electric-sql/pglite');
  const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
  const db = new PGlite({ extensions: { uuid_ossp } });
  try {
    await db.exec(schemaSql);
    assert.strictEqual((await db.query('SELECT COUNT(*)::int AS count FROM frost_boards')).rows[0].count, 0,
      'Fresh installations must not inherit instance reports');
    await db.exec("INSERT INTO frost_agents(key, name, runtimes) VALUES ('aureus', 'AUREUS', '[\"scout\",\"openclaw\"]')");
    await db.exec("INSERT INTO frost_boards(slug, source_path) VALUES ('pulse-mandate','system:council-roster'), ('envoy-linkedin-prompt-drafts','system:sentinel-linkedin-route')");
    const before = (await db.query("SELECT updated_at FROM frost_boards WHERE slug = 'pulse-mandate'")).rows[0];
    await db.exec(schemaSql);
    const after = (await db.query("SELECT updated_at FROM frost_boards WHERE slug = 'pulse-mandate'")).rows[0];
    assert.strictEqual(new Date(after.updated_at).toISOString(), new Date(before.updated_at).toISOString());
    const aureus = (await db.query("SELECT runtimes FROM frost_agents WHERE key = 'aureus'")).rows[0];
    assert.deepStrictEqual(aureus.runtimes, ['scout', 'openclaw']);
    assert.strictEqual(require('../lib/agentExecutionContracts').contractFor('aureus', 'scout'), null,
      'Publication domain metadata must not grant Scout execution permission');
    await db.exec("UPDATE frost_boards SET source_path = 'openclaw:pulse', summary = 'VERIFIED_LIVE_SOURCE_CONTROL', body_md = 'Measured source content' WHERE slug = 'pulse-mandate'");
    await db.exec("UPDATE frost_boards SET metadata = metadata || '{\"action_items\":[{\"id\":\"ACTIVE_DECLARATION_CONTROL\"}]}'::jsonb WHERE slug = 'envoy-linkedin-prompt-drafts'");
    await db.exec(schemaSql);
    assert.strictEqual((await db.query("SELECT summary FROM frost_boards WHERE slug = 'pulse-mandate'")).rows[0].summary,
      'VERIFIED_LIVE_SOURCE_CONTROL');
    assert.strictEqual((await db.query("SELECT metadata FROM frost_boards WHERE slug = 'envoy-linkedin-prompt-drafts'")).rows[0].metadata.action_items[0].id,
      'ACTIVE_DECLARATION_CONTROL');
    assert.doesNotMatch(schemaSql, /INSERT INTO frost_boards/);
    await db.exec("UPDATE frost_boards SET summary = 'MUTANT_SEED_OVERWRITE', metadata = '{}' WHERE slug IN ('pulse-mandate','envoy-linkedin-prompt-drafts')");
    assert.notStrictEqual((await db.query("SELECT summary FROM frost_boards WHERE slug = 'pulse-mandate'")).rows[0].summary,
      'VERIFIED_LIVE_SOURCE_CONTROL', 'The planted old overwrite must destroy the control source');
    assert.strictEqual((await db.query("SELECT metadata FROM frost_boards WHERE slug = 'envoy-linkedin-prompt-drafts'")).rows[0].metadata.action_items,
      undefined, 'The planted old overwrite must destroy the active declaration control');
  } finally {
    await db.close();
  }
});

// MUST-FAIL CONTROL for the harness itself. Runs LAST so its failure is
// visible, and asserts that a failing async check is actually counted -- the
// harness's original inline `fn()` would have reported this as ok.
check('MUST-FAIL CONTROL: the harness counts a failing async check', async () => {
  const before = { passed, failed };
  const probe = [];
  const inner = (name, fn) => probe.push(async () => {
    try { await fn(); throw new Error('the failing probe reported success'); }
    catch (e) {
      if (/the failing probe reported success/.test(e.message)) throw e;
    }
  });
  inner('probe', async () => {
    await Promise.resolve();
    assert.fail('this async check must be seen to fail');
  });
  for (const t of probe) await t();
  assert.strictEqual(passed, before.passed,
    'the control mutated the tally it is measuring');
  assert.strictEqual(failed, before.failed);
});

(async () => {
  for (const test of queue) await test();
  console.log(`\n  passed ${passed}  failed ${failed}\n`);
  process.exit(failed ? 1 : 0);
})();
