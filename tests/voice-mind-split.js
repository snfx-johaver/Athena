'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { classifyTurn } = require('../lib/turnRouter');
const { loadTalkAgent } = require('../lib/openclawRealtime');

async function configuredTalkAgent(agentId) {
  return loadTalkAgent(async () => ({
    request: async () => ({ valid: true, config: { talk: { agentId } } }),
    stop: async () => {},
  }));
}

async function main() {
  assert.equal(classifyTurn('Hello').route, 'fast-path');
  for (const text of ['Tell me a short joke', 'Turn off the office light', 'Calendar tomorrow: create a meeting']) {
    assert.deepEqual(classifyTurn(text).agentId, 'frost', text);
  }
  assert.equal(await configuredTalkAgent('frost'), 'frost');
  for (const retiredAgent of ['frost-voice', 'frost-mind']) {
    await assert.rejects(configuredTalkAgent(retiredAgent), /Talk agent must be frost/);
  }
  assert.equal(fs.existsSync(path.join(__dirname, '..', 'docker-compose.voice.yml')), false);
  console.log('one Frost agent handles Talk and ordinary turns; the 4B voice service is retired');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
