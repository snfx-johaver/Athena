'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PLUGIN_FILES = [
  'package.json',
  'package-lock.json',
  'openclaw.plugin.json',
  'index.mjs',
  'action-consumer.mjs',
  'envoy-draft.mjs',
  'envoy-draft-rpc.mjs',
  'payload.mjs',
  'presentation.mjs',
  'pulse-refresh.mjs',
  'browser-dashboard.mjs',
  'task-tools.mjs',
  'hearth-assist.mjs',
  'hearth-office-read.mjs',
  'hearth-clock.mjs',
  'v4-policy.mjs',
  'transcript-normalization.cjs',
  'ingress-replies.mjs',
  'hearth-energy.mjs',
  'knowledge-sync.mjs',
  'knowledge-manifest.json',
  'agent-execution-contracts.json',
  'BOARD-CONTRACT.md',
];

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) {
    throw new Error(`Packaging dependency anchor must occur exactly once: ${before}`);
  }
  return source.replace(before, after);
}

function verifyBoardPublisherStage(destination, manifest) {
  if (typeof destination !== 'string' || !destination.trim()) {
    throw new Error('A staged Board Publisher directory is required');
  }
  if (!Array.isArray(manifest) || manifest.length === 0) {
    throw new Error('A Board Publisher file manifest is required');
  }
  const output = path.resolve(destination);
  const expected = new Map();
  for (const file of manifest) {
    if (!file || typeof file.path !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)
        || !Number.isSafeInteger(file.bytes) || file.bytes < 0
        || file.path.includes('\0') || path.isAbsolute(file.path)
        || file.path.split(/[\\/]/).includes('..')) {
      throw new Error('Invalid Board Publisher file manifest');
    }
    if (expected.has(file.path)) throw new Error(`Duplicate Board Publisher manifest path: ${file.path}`);
    expected.set(file.path, file);
  }
  for (const [name, file] of expected) {
    const target = path.join(output, ...name.split('/'));
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`Board Publisher staged file is missing or is not regular: ${name}`);
    }
    const content = fs.readFileSync(target);
    if (content.length !== file.bytes
        || crypto.createHash('sha256').update(content).digest('hex') !== file.sha256) {
      throw new Error(`Board Publisher staged file hash mismatch: ${name}`);
    }
  }
  return { output, files: manifest.length };
}

function packageBoardPublisher(destination) {
  if (typeof destination !== 'string' || !destination.trim()) {
    throw new Error('A new output directory is required');
  }
  const output = path.resolve(destination);
  if (fs.existsSync(output)) throw new Error('Output directory already exists; refusing to overwrite it');
  const plugin = path.join(__dirname, 'snfx-board-publisher');
  const files = new Map(PLUGIN_FILES.map(name => [
    name, fs.readFileSync(path.join(plugin, name)),
  ]));
  files.set('ingress-replies.mjs', Buffer.from(replaceOnce(
    files.get('ingress-replies.mjs').toString('utf8'),
    'require("../../../lib/weather")', 'require("./weather.cjs")',
  )));
  files.set('weather.cjs', Buffer.from(replaceOnce(replaceOnce(replaceOnce(
    fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'weather.js'), 'utf8'),
    "require('../public/js/frost/persona')", "require('./persona.cjs')"),
    "require('../public/utils/siteTime')", "require('./site-time.cjs')"),
    "require('../integrations/openclaw/snfx-board-publisher/transcript-normalization.cjs')",
    "require('./transcript-normalization.cjs')")));
  files.set('persona.cjs', fs.readFileSync(
    path.join(__dirname, '..', '..', 'public', 'js', 'frost', 'persona.js')));
  files.set('site-time.cjs', fs.readFileSync(
    path.join(__dirname, '..', '..', 'public', 'utils', 'siteTime.js')));
  files.set('index.mjs', Buffer.from(replaceOnce(
    files.get('index.mjs').toString('utf8'),
    'require("../safe-mcp-catalogue.js")',
    'require("./safe-mcp-catalogue.cjs")',
  )));
  files.set('action-consumer.mjs', Buffer.from(replaceOnce(
    files.get('action-consumer.mjs').toString('utf8'),
    'require("../../../lib/agentAuthorization")',
    'require("./agent-authorization.cjs")',
  )));
  files.set('agent-authorization.cjs', fs.readFileSync(
    path.join(__dirname, '..', '..', 'lib', 'agentAuthorization.js'),
  ));
  files.set('action-consumer.mjs', Buffer.from(replaceOnce(
    files.get('action-consumer.mjs').toString('utf8'),
    'require("../../../lib/hearthMessagingContract")',
    'require("./hearth-messaging-contract.cjs")',
  )));
  for (const name of ['action-consumer.mjs', 'envoy-draft.mjs', 'envoy-draft-rpc.mjs', 'payload.mjs', 'presentation.mjs']) {
    files.set(name, Buffer.from(replaceOnce(files.get(name).toString('utf8'),
      'require("../../../lib/envoyDraftContract")', 'require("./envoy-draft-contract.cjs")')));
  }
  files.set('envoy-draft.mjs', Buffer.from(replaceOnce(files.get('envoy-draft.mjs').toString('utf8'),
    'require("../../../lib/envoyPreviewResult")', 'require("./envoy-preview-result.cjs")')));
  files.set('envoy-draft-contract.cjs', Buffer.from(replaceOnce(
    fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'envoyDraftContract.js'), 'utf8'),
    "require('./envoyPreviewResult')", "require('./envoy-preview-result.cjs')")));
  files.set('envoy-draft-contract.cjs', Buffer.from(replaceOnce(
    files.get('envoy-draft-contract.cjs').toString('utf8'),
    "require('./llamaConnection')", "require('./llama-connection.cjs')")));
  files.set('llama-connection.cjs', fs.readFileSync(
    path.join(__dirname, '..', '..', 'lib', 'llamaConnection.js')));
  files.set('envoy-preview-result.cjs', fs.readFileSync(
    path.join(__dirname, '..', '..', 'lib', 'envoyPreviewResult.js')));
  files.set('presentation.mjs', Buffer.from(replaceOnce(replaceOnce(
    files.get('presentation.mjs').toString('utf8'),
    'require("../../../public/js/frost/widgetCoordinator")', 'require("./widget-coordinator.cjs")'),
    'require("../../../lib/frostExecutiveMetadata")', 'require("./frost-executive-metadata.cjs")')));
  files.set('widget-coordinator.cjs', fs.readFileSync(
    path.join(__dirname, '..', '..', 'public', 'js', 'frost', 'widgetCoordinator.js')));
  files.set('presentation.mjs', Buffer.from(replaceOnce(files.get('presentation.mjs').toString('utf8'),
    'require("../../../lib/widgetCatalog")', 'require("./widget-catalog.cjs")')));
  files.set('widget-catalog.cjs', fs.readFileSync(
    path.join(__dirname, '..', '..', 'lib', 'widgetCatalog.js')));
  files.set('frost-executive-metadata.cjs', fs.readFileSync(
    path.join(__dirname, '..', '..', 'lib', 'frostExecutiveMetadata.js')));
  files.set('presentation.mjs', Buffer.from(replaceOnce(files.get('presentation.mjs').toString('utf8'),
    'require("../../../public/js/frost/boardProducts")', 'require("./board-products.cjs")')));
  files.set('board-products.cjs', fs.readFileSync(
    path.join(__dirname, '..', '..', 'public', 'js', 'frost', 'boardProducts.js')));
  files.set('envoy-linkedin-SKILL.md', fs.readFileSync(
    path.join(__dirname, 'skills', 'envoy-linkedin', 'SKILL.md')));
  files.set('safe-mcp-catalogue.cjs', Buffer.from(replaceOnce(
    fs.readFileSync(path.join(__dirname, 'safe-mcp-catalogue.js'), 'utf8'),
    "path.join(__dirname, '..', '..', 'config', 'openclaw-mcp-catalogue.policy.json')",
    "path.join(__dirname, 'openclaw-mcp-catalogue.policy.json')",
  )));
  files.set('hearth-messaging-contract.cjs', fs.readFileSync(
    path.join(__dirname, '..', '..', 'lib', 'hearthMessagingContract.js'),
  ));
  files.set('openclaw-mcp-catalogue.policy.json', fs.readFileSync(
    path.join(__dirname, '..', '..', 'config', 'openclaw-mcp-catalogue.policy.json'),
  ));

  for (const [name, content] of files) {
    if (content.toString('utf8').includes('qwen3-4b-instruct-2507')) {
      throw new Error(`The retired 4B model must not be packaged for runtime: ${name}`);
    }
  }

  fs.mkdirSync(output, { mode: 0o755 });
  const manifest = [];
  for (const [name, content] of files) {
    fs.writeFileSync(path.join(output, name), content, { flag: 'wx', mode: 0o644 });
    manifest.push({
      path: name,
      bytes: content.length,
      sha256: crypto.createHash('sha256').update(content).digest('hex'),
    });
  }
  return { output, files: manifest };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node package-board-publisher.js NEW_OUTPUT_DIRECTORY');
    console.log(JSON.stringify(packageBoardPublisher(process.argv[2]), null, 2));
  } catch (error) {
    console.error(`OpenClaw board publisher packaging failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { packageBoardPublisher, verifyBoardPublisherStage };
