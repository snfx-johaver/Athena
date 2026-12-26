import { createCallsWidget } from '../frost/callsWidget.js?v=14';

export function createCallsView(options = {}) {
  return createCallsWidget({ ...options, surface: 'page' });
}
