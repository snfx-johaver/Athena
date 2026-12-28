(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FrostWakeProfiles = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PERIODS = ['any', 'morning', 'afternoon', 'evening', 'night'];
  const TOKENS = ['name', 'assistant', 'timeOfDay', 'issueCount', 'repositories', 'hours'];
  const MODEL_ID = /^(?:builtin|[a-f0-9-]{36}\.onnx)$/;
  const FULL_WAKE_MAX_ITEMS = 5;
  const FULL_WAKE_MAX_WORDS = 75;
  const SHORT_WAKE_MAX_WORDS = 25;
  let loading = null;

  function load() {
    if (!loading) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      loading = fetch('/api/instance/voice/config', {
        credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      })
      .then(async response => {
        if (!response.ok) throw new Error(`Wake settings could not be loaded (${response.status})`);
        const data = await response.json();
        const config = normalize(data.config);
        if (config.modelId !== 'builtin' && (!data.model
          || data.model.id !== config.modelId || data.model.url !== `/uploads/wake/${config.modelId}`)) {
          throw new Error('Configured wake model is unavailable');
        }
        return { config, model: data.model || null };
      }).catch(error => { loading = null; throw error; }).finally(() => clearTimeout(timer));
    }
    return loading;
  }

  function defaults() {
    return {
      modelId: 'builtin', modelPhrase: 'Frost', modelProfileId: 'welcome',
      github: { enabled: false, repositories: [], hours: 24 },
      communication: { calendar: true, mail: true, openLoops: true },
      profiles: [
        {
          id: 'welcome', title: 'Everyday welcome', phrases: ['Hey {assistant}', '{assistant}'],
          responses: [
            { text: 'Good morning, {name}. What shall we make happen today?', period: 'morning', condition: 'always' },
            { text: 'Morning, {name}! Ready when you are.', period: 'morning', condition: 'always' },
            { text: 'Good afternoon, {name}. What can I help you with?', period: 'afternoon', condition: 'always' },
            { text: 'Hello, {name}. How is your afternoon going?', period: 'afternoon', condition: 'always' },
            { text: 'Good evening, {name}. What is on your mind?', period: 'evening', condition: 'always' },
            { text: 'Evening, {name}. Let us wrap up something good.', period: 'evening', condition: 'always' },
            { text: 'Hello, night owl. What can I help you with, {name}?', period: 'night', condition: 'always' },
            { text: 'Still here, {name}. What do you need?', period: 'night', condition: 'always' },
            { text: 'Hello, {name}. New open GitHub issues in the last {hours} hours: {issueCount}. Repositories: {repositories}.', period: 'any', condition: 'github-issues' },
          ],
        },
        {
          id: 'briefing', title: 'What is new?', phrases: ['Hey {assistant} what is new', '{assistant} status'],
          responses: [
            { text: 'New open GitHub issues in the last {hours} hours: {issueCount}. Repositories: {repositories}.', period: 'any', condition: 'github-issues' },
            { text: 'Hello, {name}. What would you like to check?', period: 'any', condition: 'always' },
          ],
        },
        {
          id: 'ready', title: 'A quick hello', phrases: ['Hello {assistant}', 'Are you there {assistant}'],
          responses: [
            { text: 'I am here, {name}. What do you need?', period: 'any', condition: 'always' },
            { text: 'Ready when you are, {name}.', period: 'any', condition: 'always' },
          ],
        },
      ],
    };
  }

  function invalid(message) {
    const error = new Error(message);
    error.status = 400;
    throw error;
  }

  function text(value, limit, label) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > limit
      || /[\u0000-\u001f\u007f]/.test(value)) invalid(`${label} must contain 1-${limit} characters`);
    return value.trim();
  }

  function speech(value) {
    return String(value).normalize('NFKC').toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
  }

  function repositoryName(value) {
    let name = text(value, 240, 'Repository');
    if (/^https:\/\/github\.com\//i.test(name)) {
      name = name.replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '').replace(/\.git$/i, '');
    }
    if (name.length > 200 || !/^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9_.-]+$/.test(name)) {
      invalid('Use owner/repository or a GitHub repository URL');
    }
    return name;
  }

  function normalize(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Wake settings must be an object');
    if (typeof value.modelId !== 'string' || !MODEL_ID.test(value.modelId)) invalid('Select a stored wake model');
    const modelPhrase = value.modelId === 'builtin' ? 'Frost' : text(value.modelPhrase, 80, 'Model wake phrase');
    if (!Array.isArray(value.profiles) || value.profiles.length > 12) invalid('Use at most 12 wake cards');
    const ids = new Set(), phrases = new Set();
    const profiles = value.profiles.map(profile => {
      if (!profile || typeof profile !== 'object') invalid('Wake card is invalid');
      const id = text(profile.id, 64, 'Wake card id');
      if (!/^[a-zA-Z0-9_-]+$/.test(id) || ids.has(id)) invalid('Wake card ids must be unique');
      ids.add(id);
      if (!Array.isArray(profile.phrases) || profile.phrases.length > 8) invalid('Use at most 8 phrases per card');
      if (!Array.isArray(profile.responses) || profile.responses.length > 12) invalid('Use at most 12 replies per card');
      return {
        id, title: text(profile.title, 80, 'Wake card title'),
        phrases: profile.phrases.map(phrase => {
          const clean = text(phrase, 100, 'Wake phrase');
          if (/\{(?!assistant\})[^}]*\}/.test(clean)) invalid('Wake phrases support only {assistant}');
          const key = speech(clean);
          if (!key || phrases.has(key)) invalid('Wake phrases must be distinct');
          phrases.add(key);
          return clean;
        }),
        responses: profile.responses.map(response => {
          if (!response || !PERIODS.includes(response.period)
            || !['always', 'github-issues'].includes(response.condition)) invalid('Reply condition is invalid');
          const template = text(response.text, 360, 'Reply');
          for (const token of template.matchAll(/\{([^{}]+)\}/g)) {
            if (!TOKENS.includes(token[1])) invalid(`Unknown reply token: ${token[1]}`);
            if (['issueCount', 'repositories'].includes(token[1]) && response.condition !== 'github-issues') {
              invalid('GitHub tokens require the New GitHub issues condition');
            }
          }
          return { text: template, period: response.period, condition: response.condition };
        }),
      };
    });
    const modelProfileId = typeof value.modelProfileId === 'string' ? value.modelProfileId : '';
    if (modelProfileId && !ids.has(modelProfileId)) invalid('Select an existing model reply card');
    const github = value.github;
    if (!github || typeof github.enabled !== 'boolean'
      || !Array.isArray(github.repositories) || github.repositories.length > 5
      || !Number.isInteger(github.hours) || github.hours < 1 || github.hours > 168) invalid('GitHub briefing settings are invalid');
    const seenRepositories = new Set();
    const repositories = github.repositories.map(repositoryName).filter(name => {
      const key = name.toLowerCase();
      if (seenRepositories.has(key)) return false;
      seenRepositories.add(key);
      return true;
    });
    const communication = value.communication === undefined
      ? defaults().communication : value.communication;
    if (!communication || typeof communication !== 'object' || Array.isArray(communication)
      || ['calendar', 'mail', 'openLoops'].some(key => typeof communication[key] !== 'boolean')) {
      invalid('Communication briefing settings are invalid');
    }
    return { modelId: value.modelId, modelPhrase, modelProfileId, profiles,
      github: { enabled: github.enabled, repositories, hours: github.hours },
      communication: { calendar: communication.calendar, mail: communication.mail, openLoops: communication.openLoops } };
  }

  function period(hour) {
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) invalid('Hour must be between 0 and 23');
    return hour >= 5 && hour < 12 ? 'morning' : hour < 17 && hour >= 12 ? 'afternoon'
      : hour >= 17 && hour < 22 ? 'evening' : 'night';
  }

  function matchProfile(transcript, profiles, assistant) {
    const heard = speech(transcript);
    let best = null;
    for (const profile of profiles) {
      for (const template of profile.phrases) {
        const phrase = speech(template.replace(/\{assistant\}/g, () => assistant));
        if (phrase && (heard === phrase || heard.startsWith(phrase + ' '))
          && (!best || phrase.length > best.length)) best = { profileId: profile.id, phrase: template, length: phrase.length };
      }
    }
    return best ? { matched: true, profileId: best.profileId, phrase: best.phrase } : null;
  }

  function selectResponse(profile, hour, context = {}, random = Math.random) {
    const currentPeriod = period(hour);
    const eligible = profile.responses.filter(response =>
      (response.period === 'any' || response.period === currentPeriod)
      && (response.condition === 'always' || (context.github?.available === true && context.github.issueCount > 0)));
    if (!eligible.length) return null;
    const priority = response => (response.condition === 'github-issues' ? 2 : 0) + (response.period === currentPeriod ? 1 : 0);
    const score = Math.max(...eligible.map(priority));
    const choices = eligible.filter(response => priority(response) === score);
    return choices[Math.min(choices.length - 1, Math.max(0, Math.floor(random() * choices.length)))];
  }

  function render(template, values) {
    return template.replace(/\{([^{}]+)\}/g, (match, key) =>
      Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match);
  }

  const WAKE_TIME_ZONE = 'Europe/Amsterdam';
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];

  function wakeDateParts(date) {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: WAKE_TIME_ZONE,
      year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'long',
      hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
    return Object.fromEntries(parts.map(part => [part.type, part.value]));
  }

  function wakeHour(now = Date.now()) {
    return Number(wakeDateParts(new Date(now)).hour);
  }

  function formatWakeDateTime(value, now = Date.now()) {
    if (typeof value !== 'string') return '';
    const allDay = /^\d{4}-\d{2}-\d{2}$/.test(value);
    if (!allDay && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return '';
    const date = new Date(allDay ? value + 'T12:00:00Z' : value);
    if (!Number.isFinite(date.getTime())) return '';
    const target = wakeDateParts(date), current = wakeDateParts(new Date(now));
    const day = parts => Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
    const difference = Math.round((day(target) - day(current)) / 86400000);
    let when = difference === 0 ? 'today' : difference === 1 ? 'tomorrow'
      : difference > 1 && difference < 7 ? `on ${target.weekday}`
        : `on ${Number(target.day)} ${MONTHS[Number(target.month) - 1]}`;
    if (allDay) return when;
    const hour = Number(target.hour), minute = Number(target.minute);
    const period = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
    const time = `${hour % 12 || 12}:${String(minute).padStart(2, '0')}`;
    if (difference === 0) return `this ${period} at ${time}`;
    return `${when} at ${time} in the ${period}`;
  }

  function wakeNumber(number) {
    const units = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
      'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
    const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
    if (number < 20) return units[number];
    if (number < 100) return tens[Math.floor(number / 10)] + (number % 10 ? '-' + units[number % 10] : '');
    if (number < 1000) return units[Math.floor(number / 100)] + ' hundred'
      + (number % 100 ? ' and ' + wakeNumber(number % 100) : '');
    if (number < 1000000) return wakeNumber(Math.floor(number / 1000)) + ' thousand'
      + (number % 1000 ? ' ' + wakeNumber(number % 1000) : '');
    return String(number);
  }

  function normalizeWakeSpeech(value, now = Date.now()) {
    if (typeof value !== 'string') return '';
    return value.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})\b/gi,
      match => formatWakeDateTime(match, now) || match)
      .replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?\s+0?(\d{1,2})\s*[-–]\s*(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?\s+0?(\d{1,2})\b/gi,
        (_match, first, start, last, end) => {
          const month = name => MONTHS.find(item => item.slice(0, 3).toLowerCase() === name.toLowerCase());
          return first.toLowerCase() === last.toLowerCase()
            ? `${Number(start)} to ${Number(end)} ${month(last)}`
            : `${Number(start)} ${month(first)} to ${Number(end)} ${month(last)}`;
        })
      .replace(/(?<![T\d:])\b(?:0\d|1[3-9]|2[0-3]):[0-5]\d\b(?!\s+in the (?:morning|afternoon|evening))/g, match => {
        const [hour, minute] = match.split(':').map(Number);
        return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'in the morning' : hour < 17 ? 'in the afternoon' : 'in the evening'}`;
      })
      .replace(/\b(\d+)(?=\s+(?:(?:new|unread|open|recent)\s+)?(?:emails?|tasks?)\b)/gi,
        match => wakeNumber(Number(match)))
      .replace(/\bDr\.(?=\s)/g, 'Doctor')
      .replace(/\bMr\.(?=\s)/g, 'Mister')
      .replace(/\bMrs\.(?=\s)/g, 'Missus')
      .replace(/\s+/g, ' ').trim();
  }

  function composeHumanWakeBrief(name, items, now = Date.now()) {
    const hour = wakeHour(now);
    const greeting = hour >= 5 && hour < 12 ? 'Good morning' : hour >= 12 && hour < 17
      ? 'Good afternoon' : 'Good evening';
    const intro = `${greeting}${name ? ', ' + String(name).trim() : ''}.`;
    const question = 'What would you like to focus on?';
    const selected = [];
    let words = `${intro} ${question}`.split(/\s+/).length;
    for (const item of items) {
      const clean = normalizeWakeSpeech(item, now);
      const count = clean ? clean.split(/\s+/).length : 0;
      if (count && words + count <= 38) {
        selected.push(clean);
        words += count;
      }
    }
    return { text: normalizeWakeSpeech([intro, ...selected, question].join(' '), now), itemCount: selected.length };
  }

  function nexusBriefText(board, now = Date.now()) {
    if (!board || board.slug !== 'openclaw-nexus-presentation-daily-brief'
      || board.agent_key !== 'nexus' || board.visibility !== 'private') return 'NEXUS daily brief unavailable.';
    const executive = board.metadata?.executive;
    const headline = typeof executive?.headline === 'string' ? executive.headline.trim().replace(/\s+/g, ' ') : '';
    if (!headline) return 'NEXUS daily brief unavailable.';
    const observed = Date.parse(executive.as_of), expires = Date.parse(executive.stale_after);
    const valid = Number.isFinite(observed) && observed <= now && Number.isFinite(expires) && expires > observed;
    const freshness = !valid ? 'Freshness unavailable.' : expires <= now ? 'This brief is stale.' : '';
    return ['NEXUS daily brief:', headline.slice(0, 300), freshness].filter(Boolean).join(' ');
  }

  function compactWakeSpeech(mode, ...parts) {
    const maxWords = mode === 'briefing' ? FULL_WAKE_MAX_WORDS : SHORT_WAKE_MAX_WORDS;
    const sources = parts.filter(part => typeof part === 'string').map(part => part.split(/(?<=[.!?])\s+|\s*;\s*/)
      .map(sentence => sentence.replace(/\s+/g, ' ').trim())
      .filter(Boolean));
    const positions = sources.map(() => 0);
    const maxItems = mode === 'briefing' ? FULL_WAKE_MAX_ITEMS : 1;
    const chosen = [];
    const seen = new Set();
    let words = 0, sourceIndex = 0, idleSources = 0;
    while (chosen.length < maxItems && idleSources < sources.length) {
      const source = sources[sourceIndex];
      const sentence = source[positions[sourceIndex]++];
      sourceIndex = (sourceIndex + 1) % sources.length;
      if (!sentence) {
        idleSources++;
        continue;
      }
      idleSources = 0;
      const normalized = sentence.toLocaleLowerCase();
      if (seen.has(normalized)) continue;
      const count = sentence.split(/\s+/).length;
      if (words + count > maxWords) continue;
      seen.add(normalized);
      chosen.push(sentence);
      words += count;
    }
    return chosen.join(' ').slice(0, 500);
  }

  function assembleWakeBrief(greeting, githubItems, communicationItems) {
    const intro = String(greeting || '').replace(/\s+/g, ' ').trim().split(/\s+/)
      .slice(0, FULL_WAKE_MAX_WORDS).join(' ').slice(0, 500);
    const sources = [communicationItems, githubItems];
    const positions = [0, 0];
    const chosen = [];
    const seen = new Set();
    let words = intro ? intro.split(/\s+/).length : 0;
    let length = intro.length, sourceIndex = 0, idle = 0;
    while (chosen.length < FULL_WAKE_MAX_ITEMS && idle < sources.length) {
      const item = sources[sourceIndex][positions[sourceIndex]++];
      sourceIndex = (sourceIndex + 1) % sources.length;
      if (item === undefined) { idle++; continue; }
      idle = 0;
      const text = item.replace(/\s+/g, ' ').trim();
      const normalized = text.toLocaleLowerCase();
      const count = text ? text.split(/\s+/).length : 0;
      if (!text || seen.has(normalized) || words + count > FULL_WAKE_MAX_WORDS
          || length + (length ? 1 : 0) + text.length > 500) continue;
      chosen.push(text);
      seen.add(normalized);
      words += count;
      length += (length ? 1 : 0) + text.length;
    }
    return { text: [intro, ...chosen].filter(Boolean).join(' '), itemCount: chosen.length };
  }

  function invitation(config, mode, assistant) {
    if (mode === 'off') return '';
    if (mode === 'wake-word-model') return config.modelId === 'builtin' ? 'Hey Frost' : config.modelPhrase;
    const phrase = config.profiles.find(profile => profile.phrases.length)?.phrases[0];
    return phrase ? phrase.replace(/\{assistant\}/g, () => assistant) : '';
  }

  return { PERIODS, TOKENS, FULL_WAKE_MAX_ITEMS, FULL_WAKE_MAX_WORDS, SHORT_WAKE_MAX_WORDS,
    defaults, normalize, repositoryName, period, matchProfile, selectResponse, render, nexusBriefText,
    compactWakeSpeech, assembleWakeBrief, wakeHour, formatWakeDateTime, normalizeWakeSpeech,
    composeHumanWakeBrief, invitation, load };
}));
