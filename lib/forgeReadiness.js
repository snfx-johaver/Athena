'use strict';

const { projectStatus } = require('./openclawCopilotAuth');
const { verifiedEffectiveTools } = require('./openclawAgent');

const PREVIEW_SESSION_LIMIT = 25;
const PREVIEW_PAGE_LIMIT = 3;

function tile(state, label, detail) {
  return { state, label, detail };
}

async function forgeToolPreview(connection, onError) {
  const unavailable = detail => tile('unverified', 'Unverified', detail);
  if (!['sessions.list', 'tools.effective'].every(method => connection.methods.includes(method))) {
    return unavailable('Tool preview API unavailable');
  }
  try {
    const sessions = [];
    const keys = new Set();
    let offset = 0;
    let total;
    for (let pageNumber = 0; pageNumber < PREVIEW_PAGE_LIMIT; pageNumber++) {
      const page = await connection.request('sessions.list', {
        agentId: 'forge', archived: false, limit: PREVIEW_SESSION_LIMIT, offset,
      }, 5000);
      if (!Array.isArray(page?.sessions) || page.count !== page.sessions.length
          || !Number.isSafeInteger(page.totalCount) || page.totalCount < offset + page.count
          || total !== undefined && total !== page.totalCount
          || page.count > PREVIEW_SESSION_LIMIT || typeof page.hasMore !== 'boolean'
          || page.hasMore && (!page.count || page.nextOffset !== offset + page.count
            || offset + page.count >= page.totalCount)
          || !page.hasMore && (offset + page.count !== page.totalCount
            || page.nextOffset !== undefined && page.nextOffset !== null)) {
        throw new Error('Invalid session page');
      }
      total = page.totalCount;
      if (total > PREVIEW_SESSION_LIMIT) return unavailable('Too many visible sessions to preview');
      for (const session of page.sessions) {
        if (typeof session?.key !== 'string' || !session.key.startsWith('agent:forge:')
            || session.key.length > 1024 || /[\u0000-\u001f\u007f]/.test(session.key)
            || session.agentId !== undefined && session.agentId !== 'forge'
            || typeof session.hasActiveRun !== 'boolean'
            || session.activeRunIds !== undefined && (!Array.isArray(session.activeRunIds)
              || session.activeRunIds.some(id => typeof id !== 'string' || !id)
              || (session.activeRunIds.length > 0) !== session.hasActiveRun)
            || keys.has(session.key)) {
          throw new Error('Invalid session identity');
        }
        keys.add(session.key);
        sessions.push(session.key);
      }
      if (!page.hasMore) break;
      offset = page.nextOffset;
    }
    if (sessions.length !== total) return unavailable('Session preview incomplete');
    if (!sessions.length) return unavailable('No visible sessions to preview');
    const previews = await Promise.all(sessions.map(sessionKey => connection.request(
      'tools.effective', { agentId: 'forge', sessionKey }, 5000)));
    const names = new Set();
    let mcpIncomplete = false;
    for (const preview of previews) {
      if (typeof preview?.profile !== 'string' || !preview.profile
          || preview.toolAccess?.checked !== 'live-session'
          || !Array.isArray(preview.toolAccess.profiles)
          || preview.toolAccess.profiles.some(profile => !profile || typeof profile.profile !== 'string'
            || typeof profile.source !== 'string' || typeof profile.active !== 'boolean')
          || !Array.isArray(preview.toolAccess.tools)
          || preview.toolAccess.tools.some(tool => !Array.isArray(tool?.reasons))
          || preview.notices !== undefined && (!Array.isArray(preview.notices)
            || preview.notices.some(notice => typeof notice?.id !== 'string'
              || !['info', 'warning'].includes(notice.severity)))) {
        throw new Error('Invalid tool preview');
      }
      for (const name of verifiedEffectiveTools(preview, 'forge')) names.add(name);
      mcpIncomplete ||= (preview.notices || []).some(notice =>
        ['mcp-not-yet-connected', 'mcp-not-yet-listed', 'mcp-stale-catalog'].includes(notice.id));
    }
    const allNames = [...names].sort();
    const shown = allNames.slice(0, 5);
    const list = shown.length ? shown.join(', ') + (allNames.length > shown.length ? ', ...' : '')
      : 'no tools projected';
    return unavailable(`${sessions.length} session previews: ${list}`
      + (mcpIncomplete ? '; MCP pending' : ''));
  } catch {
    onError({ code: 'forge_tool_preview_unavailable' });
    return unavailable('Tool preview unavailable');
  }
}

async function forgeReadiness({ connect, timeoutMinutes = 10, token = '', repositories = [],
  fetchImpl = fetch, onError = () => {} }) {
  const minutes = Number(timeoutMinutes);
  const health = {
    token: token ? tile('unverified', 'Present', 'Repository access and permissions unverified')
      : tile('failed', 'Not configured', 'No usable Forge token.'),
    tools: tile('unverified', 'Unverified', 'Effective tool boundary unavailable'),
    turn: tile('unverified', 'Unverified', 'Native turn not exercised'),
    timeout: Number.isInteger(minutes) && minutes >= 2 && minutes <= 15
      ? tile('ready', `${minutes} minutes`, 'Saved Quick timeout.')
      : tile('failed', 'Invalid timeout', 'Invalid timeout; choose 2-15 minutes.'),
  };
  if (token) {
    try {
      const request = url => fetchImpl(url, {
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28' },
        redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      const user = await request('https://api.github.com/user');
      if (!user.ok) {
        health.token = tile('failed', 'Authentication failed', 'Token authentication failed; permissions unverified.');
      } else if (!Array.isArray(repositories) || repositories.length === 0 || repositories.length > 25) {
        health.token = tile('unverified', 'Present', 'No scoped repositories; permissions unverified.');
      } else {
        const checks = await Promise.all(repositories.map(async entry => {
          if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(entry?.repository || '')
              || entry.repository.split('/').some(part => part === '.' || part === '..')) return false;
          const [owner, repo] = entry.repository.split('/');
          const response = await request(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
          const body = await response.json();
          return response.ok && typeof body?.full_name === 'string'
            && body.full_name.toLowerCase() === entry.repository.toLowerCase();
        }));
        health.token = checks.every(Boolean)
          ? tile('unverified', 'Present; repositories reachable', 'All configured repositories are readable; token permissions remain unverified.')
          : tile('failed', 'Repository unavailable', 'A scoped repository is not reachable; permissions unverified.');
      }
    } catch {
      health.token = tile('unverified', 'Present', 'Repository access and permissions unverified');
      onError({ code: 'forge_token_probe_unavailable' });
    }
  }
  let connection;
  try {
    connection = await connect();
    if (!Array.isArray(connection.methods) || !connection.methods.includes('agents.list')) {
      health.turn = tile('unverified', 'Unverified', 'Agent inventory API unavailable');
      onError({ code: 'forge_agent_inventory_unavailable' });
      return health;
    }
    const roster = await connection.request('agents.list', {}, 5000);
    if (!Array.isArray(roster?.agents)
        || roster.agents.some(agent => !/^[a-z0-9_-]{1,64}$/i.test(agent?.id || ''))) {
      health.turn = tile('failed', 'Invalid inventory', 'Gateway returned invalid agent inventory.');
      onError({ code: 'forge_agent_inventory_invalid' });
      return health;
    }
    if (!roster.agents.some(agent => agent.id === 'forge')) {
      health.turn = tile('failed', 'Not accessible', 'FORGE unavailable; check registration and access.');
      return health;
    }
    health.tools = await forgeToolPreview(connection, onError);
    health.turn = tile('unverified', 'Unverified', 'Native turn not exercised');
    if (connection.methods.includes('models.list')) {
      try {
        const catalogue = await connection.request('models.list', {
          agentId: 'forge', view: 'configured', includeDetails: true,
        }, 5000);
        if (!Array.isArray(catalogue?.models) || catalogue.models.some(model =>
          !model || typeof model.provider !== 'string' || typeof model.id !== 'string'
          || typeof model.available !== 'boolean')) {
          health.turn = tile('failed', 'Invalid preflight', 'Gateway returned invalid model readiness.');
          onError({ code: 'forge_model_preflight_invalid' });
        } else if (!catalogue.models.some(model => model.available === true)) {
          health.turn = tile('failed', 'Models unavailable', 'No available FORGE model reported.');
        }
      } catch {
        health.turn = tile('unverified', 'Unverified', 'Model preflight read failed');
        onError({ code: 'forge_model_preflight_failed' });
      }
    } else {
      health.turn = tile('unverified', 'Unverified', 'Model preflight API unavailable');
    }
    if (connection.methods.includes('models.authStatus')) {
      try {
        const auth = projectStatus(await connection.request('models.authStatus', {
          agentId: 'forge', refresh: true,
        }, 5000), connection.methods);
        // Provider authentication is not the Gateway gh account or repository assignability.
        health.turn.modelAuth = { provider: auth.provider, status: auth.status };
      } catch {
        onError({ code: 'forge_model_auth_read_failed' });
        if (health.turn.state !== 'failed') {
          health.turn = tile('unverified', 'Unverified', 'Model authentication check unavailable');
        }
      }
    }
  } catch {
    if (health.turn.state !== 'failed') {
      health.turn = tile('unverified', 'Unverified', 'Gateway connection or read failed');
    }
    onError({ code: 'forge_gateway_read_failed' });
  } finally {
    if (connection) {
      try { await connection.stop(); } catch { onError({ code: 'forge_gateway_disconnect_failed' }); }
    }
  }
  return health;
}

module.exports = { forgeReadiness };
