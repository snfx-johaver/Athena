'use strict';

// Host-only, explicitly reviewed adoption of an existing Compose app, never a fresh-install default.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { atomicJson, readJson } = require('../lib/updateSpool');
const { SEMVER } = require('../lib/platformRelease');
const { assertOwnerIdle } = require('../integrations/openclaw/guidance-sync.cjs');
const {
  applicationStateQuery, deploymentDecision, inspectNativeInventory, refusal, unavailableDecision,
} = require('./app-deployment-readiness.cjs');

const ID = /^[a-f0-9]{64}$/;
const HASH = /^[a-f0-9]{64}$/;
const SQL_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const SERVICE_KEY = /^[a-z][a-z0-9_-]{0,63}$/;
const CONTAINER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const seal = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort()
    .map(key => [key, ordered(value[key])]));
  return value;
}
function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}
function preflightStage(stage, check) {
  try {
    return check();
  } catch (cause) {
    const error = cause instanceof Error && Object.isExtensible(cause)
      ? cause : new Error('Preflight check failed', { cause });
    error.preflightStage = stage;
    throw error;
  }
}
function reconcileBeforePreflight(run, root, appId, version, { allowIdleCandidates = false } = {}) {
  requireValue(SEMVER.test(version), 'Invalid installed existing app version');
  let result;
  try {
    result = JSON.parse(run('docker', ['exec', appId, 'node', '-e', `
      const http = require('node:http'), path = require('node:path'), os = require('node:os');
      const request = http.request({ socketPath: path.join(os.tmpdir(), 'athena-graph-activity', 'activity.sock'),
        path: '/api/updates/reconcile-native', method: 'POST', timeout: 120000 }, response => {
        let data = '';
        response.on('data', chunk => { data += chunk; if (data.length > 262144) request.destroy(); });
        response.on('end', () => { if (response.statusCode !== 200) process.exitCode = 1; else process.stdout.write(data); });
      });
      request.on('timeout', () => request.destroy());
      request.on('error', () => { process.exitCode = 1; });
      request.end();
    `], { timeout: 125000 }));
    requireValue(Number.isSafeInteger(result.closed) && result.closed >= 0 && Array.isArray(result.unresolved)
      && result.unresolved.every(item => /^[0-9a-f-]{36}$/i.test(item.id)
        && /^[a-z_]{1,80}$/.test(item.reason)), 'Invalid restart reconciliation result');
  } catch (error) {
    throw Object.assign(refusal('APP_STATE_UNVERIFIABLE', 'Restart reconciliation could not be verified'), { cause: error });
  }
  const idleCandidates = new Set([
    'native_linkage_unknown', 'native_linkage_unknown_or_active',
    'native_observation_unavailable', 'native_evidence_invalid', 'task_changed_or_linkage_unknown',
  ]);
  const blocked = result.unresolved.filter(item => !allowIdleCandidates || !idleCandidates.has(item.reason));
  if (blocked.length) {
    const snapshot = { ...unavailableDecision('NATIVE_TASK_UNCORRELATED'), unresolvedTasks: blocked };
    atomicJson(path.join(root, 'status', 'deployment-readiness.json'), snapshot, 0o644);
    throw Object.assign(new Error('App deployment readiness refused: NATIVE_TASK_UNCORRELATED'), {
      code: 'NATIVE_TASK_UNCORRELATED', readiness: snapshot,
    });
  }
  return result.unresolved;
}
function applicationInvariant(info) {
  const c = info.Config;
  const environment = c.Env.map(line => {
    const i = line.indexOf('=');
    requireValue(i > 0, 'Invalid application environment entry');
    return [line.slice(0, i), line.slice(i + 1)];
  });
  requireValue(new Set(environment.map(([name]) => name)).size === environment.length,
    'Duplicate application environment keys are unsupported');
  return {
    name: info.Name,
    config: { Env: environment.sort(([a], [b]) => a.localeCompare(b)), Entrypoint: c.Entrypoint, Cmd: c.Cmd, User: c.User,
      WorkingDir: c.WorkingDir, ExposedPorts: c.ExposedPorts, StopSignal: c.StopSignal },
    host: { ...info.HostConfig, Binds: info.HostConfig.Binds ? [...info.HostConfig.Binds].sort() : info.HostConfig.Binds,
      Mounts: info.HostConfig.Mounts ? [...info.HostConfig.Mounts].sort((a, b) => a.Target.localeCompare(b.Target)) : info.HostConfig.Mounts,
      OomKillDisable: Boolean(info.HostConfig.OomKillDisable) },
    mounts: info.Mounts.map(m => ({ type: m.Type, source: m.Source, target: m.Destination,
      writable: m.RW, propagation: m.Propagation, name: m.Name || null })).sort((a, b) => a.target.localeCompare(b.target)),
    networks: Object.entries(info.NetworkSettings.Networks).map(([name, n]) => ({
      name, id: n.NetworkID, ipam: n.IPAMConfig,
    })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}
function applicationReviewMatches(invariant, reviewedHash) {
  if (seal(invariant) === reviewedHash) return true;
  const emptyDns = ['Dns', 'DnsOptions', 'DnsSearch'].filter(key =>
    invariant.host[key] === null || Array.isArray(invariant.host[key]) && invariant.host[key].length === 0);
  for (let mask = 0; mask < 2 ** emptyDns.length; mask++) {
    const host = { ...invariant.host };
    emptyDns.forEach((key, index) => { host[key] = mask & 2 ** index ? [] : null; });
    if (seal({ ...invariant, host }) === reviewedHash) return true;
  }
  return false;
}
function independentInvariant(info) {
  const invariant = applicationInvariant(info);
  invariant.config = { ...info.Config, Env: invariant.config.Env };
  return ordered(invariant);
}
function composeInvariant(text, independentImages) {
  let value;
  try {
    const document = require('yaml').parseDocument(text, { uniqueKeys: true });
    requireValue(!document.errors.length && !document.warnings.length, 'Invalid Compose document');
    value = document.toJS({ maxAliasCount: 0 });
  } catch {
    throw new Error('Invalid reviewed Compose document');
  }
  requireValue(value && value.services && !Array.isArray(value.services), 'Compose service map required');
  for (const name of independentImages) {
    requireValue(value.services[name] && typeof value.services[name].image === 'string'
      && value.services[name].image.length > 0, 'Reviewed independent image selection required');
    value.services[name].image = '<independently-owned-image>';
  }
  return ordered(value);
}
function validateReview(config) {
  requireValue(config.restoreDatabaseUser === undefined
    || typeof config.restoreDatabaseUser === 'string' && SQL_NAME.test(config.restoreDatabaseUser),
  'Invalid host-only restore database user');
  const r = config.existing;
  requireValue(r && r.schemaVersion === 2, 'Unsupported existing review version');
  requireValue(r && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(r.service)
    && ID.test(r.appContainerId) && HASH.test(r.applicationSha256), 'Invalid existing app review');
  if (r.environmentTransition !== undefined) {
    const transition = r.environmentTransition;
    requireValue(transition && Object.keys(transition).sort().join(',') === 'from,name,to'
      && transition.name === 'BROWSER_LLM_MODEL'
      && [transition.from, transition.to].every(value =>
        typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,255}$/.test(value))
      && transition.from !== transition.to, 'Invalid reviewed browser model environment transition');
  }
  requireValue(Array.isArray(r.files) && r.files.length > 0 && r.files.length <= 32
    && r.files.every(f => path.isAbsolute(f.path) && HASH.test(f.sha256))
    && new Set(r.files.map(f => f.path)).size === r.files.length, 'Invalid pinned configuration files');
  requireValue(Array.isArray(r.composeFiles) && r.composeFiles.length > 0
    && r.composeFiles.every(f => r.files.some(p => p.path === f))
    && path.isAbsolute(r.projectDirectory), 'Compose files must be explicitly pinned');
  for (const file of r.files) {
    if (file.independentImages !== undefined) requireValue(r.composeFiles.includes(file.path)
      && Array.isArray(file.independentImages) && file.independentImages.length > 0
      && file.independentImages.length <= 64
      && new Set(file.independentImages).size === file.independentImages.length
      && file.independentImages.every(name => typeof name === 'string'
        && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name) && name !== r.service),
    'Independent image exceptions require explicit version 2 Compose services');
  }
  const db = r.database;
  requireValue(db && typeof db.serviceKey === 'string' && SERVICE_KEY.test(db.serviceKey)
    && db.containerId === undefined
    && [db.systemIdentifier, db.oid].every(value => typeof value === 'string' && /^\d+$/.test(value))
    && [db.name, db.user, db.owner].every(n => SQL_NAME.test(n))
    && !['postgres', 'template0', 'template1'].includes(db.name)
    && db.dedicatedApplicationDatabase === true, 'Explicit dedicated application database identity required');
  requireValue(r.preservedContainers === undefined && r.preservedStartedAt === undefined
      && Array.isArray(r.independentServices) && r.independentServices.length > 0
      && r.independentServices.length <= 64
      && new Set(r.independentServices.map(value => value?.key)).size === r.independentServices.length
      && new Set(r.independentServices.map(value => value?.selector?.name)).size === r.independentServices.length
      && r.independentServices.every(value => value && Object.keys(value).sort().join(',') === 'key,selector'
        && typeof value.key === 'string' && SERVICE_KEY.test(value.key)
        && value.selector && Object.keys(value.selector).join(',') === 'name'
        && typeof value.selector.name === 'string' && CONTAINER_NAME.test(value.selector.name))
      && r.independentServices.some(value => value.key === db.serviceKey),
    'Explicit independent service names required');
  if (r.retainedContainers !== undefined) {
    requireValue(Array.isArray(r.retainedContainers) && r.retainedContainers.length <= 16
      && new Set(r.retainedContainers.map(value => value?.containerId)).size === r.retainedContainers.length
      && r.retainedContainers.every(value => value && ID.test(value.containerId)
        && /^sha256:[a-f0-9]{64}$/.test(value.imageId)
        && typeof value.startedAt === 'string' && Number.isFinite(Date.parse(value.startedAt))
        && value.purpose === 'rollback' && value.cleanupProtected === true
        && value.containerId !== r.appContainerId),
    'Retained rollback containers must be independently pinned and cleanup-protected');
  }
  requireValue(Array.isArray(r.mounts) && r.mounts.length > 0 && r.mounts.length <= 32
    && new Set(r.mounts.map(m => m.target)).size === r.mounts.length, 'Explicit mount inventory required');
  for (const m of r.mounts) {
    requireValue(path.isAbsolute(m.target) && path.isAbsolute(m.source)
      && ['bind', 'volume'].includes(m.type) && typeof m.writable === 'boolean'
      && ['checkpoint', 'readonly', 'external'].includes(m.policy), 'Invalid reviewed mount');
    requireValue(m.source !== path.parse(m.source).root
      && !['/run', '/var/run'].includes(m.source) && !m.source.endsWith('/docker.sock') && !m.target.endsWith('/docker.sock')
      && config.root !== m.source && !config.root.startsWith(m.source + path.sep),
    'App mounts must not expose the host root, Docker control or private executor root');
    requireValue(m.writable ? m.policy !== 'readonly' : m.policy === 'readonly', 'Mount permission/policy mismatch');
    if (m.policy === 'checkpoint') {
      requireValue(m.type === 'bind' && m.source !== path.parse(m.source).root, 'Only explicit bind directories can be restored');
    } else if (m.policy === 'external') {
      requireValue(typeof m.reason === 'string' && m.reason.trim().length >= 20, 'Excluded external resource requires an explicit limitation');
    }
  }
  const snapshots = r.mounts.filter(m => m.policy === 'checkpoint');
  requireValue(['/app/data', '/app/public/uploads'].every(target => snapshots.some(m => m.target === target)),
    'App data and uploads must be checkpointed');
  for (const a of snapshots) {
    for (const b of r.mounts) {
      if (a !== b) requireValue(b.source !== a.source && !b.source.startsWith(a.source + path.sep)
        && !a.source.startsWith(b.source + path.sep), 'Checkpoint mounts must not overlap any other mount boundary');
    }
    requireValue(!config.root.startsWith(a.source + path.sep) && config.root !== a.source,
      'Recovery root must not be inside a checkpoint mount');
  }
  requireValue(r.nativeGate && typeof r.nativeGate.serviceKey === 'string' && SERVICE_KEY.test(r.nativeGate.serviceKey)
      && Object.keys(r.nativeGate).join(',') === 'serviceKey' && r.nativeGate.serviceKey !== db.serviceKey
      && r.independentServices.some(value => value.key === r.nativeGate.serviceKey)
      && ['containerId', 'pid', 'imageId'].every(key => r.nativeGate[key] === undefined),
  'Reviewed native idle gate required');
  return r;
}

function createExistingDriver(config, run, digest, base, waitForHealth,
  getNativeBridge = () => require('./openclaw-native-cli.cjs')) {
  const r = validateReview(config), root = config.root, reviewHash = seal(r);
  const restoreDatabaseUser = config.restoreDatabaseUser ?? r.database.user;
  const activeFile = path.join(root, 'active-image.json');
  const identityFile = path.join(root, 'existing-runtime.json');
  const migrationFile = path.join(root, 'existing-migration.json');
  const operationFile = path.join(root, 'recovery', 'existing-operation.json');
  let observation;
  const runtime = () => readJson(identityFile) || { reviewHash, appContainerId: r.appContainerId, databaseOid: r.database.oid };
  const inspect = id => {
    const infos = JSON.parse(run('docker', ['inspect', id]));
    requireValue(infos.length === 1 && ID.test(infos[0].Id), 'Cannot identify reviewed container');
    return infos[0];
  };
  const compose = (...args) => run('docker', ['compose', '--project-name', config.project,
    '--project-directory', r.projectDirectory, ...r.composeFiles.flatMap(f => ['-f', f]),
    '-f', activeFile, ...args], { timeout: 1200000 });
  const warnedMissing = new Set();
  function managedServices() {
    const text = run('docker', ['compose', '--project-name', config.project,
      '--project-directory', r.projectDirectory, '-f', path.join(r.projectDirectory, 'compose.yaml'),
      'config', '--format', 'json'], { timeout: 1200000 });
    const document = JSON.parse(text);
    requireValue(document && document.services && !Array.isArray(document.services)
      && typeof document.services === 'object', 'Canonical Compose service map required');
    const services = Object.entries(document.services)
      .filter(([name]) => name !== r.service).sort(([a], [b]) => a.localeCompare(b))
      .map(([name, value]) => {
        requireValue(SERVICE_KEY.test(name) && value && typeof value === 'object',
          'Invalid canonical Compose service');
        const selected = r.independentServices.find(item =>
          item.key === name || item.selector.name === value.container_name);
        const key = selected?.key || name;
        if (value.container_name !== undefined) requireValue(CONTAINER_NAME.test(value.container_name),
          'Invalid canonical Compose container name');
        return { name, key, containerName: value.container_name || null };
      });
    requireValue(services.length <= 64 && new Set(services.map(service => service.key)).size === services.length,
      'Ambiguous canonical Compose service inventory');
    for (const reviewed of r.independentServices) {
      if (!services.some(service => service.key === reviewed.key) && !warnedMissing.has(reviewed.key)) {
        console.warn(`Reviewed service ${reviewed.key} is absent from canonical Compose; skipping`);
        warnedMissing.add(reviewed.key);
      }
    }
    return services;
  }
  function baseline() {
    if (fs.existsSync(operationFile)) {
      const stat = fs.lstatSync(operationFile);
      requireValue(stat.isFile() && !stat.isSymbolicLink()
        && (process.platform !== 'linux' || ((stat.mode & 0o777) === 0o600 && stat.uid === process.getuid())),
      'Operation baseline must remain host-owned and private');
    }
    const saved = readJson(operationFile);
    if (saved) requireValue(saved.schemaVersion === 1 && saved.reviewHash === reviewHash
      && typeof saved.id === 'string' && /^[a-f0-9-]{36}$/.test(saved.id)
      && Array.isArray(saved.services)
      && isDeepStrictEqual(saved.services.map(value => value?.key), managedServices().map(value => value.key))
      && saved.services.every(value => value && ID.test(value.id)
        && Number.isFinite(Date.parse(value.startedAt)))
      && Array.isArray(saved.files) && isDeepStrictEqual(saved.files.map(value => value?.path), r.files.map(value => value.path))
      && saved.files.every(value => HASH.test(value.sha256))
      && saved.database && saved.database.systemIdentifier === r.database.systemIdentifier
      && saved.database.name === r.database.name && saved.database.owner === r.database.owner
      && typeof saved.database.oid === 'string' && /^\d+$/.test(saved.database.oid)
      && saved.services.every(value => /^sha256:[a-f0-9]{64}$/.test(value.image)
        && HASH.test(value.configurationSha256) && HASH.test(value.networksSha256))
        && Number.isSafeInteger(saved.nativeProcess?.pid) && saved.nativeProcess.pid > 0
        && typeof saved.nativeProcess.start === 'string' && /^\d+$/.test(saved.nativeProcess.start),
    'Invalid or mismatched private operation baseline');
    return saved;
  }
  function roleId(role) {
    const services = baseline()?.services || observation;
    const service = services?.find(value => value.key === r[role].serviceKey);
    requireValue(service && ID.test(service.id), 'No verified current service role binding');
    return service.id;
  }
  function db(sql, options, user = r.database.user) {
    return run('docker', ['exec', ...(options?.inputFile ? ['-i'] : []), roleId('database'),
      'psql', '-X', '-U', user, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atc', sql], options);
  }
  function databaseIdentity() {
    const value = JSON.parse(db(`SELECT json_build_object('systemIdentifier',
      (SELECT system_identifier::text FROM pg_control_system()), 'oid',oid::text,'name',datname,
      'owner',pg_get_userbyid(datdba)) FROM pg_database WHERE datname='${r.database.name}'`));
    requireValue(value && value.systemIdentifier === r.database.systemIdentifier
      && value.name === r.database.name && value.owner === r.database.owner, 'External database identity drift');
    return value;
  }
  function applicationState(activeRunIds, unknownTaskIds) {
    try {
      return JSON.parse(run('docker', ['exec', '-i', roleId('database'), 'psql', '-X', '-U', r.database.user,
        '-d', r.database.name, '-v', 'ON_ERROR_STOP=1', '-At', '-f', '-'],
      { input: applicationStateQuery(activeRunIds, unknownTaskIds) }));
    } catch (error) {
      throw Object.assign(refusal('APP_STATE_UNVERIFIABLE', 'Application execution state could not be read'), { cause: error });
    }
  }
  function independentServices() {
    const observed = [];
    for (const service of managedServices()) {
        const id = service.containerName || compose('ps', '--all', '-q', service.name);
        requireValue(CONTAINER_NAME.test(id), 'Exactly one canonical Compose container required');
        const info = inspect(id);
        requireValue((!service.containerName || info.Name === '/' + service.containerName)
          && info.Config.Labels?.['com.docker.compose.project'] === config.project
          && info.Config.Labels?.['com.docker.compose.service'] === service.name
          && info.Id !== runtime().appContainerId
          && !(r.retainedContainers || []).some(value => value.containerId === info.Id)
          && info.State.Running === true && Number.isFinite(Date.parse(info.State.StartedAt))
          && /^sha256:[a-f0-9]{64}$/.test(info.Image),
        'Independent service missing, stopped or unverifiable');
        observed.push({ key: service.key, id: info.Id, image: info.Image, startedAt: info.State.StartedAt,
          configurationSha256: seal(independentInvariant(info)), networksSha256: seal(info.NetworkSettings.Networks) });
    }
    requireValue(new Set(observed.map(value => value.id)).size === observed.length, 'Ambiguous service role inventory');
    for (const retained of r.retainedContainers || []) {
      const info = inspect(retained.containerId);
      requireValue(info.Id === retained.containerId && info.Image === retained.imageId
        && info.State.Running === false && info.State.StartedAt === retained.startedAt,
      'Retained rollback container missing, changed or unexpectedly running');
    }
    const saved = baseline();
    if (saved) requireValue(isDeepStrictEqual(saved.services, observed), 'Independent service changed during operation');
    observation = observed;
    return observed;
  }
  function validateFiles() {
    requireValue(runtime().reviewHash === reviewHash, 'Existing deployment review changed');
    independentServices();
    for (const f of r.files) {
      requireValue(fs.realpathSync(f.path) === f.path && fs.lstatSync(f.path).isFile(),
        'Invalid pinned configuration file');
      let actual = digest(f.path);
      if (f.independentImages) {
        for (const name of f.independentImages) requireValue(observation.some(value => {
          const labels = inspect(value.id).Config?.Labels;
          return labels?.['com.docker.compose.project'] === config.project
            && labels?.['com.docker.compose.service'] === name;
        }), 'Compose image exception has no independently reviewed service');
        requireValue(fs.statSync(f.path).size <= 1024 * 1024, 'Reviewed Compose document is too large');
        actual = seal(composeInvariant(fs.readFileSync(f.path, 'utf8'), f.independentImages));
      }
      requireValue(actual === f.sha256, 'Pinned Compose/environment file drift');
      if (baseline()) requireValue(digest(f.path) === baseline().files.find(value => value.path === f.path).sha256,
        'Configuration file changed during operation');
    }
    for (const dir of ['requests', 'status', 'recovery']) {
      const stat = fs.lstatSync(path.join(root, dir));
      requireValue(stat.isDirectory() && !stat.isSymbolicLink(), 'Invalid existing executor directory');
    }
    independentServices();
  }
  function validateApp(id = runtime().appContainerId, recovering = false,
    transitionApplied = runtime().environmentTransitionApplied ?? false, checkMountPaths = true) {
    const info = inspect(id);
    requireValue(info.Id === id && info.Config.Labels?.['com.docker.compose.project'] === config.project
      && info.Config.Labels?.['com.docker.compose.service'] === r.service, 'Existing app identity drift');
    requireValue(typeof transitionApplied === 'boolean' && (!transitionApplied || r.environmentTransition),
      'Invalid reviewed environment transition state');
    const invariant = applicationInvariant(info);
    if (r.environmentTransition) {
      const transition = r.environmentTransition;
      const entry = invariant.config.Env.find(([name]) => name === transition.name);
      requireValue(entry && entry[1] === (transitionApplied ? transition.to : transition.from),
        'Reviewed browser model environment transition drift');
      // Preserve the full original invariant except the exact reviewed phase transition.
      entry[1] = transition.from;
    }
    requireValue(applicationReviewMatches(invariant, r.applicationSha256), 'Existing app mount/network/environment/topology drift');
    const mounts = info.Mounts.map(m => ({ source: m.Source, target: m.Destination, type: m.Type, writable: m.RW }));
    requireValue(isDeepStrictEqual(mounts.sort((a, b) => a.target.localeCompare(b.target)),
      r.mounts.map(({ source, target, type, writable }) => ({ source, target, type, writable }))
        .sort((a, b) => a.target.localeCompare(b.target))), 'Reviewed mount inventory drift');
    const env = Object.fromEntries(info.Config.Env.map(line => {
      const i = line.indexOf('='); return [line.slice(0, i), line.slice(i + 1)];
    }));
    requireValue(env.PG_DATABASE === r.database.name && env.PG_USER === r.database.user,
      'App database configuration disagrees with reviewed dedicated database');
    for (const m of r.mounts.filter(m => checkMountPaths && m.policy === 'checkpoint')) {
      const intent = readJson(path.join(root, 'existing-restore.json'));
      if (recovering && !fs.existsSync(m.source) && intent?.reviewHash === reviewHash) continue;
      requireValue(fs.realpathSync(m.source) === m.source && fs.lstatSync(m.source).isDirectory(),
        'Checkpoint mount must be a canonical existing directory');
    }
    return info;
  }
  function validateConfig(recovering = false) {
    validateFiles();
    const current = databaseIdentity();
    requireValue(current.oid === runtime().databaseOid, 'External database OID drift');
    if (baseline()) requireValue(isDeepStrictEqual(current, baseline().database), 'Database identity changed during operation');
    if (recovering) {
      const transition = readJson(path.join(root, 'existing-restart.json'));
      if (transition) {
        requireValue(transition.reviewHash === reviewHash, 'Interrupted app restart review mismatch');
        const candidate = compose('ps', '--all', '-q', r.service);
        requireValue(ID.test(candidate), 'Interrupted app restart requires one exact app');
        const info = validateApp(candidate, true, transition.environmentTransitionApplied ?? false);
        requireValue(info.Config.Image === transition.image, 'Interrupted app image drift');
        atomicJson(identityFile, { ...runtime(), appContainerId: candidate,
          environmentTransitionApplied: transition.environmentTransitionApplied ?? false });
        fs.unlinkSync(path.join(root, 'existing-restart.json'));
      }
    }
    validateApp(runtime().appContainerId, recovering);
    compose('config', '--quiet');
    independentServices();
  }
  function readModuleSelection() {
    validateFiles();
    const before = independentServices();
    const current = databaseIdentity();
    requireValue(current.oid === runtime().databaseOid, 'External database OID drift');
    // Read-only module admission checks Docker's mount inventory, not host-only checkpoint paths.
    const app = validateApp(runtime().appContainerId, false, runtime().environmentTransitionApplied ?? false, false);
    requireValue(app.State.Running === true, 'Existing app is not running');
    compose('config', '--quiet');
    const selection = JSON.parse(run('docker', ['exec', roleId('database'), 'psql', '-X', '-U', r.database.user,
      '-d', r.database.name, '-v', 'ON_ERROR_STOP=1', '-Atc',
      "SELECT value::text FROM instance_settings WHERE scope='modules' AND setting_key='selection'"]));
    const after = validateApp(runtime().appContainerId, false, runtime().environmentTransitionApplied ?? false, false);
    requireValue(app.Id === after.Id && app.State.StartedAt === after.State.StartedAt && after.State.Running === true
      && isDeepStrictEqual(before, independentServices()), 'Services changed during module observation');
    return { selection, services: before };
  }
  function nativeProcess(pid) {
    requireValue(Number.isSafeInteger(pid) && pid > 0, 'Invalid native process identity');
    const source = `const fs=require('fs'),pid=Number(process.argv[1]);
      const stat=fs.readFileSync('/proc/'+pid+'/stat','utf8');
      const start=stat.slice(stat.lastIndexOf(')')+2).split(' ')[19];
      if(!/^\\d+$/.test(start))throw Error('Native process start identity unavailable');
      console.log(JSON.stringify({pid,start}));`;
    const process = JSON.parse(run('docker', ['exec', roleId('nativeGate'), 'node', '-e', source, String(pid)]));
    requireValue(process.pid === pid && typeof process.start === 'string' && /^\d+$/.test(process.start),
      'Native process identity unavailable');
    return process;
  }
  function nativeInventory() {
    // Fixed read-only native RPCs only. Never interpret a generic health response as idle.
    const bridge = getNativeBridge();
    const execute = (program, args, options) => {
      const commandEnv = options.env === undefined ? undefined : {
        OPENCLAW_GATEWAY_URL: options.env.OPENCLAW_GATEWAY_URL || '',
        OPENCLAW_GATEWAY_PASSWORD: options.env.OPENCLAW_GATEWAY_PASSWORD || '',
      };
      const stdout = run(program, args, {
        ...(options.input !== undefined ? { input: options.input } : {}),
        timeout: options.timeout,
        env: commandEnv,
      });
      return { status: 0, stdout, stderr: '' };
    };
    const call = (method, params) => {
      let response = '';
      const io = { stdout: { write(value) { response += value; } }, stderr: { write() {} } };
      const result = bridge.mainCached(['gateway', 'call', method, '--params', JSON.stringify(params),
        '--json', '--timeout', '15000'], execute, {
        OPENCLAW_CONTAINER: roleId('nativeGate'),
      }, path.join(root, 'native-gate-secret.json'), reviewHash, io);
      requireValue(result === 0, 'Native read-only RPC failed');
      return JSON.parse(response);
    };
    const before = independentServices();
    const app = inspect(runtime().appContainerId);
    requireValue(typeof app.State?.Running === 'boolean', 'Reviewed app running state is unavailable');
    if (app.State.Running) {
      const refreshed = bridge.refreshCachedConnection(app.Id, path.join(root, 'native-gate-secret.json'),
        reviewHash, execute);
      requireValue(refreshed === 0, 'Native recovery credential refresh failed');
    }
    const initialStatus = call('status', {});
    const process = nativeProcess(initialStatus?.pid);
    if (baseline()?.nativeProcess) requireValue(isDeepStrictEqual(baseline().nativeProcess, process),
      'Native process changed during operation');
    const pages = [];
    let offset = 0;
    for (let i = 0; i < 50; i++) {
      const page = call('sessions.list', { limit: 100, offset });
      pages.push(page);
      if (page.hasMore === false) break;
      requireValue(Number.isInteger(page.nextOffset) && page.nextOffset > offset, 'Invalid native session pagination');
      offset = page.nextOffset;
    }
    const status = call('status', {});
    requireValue(isDeepStrictEqual(before, independentServices()), 'Independent service changed during native observation');
    requireValue(status.pid === process.pid && isDeepStrictEqual(process, nativeProcess(status.pid)),
      'Native process changed during observation');
    return { pages, status, expectedPid: process.pid, process };
  }
  let unresolvedTasks = [];
  function appDeploymentReadiness({ requireNativeIdle: nativeMaintenance = false } = {}) {
    let stage = 'native';
    let snapshot;
    try {
      const before = independentServices();
      const app = inspect(runtime().appContainerId);
      requireValue(typeof app.State?.Running === 'boolean', 'Reviewed app running state is unavailable');
      if (app.State.Running) {
        const version = run('docker', ['exec', app.Id, 'node', '-p', "require('/app/package.json').version"]);
        unresolvedTasks = reconcileBeforePreflight(run, root, app.Id, version, { allowIdleCandidates: true });
      }
      const { pages, status, expectedPid, process } = nativeInventory();
      const native = inspectNativeInventory(pages, status, expectedPid);
      for (const session of native.idleUnknownRunSessions) {
        const safe = value => /^[a-z0-9:_.-]{1,256}$/i.test(value || '') ? value : 'unknown';
        console.info(`Idle unknown native run id=${safe(session.key)} agent=${safe(session.agentId)} age_seconds=${session.ageSeconds}`);
      }
      stage = 'application';
      const state = applicationState(native.activeRunIds, unresolvedTasks.map(item => item.id));
      const idleTasks = state.idleUnknownTasks;
      requireValue(Array.isArray(idleTasks) && idleTasks.every(item =>
        item && /^[0-9a-f-]{36}$/i.test(item.id) && Number.isSafeInteger(item.ageSeconds)
          && item.ageSeconds >= 900 && (item.agentId === null || typeof item.agentId === 'string')
          && unresolvedTasks.some(candidate => candidate.id === item.id))
        && new Set(idleTasks.map(item => item.id)).size === idleTasks.length,
      'Invalid idle native task inventory');
      const idleIds = new Set(idleTasks.map(item => item.id));
      const blocked = unresolvedTasks.filter(item => !idleIds.has(item.id));
      if (blocked.length) {
        const result = { ...unavailableDecision('NATIVE_TASK_UNCORRELATED'), unresolvedTasks: blocked };
        throw Object.assign(new Error('Native task linkage is active or recent'), {
          code: 'NATIVE_TASK_UNCORRELATED', readiness: result,
        });
      }
      for (const task of idleTasks) {
        const agent = /^[a-z0-9_-]{1,80}$/i.test(task.agentId || '') ? task.agentId : 'unknown';
        console.info(`Idle unknown native run id=${task.id} agent=${agent} age_seconds=${task.ageSeconds}`);
      }
      requireValue(isDeepStrictEqual(before, independentServices()), 'Services changed during application observation');
      requireValue(isDeepStrictEqual(process, nativeProcess(expectedPid)),
        'Native process changed during application observation');
      snapshot = deploymentDecision(native, state, { requireNativeIdle: nativeMaintenance });
      if (nativeMaintenance && !snapshot.reasonCodes.includes('NATIVE_MAINTENANCE_BUSY')
          && !snapshot.reasonCodes.includes('NATIVE_MAINTENANCE_UNVERIFIABLE')) {
        try {
          assertOwnerIdle(pages, status, expectedPid);
        } catch {
          snapshot.reasonCodes.push('NATIVE_MAINTENANCE_UNVERIFIABLE');
          snapshot.decision = 'blocked';
        }
      }
    } catch (error) {
      const knownCodes = new Set([
        'NATIVE_INVENTORY_UNVERIFIABLE', 'APP_STATE_UNVERIFIABLE', 'PRESERVED_SERVICE_DRIFT',
        'NATIVE_TASK_UNCORRELATED',
      ]);
      const code = knownCodes.has(error.code) ? error.code
        : stage === 'native' ? 'NATIVE_INVENTORY_UNVERIFIABLE' : 'APP_STATE_UNVERIFIABLE';
      snapshot = error.readiness || unavailableDecision(code);
      atomicJson(path.join(root, 'status', 'deployment-readiness.json'), snapshot, 0o644);
      throw Object.assign(new Error(`App deployment readiness refused: ${code}`), {
        code, readiness: snapshot, cause: error,
      });
    }
    atomicJson(path.join(root, 'status', 'deployment-readiness.json'), snapshot, 0o644);
    if (snapshot.decision !== 'ready') {
      const code = snapshot.reasonCodes[0];
      throw Object.assign(new Error(`App deployment readiness refused: ${snapshot.reasonCodes.join(',')}`), {
        code, readiness: snapshot,
      });
    }
    return snapshot;
  }
  function select(image) {
    requireValue(baseline(), 'App selection requires a bound operation');
    atomicJson(activeFile, { services: { [r.service]: { image } } });
  }
  function stop(recovering = false) {
    requireValue(baseline(), 'App stop requires a bound operation');
    validateConfig(recovering);
    appDeploymentReadiness();
    if (recovering) {
      const oneoff = readJson(migrationFile);
      if (oneoff) {
        requireValue(oneoff.reviewHash === reviewHash && /^athena-migrate-[a-f0-9-]{36}$/.test(oneoff.name),
          'Invalid interrupted migration identity');
        const ids = run('docker', ['ps', '-aq', '--filter', `name=^/${oneoff.name}$`]);
        if (ids) {
          requireValue(/^[a-f0-9]{12,64}$/.test(ids), 'Ambiguous interrupted migration');
          const info = inspect(ids);
          requireValue(info.Name === '/' + oneoff.name && info.Config.Labels?.['com.docker.compose.project'] === config.project
            && info.Config.Labels?.['com.docker.compose.service'] === r.service, 'Interrupted migration ownership drift');
          run('docker', ['stop', info.Id]);
        }
      }
    }
    run('docker', ['stop', runtime().appContainerId]);
  }
  function start() {
    requireValue(baseline(), 'App start requires a bound operation');
    validateFiles();
    const currentDatabase = databaseIdentity();
    requireValue(currentDatabase.oid === runtime().databaseOid, 'External database OID drift');
    if (baseline()) requireValue(isDeepStrictEqual(currentDatabase, baseline().database), 'Database identity changed during operation');
    appDeploymentReadiness();
    const selected = readJson(activeFile)?.services?.[r.service]?.image;
    requireValue(typeof selected === 'string' && selected, 'Reviewed app image selection required');
    const environmentTransitionApplied = !!r.environmentTransition;
    atomicJson(path.join(root, 'existing-restart.json'), { reviewHash, image: selected, environmentTransitionApplied });
    compose('up', '-d', '--no-deps', '--no-build', '--force-recreate', r.service);
    const id = compose('ps', '-q', r.service);
    requireValue(ID.test(id), 'Exactly one existing app required after restart');
    validateApp(id, false, environmentTransitionApplied);
    atomicJson(identityFile, { ...runtime(), appContainerId: id, environmentTransitionApplied });
    fs.unlinkSync(path.join(root, 'existing-restart.json'));
    independentServices();
  }
  return {
    pull: base.pull, prepareRelease: release => base.prepareRelease(release), releaseImageId: base.releaseImageId,
    imageId: base.imageId, select, validateConfig, readModuleSelection, stop, start,
    validateCheckpoint(checkpoint) {
      requireValue(checkpoint.existingReviewSha256 === reviewHash, 'Checkpoint belongs to a different reviewed deployment');
    },
    reviewedServices: independentServices,
    nativeIdentity() {
      const { expectedPid, process } = nativeInventory();
      return { containerId: roleId('nativeGate'), pid: expectedPid, ...(process ? { start: process.start } : {}) };
    },
    validateRelease(release) {
      if (release.migrationRequired) appDeploymentReadiness({ requireNativeIdle: true });
    },
    observeInstalled(info = validateApp()) {
      requireValue(info.State.Running === true && /^sha256:[a-f0-9]{64}$/.test(info.Image), 'Existing app is not running');
      const version = run('docker', ['exec', info.Id, 'node', '-p', "require('/app/package.json').version"]);
      requireValue(SEMVER.test(version), 'Invalid installed existing app version');
      const revision = info.Config.Labels?.['org.opencontainers.image.revision'];
      return { image: info.Image, version, existingReviewSha256: reviewHash,
        sourceRevision: /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision || '') ? revision : null };
    },
    preflight() {
      preflightStage('configuration', () => validateConfig());
      const info = preflightStage('application', () => validateApp());
      preflightStage('readiness', () => appDeploymentReadiness());
      const installed = preflightStage('installed-version', () => this.observeInstalled(info));
      const connected = preflightStage('database-connection', () => JSON.parse(run('docker', ['exec', info.Id, 'node', '-e', `
        const {Pool}=require('pg'),p=new Pool({host:process.env.PG_HOST,port:Number(process.env.PG_PORT),
          database:process.env.PG_DATABASE,user:process.env.PG_USER,password:process.env.PG_PASSWORD});
        p.query("SELECT json_build_object('systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'oid',oid::text,'name',datname,'owner',pg_get_userbyid(datdba)) AS identity FROM pg_database WHERE datname=current_database()")
          .then(r=>console.log(JSON.stringify(r.rows[0].identity))).catch(()=>{console.error('App database identity verification failed');process.exitCode=1;}).finally(()=>p.end());
      `])));
      preflightStage('database-identity', () =>
        requireValue(isDeepStrictEqual(connected, databaseIdentity()), 'App is connected to a different database'));
      preflightStage('independent-services', () => independentServices());
      return installed;
    },
    async health(version) {
      await waitForHealth(config, version, () => {
        validateConfig();
        run('docker', ['exec', roleId('database'), 'psql', '-X', '-U', r.database.user,
          '-d', r.database.name, '-v', 'ON_ERROR_STOP=1', '-c', 'SELECT 1']);
      });
    },
    backup(dir, installed) {
      requireValue(baseline(), 'Backup requires a bound operation');
      requireValue(installed.existingReviewSha256 === reviewHash, 'Checkpoint deployment review mismatch');
      validateConfig();
      run('docker', ['save', installed.image], { outputFile: path.join(dir, 'app-image.tar') });
      run('tar', ['-tf', path.join(dir, 'app-image.tar')], { capture: false });
      run('docker', ['exec', roleId('database'), 'pg_dump', '-U', r.database.user, '-d', r.database.name, '-Fc'],
        { outputFile: path.join(dir, 'database.dump') });
      run('docker', ['exec', '-i', roleId('database'), 'pg_restore', '--list'], { inputFile: path.join(dir, 'database.dump') });
      independentServices();
    },
    snapshot(dir) {
      requireValue(baseline(), 'Snapshot requires a bound operation');
      validateConfig();
      const staging = path.join(dir, 'mounts');
      fs.mkdirSync(staging, { mode: 0o700 });
      const members = [];
      r.mounts.filter(m => m.policy === 'checkpoint').forEach((m, i) => {
        const name = `mount-${i}.tar.gz`;
        run('tar', ['-czf', path.join(staging, name), '-C', m.source, '.']);
        run('tar', ['-tzf', path.join(staging, name)], { capture: false });
        members.push(name);
      });
      atomicJson(path.join(staging, 'review.json'), { reviewHash,
        files: r.files, mounts: r.mounts, database: databaseIdentity(), services: observation });
      for (let i = 0; i < r.files.length; i++) {
        const name = `configuration-${i}`;
        fs.copyFileSync(r.files[i].path, path.join(staging, name));
        fs.chmodSync(path.join(staging, name), 0o600);
        members.push(name);
      }
      run('tar', ['-czf', path.join(dir, 'state.tar.gz'), '-C', staging, 'review.json', ...members]);
      run('tar', ['-tzf', path.join(dir, 'state.tar.gz')], { capture: false });
      independentServices();
    },
    migrate() {
      requireValue(baseline(), 'Migration requires a bound operation');
      validateConfig();
      appDeploymentReadiness({ requireNativeIdle: true });
      const name = `athena-migrate-${crypto.randomUUID()}`;
      atomicJson(migrationFile, { reviewHash, name });
      compose('run', '--rm', '--no-deps', '--name', name, '--entrypoint', 'node', r.service, 'migrate/platform.js');
      independentServices();
      fs.unlinkSync(migrationFile);
    },
    restore(dir, checkpoint) {
      requireValue(baseline(), 'Restore requires a bound operation');
      requireValue(checkpoint.existingReviewSha256 === reviewHash, 'Checkpoint belongs to a different reviewed deployment');
      validateConfig(true);
      const staging = path.join(dir, `restore-${crypto.randomUUID()}`);
      fs.mkdirSync(staging, { mode: 0o700 });
      run('tar', ['-xzf', path.join(dir, 'state.tar.gz'), '-C', staging]);
      requireValue(readJson(path.join(staging, 'review.json'))?.reviewHash === reviewHash, 'Checkpoint inventory mismatch');
      run('docker', ['load', '--input', path.join(dir, 'app-image.tar')]);
      run('docker', ['exec', roleId('database'), 'pg_dump', '-U', r.database.user, '-d', r.database.name, '-Fc'],
        { outputFile: path.join(root, 'recovery', `displaced-${crypto.randomUUID()}.database.dump`) });
      atomicJson(path.join(root, 'existing-restore.json'), { reviewHash, checkpoint: checkpoint.name });
      r.mounts.filter(m => m.policy === 'checkpoint').forEach((m, i) => {
        const displaced = `${m.source}.athena-displaced-${crypto.randomUUID()}`;
        if (fs.existsSync(m.source)) {
          fs.renameSync(m.source, displaced);
          if (process.platform === 'linux') fs.chownSync(displaced, 0, 0);
          fs.chmodSync(displaced, 0o700);
        }
        fs.mkdirSync(m.source, { mode: 0o700 });
        run('tar', ['-xzf', path.join(staging, `mount-${i}.tar.gz`), '-C', m.source]);
      });
      // Recreate only the verified dedicated application DB, never the external server/other databases.
      db(`DROP DATABASE "${r.database.name}" WITH (FORCE)`, undefined, restoreDatabaseUser);
      // The host-created, checksummed archive restores the original DB definition/ACLs as well as rows.
      run('docker', ['exec', '-i', roleId('database'), 'pg_restore', '-U', restoreDatabaseUser, '-d', 'postgres',
        '--create', '--exit-on-error'], { inputFile: path.join(dir, 'database.dump') });
      const recreated = databaseIdentity();
      atomicJson(identityFile, { ...runtime(), databaseOid: recreated.oid });
      const saved = baseline();
      if (saved) atomicJson(operationFile, { ...saved, database: recreated });
      select(checkpoint.image);
      fs.rmSync(path.join(root, 'existing-restore.json'));
      independentServices();
    },
    beginOperation(id, recovering = false) {
      requireValue(typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id), 'Invalid host operation identity');
      const saved = baseline();
      if (saved) {
        requireValue(recovering && saved.id === id, 'An existing operation baseline requires explicit recovery');
        validateConfig(true);
        appDeploymentReadiness();
        return;
      }
      requireValue(!recovering, 'Missing operation baseline; explicit operator recovery required');
      validateConfig();
      appDeploymentReadiness();
      const before = independentServices();
      const { process } = nativeInventory();
      requireValue(isDeepStrictEqual(before, independentServices()), 'Services changed before operation binding');
      atomicJson(operationFile, { schemaVersion: 1, id, reviewHash, services: before,
        files: r.files.map(file => ({ path: file.path, sha256: digest(file.path) })),
        database: databaseIdentity(),
        nativeProcess: process });
    },
    endOperation(id, { admissionFailed = false } = {}) {
      const saved = baseline();
      if (!saved && admissionFailed) return;
      requireValue(saved?.id === id, 'Operation baseline identity mismatch');
      validateConfig();
      appDeploymentReadiness();
      fs.unlinkSync(operationFile);
    },
  };
}
module.exports = { applicationInvariant, applicationReviewMatches, independentInvariant, composeInvariant,
  validateReview, createExistingDriver, reconcileBeforePreflight };
