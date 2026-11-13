'use strict';

async function repositoryBoardEvidence({ repository, token, fetchImpl = fetch, now = Date.now }) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository || '') || !token) {
    throw new Error('Configure the repository and GitHub read credential in Admin > Frost widgets');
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
  const url = value => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'https:' && parsed.hostname === 'github.com'
        && !parsed.username && !parsed.password ? parsed.href : '';
    } catch { return ''; }
  };
  return {
    checkedAt, scope: 'Admin-configured repository only; at most 20 open changes and 5 workflow runs. No deployment verification.',
    repository: info.full_name, ref: info.default_branch, sha: commit.sha,
    url: url(info.html_url),
    changes: changes.slice(0, 20).map(change => ({
      number: change.number, title: String(change.title || '').slice(0, 300),
      type: change.pull_request ? 'pull_request' : 'issue', url: url(change.html_url),
      updated_at: change.updated_at,
    })),
    checks: runs.workflow_runs.slice(0, 5).map(run => ({
      name: String(run.name || '').slice(0, 160), sha: run.head_sha,
      ref: run.head_branch, status: run.status, conclusion: run.conclusion,
      url: url(run.html_url), updated_at: run.updated_at,
    })),
    sections: [{
      id: 'configured-repository', label: info.full_name, source: 'GitHub REST read-only repository evidence',
      state: 'available', observed_at: checkedAt,
      detail: `Read default ref ${info.default_branch} at ${commit.sha}, up to 20 open changes and 5 recent workflow runs. A run for another SHA is not validation of this commit; merged or passing is not deployed.`,
    }],
    kpis: [{ id: 'open-changes-returned', label: 'Open changes returned (maximum 20)',
      value: String(changes.slice(0, 20).length), unit: 'records', measured_at: checkedAt, status: 'neutral' }],
  };
}

module.exports = { repositoryBoardEvidence };
