'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { validatePolicy, DEFAULT_POLICY } = require('./policy');
const ID = /^[a-f0-9]{32}$/;
const OWNER = /^[a-f0-9]{64}$/;
const TERMINAL = new Set(['review', 'accepted', 'declined', 'failed', 'canceled', 'interrupted']);
const reject = (message, status = 400) => Object.assign(new Error(message), { status });
const id = () => crypto.randomBytes(16).toString('hex');
function previewEvidence(items) {
  return { files: items.length, operations: [...new Set(items.map(item => item.input.operation))],
    items: items.map(item => ({ title: item.input.title, operation: item.input.operation, trackPlan: item.trackPlan ? {
      sha256: item.trackPlan.sha256, drop: item.trackPlan.drop, rename: item.trackPlan.rename,
      knownAudioBytes: item.trackPlan.knownAudioBytes, audioRetention: item.trackPlan.audioRetention,
    } : null })) };
}

function localClock(policy, timestamp) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: policy.timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(timestamp))
    .map(part => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, weekend: ['Sat', 'Sun'].includes(parts.weekday),
    minute: Number(parts.hour) * 60 + Number(parts.minute) };
}
function inWindow(policy, timestamp) {
  const clock = localClock(policy, timestamp);
  const values = clock.weekend ? policy.weekend : policy.weekdays;
  const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  const start = minutes(values.start), end = minutes(values.end);
  return start === end || (start < end ? clock.minute >= start && clock.minute < end
    : clock.minute >= start || clock.minute < end);
}

function createBatches(stateDirectory, { worker, now = Date.now, onError = error =>
  console.error('Media batch scheduler stopped:', error.message), timers = true } = {}) {
  const file = path.join(stateDirectory, 'batches.json');
  const plans = new Map();
  let state, serial = Promise.resolve(), timer, closed = false, fault = null;
  const locked = run => {
    const operation = serial.then(run);
    serial = operation.catch(() => {});
    return operation;
  };
  const authorize = owner => { if (!OWNER.test(owner || '')) throw reject('Authenticated operator required', 403); };
  async function save() {
    state.started = state.started.filter(time => time >= now() - 7 * 86400000);
    const bytes = JSON.stringify(state);
    if (Buffer.byteLength(bytes) > 8 * 1024 * 1024) {
      fault = 'Batch history is full; scheduling stopped until terminal summaries are cleared and persistence is confirmed.';
      clearTimeout(timer);
      throw reject('Batch history is full; clear terminal batch records first', 409);
    }
    const temporary = file + '.' + id() + '.tmp';
    try {
      const handle = await fs.open(temporary, 'wx', 0o600);
      try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
      await fs.rename(temporary, file);
      if (process.platform !== 'win32') {
        const directory = await fs.open(stateDirectory, 'r');
        try { await directory.sync(); } finally { await directory.close(); }
      }
    } catch (error) {
      fault = 'Batch persistence could not be confirmed; scheduling stopped.';
      clearTimeout(timer);
      throw error;
    }
  }
  function usedToday() {
    const today = localClock(state.policy, now()).day;
    return state.started.filter(time => localClock(state.policy, time).day === today).length;
  }
  async function view(batch) {
    const owned = worker.backupStatuses
      ? await worker.backupStatuses(batch.items.filter(item => item.jobId).map(item => item.jobId)) : null;
    const items = await Promise.all(batch.items.map(async item => {
      const exists = item.jobId && (!worker.receiptExists || await worker.receiptExists(item.jobId));
      const job = exists ? await worker.read(item.jobId) : null;
      if (job && job.id !== item.jobId) throw reject('Batch progress receipt identity changed', 409);
      const status = item.status === 'interrupted' && ['starting', 'running', 'accepting'].includes(job?.status)
        ? item.status : job?.status || item.status;
      return { id: item.id, title: item.input.title, status,
        identity: item.input.identity || null, jobId: item.jobId || null,
        backup: owned?.backups.find(backup => backup.id === item.jobId) || null,
        message: item.message?.slice(0, 160) || null,
        historyRemoved: Boolean(item.jobId && !exists && ['accepted', 'declined', 'failed', 'canceled'].includes(item.status)),
        receipt: job ? { id: job.id, status: job.status, phase: job.phase || null,
          percent: Number.isFinite(job.percent) && job.percent >= 0 && job.percent <= 100 ? job.percent : null,
          reportedAt: job.progressUpdatedAt || null } : null };
    }));
    return { id: batch.id, requestId: batch.requestId, operation: batch.operation, createdAt: batch.createdAt,
      paused: batch.paused, mode: batch.mode, message: batch.message || null,
      backupRevision: owned?.revision || null,
      backupSummary: owned ? owned.backups.reduce((summary, backup) => {
        summary.states[backup.state] = (summary.states[backup.state] || 0) + 1;
        if (backup.eligible) summary.eligible++;
        if (backup.bytes === null) summary.unknown++;
        else summary.bytes += backup.bytes;
        return summary;
      }, { eligible: 0, bytes: 0, unknown: 0, states: { 'not-created': batch.items.filter(item => !item.jobId).length } }) : null,
      items,
      counts: items.reduce((counts, item) => {
        counts[item.status] = (counts[item.status] || 0) + 1; return counts;
      }, {}) };
  }
  async function inventory(page = 1) {
    return { schemaVersion: 1, policy: state.policy, policySha256: crypto.createHash('sha256')
      .update(JSON.stringify(state.policy)).digest('hex'),
    usedToday: usedToday(), inWindow: inWindow(state.policy, now()),
    overrideUntil: state.overrideUntil, schedulerError: fault, activity: worker.activity?.() || null,
    running: state.batches.flatMap(batch => batch.items).filter(item => item.status === 'running').length,
    totalBatches: state.batches.length, page, pageSize: 1,
    batches: await Promise.all(state.batches.slice().reverse().slice(page - 1, page).map(view)) };
  }
  function historyReason(job) {
    if (!state || closed || fault) return 'Batch scheduling state needs inspection and explicit recovery before history removal.';
    const unresolved = new Set(['queued', 'submitting', 'running', 'blocked', 'review']);
    if (state.batches.some(batch => batch.items.some(item => unresolved.has(item.status)
        && (item.jobId === job.id || item.input.source === job.source?.provider && item.input.operation === job.operation)))) {
      return 'Unresolved batch work depends on this file and operation. Settle or cancel it before removing history.';
    }
    return null;
  }
  function schedule() {
    clearTimeout(timer);
    const pending = state.batches.some(batch => !batch.paused && batch.items.some(item =>
      ['queued', 'running'].includes(item.status)));
    if (timers && !closed && !fault && pending) {
      timer = setTimeout(() => {
        locked(tick).catch(error => { fault = 'Batch state could not be confirmed; scheduling stopped. Inspect before retrying.';
          onError(error); });
      }, 15000);
      timer.unref?.();
    }
  }
  async function refreshReceipts() {
    let changed = false;
    for (const batch of state.batches) for (const item of batch.items) {
      if (!['running', 'review'].includes(item.status)) continue;
      const job = await worker.read(item.jobId);
      if (TERMINAL.has(job.status) && (item.status !== job.status || item.message !== job.message)) {
        item.status = job.status;
        item.message = job.message;
        changed = true;
      }
    }
    return changed;
  }
  async function tick() {
    if (closed || fault) return;
    let changed = await refreshReceipts();
    const running = state.batches.some(batch => batch.items.some(item => item.status === 'running'));
    if ((!worker.enabled || worker.enabled()) && !worker.busy?.() && !running
        && (state.policy.dailyLimit === null || usedToday() < state.policy.dailyLimit)) {
      const batch = state.batches.find(value => !value.paused
        && (value.mode === 'manual' || state.overrideUntil > now()
          || state.policy.automatic && inWindow(state.policy, now()))
        && value.items.some(item => item.status === 'queued'));
      if (batch) {
        const item = batch.items.find(value => value.status === 'queued');
        item.status = 'submitting';
        await save();
        let reserved = false;
        try {
          const current = await worker.pin(item.input.source);
          if (JSON.stringify(current) !== JSON.stringify(item.sourcePin)) {
            throw reject('Source changed after batch preview; refresh and submit a new selection', 409);
          }
          state.started.push(now());
          reserved = true;
          await save();
          const receipt = await worker.start(item.input, batch.owner, item.sourcePin, item.trackPlan?.sha256, item.subtitlePin, state.policy);
          item.jobId = receipt.id;
          item.status = 'running';
        } catch (error) {
          if (reserved && error.status) state.started.pop();
          item.status = 'blocked';
          item.message = error.status ? error.message : 'Submission outcome not confirmed; inspect jobs before retrying';
          batch.paused = true;
          batch.message = item.message;
          if (!error.status) onError(error);
        }
        changed = true;
      }
    }
    if (changed) await save();
    schedule();
  }
  async function init() {
    worker.setBackupGuard?.(record => {
      if (!state || closed || fault) return 'Batch dependencies need inspection before backup purge.';
      return state.batches.some(batch => batch.items.some(item =>
        ['queued', 'submitting', 'running', 'blocked', 'review', 'interrupted'].includes(item.status)
        && (item.jobId === record.id || item.input.source === record.source)))
        ? 'Unsettled batch work depends on this file; preserve its original backup.' : null;
    }, jobId => !state || state.batches.some(batch => batch.items.some(item => item.jobId === jobId)),
    () => crypto.createHash('sha256').update(JSON.stringify({ state, closed, fault })).digest('hex'));
    worker.setHistoryGuard?.(historyReason);
    worker.setBatchGuard?.(() => state?.batches.some(batch => !batch.paused && batch.items.some(item =>
      ['queued', 'running', 'submitting'].includes(item.status))) || false);
    await fs.mkdir(stateDirectory, { recursive: true, mode: 0o700 });
    try {
      const bytes = await fs.readFile(file);
      if (bytes.length > 8 * 1024 * 1024) throw reject('Stored batch evidence exceeds its bound');
      state = JSON.parse(bytes.toString('utf8'));
      if (state.schemaVersion !== 1 || !Array.isArray(state.batches) || state.batches.length > 200
          || !Array.isArray(state.started) || state.started.some(value => !Number.isSafeInteger(value))
          || !Number.isSafeInteger(state.overrideUntil)) throw reject('Stored batch evidence is invalid');
      state.policy = validatePolicy(state.policy);
      const batchIds = new Set(), requestIds = new Set(), itemIds = new Set();
      const validPin = pin => pin && Object.keys(pin).length === 5
        && Number.isSafeInteger(pin.size) && pin.size >= 0
        && ['dev', 'ino'].every(key => typeof pin[key] === 'string' && /^(?:0|[1-9]\d{0,29})$/.test(pin[key]))
        && ['mtimeNs', 'ctimeNs'].every(key => typeof pin[key] === 'string' && /^-?(?:0|[1-9]\d{0,29})$/.test(pin[key]));
      for (const batch of state.batches) {
        if (!ID.test(batch.id || '') || !ID.test(batch.requestId || '') || !OWNER.test(batch.owner || '')
            || !['manual', 'scheduled'].includes(batch.mode) || typeof batch.paused !== 'boolean'
            || !Number.isFinite(Date.parse(batch.createdAt)) || batchIds.has(batch.id) || requestIds.has(batch.requestId)
            || !Array.isArray(batch.items) || !batch.items.length || batch.items.length > 500) {
          throw reject('Stored batch identity is invalid');
        }
        batchIds.add(batch.id); requestIds.add(batch.requestId);
        for (const item of batch.items) {
          if (!ID.test(item.id || '') || !['queued', 'submitting', 'running', 'blocked', ...TERMINAL].includes(item.status)
              || itemIds.has(item.id) || !item.input || item.input.operation !== batch.operation
              || typeof item.input.source !== 'string' || !item.input.source.startsWith('/')
              || !validPin(item.sourcePin) || (item.input.subtitle ? !validPin(item.subtitlePin) : item.subtitlePin !== null)
              || item.jobId !== undefined && !ID.test(item.jobId)
              || ['running', 'review', 'accepted', 'declined'].includes(item.status) && !ID.test(item.jobId || '')) {
            throw reject('Stored batch item is invalid');
          }
          worker.validateInput(item.input, batch.owner);
          if (item.input.operation === 'remuxclean') {
            const { sha256, sourcePin, ...plan } = item.trackPlan || {};
            if (!OWNER.test(sha256 || '') || crypto.createHash('sha256').update(JSON.stringify(plan)).digest('hex') !== sha256
                || JSON.stringify(sourcePin) !== JSON.stringify(item.sourcePin)) throw reject('Stored track plan is invalid');
          } else if (item.trackPlan !== undefined) throw reject('Unexpected stored track plan');
          itemIds.add(item.id);
          if (['submitting', 'running'].includes(item.status)) {
            item.status = 'interrupted'; batch.paused = true;
            item.message = 'Worker restarted; this item was not replayed. Inspect its job receipt.';
          }
        }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      state = { schemaVersion: 1, policy: { ...DEFAULT_POLICY }, overrideUntil: 0, batches: [], started: [] };
    }
    await save();
    schedule();
  }
  async function prepareInputs(inputs, owner) {
    authorize(owner);
    if (!Array.isArray(inputs) || !inputs.length || inputs.length > 500) throw reject('Select 1-500 files');
    const unique = new Set();
    const items = [];
    let bytes = 0;
    for (const input of inputs) {
      worker.validateInput(input, owner);
      if (['transcribe', 'subtitle-pipeline'].includes(input.operation)) throw reject('Transcription is single-file only; choose one subtitle tool per batch');
      const key = input.source + '\0' + input.operation;
      if (unique.has(key)) throw reject('Duplicate file in batch selection');
      unique.add(key);
      const item = { input, sourcePin: await worker.pin(input.source),
        subtitlePin: input.subtitle ? await worker.pin(input.subtitle) : null,
        ...(input.operation === 'remuxclean' ? { trackPlan: await worker.trackPlan(input.source, input.keepLanguages, input.originalLanguage) } : {}) };
      bytes += Buffer.byteLength(JSON.stringify(item));
      if (bytes > 4 * 1024 * 1024) throw reject('Probe-backed batch plan exceeds its bound; select fewer files', 413);
      items.push(item);
    }
    if (new Set(inputs.map(input => input.operation)).size !== 1) throw reject('Choose one operation per batch');
    return items;
  }
  async function preview(inputs, owner, requestId) {
    return locked(async () => {
      if (!ID.test(requestId || '')) throw reject('Choose a unique preview identity');
      const prepared = await prepareInputs(inputs, owner);
      if (Buffer.byteLength(JSON.stringify(previewEvidence(prepared))) > 768 * 1024) {
        throw reject('Detailed preview exceeds its evidence bound; choose a smaller batch', 413);
      }
      if (plans.size >= 16) plans.delete(plans.keys().next().value);
      plans.set(requestId, { owner, prepared, expires: now() + 10 * 60000 });
      return prepared;
    });
  }
  async function submit(request, owner) {
    return locked(async () => {
      worker.assertEnabled?.();
      authorize(owner);
      if (fault) throw reject('Scheduler inspection and explicit recovery required before adding work', 409);
      if (!request || Object.keys(request).some(key => !['requestId', 'inputs', 'mode', 'confirm'].includes(key))
          || !ID.test(request.requestId || '') || request.confirm !== true
          || !['manual', 'scheduled'].includes(request.mode)) throw reject('Confirm one bounded batch');
      const old = state.batches.find(batch => batch.requestId === request.requestId);
      if (old) {
        if (old.owner !== owner || old.mode !== request.mode
            || JSON.stringify(old.items.map(item => item.input)) !== JSON.stringify(request.inputs)) {
          throw reject('Batch request identity was reused for different inputs', 409);
        }
        return view(old);
      }
      if (state.batches.length >= 200 || state.batches.flatMap(batch => batch.items)
        .filter(item => ['queued', 'running', 'submitting', 'blocked', 'review'].includes(item.status)).length + request.inputs?.length > 500) {
        throw reject('Batch capacity reached; finish or cancel existing work first', 409);
      }
      const plan = plans.get(request.requestId);
      if (!plan || plan.owner !== owner || plan.expires <= now()
          || JSON.stringify(plan.prepared.map(item => item.input)) !== JSON.stringify(request.inputs)) {
        throw reject('Batch preview changed or expired; preview the exact selection again', 409);
      }
      const prepared = await prepareInputs(request.inputs, owner);
      if (prepared.some((item, index) => ['sourcePin', 'subtitlePin'].some(key =>
        JSON.stringify(item[key]) !== JSON.stringify(plan.prepared[index][key]))
          || item.trackPlan?.sha256 !== plan.prepared[index].trackPlan?.sha256)) {
        throw reject('A source changed after preview; no batch was queued', 409);
      }
      const existing = new Set(state.batches.flatMap(batch => batch.items).filter(item =>
        ['queued', 'submitting', 'running', 'blocked', 'review'].includes(item.status))
        .map(item => item.input.source + '\0' + item.input.operation));
      if (prepared.some(item => existing.has(item.input.source + '\0' + item.input.operation))) {
        throw reject('Selection overlaps existing queued work; no duplicate batch was added', 409);
      }
      const batch = { id: id(), requestId: request.requestId, owner, mode: request.mode,
        operation: request.inputs[0].operation, createdAt: new Date(now()).toISOString(), paused: true,
        items: prepared.map(item => ({ ...item, id: id(), status: 'queued' })) };
      if (Buffer.byteLength(JSON.stringify({ ...state, batches: [...state.batches, batch] })) > 8 * 1024 * 1024) {
        throw reject('Batch history capacity reached; clear terminal summaries before adding this selection', 409);
      }
      state.batches.push(batch);
      await save();
      plans.delete(request.requestId);
      schedule();
      return view(batch);
    });
  }
  async function action(input, owner) {
    return locked(async () => {
      authorize(owner);
      if (!input || input.confirm !== true || Object.keys(input).some(key => !['id', 'action', 'hours', 'confirm'].includes(key))
          || !['pause', 'resume', 'cancel', 'override', 'override-off', 'clear-history', 'recover'].includes(input.action)) {
        throw reject('Confirm a supported batch action');
      }
      if (fault && ['resume', 'override'].includes(input.action)) throw reject('Scheduler recovery required before arming work', 409);
      if (['resume', 'override'].includes(input.action)) worker.assertEnabled?.();
      if (input.action === 'recover') {
        if (!fault) throw reject('No scheduler fault requires recovery', 409);
        await refreshReceipts();
        for (const batch of state.batches) {
          batch.paused = true;
          for (const item of batch.items) if (item.status === 'submitting') {
            item.status = 'interrupted';
            item.message = 'Submission was not confirmed. Inspect job receipts; recovery did not replay this item.';
          }
        }
        state.overrideUntil = 0;
        await save();
        if (await fs.readFile(file, 'utf8') !== JSON.stringify(state)) throw reject('Recovery readback did not match; scheduling remains stopped', 409);
        plans.clear(); fault = null;
      } else if (input.action === 'override') {
        if (![2, 8].includes(input.hours)) throw reject('Choose a two- or eight-hour override');
        state.overrideUntil = now() + input.hours * 3600000;
      } else if (input.action === 'override-off') state.overrideUntil = 0;
      else if (input.action === 'clear-history') {
        state.batches = state.batches.filter(batch => batch.items.some(item =>
          ['queued', 'submitting', 'running', 'blocked', 'review'].includes(item.status)));
      } else {
        const batch = state.batches.find(value => value.id === input.id);
        if (!ID.test(input.id || '') || !batch) throw reject('Batch not found', 404);
        if (input.action === 'resume' && batch.items.some(item => item.status === 'blocked')) {
          throw reject('Blocked items require inspection and a new confirmed selection; they are not retried automatically', 409);
        }
        if (input.action === 'resume' && worker.inspectionBusy?.()) throw reject('Stop the inventory scan before arming processing', 409);
        batch.paused = input.action !== 'resume';
        if (input.action === 'cancel') for (const item of batch.items) {
          if (['queued', 'blocked'].includes(item.status)) item.status = 'canceled';
        }
        batch.message = input.action === 'cancel' ? 'Unstarted items canceled. A running job needs its separate stop control.'
          : batch.paused ? 'Paused. No next item will start.' : 'Resumed within the saved daily/resource limits.';
      }
      await save();
      if (input.action === 'clear-history') await worker.pruneBackups?.();
      schedule();
      return inventory();
    });
  }
  return { init, preview, submit, action,
    purgeBackups: (input, owner) => locked(async () => {
      authorize(owner);
      if (!state || closed || fault) throw reject('Confirm durable batch recovery before backup cleanup', 409);
      if (await refreshReceipts()) await save();
      const batch = state.batches.find(value => value.id === input?.id);
      if (input?.action === 'purge-batch' && !batch) throw reject('Batch not found', 404);
      let ids;
      if (input?.action === 'purge-all') {
        ({ ids } = await worker.backupSelection(owner));
      } else ids = input?.action === 'purge-batch' ? batch.items.filter(item => item.jobId).map(item => item.jobId) : [input?.id];
      return worker.purgeBackups(input, owner, ids, async () => {
        const bytes = await fs.readFile(file);
        if (JSON.stringify(JSON.parse(bytes)) !== JSON.stringify(state)) throw reject('Batch dependency evidence changed', 409);
        return [{ file, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }];
      });
    }),
    removeHistory: (input, owner) => locked(async () => {
      authorize(owner);
      if (!state || closed || fault) throw reject('Batch state needs explicit recovery before history removal', 409);
      let expected = JSON.stringify(state);
      const verify = async () => {
        if (await fs.readFile(file, 'utf8') !== expected) throw reject('Batch state changed; no further history removed', 409);
      };
      await verify();
      if (await refreshReceipts()) {
        await verify();
        await save();
        expected = JSON.stringify(state);
      }
      return worker.removeHistory(input, owner, verify);
    }),
    start: (input, owner) => locked(async () => {
      worker.assertEnabled?.();
      authorize(owner);
      if (closed || fault) throw reject('Scheduler inspection and explicit recovery required before starting work', 409);
      worker.validateInput(input, owner);
      if (state.policy.dailyLimit !== null && usedToday() >= state.policy.dailyLimit) {
        throw reject('Daily media start limit reached; no job started', 409);
      }
      if (state.batches.some(batch => batch.items.some(item =>
        ['queued', 'submitting', 'running', 'blocked', 'review'].includes(item.status)
          && item.input.source === input.source && item.input.operation === input.operation))) {
        throw reject('This file and operation already have unresolved batch work; inspect the queue first', 409);
      }
      const sourcePin = await worker.pin(input.source);
      state.started.push(now());
      await save();
      try { return await worker.start(input, owner, sourcePin, undefined, undefined, state.policy); }
      catch (error) {
        if (error.status) { state.started.pop(); await save(); }
        throw error;
      }
    }),
    list: (owner, page = 1) => locked(async () => {
      authorize(owner);
      if (!Number.isSafeInteger(page) || page < 1 || page > 200) throw reject('Invalid batch history page');
      if (await refreshReceipts()) await save();
      return inventory(page);
    }),
    setPolicy: (input, owner) => locked(async () => {
      authorize(owner);
      state.policy = validatePolicy(input);
      await save(); schedule();
      return inventory();
    }),
    tick: () => locked(tick),
    pauseAll: () => locked(async () => {
      for (const batch of state.batches) batch.paused = true;
      state.overrideUntil = 0;
      plans.clear();
      await save();
    }),
    close: () => { closed = true; clearTimeout(timer); },
  };
}
module.exports = { createBatches, inWindow, localClock, previewEvidence };
