const activityIds = new Set(['agent-tasks', 'activity', 'request-flow']);

export function activityWidgetId(id, native) {
  return native && activityIds.has(id) ? 'agent-tasks' : id;
}

export function activityWidgetLayout(widgets, native) {
  if (!native || widgets['agent-tasks']) return widgets;
  const alias = ['activity', 'request-flow'].find(id => widgets[id] && !widgets[id].removed)
    || ['activity', 'request-flow'].find(id => widgets[id]);
  if (!alias) return widgets;
  const { span: _span, ...placement } = widgets[alias];
  return { ...widgets, 'agent-tasks': placement };
}

export function nativeApprovalPending(task) {
  return task.pending_approval_metadata?.nativeApproval
    || task.native_pending_approvals?.length > 0;
}
