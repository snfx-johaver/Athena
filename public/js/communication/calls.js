import { createCallsWidget } from '../frost/callsWidget.js?v=4';

export function createCallsView(options = {}) {
  return createCallsWidget({ ...options, surface: 'page' });
}
