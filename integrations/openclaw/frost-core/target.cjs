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
    entry.workspace = `${runtimeRoot}/workspaces/${id}`;
    // Keep existing native auth directories; do not copy credentials between agents.
    entry.agentDir ||= source.agents.entries[id]?.agentDir
      || (id === 'frost-mind' ? source.agents.entries.main?.agentDir : null)
      || `/home/node/.openclaw/agents/${id === 'frost-mind' ? 'main' : id}/agent`;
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
  config.agents.defaults.workspace = config.agents.entries['frost-mind'].workspace;
  files['openclaw.target.private.json'] = JSON.stringify(config, null, 2) + '\n';
  return { config, files, manifest: {
    version: 4, phase: 'frost-v4-native-candidate', productionCutover: false,
    retainedAgents: Object.keys(config.agents.entries), personas: PERSONAS.map(persona => persona.id),
    assetMoves, credentialCopies: [],
    mode: options.mode || 'local',
    handoff: 'stock sessions_spawn only from frost-mind to the six specialists; native completion back to the original parent session and ATHENA turn',
    voiceProfile: 'same frost-mind agent/session/turn; exact social phrases select local 4B with toolsAllow empty and native provider deny-all; greeting request retains only greeting guidance and current phrase',
    voiceQualification: 'Source/stock-contract recovery only; S7 must verify actual selected model, zero wire tools, long-session 4K token fit, original-turn playback and source-verified outcomes',
    dialogue: 'preserve original ATHENA conversation and turn identity; never create a user-visible child conversation',
    boardPolicy: 'preserve existing IDs/slugs/history; re-own through the app migration',
    schedulerPolicy: 'revision-guard existing jobs; preserve IDs, schedules, enabled state and receipts',
    files: Object.fromEntries(Object.entries(files).map(([name, text]) =>
      [name, crypto.createHash('sha256').update(text).digest('hex')])),
    requiresBeforeCutover: [
      'Production stays v5.121.5 until S7; one pg_dump immediately before the authorized S7 deploy, no other backups.',
      'Stage assetMoves, refusing nonidentical skill collisions rather than overwriting either source.',
      'Validate generated config with the installed stock OpenClaw schema; verify effective tool inventories.',
      'Apply existing job owner/message patches with configRevision guards; never recreate/replay jobs.',
      'Confirm native ask_user approvals reach ATHENA before lasting or security actions.',
      'Verify same-agent greeting model override and tool denial; keep live mind thinking off by default, reasoning available through stock turn controls, and background jobs/subagents high.',
      'On a long existing session measure final 4B chat-template input tokens plus max_tokens <=4096, confirm zero tools and report measured VRAM; never raise context on assumptions.',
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
