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
  return { boardColumn: boardColumn };
}));
