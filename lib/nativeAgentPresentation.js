'use strict';

const { isNativeAgentTask } = require('./nativeAgentMode');
const { CATALOG, normalizeEnabled } = require('./widgetCatalog');
const { validateWidgetPresentation } = require('../public/js/frost/widgetCoordinator');

function bindNativePresentation(task, presentation, enabledWidgets) {
  if (!isNativeAgentTask(task)) return { ok: false, code: 'not_native_task' };
  if (!presentation || typeof presentation !== 'object' || Array.isArray(presentation)) {
    return { ok: false, code: 'invalid_presentation' };
  }
  const enabled = new Set(normalizeEnabled(enabledWidgets));
  return validateWidgetPresentation({
    ...presentation,
    requestId: task.correlation_id,
    taskId: task.id,
    runId: task.repository_context.nativeAgent.runId,
    source: 'openclaw',
  }, {
    knownWidgetIds: new Set(CATALOG.map(widget => widget.id)),
    enabledWidgetIds: enabled,
    authorizedWidgetIds: enabled,
  });
}

module.exports = { bindNativePresentation };
