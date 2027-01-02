'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');

const EN_ONE = 'You have 1 open task (0 overdue, 0 due today, 0 flagged).\n- Fixture';
const NL_ONE = 'Je hebt 1 open taak (0 te laat, 0 vandaag, 0 belangrijk).\n- Fixture';
const { classifyTurn, normalize, readWidgetRequest, createFastPathHandler, READ_REASONS } = require('../lib/turnRouter');
const { createClockFastPath } = require('../lib/frostClock');
const { resolveResponseLanguage, validateResponseLanguage } = require('../lib/responseLanguage');

assert.match(normalize(' Frost, uh WHAT’S THE WEATHER, please! '), /^what.s the weather$/);
assert.equal(classifyTurn('Hello').route, 'fast-path');
assert.equal(classifyTurn('What time is it?').route, 'fast-path');
for (const text of ['What is the date today?', 'Welke datum is het vandaag?', 'Hoe laat is het?', 'Current time',
  'Hey, Frost, um, WHAT TIME IS IT, please?']) {
  assert.equal(classifyTurn(text).reason, 'clock', text);
}
assert.equal(classifyTurn('what’s the weather going to be tomorrow').route, 'fast-path');
assert.equal(classifyTurn('Do I need an umbrella tomorrow?').route, 'fast-path');
assert.equal(classifyTurn('What is the temperature in the office?').route, 'fast-path');
assert.equal(classifyTurn('Are the lights on in my office?').reason, 'household-state');
assert.equal(classifyTurn('Are the living room lights on?').reason, 'household-state');
assert.equal(classifyTurn('Turn the living room lights on').route, 'frost');
assert.equal(classifyTurn('Zijn de lampen aan in de woonkamer?').reason, 'household-state');
assert.equal(classifyTurn('Zijn de lampen aan in mijn kantoor?').reason, 'household-state');
assert.equal(classifyTurn('Are the lights on in my offkce?').reason, 'household-state');
assert.equal(classifyTurn('How many lights are on in my office?').reason, 'household-state');
assert.equal(classifyTurn('Hoeveel lampen staan aan in mijn kantoor?').reason, 'household-state');
assert.equal(classifyTurn('Wat voor weer wordt het morgen?').reason, 'weather');
assert.equal(classifyTurn('What time is it and what is the weather?').reason, 'weather');
assert.equal(classifyTurn('Unread email today').reason, 'mail-read');
assert.equal(classifyTurn('My to do list').reason, 'todo-read');
for (const [text, reason] of [
  ['Show the weather', 'weather'], ['Open mijn agenda widget', 'calendar-read'],
  ['Laat de lampen zien', 'household-state'], ['Open my to do widget', 'todo-read'],
]) assert.equal(classifyTurn(text).reason, reason, text);
for (const text of ['Show my tasks', "What's the weather?", 'Show weather and turn off the lights',
  'Laat het weer', 'Open my calendar tomorrow']) {
  assert.equal(readWidgetRequest(text), null, text);
}
for (const text of ['Summarise my day', 'Summarize my day', 'Vat mijn dag samen']) {
  assert.equal(classifyTurn(text).reason, 'day-summary', text);
  assert.equal(classifyTurn(text).route, 'fast-path', text);
}
assert.equal(resolveResponseLanguage('Summarise my day', '', 'nl'), 'en');
assert.equal(resolveResponseLanguage('Summarize my day', '', 'nl'), 'en');
assert(READ_REASONS.has('day-summary'));
assert.equal(classifyTurn('What’s on my calendar tomorrow?').route, 'fast-path');
assert.equal(classifyTurn("What's my next event?").reason, 'calendar-read');
assert.equal(classifyTurn("What's my next appointment?").reason, 'calendar-read');
assert.equal(classifyTurn('').agentId, 'frost');
assert.equal(classifyTurn('').route, 'frost');
for (const text of ['Calendar tomorrow: create a meeting', 'Add an event to my calendar tomorrow',
  'Schedule an event tomorrow', 'Cancel the next calendar event']) {
  assert.equal(classifyTurn(text).agentId, 'frost', text);
}
assert.equal(classifyTurn('Tell me a short joke').agentId, 'frost');
assert.equal(classifyTurn('Why is the sky blue, in two sentences?').agentId, 'frost');
assert.equal(classifyTurn('Turn off the office light').agentId, 'frost');
assert.equal(classifyTurn('Send an email to Joris').agentId, 'frost');
// "Remember …" goes to Frost, never Keeper recall or a read; memory questions are recall, not reads.
for (const text of ['Remember: the test word is HAZELNUT.', 'Onthoud: het testwoord is WALNOOT.',
  'Remember my tasks are due on Friday', 'Hey Frost, remember that the office lights are old',
  'Onthoud dat mijn agenda op vrijdag vol is']) {
  assert.deepEqual(classifyTurn(text), { agentId: 'frost', route: 'frost', reason: 'native-memory-remember' }, text);
}
for (const text of ['What did I say about my meeting?', 'Do you remember what I said about the lights?',
  'Weet je nog wat ik over mijn taken zei?', 'Wat zei ik over het weer?']) {
  assert.equal(classifyTurn(text).reason, 'keeper-recall', text);
}
assert.equal(classifyTurn('Add a task to my to do list').agentId, 'frost');
assert.equal(classifyTurn('Plan my afternoon around the meeting').agentId, 'frost');

(async () => {
  const clockFastPath = createClockFastPath({
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: '24' }),
    now: () => new Date('2026-09-30T22:00:00Z'),
  });
  const handle = createFastPathHandler({ clockFastPath });
  let observedLegacy = false;
  const safeHome = createFastPathHandler({
    householdFastPath: async () => { observedLegacy = true; return { text: 'Unsafe fallback' }; },
  });
  const failedHome = await safeHome(classifyTurn('Are the lights on in my office?'),
    'Are the lights on in my office?', { language: 'en', readOnly: false });
  assert.equal(observedLegacy, false);
  assert.match(failedHome.text, /read stage is unavailable/);
  for (const [text, expected] of [
    ['What time is it?', 'It is 00:00 (Europe/Amsterdam).'],
    ['Current time', 'It is 00:00 (Europe/Amsterdam).'],
    ['Welke datum is het vandaag?', 'Het is donderdag 1 oktober 2026 (Europe/Amsterdam).'],
  ]) {
    assert.equal((await handle(classifyTurn(text), text)).text, expected);
  }
  const compound = 'What time is it and turn off the lights?';
  assert.match((await handle(classifyTurn(compound), compound, { language: 'en' })).text, /read stage is unavailable/);

  const { createFrostReadOnly, createReadPhraser, unavailable } = require('../lib/frostReadOnly');
  let modelBody;
  const phraser = createReadPhraser({
    connection: () => ({ baseUrl: 'http://127.0.0.1:8080', apiKey: '' }),
    model: () => 'fixture',
    fetchInference: async (_base, path, request) => {
      assert.equal(path, '/chat/completions');
      modelBody = JSON.parse(request.body);
      return new Response(JSON.stringify({ model: 'fixture', choices: [{ finish_reason: 'stop', message: { content: 'Office is on.' } }] }));
    },
  });
  assert.equal(await phraser('Office is on.', 'en'), 'Office is on.');
  assert.deepEqual(modelBody.tools, []);
  assert.equal(modelBody.tool_choice, 'none');
  assert.equal(modelBody.id_slot, 0);
  assert.equal(await phraser('Calendar: one event.', 'en', undefined, 'summary'), 'Office is on.');
  assert.match(modelBody.messages[0].content, /Summarize the supplied read results/);
  assert.deepEqual(modelBody.tools, []);
  assert.equal(modelBody.tool_choice, 'none');
  const invalidPhraser = createReadPhraser({
    connection: () => ({ baseUrl: 'http://127.0.0.1:8080' }), model: () => 'fixture',
    fetchInference: async () => new Response(JSON.stringify({
      model: 'fixture', choices: [{ finish_reason: 'stop', message: { content: 'Done', tool_calls: [{}] } }],
    })),
  });
  await assert.rejects(() => invalidPhraser('Office is on.', 'en'), /read-phrasing-invalid/);
  const requests = [];
  const readLogs = [];
  const phraseCalls = [];
  let weatherReadSignal;
  let weatherReadQuery;
  let weatherAvailable = true;
  const account = { id: 'fixture', provider: 'microsoft', capabilities: ['mail', 'calendar', 'todo'] };
  const otherProviderAccounts = [
    { id: 'google-fixture', provider: 'google', capabilities: ['mail', 'calendar'] },
    { id: 'apple-fixture', provider: 'apple', capabilities: ['calendar'] },
  ];
  const todoListId = 'list+1==';
  let nextLink = false;
  let phraseFailure = false;
  let summaryPhrase;
  let activeCalendarViews = 0;
  let maxCalendarViews = 0;
  const reader = createFrostReadOnly({
    readHomeExposure: async () => new Set(['light.office']),
    accounts: { list: async () => [...otherProviderAccounts, account],
      withAccount: async (id, _cap, fn) => {
        assert.equal(id, account.id);
        return fn({ ...account, accessToken: 'fixture' });
      } },
    homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture',
      mapping: { badges: [{ entity: 'light.office', name: 'Office' }] } }),
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
    now: () => new Date('2026-09-30T12:00:00Z'),
    weatherFastPath: async (_query, options) => {
      weatherReadQuery = _query;
      weatherReadSignal = options.signal;
      return weatherAvailable ? { ok: true, text: 'Weather fixture.' }
        : { ok: false, text: 'Weather unavailable.' };
    },
    phrase: async (value, language, _signal, purpose) => {
      phraseCalls.push({ value, language, purpose });
      if (phraseFailure) throw new Error('fixture phrase failure');
      if (purpose === 'summary' && summaryPhrase) return summaryPhrase(value);
      return value;
    },
    logger: { warn(category, message, metadata) { readLogs.push({ category, message, metadata }); } },
    fetchImpl: async (target, init) => {
      const url = new URL(target);
      requests.push({ url, method: init.method, redirect: init.redirect });
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      let payload;
      if (url.pathname === '/api/states/light.office') payload = { entity_id: 'light.office', state: 'on', attributes: {} };
      else if (url.pathname.endsWith('/mailFolders/inbox/messages')) payload = { value: [{ id: '1' }] };
      else if (url.pathname.endsWith('/calendars')) payload = { value: [{ id: 'calendar1' }, { id: 'calendar2' }] };
      else if (url.pathname.endsWith('/calendars/calendar1/calendarView')
          || url.pathname.endsWith('/calendars/calendar2/calendarView')) {
        activeCalendarViews++;
        maxCalendarViews = Math.max(maxCalendarViews, activeCalendarViews);
        await new Promise(resolve => setTimeout(resolve, 2));
        activeCalendarViews--;
        // calendar1 also returns yesterday's all-day event, which overlaps the local-midnight window.
        payload = { value: url.pathname.includes('calendar1') ? [
          { subject: 'Yesterday', isCancelled: false, isAllDay: true,
            start: { dateTime: '2026-09-29T00:00:00.0000000' }, end: { dateTime: '2026-09-30T00:00:00.0000000' } },
          { subject: 'Fixture', isCancelled: false, isAllDay: false },
        ] : [{ subject: 'Other', isCancelled: false, isAllDay: true,
          start: { dateTime: '2026-09-29T22:00:00.0000000' }, end: { dateTime: '2026-09-30T22:00:00.0000000' } }] };
      }
      else if (url.pathname.endsWith('/todo/lists')) payload = { value: [{ id: todoListId }] };
      else if (url.pathname.endsWith(`/todo/lists/${encodeURIComponent(todoListId)}/tasks`)) {
        assert.equal(url.searchParams.get('$select'), null, 'Graph task reads omit the rejected $select projection');
        assert.equal(url.searchParams.get('$top'), '100');
        payload = { value: [{ title: 'Fixture', status: 'notStarted' }] };
      }
      else throw new Error('unexpected URL');
      if (nextLink) payload['@odata.nextLink'] = 'https://graph.microsoft.com/next';
      return new Response(JSON.stringify(payload), { status: 200 });
    },
  });
  const read = (text, language = 'en') => reader(classifyTurn(text), text, { language });
  assert.equal((await read('Are the lights on in my office?')).text, 'Office is on.');
  assert.equal((await read('Zijn de lampen aan in mijn kantoor?', 'nl')).text, 'Office staat aan.');
  assert.equal(phraseCalls.length, 0, 'household reads do not invoke model phrasing');
  const { createOpenClawRuntimeAdapter } = require('../lib/agentRuntimeAdapters');
  const { sessionKeyFor } = require('../lib/openclawAgent');
  const adapter = createOpenClawRuntimeAdapter({
    nativeAgentAdmission: async () => ({ ok: true }), readOnlyFastPath: reader,
    runConversation: async () => { throw new Error('Read widget request reached native model'); },
  });
  const native = { origin: 'openclaw-native-v1', binding: 'native-chat-turn-v1', agentId: 'frost',
    sessionSeed: 'fixture', sessionKey: sessionKeyFor('fixture', 'frost'),
    runId: '00000000-0000-4000-8000-000000000002', envelope: { experience: 'chat' } };
  for (const [objective, expected] of [
    ['Show the weather', 'Weather fixture.'],
    ['Open mijn agenda widget', 'Vandaag in je agenda: Fixture; Other.'],
    ['Open my to do widget', EN_ONE],
  ]) {
    const result = await adapter.startNativeTurn({ objective, repository_context: { nativeAgent: native } },
      { currentTurnLanguage: 'en', onLifecycleEvent: event => event.presentation ? { ok: true } : undefined });
    assert.equal(result.text, expected, objective);
  }
  assert.equal(weatherReadQuery, 'weather');
  const timeoutDurations = [];
  const originalAbortTimeout = AbortSignal.timeout;
  AbortSignal.timeout = function timeout(ms) {
    timeoutDurations.push(ms);
    return originalAbortTimeout.call(this, ms);
  };
  try {
    assert.equal((await read('Any unread email from today?')).text,
      'You have 1 unread email from today in your inbox.');
    assert.ok(timeoutDurations.includes(5000), 'fixed Graph reads receive a five-second request deadline');
    assert.ok(timeoutDurations.includes(20000), 'the read turn keeps its separate overall deadline');
    timeoutDurations.length = 0;
    for (const [prompt, language] of [["What's the weather tomorrow?", 'en'], ['Wat voor weer wordt het morgen?', 'nl']]) {
      const answer = await read(prompt, language);
      assert.equal(answer.text, 'Weather fixture.', `${language} weather comes from the fixed source`);
      assert.ok(timeoutDurations.includes(5000), `${language} weather source gets a five-second deadline`);
      assert.ok(weatherReadSignal instanceof AbortSignal);
      timeoutDurations.length = 0;
    }
    weatherAvailable = false;
    assert.match((await read("What's the weather tomorrow?")).text, /cannot check/i,
      'an unavailable forecast does not become source facts');
    weatherAvailable = true;
  } finally {
    AbortSignal.timeout = originalAbortTimeout;
  }
  const calendarAnswer = await read("What's on my calendar today?");
  assert.equal(calendarAnswer.text, 'Today on your calendar: Fixture; Other.');
  assert.ok(calendarAnswer.calendarStages.calendarGetMs > 0);
  assert.ok(calendarAnswer.calendarStages.calendarRenderMs >= 0);
  assert.ok(maxCalendarViews > 1 && maxCalendarViews <= 4);
  const phraseCount = phraseCalls.length;
  phraseFailure = true;
  assert.equal((await read("What's on my calendar today?")).text, 'Today on your calendar: Fixture; Other.');
  assert.equal((await read('Wat staat er vandaag op mijn agenda?', 'nl')).text,
    'Vandaag in je agenda: Fixture; Other.');
  assert.equal((await read("What's on my To Do list?")).text, EN_ONE);
  for (const [text, language] of [['Summarise my day', 'en'], ['Vat mijn dag samen', 'nl']]) {
    const summary = await read(text, language);
    assert.equal(summary.text, language === 'nl'
      ? 'Vandaag in je agenda: Fixture; Other.\nJe hebt 1 ongelezen e-mail van vandaag in je inbox.\n' + NL_ONE
      : 'Today on your calendar: Fixture; Other.\nYou have 1 unread email from today in your inbox.\n' + EN_ONE);
  }
  assert.equal(phraseCalls.length, phraseCount + 2, 'day summaries attempt tool-free model phrasing');
  assert.equal(phraseCalls.at(-1).purpose, 'summary');
  phraseFailure = false;
  summaryPhrase = value => Object.values(JSON.parse(value)).join('\n');
  const faithfulSummary = await read('Summarise my day');
  assert.equal(faithfulSummary.text, 'Today on your calendar: Fixture; Other.\n'
    + 'You have 1 unread email from today in your inbox.\n' + EN_ONE);
  summaryPhrase = () => 'You have no calendar events today.';
  assert.equal((await read('Summarise my day')).text, faithfulSummary.text,
    'a successful but fact-dropping model response falls back to the source facts');
  summaryPhrase = undefined;
  for (const [english, dutch] of [
    ["What's on my calendar?", 'Wat staat er in mijn agenda?'],
    ["What's on my agenda today?", 'Wat staat er vandaag in mijn agenda?'],
    ["What's on the calendar today?", 'Wat staat er vandaag in de agenda?'],
    ['What is there in my calendar today, please?', 'Wat staat er in mijn agenda vandaag, alsjeblieft?'],
    ['What do I have on my calendar today?', 'Wat heb ik vandaag op mijn agenda staan?'],
    ['Do I have any appointments?', 'Heb ik nog afspraken?'],
    ['Do I have any meetings today?', 'Heb ik vandaag vergaderingen?'],
    ['Which appointments do I have today?', 'Welke afspraken heb ik vandaag?'],
    ['What are my appointments today?', 'Wat zijn mijn afspraken vandaag?'],
    ['Check my calendar today', 'Check mijn agenda vandaag'],
    ['Open my calendar', 'Toon mijn agenda'],
    ['Show the calendar widget', 'Laat mijn agenda zien'],
  ]) {
    for (const [prompt, language] of [[english, 'en'], [dutch, 'nl']]) {
      assert.equal(classifyTurn(prompt).reason, 'calendar-read', prompt);
      assert.match((await read(prompt, language)).text,
        language === 'nl' ? /^Vandaag in je agenda:/ : /^Today on your calendar:/, prompt);
    }
  }
  for (const [english, dutch, expected] of [
    ['Do I have unread email today?', 'Heb ik vandaag ongelezen mail?', 'mail-read'],
    ['Do I have unread mails today?', 'Heb ik vandaag nog ongelezen mails?', 'mail-read'],
    ["What's on my to do list?", 'Wat staat er op mijn to do lijst?', 'todo-read'],
    ["What's on my to-do list?", 'Wat staat er op mijn to-do lijst?', 'todo-read'],
    ["What's on my todolist?", 'Wat staat er op mijn todolijst?', 'todo-read'],
  ]) {
    for (const [prompt, language] of [[english, 'en'], [dutch, 'nl']]) {
      assert.equal(classifyTurn(prompt).reason, expected, prompt);
      assert.equal((await read(prompt, language)).text, {
        'mail-read': { en: 'You have 1 unread email from today in your inbox.',
          nl: 'Je hebt 1 ongelezen e-mail van vandaag in je inbox.' },
        'todo-read': { en: EN_ONE, nl: NL_ONE },
      }[expected][language], prompt);
    }
  }
  const beforeUnsupported = requests.length;
  for (const [prompt, language] of [
    ['What is on my calendar tomorrow?', 'en'], ['Wat staat er morgen in mijn agenda?', 'nl'],
    ['What is on my calendar and why?', 'en'], ['Wat staat er in mijn agenda en waarom?', 'nl'],
    ['Do I have any meetings today and send an email?', 'en'],
    ['Heb ik vandaag afspraken en zet het licht aan?', 'nl'],
  ]) {
    assert.match((await reader({ reason: 'calendar-read' }, prompt, { language })).text,
      language === 'nl' ? /agenda niet controleren/ : /cannot check the calendar/, prompt);
  }
  assert.match((await read('What meetings are on my calendar next week?')).text, /calendar.*unavailable/);
  assert.equal(requests.length, beforeUnsupported);
  nextLink = true;
  assert.match((await read('Any unread email from today?')).text, /unavailable/);
  nextLink = false;
  phraseFailure = true;
  assert.equal((await read('Are the lights on in my office?')).text, 'Office is on.');
  phraseFailure = false;
  assert.ok(requests.every(request => request.method === 'GET'
    && !request.url.pathname.includes('ha_call_service')));

  const invalidTodoLogs = [];
  const invalidTodoReader = createFrostReadOnly({
    accounts: { list: async () => [account],
      withAccount: async (_id, _cap, fn) => fn({ ...account, accessToken: 'fixture' }) },
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
    phrase: async value => value,
    logger: { warn(category, message, metadata) { invalidTodoLogs.push({ category, message, metadata }); } },
    fetchImpl: async target => {
      assert(new URL(target).pathname.endsWith('/todo/lists'));
      return new Response(JSON.stringify({ value: [{ id: 'list/fixture' }] }), { status: 200 });
    },
  });
  const invalidTodo = await invalidTodoReader(classifyTurn("What's on my To Do list?"),
    "What's on my To Do list?", { language: 'en' });
  assert.match(invalidTodo.text, /cannot check the To Do list/i);
  assert.deepEqual(invalidTodoLogs.at(-1).metadata, {
    reason: 'todo-read', stage: 'microsoft-todo-lists', errorClass: 'invalid-todo-list-id',
  });

  const lightReads = [];
  const multipleLightReader = createFrostReadOnly({
    readHomeExposure: async () => new Set(['light.office_desk', 'light.office_ceiling']),
    homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture',
      mapping: { badges: [
        { entity: 'light.office_desk', name: 'Desk lamp' },
        { entity: 'light.office_ceiling', name: 'Ceiling lamp' },
      ] } }),
    phrase: async value => value,
    fetchImpl: async (target, init) => {
      const url = new URL(target);
      lightReads.push({ path: url.pathname, method: init.method });
      const entity = url.pathname.endsWith('light.office_desk') ? 'light.office_desk' : 'light.office_ceiling';
      return new Response(JSON.stringify({ entity_id: entity, state: entity === 'light.office_desk' ? 'on' : 'off',
        attributes: {} }), { status: 200 });
    },
  });
  const multipleLights = await multipleLightReader(classifyTurn('Zijn de lampen aan in mijn kantoor?'),
    'Zijn de lampen aan in mijn kantoor?', { language: 'nl' });
  assert.equal(multipleLights.text, 'Lampen in kantoor: Desk lamp staat aan; Ceiling lamp staat uit.');
  assert.deepEqual(lightReads, [
    { path: '/api/states/light.office_desk', method: 'GET' },
    { path: '/api/states/light.office_ceiling', method: 'GET' },
  ]);

  const officeLightIds = Array.from({ length: 14 }, (_, index) => `light.office_${index + 1}`);
  const officeLightStates = new Map(officeLightIds.map(entity => [entity, 'off']));
  const countReads = [];
  const countReader = createFrostReadOnly({
    readHomeExposure: async () => new Set(officeLightIds),
    homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture',
      mapping: {
        badges: officeLightIds.map((entity, index) => ({ entity, name: `Office light ${index + 1}` })),
        physicalLightGroups: [[officeLightIds[0], officeLightIds[1]]],
      } }),
    phrase: async value => value,
    fetchImpl: async (target, init) => {
      const path = new URL(target).pathname;
      const entity = path.slice('/api/states/'.length);
      countReads.push({ entity, method: init.method });
      return new Response(JSON.stringify({ entity_id: entity, state: officeLightStates.get(entity), attributes: {} }), { status: 200 });
    },
  });
  const countAnswer = (text, language) => countReader(classifyTurn(text), text, { language });
  const englishLightCount = await countAnswer('How many lights are on in my office?', 'en');
  assert.equal(englishLightCount.text, 'There are 0 of 13 lights on in your office.');
  assert.equal(validateResponseLanguage(englishLightCount.text, 'en').status, 'match');
  assert.equal(countReads.length, 14);
  assert.ok(countReads.every(read => read.method === 'GET'));
  officeLightStates.set(officeLightIds[0], 'on');
  const dutchLightCount = await countAnswer('Hoeveel lampen staan aan in mijn kantoor?', 'nl');
  assert.equal(dutchLightCount.text, 'In je kantoor staan 1 van de 13 lampen aan.');
  assert.equal(validateResponseLanguage(dutchLightCount.text, 'nl').status, 'match');
  officeLightStates.set(officeLightIds[0], 'unknown');
  const unavailableLightCount = await countAnswer('How many lights are on in my office?', 'en');
  assert.match(unavailableLightCount.text, /cannot check the home state/i);
  assert.doesNotMatch(unavailableLightCount.text, /\b0\b/,
    'an incomplete state read must not be reported as a successful zero count');

  const aggregateParent = 'light.office_aggregate';
  const aggregateChildren = Array.from({ length: 8 }, (_, index) => `light.office_child_${index + 1}`);
  const unscopedAggregateChild = 'light.office_child_9';
  const aggregateStandaloneLights = Array.from({ length: 5 }, (_, index) => `light.office_standalone_${index + 1}`);
  const aggregateLightIds = [aggregateParent, ...aggregateChildren,
    ...aggregateStandaloneLights];
  const aggregateLightStates = new Map(aggregateLightIds.map(entity => [entity, 'off']));
  const aggregateReads = [];
  let aggregateParentMembers = [...aggregateChildren, unscopedAggregateChild];
  assert.equal(aggregateParentMembers.length, 9);
  const aggregatePhysicalGroups = [
    [aggregateChildren[0], aggregateChildren[1]],
    [aggregateChildren[2], aggregateChildren[3]],
    [aggregateChildren[4], aggregateChildren[5]],
    [aggregateChildren[6], aggregateChildren[7]],
    [aggregateStandaloneLights[0], aggregateStandaloneLights[1]],
  ];
  const aggregateCountReader = createFrostReadOnly({
    readHomeExposure: async () => new Set(aggregateLightIds),
    homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture',
      mapping: {
        badges: aggregateLightIds.map(entity => ({ entity, name: entity.replace(/[_.]/g, ' ') })),
        physicalLightGroups: aggregatePhysicalGroups,
      } }),
    phrase: async value => value,
    fetchImpl: async (target, init) => {
      const path = new URL(target).pathname;
      const entity = path.slice('/api/states/'.length);
      aggregateReads.push({ entity, method: init.method });
      return new Response(JSON.stringify({
        entity_id: entity,
        state: aggregateLightStates.get(entity),
        attributes: entity === aggregateParent ? { entity_id: aggregateParentMembers } : {},
      }), { status: 200 });
    },
  });
  const aggregateCountAnswer = () => aggregateCountReader(classifyTurn('How many lights are on in my office?'),
    'How many lights are on in my office?', { language: 'en' });
  const configuredAggregateCount = await aggregateCountAnswer();
  assert.equal(configuredAggregateCount.text, 'There are 0 of 8 lights on in your office.',
    'the fixture collapses 14 scoped badges into eight configured physical lights');
  aggregateLightStates.set(aggregateParent, 'on');
  aggregateReads.length = 0;
  const parentOnCount = await aggregateCountAnswer();
  assert.equal(parentOnCount.text, 'There are 0 of 8 lights on in your office.',
    'an aggregate parent on with its children off does not count as a physical light');
  assert.equal(aggregateReads.length, 14);
  assert.ok(aggregateReads.every(read => read.method === 'GET'));
  assert.ok(!aggregateReads.some(read => read.entity === unscopedAggregateChild),
    'aggregate membership outside the scoped candidate set is never read');
  aggregateLightStates.set(aggregateParent, 'off');
  aggregateLightStates.set(aggregateChildren[0], 'on');
  aggregateReads.length = 0;
  const parentOffCount = await aggregateCountAnswer();
  assert.equal(parentOffCount.text, 'There is 1 of 8 lights on in your office.',
    'a mapped physical child counts once when its aggregate parent is off');
  assert.equal(aggregateReads.length, 14);
  assert.ok(aggregateReads.every(read => read.method === 'GET'));
  aggregateParentMembers = [...aggregateChildren, 'switch.office_unmapped'];
  aggregateReads.length = 0;
  const unavailableAggregateCount = await aggregateCountAnswer();
  assert.match(unavailableAggregateCount.text, /cannot check the home state/i);
  assert.equal(aggregateReads.length, 14);
  assert.ok(aggregateReads.every(read => read.method === 'GET'));
  assert.ok(!aggregateReads.some(read => read.entity === 'switch.office_unmapped'),
    'malformed aggregate membership must not expand the configured read allowlist');

  const failedSummaryLogs = [];
  let summaryPhraseCalls = 0;
  const failedSummaryReader = createFrostReadOnly({
    accounts: { list: async () => [account],
      withAccount: async (_id, _capability, fn) => fn({ ...account, accessToken: 'fixture' }) },
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
    phrase: async value => { summaryPhraseCalls++; return value; },
    logger: { warn(category, message, metadata) {
      failedSummaryLogs.push({ category, message, metadata });
    } },
    fetchImpl: async () => new Response('private-provider-body', { status: 403 }),
  });
  const failedSummary = await failedSummaryReader(classifyTurn('Summarise my day'),
    'Summarise my day', { language: 'en' });
  assert.match(failedSummary.text, /Day summary incomplete: day-summary-calendar-microsoft-calendar-list \(provider-http-error\); missing: calendar, mail, todo/);
  assert.equal(summaryPhraseCalls, 0);
  assert.deepEqual(failedSummaryLogs.at(-1).metadata, {
    reason: 'day-summary', stage: 'day-summary-calendar-microsoft-calendar-list',
    errorClass: 'provider-http-error', providerStatus: 403,
  });
  assert.doesNotMatch(JSON.stringify(failedSummaryLogs), /private-provider-body/);

  const providerLogs = [];
  const failedProviderRead = createFrostReadOnly({
    accounts: { list: async () => [account],
      withAccount: async (_id, _cap, fn) => fn({ ...account, accessToken: 'fixture' }) },
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
    phrase: async value => value,
    logger: { warn(category, message, metadata) { providerLogs.push({ category, message, metadata }); } },
    fetchImpl: async () => new Response('private-provider-body', { status: 403 }),
  });
  assert.match((await failedProviderRead(classifyTurn('Any unread email from today?'),
    'Any unread email from today?', { language: 'en' })).text, /read stage is unavailable/);
  assert.deepEqual(providerLogs.at(-1).metadata, {
    reason: 'mail-read', stage: 'microsoft-mail-messages',
    errorClass: 'provider-http-error', providerStatus: 403,
  });
  assert.doesNotMatch(JSON.stringify(providerLogs), /private-provider-body/);

  // A failed or malformed source is reported as unavailable, never as zero, empty or "no ...".
  for (const respond of [
    () => new Response('denied', { status: 403 }),
    () => new Response('{}', { status: 200 }),
    () => { throw new TypeError('fetch failed'); },
  ]) {
    const broken = createFrostReadOnly({
      accounts: { list: async () => [account],
        withAccount: async (_id, _cap, fn) => fn({ ...account, accessToken: 'fixture' }) },
      settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
      readHomeExposure: async () => new Set(['light.office']),
      homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture',
        mapping: { badges: [{ entity: 'light.office', name: 'Office' }] } }),
      phrase: async value => value,
      logger: { warn() {} },
      fetchImpl: async () => respond(),
    });
    for (const [prompt, language] of [
      ['Do I have unread email today?', 'en'], ['Heb ik vandaag ongelezen mail?', 'nl'],
      ["What's on my to do list?", 'en'], ['Wat staat er op mijn to do lijst?', 'nl'],
      ["What's on my calendar today?", 'en'], ['Wat staat er vandaag in mijn agenda?', 'nl'],
      ['Are the office lights on?', 'en'], ['Staan de lampen in mijn kantoor aan?', 'nl'],
    ]) {
      const route = classifyTurn(prompt);
      const { text } = await broken(route, prompt, { language });
      assert.equal(text, unavailable(route.reason, language), prompt);
    }
  }

  // Registry fixtures: `assigned` maps an entity to its device's area, as on a live instance.
  const areaRegistry = (assigned, own = {}, categories = {}) => async () => ({
    areas: [{ area_id: 'office_joris', name: 'Office Joris', aliases: [] },
      { area_id: 'office_yvette', name: 'Office Yvette', aliases: [] },
      { area_id: 'kitchen', name: 'Kitchen', aliases: [] }],
    devices: Object.entries(assigned).map(([entity, area_id]) => ({ id: `device-${entity}`, area_id })),
    entities: Object.fromEntries(Object.keys(assigned).map(entity => [entity, { entity_id: entity,
      device_id: `device-${entity}`, area_id: own[entity] || null, entity_category: categories[entity] || null }])),
  });

  const temperatureReader = createFrostReadOnly({
    readHomeExposure: async () => new Set(['sensor.office_temperature']),
    readHomeAreas: areaRegistry({ 'sensor.office_temperature': 'office_joris' }),
    homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture', mapping: { badges: [] } }),
    logger: { warn() {} },
    fetchImpl: async () => new Response(JSON.stringify({ entity_id: 'sensor.office_temperature', state: '21',
      attributes: { friendly_name: 'Office Temperature', device_class: 'temperature', unit_of_measurement: '°C' } })),
  });
  for (const [prompt, language, expected] of [
    ['What is the temperature in my office?', 'en', 'The temperature at Office Temperature is 21 °C.'],
    ['Wat is de temperatuur in het kantoor?', 'nl', 'De temperatuur bij Office Temperature is 21 °C.'],
  ]) {
    assert.equal((await temperatureReader(classifyTurn(prompt), prompt, { language })).text, expected);
  }

  // 17 sensors match "office": two are temperature sensors and one exposed sensor answers 404.
  const officeSensor = (id, device_class, state, unit) => ({ entity_id: `sensor.office_${id}`, state,
    attributes: { friendly_name: `Office ${id}`, device_class, unit_of_measurement: unit } });
  const officeSensors = new Map([
    officeSensor('desk', 'temperature', '21.5', '°C'),
    officeSensor('window', 'temperature', '19', '°C'),
    officeSensor('attic', 'temperature', 'unavailable', '°C'),
    ...Array.from({ length: 14 }, (_, i) => officeSensor(`power${i}`, 'power', '5', 'W')),
  ].map(state => [state.entity_id, state]));
  const officeReader = (sensors, status = 404, temperatureEntities = {}) => createFrostReadOnly({
    readHomeExposure: async () => new Set([...sensors.keys(), 'sensor.removed_probe']),
    readHomeAreas: areaRegistry(Object.fromEntries([...sensors.keys(), 'sensor.removed_probe']
      .map(entity => [entity, 'office_joris']))),
    homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture', temperatureEntities,
      mapping: { badges: [], temperatureEntity: 'sensor.office_window' } }),
    logger: { warn() {} },
    fetchImpl: async url => {
      const state = sensors.get(decodeURIComponent(String(url).split('/').at(-1)));
      return state ? new Response(JSON.stringify(state)) : new Response('', { status });
    },
  });
  for (const [prompt, language, expected] of [
    ['What is the temperature in my office?', 'en',
      'Temperatures in your office: Office desk 21.5 °C; Office window 19 °C. 2 sensors could not be read and were skipped.'],
    ['Wat is de temperatuur in mijn kantoor?', 'nl',
      'Temperaturen in je kantoor: Office desk 21.5 °C; Office window 19 °C. 2 sensoren konden niet worden gelezen en zijn overgeslagen.'],
  ]) {
    const route = classifyTurn(prompt);
    assert.equal(route.route, 'fast-path', prompt);
    assert.equal((await officeReader(officeSensors)(route, prompt, { language })).text, expected);
    // A failed read is never a value, and errors other than a missing sensor fail the whole read.
    const failed = new Map([['sensor.office_desk', officeSensor('desk', 'temperature', 'unavailable', '°C')]]);
    assert.equal((await officeReader(failed)(route, prompt, { language })).text, unavailable(route.reason, language));
    assert.equal((await officeReader(officeSensors, 500)(route, prompt, { language })).text,
      unavailable(route.reason, language));
  }
  assert.equal((await officeReader(officeSensors, 404, { office: 'sensor.office_window' })(
    classifyTurn('What is the temperature in my office?'), 'What is the temperature in my office?', { language: 'en' })).text,
  'The temperature at Office window is 19 °C.');

  // Only HA area assignment puts a sensor in an area, and only room readings are reported.
  const room = (entity_id, friendly_name, state = '20', extra = {}) => [entity_id, { entity_id, state,
    attributes: { friendly_name, device_class: 'temperature', unit_of_measurement: '°C', ...extra } }];
  const homeStates = new Map([
    room('sensor.office_joris_temperature_2', 'Office Joris Temperature', '21.5'),
    room('sensor.office_yvette_temperature_2', 'Office Yvette Temperature', '19'),
    room('sensor.office_joris_climatecontrol_room_temperature', 'Office Joris Climatecontrol Room temperature'),
    room('sensor.office_joris_climatecontrol_outdoor_temperature', 'Office Joris Climatecontrol Outdoor temperature', '4'),
    room('sensor.weather_probe', 'Buitentemperatuur', '3'),
    room('sensor.exterior_probe', 'Exterior temperature', '3'),
    ...['nozzle', 'nozzle_target', 'bed', 'bed_target', 'chamber', 'ams_1'].map(part =>
      room(`sensor.x1c_fixture_${part}_temperature`, `X1C ${part.replace(/_/g, ' ')} temperature`, '220')),
    room('sensor.relay_temperature', 'Office relay device temperature', '48'),
    room('sensor.office_unassigned', 'Office unassigned temperature', '17'),
    room('sensor.kitchen_office_probe', 'Office probe in kitchen', '16'),
    ['climate.office_joris_room_temperature', { entity_id: 'climate.office_joris_room_temperature', state: 'heat',
      attributes: { friendly_name: 'Office Joris thermostat', current_temperature: 22, temperature_unit: '°C' } }],
  ]);
  const assigned = Object.fromEntries([...homeStates.keys()].map(entity => [entity,
    /climatecontrol_room|unassigned|^climate\./.test(entity) ? null
      : entity === 'sensor.kitchen_office_probe' ? 'kitchen'
        : /yvette|weather_probe/.test(entity) ? 'office_yvette' : 'office_joris']));
  const homeReads = [];
  const scopedReader = (readHomeAreas, states = homeStates) => createFrostReadOnly({
    readHomeExposure: async () => new Set(states.keys()),
    readHomeAreas,
    homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture',
      mapping: { badges: [{ entity: 'sensor.office_unassigned', name: 'Office badge' }] } }),
    logger: { warn() {} },
    fetchImpl: async (url, init) => {
      assert.equal(init.method, 'GET');
      const entity = decodeURIComponent(String(url).split('/').at(-1));
      homeReads.push(entity);
      return new Response(JSON.stringify(states.get(entity)));
    },
  });
  const temperaturePrompts = [
    ['What is the temperature in my office?', 'en',
      'Temperatures in your office: Office Joris Temperature 21.5 °C; Office Yvette Temperature 19 °C.',
      'The temperature at Office Yvette Temperature is 19 °C.'],
    ['Wat is de temperatuur in mijn kantoor?', 'nl',
      'Temperaturen in je kantoor: Office Joris Temperature 21.5 °C; Office Yvette Temperature 19 °C.',
      'De temperatuur bij Office Yvette Temperature is 19 °C.'],
  ];
  for (const [prompt, language, expected, moved] of temperaturePrompts) {
    const route = classifyTurn(prompt);
    let registryIds;
    const registry = areaRegistry(assigned, {}, { 'sensor.relay_temperature': 'diagnostic' });
    assert.equal((await scopedReader(async (_base, _token, _signal, ids) => {
      registryIds = ids;
      return registry();
    })(route, prompt, { language })).text, expected);
    assert.deepEqual(registryIds, [...homeStates.keys()]);
    // An entity's own area wins over its device's area.
    assert.equal((await scopedReader(areaRegistry(assigned,
      { 'sensor.office_joris_temperature_2': 'kitchen' }, { 'sensor.relay_temperature': 'diagnostic' }))(
      route, prompt, { language })).text, moved);
    // No assigned sensor and an unreadable registry both fail by name, never falling back to name matches.
    for (const readHomeAreas of [
      areaRegistry(Object.fromEntries([...homeStates.keys()].map(entity => [entity, null]))),
      async () => { throw new Error('home-area-registry-unavailable'); },
    ]) {
      homeReads.length = 0;
      assert.equal((await scopedReader(readHomeAreas)(route, prompt, { language })).text,
        unavailable(route.reason, language));
      assert.deepEqual(homeReads, []);
    }
  }
  const gardenPrompt = 'What is the temperature in the garden?';
  const garden = new Map([room('sensor.garden_outdoor_temperature', 'Garden outdoor temperature', '5')]);
  assert.equal((await scopedReader(async () => ({ areas: [{ area_id: 'garden', name: 'Garden' }], devices: [],
    entities: { 'sensor.garden_outdoor_temperature': { area_id: 'garden' } } }), garden)(
    classifyTurn(gardenPrompt), gardenPrompt, { language: 'en' })).text,
  'The temperature at Garden outdoor temperature is 5 °C.');

  const inferenceFailureLogs = [];
  const unavailablePhraser = createReadPhraser({
    connection: () => ({ baseUrl: 'http://127.0.0.1:8080' }),
    model: () => 'fixture',
    fetchInference: async () => new Response('', { status: 503 }),
  });
  const failedInferenceRead = createFrostReadOnly({
    readHomeExposure: async () => new Set(['light.office']),
    homeConfig: () => ({ url: 'https://home.example.test', token: 'fixture',
      mapping: { badges: [{ entity: 'light.office', name: 'Office' }] } }),
    phrase: unavailablePhraser,
    logger: { warn(category, message, metadata) {
      inferenceFailureLogs.push({ category, message, metadata });
    } },
    fetchImpl: async () => new Response(JSON.stringify(
      { entity_id: 'light.office', state: 'on', attributes: {} }), { status: 200 }),
  });
  assert.equal((await failedInferenceRead(classifyTurn('Are the lights on in my office?'),
    'Are the lights on in my office?', { language: 'en' })).text, 'Office is on.');
  assert.equal(inferenceFailureLogs.length, 0);

  let active = 0;
  let maxActive = 0;
  let badNextLink = false;
  let budgetFailure = false;
  const pagedReader = createFrostReadOnly({
    accounts: { list: async () => [account],
      withAccount: async (_id, _cap, fn) => fn({ ...account, accessToken: 'fixture' }) },
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
    phrase: async value => value,
    logger: { warn() {} },
    fetchImpl: async (target, init) => {
      const url = new URL(target);
      assert.equal(init.method, 'GET');
      if (url.pathname.endsWith('/todo/lists')) {
        if (budgetFailure) return new Response(JSON.stringify({ value: [],
          '@odata.nextLink': `https://graph.microsoft.com${url.pathname}?page=${Number(url.searchParams.get('page') || 0) + 1}` }));
        const second = url.searchParams.has('page');
        return new Response(JSON.stringify({ value: Array.from({ length: second ? 5 : 10 },
          (_, i) => ({ id: `list${i + (second ? 10 : 0)}` })),
        ...(!second ? { '@odata.nextLink': badNextLink ? 'https://other.example.test/steal'
          : `https://graph.microsoft.com${url.pathname}?page=2` } : {}) }));
      }
      if (url.pathname.includes('/todo/lists/')) {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise(resolve => setTimeout(resolve, 1));
        active--;
        const second = url.searchParams.has('page');
        const name = url.pathname.split('/').at(-2);
        return new Response(JSON.stringify({ value: [{ title: `${name}-${second ? 2 : 1}`, status: 'notStarted' }],
          ...(!second ? { '@odata.nextLink': `https://graph.microsoft.com${url.pathname}?page=2` } : {}) }));
      }
      if (url.pathname.endsWith('/calendars')) return new Response(JSON.stringify({ value: [{ id: 'cal1' }] }));
      if (url.pathname.endsWith('/calendarView')) return new Response(JSON.stringify({ value: [] }));
      if (url.pathname.endsWith('/messages')) return new Response(JSON.stringify({ value: [] }));
      throw new Error('unexpected URL');
    },
  });
  const todoQuery = "What's on my To Do list?";
  let throttledAttempts = 0;
  let throttleMode = 'recover';
  const throttleReader = createFrostReadOnly({
    accounts: { list: async () => [account],
      withAccount: async (_id, _cap, fn) => fn({ ...account, accessToken: 'fixture' }) },
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
    phrase: async value => value,
    logger: { warn() {} },
    fetchImpl: async (target, init) => {
      assert.equal(init.method, 'GET');
      const url = new URL(target);
      if (url.pathname.endsWith('/calendars')) return Response.json({ value: [{ id: 'calendar' }] });
      if (url.pathname.endsWith('/calendarView') || url.pathname.endsWith('/messages')) return Response.json({ value: [] });
      if (url.pathname.endsWith('/todo/lists')) return Response.json({ value: [{ id: 'tasks' }] });
      if (url.pathname.endsWith('/tasks')) {
        throttledAttempts++;
        if (throttleMode === 'service-error') return new Response('', { status: 503 });
        if (throttleMode !== 'recover' || throttledAttempts === 1) {
          return new Response('', { status: 429, headers: { 'Retry-After': throttleMode === 'long' ? '60' : '0' } });
        }
        return Response.json({ value: [{ title: 'Fixture task', status: 'notStarted' }] });
      }
      throw new Error('unexpected URL');
    },
  });
  for (const [prompt, language] of [[todoQuery, 'en'], ['Wat staat er op mijn takenlijst?', 'nl'],
    ['Vat mijn dag samen', 'nl']]) {
    throttledAttempts = 0;
    const result = await throttleReader(classifyTurn(prompt), prompt, { language });
    assert.match(result.text, /Fixture task/);
    assert.equal(throttledAttempts, 2, 'one throttled GET is retried');
  }
  for (const [mode, attempts] of [['long', 1], ['service-error', 1], ['exhausted', 3]]) {
    throttleMode = mode;
    throttledAttempts = 0;
    const result = await throttleReader(classifyTurn(todoQuery), todoQuery, { language: 'en' });
    assert.match(result.text, /read stage is unavailable/i);
    assert.equal(throttledAttempts, attempts, `${mode} fails closed with bounded GETs`);
  }
  const abortController = new AbortController();
  let abortAttempts = 0;
  const abortReader = createFrostReadOnly({
    accounts: { list: async () => [account],
      withAccount: async (_id, _cap, fn) => fn({ ...account, accessToken: 'fixture' }) },
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
    fetchImpl: async () => {
      abortAttempts++;
      setTimeout(() => abortController.abort(), 20);
      return new Response('', { status: 429, headers: { 'Retry-After': '1' } });
    },
    logger: { warn() {} },
  });
  const abortedRead = abortReader(classifyTurn(todoQuery), todoQuery,
    { language: 'en', signal: abortController.signal });
  await assert.rejects(abortedRead, { name: 'AbortError' });
  assert.equal(abortAttempts, 1, 'aborting during Retry-After prevents a second request');
  const allQuery = 'Show all my tasks';
  const paged = await pagedReader(classifyTurn(allQuery), allQuery, { language: 'en' });
  assert.match(paged.text, /list0-1\n- list0-2/);
  assert.match(paged.text, /list14-1\n- list14-2/);
  assert.equal((paged.text.match(/list\d+-[12]/g) || []).length, 30);
  assert.ok(maxActive > 1 && maxActive <= 4);
  let continuationPath = path => decodeURIComponent(path);
  let continuationRequests = 0;
  const encodedListReader = createFrostReadOnly({
    accounts: { list: async () => [account],
      withAccount: async (_id, _cap, fn) => fn({ ...account, accessToken: 'fixture' }) },
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
    logger: { warn() {} },
    fetchImpl: async target => {
      const url = new URL(target);
      if (url.pathname.endsWith('/todo/lists')) {
        return new Response(JSON.stringify({ value: [{ id: todoListId }] }));
      }
      assert.match(url.pathname, /\/list%2B1%3D%3D\/tasks$/i);
      continuationRequests++;
      return new Response(JSON.stringify(url.searchParams.has('page')
        ? { value: [{ title: 'Second page', status: 'notStarted' }] }
        : { value: [{ title: 'First page', status: 'notStarted' }],
          '@odata.nextLink': `https://graph.microsoft.com${continuationPath(url.pathname)}?page=2` }));
    },
  });
  assert.equal((await encodedListReader(classifyTurn(todoQuery), todoQuery, { language: 'en' })).text,
    'You have 2 open tasks (0 overdue, 0 due today, 0 flagged).\n- First page\n- Second page');
  assert.equal(continuationRequests, 2, 'the original encoded list path is used for both pages');
  const summaryTitles = Array.from({ length: 126 }, (_, index) =>
    `Open task ${String(index + 1).padStart(3, '0')} with detailed acceptance criteria and context`);
  let summaryDeadlineController;
  let abortSummaryPhrasing = false;
  const summaryPhraseLogs = [];
  const largeSummaryReader = createFrostReadOnly({
    accounts: { list: async () => [account],
      withAccount: async (_id, _cap, fn) => fn({ ...account, accessToken: 'fixture' }) },
    settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
    phrase: async (value, _language, signal) => {
      if (abortSummaryPhrasing) {
        summaryDeadlineController.abort(new DOMException('Timed out', 'TimeoutError'));
        signal.throwIfAborted();
      }
      return value;
    },
    logger: { warn(category, message, metadata) {
      summaryPhraseLogs.push({ category, message, metadata });
    } },
    fetchImpl: async target => {
      const url = new URL(target);
      if (url.pathname.endsWith('/calendars')) {
        return new Response(JSON.stringify({ value: [{ id: 'calendar' }] }));
      }
      if (url.pathname.endsWith('/calendarView') || url.pathname.endsWith('/messages')) {
        return new Response(JSON.stringify({ value: [] }));
      }
      if (url.pathname.endsWith('/todo/lists')) {
        return new Response(JSON.stringify({ value: [{ id: 'tasks' }] }));
      }
      if (url.pathname.includes('/todo/lists/')) {
        const second = url.searchParams.has('page');
        const titles = summaryTitles.slice(second ? 100 : 0, second ? undefined : 100);
        return new Response(JSON.stringify({ value: titles.map(title => ({ title, status: 'notStarted' })),
          ...(!second ? { '@odata.nextLink': `${url.origin}${url.pathname}?page=2` } : {}) }));
      }
      throw new Error('unexpected URL');
    },
  });
  const completeSummary = await largeSummaryReader(classifyTurn('Summarise my day'),
    'Summarise my day', { language: 'en' });
  assert.match(completeSummary.text, /You have 126 open tasks/);
  assert.equal(summaryTitles.filter(title => completeSummary.text.includes(`- ${title}`)).length, 3,
    'day summary carries the counts and only the top 3 To Do titles');
  for (const [prompt, language, subject, title] of [
    ['Summarise my day', 'en', 'Ja', 'De'],
    ['Vat mijn dag samen', 'nl', 'No', 'The'],
  ]) {
    const logs = [];
    let inferenceCalls = 0;
    const sourcePhraser = createReadPhraser({
      connection: () => ({ baseUrl: 'http://127.0.0.1:8080' }),
      model: () => 'fixture',
      fetchInference: async (_base, _path, request) => {
        inferenceCalls++;
        const requestBody = JSON.parse(request.body);
        const result = JSON.parse(requestBody.messages[1].content).result;
        const content = Object.values(JSON.parse(result)).join('\n');
        return new Response(JSON.stringify({
          model: 'fixture', choices: [{ finish_reason: 'stop', message: { content } }],
        }));
      },
    });
    const entityReader = createFrostReadOnly({
      accounts: { list: async () => [account],
        withAccount: async (_id, _cap, fn) => fn({ ...account, accessToken: 'fixture' }) },
      settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
      phrase: sourcePhraser,
      logger: { warn(category, message, metadata) { logs.push({ category, message, metadata }); } },
      fetchImpl: async target => {
        const url = new URL(target);
        if (url.pathname.endsWith('/calendars')) return new Response(JSON.stringify({ value: [{ id: 'calendar' }] }));
        if (url.pathname.endsWith('/calendarView')) {
          return new Response(JSON.stringify({ value: [{ subject, isCancelled: false, isAllDay: false }] }));
        }
        if (url.pathname.endsWith('/messages')) return new Response(JSON.stringify({ value: [] }));
        if (url.pathname.endsWith('/todo/lists')) return new Response(JSON.stringify({ value: [{ id: 'tasks' }] }));
        if (url.pathname.endsWith('/tasks')) {
          return new Response(JSON.stringify({ value: [{ title, status: 'notStarted' }] }));
        }
        throw new Error('unexpected URL');
      },
    });
    const result = await entityReader(classifyTurn(prompt), prompt, { language });
    assert.equal(inferenceCalls, 1);
    assert.ok(result.text.includes(subject) && result.text.includes(title), result.text);
    assert.deepEqual(logs, [], 'source names do not reject valid summary phrasing');
  }
  summaryPhraseLogs.length = 0;
  const originalSummaryTimeout = AbortSignal.timeout;
  try {
    AbortSignal.timeout = function timeout(ms) {
      if (ms === 20000) {
        summaryDeadlineController = new AbortController();
        return summaryDeadlineController.signal;
      }
      return originalSummaryTimeout.call(this, ms);
    };
    abortSummaryPhrasing = true;
    for (const [prompt, language] of [['Summarise my day', 'en'], ['Vat mijn dag samen', 'nl']]) {
      const sourceFacts = await largeSummaryReader(classifyTurn(prompt), prompt, { language });
      assert.match(sourceFacts.text, language === 'nl' ? /Je hebt 126 open taken/ : /You have 126 open tasks/,
        `${language} phrasing timeout falls back to the source facts`);
      assert.doesNotMatch(sourceFacts.text, /read stage is unavailable|uitleesstap is niet beschikbaar/i);
    }
  } finally {
    abortSummaryPhrasing = false;
    AbortSignal.timeout = originalSummaryTimeout;
  }
  assert.ok(summaryPhraseLogs.length >= 2);
  assert.ok(summaryPhraseLogs.every(entry => entry.metadata.stage === 'local-inference-phrasing'
    && entry.metadata.errorClass === 'request-timeout'), JSON.stringify(summaryPhraseLogs));
  for (const badPath of [
    () => '/v1.0/me/todo/lists/other/tasks',
    path => `${path}%ZZ`,
  ]) {
    continuationPath = badPath;
    continuationRequests = 0;
    assert.match((await encodedListReader(classifyTurn(todoQuery), todoQuery, { language: 'en' })).text, /unavailable/);
    assert.equal(continuationRequests, 1, 'invalid continuation paths are not fetched');
  }
  badNextLink = true;
  assert.match((await pagedReader(classifyTurn(todoQuery), todoQuery, { language: 'en' })).text, /unavailable/);
  badNextLink = false;
  budgetFailure = true;
  assert.match((await pagedReader(classifyTurn(todoQuery), todoQuery, { language: 'en' })).text,
    /microsoft-todo-lists: todo-read-budget-exceeded/);
  for (const [text, language, expected] of [
    ['Summarise my day', 'en', /Day summary incomplete: day-summary-todo-microsoft-todo-lists.*missing: todo/],
    ['Vat mijn dag samen', 'nl', /Dagsamenvatting onvolledig: day-summary-todo-microsoft-todo-lists.*ontbreekt: todo/],
  ]) {
    const partial = await pagedReader(classifyTurn(text), text, { language });
    assert.match(partial.text, expected);
    assert.match(partial.text, language === 'nl' ? /geen afspraken/ : /no calendar events/);
    assert.match(partial.text, language === 'nl' ? /ongelezen e-mails/ : /unread emails/);
  }

  const server = fs.readFileSync(require.resolve('../server'), 'utf8');
  const start = server.indexOf("app.post('/api/ai/chat'");
  const end = server.indexOf("\napp.post('/api/frost/voice/events'", start);
  assert.ok(start >= 0 && end > start);
  const setupStart = server.indexOf('const clockFastPath = createClockFastPath(');
  const setupEnd = server.indexOf('\n', server.indexOf('const handleFastPath = ', setupStart));
  assert.ok(setupStart >= 0 && setupEnd > setupStart);
  let settings = { siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: '24' };
  const wiredHandle = vm.runInNewContext(`${server.slice(setupStart, setupEnd)}\nhandleFastPath`, {
    createClockFastPath: ({ settings }) => createClockFastPath({
      settings, now: () => new Date('2026-09-30T22:00:00Z'),
    }),
    createFastPathHandler, calendarFastPath() {}, weatherFastPath() {}, householdFastPath() {}, readOnlyFastPath: reader,
    readJSON: () => settings,
  });
  let chat;
  let nativeCalls = 0;
  vm.runInNewContext(server.slice(start, end), {
    app: { post(_path, ...handlers) { chat = handlers.at(-1); } },
    aiLimiter() {}, requireAuth() {}, AbortController, AbortSignal, crypto,
    DIRECT_CHAT_TIMEOUT_MS: 1000, KEEPER_RECALL_TURN_TIMEOUT_MS: 1000,
    classifyTurn, handleFastPath: wiredHandle,
    ...require('../lib/responseLanguage'),
    greetingTemplate: require('../lib/frostGreetingTemplate').greetingTemplate,
    shouldRecall: () => false, safeRecallDiagnostic: () => null,
    bindClientAbandonment: () => () => {},
    logger: { warn() {}, info() {} }, console: { log() {}, error() {} },
    setInterval, clearInterval, pkg: { version: 'test' },
    setExecutionVisibilityHeaders(res, value) { res.visibility = value; },
    startStreamingAiResponse() {}, mcpContentChunk: text => `answer:${text}\n`,
    executionVisibility: () => ({}), getGatewayEnv: () => ({}),
    async runOpenclawConversation() { nativeCalls++; return { ok: true, text: 'The requested action is complete.' }; },
  });
  async function chatTurn(text) {
    const req = { body: { messages: [{ role: 'user', content: text }] }, app: { locals: {} } };
    const res = {
      output: '', headers: {}, setHeader(name, value) { this.headers[name] = value; },
      write(chunk) { this.output += chunk; }, end() { this.writableEnded = true; },
      status(code) { this.statusCode = code; return this; },
      json(value) { this.body = value; return this; },
    };
    await chat(req, res);
    return res;
  }
  for (const [text, expected] of [
    ['What time is it?', 'It is 00:00 (Europe/Amsterdam).'],
    ['What is the date today?', 'It is Thursday, 1 October 2026 (Europe/Amsterdam).'],
    ['Hoe laat is het?', 'Het is 00:00 (Europe/Amsterdam).'],
  ]) {
    const response = await chatTurn(text);
    assert.equal(response.visibility.runtimeId, 'athena-template', text);
    assert.equal(response.visibility.routingReason, 'clock', text);
    assert.match(response.output, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(response.output, /"terminalOutcome":"success"/);
    assert.equal(nativeCalls, 0, text);
  }
  nextLink = false;
  for (const text of ['Are the lights on in my office?', 'Are the lights on in my offkce?',
    'Any unread email from today?', "What's on my calendar today?", "What's on my To Do list?",
    "What's the weather tomorrow?", 'Summarise my day', 'Vat mijn dag samen']) {
    const response = await chatTurn(text);
    assert.equal(response.visibility.routingReason, classifyTurn(text).reason, text);
    assert.match(response.output, /"terminalOutcome":"success"/, text);
    assert.equal(nativeCalls, 0, text);
  }
  assert.match((await chatTurn(compound)).output, /read stage is unavailable/);
  assert.equal(nativeCalls, 0, 'a combined read and write request never reaches Frost');
  settings = { siteTimeZone: 'Invalid/Zone' };
  const invalidClock = await chatTurn('What time is it?');
  assert.equal(invalidClock.statusCode, 503);
  assert.equal(invalidClock.body.error, 'The fast response is unavailable.');
  assert.equal(nativeCalls, 0, 'invalid clock settings do not dispatch a native turn');
  {
    const { followUpQuery, OFFER_EN, OFFER_NL } = require('../lib/todoRequest');
    const rows = { l1: [], l2: [], l3: [] };
    const push = (list, title, extra = {}) => rows[list].push({ title, status: 'notStarted', importance: 'normal', ...extra });
    for (let i = 1; i <= 40; i++) push('l1', `Buy item ${i}`);
    rows.l1.push({ title: 'Done already', status: 'completed', importance: 'normal' });
    for (let i = 1; i <= 44; i++) push('l2', `Work item ${i}`);
    for (let i = 1; i <= 40; i++) push('l3', `Misc item ${i}`);
    const due = (list, index, date) => { rows[list][index].dueDateTime = { dateTime: `${date}T00:00:00.0000000`, timeZone: 'UTC' }; };
    for (const index of [10, 11, 12]) due('l2', index, '2026-09-01');
    for (const index of [20, 21]) due('l2', index, '2026-09-30');
    for (const [list, index] of [['l1', 5], ['l1', 6], ['l3', 7], ['l3', 8]]) rows[list][index].importance = 'high';
    let failRead = false;
    const build = (phrase) => createFrostReadOnly({
      accounts: { list: async () => [account],
        withAccount: async (_id, _cap, fn) => fn({ ...account, accessToken: 'fixture' }) },
      settings: () => ({ siteTimeZone: 'Europe/Amsterdam' }),
      now: () => new Date('2026-09-30T12:00:00Z'),
      phrase: phrase || (async value => value),
      logger: { warn() {} },
      fetchImpl: async target => {
        const url = new URL(target);
        if (failRead) return new Response('{}', { status: 500 });
        if (url.pathname.endsWith('/calendars')) return new Response(JSON.stringify({ value: [{ id: 'c' }] }));
        if (url.pathname.endsWith('/calendarView') || url.pathname.endsWith('/messages')) {
          return new Response(JSON.stringify({ value: [] }));
        }
        if (url.pathname.endsWith('/todo/lists')) {
          return new Response(JSON.stringify({ value: [{ id: 'l1', displayName: 'Boodschappen' },
            { id: 'l2', displayName: 'Work' }, { id: 'l3', displayName: 'Tasks' }] }));
        }
        const match = /\/todo\/lists\/(l\d)\/tasks$/.exec(url.pathname);
        if (match) return new Response(JSON.stringify({ value: rows[match[1]] }));
        throw new Error('unexpected URL');
      },
    });
    const todo = build();
    const taskLines = text => text.split('\n').filter(line => line.startsWith('- '));
    const ask = (text, language = 'en', extra = {}) => todo(classifyTurn(text), text, { language, ...extra });

    const en = (await ask("What's on my to do list?")).text;
    assert.match(en, /^You have 124 open tasks \(3 overdue, 2 due today, 4 flagged\)\./);
    assert.deepEqual(taskLines(en).slice(0, 5).map(line => line.replace(/ \(.*$/, '')),
      ['- Work item 11', '- Work item 12', '- Work item 13', '- Work item 21', '- Work item 22']);
    assert.equal(taskLines(en).length, 5);
    assert.ok(en.endsWith(OFFER_EN));
    const nl = (await ask('Wat staat er op mijn to do lijst?', 'nl')).text;
    assert.match(nl, /^Je hebt 124 open taken \(3 te laat, 2 vandaag, 4 belangrijk\)\./);
    assert.equal(taskLines(nl).length, 5);
    assert.ok(nl.endsWith(OFFER_NL));
    assert.match(taskLines(en)[0], /\(Work, due 2026-09-01\)/);

    for (const [text, language, group] of [['Show all my tasks', 'en', 'Work (44):'], ['Toon alle taken', 'nl', 'Work (44):'],
      ['Show the full list of my to do list', 'en', 'Boodschappen (40):']]) {
      const all = (await ask(text, language)).text;
      assert.equal(taskLines(all).length, 124, text);
      assert.ok(all.includes(group), text);
      assert.ok(all.includes('Misc item 40') && all.includes('Buy item 40'), text);
      assert.ok(!all.includes('Done already'), text);
    }

    const shopping = (await ask("What's on my boodschappen list?")).text;
    assert.match(shopping, /^You have 40 open tasks/);
    assert.equal(taskLines(shopping).length, 40);
    assert.ok(!shopping.includes('Work item'));
    const winkel = (await ask('Wat staat er op mijn boodschappenlijst?', 'nl')).text;
    assert.match(winkel, /^Je hebt 40 open taken/);
    assert.equal(taskLines(winkel).length, 40);
    const missing = (await ask("What's on my garden list?")).text;
    assert.match(missing, /could not find a list called garden/);
    assert.match(missing, /Boodschappen; Work; Tasks/);
    assert.match((await ask('Wat staat er op mijn tuin lijst?', 'nl')).text, /Ik vind geen lijst met de naam tuin/);

    for (const [text, language, headline] of [["What's on my to do list?", 'en', /^You have 124 open tasks/],
      ['Wat staat er op mijn to do lijst?', 'nl', /^Je hebt 124 open taken/]]) {
      const voice = (await ask(text, language, { voice: true })).text;
      assert.match(voice, headline);
      assert.equal(taskLines(voice).length, 3);
    }
    for (const [text, language, headline] of [['Summarise my day', 'en', /You have 124 open tasks/],
      ['Vat mijn dag samen', 'nl', /Je hebt 124 open taken/]]) {
      const day = (await ask(text, language)).text;
      assert.match(day, headline);
      assert.equal(taskLines(day).length, 3);
      assert.ok(!day.includes(OFFER_EN) && !day.includes(OFFER_NL));
    }

    failRead = true;
    for (const [text, language] of [["What's on my to do list?", 'en'], ['Show all my tasks', 'en'],
      ['Wat staat er op mijn to do lijst?', 'nl']]) {
      const failed = (await ask(text, language)).text;
      assert.match(failed, /cannot check the To Do list|kan je To Do-lijst niet controleren|kan .*niet controleren/i, text);
      assert.doesNotMatch(failed, /no open tasks|geen open taken|You have 0/i, text);
    }
    failRead = false;

    const offered = [{ role: 'assistant', content: `You have 124 open tasks.\n${OFFER_EN}` }];
    const offeredNl = [{ role: 'assistant', content: `Je hebt 124 open taken.\n${OFFER_NL}` }];
    assert.equal(followUpQuery('show all', offered, normalize), 'show all my tasks');
    assert.equal(followUpQuery('Hele lijst', offeredNl, normalize), 'toon alle taken');
    assert.equal(followUpQuery('Work', offered, normalize), "what's on my work list");
    assert.equal(followUpQuery('thanks', offered, normalize), null);
    assert.equal(followUpQuery('show all', [{ role: 'assistant', content: 'Hello.' }], normalize), null);
    assert.equal(classifyTurn("What's on my playlist?").reason, 'chat');
    assert.equal(classifyTurn("What's on my shopping list?").reason, 'todo-read');
    assert.equal(classifyTurn('Add milk to my shopping list').reason !== 'todo-read', true);
  }
  console.log('turn-router: PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
