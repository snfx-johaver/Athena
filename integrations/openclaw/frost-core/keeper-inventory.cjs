'use strict';

const SKILL_PATH = 'skills/keeper-inventory/SKILL.md';
const UNIFI_COMMAND = '/home/node/.openclaw/keeper-inventory/scripts/keeper-native-unifi-refresh.js';
function scheduleArguments(cron, timeZone) {
  if (typeof cron !== 'string' || !cron.trim() || cron.length > 256 || /[\r\n]/.test(cron)) {
    throw new Error('Invalid native inventory schedule');
  }
  new Intl.DateTimeFormat('en', { timeZone }).format();
  return ['--cron', cron.trim(), '--tz', timeZone];
}
function buildKeeperInventoryAutomation({ cron = '0 7 * * *', timeZone = 'UTC' } = {}) {
  return {
    id: 'frost-private-keeper-inventory',
    skillPath: SKILL_PATH,
    nativeArguments: [
      'cron', 'add', '--agent', 'main', '--session', 'isolated',
      '--name', 'frost-private-keeper-inventory',
      '--declaration-key', 'frost-private-keeper-inventory',
      ...scheduleArguments(cron, timeZone),
      '--disabled', '--no-deliver', '--timeout-seconds', '600',
      '--message', `Read ${SKILL_PATH} in your current workspace and follow it. `
        + 'Perform the authorized private Home Assistant and UniFi inventory reconciliation in Keeper. '
        + 'Use source reads and native Keeper tools, not shell or direct database access. '
        + 'Start with Home Assistant floors/areas and UniFi managed devices, then device registry where available. '
        + 'Finish confirmed batches and report incomplete coverage explicitly. Never change devices. '
        + 'This is knowledge ingestion, not a board-only refresh.',
    ],
  };
}

function buildKeeperUnifiCommandAutomation({ cron = '0 7 * * *', timeZone = 'UTC' } = {}) {
  return {
    id: 'frost-private-keeper-unifi-refresh',
    enabled: false,
    source: 'unifi-network',
    nativeArguments: [
      'cron', 'add', '--agent', 'main', '--session', 'isolated',
      '--name', 'frost-private-keeper-unifi-refresh',
      '--declaration-key', 'frost-private-keeper-unifi-refresh',
      ...scheduleArguments(cron, timeZone),
      '--disabled', '--no-deliver', '--timeout-seconds', '600',
      '--command-argv', JSON.stringify(['node', UNIFI_COMMAND]),
      '--command-cwd', '/home/node/.openclaw/keeper-inventory',
    ],
  };
}

function buildKeeperKnowledgeCommandAutomation({ cron = '0 * * * *', timeZone = 'UTC' } = {}) {
  return {
    id: 'frost-private-keeper-knowledge-sync',
    enabled: false,
    nativeArguments: [
      'cron', 'add', '--agent', 'keeper', '--session', 'isolated',
      '--name', 'frost-private-keeper-knowledge-sync',
      '--declaration-key', 'frost-private-keeper-knowledge-sync',
      ...scheduleArguments(cron, timeZone),
      '--disabled', '--no-deliver', '--timeout-seconds', '600',
      '--command-argv', JSON.stringify(['env', 'KEEPER_KNOWLEDGE_PUBLISH_PRIVATE=yes', 'KEEPER_KNOWLEDGE_AGENT=keeper',
        'node', '/home/node/.openclaw/keeper-inventory/scripts/keeper-native-knowledge-sync.js']),
      '--command-cwd', '/home/node/.openclaw/keeper-inventory',
    ],
  };
}

module.exports = { buildKeeperInventoryAutomation, buildKeeperUnifiCommandAutomation,
  buildKeeperKnowledgeCommandAutomation, SKILL_PATH, UNIFI_COMMAND };
