import { createCallsWidget } from '../frost/callsWidget.js?v=7';

export function createCallsView(options = {}) {
  return createCallsWidget({ ...options, surface: 'page' });
}
