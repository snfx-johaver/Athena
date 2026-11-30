import { createCallsWidget } from '../frost/callsWidget.js?v=5';

export function createCallsView(options = {}) {
  return createCallsWidget({ ...options, surface: 'page' });
}
