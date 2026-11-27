(function(root, factory) {
  var api = factory(typeof module === 'object' && module.exports
    ? require('./agent-task-recovery') : root.SNFXAgentTaskRecovery);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXNativeExecutionDetails = api;
}(typeof self !== 'undefined' ? self : this, function(recovery) {
  'use strict';

  function append(message, metadata, options) {
    var uuid = /^[a-f0-9-]{36}$/i;
    var conversationTrace = metadata && uuid.test(metadata.nativeConversationId || '')
      && uuid.test(metadata.nativeRunId || '');
    if (!message || !metadata || (!uuid.test(metadata.taskId || '') && !conversationTrace)
        || metadata.runtimeId !== 'openclaw' || !metadata.nativeRootResponse
        || message.querySelector('.frost-native-execution')) return;
    var doc = options && options.document || document;
    var request = options && options.fetch || fetch;
    var details = doc.createElement('details');
    details.className = 'frost-native-execution';
    var summary = doc.createElement('summary');
    summary.textContent = 'OpenClaw activity';
    var body = doc.createElement('div');
    body.className = 'frost-native-execution-body';
    var status = doc.createElement('p');
    status.setAttribute('role', 'status');
    var operations = doc.createElement('div');
    var refresh = doc.createElement('button');
    refresh.type = 'button';
    refresh.textContent = 'Refresh activity';
    var loaded = false;
    var loading = false;
    var live = options && options.live === true;
    var timer = null;
    var finalRefresh = false;
    var rateLimitedUntil = 0;
    var now = options && options.now || Date.now;
    var schedule = options && options.setTimeout || setTimeout;
    var cancel = options && options.clearTimeout || clearTimeout;
    var updates = doc.createElement('ol');
    var seenUpdates = new Set();
    var liveLabels = { tool_started: 'Started', tool_result_received: 'Result received',
      tool_failed: 'Failed', tool_unavailable: 'Unavailable' };
    var milestones = { connected: 'Connected to OpenClaw', admitted: 'Request admitted',
      session_prepared: 'Conversation ready', subscribed: 'Listening for live updates',
      accepted: 'Request accepted', first_status: 'Native response started',
      first_tool: 'First tool activity observed', terminal: 'Native turn ended' };
    var labels = { failed: 'Failed', result_received: 'Result received', result_unavailable: 'Result not recorded' };
    if (live) {
      summary.textContent = 'OpenClaw activity - waiting for native updates';
      status.textContent = 'Live execution updates will appear here. Private reasoning is not displayed.';
    }

    function clearTimer() {
      if (timer !== null) cancel(timer);
      timer = null;
    }
    function watching() {
      return live && details.open && message.isConnected !== false && details.isConnected !== false;
    }
    function scheduleLoad(delay) {
      clearTimer();
      if (!watching()) return;
      timer = schedule(function() {
        timer = null;
        if (watching()) load();
      }, delay);
    }

    function field(parent, label, text) {
      var heading = doc.createElement('strong');
      heading.textContent = label;
      var pre = doc.createElement('pre');
      pre.textContent = text || '(empty)';
      parent.append(heading, pre);
    }
    async function load() {
      if (loading || now() < rateLimitedUntil || live && !watching()) return;
      clearTimer();
      loading = true;
      refresh.disabled = true;
      status.textContent = 'Loading recorded OpenClaw operations...';
      try {
        var url = conversationTrace
          ? '/api/frost/native-conversations/' + encodeURIComponent(metadata.nativeConversationId)
            + '/execution?runId=' + encodeURIComponent(metadata.nativeRunId)
          : '/api/frost/tasks/' + encodeURIComponent(metadata.taskId) + '/execution';
        var response = await request(url,
          { credentials: 'same-origin', cache: 'no-store' });
        if (response.status === 429) {
          var delay = recovery.retryAfterMs(response, now());
          rateLimitedUntil = now() + delay;
          status.textContent = 'Activity was rate-limited (HTTP 429). Refresh activity after '
            + Math.ceil(delay / 1000) + ' seconds; this does not change the task outcome.';
          return;
        }
        if (!response.ok) throw new Error('Activity could not be loaded (HTTP ' + response.status + ').');
        var payload = await response.json();
        var trace = payload && payload.trace;
        if (!trace || !Array.isArray(trace.steps) || !['available', 'unavailable'].includes(trace.status)) {
          throw new Error('OpenClaw returned an invalid activity record.');
        }
        var openOperations = new Set(Array.from(operations.children).filter(function(operation) {
          return operation.open;
        }).map(function(operation) { return operation.nativeOperationId; }));
        operations.replaceChildren();
        status.textContent = trace.status === 'unavailable'
          ? live ? 'No tool operations retained yet. Waiting for native activity.'
            : 'This reply is not retained in the available OpenClaw history window.'
          : (trace.truncated ? 'Partial record: some history or long output was omitted. ' : '')
            + (trace.steps.length ? trace.steps.length + ' recorded operations. ' : 'No tool operations recorded. ')
            + 'Tool results are not independent verification of physical effects or background task completion. Sensitive fields are redacted.';
        trace.steps.forEach(function(step) {
          if (step.status === 'failed') details.open = true;
          var operation = doc.createElement('details');
          operation.nativeOperationId = step.id;
          operation.open = openOperations.has(step.id);
          var title = doc.createElement('summary');
          title.textContent = step.tool + ' - ' + (live && step.status === 'result_unavailable'
            ? 'Awaiting recorded result' : labels[step.status] || 'Unknown')
            + (step.truncated ? ' (truncated)' : '');
          operation.appendChild(title);
          field(operation, 'Input', step.input);
          field(operation, 'Output', step.output);
          operations.appendChild(operation);
        });
        loaded = true;
      } catch (error) {
        status.textContent = (error.message || 'Activity is unavailable.') + ' Use Refresh activity to retry.';
      } finally {
        loading = false;
        refresh.disabled = false;
        if (now() < rateLimitedUntil) {
          finalRefresh = false;
        } else if (finalRefresh) {
          finalRefresh = false;
          if (details.open && message.isConnected !== false && details.isConnected !== false) load();
        } else scheduleLoad(2500);
      }
    }
    details.updateLive = function(progress) {
      if (!live) return;
      var data = progress && progress.metadata;
      if (!data || metadata.nativeRunId && data.runtimeRunId
          && data.runtimeRunId !== metadata.nativeRunId) return;
      if (['tool_failed', 'tool_unavailable', 'approval_required', 'blocked'].includes(data.code)) {
        details.open = true;
      }
      var label = data.code === 'native_milestone'
        && Object.prototype.hasOwnProperty.call(milestones, data.milestone) ? milestones[data.milestone] : '';
      if (Object.prototype.hasOwnProperty.call(liveLabels, data.code)
          && typeof data.tool === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(data.tool)) {
        label = data.tool + ' - ' + liveLabels[data.code];
      }
      if (!label) return;
      var identity = progress.id !== undefined ? 'event:' + progress.id
        : JSON.stringify([data.runtimeRunId, data.code, data.tool, data.milestone]);
      if (seenUpdates.has(identity)) return;
      seenUpdates.add(identity);
      if (seenUpdates.size > 80) seenUpdates.delete(seenUpdates.values().next().value);
      var item = doc.createElement('li');
      item.textContent = label;
      updates.appendChild(item);
      if (updates.children.length > 80) updates.removeChild(updates.children[0]);
      summary.textContent = 'OpenClaw activity - ' + label;
    };
    details.finishLive = function(outcome) {
      if (!live) return;
      live = false;
      clearTimer();
      summary.textContent = 'OpenClaw activity · ' + (outcome || 'completed');
      if (outcome && outcome !== 'completed') details.open = true;
      loaded = false;
      if (loading) finalRefresh = true;
      else if (details.open && message.isConnected !== false && details.isConnected !== false) load();
    };
    details.addEventListener('toggle', function() {
      clearTimer();
      if (details.open && (live || !loaded)) load();
    });
    refresh.addEventListener('click', load);
    body.append(status, operations, refresh);
    if (live) {
      var liveHeading = doc.createElement('strong');
      liveHeading.textContent = 'Observed live updates (latest 80)';
      updates.setAttribute('aria-live', 'polite');
      body.append(liveHeading, updates);
    }
    details.append(summary, body);
    message.appendChild(details);
    return details;
  }
  return { append: append };
}));
