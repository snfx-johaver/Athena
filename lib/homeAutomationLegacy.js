'use strict';

const icons = require('@mdi/js');

function homeSummary(snapshot, { environmentOnly = false } = {}) {
  const ids = new Set(snapshot.groups.home);
  const current = item => item.available && item.attributes.stale !== true && !snapshot.stale;
  const numeric = item => typeof item.state === 'number' && Number.isFinite(item.state)
    || typeof item.state === 'string' && item.state.trim() !== '' && Number.isFinite(Number(item.state));
  const selected = snapshot.capabilities.filter(item => ids.has(item.id));
  const temperature = snapshot.capabilities.find(item => ['environment.temperature', 'home.temperature'].includes(item.kind)
    && current(item) && ['°C', '°F', 'K'].includes(item.unit) && numeric(item));
  const energy = snapshot.capabilities.find(item => item.kind === 'energy.home' && current(item)
    && ['W', 'kW', 'Wh', 'kWh'].includes(item.unit) && numeric(item));
  const alarm = !environmentOnly && snapshot.capabilities.find(item => item.kind === 'security.alarm' && current(item));
  const measurements = [
    ...(temperature ? [{ id: 'configured-room-temperature', label: temperature.label,
      value: Number(temperature.state), unit: temperature.unit,
      observed_at: snapshot.generatedAt, source_updated_at: temperature.observedAt }] : []),
    ...(!environmentOnly && energy ? [{ id: 'configured-energy', label: energy.label,
      value: Number(energy.state), unit: energy.unit, observed_at: snapshot.generatedAt,
      source_updated_at: energy.observedAt }] : []),
  ];
  return {
    status: snapshot.stale ? 'Stale' : 'Connected', connected: !snapshot.stale, checkedAt: snapshot.generatedAt,
    badges: environmentOnly ? [] : selected.map(item => ({
      id: item.id, kind: item.kind, name: item.label, accessibleName: item.label,
      icon: icons.mdiHomeOutline, color: 'primary',
      values: [{ text: current(item) ? `${item.state ?? 'Unavailable'}${item.unit ? ' ' + item.unit : ''}` : 'Unavailable' }],
      unavailable: !current(item), reason: item.attributes.reason || null, href: null,
    })),
    alertSignals: environmentOnly ? [] : snapshot.capabilities.filter(item =>
      ['security.opening', 'security.motion'].includes(item.kind)).map(item => ({
      id: item.id, label: item.label, state: current(item) && ['on', 'off'].includes(item.state) ? item.state : null,
      checkedAt: item.observedAt, href: null,
    })),
    summary: temperature ? `${temperature.label}: ${temperature.state} ${temperature.unit}.`
      : 'Only explicitly exposed Companion capabilities are available.',
    url: snapshot.homeUrl || null, security: alarm?.state || null, securityObservedAt: alarm?.observedAt || null,
    windowsOpen: null, measurements, coverage: snapshot.coverage,
  };
}

module.exports = { homeSummary };
