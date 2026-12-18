'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PERSONAS, MERGED_OWNERS } = require('./personas.cjs');
const { configureV4, MIND_PROMPT } = require('./v4.cjs');

function createTarget(source, { runtimeRoot, guidance, useGenericGuidance = false, ...options } = {}) {
  if (JSON.stringify(source).includes('__OPENCLAW_REDACTED__')) {
    throw new Error('Supply complete private configuration, not a redacted display snapshot');
  }
  if (typeof runtimeRoot !== 'string'
      || !/^\/home\/node\/\.openclaw\/frost-native-[a-z0-9-]+$/.test(runtimeRoot)) {
    throw new Error('Use a new versioned frost-native directory under the native state root');
  }
  if ((guidance === undefined) === !useGenericGuidance) {
    throw new Error('Supply private FROST.md/VOICE.md guidance or explicitly select generic guidance');
  }
  const config = configureV4(source, options);
  const files = {};
  const assetMoves = [];
  const common = guidance || Object.fromEntries(['FROST.md', 'VOICE.md'].map(name =>
    [name, fs.readFileSync(path.join(__dirname, 'guidance', name), 'utf8')]));
  if (['FROST.md', 'VOICE.md'].some(name => typeof common[name] !== 'string'
      || !common[name].trim() || Buffer.byteLength(common[name], 'utf8') > 64000)) {
    throw new Error('Supply both bounded complete guidance files');
  }
  for (const [id, entry] of Object.entries(config.agents.entries)) {
    if (id === 'main' || Object.hasOwn(MERGED_OWNERS, id)) continue;
    entry.workspace = `${runtimeRoot}/workspaces/${id}`;
    const root = `workspaces/${id}`;
    const persona = PERSONAS.find(persona => persona.id === id);
    if (id !== 'frost-voice') files[`${root}/AGENTS.md`] = id === 'frost-mind' ? MIND_PROMPT + '\n'
        : `${persona.method}\nReturn JSON only: {status,answer,facts:[{fact,source}],proposed_action,needs_approval}.\n`
          + 'Use native authority. Lasting/security actions need ask_user approval in the app before execution. Never unlock doors.\n';
    if (id !== 'frost-voice') {
      for (const [name, content] of Object.entries(common)) files[`${root}/${name}`] = content;
    }
    for (const [oldId, oldEntry] of Object.entries(source.agents.entries)) {
      if (id === 'frost-voice') continue;
      if ((oldId === 'main' ? 'frost-mind' : MERGED_OWNERS[oldId] || oldId) !== id) continue;
      if (oldEntry.workspace) assetMoves.push({
        from: `${oldEntry.workspace}/skills`, to: `${entry.workspace}/skills`,
        policy: 'copy-missing-only; compare duplicate paths byte-for-byte; refuse conflicts; preserve source',
      });
    }
  }
  files['openclaw.target.private.json'] = JSON.stringify(config, null, 2) + '\n';
  return { config, files, manifest: {
    version: 4, phase: 'frost-v4-native-candidate', productionCutover: false,
    retainedAgents: Object.keys(config.agents.entries), personas: PERSONAS.map(persona => persona.id),
    assetMoves, credentialCopies: [],
    mode: options.mode || (Object.keys(options.modelSources || {}).length ? 'per-agent' : 'local'),
    handoff: 'stock sessions_spawn only from frost-mind to the six specialists; native completion back to the original parent session and ATHENA turn',
    voiceProfile: options.voiceEnabled === false
      ? 'dedicated frost-voice routing disabled; talk targets frost-mind; the voice provider remains configured but must not be started or selected'
      : 'frost-voice uses local 4B with thinking off; it delegates to frost-mind through stock sessions_spawn',
    voiceQualification: options.voiceEnabled === false
      ? 'Source candidate only; verify the application selects frost-mind, the dedicated voice service remains stopped, and original-turn playback is preserved'
      : 'Source candidate only; verify the selected model, requester-bound handoff, original-turn playback and source-verified outcomes on the integrated runtime',
    dialogue: 'preserve original ATHENA conversation and turn identity; never create a user-visible child conversation',
    boardPolicy: 'preserve existing IDs/slugs/history; persisted rows remain under the app S5 migration',
    schedulerPolicy: 'inventory native jobs read-only and reassign retired owners before cutover; preserve IDs, model routes, payloads, schedules, enabled states and receipts',
    files: Object.fromEntries(Object.entries(files).map(([name, text]) =>
      [name, crypto.createHash('sha256').update(text).digest('hex')])),
    requiresBeforeCutover: [
      'Do not apply this candidate until the operator authorizes cutover and verifies current deployment prerequisites.',
      'Stage assetMoves, refusing nonidentical skill collisions rather than overwriting either source.',
      'Validate generated config with the installed stock OpenClaw schema; verify effective tool inventories.',
      'Inventory native cron jobs read-only, map every retired owner to its reviewed replacement, and reassign through supported native interfaces before removing legacy agents; verify job metadata and receipts.',
      'Confirm native ask_user approvals reach ATHENA before lasting or security actions.',
      options.voiceEnabled === false
        ? 'Verify application and talk routing target frost-mind, the dedicated voice service is stopped, the global model switch works, FORGE stays frontier and graph stays local.'
        : 'Verify voice uses local 4B with thinking off, the manual global model switch, FORGE frontier and graph local.',
      'Run the owner-defined S7 ten-turn live acceptance with one audible final answer per original turn, verified source values and completed outcomes.',
    ],
  } };
}

function writeTarget(source, outputDirectory, options) {
  const target = createTarget(source, options);
  const output = path.resolve(outputDirectory);
  if (fs.existsSync(output)) throw new Error('Target output must be a new private directory');
  fs.mkdirSync(output, { mode: 0o700 });
  for (const [name, content] of Object.entries(target.files)) {
    const file = path.join(output, ...name.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, content, { mode: 0o600, flag: 'wx' });
  }
  const assets = [];
  function copySkills(from, to) {
    const stat = fs.lstatSync(from);
    if (stat.isSymbolicLink()) throw new Error('Skill migration refuses symlinks; stage their reviewed content explicitly');
    if (stat.isDirectory()) {
      fs.mkdirSync(to, { recursive: true, mode: 0o700 });
      for (const name of fs.readdirSync(from)) copySkills(path.join(from, name), path.join(to, name));
    } else if (stat.isFile()) {
      const bytes = fs.readFileSync(from);
      if (fs.existsSync(to)) {
        if (!fs.readFileSync(to).equals(bytes)) throw new Error('Conflicting skill assets; neither source was overwritten');
      } else {
        fs.writeFileSync(to, bytes, { flag: 'wx', mode: 0o600 });
      }
    } else throw new Error('Unsupported skill asset type');
  }
  for (const move of target.manifest.assetMoves) {
    const relative = path.posix.relative(options.runtimeRoot, move.to);
    if (!relative || relative.startsWith('..') || path.posix.isAbsolute(relative)) throw new Error('Invalid skill destination');
    if (!fs.existsSync(move.from)) {
      assets.push({ ...move, status: 'source-directory-absent' });
      continue;
    }
    copySkills(move.from, path.join(output, ...relative.split('/')));
    assets.push({ ...move, status: 'staged' });
  }
  const manifest = { ...target.manifest, assetMoves: assets };
  fs.writeFileSync(path.join(output, 'manifest.private.json'), JSON.stringify(manifest, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 });
  return manifest;
}

if (require.main === module) {
  try {
    if (process.argv.length !== 5) throw new Error('Usage: target.cjs <resolved-private.json> <private-options.json> <new-stage-directory>');
    writeTarget(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), process.argv[4],
      JSON.parse(fs.readFileSync(process.argv[3], 'utf8')));
    console.log('Private v4 candidate and skill assets staged; no live configuration, jobs or credentials changed.');
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid private input JSON' : error.message);
    process.exitCode = 1;
  }
}

module.exports = { createTarget, writeTarget };
