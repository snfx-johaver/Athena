'use strict';

const crypto = require('crypto');
const { getPool } = require('../social/db');
const { normalizeHttpUrl } = require('./widgetCatalog');
const { validateHomeAssistantWidgetConfig, configuredEntityIds } = require('./homeAssistantWidgetConfig');

const CACHE_MS = 45_000;
const cache = new Map();

function finite(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function percent(value) {
  const number = finite(value);
  return number === null ? null : Math.max(0, Math.min(100, number));
}

function parseJson(text) {
  try {
    return JSON.parse(String(text || ''));
  } catch {
    return null;
  }
}

function parseJsonObjectStream(text) {
  const input = String(text || '');
  const values = [];
  let start = -1;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === '{') {
      if (depth === 0) start = index;
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth < 0) return null;
      if (depth === 0 && start >= 0) {
        try {
          values.push(JSON.parse(input.slice(start, index + 1)));
        } catch {
          return null;
        }
        start = -1;
      }
    } else if (depth === 0 && !/\s/.test(char)) {
      return null;
    }
  }
  return depth === 0 && !quoted && values.length ? values : null;
}

async function cached(key, load, ttl = CACHE_MS) {
  const now = Date.now();
  const current = cache.get(key);
  if (current && current.expiresAt > now) return structuredClone(current.value);
  const value = await load();
  cache.set(key, { value, expiresAt: now + ttl });
  return structuredClone(value);
}

async function jsonEndpoint(url, token) {
  if (!url) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(url, {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const text = await response.text();
    if (text.length > 256 * 1024) return null;
    return parseJson(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function infrastructure(_dataDir, env = process.env) {
  const [unraidExternal, synologyExternal] = await Promise.all([
    jsonEndpoint(env.UNRAID_METRICS_URL, env.UNRAID_METRICS_TOKEN),
    jsonEndpoint(env.SYNOLOGY_METRICS_URL, env.SYNOLOGY_METRICS_TOKEN),
  ]);

  return {
    unraid: {
      cpuPercent: percent(unraidExternal && unraidExternal.cpuPercent),
      memoryPercent: percent(unraidExternal && unraidExternal.memoryPercent),
      gpuPercent: percent(unraidExternal && unraidExternal.gpuPercent),
      gpuMemoryPercent: percent(unraidExternal && unraidExternal.gpuMemoryPercent),
      // /app/data may live on an Unraid cache pool rather than the array. Its
      // statfs value is therefore not labelled as whole-NAS disk usage.
      diskPercent: percent(unraidExternal && unraidExternal.diskPercent),
      uptimeSeconds: finite(unraidExternal && unraidExternal.uptimeSeconds),
    },
    synology: {
      cpuPercent: percent(synologyExternal && synologyExternal.cpuPercent),
      memoryPercent: percent(synologyExternal && synologyExternal.memoryPercent),
      diskPercent: percent(synologyExternal && synologyExternal.diskPercent),
      uptimeSeconds: finite(synologyExternal && synologyExternal.uptimeSeconds),
    },
  };
}

async function github(env = process.env, settings = {}) {
  const repository = String(settings.repository ?? env.GITHUB_WIDGET_REPOSITORY ?? '').trim();
  const token = String(settings.token ?? env.GITHUB_WIDGET_TOKEN ?? '').trim();
  const tokenFingerprint = token
    ? crypto.createHash('sha256').update(token).digest('hex')
    : '';
  return cached(JSON.stringify(['github', repository, tokenFingerprint]), async () => {
    const summary = await jsonEndpoint('https://www.githubstatus.com/api/v2/summary.json');
    let repositoryData = null;
    let issuesData = null;
    let pullsData = null;
    let workflowsData = null;
    let viewerData = null;
    if (repository && token) {
      const headers = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'snfx-online-widget',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      };
      const request = async (pathname) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3500);
        try {
          const response = await fetch(`https://api.github.com${pathname}`, { headers, signal: controller.signal });
          if (!response.ok) return null;
          return await response.json();
        } catch {
          return null;
        } finally {
          clearTimeout(timer);
        }
      };
      const graphql = async (query) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const response = await fetch('https://api.github.com/graphql', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ query }),
            signal: controller.signal,
          });
          if (!response.ok) return null;
          const result = await response.json();
          return result && !result.errors ? result.data : null;
        } catch {
          return null;
        } finally {
          clearTimeout(timer);
        }
      };
      [repositoryData, issuesData, pullsData, workflowsData, viewerData] = await Promise.all([
        request(`/repos/${repository}`),
        request(`/search/issues?q=${encodeURIComponent(`repo:${repository} is:issue is:open`)}&per_page=1`),
        request(`/search/issues?q=${encodeURIComponent(`repo:${repository} is:pr is:open`)}&per_page=1`),
        request(`/repos/${repository}/actions/runs?per_page=1`),
        graphql(`query FrostGithubWidget {
          viewer {
            login
            url
            followers { totalCount }
            following { totalCount }
            repositories(
              first: 100
              ownerAffiliations: [OWNER]
              orderBy: { field: UPDATED_AT, direction: DESC }
            ) {
              nodes {
                name
                nameWithOwner
                url
                stargazerCount
                issues(states: OPEN) { totalCount }
                pullRequests(states: OPEN) { totalCount }
              }
            }
          }
        }`),
      ]);
    }
    const count = (result) => result && result.incomplete_results === false
      ? finite(result.total_count) : null;
    const viewer = viewerData && viewerData.viewer;
    const repositories = viewer && viewer.repositories && Array.isArray(viewer.repositories.nodes)
      ? viewer.repositories.nodes.map((item) => ({
        name: item && typeof item.name === 'string' ? item.name : null,
        fullName: item && typeof item.nameWithOwner === 'string' ? item.nameWithOwner : null,
        url: item && typeof item.url === 'string' ? item.url : null,
        openIssues: finite(item && item.issues && item.issues.totalCount),
        openPullRequests: finite(item && item.pullRequests && item.pullRequests.totalCount),
        stars: finite(item && item.stargazerCount),
      })).filter((item) => item.name && item.fullName && item.url)
      : null;
    return {
      status: summary && summary.status && summary.status.description || null,
      repository: repositoryData && repositoryData.full_name || null,
      openPullRequests: count(pullsData),
      openIssues: count(issuesData),
      workflowStatus: workflowsData && Array.isArray(workflowsData.workflow_runs) && workflowsData.workflow_runs[0]
        ? (workflowsData.workflow_runs[0].conclusion || workflowsData.workflow_runs[0].status || null)
        : null,
      profile: viewer ? {
        login: typeof viewer.login === 'string' ? viewer.login : null,
        url: typeof viewer.url === 'string' ? viewer.url : null,
        followers: finite(viewer.followers && viewer.followers.totalCount),
        following: finite(viewer.following && viewer.following.totalCount),
      } : null,
      repositories,
    };
  }, 120_000);
}

function firstPassCiState(commit, attempts) {
  const suites = commit?.checkSuites;
  if (!suites || suites.pageInfo?.hasNextPage !== false || !Array.isArray(suites.nodes) || !suites.nodes.length) {
    return 'unknown';
  }
  let passed = false;
  let failed = false;
  for (const suite of suites.nodes) {
    const checks = suite?.checkRuns;
    const runId = suite?.workflowRun?.databaseId;
    const jobs = attempts.get(runId);
    if (!Number.isSafeInteger(runId) || !checks || checks.pageInfo?.hasNextPage !== false
        || !Array.isArray(checks.nodes) || !Array.isArray(jobs) || !jobs.length) return 'unknown';
    const byId = new Map(checks.nodes.filter(Boolean).map(check => [String(check.databaseId), check]));
    for (const job of jobs) {
      const id = typeof job?.check_run_url === 'string'
        ? job.check_run_url.match(/\/check-runs\/(\d+)$/)?.[1] : null;
      const check = byId.get(id);
      const conclusion = String(check?.conclusion || '').toUpperCase();
      if (!check || job.run_attempt !== 1 || job.head_sha !== commit.oid
          || String(job.status || '').toUpperCase() !== 'COMPLETED'
          || String(check.status || '').toUpperCase() !== 'COMPLETED'
          || String(job.conclusion || '').toUpperCase() !== conclusion) return 'unknown';
      if (conclusion === 'SUCCESS') passed = true;
      else if (conclusion === 'FAILURE' || conclusion === 'TIMED_OUT') failed = true;
      else if (conclusion !== 'NEUTRAL' && conclusion !== 'SKIPPED') return 'unknown';
    }
  }
  return failed ? 'failure' : passed ? 'success' : 'unknown';
}

async function forgeBoardData({ repositories = [], token = '', label = 'forge', includeHealth = false, refresh = false } = {}) {
  const scoped = Array.isArray(repositories) ? repositories.filter(entry =>
    entry && typeof entry.repository === 'string'
      && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(entry.repository)
      && ['Private', 'Work'].includes(entry.domain)) : [];
  const credential = String(token || '').trim();
  const tokenFingerprint = credential ? crypto.createHash('sha256').update(credential).digest('hex') : '';
  const cacheKey = JSON.stringify(['forge-board', scoped, label, tokenFingerprint, includeHealth]);
  if (refresh) cache.delete(cacheKey);
  return cached(cacheKey, async () => {
    if (!credential) return { status: 'unavailable', reason: 'GitHub widget credential is not configured', repositories: [] };
    const query = `query ForgeBoard($owner: String!, $name: String!, $label: String!,
      $issueCursor: String, $pullCursor: String, $readIssues: Boolean!, $readPulls: Boolean!) {
      repository(owner: $owner, name: $name) {
        issues(first: 50, after: $issueCursor, states: [OPEN, CLOSED], labels: [$label],
          orderBy: {field: UPDATED_AT, direction: DESC}) @include(if: $readIssues) {
          pageInfo { hasNextPage endCursor }
          nodes { number title url state createdAt closedAt
            labels(first: 30) { pageInfo { hasNextPage } nodes { name } }
            assignees(first: 30) { pageInfo { hasNextPage } nodes { login } } }
        }
        pullRequests(first: 50, after: $pullCursor, states: [OPEN, CLOSED, MERGED],
          orderBy: {field: UPDATED_AT, direction: DESC}) @include(if: $readPulls) {
          pageInfo { hasNextPage endCursor }
          nodes { number title url state isDraft mergedAt createdAt
            labels(first: 30) { pageInfo { hasNextPage } nodes { name } }
            closingIssuesReferences(first: 30) { pageInfo { hasNextPage } nodes { number repository { nameWithOwner } } }
          }
        }
      }
    }`;
    const firstChecksQuery = `query ForgeFirstChecks($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          commits(first: 1) { nodes { commit { oid checkSuites(first: 20) {
            pageInfo { hasNextPage }
            nodes {
              workflowRun { databaseId }
              checkRuns(first: 50, filterBy: {checkType: ALL}) {
                pageInfo { hasNextPage }
                nodes { databaseId status conclusion }
              }
            }
          } } } }
        }
      }
    }`;
    const headers = {
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'snfx-online-widget',
      Authorization: 'Bearer ' + credential,
    };
    const boardDeadline = Date.now() + 25000;
    const readRepository = async (entry) => {
      const [owner, name] = entry.repository.split('/');
      const deadline = boardDeadline;
      let remainingRequests = 100;
      let failureReason = '';
      const request = async (url, options = {}) => {
        failureReason = '';
        const remaining = deadline - Date.now();
        if (remaining <= 0 || remainingRequests <= 0) {
          failureReason = remaining <= 0 ? 'GitHub read deadline exceeded. Refresh Board later.'
            : 'GitHub read budget exceeded. Refresh Board later.';
          return null;
        }
        remainingRequests -= 1;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(8000, remaining));
        try {
          const response = await fetch(url, { ...options, headers, redirect: 'error', signal: controller.signal });
          if (!response.ok) {
            if (Number.isInteger(response.status) && response.status >= 100 && response.status <= 599) {
              const action = [401, 403].includes(response.status) ? 'Check widget access.'
                : response.status === 429 ? 'Retry later.'
                  : response.status >= 500 ? 'Retry shortly.' : 'Check Board request.';
              failureReason = `GitHub HTTP ${response.status}. ${action}`;
            } else failureReason = 'GitHub HTTP response invalid. Retry the Board read.';
            return null;
          }
          try {
            return await response.json();
          } catch (error) {
            if (controller.signal.aborted || ['AbortError', 'TimeoutError'].includes(error?.name)) throw error;
            failureReason = 'GitHub response invalid. Retry the Board read.';
            return null;
          }
        } catch (error) {
          failureReason = controller.signal.aborted || ['AbortError', 'TimeoutError'].includes(error?.name)
            ? 'GitHub request timed out. Retry shortly.' : 'GitHub network request failed. Check server connectivity.';
          return null;
        } finally {
          clearTimeout(timer);
        }
      };
      const graphql = async (document, variables, onPartialErrors) => {
        const payload = await request('https://api.github.com/graphql', {
          method: 'POST', body: JSON.stringify({ query: document, variables }),
        });
        if (!payload) {
          if (!failureReason) failureReason = 'GitHub GraphQL response invalid. Retry the Board read.';
          return null;
        }
        if (payload.errors !== undefined && !Array.isArray(payload.errors)) {
          failureReason = 'GitHub GraphQL response invalid. Retry the Board read.';
          return null;
        }
        if (payload.errors?.length) {
          const categories = payload.errors.flatMap(error => [error?.type, error?.extensions?.code]);
          failureReason = categories.some(code => ['FORBIDDEN', 'UNAUTHORIZED', 'INSUFFICIENT_SCOPES',
            'RESOURCE_NOT_ACCESSIBLE'].includes(code)) ? 'GitHub GraphQL permission denied. Check widget permissions.'
            : categories.some(code => ['RATE_LIMITED', 'RATE_LIMIT'].includes(code)) ? 'GitHub GraphQL rate limited. Retry later.'
              : categories.includes('MAX_NODE_LIMIT_EXCEEDED') ? 'GitHub GraphQL resource limit. Check Board query limits.'
                : categories.some(code => ['GRAPHQL_VALIDATION_FAILED', 'GRAPHQL_PARSE_FAILED'].includes(code))
                  ? 'GitHub GraphQL query rejected. Check Board query compatibility.'
                  : categories.includes('NOT_FOUND') ? 'GitHub GraphQL repository not found. Check repository selection.'
                    : 'GitHub GraphQL error. Retry later.';
          if (!onPartialErrors) return null;
          onPartialErrors(payload.errors);
        }
        const repository = payload.data?.repository;
        if (!repository || typeof repository !== 'object' || Array.isArray(repository)) {
          failureReason ||= 'GitHub repository projection missing. Refresh Board.';
          return null;
        }
        return repository;
      };
      const incomplete = reason => ({ ...entry, status: 'partial', reason, issues: [], pullRequests: [] });
      const availableConnection = connection => connection && Array.isArray(connection.nodes)
        && connection.pageInfo && typeof connection.pageInfo.hasNextPage === 'boolean';
      try {
        const rawIssues = [];
        const rawPulls = [];
        let issueCursor = null;
        let pullCursor = null;
        let readIssues = true;
        let readPulls = true;
        for (let page = 0; (readIssues || readPulls) && page < 100; page += 1) {
          const repository = await graphql(query, { owner, name, label, issueCursor, pullCursor, readIssues, readPulls });
          if (!repository) return { ...entry, status: 'unavailable', reason: failureReason, issues: [], pullRequests: [] };
          for (const [kind, enabled, current] of [
            ['issues', readIssues, issueCursor], ['pullRequests', readPulls, pullCursor],
          ]) {
            if (!enabled) continue;
            const connection = repository[kind];
            if (!availableConnection(connection) || connection.nodes.some(node => !node)) {
              return incomplete('GitHub data incomplete. Refresh to retry.');
            }
            (kind === 'issues' ? rawIssues : rawPulls).push(...connection.nodes);
            const next = connection.pageInfo.hasNextPage;
            const cursor = connection.pageInfo.endCursor;
            if (next && (typeof cursor !== 'string' || !cursor || cursor === current)) {
              return incomplete('GitHub pagination incomplete. Refresh to retry.');
            }
            if (kind === 'issues') {
              readIssues = next;
              issueCursor = next ? cursor : null;
            } else {
              readPulls = next;
              pullCursor = next ? cursor : null;
            }
          }
        }
        if (readIssues || readPulls) return incomplete('GitHub data exceeds the board limit.');
        if (rawIssues.some(issue => !availableConnection(issue.labels) || !availableConnection(issue.assignees)
            || issue.labels.pageInfo.hasNextPage || issue.assignees.pageInfo.hasNextPage)
            || rawPulls.some(pr => !availableConnection(pr.labels) || !availableConnection(pr.closingIssuesReferences)
              || pr.labels.pageInfo.hasNextPage || pr.closingIssuesReferences.pageInfo.hasNextPage)) {
          return incomplete('GitHub links or labels incomplete. Check the repository.');
        }
        let ciReason = '';
        const trackedIssues = new Set(rawIssues.map(issue => issue.number));
        const trackedPulls = rawPulls.filter(pr => pr.closingIssuesReferences.nodes.some(issue =>
          issue?.repository?.nameWithOwner?.toLowerCase() === entry.repository.toLowerCase() && trackedIssues.has(issue.number)));
        for (let offset = 0; offset < trackedPulls.length; offset += 20) {
          const batch = trackedPulls.slice(offset, offset + 20);
          if (batch.some(pr => !Number.isSafeInteger(pr.number) || pr.number <= 0)) {
            return incomplete('GitHub pull request data invalid. Refresh to retry.');
          }
          const fields = batch.map(pr => `pr${pr.number}: pullRequest(number: ${pr.number}) {
            additions deletions changedFiles
            commits(last: 1) { nodes { commit { statusCheckRollup {
              state contexts(first: 30) { pageInfo { hasNextPage } nodes {
                ... on CheckRun { name conclusion status }
                ... on StatusContext { context state }
              } }
            } } } }
          }`).join('\n');
          let errors = [];
          const checks = await graphql(`query ForgeCurrentChecks($owner: String!, $name: String!) {
            repository(owner: $owner, name: $name) { ${fields} }
          }`, { owner, name }, value => { errors = value; });
          if (failureReason) ciReason ||= failureReason;
          for (const pr of batch) {
            // CI has its own permission boundary; core issue/PR evidence remains usable.
            const affected = errors.some(error => !Array.isArray(error.path)
              || error.path[0] !== 'repository' || error.path[1] === undefined || error.path[1] === `pr${pr.number}`);
            pr.commits = affected ? null : checks?.[`pr${pr.number}`]?.commits;
            for (const field of ['additions', 'deletions', 'changedFiles']) pr[field] = checks?.[`pr${pr.number}`]?.[field];
            if (!Array.isArray(pr.commits?.nodes)) ciReason ||= 'GitHub CI evidence incomplete. Check permissions and refresh.';
            const rollup = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup;
            if (rollup && (!availableConnection(rollup.contexts)
                || rollup.contexts.pageInfo.hasNextPage || rollup.contexts.nodes.some(check => !check))) {
              ciReason ||= 'GitHub CI evidence incomplete. Check permissions and refresh.';
            }
          }
          if (!checks) break;
        }
        const issues = rawIssues.map(issue => ({
          number: issue.number,
          title: typeof issue.title === 'string' ? issue.title : '',
          url: issue.url,
          state: String(issue.state || '').toLowerCase(),
          createdAt: issue.createdAt,
          closedAt: issue.closedAt,
          labels: (issue.labels?.nodes || []).map(item => item && item.name).filter(Boolean),
          assignees: (issue.assignees?.nodes || []).map(item => item && item.login).filter(Boolean),
        }));
        const pullRequests = rawPulls.map(pr => {
          const rollup = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup;
          const state = String(rollup?.state || '').toUpperCase();
          const contexts = Array.isArray(rollup?.contexts?.nodes) ? rollup.contexts.nodes : [];
          const complete = rollup && availableConnection(rollup.contexts) && !rollup.contexts.pageInfo.hasNextPage
            && contexts.length > 0 && contexts.every(check => check && typeof check === 'object');
          const ciState = state === 'FAILURE' || state === 'ERROR' ? 'failing'
            : !complete ? 'unknown'
            : state === 'SUCCESS' ? 'success'
              : state === 'PENDING' ? 'pending' : 'unknown';
          const checks = contexts.map(check => ({
            name: check && (check.name || check.context) || 'Check',
            state: check && (check.conclusion || check.state || check.status) || 'unknown',
          }));
          return {
            number: pr.number,
            title: typeof pr.title === 'string' ? pr.title : '',
            url: pr.url,
            state: pr.mergedAt ? 'merged' : String(pr.state || '').toLowerCase(),
            draft: pr.isDraft === true,
            createdAt: pr.createdAt,
            mergedAt: pr.mergedAt,
            additions: finite(pr.additions),
            deletions: finite(pr.deletions),
            changedFiles: finite(pr.changedFiles),
            labels: (pr.labels?.nodes || []).map(item => item && item.name).filter(Boolean),
            ciState,
            checks,
            checksTruncated: rollup?.contexts?.pageInfo?.hasNextPage === true,
            issueNumbers: (pr.closingIssuesReferences?.nodes || [])
              .filter(issue => String(issue?.repository?.nameWithOwner || '').toLowerCase() === entry.repository.toLowerCase())
              .map(issue => issue.number).filter(Number.isInteger),
            firstPassCi: 'unknown',
          };
        });
        const result = { ...entry, status: ciReason ? 'partial' : 'available', coreComplete: true,
          ...(ciReason ? { reason: ciReason } : {}), issues, pullRequests };
        if (!includeHealth) return result;

        const rest = pathname => request(`https://api.github.com/repos/${entry.repository}${pathname}`);
        const readAlertCount = async kind => {
          let count = 0;
          for (let page = 1; page <= 20; page += 1) {
            const alerts = await rest(`/${kind}/alerts?state=open&per_page=100&page=${page}`);
            if (!Array.isArray(alerts)) return null;
            count += alerts.length;
            if (alerts.length < 100) return count;
          }
          return null;
        };
        const attemptCache = new Map();
        const readAttempt = runId => {
          if (attemptCache.has(runId)) return attemptCache.get(runId);
          const load = (async () => {
            const jobs = [];
            for (let page = 1; page <= 10; page += 1) {
              const payload = await rest(`/actions/runs/${runId}/attempts/1/jobs?per_page=100&page=${page}`);
              if (!payload || !Array.isArray(payload.jobs) || !Number.isSafeInteger(payload.total_count)) return null;
              jobs.push(...payload.jobs);
              if (jobs.length === payload.total_count) return jobs;
              if (!payload.jobs.length || jobs.length > payload.total_count) return null;
            }
            return null;
          })();
          attemptCache.set(runId, load);
          return load;
        };
        const issueNumbers = new Set(issues.map(issue => issue.number));
        const linked = pullRequests.filter(pr => pr.issueNumbers.some(number => issueNumbers.has(number)));
        let next = 0;
        const readFirstPass = async () => {
          while (next < linked.length) {
            const pr = linked[next++];
            if (!Number.isSafeInteger(pr.number)) continue;
            const repository = await graphql(firstChecksQuery, { owner, name, number: pr.number });
            const commit = repository?.pullRequest?.commits?.nodes?.[0]?.commit;
            if (!commit || commit.checkSuites?.pageInfo?.hasNextPage !== false
                || !Array.isArray(commit.checkSuites.nodes)) continue;
            const attempts = new Map();
            await Promise.all(commit.checkSuites.nodes.map(async suite => {
              const runId = suite?.workflowRun?.databaseId;
              if (Number.isSafeInteger(runId)) attempts.set(runId, await readAttempt(runId));
            }));
            pr.firstPassCi = firstPassCiState(commit, attempts);
          }
        };
        const [codeScanning, secretScanning, dependabot] = await Promise.all([
          readAlertCount('code-scanning'),
          readAlertCount('secret-scanning'),
          readAlertCount('dependabot'),
          ...Array.from({ length: Math.min(4, linked.length) }, readFirstPass),
        ]);
        result.securityAlerts = { codeScanning, secretScanning, dependabot };
        return result;
      } catch {
        return { ...entry, status: 'unavailable', reason: 'GitHub data invalid. Retry the Board read.', issues: [], pullRequests: [] };
      }
    };
    const results = new Array(scoped.length);
    let nextRepository = 0;
    await Promise.all(Array.from({ length: Math.min(4, scoped.length) }, async () => {
      while (nextRepository < scoped.length) {
        const index = nextRepository++;
        results[index] = await readRepository(scoped[index]);
      }
    }));
    return {
      status: scoped.length ? 'available' : 'not_configured',
      repositories: results,
    };
  }, 45_000);
}

function stateCount(summary, state) {
  const distribution = summary && summary.state_distribution;
  if (!distribution || typeof distribution !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(distribution, state)) return 0;
  return finite(distribution[state]);
}

function stateCountPartial(summary) {
  const distribution = summary && summary.state_distribution;
  if (!distribution || typeof distribution !== 'object') return null;
  return (finite(distribution.unknown) || 0) > 0 ||
    (finite(distribution.unavailable) || 0) > 0;
}

function groupedLightCount(summary, groups, result) {
  const lightsOn = stateCount(summary, 'on');
  if (!groups.length) return { lightsOn, partial: stateCountPartial(summary) };
  if (lightsOn === null) return { lightsOn: null, partial: true };
  const readings = entityList(result);
  if (!readings) return { lightsOn: null, partial: true };
  let groupedOn = 0;
  let physicalOn = 0;
  for (const group of groups) {
    let groupIsOn = false;
    for (const id of group) {
      const matches = readings.filter(entity => entity?.entity_id === id);
      const state = matches.length === 1 ? entityState(matches[0])?.toLowerCase() : null;
      if (!['on', 'off'].includes(state)) return { lightsOn: null, partial: true };
      if (state === 'on') {
        groupedOn += 1;
        groupIsOn = true;
      }
    }
    if (groupIsOn) physicalOn += 1;
  }
  if (groupedOn > lightsOn) return { lightsOn: null, partial: true };
  return { lightsOn: lightsOn - groupedOn + physicalOn, partial: stateCountPartial(summary) };
}

function entityList(result) {
  return Array.isArray(result) ? result
    : result && result.data && typeof result.data === 'object' ? entityList(result.data)
    : result && Array.isArray(result.results) ? result.results
    : result && Array.isArray(result.entities) ? result.entities
    : result && Array.isArray(result.result) ? result.result
    : result && result.states && typeof result.states === 'object' ? Object.values(result.states)
    : null;
}

function firstEntity(result) {
  const items = entityList(result);
  return items && items[0] || null;
}

function entityState(entity) {
  if (!entity || typeof entity !== 'object') return null;
  return entity.state === undefined || entity.state === null ? null : String(entity.state);
}

function sensorValue(result, units, expectedEntityId) {
  const items = entityList(result) || [];
  const entity = expectedEntityId
    ? items.find((item) => String(item && item.entity_id || '').toLowerCase() === expectedEntityId)
    : items[0];
  const value = finite(entityState(entity));
  const unit = entity && (entity.unit || entity.unit_of_measurement ||
    entity.attributes && entity.attributes.unit_of_measurement);
  const convert = Object.prototype.hasOwnProperty.call(units, unit) ? units[unit] : null;
  return value !== null && typeof convert === 'function' ? convert(value) : null;
}

function catalogTool(catalog, names) {
  const descriptors = new Map((catalog.tools || [])
    .filter(tool => tool && typeof tool.name === 'string')
    .map(tool => [tool.name, tool]));
  for (const name of names) {
    if (!catalog.routes[name]) continue;
    const descriptor = descriptors.get(name);
    if (descriptor && descriptor.annotations && descriptor.annotations.readOnlyHint === false) continue;
    return descriptor || { name };
  }
  return null;
}

function toolProperties(tool) {
  const schema = tool && tool.inputSchema;
  return schema && schema.properties && typeof schema.properties === 'object'
    ? schema.properties : null;
}

function supportedArgs(tool, values, required = []) {
  const properties = toolProperties(tool);
  if (properties && required.some(name => !Object.prototype.hasOwnProperty.call(properties, name))) {
    return null;
  }
  return Object.fromEntries(Object.entries(values)
    .filter(([name, value]) => value !== undefined &&
      (!properties || Object.prototype.hasOwnProperty.call(properties, name))));
}

function searchArgs(tool, query, limit) {
  if (!tool) return null;
  if (tool.name === 'ha_search') {
    return supportedArgs(tool, {
      query,
      limit,
      result_fields: ['entity_id', 'friendly_name', 'state'],
    }, ['query']);
  }
  return supportedArgs(tool, { query, limit }, ['query']);
}

function listArgs(tool, domain, limit) {
  if (!tool) return null;
  if (tool.name === 'ha_search') {
    return supportedArgs(tool, {
      domain_filter: domain,
      limit,
      result_fields: ['entity_id', 'friendly_name', 'state'],
    }, ['domain_filter']);
  }
  return supportedArgs(tool, { domain, limit }, ['domain']);
}

function stateArgs(tool, entityIds) {
  if (!tool || !entityIds.length) return null;
  return supportedArgs(tool, {
    entity_id: entityIds,
    fields: ['entity_id', 'state', 'attributes', 'last_changed', 'last_updated'],
  }, ['entity_id']);
}

async function homeAssistant({ servers, listTools, callTool, homeUrl, mcpToken, mapping = {}, onError = () => {} }) {
  const config = validateHomeAssistantWidgetConfig(mapping);
  if (!configuredEntityIds(config).length && !config.infrastructureQuery) {
    return { status: 'Not configured', url: normalizeHttpUrl(homeUrl) || null };
  }
  const tokenFingerprint = mcpToken
    ? crypto.createHash('sha256').update(mcpToken).digest('hex')
    : '';
  return cached(JSON.stringify(['home-assistant', servers, homeUrl, tokenFingerprint, config]), async () => {
    const mcpOptions = { timeoutMs: 4000, bearerToken: mcpToken || '' };
    const catalog = await listTools(servers, mcpOptions);
    if (!catalog.ok) {
      onError('Home Assistant widget tool catalog unavailable', {
        reason: String(catalog.reason || 'empty_catalog'),
      });
      return {
        status: 'Unavailable',
        url: normalizeHttpUrl(homeUrl) || null,
      };
    }
    const searchTool = catalogTool(catalog, ['ha_search', 'homeassistant__search_entities_tool']);
    const listTool = catalogTool(catalog, ['ha_search', 'homeassistant__list_entities']);
    const stateTool = catalogTool(catalog, ['ha_get_state']);
    const versionTool = catalogTool(catalog, ['homeassistant__get_version']);
    const summaryTool = catalogTool(catalog, ['homeassistant__domain_summary_tool']);
    const supportedTools = [searchTool, listTool, stateTool, versionTool, summaryTool].filter(Boolean);
    if (!supportedTools.length) {
      onError('Home Assistant widget catalog has no supported read-only tools', {
        catalogToolCount: Array.isArray(catalog.tools) ? catalog.tools.length : Object.keys(catalog.routes || {}).length,
      });
    }
    let successfulCalls = 0;
    const invoke = async (tool, args) => {
      if (!tool || !args) return null;
      const route = catalog.routes[tool.name];
      const response = await callTool(route, tool.name, args, mcpOptions);
      if (!response.ok) {
        onError('Home Assistant widget tool call failed', {
          tool: tool.name,
          reason: String(response.reason || 'tool_error'),
        });
        return null;
      }
      const parsed = parseJson(response.text);
      if (parsed !== null) {
        successfulCalls += 1;
        return parsed;
      }
      const text = String(response.text || '').trim();
      if (tool.name === 'homeassistant__list_entities') {
        const stream = parseJsonObjectStream(text);
        if (stream) successfulCalls += 1;
        else onError('Home Assistant widget tool returned malformed data', { tool: tool.name });
        return stream;
      }
      if (tool.name === 'homeassistant__get_version' && /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/.test(text)) {
        successfulCalls += 1;
        return text;
      }
      onError('Home Assistant widget tool returned malformed data', { tool: tool.name });
      return null;
    };
    const mappedSearch = entity => entity ? invoke(searchTool, searchArgs(searchTool, entity, 10)) : null;
    const [
      version,
      lights,
      people,
      alarms,
      media,
      windows,
      windowEntities,
      livingTemperature,
      energy,
      weather,
      downloads,
      synologyEntities,
      synologyUptime,
      groupedLightReadings,
    ] = await Promise.all([
      invoke(versionTool, supportedArgs(versionTool, {})),
      invoke(summaryTool, supportedArgs(summaryTool, { domain: 'light', example_limit: 1 }, ['domain'])),
      invoke(summaryTool, supportedArgs(summaryTool, { domain: 'person', example_limit: 1 }, ['domain'])),
      invoke(summaryTool, supportedArgs(summaryTool, { domain: 'alarm_control_panel', example_limit: 2 }, ['domain'])),
      invoke(summaryTool, supportedArgs(summaryTool, { domain: 'media_player', example_limit: 1 }, ['domain'])),
      invoke(searchTool, searchArgs(searchTool, 'window', 100)),
      invoke(listTool, listArgs(listTool, 'binary_sensor', 1000)),
      mappedSearch(config.temperatureEntity),
      mappedSearch(config.energyEntity),
      invoke(listTool, listArgs(listTool, 'weather', 5)),
      mappedSearch(config.downloadsEntity),
      config.infrastructureQuery ? invoke(searchTool, searchArgs(searchTool, config.infrastructureQuery, 100)) : null,
      mappedSearch(config.infrastructureUptimeEntity),
      invoke(stateTool, stateArgs(stateTool, [...new Set((config.physicalLightGroups || []).flat())])),
    ]);

    const listedBinarySensors = entityList(windowEntities);
    const searchedWindows = entityList(windows);
    const windowItems = listedBinarySensors
      ? listedBinarySensors.filter((entity) => {
        const id = String(entity && entity.entity_id || '').toLowerCase();
        const name = String(entity && (entity.friendly_name || entity.name) || '').toLowerCase();
        return !id.startsWith('binary_sensor.all_windows') &&
          (id.includes('window') || name.includes('window'));
      })
      : searchedWindows;
    const windowListComplete = listedBinarySensors
      ? listedBinarySensors.length < 1000
      : searchedWindows && searchedWindows.length < 100;
    const openWindows = windowItems && windowListComplete && windowItems.every((entity) =>
      entity && ['on', 'off', 'open', 'closed'].includes(String(entity.state || '').toLowerCase()))
      ? windowItems.filter((entity) => ['on', 'open'].includes(String(entity.state).toLowerCase())).length
      : null;
    const weatherState = entityState(firstEntity(weather));
    const alarmStates = alarms && alarms.state_distribution;
    const armed = Object.entries(alarmStates || {})
      .filter(([state]) => state.startsWith('armed_'))
      .reduce((sum, [, count]) => sum + (finite(count) || 0), 0);
    const alarmEntries = Object.entries(alarmStates || {}).filter(([, count]) => finite(count) > 0);
    const security = alarmEntries.some(([state]) => state === 'triggered') ? 'Triggered'
      : alarmEntries.some(([state]) => !state.startsWith('armed_') && state !== 'disarmed') ? null
        : armed > 0 ? 'Armed'
          : alarmEntries.some(([state]) => state === 'disarmed') ? 'Disarmed' : null;
    const discoveredSynologyItems = [
      ...(entityList(synologyEntities) || []),
      ...(entityList(synologyUptime) || []),
    ];
    const discoveredSynologyIds = [...new Set(discoveredSynologyItems
      .map(entity => String(entity && entity.entity_id || ''))
      .filter(Boolean))];
    const synologyStates = await invoke(stateTool, stateArgs(stateTool, discoveredSynologyIds));
    const stateById = new Map((entityList(synologyStates) || [])
      .map(entity => [String(entity && entity.entity_id || ''), entity]));
    const synologyItems = discoveredSynologyItems.map(entity => ({
      ...entity,
      ...(stateById.get(String(entity && entity.entity_id || '')) || {}),
    }));
    const findSynology = (predicate) => synologyItems.find((entity) => predicate(
      String(entity && entity.entity_id || '').toLowerCase(),
      String(entity && entity.friendly_name || '').toLowerCase()
    ));
    const synologyCpu = findSynology((id, name) => id.endsWith('cpu_utilization_total') || name.includes('cpu utilization (total)'));
    const synologyMemory = findSynology((id, name) => id.endsWith('memory_usage_real') || name.includes('memory usage (real)'));
    const synologyDisk = findSynology((id, name) => id.endsWith('volume_used') || name.includes('volume used'));
    const boot = synologyItems.find(entity => entity.entity_id === config.infrastructureUptimeEntity);
    const bootTime = Date.parse(entityState(boot) || '');
    const synologyUptimeSeconds = Number.isFinite(bootTime)
      ? Math.max(0, (Date.now() - bootTime) / 1000)
      : null;
    const lightCount = groupedLightCount(lights, config.physicalLightGroups || [], groupedLightReadings);

    return {
      status: version || successfulCalls > 0 ? 'Connected' : 'Unavailable',
      livingRoomTemperature: sensorValue(livingTemperature, { '°C': value => value, '°F': value => (value - 32) * 5 / 9 }, config.temperatureEntity),
      lightsOn: lightCount.lightsOn,
      windowsOpen: openWindows,
      security,
      media: stateCount(media, 'playing') !== null ? `${stateCount(media, 'playing')} playing` : null,
      people: stateCount(people, 'home') !== null ? `${stateCount(people, 'home')} home` : null,
      energyWatts: sensorValue(energy, { W: value => value, kW: value => value * 1000 },
        config.energyEntity),
      weather: weatherState,
      downloadsMbps: sensorValue(downloads, { Mbps: value => value, 'Mbit/s': value => value, 'MB/s': value => value * 8 },
        config.downloadsEntity),
      partial: {
        lights: lightCount.partial,
        people: stateCountPartial(people),
        media: stateCountPartial(media),
        windows: windowItems ? !windowListComplete : null,
      },
      adminSafety: 'Read-only widget',
      url: normalizeHttpUrl(homeUrl) || null,
      infrastructure: {
        synology: {
          cpuPercent: percent(entityState(synologyCpu)),
          memoryPercent: percent(entityState(synologyMemory)),
          diskPercent: percent(entityState(synologyDisk)),
          uptimeSeconds: finite(synologyUptimeSeconds),
        },
      },
    };
  });
}

async function sectionMetrics(username, dal, includeSocial = true) {
  const sections = [];
  if (includeSocial) try {
    const db = getPool();
    const result = await db.query(
      `SELECT p.status, COUNT(*)::int AS count
         FROM social_posts p
         JOIN social_users u ON u.id = p.user_id
        WHERE u.session_username = $1
        GROUP BY p.status`,
      [username]
    );
    const counts = Object.fromEntries(result.rows.map((row) => [row.status, finite(row.count) || 0]));
    sections.push({
      id: 'social',
      title: 'Social',
      href: '/#social',
      metrics: [
        { label: 'Published', value: counts.published || 0 },
        { label: 'Scheduled', value: counts.scheduled || 0 },
        { label: 'Failed', value: counts.failed || 0 },
      ],
    });
  } catch {
    sections.push({
      id: 'social',
      title: 'Social',
      href: '/#social',
      unavailable: true,
      metrics: [],
    });
  }

  try {
    const posts = await dal.posts.list();
    sections.push({
      id: 'blog',
      title: 'Blog',
      href: '/#blog',
      metrics: [
        { label: 'Published', value: posts.filter((post) => post.published).length },
        { label: 'Drafts', value: posts.filter((post) => !post.published).length },
        { label: 'Total', value: posts.length },
      ],
    });
  } catch {
    sections.push({
      id: 'blog',
      title: 'Blog',
      href: '/#blog',
      unavailable: true,
      metrics: [],
    });
  }
  return sections;
}

async function buildWidgetData(options) {
  const [infrastructureData, githubData, homeAssistantData, sections] = await Promise.all([
    infrastructure(options.dataDir, options.env),
    github(options.env, options.github),
    options.includeHomeAutomation === false
      ? { status: 'Disabled', connected: false, summary: 'Home Automation is disabled.' }
      : homeAssistant(options.homeAssistant),
    sectionMetrics(options.username, options.dal, options.includeSocial !== false),
  ]);
  const synology = homeAssistantData && homeAssistantData.infrastructure && homeAssistantData.infrastructure.synology;
  if (synology) {
    for (const key of Object.keys(infrastructureData.synology)) {
      if (synology[key] !== null && synology[key] !== undefined) {
        infrastructureData.synology[key] = synology[key];
      }
    }
  }
  if (homeAssistantData && Object.prototype.hasOwnProperty.call(homeAssistantData, 'infrastructure')) {
    delete homeAssistantData.infrastructure;
  }
  return {
    infrastructure: infrastructureData,
    github: githubData,
    homeAssistant: homeAssistantData,
    sections,
    checkedAt: new Date().toISOString(),
  };
}

module.exports = {
  buildWidgetData,
  finite,
  firstPassCiState,
  forgeBoardData,
  homeAssistant,
  parseJson,
  parseJsonObjectStream,
  percent,
};
