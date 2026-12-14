'use strict';

const { decideIntent, turnMessages } = require('./intentRouter');
const { validateRouteRecord } = require('./routeRecord');
const { UUID_RE } = require('../../migrate/chatHistoryRepository');

function localChatModel(snapshot, persona) {
  const agents = snapshot?.config?.agents;
  const agent = Array.isArray(agents?.list) ? agents.list.find(item => item.id === persona) : agents?.entries?.[persona];
  const selection = agent?.model ?? agents?.defaults?.model;
  const model = typeof selection === 'string' ? selection : selection?.primary;
  const fallbacks = typeof selection === 'object' && selection?.fallbacks !== undefined
    ? selection.fallbacks : agents?.defaults?.model?.fallbacks || [];
  const expectedSize = persona === 'nexus' ? /:27b(?:[-:]|$)/i : /:4b(?:[-:]|$)/i;
  if (!['hearth', 'nexus'].includes(persona) || snapshot?.valid !== true
      || typeof model !== 'string' || !model.startsWith('ollama/') || !expectedSize.test(model)
      || !Array.isArray(fallbacks) || fallbacks.length) throw new Error('Local Chat model policy unavailable');
  return model;
}

function createChatTurnService({ classify, model, weather, energy, device, lights, web, save,
  now = Date.now, onError = () => {} }) {
  return async function run(input, { ownerId, signal, onRecord = () => {}, complete = async () => {} }) {
    const start = now();
    const record = {
      turnId: input.turnId, sessionId: input.sessionId,
      trigger: input.trigger || 'manual', inputMode: input.inputMode || 'text',
      transcript: input.transcript, sttMs: input.sttMs ?? null,
      category: 'general', decidedBy: 'rule', confidence: null,
      path: ['input'], persona: null, model: null, tools: [], promptTokens: null,
      firstTokenMs: null, firstAudioMs: null, foreground: true, grounded: false,
      deviceChanges: 0, status: 'ok', reason: '', startedAt: new Date(start).toISOString(),
      finishedAt: null, totalMs: null, stage: 'input',
    };
    const emit = async () => {
      validateRouteRecord(record);
      await save(record, { ownerId });
      onRecord(structuredClone(record));
    };
    await emit();
    let answer = '', grounding = [], deviceVerified = false, effectUnknown = false;
    const tool = async (name, execute) => {
      const begun = now(), item = { name, ms: null, ok: false };
      record.tools.push(item);
      try {
        const result = await execute();
        item.ok = true;
        return result;
      } finally { item.ms = Math.max(0, now() - begun); }
    };
    try {
      signal.throwIfAborted();
      record.stage = 'thinking';
      record.path.push('router');
      await emit();
      const decision = await decideIntent(input.transcript, text => classify(text, { signal }));
      Object.assign(record, { category: decision.category, decidedBy: decision.decidedBy,
        confidence: decision.confidence, stage: 'thinking' });
      await emit();
      let data = null;
      if (decision.category === 'agent') {
        // The Agent composer owns its admission/model-choice contract. Chat
        // never starts a hidden task or silently switches experience.
        record.status = 'mismatch';
        record.reason = 'Explicit Agent handoff required';
        answer = 'Open Agent or Code to continue this explicitly requested background work.';
      } else if (decision.category === 'device') {
        if (decision.protected) throw new Error('Protected device control denied');
        record.path.push('ha');
        effectUnknown = true;
        const useLights = Boolean(decision.lights && lights);
        const receipt = await tool(useLights ? 'ha_light_control' : 'conversation/process', () => (useLights
          ? lights(input.transcript, { signal }) : device(input.transcript, { signal })));
        answer = receipt.answer;
        deviceVerified = receipt.verified === true;
        record.deviceChanges = receipt.deviceChanges;
        effectUnknown = receipt.effectUnknown === true;
        if (receipt.noChange === true && !effectUnknown && record.deviceChanges === 0) {
          const unavailable = ['registry_unavailable', 'states_unavailable'].includes(receipt.status);
          if (unavailable) {
            // The answer is spoken, but the HA read failed: not grounded, not ok.
            record.tools[record.tools.length - 1].ok = false;
            record.status = 'failed';
            record.reason = 'Home Assistant unavailable';
          } else {
            // Clarification or explicit refusal: no device was touched.
            record.grounded = true;
          }
        } else {
          if (!deviceVerified) throw new Error('Device effect not verified');
          record.grounded = true;
        }
      } else if (decision.category === 'time') {
        record.path.push('time');
        const date = new Date(now());
        answer = new Intl.DateTimeFormat(/\b(?:hoe|welke|datum)\b/i.test(input.transcript) ? 'nl-NL' : 'en-GB',
          { timeZone: 'Europe/Amsterdam', weekday: 'long', year: 'numeric', month: 'long',
            day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
        record.grounded = true;
      } else {
        if (decision.category === 'energy') {
          record.path.push('energy');
          try { data = await tool('energy_statistics', () => energy(input.transcript, { signal })); }
          catch (error) {
            signal.throwIfAborted();
            if (error.code !== 'energy_unavailable') throw error;
            onError({ category: 'energy', reason: 'energy_unavailable' });
            answer = 'energy unavailable';
            record.reason = 'Energy unavailable';
          }
        } else if (decision.category === 'weather') {
          record.path.push('weather');
          data = await tool('weather', () => weather({ signal }));
          if (!data?.current || data.stale) throw new Error('Weather data unavailable');
          grounding = [{ kind: 'weather', current: data.current, days: data.days, hours: data.hours, stale: false }];
        } else if (decision.category === 'current') {
          record.path.push('web');
          data = await tool('web_search', () => web({ query: input.transcript }, { signal }));
          if (!data?.results?.length) throw new Error('Current sources unavailable');
          grounding = data.results.map(item => ({ title: item.title, url: item.url, content: item.content }));
        }
        record.grounded = data !== null;
        if (!answer) {
          const persona = decision.category === 'nexus' ? 'nexus' : 'hearth';
          const result = await model({ persona,
            messages: turnMessages(input.transcript, input.history, data),
            sessionId: JSON.stringify([ownerId, input.sessionId, input.turnId]),
            turnId: input.turnId, signal,
            onDelta: () => { if (record.firstTokenMs === null) record.firstTokenMs = Math.max(0, now() - start); } });
          if (!result?.ok || !result.text?.trim()) throw new Error('Foreground model answer unavailable');
          record.persona = persona;
          record.path.push(persona);
          answer = result.text.trim();
          record.model = result.model || null;
          if (Number.isSafeInteger(result.promptTokens) && result.promptTokens >= 0) record.promptTokens = result.promptTokens;
          if (decision.category === 'current') {
            const source = grounding[0];
            answer += ` (${source.title || new URL(source.url).hostname})`;
          }
        }
      }
    } catch (error) {
      onError({ category: record.category, reason: signal.aborted ? 'cancelled' : 'route_failed' });
      record.status = 'failed';
      record.reason = signal.aborted ? 'Turn cancelled' : ({
        'Protected device control denied': 'Protected device control denied',
        'Device effect not verified': 'Device effect not verified',
        'Weather data unavailable': 'Weather data unavailable',
        'Current sources unavailable': 'Current sources unavailable',
        'Intent classifier unavailable': 'Intent classifier unavailable',
      }[error.message] || 'Chat route unavailable');
      answer = record.reason + '.';
      if (effectUnknown) answer += ' Check the device state before repeating the command.';
    }
    record.path.push('output');
    record.stage = 'done';
    const result = { answer, record, grounding, deviceVerified, effectUnknown };
    let completionError;
    try { await complete(result); }
    catch (error) {
      completionError = error;
      record.status = 'failed';
      record.reason = 'Chat history unavailable';
      onError({ category: record.category, reason: 'history_unavailable' });
    }
    record.finishedAt = new Date(now()).toISOString();
    record.totalMs = Math.max(0, now() - start);
    await emit();
    if (completionError) throw completionError;
    return result;
  };
}

function createChatTurnHandler({ service, ownsSession, existingRecord, saveHistory, onError = () => {} }) {
  const active = new Set();
  return async (req, res) => {
    const body = req.body || {};
    const validId = value => typeof value === 'string' && UUID_RE.test(value);
    if (!validId(body.turnId) || !validId(body.sessionId) || typeof body.transcript !== 'string'
        || !body.transcript.trim() || body.transcript.length > 4000
        || !['wake', 'main', 'manual', 'continue'].includes(body.trigger)
        || !['text', 'voice'].includes(body.inputMode)
        || !(body.sttMs === null || Number.isFinite(body.sttMs) && body.sttMs >= 0)
        || body.attachments?.length) {
      return res.status(400).json({ error: 'Invalid Chat turn; attachments require Agent.' });
    }
    const key = JSON.stringify([req.session.username, body.turnId]);
    if (active.has(key)) return res.status(409).json({ error: 'Chat turn already active. Do not retry device commands.' });
    active.add(key);
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
    try {
      if (!await ownsSession(req.session.username, body.sessionId)) {
        return res.status(404).json({ error: 'Chat conversation not found' });
      }
      if (await existingRecord(body.turnId, { ownerId: req.session.username })) {
        return res.status(409).json({ error: 'Chat turn already recorded. Read its result instead of replaying.' });
      }
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'text/event-stream');
      res.flushHeaders?.();
      const keepalive = setInterval(() => { if (!res.destroyed) res.write(': keepalive\n\n'); }, 4000);
      keepalive.unref?.();
      let result;
      try {
        result = await service(body, { ownerId: req.session.username, signal,
          complete: value => saveHistory(req.session.username, body.sessionId, body, value),
          onRecord: record => {
            if (!res.destroyed) res.write(`data: ${JSON.stringify({ snfx: { routeRecord: record } })}\n\n`);
          } });
      } finally { clearInterval(keepalive); }
      if (!res.destroyed) {
        res.write(`data: ${JSON.stringify({ snfx: { routeRecord: result.record, grounding: result.grounding,
          deviceVerified: result.deviceVerified, effectUnknown: result.effectUnknown } })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: result.answer } }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      }
    } catch (error) {
      onError(error);
      if (!res.headersSent && !res.destroyed) res.status(503).json({ error: 'Chat result unavailable. Check device state before repeating a command.' });
      else if (!res.destroyed) {
        res.write(`data: ${JSON.stringify({ error: 'Chat result unavailable. Check device state before repeating a command.', reason: 'route_record_unavailable' })}\n\n`);
        res.end();
      }
    } finally { active.delete(key); res.removeListener('close', close); }
  };
}

module.exports = { createChatTurnService, createChatTurnHandler, localChatModel };
