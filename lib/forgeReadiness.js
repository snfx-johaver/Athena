'use strict';

const { projectStatus } = require('./openclawCopilotAuth');

function tile(state, label, detail) {
  return { state, label, detail };
}

const NATIVE_REASONS = new Set([
  'Native gh check timed out', 'Native gh executable unavailable', 'Native gh execution unavailable',
  'Native gh response exceeded bound', 'Native readiness caller not admitted',
  'Native readiness check already running', 'Native readiness check interrupted',
  'Native gh authentication verified', 'Native gh authentication failed',
  'Native gh authentication required', 'Native assignability query failed',
  'Copilot is assignable', 'Copilot is not assignable', 'Assignability result is incomplete',
  'Invalid native assignability response', 'Native readiness execution unavailable',
]);

function nativeCheck(value, account = false) {
  if (!value || !['ready', 'failed', 'unverified'].includes(value.state) || !NATIVE_REASONS.has(value.reason)
      || value.state === 'ready' && value.reason !== (account ? 'Native gh authentication verified' : 'Copilot is assignable')) {
    throw new Error('Invalid native readiness response');
  }
  return tile(value.state, value.state === 'ready' ? 'Verified' : value.state === 'failed' ? 'Failed' : 'Unverified',
    value.reason);
}

async function forgeReadiness({ connect, repositories = [], timeoutMinutes = 10, onError = () => {} }) {
  const minutes = Number(timeoutMinutes);
  const health = {
    account: tile('unverified', 'Unverified', 'Native gh probe unavailable'),
    copilot: tile('unverified', 'Unverified', 'Native assignability probe unavailable'),
    skill: tile('unverified', 'Unverified', 'Gateway skill check unavailable'),
    worker: tile('unverified', 'Unverified', 'Gateway preflight unavailable'),
    timeout: Number.isInteger(minutes) && minutes >= 2 && minutes <= 15
      ? tile('ready', `${minutes} minutes`, 'Saved Quick timeout.')
      : tile('failed', 'Invalid timeout', 'Invalid timeout; choose 2-15 minutes.'),
  };
  let connection;
  try {
    connection = await connect();
    if (connection.methods?.includes('snfx.forge.readiness')) {
      try {
        if (!Array.isArray(repositories) || repositories.length > 25
            || new Set(repositories).size !== repositories.length || repositories.some(repository =>
              typeof repository !== 'string' || repository.length > 201
              || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))) {
          throw new Error('Invalid scoped repositories');
        }
        const report = await connection.request('snfx.forge.readiness', { repositories }, 25000);
        if (report?.agentId !== 'forge' || !Array.isArray(report.repositories)
            || report.repositories.length !== repositories.length
            || new Set(report.repositories.map(entry => entry?.repository)).size !== repositories.length
            || report.repositories.some(entry => !repositories.includes(entry?.repository))) {
          throw new Error('Invalid native readiness binding');
        }
        const account = nativeCheck(report.account, true);
        const seats = report.repositories.map(entry => nativeCheck(entry));
        health.account = account;
        health.copilot = !seats.length ? tile('failed', 'Not configured', 'No scoped repositories configured.')
          : seats.find(seat => seat.state === 'failed') || seats.find(seat => seat.state === 'unverified')
            || tile('ready', 'Assignable', 'Copilot assignability verified for every scoped repository.');
      } catch {
        health.account = tile('unverified', 'Unverified', 'Native readiness response unavailable');
        health.copilot = tile('unverified', 'Unverified', 'Native readiness response unavailable');
        onError({ code: 'forge_native_readiness_failed' });
      }
    }
    if (!Array.isArray(connection.methods) || !connection.methods.includes('agents.list')) {
      health.worker = tile('unverified', 'Unverified', 'Agent inventory API unavailable');
      onError({ code: 'forge_agent_inventory_unavailable' });
      return health;
    }
    const roster = await connection.request('agents.list', {}, 5000);
    if (!Array.isArray(roster?.agents)
        || roster.agents.some(agent => !/^[a-z0-9_-]{1,64}$/i.test(agent?.id || ''))) {
      health.worker = tile('failed', 'Invalid inventory', 'Gateway returned invalid agent inventory.');
      onError({ code: 'forge_agent_inventory_invalid' });
      return health;
    }
    if (!roster.agents.some(agent => agent.id === 'forge')) {
      health.worker = tile('failed', 'Not accessible', 'FORGE unavailable; check registration and access.');
      health.skill = tile('unverified', 'Unverified', 'FORGE agent unavailable');
      return health;
    }
    health.worker = tile('unverified', 'Unverified', 'Exact session dry-run unavailable');
    if (connection.methods.includes('models.list')) {
      try {
        const catalogue = await connection.request('models.list', {
          agentId: 'forge', view: 'configured', includeDetails: true,
        }, 5000);
        if (!Array.isArray(catalogue?.models) || catalogue.models.some(model =>
          !model || typeof model.provider !== 'string' || typeof model.id !== 'string'
          || typeof model.available !== 'boolean')) {
          health.worker = tile('failed', 'Invalid preflight', 'Gateway returned invalid model readiness.');
          onError({ code: 'forge_model_preflight_invalid' });
        } else if (!catalogue.models.some(model => model.available === true)) {
          health.worker = tile('failed', 'Models unavailable', 'No available FORGE model reported.');
        }
      } catch {
        health.worker = tile('unverified', 'Unverified', 'Model preflight read failed');
        onError({ code: 'forge_model_preflight_failed' });
      }
    } else {
      health.worker = tile('unverified', 'Unverified', 'Model preflight API unavailable');
    }
    if (connection.methods.includes('models.authStatus')) {
      try {
        const auth = projectStatus(await connection.request('models.authStatus', {
          agentId: 'forge', refresh: true,
        }, 5000), connection.methods);
        // Provider authentication is not the Gateway gh account or repository assignability.
        health.worker.modelAuth = { provider: auth.provider, status: auth.status };
      } catch {
        onError({ code: 'forge_model_auth_read_failed' });
        if (health.worker.state !== 'failed') {
          health.worker = tile('unverified', 'Unverified', 'Model authentication check unavailable');
        }
      }
    }
    if (!connection.methods.includes('skills.status')) {
      health.skill = tile('unverified', 'Unverified', 'Skill inventory API unavailable');
      onError({ code: 'forge_skill_inventory_unavailable' });
      return health;
    }
    const report = await connection.request('skills.status', { agentId: 'forge' }, 5000);
    if (report?.agentId !== 'forge' || !Array.isArray(report.skills)
        || report.skills.some(skill => !skill || typeof skill.name !== 'string' || !skill.name.trim())) {
      health.skill = tile('failed', 'Invalid inventory', 'Gateway returned invalid skill inventory.');
      onError({ code: 'forge_skill_inventory_invalid' });
      return health;
    }
    const matches = report.skills.filter(skill => skill?.name === 'github');
    if (matches.length === 0) {
      health.skill = tile('failed', 'Skill missing', 'GitHub skill missing; check FORGE skills.');
      return health;
    }
    if (matches.length !== 1 || matches[0].skillKey !== 'github'
        || matches[0].bundled !== true
        || !['openclaw-bundled', 'openclaw-custodian'].includes(matches[0].source)
        || !Array.isArray(matches[0].requirements?.bins) || !matches[0].requirements.bins.includes('gh')) {
      health.skill = tile('unverified', 'Unverified', 'GitHub skill source unrecognized');
      return health;
    }
    const skill = matches[0];
    if (skill.eligible === false || skill.modelVisible === false || skill.disabled === true
        || skill.blockedByAllowlist === true || skill.blockedByAgentFilter === true) {
      health.skill = tile('failed', 'Skill blocked', 'GitHub skill blocked; check FORGE skills.');
    } else if (skill.eligible === true && skill.modelVisible === true && skill.disabled === false
        && skill.blockedByAllowlist === false && skill.blockedByAgentFilter === false) {
      health.skill = tile('ready', 'Skill eligible', 'Eligibility does not verify gh authentication or effect approvals.');
    } else {
      health.skill = tile('unverified', 'Unverified', 'Skill visibility not reported');
    }
  } catch {
    if (health.worker.state !== 'failed') {
      health.worker = tile('unverified', 'Unverified', 'Gateway connection or read failed');
    }
    health.skill = tile('unverified', 'Unverified', 'Gateway connection or read failed');
    onError({ code: 'forge_gateway_read_failed' });
  } finally {
    if (connection) {
      try { await connection.stop(); } catch { onError({ code: 'forge_gateway_disconnect_failed' }); }
    }
  }
  return health;
}

module.exports = { forgeReadiness };
