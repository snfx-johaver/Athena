import { createCallsWidget } from '../frost/callsWidget.js?v=6';

export function createCallsView(options = {}) {
  return createCallsWidget({ ...options, surface: 'page' });
}
