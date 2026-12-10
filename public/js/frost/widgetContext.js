const WIDGET_CONTEXT_PATTERNS = [
  ['frost-awareness', /\b(frost awareness|awareness widget|situational briefing)\b/i],
  ['autonomous-actions', /\b(autonomous actions?|autonomy history)\b/i],
  ['ai-cost-usage', /\b(ai cost(?: and | & )?usage|ai spend|ai usage|model costs?)\b/i],
  ['network', /\b(network widget|network health|network topology|wan status|wifi health)\b/i],
  ['audi', /\b(audi|vehicle widget|vehicle status|car status)\b/i],
  ['lights', /\b(lights? widget|lighting|lights?|lampen|verlichting)\b/i],
  ['energy', /\b(energy widget|energy flow|energy|solar power|battery flow|energie)\b/i],
  ['navigator', /\b(navigator|journey map|travel route)\b/i],
  ['calendar', /\b(calendar|agenda|appointments?|meetings?|kalender|afspraken)\b/i],
  ['calls', /\b(calls widget|phone calls?|telephone calls?|make a call)\b/i],
  ['microsoft-todo', /\b(microsoft to[ -]?do|to[ -]?do (?:list|widget)|task list|takenlijst)\b/i],
  ['unifi-cameras', /\b(cameras?(?!\s+(?:vision|preview))|unifi protect|camerabeelden)\b/i],
  ['spotify', /\b(spotify|sonos)\b/i],
  ['markdown-workspace', /\b(openclaw markdown|markdown workspace|markdown files?|md files?)\b/i],
  ['code-project', /\b(code project|code workspace|code widget|code editor)\b/i],
  ['camera-preview', /\b(camera vision|camera preview|webcam widget)\b/i],
  ['weather', /\b(weather|forecast|temperature outside|outside temperature|weer|weersverwachting)\b/i],
  ['clock', /\b(what time|current time|local time|show me the time|time widget|widget (?:for |of )?time|clock|hoe laat|tijdwidget|widget (?:voor |van )?tijd|tijd)\b/i],
  ['theme-selector', /\b(theme selector|theme & visuals|visual mode|visual quality|color mode)\b/i],
  ['home-assistant', /\b(home assistant|home automation|smart home|lights?|thermostat|lampen|verlichting)\b/i],
  ['system-security', /\b(system security|security status|home security|alarm|doors?|locks?|beveiliging)\b/i],
  ['request-flow', /\b(ai request flow|request flow|tool flow|live route|current request route)\b/i],
  ['graph-explorer', /\b(graph explorer|keeper graph)\b/i],
  ['routing-flow', /\b(system routing|routing map|system architecture|architecture map|architectuur)\b/i],
  ['browser-tasks', /\b(browser tasks?|browser automation|browser runs?|web automation)\b/i],
  ['agent-tasks', /\b(agent tasks?|agent jobs?|delegated tasks?|openclaw tasks?|copilot tasks?)\b/i],
  ['curator-galaxy', /\b(curator galaxy|movie galaxy|plex galaxy|movie librar|filmcollectie|film galaxy)\b/i],
  ['infrastructure', /\b(infrastructure|cpu|gpu|disk|storage|nas|unraid|synology|host uptime)\b/i],
  ['pulse', /\b(stack pulse|host load|system load|speech queue|agent services?|service status|runtime status|openclaw status|hermes status|site status|website status|website availability|athena status|snfx status|public site)\b/i],
  ['activity', /\b(frost activity|recent activity|model activity|recent actions?)\b/i],
  ['section-metrics', /\b(social(?: widget|metrics|stats|scheduler)?|website sections?|website actions?|section metrics|blog metrics|site sections?)\b/i],
  ['github', /\b(github|repository activity|repo activity)\b/i],
  ['agent-nexus', /\b(nexus (?:agent|widget|board)|(?:agent|widget|board) nexus|communication (?:widget|boards?)|(?:widget|boards?) communication)\b/i],
  ['agent-echo', /\b(echo (?:agent|widget|board)|(?:agent|widget|board) echo|ai health|frost health)\b/i],
  ['agent-atlas', /\b(atlas (?:agent|widget|board)|(?:agent|widget|board) atlas)\b/i],
  ['agent-sentinel', /\b(sentinel (?:agent|widget|board)|(?:agent|widget|board) sentinel)\b/i],
  ['agent-forge', /\b(forge (?:agent|widget|board)|(?:agent|widget|board) forge)\b/i],
  ['agent-keeper', /\b(keeper (?:agent|widget|board)|(?:agent|widget|board) keeper)\b/i],
  ['agent-curator', /\b(curator (?:agent|widget|board)|(?:agent|widget|board) curator)\b/i],
  ['agent-grid', /\b(grid (?:agent|widget|board)|(?:agent|widget|board) grid)\b/i],
  ['agent-hearth', /\b(hearth (?:agent|widget|board)|(?:agent|widget|board) hearth|heart agent)\b/i],
  ['agent-aureus', /\b(aureus (?:agent|widget|board)|(?:agent|widget|board) aureus)\b/i],
  ['agent-pulse', /\b(pulse (?:agent|widget|board)|(?:agent|widget|board) pulse)\b/i],
  ['agent-envoy', /\b(envoy (?:agent|widget|board)|(?:agent|widget|board) envoy)\b/i],
];

const WIDGET_COMMAND_TARGETS = [
  ['frost-awareness', 'Frost Awareness', ['awareness', 'situational briefing']],
  ['autonomous-actions', 'Autonomous Actions', ['autonomy history']],
  ['ai-cost-usage', 'AI Cost & Usage', ['ai cost', 'ai costs', 'ai usage', 'ai spend']],
  ['network', 'Network', ['network health', 'network topology']],
  ['audi', 'Car', ['audi', 'vehicle', 'car status']],
  ['lights', 'Lights', ['lighting', 'lampen', 'verlichting']],
  ['energy', 'Energy', ['energy flow', 'energie']],
  ['navigator', 'Navigator', ['journey map', 'map', 'travel map']],
  ['calendar', 'Calendar', ['outlook calendar', 'agenda', 'kalender', 'appointments', 'afspraken']],
  ['calls', 'Calls', ['phone calls', 'telephone calls', 'calls widget']],
  ['microsoft-todo', 'To Do', ['microsoft to do', 'todo', 'to-do', 'todo list', 'task list', 'tasks', 'takenlijst']],
  ['unifi-cameras', 'Cameras', ['cameras', 'camera', 'home cameras', 'protect cameras', 'unifi cameras', 'unify cameras', 'camerabeelden']],
  ['spotify', 'Spotify', ['spotify control', 'spotify music', 'sonos', 'sonos control', 'sonos music']],
  ['markdown-workspace', 'OpenClaw Markdown', ['markdown workspace', 'markdown files', 'md files']],
  ['code-project', 'Code project', ['code workspace', 'code widget', 'code editor']],
  ['camera-preview', 'Camera vision', ['camera preview', 'webcam widget']],
  ['graph-explorer', 'Graph Explorer', ['graph explorer', 'keeper graph']],
  ['routing-flow', 'System routing map', ['routing map', 'system routing']],
  ['request-flow', 'AI request flow', ['request flow']],
  ['curator-galaxy', 'Curator Galaxy', ['movie galaxy', 'plex galaxy']],
  ['clock', 'Clock', ['time']],
  ['theme-selector', 'Theme & visuals', ['theme selector', 'visual mode', 'visual quality', 'color mode']],
  ['weather', 'Weather', ['forecast']],
  ['pulse', 'Stack pulse', ['site', 'site status', 'website status', 'service', 'service status', 'agent services', 'services']],
  ['activity', 'Activity', ['frost activity']],
  ['section-metrics', 'Social', ['social widget', 'social metrics', 'social stats', 'social scheduler', 'website sections', 'website actions', 'section metrics']],
  ['infrastructure', 'Infrastructure', []],
  ['github', 'GitHub', []],
  ['home-assistant', 'Home', ['Home Assistant', 'household overview']],
  ['browser-tasks', 'Browser Tasks', ['browser']],
  ['agent-tasks', 'Agent tasks', ['delegated tasks']],
  ['system-security', 'Home Security', ['security', 'System security']],
  ['agent-nexus', 'Nexus', ['communication', 'nexus agent', 'agent nexus']],
  ['agent-echo', 'Echo', ['echo agent', 'agent echo', 'ai health', 'frost health']],
  ['agent-atlas', 'Atlas', ['atlas agent', 'agent atlas']],
  ['agent-sentinel', 'Sentinel', ['sentinel agent', 'agent sentinel']],
  ['agent-forge', 'Forge', ['forge agent', 'agent forge']],
  ['agent-keeper', 'Keeper', ['keeper agent', 'agent keeper']],
  ['agent-curator', 'Curator', ['curator agent', 'agent curator']],
  ['agent-grid', 'Grid', ['grid agent', 'agent grid']],
  ['agent-hearth', 'Hearth', ['hearth agent', 'agent hearth', 'heart']],
  ['agent-aureus', 'Aureus', ['aureus agent', 'agent aureus']],
  ['agent-pulse', 'Pulse', ['pulse agent', 'agent pulse']],
  ['agent-envoy', 'Envoy', ['envoy agent', 'agent envoy']],
];

const WIDGET_COMMAND_ALIASES = new Map();
for (const [id, title, aliases] of WIDGET_COMMAND_TARGETS) {
  for (const alias of [title, ...aliases]) {
    const normalized = alias.toLowerCase().replace(/\s+/g, ' ').trim();
    const ids = WIDGET_COMMAND_ALIASES.get(normalized) || [];
    if (!ids.includes(id)) ids.push(id);
    WIDGET_COMMAND_ALIASES.set(normalized, ids);
  }
}

export function contextualWidgetIds(text) {
  if (typeof text !== 'string') return [];
  const input = canonicalWidgetText(text.slice(0, 10000));
  return WIDGET_CONTEXT_PATTERNS
    .filter(([, pattern]) => pattern.test(input))
    .map(([id]) => id)
    .slice(0, 3);
}

function canonicalWidgetText(text) {
  const persona = globalThis.FrostPersona;
  for (const [name, suffix, canonical] of [
    [persona?.assistantName(), '(?:awareness|activity)', 'Frost'],
    [persona?.systemName(), 'status', 'Athena'],
  ]) {
    if (!name) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?=\\s+${suffix}\\b)`, 'giu'), () => canonical);
  }
  return text;
}

function withoutQuotedExamples(text) {
  return text
    .replace(/"[^"\r\n]*"/g, ' ')
    .replace(/“[^”\r\n]*”/g, ' ')
    .replace(/'[^'\r\n]*'/g, ' ')
    .replace(/`[^`\r\n]*`/g, ' ');
}

export function clockPresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const clockTarget = '(?:the\\s+)?(?:clock|time\\s+widget|widget\\s+(?:for|of)\\s+time|tijdwidget|widget\\s+(?:voor|van)\\s+tijd)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,50}\\b(?:open|show|display|reveal|bring\\s+up|pull\\s+up)?[^.!?]{0,20}${clockTarget}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (/^(?:please\s+)?(?:what(?:'s| is)\s+(?:the\s+)?(?:current\s+|local\s+)?time|what\s+time\s+is\s+it(?:\s+now)?|hoe\s+laat\s+is\s+het)\s*[?.!]*$/i.test(input)) {
    return true;
  }

  if (/^(?:please\s+)?(?:show|tell)\s+me\s+(?:the\s+)?(?:current\s+|local\s+)?time\s*[?.!]*$/i.test(input)) {
    return true;
  }
  return new RegExp(
    `\\b(?:show|open|display|reveal|bring\\s+up|pull\\s+up|toon|laat\\s+zien)\\b[^.!?]{0,40}\\b${clockTarget}\\b`,
    'i'
  ).test(input);
}

export function weatherPresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const weatherTarget = '(?:the\\s+)?(?:weather|weather\\s+widget|forecast|temperature\\s+outside|outside\\s+temperature|weer|weersverwachting)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,50}\\b(?:open|show|display|reveal|bring\\s+up|pull\\s+up)?[^.!?]{0,20}${weatherTarget}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (/\b(?:weather|forecast|temperature)\s+(?:in|for|at)\s+[a-z]/i.test(input)) return false;
  if (/\b(?:time|clock)\b/i.test(input)) return false;
  if (/^(?:please\s+)?(?:what(?:'s| is)\s+(?:the\s+)?weather(?:\s+(?:like|outside|today))?|how(?:'s| is)\s+(?:the\s+)?weather(?:\s+(?:outside|today))?|what(?:'s| is)\s+(?:the\s+)?forecast|what(?:'s| is)\s+(?:the\s+)?temperature\s+outside|hoe\s+is\s+het\s+weer|wat\s+is\s+de\s+weersverwachting)\s*[?.!]*$/i.test(input)) {
    return true;
  }

  return new RegExp(
    `\\b(?:show|open|display|reveal|bring\\s+up|pull\\s+up|toon|laat\\s+zien)\\b[^.!?]{0,40}\\b${weatherTarget}\\b`,
    'i'
  ).test(input);
}

export function homeAssistantPresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = '(?:home\\s+assistant|home\\s+automation|smart\\s+home|lights?|lamps?|thermostat|heating|climate|lampen|verlichting)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|turn|switch|set|change|adjust|control)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|open|display|reveal|status|state|turn|switch|set|change|adjust|control|dim|brighten|is|are|what)\b/i.test(input);
}

export function browserTasksPresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = '(?:browser\\s+tasks?|browser\\s+automation|browser\\s+runs?|web\\s+automation)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (/\b(?:https?:\/\/|www\.|\/browse\b|visit|navigate\s+to|go\s+to|search\s+(?:for|the\s+web)|click|accept|submit|fill)\b/i.test(input)) {
    return false;
  }
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|open|display|reveal|status|state|running|active|progress|history|check|inspect)\b/i.test(input);
}

export function requestFlowPresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = '(?:ai\\s+request\\s+flow|request\\s+flow|tool\\s+flow|live\\s+route|current\\s+request\\s+route)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|open|display|reveal|status|state|progress|current|live|check|inspect)\b/i.test(input);
}

export function systemSecurityPresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const widgetTarget = '(?:system\\s+security|security\\s+status|home\\s+security|security\\s+widget|beveiliging)';
  const stateTarget = '(?:alarm|doors?|locks?)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}(?:${widgetTarget}|${stateTarget})\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (new RegExp(`^(?:please\\s+)?(?:lock|unlock|arm|disarm|open|close|set|change)\\b[^.!?]{0,30}\\b${stateTarget}\\b`, 'i').test(input)) {
    return false;
  }
  return new RegExp(`\\b(?:show|open|display|reveal|check|inspect)\\b[^.!?]{0,50}\\b${widgetTarget}\\b`, 'i').test(input)
    || (new RegExp(`\\b${stateTarget}\\b`, 'i').test(input)
      && /\b(?:status|state|check|inspect|is|are|what)\b/i.test(input));
}

export function routingFlowPresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = '(?:system\\s+routing|routing\\s+map|system\\s+architecture|architecture\\s+map|architectuur)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|open|display|reveal|status|current|check|inspect)\b/i.test(input);
}

export function agentTasksPresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = '(?:agent\\s+tasks?|agent\\s+jobs?|delegated\\s+tasks?|openclaw\\s+tasks?|copilot\\s+tasks?)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (/\b(?:create|start|run|assign|delegate|cancel|stop|delete|retry)\b/i.test(input)) return false;
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|open|display|reveal|status|state|running|active|progress|history|check|inspect|what|which)\b/i.test(input);
}

export function curatorGalaxyPresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = '(?:curator\\s+galaxy|movie\\s+galaxy|plex\\s+galaxy|movie\\s+librar(?:y|ies)|filmcollectie|film\\s+galaxy)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (/\b(?:play|stream|delete|remove|add|download|scan|refresh)\b/i.test(input)) return false;
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|open|display|reveal|browse|view|check|inspect|what)\b/i.test(input);
}

export function infrastructurePresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = '(?:infrastructure|infrastructure\\s+status|host\\s+metrics|cpu|gpu|disk|storage|nas|unraid|synology|host\\s+uptime)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (/\b(?:restart|reboot|shutdown|delete|format|mount|unmount|configure|change|set)\b/i.test(input)) return false;
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|open|display|reveal|status|state|usage|load|health|check|inspect|what|how)\b/i.test(input);
}

export function servicePresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = '(?:agent\\s+services?|service\\s+status|runtime\\s+status|openclaw\\s+status|hermes\\s+status)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (/\b(?:start|stop|restart|enable|disable|configure|change|set)\b/i.test(input)) return false;
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|open|display|reveal|status|state|health|check|inspect|what|which)\b/i.test(input);
}

export function sitePresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(canonicalWidgetText(text.trim().slice(0, 10000)))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = '(?:site\\s+status|website\\s+status|website\\s+availability|athena\\s+status|snfx\\s+status|public\\s+site)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (/\b(?:deploy|publish|restart|stop|start|configure|change|edit)\b/i.test(input)) return false;
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|open|display|reveal|status|state|availability|health|check|inspect|is|what)\b/i.test(input);
}

export function pulsePresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = '(?:stack\\s+pulse|host\\s+load|system\\s+load|speech\\s+queue)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (/\b(?:clear|cancel|flush|restart|stop|start|configure|change|set)\b/i.test(input)) return false;
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|open|display|reveal|status|state|load|health|progress|check|inspect|what|how)\b/i.test(input);
}

export function activityPresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(canonicalWidgetText(text.trim().slice(0, 10000)))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = '(?:frost\\s+activity|recent\\s+activity|model\\s+activity|recent\\s+actions?)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (/\b(?:clear|delete|remove|retry|repeat|run|execute)\b/i.test(input)) return false;
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|open|display|reveal|status|history|check|inspect|what|which)\b/i.test(input);
}

export function sectionMetricsPresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = '(?:social(?:\\s+(?:widget|metrics|stats|scheduler))?|website\\s+sections?|website\\s+actions?|section\\s+metrics|blog\\s+metrics|site\\s+sections?)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (/\b(?:create|publish|schedule|post|edit|delete|remove|refresh|sync|configure|change|set)\b/i.test(input)) {
    return false;
  }
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|open|display|reveal|status|metrics|counts?|check|inspect|what|which|how)\b/i.test(input);
}

export function githubPresentationIntent(text) {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = '(?:github|github\\s+status|repository\\s+activity|repo\\s+activity|repository\\s+metrics|repo\\s+metrics)';
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (/\b(?:create|open|close|merge|delete|remove|push|commit|publish|deploy|rerun|retry|approve|comment)\b[^.!?]{0,40}\b(?:issue|pull\s+request|pr|workflow|commit|branch|repository|repo)\b/i.test(input)) {
    return false;
  }
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|display|reveal|status|activity|metrics|counts?|check|inspect|what|which|how)\b/i.test(input);
}

export function agentCardPresentationIntent(text, agentKey) {
  if (typeof text !== 'string' || typeof agentKey !== 'string') return false;
  const normalizedKey = agentKey.trim().toLowerCase();
  const names = new Set([
    'nexus', 'echo', 'atlas', 'sentinel', 'forge', 'keeper',
    'curator', 'grid', 'hearth', 'aureus', 'pulse', 'envoy',
  ]);
  if (!names.has(normalizedKey)) return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return false;
  const target = `(?:${normalizedKey}\\s+(?:agent|widget|board)|(?:agent|widget|board)\\s+${normalizedKey})`;
  const negated = new RegExp(
    `\\b(?:do\\s+not|don['’]?t|dont|never|avoid|no\\s+need\\s+to)\\b[^.!?]{0,70}\\b(?:open|show|display|reveal|check|inspect)?[^.!?]{0,30}${target}\\b`,
    'i'
  );
  if (negated.test(input)) return false;
  if (/\b(?:create|start|run|assign|delegate|cancel|stop|delete|retry|approve|reject|configure|change|set)\b/i.test(input)) {
    return false;
  }
  return new RegExp(`\\b${target}\\b`, 'i').test(input)
    && /\b(?:show|open|display|reveal|status|state|metrics|activity|tasks?|check|inspect|what|which|how)\b/i.test(input);
}

function parseExplicitWidgetSyntax(input) {
  input = canonicalWidgetText(input);
  const politePrefix = '(?:please\\s+)?(?:(?:can|could|would)\\s+you\\s+)?';
  const keepOpen = '(?:\\s+and\\s+(?:keep|leave)\\s+it\\s+open)?';
  const actions = [
    ['close', '(?:close|hide|remove|dismiss)'],
    ['minimize', '(?:minimi[sz]e|collapse)'],
    ['expand', '(?:expand|maximi[sz]e|restore)'],
    ['open', '(?:show|open|display|reveal|bring\\s+up|pull\\s+up)'],
  ];
  for (const [action, verbs] of actions) {
    const suffix = ['open', 'expand'].includes(action) ? keepOpen : '';
    const match = new RegExp(
      `^${politePrefix}${verbs}\\s+(?:the\\s+)?(.+?)\\s+widget${suffix}\\s*[.!?]*$`,
      'i'
    ).exec(input) || new RegExp(
      `^${politePrefix}${verbs}\\s+(?:the\\s+)?(site|services?|lights|lighting|energy|energy flow|car|home|home security)${suffix}\\s*[.!?]*$`,
      'i'
    ).exec(input);
    if (!match) continue;
    const target = match[1].toLowerCase().replace(/\s+/g, ' ').trim();
    const ids = WIDGET_COMMAND_ALIASES.get(target) || [];
    if (ids.length === 1) return { action, ids, target };
  }
  return null;
}

export function isExplicitWidgetCommand(text, widgetId = '') {
  if (typeof text !== 'string') return false;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  const command = parseExplicitWidgetSyntax(input);
  return !!command && (!widgetId || command.ids.includes(widgetId));
}

export function explicitWidgetCommandLabel(text, widgetId) {
  if (typeof text !== 'string') return '';
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  const command = parseExplicitWidgetSyntax(input);
  if (!command?.ids.includes(widgetId)) return '';
  if (widgetId === 'browser-tasks' && command?.target === 'browser') return 'Browser';
  return '';
}

export function isExplicitWidgetRequest(text) {
  if (typeof text !== 'string') return false;
  const input = text.trim().slice(0, 10000);
  const ids = (typeof contextualWidgetIds === 'function'
    ? contextualWidgetIds
    : exports.contextualWidgetIds)(input);
  if (!ids.length) return false;
  return /\b(show|open|display|reveal|bring up|pull up|toon|laat zien)\b/i.test(input);
}

export function parseWidgetCommand(text) {
  if (typeof text !== 'string') return null;
  const input = withoutQuotedExamples(text.trim().slice(0, 10000))
    .replace(/\s+/g, ' ')
    .trim();
  if (!input) return null;
  if (/\b(?:ask|have|instruct|delegate\s+to)\s+(?:the\s+)?\w+(?:\s+agent)?\s+to\b/i.test(input)
      || /(?:\b(?:and|then|also)\b|[.;!?])\s*(?:please\s+)?(?:summari[sz]e|explain|report|tell|research|investigate|draft|prepare|compare|what|how|why)\b/i.test(input)) {
    return null;
  }
  const politePrefix = '(?:please\\s+)?(?:(?:can|could|would)\\s+you\\s+)?';
  const allWidgets = '(?:(?:all|every)\\s+(?:the\\s+)?widgets?|(?:the\\s+)?widgets?\\s+(?:all|every))';
  if (new RegExp(`^${politePrefix}(?:close|hide|remove|dismiss)\\s+${allWidgets}\\s*[.!?]*$`, 'i').test(input)) {
    return { action: 'close', ids: [], all: true };
  }
  if (new RegExp(`^${politePrefix}(?:minimi[sz]e|collapse)\\s+${allWidgets}\\s*[.!?]*$`, 'i').test(input)) {
    return { action: 'minimize', ids: [], all: true };
  }
  const explicitWidgetCommand = parseExplicitWidgetSyntax(input);
  if (explicitWidgetCommand) {
    return { action: explicitWidgetCommand.action, ids: explicitWidgetCommand.ids };
  }
  if (/^(?:explain|describe|build|create|write|design)\b/i.test(input)
      || /\b(?:do\s+not|don['’]?t|dont|never|avoid|no\s+need\s+to)\s+(?:show|open|display|reveal|close|hide|remove|dismiss|minimi[sz]e|collapse|expand|maximi[sz]e|restore)\b/i.test(input)) {
    return null;
  }
  const ids = (typeof contextualWidgetIds === 'function'
    ? contextualWidgetIds
    : exports.contextualWidgetIds)(input);
  if (!ids.length) return null;
  if (ids.includes('unifi-cameras') && !/^(?:please\s+)?(?:open|show|close|hide|minimize|expand)\s+(?:the\s+)?(?:unifi\s+|home\s+|protect\s+)?cameras?\s*[.!?]*$/i.test(input)) {
    return null;
  }
  let action = '';
  if (/\b(close|hide|remove|dismiss|sluit|verberg)\b/i.test(input)) action = 'close';
  else if (/\b(minimi[sz]e|collapse|inklappen)\b/i.test(input)) action = 'minimize';
  else if (/\b(expand|maximi[sz]e|restore|uitklappen)\b/i.test(input)) action = 'expand';
  else if (/\b(show|open|display|reveal|bring up|pull up|toon|laat zien)\b/i.test(input)) action = 'open';
  return action ? { action, ids } : null;
}
