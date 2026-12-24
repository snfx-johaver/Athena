import { createCallsWidget } from '../frost/callsWidget.js?v=12';

export function createCallsView(options = {}) {
  return createCallsWidget({ ...options, surface: 'page' });
}
