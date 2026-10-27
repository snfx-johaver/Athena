(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXNativeExecutionDetails = api;
}(typeof self !== 'undefined' ? self : this, function() {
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
    var labels = { failed: 'Failed', result_received: 'Result received', result_unavailable: 'Result not recorded' };

    function field(parent, label, text) {
      var heading = doc.createElement('strong');
      heading.textContent = label;
      var pre = doc.createElement('pre');
      pre.textContent = text || '(empty)';
      parent.append(heading, pre);
    }
    async function load() {
      if (loading) return;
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
        if (!response.ok) throw new Error('Activity could not be loaded (HTTP ' + response.status + ').');
        var payload = await response.json();
        var trace = payload && payload.trace;
        if (!trace || !Array.isArray(trace.steps) || !['available', 'unavailable'].includes(trace.status)) {
          throw new Error('OpenClaw returned an invalid activity record.');
        }
        operations.replaceChildren();
        status.textContent = trace.status === 'unavailable'
          ? 'This reply is not retained in the available OpenClaw history window.'
          : (trace.truncated ? 'Partial record: some history or long output was omitted. ' : '')
            + (trace.steps.length ? trace.steps.length + ' recorded operations. ' : 'No tool operations recorded. ')
            + 'Tool results are not independent verification of physical effects or background task completion. Sensitive fields are redacted.';
        trace.steps.forEach(function(step) {
          var operation = doc.createElement('details');
          var title = doc.createElement('summary');
          title.textContent = step.tool + ' - ' + (labels[step.status] || 'Unknown')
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
      }
    }
    details.addEventListener('toggle', function() {
      if (details.open && !loaded) load();
    });
    refresh.addEventListener('click', load);
    body.append(status, operations, refresh);
    details.append(summary, body);
    message.appendChild(details);
    return details;
  }
  return { append: append };
}));
