'use strict';

const os = require('os');
const crypto = require('crypto');
const { getPool } = require('../social/db');
const { normalizeHttpUrl } = require('./widgetCatalog');
const { validateHomeAssistantWidgetConfig, configuredEntityIds } = require('./homeAssistantWidgetConfig');

const CACHE_MS = 45_000;
const cache = new Map();

function finite(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function percent(value) {
  const number = finite(value);
  return number === null ? null : Math.max(0, Math.min(100, number));
}

function parseJson(text) {
  try {
    return JSON.parse(String(text || ''));
  } catch {
    return null;
  }
}

function parseJsonObjectStream(text) {
  const input = String(text || '');
  const values = [];
  let start = -1;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === '{') {
      if (depth === 0) start = index;
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth < 0) return null;
      if (depth === 0 && start >= 0) {
        try {
          values.push(JSON.parse(input.slice(start, index + 1)));
        } catch {
          return null;
        }
        start = -1;
      }
    } else if (depth === 0 && !/\s/.test(char)) {
      return null;
    }
  }
  return depth === 0 && !quoted && values.length ? values : null;
}

async function cached(key, load, ttl = CACHE_MS) {
  const now = Date.now();
  const current = cache.get(key);
  if (current && current.expiresAt > now) return structuredClone(current.value);
  const value = await load();
  cache.set(key, { value, expiresAt: now + ttl });
  return structuredClone(value);
}

function cpuSnapshot() {
  return os.cpus().map((cpu) => ({ ...cpu.times }));
}

async function cpuPercent() {
  if (process.platform !== 'linux') return null;
  const before = cpuSnapshot();
  await new Promise((resolve) => setTimeout(resolve, 180));
  const after = cpuSnapshot();
  let idle = 0;
  let total = 0;
  for (let index = 0; index < Math.min(before.length, after.length); index += 1) {
    const first = before[index];
    const last = after[index];
    const keys = Object.keys(last);
    const deltaTotal = keys.reduce((sum, key) => sum + Math.max(0, last[key] - first[key]), 0);
    total += deltaTotal;
    idle += Math.max(0, last.idle - first.idle);
  }
  return total > 0 ? percent(((total - idle) / total) * 100) : null;
}

async function jsonEndpoint(url, token) {
  if (!url) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(url, {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const text = await response.text();
    if (text.length > 256 * 1024) return null;
    return parseJson(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function infrastructure(_dataDir, env = process.env) {
  const [cpu, unraidExternal, synologyExternal] = await Promise.all([
    cpuPercent(),
    jsonEndpoint(env.UNRAID_METRICS_URL, env.UNRAID_METRICS_TOKEN),
    jsonEndpoint(env.SYNOLOGY_METRICS_URL, env.SYNOLOGY_METRICS_TOKEN),
  ]);

  return {
    unraid: {
      cpuPercent: cpu,
      gpuPercent: percent(unraidExternal && unraidExternal.gpuPercent),
      gpuMemoryPercent: percent(unraidExternal && unraidExternal.gpuMemoryPercent),
      // /app/data may live on an Unraid cache pool rather than the array. Its
      // statfs value is therefore not labelled as whole-NAS disk usage.
      diskPercent: percent(unraidExternal && unraidExternal.diskPercent),
      uptimeSeconds: process.platform === 'linux' ? finite(os.uptime()) : null,
    },
    synology: {
      cpuPercent: percent(synologyExternal && synologyExternal.cpuPercent),
      memoryPercent: percent(synologyExternal && synologyExternal.memoryPercent),
      diskPercent: percent(synologyExternal && synologyExternal.diskPercent),
      uptimeSeconds: finite(synologyExternal && synologyExternal.uptimeSeconds),
    },
  };
}

async function github(env = process.env, settings = {}) {
  const repository = String(settings.repository || env.GITHUB_WIDGET_REPOSITORY || '').trim();
  const token = String(settings.token || env.GITHUB_WIDGET_TOKEN || '').trim();
  const tokenFingerprint = token
    ? crypto.createHash('sha256').update(token).digest('hex')
    : '';
  return cached(JSON.stringify(['github', repository, tokenFingerprint]), async () => {
    const summary = await jsonEndpoint('https://www.githubstatus.com/api/v2/summary.json');
    let repositoryData = null;
    let issuesData = null;
    let pullsData = null;
    let workflowsData = null;
    let viewerData = null;
    if (repository && token) {
      const headers = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'snfx-online-widget',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      };
      const request = async (pathname) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3500);
        try {
          const response = await fetch(`https://api.github.com${pathname}`, { headers, signal: controller.signal });
          if (!response.ok) return null;
          return await response.json();
        } catch {
          return null;
        } finally {
          clearTimeout(timer);
        }
      };
      const graphql = async (query) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const response = await fetch('https://api.github.com/graphql', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ query }),
            signal: controller.signal,
          });
          if (!response.ok) return null;
          const result = await response.json();
          return result && !result.errors ? result.data : null;
        } catch {
          return null;
        } finally {
          clearTimeout(timer);
        }
      };
      [repositoryData, issuesData, pullsData, workflowsData, viewerData] = await Promise.all([
        request(`/repos/${repository}`),
        request(`/search/issues?q=${encodeURIComponent(`repo:${repository} is:issue is:open`)}&per_page=1`),
        request(`/search/issues?q=${encodeURIComponent(`repo:${repository} is:pr is:open`)}&per_page=1`),
        request(`/repos/${repository}/actions/runs?per_page=1`),
        graphql(`query FrostGithubWidget {
          viewer {
            login
            url
            followers { totalCount }
            following { totalCount }
            repositories(
              first: 100
              ownerAffiliations: [OWNER]
              orderBy: { field: UPDATED_AT, direction: DESC }
            ) {
              nodes {
                name
                nameWithOwner
                url
                stargazerCount
                issues(states: OPEN) { totalCount }
                pullRequests(states: OPEN) { totalCount }
              }
            }
          }
        }`),
      ]);
    }
    const count = (result) => result && result.incomplete_results === false
      ? finite(result.total_count) : null;
    const viewer = viewerData && viewerData.viewer;
    const repositories = viewer && viewer.repositories && Array.isArray(viewer.repositories.nodes)
      ? viewer.repositories.nodes.map((item) => ({
        name: item && typeof item.name === 'string' ? item.name : null,
        fullName: item && typeof item.nameWithOwner === 'string' ? item.nameWithOwner : null,
        url: item && typeof item.url === 'string' ? item.url : null,
        openIssues: finite(item && item.issues && item.issues.totalCount),
        openPullRequests: finite(item && item.pullRequests && item.pullRequests.totalCount),
        stars: finite(item && item.stargazerCount),
      })).filter((item) => item.name && item.fullName && item.url)
      : null;
    return {
      status: summary && summary.status && summary.status.description || null,
      repository: repositoryData && repositoryData.full_name || null,
      openPullRequests: count(pullsData),
      openIssues: count(issuesData),
      workflowStatus: workflowsData && Array.isArray(workflowsData.workflow_runs) && workflowsData.workflow_runs[0]
        ? (workflowsData.workflow_runs[0].conclusion || workflowsData.workflow_runs[0].status || null)
        : null,
      profile: viewer ? {
        login: typeof viewer.login === 'string' ? viewer.login : null,
        url: typeof viewer.url === 'string' ? viewer.url : null,
        followers: finite(viewer.followers && viewer.followers.totalCount),
        following: finite(viewer.following && viewer.following.totalCount),
      } : null,
      repositories,
    };
  }, 120_000);
}

function stateCount(summary, state) {
  const distribution = summary && summary.state_distribution;
  if (!distribution || typeof distribution !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(distribution, state)) return 0;
  return finite(distribution[state]);
}

function stateCountPartial(summary) {
  const distribution = summary && summary.state_distribution;
  if (!distribution || typeof distribution !== 'object') return null;
  return (finite(distribution.unknown) || 0) > 0 ||
    (finite(distribution.unavailable) || 0) > 0;
}

function entityList(result) {
  return Array.isArray(result) ? result
    : result && result.data && typeof result.data === 'object' ? entityList(result.data)
    : result && Array.isArray(result.results) ? result.results
    : result && Array.isArray(result.entities) ? result.entities
    : result && Array.isArray(result.result) ? result.result
    : result && result.states && typeof result.states === 'object' ? Object.values(result.states)
    : null;
}

function firstEntity(result) {
  const items = entityList(result);
  return items && items[0] || null;
}

function entityState(entity) {
  if (!entity || typeof entity !== 'object') return null;
  return entity.state === undefined || entity.state === null ? null : String(entity.state);
}

function sensorValue(result, units, expectedEntityId) {
  const items = entityList(result) || [];
  const entity = expectedEntityId
    ? items.find((item) => String(item && item.entity_id || '').toLowerCase() === expectedEntityId)
    : items[0];
  const value = finite(entityState(entity));
  const unit = entity && (entity.unit || entity.unit_of_measurement ||
    entity.attributes && entity.attributes.unit_of_measurement);
  const convert = Object.prototype.hasOwnProperty.call(units, unit) ? units[unit] : null;
  return value !== null && typeof convert === 'function' ? convert(value) : null;
}

function catalogTool(catalog, names) {
  const descriptors = new Map((catalog.tools || [])
    .filter(tool => tool && typeof tool.name === 'string')
    .map(tool => [tool.name, tool]));
  for (const name of names) {
    if (!catalog.routes[name]) continue;
    const descriptor = descriptors.get(name);
    if (descriptor && descriptor.annotations && descriptor.annotations.readOnlyHint === false) continue;
    return descriptor || { name };
  }
  return null;
}

function toolProperties(tool) {
  const schema = tool && tool.inputSchema;
  return schema && schema.properties && typeof schema.properties === 'object'
    ? schema.properties : null;
}

function supportedArgs(tool, values, required = []) {
  const properties = toolProperties(tool);
  if (properties && required.some(name => !Object.prototype.hasOwnProperty.call(properties, name))) {
    return null;
  }
  return Object.fromEntries(Object.entries(values)
    .filter(([name, value]) => value !== undefined &&
      (!properties || Object.prototype.hasOwnProperty.call(properties, name))));
}

function searchArgs(tool, query, limit) {
  if (!tool) return null;
  if (tool.name === 'ha_search') {
    return supportedArgs(tool, {
      query,
      limit,
      result_fields: ['entity_id', 'friendly_name', 'state'],
    }, ['query']);
  }
  return supportedArgs(tool, { query, limit }, ['query']);
}

function listArgs(tool, domain, limit) {
  if (!tool) return null;
  if (tool.name === 'ha_search') {
    return supportedArgs(tool, {
      domain_filter: domain,
      limit,
      result_fields: ['entity_id', 'friendly_name', 'state'],
    }, ['domain_filter']);
  }
  return supportedArgs(tool, { domain, limit }, ['domain']);
}

function stateArgs(tool, entityIds) {
  if (!tool || !entityIds.length) return null;
  return supportedArgs(tool, {
    entity_id: entityIds,
    fields: ['entity_id', 'state', 'attributes', 'last_changed', 'last_updated'],
  }, ['entity_id']);
}

async function homeAssistant({ servers, listTools, callTool, homeUrl, mcpToken, mapping = {}, onError = () => {} }) {
  const config = validateHomeAssistantWidgetConfig(mapping);
  if (!configuredEntityIds(config).length && !config.infrastructureQuery) {
    return { status: 'Not configured', url: normalizeHttpUrl(homeUrl) || null };
  }
  const tokenFingerprint = mcpToken
    ? crypto.createHash('sha256').update(mcpToken).digest('hex')
    : '';
  return cached(JSON.stringify(['home-assistant', servers, homeUrl, tokenFingerprint, config]), async () => {
    const mcpOptions = { timeoutMs: 4000, bearerToken: mcpToken || '' };
    const catalog = await listTools(servers, mcpOptions);
    if (!catalog.ok) {
      onError('Home Assistant widget tool catalog unavailable', {
        reason: String(catalog.reason || 'empty_catalog'),
      });
      return {
        status: 'Unavailable',
        url: normalizeHttpUrl(homeUrl) || null,
      };
    }
    const searchTool = catalogTool(catalog, ['ha_search', 'homeassistant__search_entities_tool']);
    const listTool = catalogTool(catalog, ['ha_search', 'homeassistant__list_entities']);
    const stateTool = catalogTool(catalog, ['ha_get_state']);
    const versionTool = catalogTool(catalog, ['homeassistant__get_version']);
    const summaryTool = catalogTool(catalog, ['homeassistant__domain_summary_tool']);
    const supportedTools = [searchTool, listTool, stateTool, versionTool, summaryTool].filter(Boolean);
    if (!supportedTools.length) {
      onError('Home Assistant widget catalog has no supported read-only tools', {
        catalogToolCount: Array.isArray(catalog.tools) ? catalog.tools.length : Object.keys(catalog.routes || {}).length,
      });
    }
    let successfulCalls = 0;
    const invoke = async (tool, args) => {
      if (!tool || !args) return null;
      const route = catalog.routes[tool.name];
      const response = await callTool(route, tool.name, args, mcpOptions);
      if (!response.ok) {
        onError('Home Assistant widget tool call failed', {
          tool: tool.name,
          reason: String(response.reason || 'tool_error'),
        });
        return null;
      }
      const parsed = parseJson(response.text);
      if (parsed !== null) {
        successfulCalls += 1;
        return parsed;
      }
      const text = String(response.text || '').trim();
      if (tool.name === 'homeassistant__list_entities') {
        const stream = parseJsonObjectStream(text);
        if (stream) successfulCalls += 1;
        else onError('Home Assistant widget tool returned malformed data', { tool: tool.name });
        return stream;
      }
      if (tool.name === 'homeassistant__get_version' && /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/.test(text)) {
        successfulCalls += 1;
        return text;
      }
      onError('Home Assistant widget tool returned malformed data', { tool: tool.name });
      return null;
    };
    const mappedSearch = entity => entity ? invoke(searchTool, searchArgs(searchTool, entity, 10)) : null;
    const [
      version,
      lights,
      people,
      alarms,
      media,
      windows,
      windowEntities,
      livingTemperature,
      energy,
      weather,
      downloads,
      synologyEntities,
      synologyUptime,
    ] = await Promise.all([
      invoke(versionTool, supportedArgs(versionTool, {})),
      invoke(summaryTool, supportedArgs(summaryTool, { domain: 'light', example_limit: 1 }, ['domain'])),
      invoke(summaryTool, supportedArgs(summaryTool, { domain: 'person', example_limit: 1 }, ['domain'])),
      invoke(summaryTool, supportedArgs(summaryTool, { domain: 'alarm_control_panel', example_limit: 2 }, ['domain'])),
      invoke(summaryTool, supportedArgs(summaryTool, { domain: 'media_player', example_limit: 1 }, ['domain'])),
      invoke(searchTool, searchArgs(searchTool, 'window', 100)),
      invoke(listTool, listArgs(listTool, 'binary_sensor', 1000)),
      mappedSearch(config.temperatureEntity),
      mappedSearch(config.energyEntity),
      invoke(listTool, listArgs(listTool, 'weather', 5)),
      mappedSearch(config.downloadsEntity),
      config.infrastructureQuery ? invoke(searchTool, searchArgs(searchTool, config.infrastructureQuery, 100)) : null,
      mappedSearch(config.infrastructureUptimeEntity),
    ]);

    const listedBinarySensors = entityList(windowEntities);
    const searchedWindows = entityList(windows);
    const windowItems = listedBinarySensors
      ? listedBinarySensors.filter((entity) => {
        const id = String(entity && entity.entity_id || '').toLowerCase();
        const name = String(entity && (entity.friendly_name || entity.name) || '').toLowerCase();
        return !id.startsWith('binary_sensor.all_windows') &&
          (id.includes('window') || name.includes('window'));
      })
      : searchedWindows;
    const windowListComplete = listedBinarySensors
      ? listedBinarySensors.length < 1000
      : searchedWindows && searchedWindows.length < 100;
    const openWindows = windowItems && windowListComplete && windowItems.every((entity) =>
      entity && ['on', 'off', 'open', 'closed'].includes(String(entity.state || '').toLowerCase()))
      ? windowItems.filter((entity) => ['on', 'open'].includes(String(entity.state).toLowerCase())).length
      : null;
    const weatherState = entityState(firstEntity(weather));
    const alarmStates = alarms && alarms.state_distribution;
    const armed = Object.entries(alarmStates || {})
      .filter(([state]) => state.startsWith('armed_'))
      .reduce((sum, [, count]) => sum + (finite(count) || 0), 0);
    const alarmEntries = Object.entries(alarmStates || {}).filter(([, count]) => finite(count) > 0);
    const security = alarmEntries.some(([state]) => state === 'triggered') ? 'Triggered'
      : alarmEntries.some(([state]) => !state.startsWith('armed_') && state !== 'disarmed') ? null
        : armed > 0 ? 'Armed'
          : alarmEntries.some(([state]) => state === 'disarmed') ? 'Disarmed' : null;
    const discoveredSynologyItems = [
      ...(entityList(synologyEntities) || []),
      ...(entityList(synologyUptime) || []),
    ];
    const discoveredSynologyIds = [...new Set(discoveredSynologyItems
      .map(entity => String(entity && entity.entity_id || ''))
      .filter(Boolean))];
    const synologyStates = await invoke(stateTool, stateArgs(stateTool, discoveredSynologyIds));
    const stateById = new Map((entityList(synologyStates) || [])
      .map(entity => [String(entity && entity.entity_id || ''), entity]));
    const synologyItems = discoveredSynologyItems.map(entity => ({
      ...entity,
      ...(stateById.get(String(entity && entity.entity_id || '')) || {}),
    }));
    const findSynology = (predicate) => synologyItems.find((entity) => predicate(
      String(entity && entity.entity_id || '').toLowerCase(),
      String(entity && entity.friendly_name || '').toLowerCase()
    ));
    const synologyCpu = findSynology((id, name) => id.endsWith('cpu_utilization_total') || name.includes('cpu utilization (total)'));
    const synologyMemory = findSynology((id, name) => id.endsWith('memory_usage_real') || name.includes('memory usage (real)'));
    const synologyDisk = findSynology((id, name) => id.endsWith('volume_used') || name.includes('volume used'));
    const boot = synologyItems.find(entity => entity.entity_id === config.infrastructureUptimeEntity);
    const bootTime = Date.parse(entityState(boot) || '');
    const synologyUptimeSeconds = Number.isFinite(bootTime)
      ? Math.max(0, (Date.now() - bootTime) / 1000)
      : null;

    return {
      status: version || successfulCalls > 0 ? 'Connected' : 'Unavailable',
      livingRoomTemperature: sensorValue(livingTemperature, { '°C': value => value, '°F': value => (value - 32) * 5 / 9 }, config.temperatureEntity),
      lightsOn: stateCount(lights, 'on'),
      windowsOpen: openWindows,
      security,
      media: stateCount(media, 'playing') !== null ? `${stateCount(media, 'playing')} playing` : null,
      people: stateCount(people, 'home') !== null ? `${stateCount(people, 'home')} home` : null,
      energyWatts: sensorValue(energy, { W: value => value, kW: value => value * 1000 },
        config.energyEntity),
      weather: weatherState,
      downloadsMbps: sensorValue(downloads, { Mbps: value => value, 'Mbit/s': value => value, 'MB/s': value => value * 8 },
        config.downloadsEntity),
      partial: {
        lights: stateCountPartial(lights),
        people: stateCountPartial(people),
        media: stateCountPartial(media),
        windows: windowItems ? !windowListComplete : null,
      },
      adminSafety: 'Read-only widget',
      url: normalizeHttpUrl(homeUrl) || null,
      infrastructure: {
        synology: {
          cpuPercent: percent(entityState(synologyCpu)),
          memoryPercent: percent(entityState(synologyMemory)),
          diskPercent: percent(entityState(synologyDisk)),
          uptimeSeconds: finite(synologyUptimeSeconds),
        },
      },
    };
  });
}

async function sectionMetrics(username, dal, includeSocial = true) {
  const sections = [];
  if (includeSocial) try {
    const db = getPool();
    const result = await db.query(
      `SELECT p.status, COUNT(*)::int AS count
         FROM social_posts p
         JOIN social_users u ON u.id = p.user_id
        WHERE u.session_username = $1
        GROUP BY p.status`,
      [username]
    );
    const counts = Object.fromEntries(result.rows.map((row) => [row.status, finite(row.count) || 0]));
    sections.push({
      id: 'social',
      title: 'Social Scheduler',
      href: '/#social',
      metrics: [
        { label: 'Published', value: counts.published || 0 },
        { label: 'Scheduled', value: counts.scheduled || 0 },
        { label: 'Failed', value: counts.failed || 0 },
      ],
    });
  } catch {
    sections.push({
      id: 'social',
      title: 'Social Scheduler',
      href: '/#social',
      unavailable: true,
      metrics: [],
    });
  }

  try {
    const posts = await dal.posts.list();
    sections.push({
      id: 'blog',
      title: 'Blog',
      href: '/#blog',
      metrics: [
        { label: 'Published', value: posts.filter((post) => post.published).length },
        { label: 'Drafts', value: posts.filter((post) => !post.published).length },
        { label: 'Total', value: posts.length },
      ],
    });
  } catch {
    sections.push({
      id: 'blog',
      title: 'Blog',
      href: '/#blog',
      unavailable: true,
      metrics: [],
    });
  }
  return sections;
}

async function buildWidgetData(options) {
  const [infrastructureData, githubData, homeAssistantData, sections] = await Promise.all([
    infrastructure(options.dataDir, options.env),
    github(options.env, options.github),
    options.includeHomeAutomation === false
      ? { status: 'Disabled', connected: false, summary: 'Home Automation is disabled.' }
      : homeAssistant(options.homeAssistant),
    sectionMetrics(options.username, options.dal, options.includeSocial !== false),
  ]);
  const synology = homeAssistantData && homeAssistantData.infrastructure && homeAssistantData.infrastructure.synology;
  if (synology) {
    for (const key of Object.keys(infrastructureData.synology)) {
      if (synology[key] !== null && synology[key] !== undefined) {
        infrastructureData.synology[key] = synology[key];
      }
    }
  }
  if (homeAssistantData && Object.prototype.hasOwnProperty.call(homeAssistantData, 'infrastructure')) {
    delete homeAssistantData.infrastructure;
  }
  return {
    infrastructure: infrastructureData,
    github: githubData,
    homeAssistant: homeAssistantData,
    sections,
    checkedAt: new Date().toISOString(),
  };
}

module.exports = {
  buildWidgetData,
  finite,
  homeAssistant,
  parseJson,
  parseJsonObjectStream,
  percent,
};
