'use strict';

const WORKFLOWS = ['ci.yml', 'regression.yml', 'release.yml'];
const CI_REQUIRED_JOBS = ['lint-and-test', 'hosted-regression / full-regression'];

function successfulRun(run) {
  return run?.status === 'completed' && run.conclusion === 'success';
}

function hasSuccessfulJobs(run, names) {
  if (!Array.isArray(run?.jobs)) return false;
  return names.every(name => run.jobs.some(job =>
    job.name === name && job.status === 'completed' && job.conclusion === 'success'));
}

function exactSourceEvidence(sourceSha, runs) {
  for (const run of runs) {
    if (run.head_sha !== sourceSha || !successfulRun(run)) continue;
    if (run.workflowFile === 'ci.yml' && run.event === 'pull_request'
        && hasSuccessfulJobs(run, CI_REQUIRED_JOBS)) {
      return { kind: 'exact-source-ci', runId: run.id, testedSha: sourceSha };
    }
    if (run.workflowFile === 'regression.yml' && hasSuccessfulJobs(run, ['full-regression'])) {
      return { kind: 'exact-source-regression', runId: run.id, testedSha: sourceSha };
    }
    if (run.workflowFile === 'release.yml' && hasSuccessfulJobs(run, ['regression / full-regression'])) {
      return { kind: 'exact-source-regression', runId: run.id, testedSha: sourceSha };
    }
  }
  return null;
}

function mergedPullRequestEvidence({ sourceSha, sourceTreeSha, pullRequests = [], headTreeShas = {}, runs = [] }) {
  const matches = (Array.isArray(pullRequests) ? pullRequests : []).filter(pr =>
    pr?.merged_at && pr.merge_commit_sha === sourceSha && pr.base?.ref === 'main'
      && /^[a-f0-9]{40,64}$/i.test(pr.head?.sha || ''));
  if (matches.length !== 1) return null;

  const pr = matches[0];
  if (!sourceTreeSha || headTreeShas?.[pr.head.sha] !== sourceTreeSha) return null;
  const mergedAt = Date.parse(pr.merged_at);
  if (!Number.isFinite(mergedAt)) return null;

  const run = (Array.isArray(runs) ? runs : []).find(candidate => {
    if (candidate.workflowFile !== 'ci.yml' || candidate.event !== 'pull_request'
        || candidate.head_sha !== pr.head.sha || !successfulRun(candidate)
        || !hasSuccessfulJobs(candidate, CI_REQUIRED_JOBS)) return false;
    const createdAt = Date.parse(candidate.created_at);
    const updatedAt = Date.parse(candidate.updated_at);
    return Number.isFinite(createdAt) && Number.isFinite(updatedAt)
      && createdAt <= mergedAt && updatedAt <= mergedAt;
  });
  return run ? {
    kind: 'merged-pr-tree-match',
    prNumber: pr.number,
    runId: run.id,
    testedSha: pr.head.sha,
    treeSha: sourceTreeSha,
  } : null;
}

function selectReleaseRegressionEvidence(input) {
  const exact = exactSourceEvidence(input.sourceSha, input.exactSourceRuns || []);
  if (exact) return exact;
  return mergedPullRequestEvidence(input);
}

async function main() {
  const repository = process.env.SOURCE_REPOSITORY || '';
  const sourceSha = process.env.SOURCE_SHA || '';
  const token = process.env.GITHUB_TOKEN || '';
  const apiBase = process.env.GH_API_URL || 'https://api.github.com';
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)
      || !/^[a-f0-9]{40,64}$/i.test(sourceSha) || !token) {
    throw new Error('Repository, exact source SHA, and read-only GitHub token are required');
  }
  const api = new URL(apiBase);
  if (api.protocol !== 'https:' || api.username || api.password || api.search || api.hash) {
    throw new Error('GitHub API base must be credential-free HTTPS');
  }
  const base = api.href.endsWith('/') ? api.href : `${api.href}/`;
  async function get(path) {
    const url = new URL(path.replace(/^\/+/, ''), base);
    const response = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`GitHub API returned HTTP ${response.status} for ${url.pathname}`);
    return response.json();
  }
  async function listRuns(workflowFile, sha) {
    const query = new URLSearchParams({ head_sha: sha, per_page: '100' });
    const result = await get(`/repos/${repository}/actions/workflows/${workflowFile}/runs?${query}`);
    if (!Array.isArray(result.workflow_runs)) {
      throw new Error(`GitHub API omitted workflow runs for ${workflowFile}`);
    }
    return result.workflow_runs.map(run => ({ ...run, workflowFile }));
  }
  async function withJobs(run) {
    const result = await get(`/repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`);
    if (!Array.isArray(result.jobs)) throw new Error(`GitHub API omitted jobs for run ${run.id}`);
    return { ...run, jobs: result.jobs };
  }

  const [sourceCommit, pullRequests, ...sourceRunGroups] = await Promise.all([
    get(`/repos/${repository}/git/commits/${sourceSha}`),
    get(`/repos/${repository}/commits/${sourceSha}/pulls?per_page=100`),
    ...WORKFLOWS.map(workflowFile => listRuns(workflowFile, sourceSha)),
  ]);
  if (!sourceCommit?.tree?.sha || !Array.isArray(pullRequests)) {
    throw new Error('GitHub API omitted source tree or associated pull requests');
  }
  const exactCandidates = sourceRunGroups.flat().filter(run =>
    run.status === 'completed' && run.conclusion === 'success');
  const exactRuns = await Promise.all(exactCandidates.map(withJobs));
  const exact = exactSourceEvidence(sourceSha, exactRuns);
  if (exact) {
    console.log(`Regression evidence reused: ${exact.kind}; source=${sourceSha}; run=${exact.runId}`);
    return;
  }

  const merged = pullRequests.filter(pr =>
    pr?.merged_at && pr.merge_commit_sha === sourceSha && pr.base?.ref === 'main'
      && /^[a-f0-9]{40,64}$/i.test(pr.head?.sha || ''));
  if (merged.length !== 1) {
    throw new Error('No passing exact-source Regression or unique merged-main-PR evidence was found');
  }
  const pr = merged[0];
  const [headCommit, prRuns] = await Promise.all([
    get(`/repos/${repository}/git/commits/${pr.head.sha}`),
    listRuns('ci.yml', pr.head.sha),
  ]);
  if (!headCommit?.tree?.sha) throw new Error('GitHub API omitted merged PR head tree');
  const eligiblePrRuns = prRuns.filter(run =>
    run.status === 'completed' && run.conclusion === 'success'
      && run.event === 'pull_request' && run.head_sha === pr.head.sha);
  const runs = await Promise.all(eligiblePrRuns.map(withJobs));
  const evidence = mergedPullRequestEvidence({
    sourceSha,
    sourceTreeSha: sourceCommit.tree.sha,
    pullRequests,
    headTreeShas: { [pr.head.sha]: headCommit.tree.sha },
    runs,
  });
  if (!evidence) {
    throw new Error('Merged PR has no pre-merge green lint and hosted Regression run for an identical source tree');
  }
  console.log(`Regression evidence reused: PR #${evidence.prNumber}; source=${sourceSha}; `
    + `tested=${evidence.testedSha}; tree=${evidence.treeSha}; run=${evidence.runId}`);
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { selectReleaseRegressionEvidence };
