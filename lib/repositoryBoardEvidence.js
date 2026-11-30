'use strict';

const { displayText: assistantText } = require('../public/js/frost/persona');

async function repositoryBoardEvidence({ repository, token, fetchImpl = fetch, now = Date.now }) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository || '') || !token) {
    throw new Error(assistantText('Configure the repository and GitHub read credential in Admin > Frost widgets'));
  }
  const checkedAt = new Date(now()).toISOString();
  async function read(suffix) {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}${suffix}`, {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
        'User-Agent': 'athena-board-evidence' },
      redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`GitHub repository evidence HTTP ${response.status}`);
    return response.json();
  }
  const info = await read('');
  if (info.full_name?.toLowerCase() !== repository.toLowerCase()
      || typeof info.default_branch !== 'string' || !info.default_branch) {
    throw new Error('GitHub returned no matching repository/default ref');
  }
  const [commit, changes, runs] = await Promise.all([
    read(`/commits/${encodeURIComponent(info.default_branch)}`),
    read('/issues?state=open&per_page=20'),
    read('/actions/runs?per_page=5'),
  ]);
  if (!/^[a-f0-9]{40,64}$/.test(commit?.sha || '') || !Array.isArray(changes)
      || !Array.isArray(runs?.workflow_runs)) throw new Error('GitHub returned invalid repository evidence');
  const headRuns = await read(`/actions/runs?head_sha=${commit.sha}&per_page=5`);
  if (!Array.isArray(headRuns?.workflow_runs) || !Number.isSafeInteger(headRuns.total_count)
      || headRuns.total_count < headRuns.workflow_runs.length || headRuns.workflow_runs.length > 5
      || headRuns.workflow_runs.some(run => run?.head_sha !== commit.sha)) {
    throw new Error('GitHub returned invalid current-head workflow evidence');
  }
  const url = value => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'https:' && parsed.hostname === 'github.com'
        && !parsed.username && !parsed.password ? parsed.href : '';
    } catch { return ''; }
  };
  const workflow = run => ({
    name: String(run.name || '').slice(0, 160), sha: run.head_sha,
    ref: run.head_branch, status: run.status, conclusion: run.conclusion,
    url: url(run.html_url), updated_at: run.updated_at,
  });
  return {
    checkedAt, scope: 'Admin-configured repository only; at most 20 open changes, 5 recent workflow runs and 5 separately queried current-head runs. No deployment verification.',
    repository: info.full_name, ref: info.default_branch, sha: commit.sha,
    url: url(info.html_url),
    changes: changes.slice(0, 20).map(change => ({
      number: change.number, title: String(change.title || '').slice(0, 300),
      type: change.pull_request ? 'pull_request' : 'issue', url: url(change.html_url),
      updated_at: change.updated_at,
    })),
    checks: runs.workflow_runs.slice(0, 5).map(workflow),
    currentHeadChecks: { sha: commit.sha, total: headRuns.total_count,
      truncated: headRuns.total_count > headRuns.workflow_runs.length,
      runs: headRuns.workflow_runs.map(workflow) },
    sections: [{
      id: 'configured-repository', label: info.full_name, source: 'GitHub REST read-only repository evidence',
      state: 'available', observed_at: checkedAt,
      detail: `Read default ref ${info.default_branch} at ${commit.sha}, up to 20 open changes and 5 recent workflow runs. A run for another SHA is not validation of this commit; merged or passing is not deployed.`,
    }, {
      id: 'current-head-workflows', label: 'Workflow runs for the observed default-ref SHA',
      source: 'GitHub REST head_sha-filtered workflow run query',
      state: 'available', observed_at: checkedAt,
      detail: `Queried exact SHA ${commit.sha}: ${headRuns.total_count} recorded workflow runs; `
        + `${headRuns.workflow_runs.length} returned (maximum 5). `
        + 'No recorded run is not a failing check. This query does not attest required-check policy, merge readiness or deployment.',
    }],
    kpis: [{ id: 'open-changes-returned', label: 'Open changes returned (maximum 20)',
      value: String(changes.slice(0, 20).length), unit: 'records', measured_at: checkedAt, status: 'neutral' }],
  };
}

module.exports = { repositoryBoardEvidence };
