'use strict';

function tile(state, label, detail) {
  return { state, label, detail };
}

async function forgeReadiness({ connect, timeoutMinutes = 10, onError = () => {} }) {
  const minutes = Number(timeoutMinutes);
  const health = {
    account: tile('unverified', 'Verify at deploy', 'Verify gh authentication under the Gateway OS account.'),
    copilot: tile('unverified', 'Verify at deploy', 'Verify Copilot assignment on each repository.'),
    skill: tile('unverified', 'Verify at deploy', 'Check the FORGE GitHub skill on the Gateway.'),
    worker: tile('unverified', 'Verify at deploy', 'Check FORGE execution on the Gateway.'),
    timeout: Number.isInteger(minutes) && minutes >= 2 && minutes <= 15
      ? tile('ready', `${minutes} minutes`, 'Saved Quick timeout.')
      : tile('failed', 'Invalid timeout', 'Invalid timeout; choose 2-15 minutes.'),
  };
  let connection;
  try {
    connection = await connect();
    if (!Array.isArray(connection.methods) || !connection.methods.includes('agents.list')) {
      health.worker = tile('unverified', 'API unavailable', 'Agent inventory unavailable; check OpenClaw.');
      onError({ code: 'forge_agent_inventory_unavailable' });
      return health;
    }
    const roster = await connection.request('agents.list', {}, 5000);
    if (!Array.isArray(roster?.agents)
        || roster.agents.some(agent => !/^[a-z0-9_-]{1,64}$/i.test(agent?.id || ''))) {
      health.worker = tile('unverified', 'Invalid inventory', 'Agent inventory invalid; check OpenClaw.');
      onError({ code: 'forge_agent_inventory_invalid' });
      return health;
    }
    if (!roster.agents.some(agent => agent.id === 'forge')) {
      health.worker = tile('failed', 'Not accessible', 'FORGE unavailable; check registration and access.');
      health.skill = tile('unverified', 'Check worker', 'FORGE unavailable; check registration and access.');
      return health;
    }
    health.worker = tile('unverified', 'Registered only', 'Registered; execution and gh access remain unverified.');
    if (!connection.methods.includes('skills.status')) {
      health.skill = tile('unverified', 'API unavailable', 'Skill inventory unavailable; check OpenClaw.');
      onError({ code: 'forge_skill_inventory_unavailable' });
      return health;
    }
    const report = await connection.request('skills.status', { agentId: 'forge' }, 5000);
    if (report?.agentId !== 'forge' || !Array.isArray(report.skills)
        || report.skills.some(skill => !skill || typeof skill.name !== 'string' || !skill.name.trim())) {
      health.skill = tile('unverified', 'Invalid inventory', 'Skill inventory invalid; check OpenClaw.');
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
      health.skill = tile('unverified', 'Unknown source', 'GitHub skill source unclear; check FORGE skills.');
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
      health.skill = tile('unverified', 'Visibility unknown', 'Skill visibility unknown; check FORGE skills.');
    }
  } catch {
    if (health.worker.label === 'Verify at deploy') {
      health.worker = tile('unverified', 'Check Gateway', 'Gateway unavailable; check its connection.');
    }
    health.skill = tile('unverified', 'Check Gateway', 'Gateway unavailable; check its connection.');
    onError({ code: 'forge_gateway_read_failed' });
  } finally {
    if (connection) {
      try { await connection.stop(); } catch { onError({ code: 'forge_gateway_disconnect_failed' }); }
    }
  }
  return health;
}

module.exports = { forgeReadiness };
