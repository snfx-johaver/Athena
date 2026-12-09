import { createCallsWidget } from '../frost/callsWidget.js?v=9';

export function createCallsView(options = {}) {
  return createCallsWidget({ ...options, surface: 'page' });
}
