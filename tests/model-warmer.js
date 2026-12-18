'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function read(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8');
}

async function main() {
  const server = read('server.js');
  const llamaArchitecture = read('lib/architecture/tabs/llama.html');
  const composeFiles = ['docker-compose.yml', 'docker-compose.legacy.yml'];
  const retiredBackend = ['oll', 'ama'].join('');
  const retiredPort = ['114', '34'].join('');
  const retiredReferences = new RegExp(retiredBackend + '|' + retiredPort + '|model[-_]?warmer', 'i');

  assert.doesNotMatch(server, /modelWarmer|createModelWarmer|loadOpenclawWarmupTarget/i,
    'server.js must not contain an app-owned warmer or retired backend caller');
  assert.doesNotMatch(server, retiredReferences,
    'server.js must not contain a retired backend or retired-port caller');
  assert.doesNotMatch(llamaArchitecture, /modelWarmer/i,
    'the llama architecture view must not advertise a retired backend or warmer caller');
  assert.doesNotMatch(llamaArchitecture, retiredReferences,
    'the llama architecture view must not advertise a retired backend or retired-port caller');
  assert.equal(fs.existsSync(path.join(root, 'lib/modelWarmer.js')), false,
    'the app-owned model warmer module must be absent');

  for (const relative of composeFiles) {
    const compose = read(relative);
    assert.doesNotMatch(compose, retiredReferences,
      relative + ' must not declare a retired backend or model-warmer service');
  }

  const llamaSource = read('lib/llamaConnection.js');
  assert.match(llamaSource, /llama/);
  assert.doesNotMatch(llamaSource, retiredReferences,
    'llama connection code must remain retired-backend-independent');

}

main().catch(error => { console.error(error); process.exitCode = 1; });
