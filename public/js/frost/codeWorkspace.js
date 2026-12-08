(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXCodeWorkspace = api;
}(typeof self !== 'undefined' ? self : this, function() {
  'use strict';
  var UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
  function createExperienceStore(storage, scope) {
    var key = scope ? 'frost:experiences:v1:' + scope : '';
    var state = { sessions: {}, models: {} };
    var removedCodeModel = false;
    try {
      var saved = key && JSON.parse(storage.getItem(key));
      if (saved && typeof saved === 'object') {
        removedCodeModel = Boolean(saved.models && Object.prototype.hasOwnProperty.call(saved.models, 'code'));
        ['chat', 'agent', 'code'].forEach(function(name) {
          if (UUID.test(saved.sessions && saved.sessions[name] || '')) state.sessions[name] = saved.sessions[name];
        });
        ['chat'].forEach(function(name) {
          if (typeof (saved.models && saved.models[name]) === 'string') state.models[name] = saved.models[name].slice(0, 256);
        });
      }
    } catch (_) { /* Browser storage can be unavailable. */ }
    function persist() {
      try { if (key) storage.setItem(key, JSON.stringify(state)); } catch (_) {}
    }
    if (removedCodeModel) {
      persist();
      console.info('[FORGE] Removed legacy Code model preference');
    }
    return {
      session: function(name) { return state.sessions[name] || ''; },
      setSession: function(name, id) {
        if (UUID.test(id || '')) state.sessions[name] = id;
        else delete state.sessions[name];
        persist();
      },
      model: function(name) { return name === 'code' ? '' : state.models.chat || ''; },
      setModel: function(name, value) {
        if (name !== 'code') state.models.chat = String(value || '').slice(0, 256);
        persist();
      },
    };
  }
  function summarizeHealth(repo) {
    var durations = [];
    var mergedCount = 0;
    var rollbackCount = 0;
    var linkedPulls = new Map();
    (repo.issues || []).forEach(function(issue) {
      var linked = (repo.pullRequests || []).filter(pr => pr.issueNumbers.includes(issue.number));
      linked.forEach(pr => linkedPulls.set(pr.number, pr));
      var merged = linked.filter(pr => pr.state === 'merged');
      if (!merged.length) return;
      mergedCount += 1;
      if (issue.labels.some(label => label.toLowerCase() === 'rollback')
          || merged.some(pr => (pr.labels || []).some(label => label.toLowerCase() === 'rollback'))) rollbackCount += 1;
      var dates = merged.map(pr => Date.parse(pr.mergedAt)).filter(Number.isFinite);
      var elapsed = Math.min.apply(null, dates) - Date.parse(issue.createdAt);
      if (dates.length && Number.isFinite(elapsed) && elapsed >= 0) durations.push(elapsed);
    });
    durations.sort((a, b) => a - b);
    var median = durations.length ? durations.length % 2
      ? durations[Math.floor(durations.length / 2)]
      : (durations[durations.length / 2 - 1] + durations[durations.length / 2]) / 2 : null;
    var firstPass = { passed: 0, known: 0, unknown: 0 };
    linkedPulls.forEach(function(pr) {
      if (pr.firstPassCi === 'success') { firstPass.passed += 1; firstPass.known += 1; }
      else if (pr.firstPassCi === 'failure') firstPass.known += 1;
      else firstPass.unknown += 1;
    });
    return { median: median, mergedCount: mergedCount, rollbackCount: rollbackCount, firstPass: firstPass };
  }
  function mount(panel, options) {
    var doc = options.document || document;
    if (typeof options.registerWidget !== 'function') throw new Error('The Frost widget surface is unavailable.');
    var workspace = doc.createElement('section');
    workspace.className = 'frost-cc-panel frost-code-workspace';
    workspace.hidden = true;
    workspace.setAttribute('aria-label', 'Forge delivery board');
    var title = doc.createElement('h2');
    title.className = 'frost-cc-title';
    title.textContent = 'FORGE';
    var refresh = doc.createElement('button');
    refresh.type = 'button';
    refresh.innerHTML = window.SNFXExecutiveBoards.icon('refresh') + ' Refresh';
    refresh.title = 'Refresh board';
    var tabs = doc.createElement('div');
    tabs.className = 'frost-code-tabs';
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Delivery views');
    var status = doc.createElement('p');
    status.className = 'frost-code-status';
    status.setAttribute('role', 'status');
    var views = {};
    var buttons = {};
    var definitions = [
      { name: 'board', label: 'Board', icon: 'kanban' },
      { name: 'pr', label: 'PR', icon: 'git-pull-request' },
      { name: 'changes', label: 'Changes', icon: 'git-diff' },
      { name: 'health', label: 'Health', icon: 'pulse' },
    ];
    definitions.forEach(function(definition) {
      var button = doc.createElement('button');
      button.type = 'button';
      button.innerHTML = window.SNFXExecutiveBoards.icon(definition.icon) + ' ' + definition.label;
      button.title = definition.label;
      button.setAttribute('aria-label', definition.label);
      button.setAttribute('role', 'tab');
      button.id = 'frost-forge-tab-' + definition.name;
      var view = doc.createElement('div');
      view.className = 'frost-code-view frost-code-' + definition.name;
      view.setAttribute('role', 'tabpanel');
      view.setAttribute('aria-labelledby', button.id);
      button.setAttribute('aria-controls', view.id = 'frost-forge-view-' + definition.name);
      view.hidden = definition.name !== 'board';
      button.addEventListener('click', function() { selectTab(definition.name); });
      buttons[definition.name] = button;
      views[definition.name] = view;
      tabs.appendChild(button);
    });
    var boardColumns = {};
    ['Scoped', 'Building', 'Review', 'Merged', 'Blocked'].forEach(function(label) {
      var column = doc.createElement('section');
      column.className = 'frost-forge-column frost-forge-' + label.toLowerCase();
      var heading = doc.createElement('h3');
      heading.textContent = label;
      var cards = doc.createElement('div');
      cards.className = 'frost-forge-cards';
      column.append(heading, cards);
      views.board.appendChild(column);
      boardColumns[label] = cards;
    });
    var prPanel = doc.createElement('div');
    prPanel.className = 'frost-forge-pr-panel';
    prPanel.textContent = 'Select a delivery card to view its pull request.';
    views.pr.appendChild(prPanel);
    var healthTiles = doc.createElement('div');
    healthTiles.className = 'frost-forge-health';
    views.health.appendChild(healthTiles);
    var conversationId = '';
    var codePath = 'deliver';
    var boardData = null;
    var healthLoaded = false;
    var boardRequest = 0;
    var selectedCard = null;
    var activeTab = 'board';
    var generation = 0;
    function relativeAge(value) {
      var timestamp = Date.parse(value || '');
      if (!Number.isFinite(timestamp)) return 'age unknown';
      var days = Math.max(0, Math.floor((Date.now() - timestamp) / 86400000));
      return days === 0 ? 'today' : days + 'd';
    }
    function externalLink(url, label) {
      if (typeof url !== 'string' || !/^https:\/\/github\.com\//.test(url)) return null;
      var link = doc.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.innerHTML = window.SNFXExecutiveBoards.icon('open') + ' ' + label;
      return link;
    }
    function renderBoard() {
      Object.keys(boardColumns).forEach(function(key) { boardColumns[key].replaceChildren(); });
      if (!boardData || !Array.isArray(boardData.repositories)) {
        status.textContent = 'Board unavailable. Refresh to retry.';
        return;
      }
      var count = 0;
      boardData.repositories.forEach(function(repo) {
        if (repo.status !== 'available' && !repo.coreComplete) return;
        (repo.issues || []).forEach(function(issue) {
          var linked = (repo.pullRequests || []).filter(pr => pr.issueNumbers.includes(issue.number));
          var column = window.SNFXForgeBoard.boardColumn(issue, linked);
          if (!boardColumns[column]) return;
          var card = doc.createElement('button');
          card.type = 'button';
          card.className = 'frost-forge-card';
          card.setAttribute('aria-label', repo.domain + ' ' + issue.title + ', ' + column);
          var badge = doc.createElement('span');
          badge.className = 'frost-forge-repo-badge';
          badge.textContent = repo.domain;
          var stateIcon = doc.createElement('span');
          stateIcon.className = 'frost-forge-state-icon frost-forge-status-' + column.toLowerCase();
          stateIcon.innerHTML = window.SNFXExecutiveBoards.icon({
            Scoped: 'clock', Building: 'build', Review: 'send', Merged: 'check', Blocked: 'shield',
          }[column]);
          var issueTitle = doc.createElement('strong');
          issueTitle.textContent = issue.title || ('Issue #' + issue.number);
          var meta = doc.createElement('span');
          meta.className = 'frost-forge-card-meta';
          meta.textContent = '#' + issue.number + ' · ' + relativeAge(issue.createdAt);
          card.append(badge, stateIcon, issueTitle, meta);
          card.addEventListener('click', function() {
            selectedCard = { repo: repo, issue: issue, pullRequests: linked };
            selectTab('pr');
          });
          boardColumns[column].appendChild(card);
          count += 1;
        });
      });
      var unavailable = boardData.repositories.filter(repo => repo.status !== 'available');
      status.textContent = boardData.discoveryError || (boardData.status === 'unavailable'
        ? 'GitHub read access unavailable. Check widget credentials.'
        : boardData.status === 'not_configured'
          ? 'No visible repositories. Refresh or review exclusions in GitHub settings.'
        : unavailable.length
          ? unavailable.slice(0, 3).map(repo => repo.repository + ': ' + (repo.reason || 'Evidence incomplete. Refresh to retry.')).join(' · ')
            + (unavailable.length > 3 ? ' · ' + (unavailable.length - 3) + ' more incomplete repositories.' : '')
          : count ? count + ' visible issues · read-only GitHub data'
            : 'No forge-labelled issues found in visible repositories.');
    }
    function renderPullRequest() {
      prPanel.replaceChildren();
      if (!boardData || boardData.status === 'unavailable') {
        status.textContent = 'GitHub read access unavailable. Check widget credentials.';
        prPanel.textContent = 'Pull requests unavailable. Check widget credentials.';
        return;
      }
      if (boardData.status === 'not_configured') {
        status.textContent = 'No visible repositories. Review GitHub settings.';
        prPanel.textContent = 'No visible repositories. Review GitHub settings.';
        return;
      }
      status.textContent = (boardData.repositories || []).some(repo => repo.status !== 'available')
        ? 'Some repos incomplete. Check access and refresh.' : 'Read-only GitHub data.';
      if (boardData.discoveryError) status.textContent = boardData.discoveryError;
      if (!selectedCard) {
        prPanel.textContent = 'Select a delivery card to view its pull request.';
        return;
      }
      var heading = doc.createElement('h3');
      heading.textContent = selectedCard.issue.title;
      prPanel.appendChild(heading);
      var issueLink = externalLink(selectedCard.issue.url, 'Open issue');
      if (issueLink) prPanel.appendChild(issueLink);
      selectedCard.pullRequests.forEach(function(pr) {
        var details = doc.createElement('article');
        details.className = 'frost-forge-pr';
        var pullTitle = doc.createElement('h4');
        pullTitle.textContent = pr.title || ('Pull request #' + pr.number);
        var state = doc.createElement('p');
        state.textContent = (pr.draft ? 'Draft' : pr.state === 'merged' ? 'Merged' : 'Review')
          + ' · CI ' + pr.ciState;
        if (selectedCard.repo.reason) state.textContent += ' · ' + selectedCard.repo.reason;
        var counters = doc.createElement('p');
        counters.textContent = '+' + (pr.additions ?? '?') + ' / −' + (pr.deletions ?? '?')
          + ' · ' + (pr.changedFiles ?? '?') + ' files';
        details.append(pullTitle, state, counters);
        (pr.checks || []).forEach(function(check) {
          var state = String(check.state || 'unknown').toLowerCase();
          var failed = /fail|error|cancel/.test(state);
          var pending = /pending|progress|queued|waiting/.test(state);
          var icon = failed ? 'close' : pending ? 'clock' : state === 'success' ? 'check' : 'info';
          var line = doc.createElement('span');
          line.className = 'frost-forge-check ' + (failed ? 'failing' : pending ? 'pending'
            : state === 'success' ? 'success' : 'unknown');
          line.title = check.name + ': ' + check.state;
          line.setAttribute('aria-label', check.name + ': ' + check.state);
          line.innerHTML = window.SNFXExecutiveBoards.icon(icon);
          details.appendChild(line);
        });
        if (pr.checksTruncated) {
          var more = doc.createElement('p');
          more.textContent = 'More checks in GitHub.';
          details.appendChild(more);
        }
        var link = externalLink(pr.url, 'Open in GitHub');
        if (link) details.appendChild(link);
        prPanel.appendChild(details);
      });
      if (!selectedCard.pullRequests.length) {
        var empty = doc.createElement('p');
        empty.textContent = 'No linked pull request.';
        prPanel.appendChild(empty);
      }
    }
    function formatDuration(milliseconds) {
      var hours = Math.round(milliseconds / 3600000);
      return hours < 48 ? hours + 'h median' : Math.round(hours / 24) + 'd median';
    }
    function renderHealth() {
      healthTiles.replaceChildren();
      if (!boardData || boardData.status === 'unavailable') {
        status.textContent = 'GitHub read access unavailable. Check widget credentials.';
        return;
      }
      if (boardData.status === 'not_configured') {
        status.textContent = 'No visible repositories. Review GitHub settings.';
        return;
      }
      (boardData && boardData.repositories || []).forEach(function(repo) {
        var section = doc.createElement('section');
        section.className = 'frost-forge-repo-health';
        var heading = doc.createElement('h3');
        heading.textContent = repo.domain + ': ' + repo.repository;
        section.appendChild(heading);
        if (repo.status !== 'available') {
          var unavailable = doc.createElement('p');
          unavailable.textContent = repo.reason || 'GitHub access unavailable. Check repository permissions.';
          section.appendChild(unavailable);
          if (!repo.coreComplete) {
            healthTiles.appendChild(section);
            return;
          }
        }
        var metrics = summarizeHealth(repo);
        var first = metrics.firstPass;
        var alerts = repo.securityAlerts || {};
        var knownAlerts = [alerts.codeScanning, alerts.secretScanning, alerts.dependabot]
          .filter(value => Number.isSafeInteger(value) && value >= 0);
        var alertTotal = knownAlerts.reduce((total, value) => total + value, 0);
        [
          ['First-pass CI', first.known
            ? Math.round(first.passed * 100 / first.known) + '% (' + first.passed + '/' + first.known + ')'
              + (first.unknown ? ' · ' + first.unknown + ' unknown' : '')
            : 'No first-pass evidence' + (first.unknown ? ' · ' + first.unknown + ' unknown' : '.')],
          ['Idea to merged', metrics.median === null ? 'No linked merged issue sample.' : formatDuration(metrics.median)],
          ['Rollback rate', metrics.mergedCount
            ? Math.round(metrics.rollbackCount * 100 / metrics.mergedCount) + '% ('
              + metrics.rollbackCount + '/' + metrics.mergedCount + ')'
            : 'No merged issue sample.'],
          ['Security alerts', knownAlerts.length === 3 ? alertTotal + ' open'
            : knownAlerts.length ? 'Partial: ' + alertTotal + ' known'
              : 'Unavailable. Check alert access.'],
        ].forEach(function(metric) {
          var tile = doc.createElement('article');
          tile.className = 'frost-forge-health-tile';
          var label = doc.createElement('strong');
          label.textContent = metric[0];
          var value = doc.createElement('span');
          value.textContent = metric[1];
          if (metric[0] === 'Rollback rate') tile.title = 'Label-based';
          if (metric[0] === 'First-pass CI') tile.title = 'First-attempt checks on the first commit of linked PRs';
          if (metric[0] === 'Security alerts') tile.title = 'Code scanning, secret scanning and Dependabot';
          tile.append(label, value);
          section.appendChild(tile);
        });
        healthTiles.appendChild(section);
      });
      status.textContent = (boardData.repositories || []).some(repo => repo.status !== 'available')
        ? 'Some repos incomplete. Check access and refresh.' : 'Health uses read-only GitHub evidence.';
      if (boardData.discoveryError) status.textContent = boardData.discoveryError;
    }
    async function readBoard(force = false) {
      var current = generation;
      var request = ++boardRequest;
      var health = activeTab === 'health';
      if (health) status.textContent = 'Loading health.';
      try {
        var query = new URLSearchParams();
        if (health) query.set('health', '1');
        if (force) query.set('refresh', '1');
        var response = await options.fetch('/api/frost/forge/board' + (query.size ? '?' + query.toString() : ''), {
          credentials: 'same-origin', cache: 'no-store',
        });
        var payload = await response.json();
        if (!response.ok) throw new Error('GitHub read failed. Check widget access and retry.');
        if (current !== generation || request !== boardRequest) return;
        boardData = payload;
        if (selectedCard) {
          var selectedRepo = (payload.repositories || []).find(repo =>
            (repo.status === 'available' || repo.coreComplete) && repo.repository === selectedCard.repo.repository);
          var selectedIssue = selectedRepo && (selectedRepo.issues || []).find(issue =>
            issue.number === selectedCard.issue.number);
          selectedCard = selectedIssue ? {
            repo: selectedRepo,
            issue: selectedIssue,
            pullRequests: (selectedRepo.pullRequests || []).filter(pr => pr.issueNumbers.includes(selectedIssue.number)),
          } : null;
        }
        healthLoaded = health;
        if (activeTab === 'board') renderBoard();
        else if (activeTab === 'pr') renderPullRequest();
        else if (activeTab === 'health') renderHealth();
      } catch (error) {
        if (current === generation && request === boardRequest) {
          boardData = null;
          healthLoaded = false;
          if (activeTab === 'health') healthTiles.replaceChildren();
          status.textContent = 'GitHub read failed. Check widget access and retry.';
        }
      }
    }
    function selectTab(name) {
      activeTab = name;
      Object.keys(views).forEach(function(key) {
        views[key].hidden = key !== name;
        buttons[key].setAttribute('aria-selected', String(key === name));
        buttons[key].tabIndex = key === name ? 0 : -1;
        buttons[key].disabled = key === 'changes' && codePath !== 'quick';
      });
      if (!workspace.hidden && (name === 'board' || name === 'pr' || name === 'health')) {
        if (!boardData || (name === 'health' && !healthLoaded)) readBoard();
        else if (name === 'board') renderBoard();
        else if (name === 'pr') renderPullRequest();
        else renderHealth();
      } else if (name === 'changes') loadChanges();
    }
    async function loadChanges() {
      if (codePath !== 'quick') {
        status.textContent = 'Changes are available in Quick only.';
        return;
      }
      if (!UUID.test(conversationId)) {
        status.textContent = 'No Quick project is linked to this conversation.';
        return;
      }
      try {
        var response = await options.fetch('/api/frost/code/changes', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId: conversationId }),
        });
        var data = await response.json();
        if (!response.ok) throw new Error('Quick changes unavailable. Check the conversation and retry.');
        if (data.supported !== true) {
          status.textContent = 'Quick changes unavailable. Check the conversation and retry.';
          return;
        }
        var pre = doc.createElement('pre');
        pre.textContent = String(data.content || '').slice(0, 131072);
        views.changes.replaceChildren(pre);
        status.textContent = (data.files || []).length + ' files · +' + data.additions + ' / −'
          + data.deletions + (data.truncated ? ' · partial diff' : '');
      } catch (error) {
        status.textContent = 'Quick changes unavailable. Check the conversation and retry.';
      }
    }
    refresh.addEventListener('click', function() {
      boardData = null;
      if (activeTab === 'changes') loadChanges();
      else readBoard(true);
    });
    workspace.append(title, tabs, refresh, status);
    Object.keys(views).forEach(function(name) { workspace.appendChild(views[name]); });
    var widget = options.registerWidget(workspace);
    selectTab('board');
    return {
      show: function(id) {
        workspace.hidden = false;
        if (!widget.show()) {
          workspace.hidden = true;
          throw new Error('Enable Forge in the site widget catalogue to open this board.');
        }
        if (id !== conversationId) {
          generation += 1;
          conversationId = UUID.test(id || '') ? id : '';
          boardData = null;
          healthLoaded = false;
          selectedCard = null;
        }
        workspace.dataset.projectId = conversationId;
        title.title = conversationId ? 'Forge delivery board · ' + conversationId : 'Forge delivery board';
        readBoard();
      },
      setPath: function(value) {
        codePath = value === 'quick' ? 'quick' : 'deliver';
        buttons.changes.disabled = codePath !== 'quick';
        if (activeTab === 'changes' && codePath !== 'quick') selectTab('board');
      },
      refresh: function() {
        if (activeTab === 'changes') loadChanges();
        else { boardData = null; readBoard(true); }
      },
      hide: function() { workspace.hidden = true; widget.hide(); generation += 1; },
      clear: function() {
        generation += 1;
        conversationId = '';
        selectedCard = null;
        boardData = null;
        healthLoaded = false;
        status.textContent = '';
      },
      selectedFile: function() { return ''; },
    };
  }
  return { createExperienceStore: createExperienceStore, summarizeHealth: summarizeHealth, mount: mount };
}));
