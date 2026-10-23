'use strict';

const SKILL_PATH = 'skills/keeper-inventory/SKILL.md';
function buildKeeperInventoryAutomation() {
  return {
    id: 'frost-private-keeper-inventory',
    skillPath: SKILL_PATH,
    nativeArguments: [
      'cron', 'add', '--agent', 'main', '--session', 'isolated',
      '--name', 'frost-private-keeper-inventory',
      '--declaration-key', 'frost-private-keeper-inventory',
      '--cron', '0 7 * * *', '--tz', 'Europe/Amsterdam',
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
module.exports = { buildKeeperInventoryAutomation, SKILL_PATH };
