'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { normalizeInventory } = require('../lib/keeperInventory');
const { unifiInventoryBatches, unifiTopologyBatches } = require('../lib/keeperInventorySources');
const {
  buildKeeperInventoryAutomation,
  buildKeeperUnifiCommandAutomation,
  UNIFI_COMMAND,
} = require('../integrations/openclaw/frost-core/keeper-inventory.cjs');
const { packageKeeperNativeRefresh, FILES: refreshPackageFiles } = require('../scripts/package-keeper-native-refresh');
const {
  acquireLock,
  createNativeInvoker,
  failureSummary,
  findGatewayPasswordFile,
  gatewayPasswordFile,
  runUnifiRefresh,
  indexObservations,
  unwrapNativeInvokeResponse,
} = require('../scripts/keeper-native-unifi-refresh');
const { snapshot, write, verify } = require('../scripts/keeper-native-import');

(async () => {
  const db = new PGlite();
  await db.waitReady;
  const pool = { query: (...args) => db.query(...args),
    async connect() { return { query: (...args) => db.query(...args), release() {} }; } };
  const refreshRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-refresh-test-'));
  try {
    const automation = buildKeeperInventoryAutomation();
    assert.ok(automation.nativeArguments.includes('--disabled'), 'No unattended activation before qualification');
    assert.ok(automation.nativeArguments.includes('--no-deliver'));
    assert.ok(automation.nativeArguments.includes('0 7 * * *'));
    assert.equal(automation.nativeArguments[automation.nativeArguments.indexOf('--tz') + 1], 'UTC');
    for (const builder of [buildKeeperInventoryAutomation, buildKeeperUnifiCommandAutomation]) {
      const custom = builder({ cron: '0 11 * * *', timeZone: 'Pacific/Auckland' }).nativeArguments;
      assert.equal(custom[custom.indexOf('--cron') + 1], '0 11 * * *');
      assert.equal(custom[custom.indexOf('--tz') + 1], 'Pacific/Auckland');
      assert.throws(() => builder({ cron: '' }), /schedule/);
      assert.throws(() => builder({ timeZone: 'not-a-time-zone' }), RangeError);
    }
    assert.ok(automation.nativeArguments.at(-1).includes('skills/keeper-inventory/SKILL.md'));
    assert.equal(automation.nativeArguments.includes('--model'), false, 'Native model defaults remain authoritative');
    const commandAutomation = buildKeeperUnifiCommandAutomation();
    assert.equal(commandAutomation.enabled, false, 'Candidate command job is never registered enabled');
    assert.equal(commandAutomation.source, 'unifi-network');
    assert.ok(commandAutomation.nativeArguments.includes('--disabled'));
    assert.ok(commandAutomation.nativeArguments.includes('--no-deliver'));
    assert.ok(commandAutomation.nativeArguments.includes('0 7 * * *'));
    assert.ok(commandAutomation.nativeArguments.includes('600'));
    assert.equal(commandAutomation.nativeArguments.includes('--model'), false);
    const commandArgv = JSON.parse(commandAutomation.nativeArguments[
      commandAutomation.nativeArguments.indexOf('--command-argv') + 1]);
    assert.deepEqual(commandArgv, ['node', UNIFI_COMMAND]);
    assert.equal(UNIFI_COMMAND, '/home/node/.openclaw/keeper-inventory/scripts/keeper-native-unifi-refresh.js');
    assert.deepEqual(gatewayPasswordFile(['node', 'openclaw.mjs', 'gateway', '--password-file', '/run/secrets/gateway']),
      '/run/secrets/gateway');
    assert.throws(() => gatewayPasswordFile(['node', '--password-file', 'relative']), /absolute/);
    assert.throws(() => gatewayPasswordFile(['node']), { code: 'GATEWAY_PASSWORD_FILE_MISSING' });
    assert.throws(() => gatewayPasswordFile(['node', '--password-file', '/one', '--password-file', '/two']),
      { code: 'GATEWAY_PASSWORD_FILE_AMBIGUOUS' });

    const procRoot = path.join(refreshRoot, 'proc');
    const writeProcEntry = (pid, parent, argv) => {
      const directory = path.join(procRoot, String(pid));
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, 'status'), `Name:\ttest\nPPid:\t${parent}\n`);
      fs.writeFileSync(path.join(directory, 'cmdline'), argv.join('\0') + '\0');
    };
    writeProcEntry(20, 10, ['node', 'refresh.js']);
    writeProcEntry(10, 1, ['node', 'gateway', '--password-file', '/run/secrets/gateway']);
    assert.equal(findGatewayPasswordFile({ procRoot, startPid: 20 }), '/run/secrets/gateway',
      'A missing child flag may inherit the actual Gateway ancestor source');
    writeProcEntry(21, 10, ['node', '--password-file', '/one', '--password-file', '/two']);
    assert.throws(() => findGatewayPasswordFile({ procRoot, startPid: 21 }),
      { code: 'GATEWAY_PASSWORD_FILE_AMBIGUOUS' },
      'An ambiguous nearer Gateway source must not fall through to an ancestor credential');

    const distDirectory = path.join(refreshRoot, 'native-dist');
    fs.mkdirSync(distDirectory);
    fs.writeFileSync(path.join(distDirectory, 'gateway-secret-options-fixture.mjs'),
      "export const t = () => ({ gatewayPassword: 'fixture-password' });");
    fs.writeFileSync(path.join(distDirectory, 'gateway-rpc.runtime-implementation.mjs'),
      'export const t = async (_method, _options, params) => ({ ok: true, toolName: params.name,'
      + ' output: { structuredContent: { capabilities: { graph: { available: true } } } } });');
    const facade = path.join(distDirectory, 'gateway-rpc.runtime-facade.mjs');
    fs.writeFileSync(facade,
      "export { t as callGatewayFromCliRuntime } from './gateway-rpc.runtime-implementation.mjs';");
    const configPath = path.join(refreshRoot, 'native-config.json');
    fs.writeFileSync(configPath, JSON.stringify({ gateway: { mode: 'local', auth: { mode: 'password' } } }));
    const invokerOptions = { procRoot, startPid: 20, distDirectory, configPath };
    const nativeInvoker = await createNativeInvoker(invokerOptions);
    assert.deepEqual(await nativeInvoker('keeper_capabilities', {}),
      { capabilities: { graph: { available: true } } },
      'A stock facade plus implementation chunk resolves the named RPC contract');
    const duplicateFacade = path.join(distDirectory, 'gateway-rpc.runtime-duplicate.mjs');
    fs.copyFileSync(facade, duplicateFacade);
    await assert.rejects(createNativeInvoker(invokerOptions), /unsupported or ambiguous/,
      'Multiple named RPC entry points must not pick an arbitrary implementation');
    fs.unlinkSync(duplicateFacade);
    fs.unlinkSync(facade);
    await assert.rejects(createNativeInvoker(invokerOptions), /unsupported or ambiguous/,
      'A minified chunk alone must not be mistaken for the named RPC contract');

    const packagePath = path.join(refreshRoot, 'package');
    const packageResult = packageKeeperNativeRefresh(packagePath);
    assert.equal(packageResult.files, 7);
    assert.equal(packageResult.includes_secrets, false);
    const manifest = JSON.parse(fs.readFileSync(path.join(packagePath, 'manifest.json'), 'utf8'));
    assert.equal(manifest.includesSecrets, false);
    assert.deepEqual(Object.keys(manifest.files).sort(), [...refreshPackageFiles].sort());
    if (process.platform !== 'win32') for (const file of refreshPackageFiles) {
      assert.equal(fs.statSync(path.join(packagePath, file)).mode & 0o077, 0, 'Staged refresh source is private');
    }
    assert.throws(() => packageKeeperNativeRefresh(packagePath), /must not already exist/);
    for (const file of ['003_keeper.sql', '004_keeper_ontology.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', file), 'utf8'));
    }
    const repo = createKeeperRepository(pool);
    const input = {
      idempotency_key: 'initial', source: 'homeassistant', observed_at: new Date().toISOString(),
      records: [
        { key: 'floor:one', kind: 'place', name: 'Ground', facts: { floor_level: 0 } },
        { key: 'area:one', kind: 'place', name: 'Office', facts: {}, located_in: 'floor:one' },
        { key: 'device:one', kind: 'device', name: 'Lamp', facts: { model: 'Fixture' }, located_in: 'area:one' },
      ],
    };
    const first = await repo.inventory('home', input);
    assert.equal(first.entities.length, 3);
    assert.equal(first.observation_ids.length, 5);
    assert.equal(first.changed_observations, 5);
    assert.deepEqual(await repo.inventory('home', input), first, 'Exact replay returns original receipt');
    const repeat = await repo.inventory('home', { ...input, idempotency_key: 'second' });
    assert.deepEqual(repeat.entities, first.entities);
    assert.equal(repeat.changed_observations, 0, 'Unchanged snapshot does not grow observations/revisions');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM keeper.revisions')).rows[0].n, 5);
    assert.equal((await repo.listState('home', {})).length, 3);
    assert.equal((await repo.listState('home', {}))[0].freshness, 'current');
    assert.equal((await repo.listState('home', {}))[0].value.present, true);
    await assert.rejects(repo.inventory('home', { ...input, records: [input.records[0]] }), /different input/);
    const changed = structuredClone(input);
    changed.idempotency_key = 'renamed';
    changed.records[2].name = 'Renamed lamp';
    assert.equal((await repo.inventory('home', changed)).changed_observations, 1);
    assert.equal((await repo.listEntities('home', { query: 'Renamed' }))[0].id, first.entities.find(e => e.key === 'device:one').id);
    const missing = await repo.inventory('home', { ...input, idempotency_key: 'partial', records: [input.records[0]] });
    assert.equal(missing.missing_records_deleted, false);
    assert.equal((await repo.listEntities('home', {})).length, 3, 'Partial scans never delete');
    const other = await repo.inventory('another-owner', { ...input, idempotency_key: 'other' });
    assert.notEqual(other.entities[0].id, first.entities[0].id);
    const unifi = await repo.inventory('home', { ...input, idempotency_key: 'network', source: 'unifi-network',
      records: [{ key: 'device:one', kind: 'device', name: 'Lamp', facts: {} }] });
    assert.notEqual(unifi.entities[0].id, first.entities.find(e => e.key === 'device:one').id,
      'Identical source key/name in different sources is not a proven identity merge');
    const manyUnifi = { ok: true, toolName: 'unifi_network__read', output: { structuredContent: {
      source: 'unifi-direct', domain: 'network', operation: 'devices', site: 'batch-site',
      observedAt: input.observed_at, data: { count: 41, truncated: false,
        items: Array.from({ length: 41 }, (_, index) => ({ _id: `batch-${index}`, name: `Device ${index}` })) },
    } } };
    const batches = unifiInventoryBatches(manyUnifi).batches;
    for (const batch of batches) await repo.inventory('batch-owner', batch);
    const batchObservations = await repo.listObservations('batch-owner', { limit: 100 });
    assert.equal(batchObservations.filter(row => row.predicate === 'located_in').length, 41,
      'Parent site exists before a multi-batch inventory writes device locations');
    const topologyRecords = [
      { key: 'client:one', kind: 'device', name: 'Client', facts: { ap_mac: '00:00:00:00:00:01' },
        related_to: ['device:ap'] },
      { key: 'device:ap', kind: 'device', name: 'AP', facts: {}, related_to: ['device:switch'] },
      { key: 'device:switch', kind: 'device', name: 'Switch', facts: {} },
    ];
    const topologyInput = { source: 'unifi-network', observed_at: input.observed_at,
      records: topologyRecords, idempotency_key: 'topology-first' };
    await repo.inventory('topology-owner', topologyInput);
    const topologyRows = await repo.listObservations('topology-owner', { limit: 100 });
    const links = topologyRows.filter(row => row.predicate === 'related_to');
    assert.equal(links.length, 2);
    assert.ok(links.every(row => row.status === 'asserted' && row.source_system === 'unifi-network:topology'));
    const noLinks = { ...topologyInput, idempotency_key: 'topology-remove',
      observed_at: new Date(Date.parse(input.observed_at) + 1).toISOString(),
      records: [{ ...topologyRecords[0], related_to: [] }] };
    await assert.rejects(repo.inventory('topology-owner', noLinks), /explicitly retract/);
    const removed = (await repo.listObservations('topology-owner', { limit: 100 }))
      .find(row => row.id === links.find(link => link.source_key === 'client:one').id);
    assert.equal(removed.status, 'asserted', 'Missing topology fields cannot retract a relationship');
    assert.deepEqual((await repo.history('topology-owner', removed.id)).map(row => row.status),
      ['asserted']);
    const topologyReceipt = (operation, items) => ({ ok: true, toolName: 'unifi_network__read',
      output: { structuredContent: { source: 'unifi-direct', domain: 'network', operation,
        site: 'synthetic', observedAt: input.observed_at,
        data: { count: items.length, truncated: false, items } } } });
    const preparedTopology = unifiTopologyBatches({
      devices: topologyReceipt('devices', [
        { _id: 'ap', name: 'AP', mac: '00:00:00:00:00:01', uplink_mac: '00:00:00:00:00:02' },
        { _id: 'switch', name: 'Switch', mac: '00:00:00:00:00:02' },
      ]),
      clients: topologyReceipt('clients', [{ _id: 'client', name: 'Client', ap_mac: '00:00:00:00:00:01' }]),
      networks: topologyReceipt('networks', []),
    });
    for (const batch of preparedTopology.batches) await repo.inventory('topology-path-owner', batch);
    const pathRows = await db.query(
      `WITH RECURSIVE paths(id, depth) AS (
         SELECT entity_id,0 FROM keeper.identities WHERE owner=$1 AND namespace='inventory:unifi-network'
           AND source_key='client:client'
         UNION ALL
         SELECT o.target_id,p.depth+1 FROM paths p JOIN keeper.observations o ON o.owner=$1 AND o.entity_id=p.id
           JOIN keeper.revisions r ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
         WHERE o.kind='relationship' AND r.status='asserted' AND p.depth<3
       ) SELECT i.source_key,paths.depth FROM paths JOIN keeper.identities i ON i.owner=$1 AND i.entity_id=paths.id
         WHERE i.source_key='site:synthetic' AND paths.depth=3`,
      ['topology-path-owner']);
    assert.ok(pathRows.rows.length > 0, 'Canonical source-backed client→AP→switch→site path exists');
    const topologyOwner = 'topology-refresh-owner';
    const topologySources = {
      devices: topologyReceipt('devices', [
        { _id: 'ap', name: 'AP', mac: '00:00:00:00:00:01', uplink_mac: '00:00:00:00:00:02' },
        { _id: 'switch', name: 'Switch', mac: '00:00:00:00:00:02' },
      ]),
      clients: topologyReceipt('clients', [{ _id: 'client', name: 'Client', ap_mac: '00:00:00:00:00:01' }]),
      networks: topologyReceipt('networks', [{ _id: 'lan', name: 'LAN', vlan: 12 }]),
    };
    const sourceOperations = [];
    const topologyInvoke = async (name, args) => {
      switch (name) {
        case 'unifi_network__read':
          sourceOperations.push(args.operation);
          return topologySources[args.operation];
        case 'keeper_inventory_reconcile': return repo.inventory(topologyOwner, args);
        case 'keeper_entities_search': return { entities: await repo.listEntities(topologyOwner, args) };
        case 'keeper_observations_search': return { observations: await repo.listObservations(topologyOwner, args) };
        case 'keeper_state_list': return { state: await repo.listState(topologyOwner, args) };
        case 'keeper_capabilities':
          return { capabilities: { graph: { available: true }, semantic: { available: true } } };
        case 'keeper_graph_traverse': {
          const entities = await repo.listEntities(topologyOwner, { limit: 100 });
          const rows = await repo.listObservations(topologyOwner, { entity_id: args.entity_id, limit: 100 });
          return { graph: { engine: 'apache_age', paths: rows.filter(row => row.id === args.observation_id
            && row.kind === 'relationship' && row.status === 'asserted').map(row => ({
            depth: 1, entities: [entities.find(entity => entity.id === row.entity_id),
              entities.find(entity => entity.id === row.target_id)], relationships: [row],
          })) } };
        }
        case 'keeper_semantic_index':
          return { engine: 'pgvector', indexed: args.observation_ids.map(observation_id => ({ observation_id })) };
        default: throw new Error(`Unexpected topology fixture tool ${name}`);
      }
    };
    const topologyRefresh = await runUnifiRefresh({
      invoke: topologyInvoke, stateDirectory: path.join(refreshRoot, 'topology-state'),
    });
    assert.deepEqual(sourceOperations, ['devices', 'clients', 'networks']);
    assert.equal(topologyRefresh.verified_entities, 5);
    assert.equal(topologyRefresh.graph_paths, 6);
    assert.equal(topologyRefresh.indexed_observations, 11);
    const count = (await db.query('SELECT count(*)::int AS n FROM keeper.entities')).rows[0].n;
    for (const records of [
      [{ key: 'fresh', kind: 'device', name: 'New', facts: {}, located_in: 'missing' }],
      [{ ...input.records[0], kind: 'device' }],
      [{ key: 'bad-target', kind: 'device', name: 'X', facts: {}, located_in: 'device:one' }],
    ]) {
      await assert.rejects(repo.inventory('home', { ...input, idempotency_key: 'rollback-' + records[0].key, records }));
      assert.equal((await db.query('SELECT count(*)::int AS n FROM keeper.entities')).rows[0].n, count, 'Whole batch rolls back');
    }
    const stale = { ...input, idempotency_key: 'old', observed_at: new Date(Date.now() - 10000).toISOString() };
    await assert.rejects(repo.inventory('home', stale), /newer evidence/);
    const secondFloor = { key: 'floor:two', kind: 'place', name: 'Upper', facts: {} };
    await repo.inventory('home', { ...input, idempotency_key: 'second-floor', records: [secondFloor] });
    const moved = { ...input, idempotency_key: 'moved',
      records: [{ ...input.records[1], located_in: secondFloor.key }] };
    await assert.rejects(repo.inventory('home', moved), /explicitly retract/);
    const areaId = first.entities.find(entity => entity.key === 'area:one').id;
    const previousLocation = (await repo.listObservations('home', { entity: areaId }))
      .find(observation => observation.entity_id === areaId && observation.predicate === 'located_in');
    assert.ok(previousLocation);
    await repo.writeObservation('home', { idempotency_key: 'retract-old-location',
      id: previousLocation.id, entity_id: areaId, kind: 'relationship',
      predicate: 'located_in', target_id: previousLocation.target_id, value: null,
      status: 'retracted', reason: 'Source moved area to another floor',
      source: { system: 'homeassistant', key: 'area:one' },
      observed_at: input.observed_at, valid_from: input.observed_at, expected_revision: 1 });
    assert.equal((await repo.inventory('home', moved)).changed_observations, 1);
    const history = await repo.history('home', previousLocation.id);
    assert.deepEqual(history.map(revision => revision.status), ['asserted', 'retracted'],
      'Moving appends a new relationship without rewriting the old target or its history');
    const newerTime = new Date(Date.parse(input.observed_at) + 1000).toISOString();
    await repo.inventory('home', { ...input, idempotency_key: 'newer-unchanged',
      observed_at: newerTime, records: [input.records[0]] });
    await assert.rejects(repo.inventory('home', { ...input, idempotency_key: 'older-unchanged',
      records: [input.records[0]] }), /newer evidence/,
    'Identity freshness rejects older evidence even when stable facts have not changed');
    for (const invalid of [
      { records: [] }, { records: Array(41).fill(input.records[0]) },
      { records: [input.records[0], input.records[0]] }, { owner: 'override' },
      { source: 'work' }, { observed_at: new Date(Date.now() + 120000).toISOString() },
      { observed_at: '2020-01-01T00:00:00Z' },
      { records: [{ ...input.records[0], facts: { password: 'not-accepted' } }] },
      { records: [{ ...input.records[0], facts: { health: 'online' } }] },
    ]) assert.throws(() => normalizeInventory({ ...input, ...invalid }));
    const nativeReceipt = { ok: true, toolName: 'unifi_network__read', output: { structuredContent: {
      source: 'unifi-direct', domain: 'network', operation: 'devices', observedAt: input.observed_at,
      data: { count: 1, truncated: false, items: [
        { _id: 'native-source', name: 'Native fixture', model: 'Fixture', state: 1, uptime: 123 },
      ] },
    } } };
    assert.deepEqual(unwrapNativeInvokeResponse('unifi_network__read', nativeReceipt), nativeReceipt,
      'Source invocation preserves the exact direct tools.invoke receipt for provenance validation');
    assert.deepEqual(unwrapNativeInvokeResponse('keeper_capabilities', {
      ok: true, toolName: 'keeper_capabilities', source: 'plugin',
      output: { structuredContent: { capabilities: { semantic: { available: true } } } },
    }), { capabilities: { semantic: { available: true } } });
    assert.deepEqual(unwrapNativeInvokeResponse('keeper_capabilities', {
      ok: true, toolName: 'keeper_capabilities', source: 'plugin',
      output: { content: [{ type: 'text', text: '{"capabilities":{"graph":{"available":true}}}' }] },
    }), { capabilities: { graph: { available: true } } });
    const indexingBatches = [];
    const indexIds = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
    const indexed = await indexObservations(async (name, args) => {
      if (name === 'keeper_capabilities') return { capabilities: { semantic: { available: true } } };
      assert.equal(name, 'keeper_semantic_index');
      indexingBatches.push(args.observation_ids);
      return { engine: 'pgvector', indexed: args.observation_ids.map(id => ({ observation_id: id })) };
    }, indexIds);
    assert.deepEqual(indexingBatches, indexIds.map(id => [id]),
      'A scheduled refresh cannot place several serial provider calls behind one native request deadline');
    assert.equal(indexed.indexed, 2);
    for (const invalidEnvelope of [
      { toolName: 'keeper_capabilities', output: { structuredContent: {} } },
      { ok: true, toolName: 'another_tool', output: { structuredContent: {} } },
      { ok: false, toolName: 'keeper_capabilities', error: { code: 'forbidden' } },
      { ok: true, toolName: 'keeper_capabilities', output: { isError: true } },
      { ok: true, toolName: 'keeper_capabilities', output: { content: [{ text: 'not json' }] } },
      { payload: { ok: true, toolName: 'keeper_capabilities', output: { structuredContent: {} } } },
    ]) assert.throws(() => unwrapNativeInvokeResponse('keeper_capabilities', invalidEnvelope),
      /Native|tools\.invoke/);
    const [nativeBatch] = unifiInventoryBatches(nativeReceipt).batches;
    const nativeStored = await repo.inventory('native-source-owner', nativeBatch);
    assert.equal(nativeStored.changed_observations, 1);
    assert.deepEqual(await repo.inventory('native-source-owner', nativeBatch), nativeStored);
    assert.equal((await repo.inventory('native-source-owner', {
      ...nativeBatch, idempotency_key: nativeBatch.idempotency_key + ':verify',
    })).changed_observations, 0);
    const [nativeObservation] = await repo.listObservations('native-source-owner', {
      entity_id: nativeStored.entities[0].id,
    });
    assert.equal(nativeObservation.source_key, 'device:native-source');
    assert.equal(nativeObservation.source_system, 'unifi-network');
    assert.equal(new Date(nativeObservation.observed_at).toISOString(), input.observed_at);
    assert.deepEqual(nativeObservation.value, {
      name: 'Native fixture', model: 'Fixture', source_type: 'device',
    });
    assert.equal(nativeObservation.knowledge_type, 'remembered_observation');
    assert.equal(nativeObservation.live, false);

    const refreshOwner = `scheduled-unifi-${require('node:crypto').randomUUID()}`;
    let sourceReads = 0;
    let failAfterCommit = true;
    const attemptedKeys = [];
    const refreshInvoke = async (name, args) => {
      switch (name) {
        case 'unifi_network__read':
          sourceReads++;
          return nativeReceipt;
        case 'keeper_capabilities':
          return { capabilities: { graph: { available: true }, semantic: { available: true } } };
        case 'keeper_inventory_reconcile': {
          attemptedKeys.push(args.idempotency_key);
          const result = await repo.inventory(refreshOwner, args);
          if (failAfterCommit) {
            failAfterCommit = false;
            throw new Error('Synthetic lost response after committed isolated write');
          }
          return result;
        }
        case 'keeper_entities_search':
          return { entities: await repo.listEntities(refreshOwner, args) };
        case 'keeper_observations_search':
          return { observations: await repo.listObservations(refreshOwner, args) };
        case 'keeper_observation_history':
          return { revisions: await repo.history(refreshOwner, args.observation_id) };
        case 'keeper_state_list':
          return { state: await repo.listState(refreshOwner, args) };
        case 'keeper_graph_traverse':
          return { graph: { engine: 'apache_age', paths: [] } };
        case 'keeper_semantic_index':
          return { engine: 'pgvector', indexed: args.observation_ids.map(observation_id => ({ observation_id })) };
        default:
          throw new Error('Unexpected scheduled refresh tool ' + name);
      }
    };
    const pendingPath = path.join(refreshRoot, 'state', 'unifi-refresh.pending.json');
    const lostWrite = await runUnifiRefresh({
      invoke: refreshInvoke, stateDirectory: path.dirname(pendingPath), topology: false,
    }).then(() => assert.fail('Ambiguous committed write must stop for recovery'),
      error => error);
    assert.equal(lostWrite.stage, 'keeper_write');
    assert.equal(lostWrite.code, 'KEEPER_WRITE_UNCONFIRMED');
    assert.deepEqual(failureSummary(lostWrite), { stage: 'keeper_write', code: 'KEEPER_WRITE_UNCONFIRMED' });
    assert.match(lostWrite.cause.message, /lost response/);
    assert.equal(sourceReads, 1);
    assert.equal(fs.existsSync(pendingPath), true, 'Ambiguous committed batch retains the exact source payload');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(pendingPath).mode & 0o077, 0, 'Pending source evidence is private');
    }
    const pending = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));
    assert.equal(pending.source_receipt_sha256, require('../lib/keeperKnowledge').fingerprint(nativeReceipt));
    const recovery = await runUnifiRefresh({
      invoke: refreshInvoke, stateDirectory: path.dirname(pendingPath), topology: false,
    });
    assert.equal(sourceReads, 1, 'Recovery reuses its exact source receipt instead of collecting new evidence');
    assert.equal(attemptedKeys[0], attemptedKeys[1], 'Ambiguous recovery retries the identical idempotency key');
    assert.equal(recovery.verified_entities, 1);
    assert.equal(recovery.graph_engine, 'apache_age');
    assert.equal(recovery.indexed_observations, 1);
    assert.equal(fs.existsSync(pendingPath), false, 'Pending evidence is removed only after readback/index success');
    const auditPath = path.join(path.dirname(pendingPath), 'unifi-refresh-receipts.json');
    const audit = JSON.parse(fs.readFileSync(auditPath, 'utf8'));
    if (process.platform !== 'win32') assert.equal(fs.statSync(auditPath).mode & 0o077, 0);
    assert.equal(audit.rows.length, 1);
    assert.equal(Object.hasOwn(audit.rows[0], 'source_receipt'), false,
      'Retained audit contains only bounded summary, never raw inventory');
    const release = acquireLock(path.dirname(pendingPath), Date.now());
    const lockedRun = await runUnifiRefresh({
      invoke: refreshInvoke, stateDirectory: path.dirname(pendingPath),
    }).then(() => assert.fail('Concurrent refresh must fail closed'), error => error);
    assert.equal(lockedRun.stage, 'run_lock');
    assert.equal(lockedRun.code, 'REFRESH_LOCK_HELD');
    assert.equal(lockedRun.cause.code, 'REFRESH_LOCK_HELD');
    assert.equal(lockedRun.cause.cause.code, 'EEXIST');
    release();
    const refreshed = await runUnifiRefresh({
      invoke: refreshInvoke, stateDirectory: path.dirname(pendingPath), topology: false,
    });
    assert.equal(sourceReads, 2);
    assert.equal(refreshed.verified_entities, 1);
    assert.equal((await repo.listEntities(refreshOwner, {})).length, 1);
    assert.equal((await repo.listObservations(refreshOwner, {
      entity_id: (await repo.listEntities(refreshOwner, {}))[0].id,
    })).filter(row => row.predicate === 'inventory').length, 1,
    'Same-source scheduled refresh does not duplicate canonical facts');
    const sourceReadFailure = new Error('private source payload must never be logged');
    const failedRun = await runUnifiRefresh({
      invoke: async () => { throw sourceReadFailure; },
      stateDirectory: path.join(refreshRoot, 'failed-source-state'),
    }).then(() => assert.fail('Source failure must not be reported as success'), error => error);
    assert.equal(failedRun.stage, 'source_read');
    assert.equal(failedRun.code, 'NATIVE_SOURCE_READ_FAILED');
    assert.equal(failedRun.cause, sourceReadFailure);
    assert.doesNotMatch(JSON.stringify(failureSummary(failedRun)), /private source payload/);

    const invoke = async (name, args) => {
      const owner = 'native-source-owner';
      switch (name) {
        case 'keeper_capabilities': return { capabilities: { graph: { available: true } } };
        case 'keeper_entities_search': return { entities: await repo.listEntities(owner, args) };
        case 'keeper_observations_search': return { observations: await repo.listObservations(owner, args) };
        case 'keeper_observation_history': return { revisions: await repo.history(owner, args.observation_id) };
        case 'keeper_state_list': return { state: await repo.listState(owner, args) };
        case 'keeper_inventory_reconcile': return repo.inventory(owner, args);
        case 'keeper_graph_traverse':
          assert.equal(args.direction, 'outgoing', 'Use a repository-supported traversal direction');
          return { graph: { engine: 'apache_age', paths: [] } };
        default: throw new Error('Unexpected orchestration tool ' + name);
      }
    };
    const before = await snapshot(invoke);
    assert.equal(before.entities.length, 1);
    assert.equal(before.histories.length, 1);
    const receipts = [];
    await write(invoke, { batches: [nativeBatch] }, receipt => receipts.push(receipt));
    assert.equal(receipts.length, 2, 'A bounded native write records original and unchanged new-key receipts');
    const readback = await verify(invoke, { batches: [nativeBatch] });
    assert.equal(readback.verified_entities, 1);
    assert.equal(readback.relationships_inferred, 0);
    assert.deepEqual(readback.observation_ids, [nativeObservation.id]);
    await assert.rejects(snapshot(async name => name === 'keeper_capabilities' ? {}
      : { entities: Array(100).fill({ id: nativeStored.entities[0].id }) }), /saturated/);
    await assert.rejects(verify(async (name, args) => name === 'keeper_observations_search'
      ? { observations: [] } : invoke(name, args), { batches: [nativeBatch] }), /fact not confirmed/);
    await assert.rejects(verify(async (name, args) => name === 'keeper_state_list'
      ? { state: [] } : invoke(name, args), { batches: [nativeBatch] }), /freshness missing/);
    await assert.rejects(verify(async (name, args) => name === 'keeper_graph_traverse'
      ? { graph: { engine: 'keyword', paths: [] } } : invoke(name, args), { batches: [nativeBatch] }));
    await assert.rejects(verify(async (name, args) => name === 'keeper_capabilities'
      ? { capabilities: { graph: { available: false } } } : invoke(name, args), { batches: [nativeBatch] }), /AGE capability is unavailable/);
    let attemptedWrites = 0;
    await assert.rejects(write(async () => { attemptedWrites++; }, {
      batches: [{ ...nativeBatch, observed_at: '2000-01-01T00:00:00Z' }],
    }, () => {}), /within the last hour/);
    assert.equal(attemptedWrites, 0, 'Stale prepared source is rejected before any native effect');
    await assert.rejects(write(async () => ({ ...nativeStored, entities: [] }),
      { batches: [nativeBatch] }, () => { throw new Error('Invalid receipt must not be recorded'); }));
    let receiptCalls = 0;
    const uncertain = [];
    await assert.rejects(write(async () => {
      receiptCalls++;
      if (receiptCalls === 2) throw new Error('Synthetic ambiguous native transport');
      return nativeStored;
    }, { batches: [nativeBatch] }, receipt => uncertain.push(receipt)), /ambiguous native transport/);
    assert.equal(uncertain.length, 1, 'Confirmed original receipt survives a later replay failure');
    await assert.rejects(write(async () => nativeStored, {
      batches: [nativeBatch],
    }, () => {}), /Unchanged new-key reconciliation/);

    const haOwner = 'ha-import-helper-fixture';
    const haPayload = { batches: [{ ...input, idempotency_key: 'ha-import-helper' }] };
    const haInvoke = async (name, args) => {
      switch (name) {
        case 'keeper_inventory_reconcile': return repo.inventory(haOwner, args);
        case 'keeper_entities_search': return { entities: await repo.listEntities(haOwner, args) };
        case 'keeper_observations_search': return { observations: await repo.listObservations(haOwner, args) };
        case 'keeper_state_list': return { state: await repo.listState(haOwner, args) };
        case 'keeper_capabilities': return { capabilities: { graph: { available: true } } };
        case 'keeper_graph_traverse': {
          // Contract fixture only; PGlite cannot establish actual AGE execution.
          const entities = await repo.listEntities(haOwner, {});
          const relationships = (await repo.listObservations(haOwner, { entity_id: args.entity_id }))
            .filter(row => row.entity_id === args.entity_id && row.kind === 'relationship'
              && row.status === 'asserted' && (!args.predicate || row.predicate === args.predicate));
          return { graph: { engine: 'apache_age', paths: relationships.map(row => ({
            depth: 1,
            entities: [entities.find(entity => entity.id === row.entity_id),
              entities.find(entity => entity.id === row.target_id)],
            relationships: [row],
          })) } };
        }
        default: throw new Error('Unexpected HA import fixture tool ' + name);
      }
    };
    const haReceipts = [];
    await write(haInvoke, haPayload, receipt => haReceipts.push(receipt));
    assert.equal(haReceipts.length, 2);
    assert.equal(haReceipts[0].result.observation_ids.length, 5,
      'Three HA records with two explicit locations return five observations, not three');
    const haReadback = await verify(haInvoke, haPayload);
    assert.equal(haReadback.verified_entities, 3);
    assert.equal(haReadback.relationships_inferred, 0);
    assert.equal(haReadback.observation_ids.length, 5,
      'Verified location relationships are included in semantic indexing IDs');
    assert.deepEqual([...haReadback.observation_ids].sort(),
      [...haReceipts[0].result.observation_ids].sort());
    assert.equal((await db.query('SELECT count(*)::int AS n FROM keeper.revisions WHERE owner=$1',
      [haOwner])).rows[0].n, 5, 'New-key replay leaves HA revision history unchanged');
    const haDeviceOnly = { batches: [{
      ...input, records: [input.records[2]], idempotency_key: 'ha-import-device-only',
    }] };
    assert.equal((await verify(haInvoke, haDeviceOnly)).observation_ids.length, 2,
      'A referenced location can resolve through its source identity outside the current batch');
    for (const mutate of [
      rows => rows.filter(row => row.kind !== 'relationship'),
      rows => rows.map(row => row.kind === 'relationship' ? { ...row, target_id: row.entity_id } : row),
      rows => rows.map(row => row.kind === 'relationship' ? { ...row, source_system: 'unifi-network' } : row),
      rows => rows.map(row => row.kind === 'relationship' ? { ...row, status: 'retracted' } : row),
      rows => rows.map(row => row.kind === 'relationship' ? { ...row, validity: 'outside_validity' } : row),
    ]) await assert.rejects(verify(async (name, args) => {
      const result = await haInvoke(name, args);
      return name === 'keeper_observations_search'
        ? { observations: mutate(result.observations) } : result;
    }, haPayload), assert.AssertionError, 'Missing/misattributed/inactive locations cannot qualify readback');
    await assert.rejects(verify(async (name, args) => name === 'keeper_graph_traverse'
      ? { graph: { engine: 'apache_age', paths: [] } } : haInvoke(name, args),
    haPayload), /missing from AGE readback/);
    for (const ids of [
      haReceipts[0].result.observation_ids.slice(0, 3),
      Array(5).fill(haReceipts[0].result.observation_ids[0]),
    ]) await assert.rejects(write(async () => ({
      ...haReceipts[0].result, observation_ids: ids,
    }), haPayload, () => assert.fail('Malformed HA receipt must not be recorded')));
    console.log('Keeper inventory: real PostgreSQL atomicity, replay, duplicate-free reruns, revisions, '
      + 'scope/source separation, typed locations, partial-scan safety, freshness and invalid-input controls passed');
  } finally {
    await db.close();
    fs.rmSync(refreshRoot, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
