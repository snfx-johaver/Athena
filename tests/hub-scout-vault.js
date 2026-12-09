'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { projectHub, initializeIdentityRegistry, readWorkSource, FIELDS } = require('../integrations/scout/hub-board-projection.cjs');
const { hubWork, hubResult, hubFeedback } = require('../integrations/scout/hub-action-worker.cjs');
const { normaliseHubTeam } = require('../lib/frostHubTeam');
const actions = require('../lib/frostActions');
const workerFile = process.argv.find(value => value.startsWith('--worker='))?.slice(9);
let checks = 0;
async function check(label, fn) { await fn(); checks++; console.log(`ok ${label}`); }

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-safe-worker-'));
  const oldToken = process.env.FROST_SCOUT_ACTION_TOKEN;
  process.env.FROST_SCOUT_ACTION_TOKEN = 'fixture-only-'.repeat(4);
  try {
    const write = (relative, text) => {
      const file = path.join(root, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    };
    write('30-Areas/team/fixture.md', '---\ntitle: Fixture Person\nalias: immutable-directory-alias\nupdated: 2026-10-01\n---\n## Last 1:1\nDate: —\nNotes: —\n## Growth Areas\nPRIVATE SENTINEL MUST NEVER PROJECT\n');
    const today = new Date().toISOString().slice(0, 10);
    const prep = `---\nupdated: ${today}\n---\n## Current prep - ${today}\n### Fixture Person - ${today} 11:00\n| Field | Prep |\n| --- | --- |\n` +
      FIELDS.map(field => `| ${field} | Confirm the dated owner; no completed outcome is established. |`).join('\n');
    write('40-Resources/leadership/one-on-one-prep-board.md', prep);
    write('40-Resources/leadership/team-pulse-board.md',
      `## Weekly Pulse - ${today}\n| Person | Status | Uncertainty | Move |\n| Fixture Person | Closure check: a follow-up was proposed. | Completion is unknown. | Confirm the owner. |\n## History\nPRIVATE HISTORY MUST NEVER PROJECT\n`);
    const projection = projectHub(root, [{ name: 'Fixture Person', role: 'employee' }]);
    const board = { slug: 'hub-one-on-one-prep', agent_key: 'hub', visibility: 'private',
      checksum: 'a'.repeat(64), metadata: { ...projection, action_runtime: 'scout' } };
    const item = projection.action_items[0];
    const member = projection.hub_team.members[0];
    const config = { enabled: true, hub_actions_enabled: true, expected_host: 'fixture-host',
      worker_id: 'scout-fixture-host-board-actions', runtime: 'scout' };
    const makeAction = (id, type = 'send') => {
      const prepared = actions.prepareActionRequest({ board, item, actionType: type, owner: 'fixture-owner',
        userComment: 'Prepare a short private confirmation question; do not send.',
        idempotencyKey: '12345678-1234-4234-9234-123456789abc',
        env: { FROST_SCOUT_HUB_ACTIONS_ENABLED: 'true' } });
      if (type === 'send') assert.match(prepared.error, /runtime is not allowed/);
      else assert(!prepared.error, prepared.error);
      return { id, board_slug: board.slug, board_checksum: board.checksum, agent_key: 'hub',
        item_id: item.id, item_label: item.label, capability: item.capability, action_type: type,
        authorization_mode: type === 'send' ? 'prepare' : prepared.action.authorizationMode,
        action_payload: type === 'send' ? {
          fingerprint: actions.actionFingerprint(board, item), preview: item.suggested_action || item.label,
          target: item.target, payload: item.payload, feedback: {},
          user_comment: 'Prepare a short private confirmation question; do not send.',
        } : prepared.action.actionPayload,
        requested_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3600000).toISOString(),
        lease_expires_at: new Date(Date.now() + 900000).toISOString() };
    };
    const action = makeAction('fixture-prep');
    await check('real projection validates five sentences, eight rows and explicit missing transcripts', () => {
      const normalized = normaliseHubTeam(projection.hub_team);
      assert(!normalized.error, normalized.error);
      assert.equal(member.status_sentences.length, 5);
      assert.deepEqual(Object.keys(member.prep), FIELDS);
      assert.equal(member.transcript_availability, 'unavailable');
      assert(!JSON.stringify(projection).includes('PRIVATE'));
      assert(member.sources.every(source => source.url.includes(member.id)));
    });
    await check('renaming display identity never changes authoritative employee id', () => {
      const file = path.join(root, '30-Areas/team/fixture.md');
      const original = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(file, original.replace('title: Fixture Person', 'title: Renamed Person'));
      const renamed = projectHub(root, [{ name: 'Renamed Person', role: 'employee' }]);
      assert.equal(renamed.hub_team.members[0].id, member.id);
      fs.writeFileSync(file, original);
    });
    await check('persisted identity survives directory-alias changes and cannot be overwritten', () => {
      fs.mkdirSync(path.join(root, '_meta', 'frost', 'dashboards'), { recursive: true });
      initializeIdentityRegistry(root, [{ name: 'Fixture Person', role: 'employee' }]);
      const file = path.join(root, '30-Areas/team/fixture.md');
      const original = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(file, original.replace('immutable-directory-alias', 'new-directory-alias'));
      assert.equal(projectHub(root, [{ name: 'Fixture Person', role: 'employee' }]).hub_team.members[0].id, member.id);
      assert.throws(() => initializeIdentityRegistry(root, [{ name: 'Fixture Person', role: 'employee' }]), /already exists/);
      fs.writeFileSync(file, original);
    });
    await check('a later dated closure check never inherits an earlier action completion', () => {
      const file = path.join(root, '40-Resources/leadership/team-pulse-board.md');
      const original = fs.readFileSync(file, 'utf8');
      const next = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
      fs.writeFileSync(file, original.replace('Weekly Pulse - ' + today, 'Weekly Pulse - ' + next));
      const later = projectHub(root, [{ name: 'Fixture Person', role: 'employee' }]);
      assert.equal(later.hub_team.members[0].id, member.id);
      assert.notEqual(later.action_items[0].id, item.id);
      fs.writeFileSync(file, original.replace('a follow-up was proposed', 'a dated follow-up was proposed'));
      assert.equal(projectHub(root, [{ name: 'Fixture Person', role: 'employee' }]).action_items[0].id, item.id);
      fs.writeFileSync(file, original);
    });
    await check('retired HUB source route denies anonymous reads and never reopens retained work context', async () => {
      const express = require('express');
      const app = express();
      const serverText = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
      const start = serverText.indexOf("app.get('/api/frost/hub/sources/");
      assert(start >= 0);
      const end = serverText.indexOf("app.get('/api/frost/boards'", start);
      new Function('app', 'requireAuth', 'dal', 'frostHubTeam', 'logger', serverText.slice(start, end))(
        app, (req, res, next) => req.headers['x-fixture-auth'] === 'yes' ? next() : res.sendStatus(401),
        { frost: { listBoards: async () => assert.fail('Retired route must not query work records') } }, require('../lib/frostHubTeam'),
        { error: () => assert.fail('Unexpected source route failure') });
      const server = app.listen(0, '127.0.0.1');
      await new Promise(resolve => server.once('listening', resolve));
      try {
        const url = `http://127.0.0.1:${server.address().port}/api/frost/hub/sources/${member.id}/pulse`;
        assert.equal((await fetch(url)).status, 401);
        const response = await fetch(url, { headers: { 'x-fixture-auth': 'yes' } });
        assert.equal(response.status, 410);
        assert.match(response.headers.get('cache-control'), /no-store/);
        const content = await response.text();
        assert(content.includes('retired'));
        assert(!content.includes('PRIVATE'));
        assert.equal((await fetch(url.replace(member.id, 'different-person'),
          { headers: { 'x-fixture-auth': 'yes' } })).status, 410);
      } finally { await new Promise(resolve => server.close(resolve)); }
    });
    await check('unsafe roots, missing alias and changed source controls fail', () => {
      assert.throws(() => readWorkSource(root, '40-Resources/leadership/../private.md'));
      const file = path.join(root, '30-Areas/team/fixture.md');
      const original = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(file, original.replace('alias:', 'unsupported:'));
      assert.throws(() => projectHub(root, [{ name: 'Fixture Person', role: 'employee' }]), /alias/);
      fs.writeFileSync(file, original);
      assert.throws(() => hubWork(action, board, root, { ...config, hub_actions_enabled: false }), /activation/);
      const changed = structuredClone(board);
      changed.metadata.hub_team.members[0].sources.find(source => source.id === 'pulse').source_hash = 'b'.repeat(64);
      assert.throws(() => hubWork(action, changed, root, config), /changed/);
    });
    await check('edited prompt produces prepare-only work and exact source evidence', () => {
      const work = hubWork(action, board, root, config);
      assert(work.instructions.includes('Do not send'));
      assert(work.safe_sources.length);
      assert.throws(() => hubResult({ evidence: [] }, action, board, root, config), /evidence/);
      const result = hubResult({ final_preview: 'Private proposal.', evidence: work.result_schema.evidence }, action, board, root, config);
      assert.equal(result.draft_only, true);
      assert.equal(result.changes.length, 0);
      assert.throws(() => hubWork({ ...action, authorization_mode: 'execute' }, board, root, config), /prepare-mode/);
    });
    await check('dismissal is not owner-performed completion', () => {
      const dismissed = hubFeedback(makeAction('dismiss-test', 'dismiss'), board, config);
      const done = hubFeedback(makeAction('done-test', 'done'), board, config);
      assert.equal(dismissed.evidence[0].work_performed, false);
      assert.equal(done.evidence[0].owner_assertion, true);
      const invalid = makeAction('bad-dismiss', 'dismiss');
      invalid.action_payload.feedback.work_performed = true;
      assert.throws(() => hubFeedback(invalid, board, config), /dismissal/);
    });
    if (workerFile) {
      assert(path.isAbsolute(workerFile), 'worker path must be absolute');
      const worker = require(workerFile);
      write('frost-action-consumer.json', JSON.stringify(config));
      const requests = [];
      const fetchFor = (claim, failAck = false) => async (url, options) => {
        const body = JSON.parse(options.body);
        requests.push({ url, body });
        if (url.endsWith('/claim')) return Response.json({ action: claim });
        if (failAck) return new Response(null, { status: 503 });
        return Response.json({ action: { id: claim.id, status: body.status, receipt: body.receipt } });
      };
      const deps = { host: 'fixture-host', localRoot: root, vaultRoot: root, resolveBoard: () => board };
      await check('actual on-demand worker claims HUB once without claiming preparation completed', async () => {
        await worker.run(['--once'], { ...deps, fetchFn: fetchFor(action) });
        assert.equal(requests.length, 1);
        const work = JSON.parse(fs.readFileSync(path.join(root, 'frost-actions', config.worker_id, action.id + '.work.json')));
        assert.equal(work.action.action_payload.user_comment, action.action_payload.user_comment);
        assert(work.safe_sources.length);
      });
      const resultFile = path.join(root, 'reviewed-result.json');
      fs.writeFileSync(resultFile, JSON.stringify({ ...hubWork(action, board, root, config).result_schema,
        final_preview: 'Independently reviewed private fixture proposal.' }));
      await check('actual result path requires evidence and retains failed ACK for replay', async () => {
        await assert.rejects(worker.run(['--result=' + resultFile], { ...deps, fetchFn: fetchFor(action, true) }), /HTTP 503/);
        const spool = path.join(root, 'frost-actions', config.worker_id);
        assert(fs.existsSync(path.join(spool, action.id + '.ack-pending.json')));
        assert(!fs.existsSync(path.join(spool, action.id + '.ack-confirmed.json')));
        const original = fs.readFileSync(resultFile, 'utf8');
        fs.writeFileSync(resultFile, JSON.stringify({ ...JSON.parse(original), final_preview: 'Changed pending proposal.' }));
        await assert.rejects(worker.run(['--result=' + resultFile], { ...deps,
          fetchFn: () => assert.fail('Edited pending result must not be acknowledged') }), /pending reviewed/);
        fs.writeFileSync(resultFile, original);
        await worker.run(['--result=' + resultFile], { ...deps,
          resolveBoard: () => assert.fail('Replay uses independently verified original receipt, never reexecutes'),
          fetchFn: fetchFor(action) });
        assert(fs.existsSync(path.join(spool, action.id + '.ack-confirmed.json')));
      });
      await check('actual confirmed result retry is request-free and rejects edited preview', async () => {
        await worker.run(['--result=' + resultFile], { ...deps, fetchFn: () => assert.fail('No duplicate request') });
        const value = JSON.parse(fs.readFileSync(resultFile));
        fs.writeFileSync(resultFile, JSON.stringify({ ...value, final_preview: 'Changed result.' }));
        await assert.rejects(worker.run(['--result=' + resultFile], { ...deps,
          fetchFn: () => assert.fail('No edited terminal request') }), /already-confirmed/);
      });
      await check('actual worker durably records completion/dismissal and replays lost feedback ACK without changing the ledger', async () => {
        for (const type of ['done', 'dismiss']) {
          const feedback = makeAction('fixture-feedback-' + type, type);
          const ledgerFile = path.join(root, '_meta', 'frost', 'actions', 'feedback', feedback.id + '.json');
          await assert.rejects(worker.run(['--once'], { ...deps, fetchFn: async (url, options) => {
            if (!url.endsWith('/claim')) {
              const ledger = JSON.parse(fs.readFileSync(ledgerFile));
              assert.equal(ledger.feedback.disposition, type === 'done' ? 'completed' : 'dismissed');
              assert.equal(ledger.feedback.work_performed, type === 'done');
            }
            return fetchFor(feedback, true)(url, options);
          } }), /HTTP 503/);
          const originalLedger = fs.readFileSync(ledgerFile, 'utf8');
          const spool = path.join(root, 'frost-actions', config.worker_id);
          const pendingFile = path.join(spool, feedback.id + '.ack-pending.json');
          const pending = fs.readFileSync(pendingFile, 'utf8');
          assert(!fs.existsSync(path.join(spool, feedback.id + '.ack-confirmed.json')));
          await worker.run(['--once'], { ...deps,
            resolveBoard: () => assert.fail('Durably reviewed feedback must replay without re-performing source work'),
            fetchFn: fetchFor({ ...feedback, lease_expires_at: new Date(Date.now() + 901000).toISOString() }) });
          assert.equal(fs.readFileSync(ledgerFile, 'utf8'), originalLedger);
          assert.equal(fs.readFileSync(pendingFile, 'utf8'), pending);
          assert(fs.existsSync(path.join(spool, feedback.id + '.ack-confirmed.json')));
          assert.equal(requests.at(-1).body.receipt.feedback_persisted, true);
          assert(requests.at(-1).body.receipt.evidence.length);
          assert.equal(actions.actionDisposition({ ...feedback, status: 'completed' }).state,
            type === 'done' ? 'done' : 'dismissed');
        }
      });
      await check('actual worker blocks disabled HUB, foreign host, changed checksum and missing result evidence', async () => {
        await assert.rejects(worker.run(['--once'], { ...deps, host: 'other-host',
          fetchFn: () => assert.fail('Foreign host must not contact API') }), /exact host/);
        fs.writeFileSync(path.join(root, 'frost-action-consumer.json'), JSON.stringify({ ...config, hub_actions_enabled: false }));
        await worker.run(['--once'], { ...deps, fetchFn: fetchFor(makeAction('disabled-hub')) });
        assert.equal(requests.at(-1).body.status, 'blocked');
        fs.writeFileSync(path.join(root, 'frost-action-consumer.json'), JSON.stringify(config));
        await worker.run(['--once'], { ...deps, resolveBoard: () => ({ ...board, checksum: 'c'.repeat(64) }),
          fetchFn: fetchFor(makeAction('changed-board')) });
        assert.equal(requests.at(-1).body.status, 'blocked');
        const unsupported = makeAction('unsupported-hub');
        unsupported.authorization_mode = 'execute';
        await worker.run(['--once'], { ...deps, fetchFn: fetchFor(unsupported) });
        assert.equal(requests.at(-1).body.status, 'blocked');
        const invalid = makeAction('missing-evidence');
        await worker.run(['--once'], { ...deps, fetchFn: fetchFor(invalid) });
        fs.writeFileSync(resultFile, JSON.stringify({ ...hubWork(invalid, board, root, config).result_schema,
          evidence: [], final_preview: 'Unsubstantiated preview.' }));
        await worker.run(['--result=' + resultFile], { ...deps, fetchFn: fetchFor(invalid) });
        assert.equal(requests.at(-1).body.status, 'blocked');
      });
    }
    console.log(`HUB Scout projection/worker: ${checks} checks passed${workerFile ? ' (actual canonical worker exercised)' : ' (helpers only)'}`);
  } finally {
    if (oldToken === undefined) delete process.env.FROST_SCOUT_ACTION_TOKEN;
    else process.env.FROST_SCOUT_ACTION_TOKEN = oldToken;
    fs.rmSync(root, { recursive: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
