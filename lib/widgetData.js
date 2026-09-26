'use strict';

const os = require('os');
const { getPool } = require('../social/db');

const CACHE_MS = 45_000;
const cache = new Map();

function finite(value) {
  if (value === null || value === undefined || value === '') return null;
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

async function cached(key, load, ttl = CACHE_MS) {
  const now = Date.now();
  const current = cache.get(key);
  if (current && current.expiresAt > now) return current.value;
  const value = await load();
  cache.set(key, { value, expiresAt: now + ttl });
  return value;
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

async function github(env = process.env) {
  return cached('github', async () => {
    const summary = await jsonEndpoint('https://www.githubstatus.com/api/v2/summary.json');
    const repository = String(env.GITHUB_WIDGET_REPOSITORY || 'snfx-johaver/snfx-online').trim();
    const token = String(env.GITHUB_WIDGET_TOKEN || '').trim();
    let repositoryData = null;
    let issuesData = null;
    let workflowsData = null;
    if (repository) {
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
      [repositoryData, issuesData, workflowsData] = await Promise.all([
        request(`/repos/${repository}`),
        request(`/repos/${repository}/issues?state=open&per_page=100`),
        request(`/repos/${repository}/actions/runs?per_page=1`),
      ]);
    }
    const issues = Array.isArray(issuesData) ? issuesData : null;
    return {
      status: summary && summary.status && summary.status.description || null,
      repository: repositoryData && repositoryData.full_name || null,
      openPullRequests: issues ? issues.filter((item) => item && item.pull_request).length : null,
      // GitHub's repository open_issues_count includes pull requests. Only the
      // typed issue listing can truthfully separate them.
      openIssues: issues ? issues.filter((item) => item && !item.pull_request).length : null,
      workflowStatus: workflowsData && Array.isArray(workflowsData.workflow_runs) && workflowsData.workflow_runs[0]
        ? (workflowsData.workflow_runs[0].conclusion || workflowsData.workflow_runs[0].status || null)
        : null,
    };
  }, 120_000);
}

function stateCount(summary, state) {
  const distribution = summary && summary.state_distribution;
  if (!distribution || typeof distribution !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(distribution, state)) return 0;
  return finite(distribution[state]);
}

function firstEntity(result) {
  const items = Array.isArray(result) ? result
    : result && Array.isArray(result.results) ? result.results
    : result && Array.isArray(result.result) ? result.result
      : [];
  return items[0] || null;
}

function entityState(entity) {
  if (!entity || typeof entity !== 'object') return null;
  return entity.state === undefined || entity.state === null ? null : String(entity.state);
}

async function homeAssistant({ servers, listTools, callTool, homeUrl }) {
  return cached('home-assistant', async () => {
    const catalog = await listTools(servers);
    if (!catalog.ok) return {
      status: 'Unavailable',
      url: homeUrl || null,
    };
    const invoke = async (name, args) => {
      const route = catalog.routes[name];
      if (!route) return null;
      const response = await callTool(route, name, args);
      return response.ok ? parseJson(response.text) : null;
    };
    const [
      version,
      lights,
      people,
      alarms,
      media,
      windows,
      livingTemperature,
      energy,
      weather,
      downloads,
      synologyEntities,
      synologyUptime,
    ] = await Promise.all([
      invoke('homeassistant__get_version', {}),
      invoke('homeassistant__domain_summary_tool', { domain: 'light', example_limit: 1 }),
      invoke('homeassistant__domain_summary_tool', { domain: 'person', example_limit: 1 }),
      invoke('homeassistant__domain_summary_tool', { domain: 'alarm_control_panel', example_limit: 2 }),
      invoke('homeassistant__domain_summary_tool', { domain: 'media_player', example_limit: 1 }),
      invoke('homeassistant__search_entities_tool', { query: 'window', limit: 100 }),
      invoke('homeassistant__search_entities_tool', { query: 'living room temperature', limit: 5 }),
      invoke('homeassistant__search_entities_tool', { query: 'total power', limit: 10 }),
      invoke('homeassistant__list_entities', { domain: 'weather', limit: 5 }),
      invoke('homeassistant__search_entities_tool', { query: 'download speed', limit: 10 }),
      invoke('homeassistant__search_entities_tool', { query: 'synology', limit: 100 }),
      invoke('homeassistant__search_entities_tool', { query: 'HN-NAS uptime', limit: 5 }),
    ]);

    const windowItems = windows && Array.isArray(windows.results) ? windows.results : [];
    const openWindows = windowItems.filter((entity) => ['on', 'open'].includes(String(entity.state || '').toLowerCase())).length;
    const temperatureState = entityState(firstEntity(livingTemperature));
    const energyState = entityState(firstEntity(energy));
    const weatherState = entityState(firstEntity(weather));
    const downloadState = entityState(firstEntity(downloads));
    const alarmStates = alarms && alarms.state_distribution;
    const armed = Object.entries(alarmStates || {})
      .filter(([state]) => state.startsWith('armed_'))
      .reduce((sum, [, count]) => sum + (finite(count) || 0), 0);
    const synologyItems = synologyEntities && Array.isArray(synologyEntities.results)
      ? synologyEntities.results : [];
    const findSynology = (predicate) => synologyItems.find((entity) => predicate(
      String(entity && entity.entity_id || '').toLowerCase(),
      String(entity && entity.friendly_name || '').toLowerCase()
    ));
    const synologyCpu = findSynology((id, name) => id.endsWith('cpu_utilization_total') || name.includes('cpu utilization (total)'));
    const synologyMemory = findSynology((id, name) => id.endsWith('memory_usage_real') || name.includes('memory usage (real)'));
    const synologyDisk = findSynology((id, name) => id.endsWith('volume_used') || name.includes('volume used'));
    const boot = firstEntity(synologyUptime);
    const bootTime = Date.parse(entityState(boot) || '');
    const synologyUptimeSeconds = Number.isFinite(bootTime)
      ? Math.max(0, (Date.now() - bootTime) / 1000)
      : null;

    return {
      status: version ? 'Connected' : 'Unavailable',
      livingRoomTemperature: finite(temperatureState),
      lightsOn: stateCount(lights, 'on'),
      windowsOpen: windows ? openWindows : null,
      security: alarmStates ? (armed > 0 ? 'Armed' : 'Disarmed') : null,
      media: media && media.state_distribution ? `${stateCount(media, 'playing')} playing` : null,
      people: people && people.state_distribution ? `${stateCount(people, 'home')} home` : null,
      energyWatts: finite(energyState),
      weather: weatherState,
      downloadsMbps: finite(downloadState),
      adminSafety: 'Read-only widget',
      url: homeUrl || null,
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

async function sectionMetrics(username, dal) {
  const sections = [];
  try {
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
        { label: 'Scheduled', value: counts.scheduled || 0 },
        { label: 'Published', value: counts.published || 0 },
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
    github(options.env),
    homeAssistant(options.homeAssistant),
    sectionMetrics(options.username, options.dal),
  ]);
  const synology = homeAssistantData && homeAssistantData.infrastructure && homeAssistantData.infrastructure.synology;
  if (synology) {
    infrastructureData.synology = {
      cpuPercent: synology.cpuPercent,
      memoryPercent: synology.memoryPercent,
      diskPercent: synology.diskPercent,
      uptimeSeconds: synology.uptimeSeconds,
    };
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
  percent,
};
