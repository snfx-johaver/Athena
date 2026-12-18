'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const script = path.join(repoRoot, 'scripts', 'full-checkpoint-deploy');
const implementation = path.join(repoRoot, 'scripts', 'full-checkpoint-deploy.cjs');

assert(fs.existsSync(script), 'full-checkpoint-deploy entrypoint exists');
assert(fs.existsSync(implementation), 'full-checkpoint-deploy implementation exists');

const text = fs.readFileSync(script, 'utf8');
const code = fs.readFileSync(implementation, 'utf8');
assert(!text.includes('\r'), 'full-checkpoint-deploy wrapper has LF line endings');
assert(!code.includes('\r'), 'full-checkpoint-deploy implementation has LF line endings');
assert(code.includes('REQUIRED_DESTINATIONS'), 'checkpoint inventory is explicit');
assert(code.includes('/app/data'), 'app data mount is included');
assert(code.includes('/app/data/kometa-runner'), 'Kometa runner mount is included');
assert(code.includes('/app/kometa/separator-posters'), 'Kometa poster mount is included');
assert(code.includes('/app/kometa/workit'), 'Kometa workit mount is included');
assert(code.includes('/app/public/uploads'), 'uploads mount is included');
assert(code.includes('/run/athena/requests'), 'request spool mount is included');
assert(code.includes('openclawConfig'), 'OpenClaw config is checkpointed');
assert(code.includes('cronSqlite'), 'cron SQLite is checkpointed');
assert(code.includes('validateManifest'), 'signed release manifest is verified');
assert(code.includes('sha256File'), 'checkpoint/archive hashes are verified');
assert(code.includes('restore-dry-run'), 'non-mutating restore dry-run command exists');
assert(code.includes("docker(['load'"), 'signed image archive is loaded');
assert(code.includes("migrate/platform.js"), 'deploy runs the migration step');
assert(code.includes('rollback'), 'explicit rollback entry point exists');
assert(code.includes('Deploy requires --yes'), 'deploy requires explicit confirmation');

console.log('full-checkpoint-deploy: ok');
