export function contextualWidgetIds(text) {
  if (typeof text !== 'string') return [];
  const patterns = [
    ['weather', /\b(weather|forecast|temperature outside|weer|weersverwachting)\b/i],
    ['clock', /\b(what time|current time|clock|hoe laat|tijd)\b/i],
    ['home-assistant', /\b(home assistant|home automation|lights?|thermostat|lampen|verlichting)\b/i],
    ['system-security', /\b(security status|alarm|door|lock|beveiliging)\b/i],
    ['routing-flow', /\b(routing|tool flow|architecture|architectuur)\b/i],
    ['curator-galaxy', /\b(galaxy|movie librar|filmcollectie)/i],
    ['infrastructure', /\b(server status|infrastructure|cpu|gpu|disk|nas|unraid|synology)\b/i],
    ['service', /\b(service status|agent status|system status)\b/i],
    ['github', /\b(github)\b/i],
  ];
  return patterns.filter(([, pattern]) => pattern.test(text.slice(0, 10000))).map(([id]) => id).slice(0, 3);
}
