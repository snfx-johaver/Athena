(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXForgeBoard = api;
}(typeof self !== 'undefined' ? self : this, function() {
  'use strict';
  function boardColumn(issue, pullRequests) {
    if (!issue || !Array.isArray(issue.labels) || !Array.isArray(issue.assignees)
        || !issue.labels.every(label => typeof label === 'string')
        || !issue.assignees.every(login => typeof login === 'string')
        || !Array.isArray(pullRequests)
        || pullRequests.some(pr => !pr || !['open', 'closed', 'merged'].includes(pr.state)
          || typeof pr.draft !== 'boolean'
          || !['success', 'pending', 'failing', 'unknown'].includes(pr.ciState))) {
      throw new Error('Incomplete Forge board evidence');
    }
    if (issue.labels.some(label => label.toLowerCase() === 'blocked')
        || pullRequests.some(pr => pr.ciState === 'failing')) return 'Blocked';
    if (pullRequests.some(pr => pr.state === 'merged')) return 'Merged';
    var open = pullRequests.filter(pr => pr.state === 'open');
    if (open.some(pr => !pr.draft)) return 'Review';
    if (open.length || issue.assignees.some(login => /copilot/i.test(login))) return 'Building';
    return 'Scoped';
  }
  function insertAfterMedia(sections, section) {
    const ordered = [...sections].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
    const media = ordered.findIndex(entry => entry.template === 'kometa');
    ordered.splice(media < 0 ? ordered.length : media + 1, 0, section);
    return ordered.map((entry, index) => ({ ...entry, sortOrder: index }));
  }
  function addSection(content) {
    if (!content || !Array.isArray(content.sections)) throw new Error('Site sections are unavailable.');
    if (content.sections.some(section => section.template === 'forge')) return content;
    if (content.sections.length >= 30) throw new Error('Make room in Pages & Order before installing Forge (30 sections maximum).');
    let id = 'forge';
    while (content.sections.some(section => section.id === id)) id += '-page';
    return { ...content, sections: insertAfterMedia(content.sections, {
      id, template: 'forge', label: 'Forge', visible: true, authOnly: true, title: '', body: '',
    }) };
  }
  function mergeReportHtml(primary, secondary) {
    const normalize = value => String(value || '').replace(/<[^>]*>/g, ' ')
      .replace(/&(?:amp|nbsp);/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    const baseline = normalize(primary);
    const workflowSummary = fragment => {
      const text = normalize(fragment);
      const sha = text.match(/\b[a-f0-9]{8,40}\b/);
      const workflow = text.match(/\b(release|regression|ci)\b/);
      const outcome = text.match(/\b(success|succeeded|failure|failed|cancelled|pending)\b/);
      if (!sha || !workflow || !outcome) return '';
      const extra = text.replace(sha[0], '').replace(/\b(release|regression|ci|workflow|run|sha|on|completed|success|succeeded|failure|failed|cancelled|pending)\b/g, '')
        .replace(/[^a-z0-9]/g, '');
      return JSON.stringify([sha[0], workflow[0], /success|succeeded/.test(outcome[0]) ? 'success'
        : /failure|failed/.test(outcome[0]) ? 'failure' : outcome[0], extra]);
    };
    const seen = new Set([...String(primary || '').matchAll(/<(p|li|tr)\b[^>]*>[\s\S]*?<\/\1>/gi)]
      .map(match => workflowSummary(match[0])).filter(Boolean));
    const seenText = new Set();
    const additions = String(secondary || '').split(/(?=<h[1-6]\b)/i).map(block => {
      const heading = block.match(/^<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i);
      if (heading && normalize(heading[1]) === 'repository status') block = block.slice(heading[0].length);
      const filtered = block.replace(/<(p|li|tr)\b[^>]*>[\s\S]*?<\/\1>/gi, fragment => {
        const text = normalize(fragment);
        const workflow = workflowSummary(fragment);
        if (!text || baseline.includes(text) || seenText.has(text) || workflow && seen.has(workflow)) return '';
        seenText.add(text);
        if (workflow) seen.add(workflow);
        return fragment;
      }).replace(/<(ul|ol|tbody|table)\b[^>]*>\s*<\/\1>/gi, '');
      const body = filtered.replace(/^<h[1-6]\b[^>]*>[\s\S]*?<\/h[1-6]>/i, '');
      return normalize(body) ? filtered : '';
    }).filter(Boolean);
    return String(primary || '') + (additions.length ? '\n' + additions.join('\n') : '');
  }
  return { boardColumn: boardColumn, insertAfterMedia: insertAfterMedia, addSection: addSection, mergeReportHtml: mergeReportHtml };
}));
