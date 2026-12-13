(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNFXAcknowledgements = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';

  // Edit these local phrases without changing task routing or execution.
  const phrases = {
    en: {
      ack: {
        generic: ['On it.', 'Consider it in hand.', 'Right away.', 'Leave it with me.',
          "I'll see to it.", 'Working on it now.', 'Very good, on it.', 'Give me a moment.',
          'In hand, sir.', 'Underway.', 'On it, {name}.'],
        handoff: ["I'll continue in the background.", 'This is moving to background work.',
          "I'll report back when it's done.", "I'll come back on that."],
        browser: ['Opening the browser.', 'Pulling that up.', 'Opening it now.', "I'll open that.",
          'Starting the browser.', 'Bringing that up.'],
        browserWork: ['Working in the browser.', 'On the browser task.', 'Handling the browser task.',
          'Browser work underway.', 'I will use the browser.', 'Taking care of the browser.'],
      },
      complete: {
        browser: ['Done. The browser is open.', 'The browser is open.', 'The browser has opened.',
          'Browser opened.', 'The browser is ready.'],
        generic: ['Done. Details are in Activity.', 'Finished. Details are in Activity.', 'Complete. See Activity for details.',
          'Finished. The result is in Activity.', 'Done. The result is in Activity.'],
        noResult: ['Completed. No result was returned.', 'Finished. No result was returned.',
          'Complete. No result was returned.', 'Task completed without a result.', 'Task finished without a result.'],
      },
      failed: {
        browser: ['Browser request returned an error.', 'Browser request encountered an error.',
          'Browser request ended with an error.', 'There was a browser request error.', 'The browser request reported an error.'],
        generic: ['Task failed. Details are in Activity.', 'Task failed. See Activity for details.',
          'The task failed. Details are in Activity.', 'The task failed. See Activity.', 'Task failed. Check Activity.'],
      },
      uncertain: { browser: ['Browser timed out. Outcome unconfirmed.', 'Browser outcome unconfirmed. Check the browser.',
        'Browser timed out. Check the browser.', 'Browser outcome remains unconfirmed.', 'Browser timeout. Check its outcome.'],
      browserInterrupted: ['Browser interrupted. Outcome unconfirmed.', 'Browser outcome unconfirmed. Check the browser.',
        'Browser interrupted. Check the browser.', 'Browser outcome remains unconfirmed.', 'Browser interrupted. Check its outcome.'] },
      cancelled: { generic: ['The task was cancelled.', 'Task cancelled.', 'The task is cancelled.',
        'The task has been cancelled.', 'Cancellation confirmed.'] },
    },
    nl: {
      ack: {
        generic: ['Komt eraan.', 'Ik pak het op.', 'Laat maar aan mij over.',
          'Ben ermee bezig.', 'Moment, {name}.', 'Wordt geregeld.', 'Ik ga ermee aan de slag.'],
        handoff: ['Ik werk verder op de achtergrond.', 'Dit loopt verder op de achtergrond.',
          'Ik laat het je weten.', 'Ik kom erop terug.'],
        browser: ['Ik open de browser.', 'Ik open het nu.', 'Ik haal het erbij.',
          'De browser wordt geopend.', 'Ik start de browser.', 'Ik pak het erbij.'],
        browserWork: ['Ik werk in de browser.', 'Ik pak de browsertaak op.', 'Ik werk aan de browsertaak.',
          'De browsertaak loopt.', 'Ik gebruik de browser.', 'Ik regel de browsertaak.'],
      },
      complete: {
        browser: ['Klaar. De browser is open.', 'De browser is open.', 'De browser is geopend.',
          'Browser geopend.', 'De browser staat klaar.'],
        generic: ['Klaar. Details staan in Activity.', 'Afgerond. Details staan in Activity.',
          'Klaar. Het resultaat staat in Activity.', 'Afgerond. Zie Activity voor details.', 'Gereed. Zie Activity.'],
        noResult: ['Afgerond. Er is geen resultaat teruggegeven.', 'Klaar. Er is geen resultaat teruggegeven.',
          'Afgerond zonder teruggegeven resultaat.', 'De taak gaf geen resultaat terug.', 'Klaar zonder teruggegeven resultaat.'],
      },
      failed: {
        browser: ['De browseraanvraag gaf een fout.', 'De browseraanvraag meldde een fout.',
          'Er was een browseraanvraagfout.', 'De browseraanvraag eindigde met een fout.', 'De browseraanvraag rapporteerde een fout.'],
        generic: ['Taak mislukt. Details staan in Activity.', 'Taak mislukt. Zie Activity.',
          'De taak mislukte. Zie Activity.', 'Taak mislukt. Bekijk Activity.', 'Mislukt. Details staan in Activity.'],
      },
      uncertain: { browser: ['Browserverzoek verlopen. Uitkomst onbevestigd.', 'Browseruitkomst onbevestigd. Controleer de browser.',
        'Browserverzoek verlopen. Controleer de browser.', 'Browseruitkomst blijft onbevestigd.', 'Browserverzoek verlopen. Controleer de uitkomst.'],
      browserInterrupted: ['Browser onderbroken. Uitkomst onbevestigd.', 'Browseruitkomst onbevestigd. Controleer de browser.',
        'Browser onderbroken. Controleer de browser.', 'Browseruitkomst blijft onbevestigd.', 'Browser onderbroken. Controleer de uitkomst.'] },
      cancelled: { generic: ['De taak is geannuleerd.', 'Taak geannuleerd.', 'De taak werd geannuleerd.',
        'De taak is afgebroken.', 'Annulering bevestigd.'] },
    },
  };

  const markers = {
    en: new Set(['the', 'a', 'an', 'my', 'me', 'please', 'can', 'could', 'would', 'you', 'your',
      'check', 'find', 'look', 'show', 'start', 'search', 'browse', 'need', 'want', 'fetch', 'run', 'tell',
      'what', 'about', 'research', 'with', 'for', 'in', 'on', 'and', 'is', 'it']),
    nl: new Set(['de', 'het', 'een', 'mijn', 'mij', 'me', 'alsjeblieft', 'kun', 'kunt', 'kan', 'je',
      'jij', 'jouw', 'controleer', 'zoek', 'kijk', 'toon', 'start', 'onderzoek', 'met', 'voor', 'naar',
      'en', 'in', 'is', 'dit', 'dat', 'even', 'maak', 'openen', 'op', 'bekijk', 'laat', 'zien', 'haal',
      'wil', 'graag', 'zoeken', 'wat']),
  };
  const history = { ack: [], complete: [], failed: [], uncertain: [], cancelled: [] };
  const addressHistory = [];
  const cursors = new Map();

  function language(request, fallback = 'en') {
    const words = String(request || '').toLocaleLowerCase().match(/[\p{L}]+/gu) || [];
    let english = 0, dutch = 0;
    for (const word of words) {
      if (markers.en.has(word)) english++;
      if (markers.nl.has(word)) dutch++;
    }
    return dutch > english ? 'nl' : english > dutch ? 'en' : fallback === 'nl' ? 'nl' : 'en';
  }

  function select({ request, language: explicitLanguage, fallbackLanguage, kind, phase = 'ack', name } = {}) {
    if (!history[phase]) throw new Error('Unsupported acknowledgement phase');
    const lang = ['en', 'nl'].includes(explicitLanguage) ? explicitLanguage : language(request, fallbackLanguage);
    const group = phrases[lang][phase];
    const choices = group[kind] || group.generic;
    if (!choices?.length) throw new Error('No acknowledgement phrases configured');
    const firstName = typeof name === 'string' ? name.trim().split(/\s+/)[0] : '';
    const usableName = firstName && firstName !== 'Operator' && /^[\p{L}\p{M}'-]{1,40}$/u.test(firstName);
    const previous = history[phase];
    const available = choices.filter(template => {
      if (template.includes('{name}') && !usableName) return false;
      const text = template.replace('{name}', firstName);
      if (text.includes('!') || /\b(?:sure|absolutely|great question|happy to help)\b/i.test(text)
          || text.trim().split(/\s+/).length > 6) return false;
      if (previous.slice(-3).some(entry => entry.text === text)) return false;
      const hasName = template.includes('{name}');
      const hasSir = /\bsir\b/i.test(template);
      if (hasName && hasSir) return false;
      const type = hasName ? 'name' : hasSir ? 'sir' : '';
      return !type || (!addressHistory.slice(-4).includes(type)
        && !previous.slice(-4).some(entry => entry.type === type));
    });
    if (!available.length) throw new Error('No eligible acknowledgement phrase remains');
    const key = `${lang}:${phase}:${kind || 'generic'}`;
    const cursor = cursors.get(key) || 0;
    const template = available[cursor % available.length];
    cursors.set(key, cursor + 1);
    const text = template.replace('{name}', firstName);
    const type = template.includes('{name}') ? 'name' : /\bsir\b/i.test(template) ? 'sir' : '';
    previous.push({ text, type });
    if (previous.length > 4) previous.shift();
    addressHistory.push(type);
    if (addressHistory.length > 4) addressHistory.shift();
    return text;
  }

  return { select, language };
}));
