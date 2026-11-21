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
const seal = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function requireValue(condition, message) {
  if (!condition) throw new Error(message);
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
      OomKillDisable: Boolean(info.HostConfig.OomKillDisable) },
    mounts: info.Mounts.map(m => ({ type: m.Type, source: m.Source, target: m.Destination,
      writable: m.RW, propagation: m.Propagation, name: m.Name || null })).sort((a, b) => a.target.localeCompare(b.target)),
    networks: Object.entries(info.NetworkSettings.Networks).map(([name, n]) => ({
      name, id: n.NetworkID, ipam: n.IPAMConfig,
    })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}
function validateReview(config) {
  const r = config.existing;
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
  const db = r.database;
  requireValue(db && ID.test(db.containerId) && /^\d+$/.test(db.systemIdentifier) && /^\d+$/.test(db.oid)
    && [db.name, db.user, db.owner].every(n => SQL_NAME.test(n))
    && !['postgres', 'template0', 'template1'].includes(db.name)
    && db.dedicatedApplicationDatabase === true, 'Explicit dedicated application database identity required');
  requireValue(Array.isArray(r.preservedContainers) && r.preservedContainers.length > 0
    && r.preservedContainers.length <= 64 && r.preservedContainers.every(id => ID.test(id))
    && new Set(r.preservedContainers).size === r.preservedContainers.length
    && r.preservedContainers.includes(db.containerId) && !r.preservedContainers.includes(r.appContainerId),
  'Independent service container inventory required');
  requireValue(r.preservedStartedAt && r.preservedContainers.every(id =>
    typeof r.preservedStartedAt[id] === 'string' && Number.isFinite(Date.parse(r.preservedStartedAt[id]))),
  'Independent service startup identities required');
  if (r.retainedContainers !== undefined) {
    requireValue(Array.isArray(r.retainedContainers) && r.retainedContainers.length <= 16
      && new Set(r.retainedContainers.map(value => value?.containerId)).size === r.retainedContainers.length
      && r.retainedContainers.every(value => value && ID.test(value.containerId)
        && /^sha256:[a-f0-9]{64}$/.test(value.imageId)
        && typeof value.startedAt === 'string' && Number.isFinite(Date.parse(value.startedAt))
        && value.purpose === 'rollback' && value.cleanupProtected === true
        && !r.preservedContainers.includes(value.containerId) && value.containerId !== r.appContainerId),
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
  requireValue(r.nativeGate && ID.test(r.nativeGate.containerId)
    && Number.isInteger(r.nativeGate.pid) && r.nativeGate.pid > 0
    && r.preservedContainers.includes(r.nativeGate.containerId), 'Reviewed native idle gate required');
  if (r.nativeGate.imageId !== undefined) {
    requireValue(/^sha256:[a-f0-9]{64}$/.test(r.nativeGate.imageId),
      'Invalid reviewed native image');
  }
  return r;
}

function createExistingDriver(config, run, digest, base, waitForHealth,
  getNativeBridge = () => require('./openclaw-native-cli.cjs')) {
  const r = validateReview(config), root = config.root, reviewHash = seal(r);
  const activeFile = path.join(root, 'active-image.json');
  const identityFile = path.join(root, 'existing-runtime.json');
  const migrationFile = path.join(root, 'existing-migration.json');
  const runtime = () => readJson(identityFile) || { reviewHash, appContainerId: r.appContainerId, databaseOid: r.database.oid };
  const inspect = id => {
    const infos = JSON.parse(run('docker', ['inspect', id]));
    requireValue(infos.length === 1 && ID.test(infos[0].Id), 'Cannot identify reviewed container');
    return infos[0];
  };
  const compose = (...args) => run('docker', ['compose', '--project-name', config.project,
    '--project-directory', r.projectDirectory, ...r.composeFiles.flatMap(f => ['-f', f]),
    '-f', activeFile, ...args], { timeout: 1200000 });
  function db(sql, options) {
    return run('docker', ['exec', ...(options?.inputFile ? ['-i'] : []), r.database.containerId,
      'psql', '-X', '-U', r.database.user, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atc', sql], options);
  }
  function databaseIdentity() {
    const value = JSON.parse(db(`SELECT json_build_object('systemIdentifier',
      (SELECT system_identifier::text FROM pg_control_system()), 'oid',oid::text,'name',datname,
      'owner',pg_get_userbyid(datdba)) FROM pg_database WHERE datname='${r.database.name}'`));
    requireValue(value && value.systemIdentifier === r.database.systemIdentifier
      && value.name === r.database.name && value.owner === r.database.owner, 'External database identity drift');
    return value;
  }
  function applicationState(activeRunIds) {
    try {
      return JSON.parse(run('docker', ['exec', '-i', r.database.containerId, 'psql', '-X', '-U', r.database.user,
        '-d', r.database.name, '-v', 'ON_ERROR_STOP=1', '-At', '-f', '-'],
      { input: applicationStateQuery(activeRunIds) }));
    } catch (error) {
      throw Object.assign(refusal('APP_STATE_UNVERIFIABLE', 'Application execution state could not be read'), { cause: error });
    }
  }
  function independentServices() {
    for (const id of r.preservedContainers) {
      const info = inspect(id);
      requireValue(info.Id === id && info.State.Running === true && info.State.StartedAt === r.preservedStartedAt[id],
        'Independent service missing, restarted, replaced or stopped');
      if (id === r.nativeGate.containerId && r.nativeGate.imageId !== undefined) {
        requireValue(info.Image === r.nativeGate.imageId && info.State.Health?.Status === 'healthy',
          'Active native image or health drift');
      }
    }
    for (const retained of r.retainedContainers || []) {
      const info = inspect(retained.containerId);
      requireValue(info.Id === retained.containerId && info.Image === retained.imageId
        && info.State.Running === false && info.State.StartedAt === retained.startedAt,
      'Retained rollback container missing, changed or unexpectedly running');
    }
  }
  function validateFiles() {
    for (const f of r.files) requireValue(fs.realpathSync(f.path) === f.path
      && fs.lstatSync(f.path).isFile() && digest(f.path) === f.sha256, 'Pinned Compose/environment file drift');
    for (const dir of ['requests', 'status', 'recovery']) {
      const stat = fs.lstatSync(path.join(root, dir));
      requireValue(stat.isDirectory() && !stat.isSymbolicLink(), 'Invalid existing executor directory');
    }
    requireValue(runtime().reviewHash === reviewHash, 'Existing deployment review changed');
    independentServices();
  }
  function validateApp(id = runtime().appContainerId, recovering = false,
    transitionApplied = runtime().environmentTransitionApplied ?? false) {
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
    requireValue(seal(invariant) === r.applicationSha256, 'Existing app mount/network/environment/topology drift');
    const mounts = info.Mounts.map(m => ({ source: m.Source, target: m.Destination, type: m.Type, writable: m.RW }));
    requireValue(isDeepStrictEqual(mounts.sort((a, b) => a.target.localeCompare(b.target)),
      r.mounts.map(({ source, target, type, writable }) => ({ source, target, type, writable }))
        .sort((a, b) => a.target.localeCompare(b.target))), 'Reviewed mount inventory drift');
    const env = Object.fromEntries(info.Config.Env.map(line => {
      const i = line.indexOf('='); return [line.slice(0, i), line.slice(i + 1)];
    }));
    requireValue(env.PG_DATABASE === r.database.name && env.PG_USER === r.database.user,
      'App database configuration disagrees with reviewed dedicated database');
    for (const m of r.mounts.filter(m => m.policy === 'checkpoint')) {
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
        OPENCLAW_CONTAINER: r.nativeGate.containerId,
      }, path.join(root, 'native-gate-secret.json'), reviewHash, io);
      requireValue(result === 0, 'Native read-only RPC failed');
      return JSON.parse(response);
    };
    independentServices();
    const app = inspect(runtime().appContainerId);
    requireValue(typeof app.State?.Running === 'boolean', 'Reviewed app running state is unavailable');
    if (app.State.Running) {
      const refreshed = bridge.refreshCachedConnection(app.Id, path.join(root, 'native-gate-secret.json'),
        reviewHash, execute);
      requireValue(refreshed === 0, 'Native recovery credential refresh failed');
    }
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
    independentServices();
    return { pages, status };
  }
  function appDeploymentReadiness({ requireNativeIdle: nativeMaintenance = false } = {}) {
    let stage = 'native';
    let snapshot;
    try {
      const { pages, status } = nativeInventory();
      const native = inspectNativeInventory(pages, status, r.nativeGate.pid);
      stage = 'application';
      const state = applicationState(native.activeRunIds);
      snapshot = deploymentDecision(native, state, { requireNativeIdle: nativeMaintenance });
      if (nativeMaintenance && !snapshot.reasonCodes.includes('NATIVE_MAINTENANCE_BUSY')
          && !snapshot.reasonCodes.includes('NATIVE_MAINTENANCE_UNVERIFIABLE')) {
        try {
          assertOwnerIdle(pages, status, r.nativeGate.pid);
        } catch {
          snapshot.reasonCodes.push('NATIVE_MAINTENANCE_UNVERIFIABLE');
          snapshot.decision = 'blocked';
        }
      }
    } catch (error) {
      const knownCodes = new Set([
        'NATIVE_INVENTORY_UNVERIFIABLE', 'APP_STATE_UNVERIFIABLE', 'PRESERVED_SERVICE_DRIFT',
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
    atomicJson(activeFile, { services: { [r.service]: { image } } });
  }
  function stop(recovering = false) {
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
    validateFiles();
    requireValue(databaseIdentity().oid === runtime().databaseOid, 'External database OID drift');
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
  function validateRestore(dir, checkpoint) {
    requireValue(checkpoint.existingReviewSha256 === reviewHash, 'Checkpoint belongs to a different reviewed deployment');
    const archive = path.join(dir, 'state.tar.gz');
    const members = run('tar', ['-tzf', archive]).split(/\r?\n/);
    requireValue(members.filter(member => member === 'review.json').length === 1
      && !members.some(member => member !== 'review.json'
        && path.posix.normalize(member.replace(/^\/+/, '')).replace(/\/+$/, '') === 'review.json'),
    'Invalid checkpoint inventory members');
    const raw = run('tar', ['-xOzf', archive, 'review.json']);
    let archived;
    try { archived = JSON.parse(raw); }
    catch { throw new Error('Invalid checkpoint inventory'); }
    requireValue(archived?.reviewHash === reviewHash, 'Checkpoint inventory mismatch');
  }
  return {
    pull: base.pull, imageId: base.imageId, select, validateConfig, validateRestore, stop, start,
    validateRelease(release) {
      if (release.migrationRequired) appDeploymentReadiness({ requireNativeIdle: true });
    },
    preflight() {
      validateConfig();
      appDeploymentReadiness();
      const info = validateApp();
      requireValue(info.State.Running === true && /^sha256:[a-f0-9]{64}$/.test(info.Image), 'Existing app is not running');
      const version = run('docker', ['exec', info.Id, 'node', '-p', "require('/app/package.json').version"]);
      requireValue(SEMVER.test(version), 'Invalid installed existing app version');
      const connected = JSON.parse(run('docker', ['exec', info.Id, 'node', '-e', `
        const {Pool}=require('pg'),p=new Pool({host:process.env.PG_HOST,port:Number(process.env.PG_PORT),
          database:process.env.PG_DATABASE,user:process.env.PG_USER,password:process.env.PG_PASSWORD});
        p.query("SELECT json_build_object('systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'oid',oid::text,'name',datname,'owner',pg_get_userbyid(datdba)) AS identity FROM pg_database WHERE datname=current_database()")
          .then(r=>console.log(JSON.stringify(r.rows[0].identity))).catch(()=>{console.error('App database identity verification failed');process.exitCode=1;}).finally(()=>p.end());
      `]));
      requireValue(isDeepStrictEqual(connected, databaseIdentity()), 'App is connected to a different database');
      return { image: info.Image, version, existingReviewSha256: reviewHash };
    },
    async health(version) {
      await waitForHealth(config, version, () => {
        validateConfig();
        run('docker', ['exec', r.database.containerId, 'psql', '-X', '-U', r.database.user,
          '-d', r.database.name, '-v', 'ON_ERROR_STOP=1', '-c', 'SELECT 1']);
      });
    },
    backup(dir, installed) {
      requireValue(installed.existingReviewSha256 === reviewHash, 'Checkpoint deployment review mismatch');
      validateConfig();
      run('docker', ['save', installed.image], { outputFile: path.join(dir, 'app-image.tar') });
      run('tar', ['-tf', path.join(dir, 'app-image.tar')], { capture: false });
      run('docker', ['exec', r.database.containerId, 'pg_dump', '-U', r.database.user, '-d', r.database.name, '-Fc'],
        { outputFile: path.join(dir, 'database.dump') });
      run('docker', ['exec', '-i', r.database.containerId, 'pg_restore', '--list'], { inputFile: path.join(dir, 'database.dump') });
    },
    snapshot(dir) {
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
        files: r.files, mounts: r.mounts, database: databaseIdentity(), preservedContainers: r.preservedContainers });
      for (let i = 0; i < r.files.length; i++) {
        const name = `configuration-${i}`;
        fs.copyFileSync(r.files[i].path, path.join(staging, name));
        fs.chmodSync(path.join(staging, name), 0o600);
        members.push(name);
      }
      run('tar', ['-czf', path.join(dir, 'state.tar.gz'), '-C', staging, 'review.json', ...members]);
      run('tar', ['-tzf', path.join(dir, 'state.tar.gz')], { capture: false });
    },
    migrate() {
      validateConfig();
      appDeploymentReadiness({ requireNativeIdle: true });
      const name = `athena-migrate-${crypto.randomUUID()}`;
      atomicJson(migrationFile, { reviewHash, name });
      compose('run', '--rm', '--no-deps', '--name', name, '--entrypoint', 'node', r.service, 'migrate/platform.js');
      fs.unlinkSync(migrationFile);
    },
    restore(dir, checkpoint) {
      validateRestore(dir, checkpoint);
      validateConfig(true);
      const staging = path.join(dir, `restore-${crypto.randomUUID()}`);
      fs.mkdirSync(staging, { mode: 0o700 });
      run('tar', ['-xzf', path.join(dir, 'state.tar.gz'), '-C', staging]);
      requireValue(readJson(path.join(staging, 'review.json'))?.reviewHash === reviewHash, 'Checkpoint inventory mismatch');
      run('docker', ['load', '--input', path.join(dir, 'app-image.tar')]);
      run('docker', ['exec', r.database.containerId, 'pg_dump', '-U', r.database.user, '-d', r.database.name, '-Fc'],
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
      db(`DROP DATABASE "${r.database.name}" WITH (FORCE)`);
      // The host-created, checksummed archive restores the original DB definition/ACLs as well as rows.
      run('docker', ['exec', '-i', r.database.containerId, 'pg_restore', '-U', r.database.user, '-d', 'postgres',
        '--create', '--exit-on-error'], { inputFile: path.join(dir, 'database.dump') });
      const recreated = databaseIdentity();
      atomicJson(identityFile, { ...runtime(), databaseOid: recreated.oid });
      select(checkpoint.image);
      fs.rmSync(path.join(root, 'existing-restore.json'));
      independentServices();
    },
  };
}
module.exports = { applicationInvariant, validateReview, createExistingDriver };
