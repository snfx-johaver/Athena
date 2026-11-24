'use strict';

// Host-only, explicitly reviewed bootstrap; never an application request API.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { atomicJson, readJson } = require('../lib/updateSpool');
const host = require('./athena-host');
const { validateReview, applicationInvariant, createExistingDriver } = require('./athena-existing-driver');
const { updateJob } = require('../apps/operator/updates');

const ID = /^[a-f0-9]{64}$/, IMAGE = /^sha256:[a-f0-9]{64}$/;
const seal = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ANCHOR_COMMAND = "process.title='athena-migration-anchor';setInterval(()=>{},60000);setTimeout(()=>process.exit(124),5400000)";
const TOOLS = [
  'scripts/athena-host.js', 'scripts/athena-existing-driver.js', 'scripts/athena-existing-migration.cjs',
  'scripts/app-deployment-readiness.cjs', 'scripts/openclaw-native-cli.cjs', 'scripts/openclaw-native-cli-runner.cjs',
  'apps/operator/updates.js', 'apps/operator/runtime.js', 'lib/updateSpool.js',
  'lib/platformRelease.js', 'lib/platformReleaseArchive.js',
  'integrations/openclaw/guidance-sync.cjs', 'integrations/openclaw/configure-model-efficiency.cjs',
];
function insist(value, message) { if (!value) throw new Error(message); }
function toolHashes() {
  return Object.fromEntries(TOOLS.map(file => [file, host.digest(path.join(__dirname, '..', file))]));
}
function privateInput(file, grants, publicKey = false) {
  insist(typeof file === 'string' && path.isAbsolute(file)
    && grants.some(root => file.startsWith(root + path.sep)) && fs.realpathSync(file) === file,
  'Input must be canonical and inside the existing reviewed helper mount grants');
  const stat = fs.lstatSync(file);
  insist(stat.isFile() && !stat.isSymbolicLink() && (process.platform !== 'linux'
    || (stat.uid === process.getuid() && (publicKey || (stat.mode & 0o077) === 0))),
  'Migration input must remain host-owned and private');
  return { path: file, sha256: host.digest(file), publicKey };
}
function validateMigration(before, review, runtime, operator) {
  insist(before.driver === 'existing-compose' && [undefined, 1].includes(before.existing?.schemaVersion),
    'Bootstrap requires an explicitly reviewed legacy existing deployment');
  validateReview(before);
  insist(review && Object.keys(review).sort().join(',') === 'checkpoint,host,operator,roles'
    && review.host?.existing?.schemaVersion === 2 && host.CHECKPOINT.test(review.checkpoint),
  'Explicit v2 review, every legacy role and a new checkpoint name required');
  validateReview(review.host);
  const old = before.existing, next = review.host.existing;
  const left = { ...before }, right = { ...review.host };
  delete left.existing; delete right.existing;
  insist(isDeepStrictEqual(left, right), 'Migration cannot change release or host authority');
  insist(runtime?.reviewHash === seal(old) && ID.test(runtime.appContainerId)
    && typeof runtime.databaseOid === 'string' && /^\d+$/.test(runtime.databaseOid), 'Original runtime binding required');
  for (const field of ['service', 'appContainerId', 'applicationSha256', 'projectDirectory', 'composeFiles',
    'mounts', 'checkpointParents', 'environmentTransition', 'retainedContainers']) {
    insist(isDeepStrictEqual(old[field], next[field]), 'Unrelated app/data/recovery boundary changed');
  }
  insist(isDeepStrictEqual(old.files.map(value => value.path), next.files.map(value => value.path)),
    'Configuration file inventory cannot change');
  const oldDb = { ...old.database }, nextDb = { ...next.database };
  delete oldDb.containerId; delete nextDb.serviceKey; oldDb.oid = runtime.databaseOid;
  insist(isDeepStrictEqual(oldDb, nextDb), 'Stable database identity changed');
  insist(Array.isArray(review.roles) && review.roles.length === old.preservedContainers.length
    && review.roles.every(role => role && Object.keys(role).sort().join(',') === 'oldContainerId,serviceKey')
    && isDeepStrictEqual(review.roles.map(role => role.oldContainerId).sort(), [...old.preservedContainers].sort())
    && new Set(review.roles.map(role => role.serviceKey)).size === review.roles.length
    && review.roles.every(role => next.independentServices.some(service => service.key === role.serviceKey))
    && review.roles.find(role => role.oldContainerId === old.database.containerId)?.serviceKey === next.database.serviceKey
    && review.roles.find(role => role.oldContainerId === old.nativeGate.containerId)?.serviceKey === next.nativeGate.serviceKey,
  'Every legacy ID needs an explicit role mapping; vanished IDs cannot be guessed');
  const selected = review.operator;
  insist(selected && Object.keys(selected).sort().join(',') === 'composeFile,configFile,image,name'
    && IMAGE.test(selected.image) && operator?.Name === '/' + selected.name && ID.test(operator.Id)
    && IMAGE.test(operator.Image) && selected.image !== operator.Image && operator.State?.Running === true
    && operator.Config?.Labels?.['com.docker.compose.project'] === before.project
    && operator.Config.Labels['com.docker.compose.service'] === 'operator',
  'Separately reviewed immutable operator replacement required');
  const role = next.independentServices.find(service => service.selector.name === selected.name);
  insist(role && next.independentServices.every(service =>
    review.roles.some(mapped => mapped.serviceKey === service.key) || service.key === role.key),
  'Only the selected operator may be added to the legacy role inventory');
  if (old.preservedContainers.includes(operator.Id)) insist(review.roles.find(mapped =>
    mapped.oldContainerId === operator.Id)?.serviceKey === role.key, 'Operator role mapping mismatch');
  return review;
}
function operatorDocument(text, image) {
  const doc = require('yaml').parseDocument(text, { uniqueKeys: true });
  insist(!doc.errors.length && !doc.warnings.length, 'Invalid operator Compose document');
  const original = doc.toJS({ maxAliasCount: 0 });
  insist(typeof original?.services?.operator?.image === 'string', 'Existing operator image field required');
  doc.setIn(['services', 'operator', 'image'], image);
  const changed = doc.toJS({ maxAliasCount: 0 });
  changed.services.operator.image = original.services.operator.image;
  insist(isDeepStrictEqual(changed, original), 'Only the operator image may change');
  return doc.toString();
}
function composeReview(plan, run, replacement) {
  let files = plan.composeFiles;
  if (replacement) {
    const candidate = path.join(path.dirname(plan.file), 'operator-candidate.yaml');
    fs.writeFileSync(candidate, operatorDocument(fs.readFileSync(plan.review.operator.composeFile, 'utf8'),
      plan.review.operator.image), { flag: 'wx', mode: 0o600 });
    files = files.map(file => file === plan.review.operator.composeFile ? candidate : file);
  }
  const value = JSON.parse(run('docker', ['compose', '--project-name', plan.review.host.project,
    '--project-directory', plan.directory, ...files.flatMap(file => ['-f', file]), 'config', '--format', 'json']));
  insist(value?.services?.operator && typeof value.services.operator.image === 'string', 'Resolved operator Compose service required');
  if (replacement) insist(value.services.operator.image === plan.review.operator.image, 'Selected image is overridden by another Compose input');
  value.services.operator.image = '<reviewed-operator-image>';
  return seal(value);
}
function qualify(image, run, expected) {
  insist(run('docker', ['image', 'inspect', '--format', '{{.Id}}', image]) === image, 'Exact local operator image required');
  const source = `const fs=require('fs'),crypto=require('crypto');
    require('/opt/athena/scripts/athena-existing-migration.cjs');
    require('/opt/athena/node_modules/yaml').parseDocument('services: {}');
    console.log(JSON.stringify({node:process.versions.node,tools:Object.fromEntries(${JSON.stringify(TOOLS)}
      .map(p=>[p,crypto.createHash('sha256').update(fs.readFileSync('/opt/athena/'+p)).digest('hex')]))}));`;
  const result = JSON.parse(run('docker', ['run', '--rm', '--network', 'none', '--read-only',
    '--entrypoint', 'node', image, '-e', source]));
  const [major, minor] = (result.node || '').split('.').map(Number);
  insist((major > 24 || (major === 24 && minor >= 20)) && isDeepStrictEqual(result.tools, expected),
    'Operator image lacks the exact new helper closure/parser or supported Node');
}
function readPlan(file, sha) {
  insist(ID.test(sha) && host.digest(file) === sha, 'Migration plan changed after approval');
  const plan = readJson(file);
  insist(plan?.schemaVersion === 1 && /^[a-f0-9-]{36}$/.test(plan.id)
    && file === path.join(plan.root, 'recovery', `review-migration-${plan.id}`, 'plan.json')
    && plan.file === file, 'Invalid scoped migration plan');
  privateInput(file, [plan.root]);
  insist(isDeepStrictEqual(plan.tools, toolHashes()), 'Bootstrap source changed after review');
  return plan;
}
function checkFiles(plan) {
  for (const input of plan.files) insist(privateInput(input.path, plan.grants, input.publicKey).sha256 === input.sha256,
    'Private configuration changed after review');
}
function snapshot(plan, run, createDriver) {
  const root = path.join(path.dirname(plan.file), `validation-${crypto.randomUUID()}`);
  fs.mkdirSync(root, { mode: 0o700 });
  for (const name of ['requests', 'status', 'recovery']) fs.mkdirSync(path.join(root, name), { mode: 0o700 });
  atomicJson(path.join(root, 'existing-runtime.json'), {
    ...readJson(path.join(plan.root, 'existing-runtime.json')), reviewHash: seal(plan.review.host.existing),
  });
  fs.copyFileSync(path.join(plan.root, 'active-image.json'), path.join(root, 'active-image.json'));
  fs.chmodSync(path.join(root, 'active-image.json'), 0o600);
  const config = { ...host.loadConfig(plan.hostFile), ...plan.review.host, root };
  const driver = createDriver ? createDriver(config) : createExistingDriver(config, run, host.digest,
    host.createDockerDriver(config, run), host.waitForHealth);
  const installed = driver.preflight(), native = driver.nativeIdentity(), services = driver.reviewedServices();
  return { installed, native, services, credential: path.join(root, 'native-gate-secret.json') };
}
function prepare(hostFile, reviewFile, { run = host.command, createDriver } = {}) {
  const before = readJson(hostFile), config = host.loadConfig(hostFile);
  const root = config.root, review = readJson(reviewFile);
  const grants = [...new Set([root, ...(before.existing.checkpointParents || [])])];
  privateInput(hostFile, grants); privateInput(reviewFile, [root]);
  insist(!['host.lock', 'existing-operation.json', 'review-migration.json'].some(name =>
    fs.existsSync(path.join(root, 'recovery', name))) && !fs.existsSync(path.join(root, 'existing-migration.json')),
  'Existing transaction/migration must be completed before bootstrap');
  const journal = readJson(path.join(root, 'status', 'operation.json'));
  insist(!journal || !['running', 'recovery_required', 'rollback_failed'].includes(journal.state), 'Unresolved app recovery');
  const operator = JSON.parse(run('docker', ['inspect', review?.operator?.name]))[0];
  validateMigration(before, review, readJson(path.join(root, 'existing-runtime.json')), operator);
  const job = updateJob(config, hostFile, operator);
  insist(job.args.some(value => value.startsWith('type=bind,source=') && (() => {
    const source = value.slice('type=bind,source='.length).split(',')[0];
    return root === source || root.startsWith(source + path.sep);
  })()), 'Existing helper root grant required');
  const composeFiles = operator.Config.Labels['com.docker.compose.project.config_files']?.split(',');
  const directory = operator.Config.Labels['com.docker.compose.project.working_dir'];
  insist(Array.isArray(composeFiles) && composeFiles.includes(review.operator.composeFile)
    && new Set(composeFiles).size === composeFiles.length && path.isAbsolute(directory), 'Original operator Compose inputs required');
  const target = operator.Config.Env.find(value => value.startsWith('ATHENA_OPERATOR_CONFIG='))?.slice('ATHENA_OPERATOR_CONFIG='.length)
    || '/config/operator.json';
  const mounts = operator.Mounts.filter(mount => target === mount.Destination || target.startsWith(mount.Destination + '/'));
  insist(mounts.length === 1 && path.join(mounts[0].Source, path.relative(mounts[0].Destination, target)) === review.operator.configFile,
    'Operator configuration must match its actual persistent mount');
  const selected = require('../apps/operator/runtime').configuration(readJson(review.operator.configFile));
  insist(selected.capabilities.updates && selected.updates.hostConfig === hostFile, 'Exact existing update lane required');
  insist(selected.capabilities.moduleDeployment !== true, 'Suspend the independent module-deployment lane before migration');
  const id = crypto.randomUUID(), dir = path.join(root, 'recovery', `review-migration-${id}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  const file = path.join(dir, 'plan.json');
  const inputs = [...new Set([hostFile, reviewFile, path.join(root, 'existing-runtime.json'), path.join(root, 'active-image.json'),
    ...before.existing.files.map(value => value.path), ...composeFiles, review.operator.configFile,
    ...(fs.existsSync(path.join(root, 'native-gate-secret.json')) ? [path.join(root, 'native-gate-secret.json')] : [])])];
  const plan = { schemaVersion: 1, id, file, root, hostFile, grants, review,
    operator: { Id: operator.Id, Image: operator.Image, Config: { Labels: operator.Config.Labels } },
    composeFiles, directory, files: inputs.map(input => privateInput(input, grants)),
    tools: toolHashes(), anchorName: `${config.project}-migration-${id}`, expiresAt: new Date(Date.now() + 1800000).toISOString() };
  plan.files.push(privateInput(path.join(root, 'release-public.pem'), grants, true));
  qualify(review.operator.image, run, plan.tools);
  const current = snapshot(plan, run, createDriver);
  const runtime = readJson(path.join(root, 'existing-runtime.json'));
  const app = JSON.parse(run('docker', ['inspect', runtime.appContainerId]))[0];
  insist(app?.State?.Running && app.Image === current.installed.image, 'Original app must remain running');
  plan.app = { id: app.Id, image: app.Image, startedAt: app.State.StartedAt, configurationSha256: seal(applicationInvariant(app)) };
  plan.before = { installed: current.installed, native: current.native, services: current.services };
  operatorDocument(fs.readFileSync(review.operator.composeFile, 'utf8'), review.operator.image);
  plan.composeSha256 = composeReview(plan, run);
  insist(composeReview(plan, run, true) === plan.composeSha256, 'Resolved Compose changes more than the reviewed operator image');
  insist(!fs.existsSync(path.join(root, 'recovery', review.checkpoint)), 'A new checkpoint name is required');
  insist(Buffer.byteLength(JSON.stringify(plan, null, 2) + '\n') <= 65536, 'Migration plan exceeds private record limit');
  atomicJson(file, plan);
  return { file, sha256: host.digest(file) };
}
function anchorArgs(plan) {
  return ['create', '--name', plan.anchorName, '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--pids-limit', '32', '--memory', '128m', '--label', `com.athena.project=${plan.review.host.project}`,
    '--label', 'com.athena.role=migration-anchor', '--entrypoint', 'node',
    plan.review.operator.image, '-e', ANCHOR_COMMAND];
}
function validateAnchor(plan, anchor, allowStopped = false) {
  insist(ID.test(anchor?.Id) && anchor.Name === '/' + plan.anchorName && anchor.Image === plan.review.operator.image
    && typeof anchor.State?.Running === 'boolean' && (allowStopped || anchor.State.Running)
    && anchor.HostConfig?.NetworkMode === 'none' && anchor.HostConfig.ReadonlyRootfs === true
    && anchor.HostConfig.Privileged === false && isDeepStrictEqual(anchor.HostConfig.CapDrop, ['ALL'])
    && anchor.HostConfig.PidMode === '' && anchor.HostConfig.Memory === 128 * 1024 * 1024 && anchor.HostConfig.PidsLimit === 32
    && !anchor.HostConfig.CapAdd?.length && anchor.Mounts?.length === 0
    && isDeepStrictEqual(anchor.Config?.Entrypoint, ['node'])
    && isDeepStrictEqual(anchor.Config.Cmd, ['-e', ANCHOR_COMMAND]),
  'Exact no-authority migration PID anchor required');
}
function writerJob(plan, anchor, sha, action = 'apply') {
  validateAnchor(plan, anchor);
  insist(['apply', 'recover-checkpoint'].includes(action), 'Invalid scoped migration writer action');
  const job = updateJob(plan.review.host, plan.hostFile, plan.operator);
  job.args[0] = 'create'; job.args.splice(job.args.indexOf('--rm'), 1);
  job.args[job.args.indexOf('--pid') + 1] = `container:${anchor.Id}`;
  job.args.splice(job.args.indexOf('--entrypoint'), 0, '--memory', '256m', '--pids-limit', '128');
  job.args.splice(-4, 4, plan.review.operator.image, '/opt/athena/scripts/athena-existing-migration.cjs', action, plan.file, sha);
  return job;
}
function validateWriter(plan, receipt, writer, running, action) {
  const actualAction = action || writer?.Config?.Cmd?.[1];
  insist(['apply', 'recover-checkpoint'].includes(actualAction) && writer?.Id === receipt.writerId
    && writer.Image === plan.review.operator.image && writer.State?.Running === running
    && writer.HostConfig?.PidMode === `container:${receipt.anchorId}`
    && isDeepStrictEqual(writer.Config.Entrypoint, ['node'])
    && isDeepStrictEqual(writer.Config.Cmd, ['/opt/athena/scripts/athena-existing-migration.cjs', actualAction, plan.file, receipt.planHash]),
  'Exact migration writer identity/command/PID context required');
}
function receiptPath(plan) { return path.join(plan.root, 'recovery', 'review-migration.json'); }
function dispatch(file, sha, run = host.command) {
  const plan = readPlan(file, sha);
  insist(Date.now() <= Date.parse(plan.expiresAt), 'Migration plan approval expired; prepare a fresh plan');
  checkFiles(plan);
  insist(!fs.existsSync(receiptPath(plan)) && !fs.existsSync(path.join(plan.root, 'recovery', 'host.lock')),
    'Migration/transaction already active; inspect its receipt');
  qualify(plan.review.operator.image, run, plan.tools);
  const anchorId = run('docker', anchorArgs(plan));
  insist(ID.test(anchorId), 'Anchor creation returned no exact identity');
  atomicJson(receiptPath(plan), { schemaVersion: 1, id: plan.id, plan: file, planHash: sha, phase: 'anchor_created', anchorId });
  run('docker', ['start', anchorId]);
  const anchor = JSON.parse(run('docker', ['inspect', anchorId]))[0];
  const job = writerJob(plan, anchor, sha), writerId = run('docker', job.args);
  insist(ID.test(writerId), 'Writer creation returned no exact identity');
  atomicJson(receiptPath(plan), { ...readJson(receiptPath(plan)), writerId, phase: 'queued',
    anchorStartedAt: anchor.State.StartedAt, deadlineAt: new Date(Date.now() + 3600000).toISOString() });
  atomicJson(path.join(plan.root, 'status', 'executor.json'), { ready: false, checkedAt: new Date().toISOString() }, 0o644);
  run('docker', ['start', writerId]);
  return { id: plan.id, phase: 'queued' };
}
async function apply(file, sha, { run = host.command, createDriver, createUpdater = host.createHostUpdater } = {}) {
  const plan = readPlan(file, sha), receipt = readJson(receiptPath(plan));
  insist(receipt?.id === plan.id && receipt.planHash === sha && receipt.phase === 'queued', 'Exact one-shot queued migration required');
  const anchor = JSON.parse(run('docker', ['inspect', receipt.anchorId]))[0];
  validateAnchor(plan, anchor);
  insist(anchor.State.StartedAt === receipt.anchorStartedAt, 'Migration anchor restarted');
  const writer = JSON.parse(run('docker', ['inspect', receipt.writerId]))[0];
  validateWriter(plan, receipt, writer, true, 'apply');
  const state = { ...receipt, writerPid: process.pid };
  const record = phase => { state.phase = phase; atomicJson(receiptPath(plan), state); };
  const unboundedRun = run;
  run = (program, args, options = {}) => {
    const remaining = Date.parse(state.deadlineAt) - Date.now();
    insist(remaining > 0, 'Migration writer deadline exceeded');
    return unboundedRun(program, args, { ...options, timeout: Math.min(options.timeout || 300000, remaining) });
  };
  try {
    await host.withHostLock(plan.root, async () => {
      state.lockAcquired = true;
      record('validating'); checkFiles(plan);
      qualify(plan.review.operator.image, run, plan.tools);
      insist(composeReview(plan, run) === plan.composeSha256, 'Resolved operator configuration drifted after review');
      const before = snapshot(plan, run, createDriver);
      insist(isDeepStrictEqual({ installed: before.installed, native: before.native, services: before.services }, plan.before),
        'App/native/service identity changed after review');
      const app = JSON.parse(run('docker', ['inspect', plan.app.id]))[0];
      insist(app.State.Running && app.Image === plan.app.image && app.State.StartedAt === plan.app.startedAt
        && seal(applicationInvariant(app)) === plan.app.configurationSha256, 'App changed after review');
      record('preserving');
      for (const [index, input] of plan.files.entries()) {
        const target = path.join(path.dirname(file), `original-${index}`);
        fs.copyFileSync(input.path, target, fs.constants.COPYFILE_EXCL); fs.chmodSync(target, 0o600);
        insist(host.digest(target) === input.sha256, 'Original private configuration copy mismatch');
        const fd = fs.openSync(target, 'r+');
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
      for (const [name, image] of [['operator', plan.operator.Image], ['app', plan.app.image]]) {
        const archive = path.join(path.dirname(file), `${name}-image.tar`);
        run('docker', ['save', image], { outputFile: archive });
        insist(fs.statSync(archive).size > 0, 'Empty preserved image');
        run('tar', ['-tf', archive], { capture: false });
        state[`${name}ImageSha256`] = host.digest(archive);
      }
      checkFiles(plan); record('operator_replacement');
      const next = path.join(path.dirname(file), 'operator-next.yaml');
      fs.writeFileSync(next, operatorDocument(fs.readFileSync(plan.review.operator.composeFile, 'utf8'),
        plan.review.operator.image), { flag: 'wx', mode: 0o600 });
      const fd = fs.openSync(next, 'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(next, plan.review.operator.composeFile);
      if (process.platform !== 'win32') {
        const directory = fs.openSync(path.dirname(plan.review.operator.composeFile), 'r');
        try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
      }
      run('docker', ['compose', '--project-name', plan.review.host.project, '--project-directory', plan.directory,
        ...plan.composeFiles.flatMap(value => ['-f', value]), 'up', '-d', '--no-deps', '--no-build', '--force-recreate', 'operator'],
      { timeout: 1200000 });
      const after = snapshot(plan, run, createDriver);
      const role = plan.review.host.existing.independentServices.find(service => service.selector.name === plan.review.operator.name).key;
      insist(isDeepStrictEqual(before.services.filter(service => service.key !== role), after.services.filter(service => service.key !== role))
        && isDeepStrictEqual(before.native, after.native) && isDeepStrictEqual(before.installed, after.installed),
      'Unrelated service/native/app changed during replacement');
      const replacement = JSON.parse(run('docker', ['inspect', plan.review.operator.name]))[0];
      insist(replacement.Id !== plan.operator.Id && replacement.Image === plan.review.operator.image && replacement.State.Running,
        'Exact qualified replacement operator is not running');
      record('publishing_review');
      const runtime = readJson(path.join(plan.root, 'existing-runtime.json'));
      atomicJson(plan.hostFile, plan.review.host);
      atomicJson(path.join(plan.root, 'existing-runtime.json'), { ...runtime, reviewHash: seal(plan.review.host.existing) });
      const credential = readJson(after.credential);
      insist(credential, 'Fresh native credential cache missing');
      atomicJson(path.join(plan.root, 'native-gate-secret.json'), credential);
      record('needs_checkpoint');
    });
    const config = host.loadConfig(plan.hostFile);
    const driver = createDriver ? createDriver(config) : createExistingDriver(config, run, host.digest,
      host.createDockerDriver(config, run), host.waitForHealth);
    const updater = createUpdater(config, driver, undefined, { migrationId: plan.id });
    await updater.backup(plan.review.checkpoint);
    const { manifest } = updater.validateCheckpoint(plan.review.checkpoint);
    const installed = driver.preflight();
    insist(manifest.existingReviewSha256 === seal(config.existing) && manifest.image === plan.app.image
      && manifest.version === plan.before.installed.version && installed.image === plan.app.image
      && installed.version === manifest.version, 'New v2 checkpoint/running app identity mismatch');
    insist(Date.now() <= Date.parse(state.deadlineAt), 'Migration writer deadline exceeded');
    record('ready');
    return { phase: 'ready', checkpoint: plan.review.checkpoint };
  } catch (error) {
    state.interruptedPhase = state.phase;
    record('failed_unknown');
    throw error;
  }
}
function inspectReceipt(file, sha, run = host.command) {
  const plan = readPlan(file, sha), receipt = readJson(receiptPath(plan));
  insist(receipt?.id === plan.id && receipt.planHash === sha, 'Missing/mismatched migration receipt');
  if (receipt.phase === 'ready') {
    const writer = JSON.parse(run('docker', ['inspect', receipt.writerId]))[0];
    validateWriter(plan, receipt, writer, false);
    insist(writer.State.ExitCode === 0, 'Ready receipt has no successfully exited exact writer');
    const { manifest } = host.createHostUpdater(host.loadConfig(plan.hostFile)).validateCheckpoint(plan.review.checkpoint);
    insist(manifest.existingReviewSha256 === seal(plan.review.host.existing), 'New checkpoint binding changed');
  }
  return { id: receipt.id, phase: receipt.phase, interruptedPhase: receipt.interruptedPhase, checkpoint: plan.review.checkpoint };
}
function cleanup(file, sha, run = host.command) {
  const plan = readPlan(file, sha), status = inspectReceipt(file, sha, run), receipt = readJson(receiptPath(plan));
  insist(status.phase === 'ready' && !fs.existsSync(path.join(plan.root, 'recovery', 'host.lock')), 'Only completed migration helpers can be cleaned up');
  const anchor = JSON.parse(run('docker', ['inspect', receipt.anchorId]))[0];
  validateAnchor(plan, anchor, true);
  insist(anchor.State.StartedAt === receipt.anchorStartedAt, 'Cleanup anchor identity changed');
  for (const id of receipt.previousWriterIds || []) {
    const writer = JSON.parse(run('docker', ['inspect', id]))[0];
    validateWriter(plan, { ...receipt, writerId: id }, writer, false);
  }
  for (const id of [...(receipt.previousWriterIds || []), receipt.writerId]) run('docker', ['rm', id]);
  if (anchor.State.Running) run('docker', ['stop', '--timeout', '10', receipt.anchorId]);
  run('docker', ['rm', receipt.anchorId]);
  atomicJson(receiptPath(plan), { ...receipt, helpersRemoved: true });
  return { phase: 'ready', helpersRemoved: true };
}
function recover(file, sha, run = host.command) {
  const plan = readPlan(file, sha), receipt = readJson(receiptPath(plan));
  insist(receipt?.id === plan.id && receipt.planHash === sha && receipt.phase !== 'ready'
    && (receipt.phase === 'needs_checkpoint' || receipt.interruptedPhase === 'needs_checkpoint'),
  'Only published-review checkpoint interruption supports scoped recovery; inspect unknown replacement/publication effects');
  privateInput(receiptPath(plan), [plan.root]);
  const anchor = JSON.parse(run('docker', ['inspect', receipt.anchorId]))[0];
  validateAnchor(plan, anchor, true);
  insist(anchor.State.StartedAt === receipt.anchorStartedAt, 'Recovery anchor context changed');
  const writer = JSON.parse(run('docker', ['inspect', receipt.writerId]))[0];
  insist(writer.State.Running === false, 'Migration writer still running');
  validateWriter(plan, receipt, writer, false);
  insist((receipt.previousWriterIds || []).length < 5, 'Migration recovery attempt bound reached; inspect before further action');
  const config = host.loadConfig(plan.hostFile);
  insist(isDeepStrictEqual(config.existing, plan.review.host.existing), 'Published review changed before recovery');
  const lock = path.join(plan.root, 'recovery', 'host.lock');
  if (fs.existsSync(lock)) {
    privateInput(lock, [plan.root]);
    insist(receipt.lockAcquired === true && Number(fs.readFileSync(lock, 'utf8')) === receipt.writerPid,
      'Lock does not belong to the exact stopped migration writer');
    fs.unlinkSync(lock);
  }
  if (!anchor.State.Running) run('docker', ['start', anchor.Id]);
  const currentAnchor = JSON.parse(run('docker', ['inspect', anchor.Id]))[0];
  const job = writerJob(plan, currentAnchor, sha, 'recover-checkpoint');
  const writerId = run('docker', job.args);
  insist(ID.test(writerId), 'Recovery writer creation returned no exact identity');
  atomicJson(path.join(path.dirname(file), `attempt-${receipt.writerId}.json`), receipt);
  atomicJson(receiptPath(plan), { ...receipt, previousWriterIds: [...(receipt.previousWriterIds || []), receipt.writerId], writerId,
    phase: 'recovery_queued', anchorStartedAt: currentAnchor.State.StartedAt,
    deadlineAt: new Date(Date.now() + 3600000).toISOString() });
  run('docker', ['start', writerId]);
  return { phase: 'recovery_queued', id: plan.id };
}
async function recoverCheckpoint(file, sha, { run = host.command, createDriver, createUpdater = host.createHostUpdater } = {}) {
  const plan = readPlan(file, sha), receipt = readJson(receiptPath(plan));
  insist(receipt?.id === plan.id && receipt.planHash === sha && receipt.phase === 'recovery_queued', 'Exact recovery receipt required');
  const anchor = JSON.parse(run('docker', ['inspect', receipt.anchorId]))[0];
  validateAnchor(plan, anchor);
  insist(anchor.State.StartedAt === receipt.anchorStartedAt, 'Recovery anchor restarted');
  const writer = JSON.parse(run('docker', ['inspect', receipt.writerId]))[0];
  validateWriter(plan, receipt, writer, true, 'recover-checkpoint');
  const unboundedRun = run;
  run = (program, args, options = {}) => {
    const remaining = Date.parse(receipt.deadlineAt) - Date.now();
    insist(remaining > 0, 'Recovery writer deadline exceeded');
    return unboundedRun(program, args, { ...options, timeout: Math.min(options.timeout || 300000, remaining) });
  };
  const record = phase => atomicJson(receiptPath(plan), { ...receipt, writerPid: process.pid, lockAcquired: true,
    phase, ...(phase === 'failed_unknown' ? { interruptedPhase: 'needs_checkpoint' } : {}) });
  try {
    const config = host.loadConfig(plan.hostFile);
    insist(isDeepStrictEqual(config.existing, plan.review.host.existing), 'Recovery review mismatch');
    const replacement = JSON.parse(run('docker', ['inspect', plan.review.operator.name]))[0];
    insist(replacement.Image === plan.review.operator.image && replacement.State.Running, 'Replacement operator drifted');
    const driver = createDriver ? createDriver(config) : createExistingDriver(config, run, host.digest,
      host.createDockerDriver(config, run), host.waitForHealth);
    const updater = createUpdater(config, driver, undefined, { migrationId: plan.id });
    const journal = readJson(path.join(plan.root, 'status', 'operation.json'));
    insist(journal?.checkpoint === plan.review.checkpoint && journal.originalImage === plan.app.image
      && journal.originalVersion === plan.before.installed.version, 'Recovery journal is not this migration checkpoint');
    record('needs_checkpoint');
    if (journal.state !== 'checkpoint_created') {
      insist((journal.interruptedPhase || journal.phase) === 'backup', 'Recovery cannot guess post-migration effects');
      await updater.recoverOriginal();
      const partial = path.join(plan.root, 'recovery', plan.review.checkpoint);
      if (fs.existsSync(partial)) fs.renameSync(partial, path.join(path.dirname(file), `partial-checkpoint-${crypto.randomUUID()}`));
      await updater.backup(plan.review.checkpoint);
    }
    const installed = driver.preflight();
    const { manifest } = updater.validateCheckpoint(plan.review.checkpoint);
    insist(manifest.existingReviewSha256 === seal(config.existing) && manifest.image === plan.app.image
      && manifest.version === plan.before.installed.version && installed.image === plan.app.image
      && installed.version === manifest.version, 'Recovered checkpoint/running app identity mismatch');
    insist(Date.now() <= Date.parse(receipt.deadlineAt), 'Recovery writer deadline exceeded');
    record('ready');
    return { phase: 'ready', checkpoint: plan.review.checkpoint };
  } catch (error) { record('failed_unknown'); throw error; }
}
async function main() {
  insist(process.platform === 'linux' && process.getuid() === 0, 'Linux host/operator root context required');
  const [action, file, sha] = process.argv.slice(2);
  insist(['prepare', 'dispatch', 'apply', 'status', 'cleanup', 'recover', 'recover-checkpoint'].includes(action) && file && sha,
    'Usage: athena-existing-migration.cjs prepare HOST_JSON REVIEW_JSON | dispatch|status|recover|cleanup PLAN_JSON SHA256');
  const result = action === 'prepare' ? prepare(file, sha) : action === 'dispatch' ? dispatch(file, sha)
    : action === 'apply' ? await apply(file, sha) : action === 'recover-checkpoint' ? await recoverCheckpoint(file, sha)
      : action === 'recover' ? recover(file, sha) : action === 'status' ? inspectReceipt(file, sha) : cleanup(file, sha);
  console.log(JSON.stringify(result));
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { validateMigration, operatorDocument, anchorArgs, validateAnchor, writerJob, prepare, dispatch, apply,
  inspectReceipt, cleanup, recover, recoverCheckpoint };
