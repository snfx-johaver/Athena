'use strict';

const { projectStatus } = require('./openclawCopilotAuth');

function tile(state, label, detail) {
  return { state, label, detail };
}

async function forgeReadiness({ connect, timeoutMinutes = 10, onError = () => {} }) {
  const minutes = Number(timeoutMinutes);
  const health = {
    skill: tile('unverified', 'Unverified', 'Gateway skill check unavailable'),
    turn: tile('unverified', 'Unverified', 'Native turn not exercised'),
    timeout: Number.isInteger(minutes) && minutes >= 2 && minutes <= 15
      ? tile('ready', `${minutes} minutes`, 'Saved Quick timeout.')
      : tile('failed', 'Invalid timeout', 'Invalid timeout; choose 2-15 minutes.'),
  };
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
      health.skill = tile('unverified', 'Unverified', 'FORGE agent unavailable');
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
    if (health.turn.state !== 'failed') {
      health.turn = tile('unverified', 'Unverified', 'Gateway connection or read failed');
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
