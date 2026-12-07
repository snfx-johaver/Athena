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

module.exports = { MAX_FORGE_OBJECTIVE, MAX_FORGE_DRAFT, FORGE_DRAFT_APPROVAL, isCompleteForgeDraft, makeForgeDraft };
