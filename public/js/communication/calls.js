import { createCallsWidget } from '../frost/callsWidget.js?v=13';

export function createCallsView(options = {}) {
  return createCallsWidget({ ...options, surface: 'page' });
}
