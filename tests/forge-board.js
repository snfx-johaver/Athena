'use strict';

const assert = require('node:assert/strict');
const { boardColumn, addSection, insertAfterMedia, mergeReportHtml } = require('../lib/forgeBoard');
const { firstPassCiState, forgeBoardData } = require('../lib/widgetData');
const { summarizeHealth } = require('../public/js/frost/codeWorkspace');
const issue = { labels: ['forge'], assignees: [] };
const pr = { state: 'open', draft: false, ciState: 'success' };

assert.equal(boardColumn(issue, []), 'Scoped');
assert.equal(boardColumn({ ...issue, assignees: ['copilot-swe-agent[bot]'] }, []), 'Building');
assert.equal(boardColumn(issue, [{ ...pr, draft: true }]), 'Building');
assert.equal(boardColumn(issue, [pr]), 'Review');
assert.equal(boardColumn(issue, [{ ...pr, state: 'merged' }]), 'Merged');
assert.equal(boardColumn(issue, [{ ...pr, ciState: 'failing' }]), 'Blocked');
assert.equal(boardColumn({ ...issue, labels: ['forge', 'blocked'] }, [pr]), 'Blocked');
assert.equal(boardColumn(issue, [{ ...pr, ciState: 'unknown' }]), 'Review');
assert.equal(boardColumn({ ...issue, assignees: ['copilot'] }, []), 'Building');
assert.throws(() => boardColumn(issue, [{ ...pr, ciState: undefined }]), /Incomplete/);

const content = { hero: { retained: true }, sections: [
  { id: 'about', template: 'about', sortOrder: 0 },
  { id: 'media-page', template: 'kometa', sortOrder: 4, visible: true },
  { id: 'forge', template: 'text', sortOrder: 8 },
] };
const withForge = addSection(content);
assert.deepEqual(withForge.sections.map(section => section.id), ['about', 'media-page', 'forge-page', 'forge']);
assert.equal(withForge.sections[2].template, 'forge');
assert.equal(withForge.sections[2].authOnly, true);
assert.equal(addSection(withForge), withForge, 'Restart must preserve saved order, visibility and section identity');
assert.equal(content.sections.length, 3);
assert.deepEqual(insertAfterMedia([{ id: 'a', sortOrder: 0 }], { id: 'new' }).map(section => section.id), ['a', 'new']);
assert.throws(() => addSection({ sections: Array.from({ length: 30 }, (_, id) => ({ id: String(id) })) }), /30 sections/);
assert.equal(require('../lib/contentSections').sanitizeSection({ id: 'private-forge', template: 'forge', visible: true, authOnly: false }, 0).section.authOnly, true);
const baselineHtml = '<h2>Build &amp; Delivery</h2><ul><li>Release SHA aabbccdd succeeded.</li></ul>';
const repositoryHtml = '<h2>Repository status</h2><h3>Recent workflow runs</h3><ul><li>Release on aabbccdd: success.</li></ul><h3>Open changes</h3><ul><li>Issue #42 needs verification.</li></ul>';
const mergedHtml = mergeReportHtml(baselineHtml, repositoryHtml);
assert.ok(mergedHtml.startsWith(baselineHtml));
assert.equal(mergedHtml.split('aabbccdd').length - 1, 1);
assert.equal(mergedHtml.split('Issue #42').length - 1, 1);
assert.doesNotMatch(mergedHtml, /Repository status|Recent workflow runs/);
assert.match(mergeReportHtml(baselineHtml, '<h3>New evidence</h3><p>Release SHA aabbccdd succeeded but a deployment check remains missing.</p>'), /deployment check remains missing/,
  'A shared SHA must not erase new evidence or diagnostic details');
assert.match(mergeReportHtml('<p>PR #42 remains open.</p>', '<p>PR #42 has a newly identified blocker.</p>'), /newly identified blocker/,
  'A shared PR identity is not proof of duplicate information');
const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/css/style.css'), 'utf8');
function sharedReportLayout(source) {
  assert.match(source, /\.section-custom--command \.section-content,\s*\.section-custom--forge \.section-content\s*\{/);
  assert.match(source, /\.custom-body--command,\s*\.custom-body--forge\s*\{/);
}
sharedReportLayout(css);
assert.throws(() => sharedReportLayout(css.replace(/--forge/g, '--removed')), /did not match/,
  'A missing Forge outer layout must not pass merely because the inner report renderer is shared');

const connection = (nodes, hasNextPage = false, endCursor = null) => ({
  nodes, pageInfo: { hasNextPage, endCursor },
});
const firstCommit = {
  oid: 'first-commit',
  checkSuites: connection([{
    workflowRun: { databaseId: 99 },
    checkRuns: connection([
      { databaseId: 101, status: 'COMPLETED', conclusion: 'FAILURE' },
      { databaseId: 102, status: 'COMPLETED', conclusion: 'SUCCESS' },
    ]),
  }]),
};
const firstJob = {
  run_attempt: 1, head_sha: 'first-commit', status: 'completed', conclusion: 'failure',
  check_run_url: 'https://api.github.com/repos/owner/repo/check-runs/101',
};
const attempts = new Map([[99, [firstJob]]]);
assert.equal(firstPassCiState(firstCommit, attempts), 'failure', 'a successful rerun cannot erase a failed first attempt');
assert.equal(firstPassCiState(firstCommit, new Map()), 'unknown');
assert.equal(firstPassCiState({ ...firstCommit, checkSuites: connection(firstCommit.checkSuites.nodes, true) }, attempts), 'unknown');
assert.equal(firstPassCiState(firstCommit, new Map([[99, [{ ...firstJob, head_sha: 'other' }]]])), 'unknown');
const passedJob = { ...firstJob, conclusion: 'success', check_run_url: firstJob.check_run_url.replace('101', '102') };
assert.equal(firstPassCiState(firstCommit, new Map([[99, [passedJob]]])), 'success');

const health = summarizeHealth({
  issues: [
    { number: 1, labels: ['forge'], createdAt: '2026-01-01T00:00:00Z' },
    { number: 2, labels: ['rollback'], createdAt: '2026-01-01T00:00:00Z' },
  ],
  pullRequests: [
    { number: 11, issueNumbers: [1, 2], state: 'merged', mergedAt: '2026-01-02T00:00:00Z', labels: [], firstPassCi: 'success' },
    { number: 12, issueNumbers: [1], state: 'merged', mergedAt: '2026-01-03T00:00:00Z', labels: ['rollback'], firstPassCi: 'failure' },
    { number: 13, issueNumbers: [2], state: 'merged', mergedAt: '2026-01-04T00:00:00Z', labels: [], firstPassCi: 'unknown' },
    { number: 14, issueNumbers: [2], state: 'open', labels: [], firstPassCi: 'failure' },
  ],
});
assert.deepEqual(health, {
  median: 86400000, mergedCount: 2, rollbackCount: 2, firstPass: { passed: 1, known: 3, unknown: 1 },
});

async function exerciseBoardReads() {
  const originalFetch = global.fetch;
  const calls = [];
  const issueNode = number => ({
    number, title: 'Issue ' + number, url: 'https://github.com/owner/repo/issues/' + number,
    state: 'CLOSED', createdAt: '2026-01-01T00:00:00Z', closedAt: '2026-01-02T00:00:00Z',
    labels: connection([{ name: 'forge' }]), assignees: connection([]),
  });
  const pullNode = (number, state, issueNumber) => ({
    number, title: 'PR ' + number, url: 'https://github.com/owner/repo/pull/' + number,
    state, isDraft: false, mergedAt: state === 'MERGED' ? '2026-01-02T00:00:00Z' : null,
    labels: connection([]), closingIssuesReferences: connection([
      { number: issueNumber, repository: { nameWithOwner: 'owner/repo' } },
      { number: 999, repository: { nameWithOwner: 'other/repo' } },
    ]),
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS',
      contexts: connection([{ name: 'CI', status: 'COMPLETED', conclusion: 'SUCCESS' }]) } } }] },
  });
  global.fetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith('/graphql')) {
      const { query, variables } = JSON.parse(options.body);
      if (query.includes('query ForgeFirstChecks')) {
        return { ok: true, json: async () => ({ data: { repository: {
          pullRequest: { commits: { nodes: [{ commit: firstCommit }] } },
        } } }) };
      }
      assert.match(query, /states: \[OPEN, CLOSED, MERGED\]/);
      const secondPage = variables.issueCursor === 'issues-1';
      const currentIssue = issueNode(secondPage ? 2 : 1);
      if (options.headers.Authorization === 'Bearer incomplete-token') currentIssue.labels.pageInfo.hasNextPage = true;
      return { ok: true, json: async () => ({ data: { repository: {
        issues: connection([currentIssue], !secondPage, secondPage ? null : 'issues-1'),
        pullRequests: connection([secondPage ? pullNode(12, 'OPEN', 2) : pullNode(11, 'MERGED', 1)],
          !secondPage, secondPage ? null : 'pulls-1'),
      } } }) };
    }
    if (url.includes('/actions/runs/99/attempts/1/jobs')) {
      return { ok: true, json: async () => ({ total_count: 1, jobs: [firstJob] }) };
    }
    if (url.includes('/code-scanning/alerts')) {
      return { ok: true, json: async () => url.includes('&page=1') ? Array.from({ length: 100 }, () => ({})) : [{}, {}] };
    }
    if (url.includes('/secret-scanning/alerts')) return { ok: false };
    if (url.includes('/dependabot/alerts')) return { ok: true, json: async () => [] };
    assert.fail('Unexpected GitHub request: ' + url);
  };
  try {
    const config = { repositories: [{ repository: 'owner/repo', domain: 'Private' }], token: 'board-token' };
    const board = await forgeBoardData(config);
    assert.equal(board.repositories[0].status, 'available');
    assert.equal(board.repositories[0].issues.length, 2);
    assert.equal(board.repositories[0].pullRequests.length, 2);
    assert.equal(board.repositories[0].pullRequests[0].state, 'merged');
    assert.deepEqual(board.repositories[0].pullRequests[0].issueNumbers, [1]);
    assert.equal(boardColumn(board.repositories[0].issues[0], [board.repositories[0].pullRequests[0]]), 'Merged');
    assert(!calls.some(call => call.url.includes('/alerts') || call.url.includes('/attempts/')));

    const withHealth = await forgeBoardData({ ...config, includeHealth: true });
    assert.equal(withHealth.repositories[0].pullRequests[0].firstPassCi, 'failure');
    assert.deepEqual(withHealth.repositories[0].securityAlerts,
      { codeScanning: 102, secretScanning: null, dependabot: 0 });
    const incomplete = await forgeBoardData({ ...config, token: 'incomplete-token' });
    assert.equal(incomplete.repositories[0].status, 'partial');
    assert.match(incomplete.repositories[0].reason, /incomplete/i);
    const privateMessage = 'PRIVATE_DIAGNOSTIC github_pat_private-token';
    const cases = [
      ['timeout', async () => { throw Object.assign(new Error(privateMessage), { name: 'AbortError' }); },
        'GitHub request timed out. Retry shortly.'],
      ['network', async () => { throw new Error(privateMessage); }, 'GitHub network request failed. Check server connectivity.'],
      ['http', async () => ({ ok: false, status: 403, statusText: privateMessage, headers: { secret: privateMessage } }),
        'GitHub HTTP 403. Check widget access.'],
      ['http-rate', async () => ({ ok: false, status: 429 }), 'GitHub HTTP 429. Retry later.'],
      ['http-server', async () => ({ ok: false, status: 503 }), 'GitHub HTTP 503. Retry shortly.'],
      ['http-invalid', async () => ({ ok: false, status: privateMessage }), 'GitHub HTTP response invalid. Retry the Board read.'],
      ['json', async () => ({ ok: true, json: async () => { throw new SyntaxError(privateMessage); } }),
        'GitHub response invalid. Retry the Board read.'],
      ['permission', { errors: [{ type: 'FORBIDDEN', message: privateMessage }] }, 'GitHub GraphQL permission denied. Check widget permissions.'],
      ['permission-code', { errors: [{ extensions: { code: 'INSUFFICIENT_SCOPES' }, message: privateMessage }] },
        'GitHub GraphQL permission denied. Check widget permissions.'],
      ['mixed-permission', { errors: [{ type: 'UNKNOWN', extensions: { code: 'FORBIDDEN' }, message: privateMessage }] },
        'GitHub GraphQL permission denied. Check widget permissions.'],
      ['rate', { errors: [{ type: 'RATE_LIMITED', message: privateMessage }] }, 'GitHub GraphQL rate limited. Retry later.'],
      ['query', { errors: [{ extensions: { code: 'GRAPHQL_VALIDATION_FAILED' }, message: privateMessage }] },
        'GitHub GraphQL query rejected. Check Board query compatibility.'],
      ['resource', { errors: [{ type: 'MAX_NODE_LIMIT_EXCEEDED', message: privateMessage }] },
        'GitHub GraphQL resource limit. Check Board query limits.'],
      ['not-found', { errors: [{ type: 'NOT_FOUND', message: privateMessage }] },
        'GitHub GraphQL repository not found. Check repository selection.'],
      ['unknown', { errors: [{ type: privateMessage, message: privateMessage }] }, 'GitHub GraphQL error. Retry later.'],
      ['invalid-errors', { errors: privateMessage }, 'GitHub GraphQL response invalid. Retry the Board read.'],
      ['missing', { data: { repository: null } }, 'GitHub repository projection missing. Refresh Board.'],
      ['null', null, 'GitHub GraphQL response invalid. Retry the Board read.'],
    ];
    for (const [name, response, reason] of cases) {
      global.fetch = typeof response === 'function' ? response
        : async () => ({ ok: true, json: async () => response });
      const token = `diagnostic-${name}-private`;
      const result = await forgeBoardData({ ...config, token });
      assert.equal(result.repositories[0].status, 'unavailable', name);
      assert.equal(result.repositories[0].reason, reason, name);
      assert(reason.split(/\s+/).length <= 12, `${name}: cause and action stay within twelve words`);
      assert.deepEqual(result.repositories[0].issues, [], name);
      assert.deepEqual(result.repositories[0].pullRequests, [], name);
      assert(!JSON.stringify(result).includes(privateMessage), `${name}: raw errors must not escape`);
      assert(!JSON.stringify(result).includes(token), `${name}: credentials must not escape`);
    }
    global.fetch = async () => ({ ok: true, json: async () => ({ errors: [],
      data: { repository: { issues: connection([]), pullRequests: connection([]) } } }) });
    const empty = await forgeBoardData({ ...config, token: 'successful-empty-errors' });
    assert.equal(empty.repositories[0].status, 'available', 'confirmed empty connections are distinct from failed reads');
  } finally {
    global.fetch = originalFetch;
  }
}
exerciseBoardReads().then(() => console.log('Forge board and health evidence passed')).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
