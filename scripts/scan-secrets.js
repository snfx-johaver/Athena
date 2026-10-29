'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

async function main() {
  const root = path.join(__dirname, '..');
  const { runSecretLint } = await import('secretlint');
  const deleted = new Set(execFileSync('git', ['ls-files', '-z', '--deleted'],
    { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean));
  const files = [...new Set(execFileSync('git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean))]
    .filter(file => {
      const full = path.join(root, file);
      if (deleted.has(file)) return false;
      if (!fs.lstatSync(full).isFile()) throw new Error(`Cannot scan non-regular file: ${file}`);
      return !fs.readFileSync(full).includes(0);
    });
  if (!files.includes('server.js') || !files.includes('package.json')) {
    throw new Error('Secret scan enumeration missed required source files');
  }
  const result = await runSecretLint({
    cliOptions: { cwd: root, filePathOrGlobList: files, noGlob: true, respectGitignore: false },
    engineOptions: { cwd: root, formatter: 'stylish', maskSecrets: true },
  });
  if (result.stderr) throw result.stderr;
  if (result.stdout) console.log(result.stdout);
  if (result.exitStatus !== 0) throw new Error(`Secretlint failed (exit ${result.exitStatus})`);
  console.log(`Offline secrets scan: ${files.length} Git-tracked/unignored text files checked`);
}
main().catch(error => {
  console.error(`Secrets scan failed: ${error.message}`);
  process.exitCode = 1;
});
