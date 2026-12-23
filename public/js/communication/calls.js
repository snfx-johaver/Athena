import { createCallsWidget } from '../frost/callsWidget.js?v=11';

export function createCallsView(options = {}) {
  return createCallsWidget({ ...options, surface: 'page' });
}
