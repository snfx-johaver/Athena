import { createCallsWidget } from '../frost/callsWidget.js?v=8';

export function createCallsView(options = {}) {
  return createCallsWidget({ ...options, surface: 'page' });
}
