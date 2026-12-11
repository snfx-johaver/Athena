'use strict';

const MAX_FORGE_OBJECTIVE = 8000;
const MAX_FORGE_DRAFT = 4000;
const FORGE_DRAFT_APPROVAL = 'forge-draft';
const SECTIONS = ['goal', 'acceptance checks', 'out of scope', 'repo', 'label'];

function makeForgeDraft(request, repository, label) {
  const text = String(request || '').replace(/\r\n?/g, '\n').trim();
  if (!text || text.length > 3000) throw new Error('Use a request of up to 3,000 characters.');
  const title = text.split('\n')[0].replace(/^#+\s*/, '').trim().slice(0, 120) || 'Requested change';
  const goal = text.split('\n').map(line => `> ${line}`).join('\n');
  const checks = [];
  let readingChecks = false;
  for (const line of text.split('\n')) {
    if (/^(?:#{1,6}\s*)?Acceptance (?:checks|criteria)\s*:?\s*$/i.test(line.trim())) {
      readingChecks = true;
    } else if (readingChecks && line.trim()) {
      const bullet = line.match(/^\s*[-*]\s+(\S.*)$/);
      if (!bullet) break;
      checks.push(`- ${bullet[1]}`);
    }
  }
  if (!checks.length) {
    checks.push(`- Requested outcome to verify: ${title} (full request in Goal).`,
      '- Specific verification steps were not supplied; refine them before implementation.');
  }
  const draft = `# ${title}\n\n## Goal\n${goal}\n\n## Acceptance checks\n${checks.join('\n')}`
    + `\n\n## Out of scope\nNot specified.\n\n## Repo\n${repository}\n\n## Label\n${label}`;
  if (!isCompleteForgeDraft(draft, repository, label)) throw new Error('Draft could not be prepared.');
  return draft;
}

function isCompleteForgeDraft(value, repository, label) {
  if (typeof value !== 'string' || value.length > MAX_FORGE_DRAFT
      || !String(repository || '').trim() || !String(label || '').trim()) return false;
  const lines = value.replace(/\r\n?/g, '\n').trim().split('\n');
  if (!/^#\s+\S/.test(lines[0] || '')) return false;
  const content = {};
  let section = '';
  let next = 0;
  for (const line of lines.slice(1)) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading && SECTIONS.includes(heading[1].toLowerCase())) {
      section = heading[1].toLowerCase();
      if (section !== SECTIONS[next++]) return false;
      content[section] = [];
    } else if (section) {
      content[section].push(line);
    }
  }
  if (next !== SECTIONS.length) return false;
  const text = key => content[key].join('\n').trim();
  const plain = key => text(key).replace(/^`|`$/g, '').trim().toLowerCase();
  return Boolean(text('goal') && text('out of scope')
    && /^\s*[-*]\s+\S/m.test(text('acceptance checks'))
    && plain('repo') === String(repository || '').trim().toLowerCase()
    && plain('label') === String(label || '').trim().toLowerCase());
}

async function createForgeIssue({ draft, repository, token, fetchImpl = fetch }) {
  if (!token || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)
      || repository.split('/').some(part => part === '.' || part === '..')
      || !isCompleteForgeDraft(draft, repository, 'forge')) {
    return { ok: false, code: 'forge_delivery_unavailable', summary: 'Forge delivery unavailable; no issue was created.' };
  }
  const [owner, repo] = repository.split('/');
  let response;
  try {
    response = await fetchImpl(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: draft.split('\n')[0].replace(/^#\s+/, ''),
        body: draft,
        labels: ['forge'],
        assignees: ['copilot-swe-agent[bot]'],
      }),
    });
  } catch {
    return { ok: false, code: 'forge_delivery_unknown',
      summary: 'Issue creation outcome unknown. Check GitHub before taking further action; it will not be retried.' };
  }
  let issue;
  try { issue = await response.json(); } catch { /* Response may have been lost after creation. */ }
  const number = issue?.number;
  const expectedUrl = `https://github.com/${repository}/issues/${number}`;
  if (response.status !== 201 || !Number.isSafeInteger(number) || number < 1
      || typeof issue?.html_url !== 'string' || issue.html_url.toLowerCase() !== expectedUrl.toLowerCase()) {
    return { ok: false, code: 'forge_delivery_unknown',
      summary: 'Issue creation outcome unknown. Check GitHub before taking further action; it will not be retried.' };
  }
  const labelled = Array.isArray(issue.labels) && issue.labels.some(label => label?.name === 'forge');
  const assigned = Array.isArray(issue.assignees) && issue.assignees.some(assignee =>
    assignee?.type === 'Bot' && assignee.html_url === 'https://github.com/apps/copilot-swe-agent');
  if (!labelled || !assigned) {
    return { ok: false, code: 'forge_delivery_unverified',
      summary: `Issue ${expectedUrl} created; ${labelled ? 'forge label verified' : 'forge label unverified'}; ${assigned ? 'Copilot assignment verified' : 'Copilot assignment unverified'}. No write will be retried.` };
  }
  return { ok: true, issueNumber: number, issueUrl: expectedUrl,
    summary: `Issue ${expectedUrl} created with forge label and Copilot assignment verified.` };
}

async function findForgePullRequest({ repository, issueNumber, issueUrl, token, fetchImpl = fetch }) {
  if (!token || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)
      || repository.split('/').some(part => part === '.' || part === '..')
      || !Number.isSafeInteger(issueNumber) || issueNumber < 1) {
    return { ok: false, code: 'forge_pr_lookup_unavailable' };
  }
  const [owner, repo] = repository.split('/');
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  let response;
  try {
    response = await fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
        + `/issues/${issueNumber}/timeline?per_page=100`,
      { headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
  } catch {
    return { ok: false, code: 'forge_pr_lookup_unknown' };
  }
  if (!response?.ok) return { ok: false, code: 'forge_pr_lookup_unavailable' };
  let timeline;
  try { timeline = await response.json(); } catch { return { ok: false, code: 'forge_pr_lookup_unknown' }; }
  if (!Array.isArray(timeline)) return { ok: false, code: 'forge_pr_lookup_unknown' };
  for (const event of timeline) {
    const source = event?.source?.issue;
    const number = source?.number;
    const url = source?.pull_request?.html_url || source?.html_url;
    if (!Number.isSafeInteger(number) || number < 1
        || typeof url !== 'string'
        || !/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*$/i.test(url)
        || url.toLowerCase() !== `https://github.com/${repository}/pull/${number}`.toLowerCase()) continue;
    let pullResponse;
    try {
      pullResponse = await fetchImpl(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`,
        { headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
    } catch {
      continue;
    }
    if (!pullResponse?.ok) continue;
    let pull;
    try { pull = await pullResponse.json(); } catch { continue; }
    if (pull?.number !== number || typeof pull?.html_url !== 'string'
        || pull.html_url.toLowerCase() !== url.toLowerCase()) continue;
    return { ok: true, issueNumber, issueUrl, prNumber: number, prUrl: url,
      state: pull.draft ? 'draft' : pull.state === 'closed' ? 'closed' : 'open',
      merged: pull.merged_at != null };
  }
  return { ok: false, code: 'forge_pr_pending', issueNumber, issueUrl };
}

async function watchForgeDelivery({ repository, issueNumber, issueUrl, token, fetchImpl = fetch,
  timeoutMs = 600000, pollMs = 10000, onStatus = () => {} }) {
  const deadline = Date.now() + (Number.isInteger(timeoutMs) && timeoutMs >= 1000
    ? Math.min(timeoutMs, 900000) : 600000);
  const interval = Number.isInteger(pollMs) && pollMs >= 100 ? Math.min(pollMs, 60000) : 10000;
  let last = null;
  while (Date.now() < deadline) {
    last = await findForgePullRequest({ repository, issueNumber, issueUrl, token, fetchImpl });
    if (last.ok) {
      onStatus({ stage: 'pr_ready', prUrl: last.prUrl, prNumber: last.prNumber,
        issueUrl, state: last.state, merged: last.merged });
      return last;
    }
    onStatus({ stage: 'copilot_working', issueUrl,
      detail: last.code === 'forge_pr_lookup_unknown'
        ? 'Copilot status read is temporarily unconfirmed.'
        : 'Copilot is working on the assigned issue.' });
    await new Promise(resolve => setTimeout(resolve, interval));
  }
  return { ok: false, code: 'forge_pr_pending', issueNumber, issueUrl,
    summary: `Issue ${issueUrl} remains assigned to Copilot; a PR link is not available yet.` };
}

module.exports = { MAX_FORGE_OBJECTIVE, MAX_FORGE_DRAFT, FORGE_DRAFT_APPROVAL,
  isCompleteForgeDraft, makeForgeDraft, createForgeIssue, findForgePullRequest, watchForgeDelivery };
