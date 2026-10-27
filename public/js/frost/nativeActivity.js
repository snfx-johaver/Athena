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

export function nativeTaskPresentation(task) {
  const modern = task.native_projection?.protocol === 'openclaw-chat-v1'
    || task.repository_context?.nativeAgent?.transport === 'openclaw-chat-v1';
  const labels = { completed: 'Reply received', cancelled: 'Reply stopped', failed: 'Reply failed' };
  return {
    modern,
    label: modern && labels[task.status] || task.status,
    note: modern && task.status === 'completed'
      ? 'Conversation reply only; tool effects and delegated work are not confirmed complete.' : '',
  };
}
