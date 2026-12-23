import { createCallsWidget } from '../frost/callsWidget.js?v=10';

export function createCallsView(options = {}) {
  return createCallsWidget({ ...options, surface: 'page' });
}
