'use strict';

const assert = require('node:assert/strict');
const { createCollector, renderReport } = require('../scripts/aggregate-turn-timing.cjs');

const turn = '7f3a2d18-6b6b-4e50-9d14-69cc21415d21';
const context = {
  turn,
  category: 'home-state',
  language: 'en',
  ingress: 'chat',
  version: '5.142.0',
};

function frost(event, fields = {}) {
  return `[Frost] latency ${JSON.stringify({
    clock: 'server',
    unit: 'ms',
    event,
    ...context,
    ...fields,
  })}`;
}

function mcp(fields = {}) {
  return `[MCP] stage=tool ${Object.entries({
    turn,
    callId: 'opaque-call-id',
    tool: 'homeassistant.get_state',
    category: 'home-state',
    language: 'en',
    ingress: 'chat',
    version: '5.142.0',
    status: 'ok',
    timedOut: 'false',
    censored: 'false',
    elapsedMs: '80',
    budgetMs: '500',
    ...fields,
  }).map(([key, value]) => `${key}=${value}`).join(' ')}`;
}

function collect(lines) {
  const collector = createCollector();
  for (const line of lines) collector.addLine(line);
  return collector.finish();
}

function group(summary, stage, category = 'home-state') {
  return summary.groups.find(item => item.stage === stage && item.context.category === category);
}

{
  const summary = collect([
    frost('turn_metadata', { elapsedMs: undefined }),
    frost('turn_route_stage', { version: undefined, appVersion: '5.142.0', requestToRouteMs: 45 }),
    frost('native_request_dispatched', {
      elapsedMs: 100,
      routeToModelStartMs: 1300,
      model: 'MODEL_PRIVATE_SENTINEL',
    }),
    frost('native_provider_start', { elapsedMs: 300 }),
    frost('native_first_text_delta', { elapsedMs: 700, prompt: 'PROMPT_PRIVATE_SENTINEL' }),
    frost('final_pass', { elapsedMs: 1200, outcome: 'ok' }),
    mcp({ censored: 'true', arguments: 'ARGUMENT_PRIVATE_SENTINEL' }),
  ]);
  assert.equal(summary.counters.turns, 1);
  assert.equal(summary.counters.turnsWithTools, 1);
  assert.equal(summary.eventCoverage.find(item => item.event === 'turn_metadata').count, 1);
  assert.equal(group(summary, 'provider_start_to_first_text_delta').p50Ms, 400);
  assert.equal(group(summary, 'final_pass').p95Ms, 1200);
  assert.equal(group(summary, 'tool:homeassistant.get_state').completedN, 1);
  assert.equal(group(summary, 'tool:homeassistant.get_state').censoredN, 0);
  assert.equal(Object.hasOwn(group(summary, 'final_pass').context, 'turn'), false);
  const report = renderReport(summary);
  for (const secret of ['MODEL_PRIVATE_SENTINEL', 'PROMPT_PRIVATE_SENTINEL', 'ARGUMENT_PRIVATE_SENTINEL', 'opaque-call-id']) {
    assert.equal(report.includes(secret), false, `report must omit ${secret}`);
  }
  assert.match(report, /home-state/);
  assert.match(report, /request_to_route/);
  assert.match(report, /first `callTool` wrapper await and its effective timeout/);
  assert.match(report, /status` reflects the final result after recovery\/verification/);
  assert.match(report, /wrapper may reject by policy before network transport/);
  assert.match(report, /Slowest measured stages[\s\S]*route_to_model_start/);
}

{
  const delegated = (event, fields = {}) => frost(event, {
    category: 'delegation',
    language: 'nl',
    ingress: 'talk',
    ...fields,
  });
  const summary = collect([
    delegated('turn_metadata'),
    delegated('turn_route_stage', { requestToRouteMs: 24 }),
    delegated('native_request_dispatched', { elapsedMs: 30, routeToModelStartMs: 6 }),
    delegated('delegation_start', { callId: 'spawn-one', tool: 'sessions_spawn', status: 'started' }),
    delegated('delegation_result', {
      callId: 'spawn-one',
      tool: 'sessions_spawn',
      status: 'accepted',
      elapsedMs: 220,
    }),
    delegated('delegation_start', { callId: 'spawn-two', tool: 'sessions_spawn', status: 'started' }),
    delegated('delegation_result', {
      callId: 'spawn-two',
      tool: 'sessions_spawn',
      status: 'failed',
      elapsedMs: 400,
    }),
    delegated('delegation_start', { callId: 'spawn-three', tool: 'sessions_spawn', status: 'started' }),
    delegated('delegation_result', {
      callId: 'spawn-three',
      tool: 'sessions_spawn',
      status: 'result_unconfirmed',
      elapsedMs: 300,
    }),
    delegated('child_completion_to_parent_final', { elapsedMs: 15, status: 'completed' }),
    delegated('turn_route_stage', {
      turn: 'b2d8e16c-f12a-4320-9b11-f5a0f8c1d4b2',
      requestToRouteMs: null,
    }),
    delegated('native_request_dispatched', {
      turn: 'b2d8e16c-f12a-4320-9b11-f5a0f8c1d4b2',
      elapsedMs: 30,
      routeToModelStartMs: null,
    }),
  ]);
  const requestToRoute = group(summary, 'request_to_route', 'delegation');
  assert.equal(requestToRoute.n, 2);
  assert.equal(requestToRoute.unavailableN, 1);
  assert.equal(requestToRoute.p50Ms, 24);
  const routeToModelStart = group(summary, 'route_to_model_start', 'delegation');
  assert.equal(routeToModelStart.n, 2);
  assert.equal(routeToModelStart.unavailableN, 1);
  assert.equal(routeToModelStart.p50Ms, 6);
  assert.equal(group(summary, 'delegation_start_to_result', 'delegation').n, 3);
  assert.equal(group(summary, 'delegation_start_to_result', 'delegation').failedN, 1);
  assert.equal(group(summary, 'delegation_start_to_result', 'delegation').p95Ms, 400);
  assert.equal(group(summary, 'delegation_start_to_acceptance', 'delegation').n, 1);
  assert.equal(group(summary, 'delegation_start_to_acceptance', 'delegation').p50Ms, 220);
  assert.equal(group(summary, 'child_completion_to_parent_final', 'delegation').p50Ms, 15);
  assert.equal(summary.counters.ambiguousEvents, 0);
  const report = renderReport(summary);
  for (const secret of ['spawn-one', 'spawn-two', 'spawn-three']) {
    assert.equal(report.includes(secret), false, `report must omit ${secret}`);
  }
  const uninstrumented = report.split('\n')
    .find(line => line.startsWith('Uninstrumented boundaries:'));
  assert.match(uninstrumented, /true delegated-child execution\/completion/);
  assert.match(uninstrumented, /client receipt\/render\/playback/);
  for (const measured of ['request to route', 'route to model start', 'delegation start to acceptance',
    'child completion to parent final']) {
    assert.equal(uninstrumented.includes(measured), false, `${measured} should not be listed as uninstrumented`);
  }
}

{
  const summary = collect([
    frost('turn_metadata', { requestToRouteMs: 31 }),
    frost('turn_route_stage', { requestToRouteMs: 24 }),
    frost('holding_to_native_final', {
      elapsedMs: 500,
      status: 'resolved',
      boundaryKind: 'native_promise_resolution',
      censored: false,
    }),
    frost('holding_to_native_final', {
      turn: 'ea44886a-c561-4a18-9b11-bbad821f04d3',
      elapsedMs: 700,
      status: 'delivered',
      boundaryKind: 'native_promise_resolution',
      censored: false,
    }),
    frost('legacy_handoff_to_report', {
      elapsedMs: 800,
      status: 'completed',
      boundaryKind: 'legacy_handoff_report_available',
    }),
    frost('legacy_handoff_to_delivery', {
      elapsedMs: 900,
      status: 'delivered',
      boundaryKind: 'legacy_handoff_acknowledgement',
    }),
  ]);
  assert.equal(group(summary, 'task_creation_to_adapter_metadata').p50Ms, 31);
  assert.equal(group(summary, 'request_to_route').p50Ms, 24);
  assert.equal(group(summary, 'holding_to_native_promise_resolution').p50Ms, 600);
  assert.equal(group(summary, 'holding_to_native_promise_resolution').completedN, 2);
  assert.equal(group(summary, 'legacy_handoff_to_report_available').p50Ms, 800);
  assert.equal(group(summary, 'legacy_handoff_to_delivery_ack').p50Ms, 900);
  assert.equal(summary.counters.ambiguousEvents, 0);
  const uninstrumented = renderReport(summary).split('\n')
    .find(line => line.startsWith('Uninstrumented boundaries:'));
  assert.match(uninstrumented, /client receipt\/render\/playback/);
  assert.match(uninstrumented, /Promise resolution, not final-answer delivery/);
}

{
  const summary = collect([
    `[MCP] stage=tool turn=${turn} callId=aborted-call tool=homeassistant.get_state category=home-state language=en ingress=chat version=5.142.0 status=unknown timedOut=false censored=false budgetMs=20`,
  ]);
  const result = group(summary, 'tool:homeassistant.get_state');
  assert.equal(summary.counters.invalidRecords, 0);
  assert.equal(result.n, 1);
  assert.equal(result.completedN, 0);
  assert.equal(result.failedN, 0);
  assert.equal(result.censoredN, 0);
  assert.equal(result.unavailableN, 1);
  assert.equal(result.unknownOutcomeN, 1);
  assert.equal(result.p50Ms, null);
  assert.deepEqual(result.budgets, [[20, 1]]);
}

{
  const summary = collect([
    mcp({ callId: 'call-one', elapsedMs: '100' }),
    mcp({ callId: 'call-two', status: 'error', elapsedMs: '200' }),
    mcp({ callId: 'call-three', status: 'timeout', timedOut: 'true', elapsedMs: '300', budgetMs: '300' }),
  ]);
  const result = group(summary, 'tool:homeassistant.get_state');
  assert.equal(result.n, 3);
  assert.equal(result.completedN, 2);
  assert.equal(result.failedN, 1);
  assert.equal(result.censoredN, 1);
  assert.equal(result.p50Ms, 150);
  assert.equal(result.p95Ms, 200);
  assert.deepEqual(result.censorBounds, [[300, 1]]);
}

{
  const summary = collect([
    '[MCP] stage=tool callId=call-unknown tool=mail.read status=unknown budgetMs=1000',
    '[MCP] stage=tool callId=call-redacted tool=mail.read status=ok elapsedMs=50 budgetMs=1000 result=PRIVATE_RESULT accountId=PRIVATE_ACCOUNT',
    '[Frost] latency {"clock":"server","unit":"ms","event":"unlisted_event","prompt":"PRIVATE_PROMPT"}',
    '[Frost] latency {"clock":"server","unit":"ms","event":"final_pass","prompt":"MALFORMED_PRIVATE',
  ]);
  const result = group(summary, 'tool:mail.read', 'unclassified');
  assert.equal(result.n, 2);
  assert.equal(result.unavailableN, 1);
  assert.equal(result.p50Ms, 50);
  assert.equal(summary.counters.ignoredEvents, 1);
  assert.equal(summary.counters.invalidRecords, 1);
  const report = renderReport(summary);
  for (const secret of ['PRIVATE_RESULT', 'PRIVATE_ACCOUNT', 'PRIVATE_PROMPT', 'MALFORMED_PRIVATE']) {
    assert.equal(report.includes(secret), false, `report must omit ${secret}`);
  }
  assert.match(report, /unclassified/);
}

{
  const summary = collect([
    frost('native_request_dispatched', { elapsedMs: 100 }),
    frost('native_provider_start', {
      ...context,
      turn: 'ea44886a-c561-4a18-9b11-bbad821f04d3',
      elapsedMs: 300,
    }),
  ]);
  assert.equal(group(summary, 'dispatch_to_provider_start'), undefined);
}

{
  const summary = collect([
    frost('turn_metadata'),
    frost('foreground_cap', { elapsedMs: 20000, status: 'handover', timedOut: true, capMs: 20000 }),
  ]);
  const handover = group(summary, 'foreground_handover');
  assert.equal(handover.completedN, 1);
  assert.equal(handover.censoredN, 0);
}

{
  const summary = collect([
    frost('native_request_dispatched', { elapsedMs: undefined }),
    frost('native_provider_start', { elapsedMs: 300 }),
    frost('native_first_text_delta', { elapsedMs: null, status: 'unknown' }),
  ]);
  const dispatch = group(summary, 'time_to_native_dispatch');
  const firstText = group(summary, 'time_to_first_text_delta');
  const interval = group(summary, 'dispatch_to_provider_start');
  assert.equal(dispatch.unavailableN, 1);
  assert.equal(firstText.unavailableN, 1);
  assert.equal(interval.unavailableN, 1);
  const report = renderReport(summary);
  assert.equal(report.includes('NaN'), false);
}

{
  const summary = collect([
    frost('turn_metadata', { category: 'home-state' }),
    mcp({ tool: 'mail.read', category: 'mail', elapsedMs: '60' }),
  ]);
  assert.equal(group(summary, 'tool:mail.read', 'home-state').p50Ms, 60);
  assert.equal(group(summary, 'tool:mail.read', 'mail'), undefined);
  assert.equal(summary.counters.metadataConflicts, 0);
}

{
  const tools = [
    mcp({ callId: 'mail-call', tool: 'mail__read', category: 'mail', elapsedMs: '60' }),
    mcp({ callId: 'calendar-call', tool: 'calendar__read', category: 'calendar', elapsedMs: '90' }),
  ];
  for (const summary of [collect(tools), collect([
    frost('turn_metadata', { category: 'unknown' }),
    ...tools,
  ])]) {
    assert.equal(group(summary, 'tool:mail__read', 'mail').p50Ms, 60);
    assert.equal(group(summary, 'tool:calendar__read', 'calendar').p50Ms, 90);
    assert.equal(group(summary, 'tool:calendar__read', 'mail'), undefined);
    assert.equal(summary.categoryCoverage[0].dimensions[0], 'unknown');
  }
}

{
  const summary = collect([
    frost('turn_metadata', { category: 'chat' }),
    frost('turn_route_stage', { category: 'home-state', requestToRouteMs: 25 }),
    frost('final_pass', { category: 'chat', elapsedMs: 700, outcome: 'ok' }),
    mcp({ tool: 'mail.read', category: 'mail', elapsedMs: '60' }),
  ]);
  assert.equal(group(summary, 'final_pass', 'home-state').p50Ms, 700);
  assert.equal(group(summary, 'tool:mail.read', 'home-state').p50Ms, 60);
  assert.deepEqual(summary.categoryCoverage.map(item => item.dimensions[0]), ['home-state']);
  assert.equal(summary.counters.metadataConflicts > 0, true);
}

{
  const summary = collect([
    frost('calendar_fast_path', {
      category: 'calendar',
      elapsedMs: 12,
      cacheStatus: 'hit',
      prompt: 'PRIVATE_CALENDAR_QUERY',
      account: 'PRIVATE_ACCOUNT',
    }),
    frost('calendar_fast_path', {
      turn: 'ea44886a-c561-4a18-9b11-bbad821f04d3',
      category: 'calendar',
      elapsedMs: 840,
      cacheStatus: 'miss',
      events: ['PRIVATE_EVENT'],
    }),
  ]);
  assert.equal(group(summary, 'calendar_fast_path_cache_hit', 'calendar').p50Ms, 12);
  assert.equal(group(summary, 'calendar_fast_path_cache_miss', 'calendar').p95Ms, 840);
  const report = renderReport(summary);
  for (const secret of ['PRIVATE_CALENDAR_QUERY', 'PRIVATE_ACCOUNT', 'PRIVATE_EVENT']) {
    assert.equal(report.includes(secret), false, `report must omit ${secret}`);
  }
}

{
  const summary = collect([
    frost('chat_answer_delivered', {
      elapsedMs: 105,
      status: 'delivered',
      boundaryKind: 'chat_final_content_write',
    }),
    frost('talk_answer_delivered', {
      turn: 'ea44886a-c561-4a18-9b11-bbad821f04d3',
      ingress: 'talk',
      language: 'nl',
      elapsedMs: 220,
      status: 'delivered',
      boundaryKind: 'talk_text_response_done',
    }),
    frost('talk_answer_delivered', {
      turn: '2a66f34e-3b03-43c7-8bc1-eab852e97d30',
      ingress: 'talk',
      language: 'nl',
      elapsedMs: 360,
      status: 'delivered',
      boundaryKind: 'talk_audio_response_done',
    }),
    frost('talk_response_done_enqueued', {
      turn: 'f53d635b-29f0-4461-a481-46df07184fa1',
      ingress: 'talk',
      language: 'nl',
      elapsedMs: 260,
      status: 'enqueued',
      boundaryKind: 'talk_text_response_done_enqueue',
    }),
  ]);
  assert.equal(group(summary, 'chat_holding_to_final_content_write').p50Ms, 105);
  assert.equal(group(summary, 'talk_turn_to_text_response_done_enqueue').p50Ms, 240);
  assert.equal(group(summary, 'talk_turn_to_text_response_done_enqueue').completedN, 2);
  assert.equal(group(summary, 'talk_turn_to_audio_response_done_enqueue').p50Ms, 360);
  const uninstrumented = renderReport(summary).split('\n')
    .find(line => line.startsWith('Uninstrumented boundaries:'));
  assert.match(uninstrumented, /true delegated-child execution\/completion/);
  assert.match(uninstrumented, /not joined to the original Talk input/);
  assert.match(uninstrumented, /Promise resolution, not final-answer delivery/);
  assert.match(uninstrumented, /not client receipt, rendering or playback/);
}

{
  const summary = collect([
    frost('talk_response_done_enqueued', {
      ingress: 'talk',
      elapsedMs: 120,
      status: 'delivered',
      boundaryKind: 'talk_text_response_done_enqueue',
    }),
  ]);
  const observation = group(summary, 'talk_turn_to_text_response_done_enqueue');
  assert.equal(observation.completedN, 0);
  assert.equal(observation.unknownOutcomeN, 1);
}

{
  const recoveryTurn = '2fc40f56-592a-4f36-a1ed-5f519f76b030';
  const summary = collect([
    frost('talk_recovery_terminal', {
      turn: recoveryTurn,
      attemptId: 'recovery-one',
      boundaryKind: 'talk_recovery_pending',
      status: 'pending',
      elapsedMs: 35,
      ingress: 'talk',
      language: 'nl',
      censored: false,
    }),
    frost('talk_recovery_terminal', {
      turn: recoveryTurn,
      attemptId: 'recovery-one',
      boundaryKind: 'talk_recovery_response_done_send',
      status: 'delivered',
      elapsedMs: 500,
      ingress: 'talk',
      language: 'nl',
      censored: false,
    }),
    frost('talk_recovery_terminal', {
      turn: 'ea44886a-c561-4a18-9b11-bbad821f04d3',
      attemptId: 'recovery-two',
      boundaryKind: 'talk_recovery_abandoned',
      status: 'unknown',
      elapsedMs: 700,
      ingress: 'talk',
      language: 'nl',
      censored: true,
    }),
    frost('talk_recovery_terminal', {
      turn: '9931da94-7036-492c-86d7-bc7236f19164',
      attemptId: 'recovery-three',
      boundaryKind: 'talk_recovery_error_send',
      status: 'failed',
      elapsedMs: 300,
      ingress: 'talk',
      language: 'nl',
      censored: false,
    }),
    frost('talk_turn_failed', {
      turn: '2a66f34e-3b03-43c7-8bc1-eab852e97d30',
      boundaryKind: 'talk_text_error_send',
      status: 'failed',
      elapsedMs: 650,
      ingress: 'talk',
      language: 'en',
      censored: false,
    }),
    frost('talk_turn_failed', {
      turn: '771e5c32-17d7-417e-9c2c-2ded0cbb8956',
      boundaryKind: 'talk_audio_abandoned',
      status: 'unknown',
      elapsedMs: 900,
      ingress: 'talk',
      language: 'en',
      censored: true,
    }),
    frost('talk_turn_failed', {
      turn: '4c16f417-7e6a-41f9-a67f-93c556249d46',
      boundaryKind: 'talk_audio_error_send',
      status: 'failed',
      elapsedMs: 750,
      ingress: 'talk',
      language: 'en',
      censored: false,
    }),
    frost('talk_turn_failed', {
      turn: '556abf43-58c9-46df-aac4-0d538937a78e',
      boundaryKind: 'talk_text_abandoned',
      status: 'unknown',
      elapsedMs: 800,
      ingress: 'talk',
      language: 'en',
      censored: true,
    }),
    frost('delegation_result', {
      category: 'delegation',
      callId: 'spawn-call',
      tool: 'sessions_spawn',
      status: 'accepted',
      elapsedMs: 120,
    }),
    frost('delegation_child_completion_observed', {
      category: 'delegation',
      callId: 'spawn-call',
      tool: 'sessions_spawn',
      status: 'observed',
      boundaryKind: 'native_child_completion_observed_in_settled_continuation',
      elapsedMs: 470,
      censored: false,
    }),
  ]);
  assert.equal(group(summary, 'talk_recovery_to_pending').p50Ms, 35);
  assert.equal(group(summary, 'talk_recovery_to_response_done_send').p50Ms, 500);
  const abandonedRecovery = group(summary, 'talk_recovery_to_abandoned');
  assert.equal(abandonedRecovery.censoredN, 1);
  assert.equal(abandonedRecovery.p50Ms, null);
  assert.deepEqual(abandonedRecovery.censorBounds, [[700, 1]]);
  assert.equal(group(summary, 'talk_text_turn_to_error_send').failedN, 1);
  assert.equal(group(summary, 'talk_recovery_to_error_send').failedN, 1);
  assert.equal(group(summary, 'talk_audio_turn_to_error_send').failedN, 1);
  assert.deepEqual(
    group(summary, 'talk_text_turn_to_abandoned').censorBounds,
    [[800, 1]],
  );
  const abandonedTalk = group(summary, 'talk_audio_turn_to_abandoned');
  assert.equal(abandonedTalk.censoredN, 1);
  assert.deepEqual(abandonedTalk.censorBounds, [[900, 1]]);
  assert.equal(group(summary, 'delegation_acceptance_to_continuation_observed_upper_bound', 'delegation').p50Ms, 470);
  assert.equal(summary.counters.ambiguousEvents, 0);
  const report = renderReport(summary);
  for (const secret of ['recovery-one', 'recovery-two', 'spawn-call']) {
    assert.equal(report.includes(secret), false, `report must omit ${secret}`);
  }
}

{
  const summary = collect([
    frost('turn_metadata'),
    frost('talk_recovery_terminal', {
      status: 'delivered',
      boundaryKind: 'talk_recovery_response_done_send',
      elapsedMs: 20,
      censored: false,
    }),
  ]);
  assert.equal(summary.counters.invalidRecords, 1);
}

{
  const summary = collect([
    mcp({ callId: 'duplicate-call', elapsedMs: '90' }),
    mcp({ callId: 'duplicate-call', elapsedMs: '91' }),
  ]);
  assert.equal(group(summary, 'tool:homeassistant.get_state'), undefined);
  assert.equal(summary.counters.ambiguousEvents, 1);
}

{
  const summary = collect([
    mcp({ callId: 'bad-timeout', status: 'error', timedOut: 'true' }),
    frost('final_pass', { elapsedMs: 100, timedOut: 'true', outcome: 'failed' }),
    frost('holding_to_native_final', {
      elapsedMs: 10,
      status: 'delivered',
      boundaryKind: 'wrong_boundary',
    }),
    mcp({ callId: 'valid-call', elapsedMs: '80' }),
  ]);
  assert.equal(summary.counters.invalidRecords, 3);
  assert.equal(group(summary, 'tool:homeassistant.get_state').n, 1);
  assert.equal(group(summary, 'final_pass'), undefined);
}

console.log('turn-timing-aggregate: all checks passed');
