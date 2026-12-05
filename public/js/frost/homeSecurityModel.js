(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FrostHomeSecurity = api;
})(globalThis, function() {
  'use strict';
  const groups = { alarm: 'security.alarm', locks: 'security.lock', openings: 'security.opening',
    motion: 'security.motion', smoke: 'security.smoke', water: 'security.water',
    'camera-privacy': 'security.camera_privacy' };
  const states = {
    'security.alarm': ['disarmed', 'armed_home', 'armed_away', 'armed_night', 'armed_vacation', 'armed_custom_bypass', 'pending', 'triggered', 'arming', 'disarming'],
    'security.lock': ['locked', 'unlocked', 'locking', 'unlocking', 'jammed', 'open', 'opening'],
    'security.opening': ['on', 'off', 'open', 'closed', 'opening', 'closing'],
    'security.motion': ['on', 'off', 'detected', 'clear'],
    'security.smoke': ['on', 'off', 'detected', 'clear'],
    'security.water': ['on', 'off', 'detected', 'clear'],
    'security.camera_privacy': ['on', 'off', 'enabled', 'disabled'],
  };
  const available = item => item.available === true && item.attributes?.stale !== true
    && Boolean(states[item.kind]?.includes(item.state));
  function completeCoverage(item) {
    const coverage = item.attributes?.coverage;
    return Boolean(coverage && Number.isInteger(coverage.total) && coverage.total > 0
      && (coverage.configured === true || coverage.configured === coverage.total)
      && coverage.available === coverage.total && coverage.complete !== false);
  }
  function securityModel(snapshot = {}) {
    const ids = new Set(snapshot.groups?.security || []);
    const items = (snapshot.capabilities || []).filter(item => ids.has(item.id))
      .map(item => snapshot.stale === true ? { ...item, available: false } : item);
    const sections = Object.fromEntries(Object.entries(groups).map(([section, kind]) => {
      const selected = items.filter(item => item.kind === kind);
      return [section, { items: selected, available: selected.filter(available),
        missing: selected.filter(item => !available(item)), configured: selected.length > 0 }];
    }));
    const openings = sections.openings;
    openings.readings = openings.items.filter(item => !item.attributes?.memberIds?.length);
    const active = openings.readings.filter(item => available(item)
      && ['on', 'open', 'opening'].includes(String(item.state))).length;
    const unknownCoverage = openings.items.some(item => !completeCoverage(item)
      || item.attributes?.memberIds?.some(id => !openings.items.some(member => member.id === id)));
    const openingsText = !openings.configured ? 'Openings not mapped'
      : openings.missing.length || unknownCoverage ? active
        ? `${active} confirmed open; coverage incomplete` : 'Openings coverage incomplete; no complete count available'
        : `${active} open among ${openings.readings.length} mapped readings`;
    const alarms = sections.alarm.available.map(item => String(item.state).replace(/_/g, ' '));
    const activeAlarm = sections.alarm.available.some(item => ['triggered', 'pending'].includes(item.state));
    const unlocked = sections.locks.available.some(item => ['unlocked', 'unlocking', 'jammed', 'open', 'opening'].includes(item.state));
    const hazard = ['smoke', 'water'].some(key => sections[key].available.some(item => ['on', 'detected'].includes(item.state)));
    const partial = !items.length || items.some(item => !available(item))
      || items.some(item => item.attributes?.coverage && !completeCoverage(item))
      || unknownCoverage;
    return { sections, items, partial, openingsText,
      alarmText: alarms.length ? alarms.join(', ') : 'Alarm unavailable or not mapped',
      headline: activeAlarm ? 'Alarm needs attention' : unlocked || active || hazard ? 'Mapped devices need attention'
        : partial ? 'Partial security coverage' : 'No alerts in mapped readings',
      scope: 'Mapped sources only, not a whole-property all-clear. Disarmed describes the alarm, not whether your home is secure.' };
  }
  return { securityModel, securityAvailable: available, completeCoverage };
});
