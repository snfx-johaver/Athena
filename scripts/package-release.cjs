'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { createGzip } = require('node:zlib');
const { validateManifest } = require('../lib/platformRelease');
const { archiveImageId } = require('../lib/platformReleaseArchive');
const { compatibleSourceBuilds } = require('../lib/buildIdentity');

async function main() {
  const [notesFile, output] = process.argv.slice(2);
  const version = require('../package.json').version;
  const repository = process.env.GITHUB_REPOSITORY;
  if (!notesFile || !output || !/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+$/.test(repository || '')) {
    throw new Error('Release notes, new output directory and GITHUB_REPOSITORY required');
  }
  const privateKey = crypto.createPrivateKey(process.env.ATHENA_RELEASE_SIGNING_KEY || '');
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Ed25519 release signing key required');
  const publicKey = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const tagSha = execFileSync('git', ['rev-parse', `v${version}^{commit}`], { encoding: 'utf8' }).trim();
  if (sha !== tagSha) throw new Error('Only the exact release-tag tree may be packaged');
  const sourceCompatibility = compatibleSourceBuilds({ sourceRevision: sha });
  const notes = fs.readFileSync(notesFile, 'utf8');
  if (notes.length > 16000) throw new Error('Release notes exceed signed manifest limit');
  fs.mkdirSync(output, { mode: 0o700 });
  const command = args => execFileSync('docker', args, { stdio: 'inherit', timeout: 30 * 60000 });
  async function image(role, dockerfile, packageFile) {
    const tag = `athena-release-${role}:${version}`;
    command(['build', '--build-arg', `ATHENA_SOURCE_REVISION=${sha}`,
      '--build-arg', `ATHENA_COMPATIBLE_SOURCE_BUILDS=${JSON.stringify(sourceCompatibility)}`,
      '--label', `org.opencontainers.image.revision=${sha}`, '--label',
      `org.opencontainers.image.version=${version}`, '-f', dockerfile, '-t', tag, '.']);
    const actualVersion = execFileSync('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'node', tag,
      '-p', `require('${packageFile}').version`], { encoding: 'utf8', timeout: 30000 }).trim();
    if (actualVersion !== version) throw new Error('Packaged image version mismatch');
    const id = execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}', tag], { encoding: 'utf8' }).trim();
    if (!/^sha256:[a-f0-9]{64}$/.test(id)) throw new Error('Invalid image identity');
    const name = `athena-${role}.tar.gz`, file = path.join(output, name);
    const child = spawn('docker', ['save', tag], { stdio: ['ignore', 'pipe', 'inherit'] });
    const completion = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error('Docker image export failed')));
    });
    await Promise.all([completion, pipeline(child.stdout, createGzip({ level: 1 }),
      fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }))]);
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return { image: id, archive: { name, bytes: fs.statSync(file).size, sha256: hash.digest('hex'),
      image: archiveImageId(file, tag) } };
  }
  const app = await image('app', 'Dockerfile', '/app/package.json');
  const operator = await image('operator', 'apps/operator/Dockerfile', '/opt/athena/package.json');
  const release = { schemaVersion: 2, version, minimumVersion: '5.57.3', repository: `github.com/${repository}`.toLowerCase(),
    ...app, operator, migrationRequired: true, notes, publishedAt: new Date().toISOString(), warnings: [
      'Existing deployments need the GitHub archive-capable host executor before applying this release.',
      'Operator image replacement remains a separately reviewed installation operation.',
    ] };
  const envelope = { release, signature: crypto.sign(null, Buffer.from(JSON.stringify(release)), privateKey).toString('base64') };
  validateManifest(envelope, { url: `https://api.github.com/repos/${repository}/releases/latest`,
    repository: release.repository, publicKey });
  fs.writeFileSync(path.join(output, 'athena-release.json'), JSON.stringify(envelope, null, 2) + '\n', { flag: 'wx' });
  fs.writeFileSync(path.join(output, 'release-public.pem'), publicKey, { flag: 'wx' });
  console.log(`Signed ${version}: app and operator archives are complete`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
