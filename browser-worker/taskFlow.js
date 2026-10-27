'use strict';

function resumeBrowserTask(job, prompt, addEvent) {
  if (job.takeover || job.pendingApproval || !job.page
      || job.status !== 'awaiting_followup') {
    return {
      ok: false,
      status: 409,
      error: 'Browser task is not ready for a follow-up',
    };
  }
  job.prompt = String(prompt || '').trim().slice(0, 8000);
  job.result = null;
  job.error = null;
  job.status = 'running';
  job.controlVersion += 1;
  addEvent(job, 'follow-up', job.prompt);
  if (job.resolveFollowup) job.resolveFollowup();
  return { ok: true };
}

async function setBrowserTakeover(job, active, snapshot, addEvent) {
  if (!job.page) {
    return { ok: false, status: 409, error: 'Browser is not active' };
  }
  const takeover = active !== false;
  if (takeover && (job.pendingApproval || job.status === 'awaiting_approval')) {
    return { ok: false, status: 409, error: 'Resolve the pending approval before taking control' };
  }
  if (job.takeover === takeover) return { ok: true };
  job.controlVersion += 1;
  if (takeover) {
    job.statusBeforeTakeover = job.status;
  }
  job.takeover = takeover;
  if (job.takeover) {
    job.status = 'paused';
    await snapshot(job);
  } else {
    job.status = job.statusBeforeTakeover || 'running';
    job.statusBeforeTakeover = null;
  }
  addEvent(job, 'takeover', job.takeover ? 'Manual control enabled' : 'Agent control resumed');
  return { ok: true };
}

async function runBrowserTaskSteps(job, options) {
  while (job.step < options.maxSteps && options.now() < options.deadline) {
    if (job.cancelled) throw new Error('Task stopped');
    await options.waitIfPaused(job);
    if (job.cancelled) throw new Error('Task stopped');
    if (options.now() >= options.deadline) break;
    const controlVersion = job.controlVersion;
    const current = await options.snapshot(job);
    if (job.cancelled) throw new Error('Task stopped');
    if (job.controlVersion !== controlVersion) continue;
    if (options.now() >= options.deadline) break;
    const action = await options.plan(job, current);
    await options.waitIfPaused(job);
    if (job.cancelled) throw new Error('Task stopped');
    if (job.controlVersion !== controlVersion) continue;
    if (options.now() >= options.deadline) break;
    if (action.type === 'finish') {
      job.result = String(action.summary || '').slice(0, 2000);
      job.status = 'awaiting_followup';
      options.addEvent(job, 'awaiting-followup', job.result);
      if (!await options.waitForFollowup(job, options.deadline)) return;
      continue;
    }
    job.step += 1;
    options.addEvent(job, 'action', action.type, {
      ref: action.ref || null,
      url: action.url || null,
    });
    const outcome = await options.execute(job, action);
    if (job.cancelled) throw new Error('Task stopped');
    if (outcome && outcome.denied) {
      job.result = 'The action was not approved. The proposed action was not sent; this browser turn has ended.';
      job.status = 'awaiting_followup';
      options.addEvent(job, 'awaiting-followup', job.result);
      if (!await options.waitForFollowup(job, options.deadline)) return;
    }
  }
  throw new Error(job.step >= options.maxSteps
    ? 'Browser task reached its step limit'
    : 'Browser task reached its time limit');
}

module.exports = {
  resumeBrowserTask,
  runBrowserTaskSteps,
  setBrowserTakeover,
};
