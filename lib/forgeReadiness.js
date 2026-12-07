'use strict';

const { projectStatus } = require('./openclawCopilotAuth');

function tile(state, label, detail) {
  return { state, label, detail };
}

async function forgeReadiness({ connect, timeoutMinutes = 10, token = '', repositories = [],
  fetchImpl = fetch, onError = () => {} }) {
  const minutes = Number(timeoutMinutes);
  const health = {
    token: token ? tile('unverified', 'Present', 'Repository access and permissions unverified')
      : tile('failed', 'Not configured', 'FORGE_GITHUB_TOKEN is absent.'),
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
          ? tile('unverified', 'Present; repositories reachable', 'Repository reads do not verify token permissions.')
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
