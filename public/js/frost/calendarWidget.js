import { assistantText } from './identity.js?v=4';
import { widgetIconButton } from './widgetIcons.js?v=7';
import { enhanceFrostDialog } from './dialogWindow.js?v=4';
import './calendarConfig.js?v=5';

const editorCopy = {
  en: {
    choose: 'Select an event from a connected account first.',
    writable: 'Load and choose a writable connected calendar in Settings.',
    unavailable: 'The selected event could not be loaded. Refresh before editing.',
    readonly: 'This event is read-only. Its provider does not allow a verified change.',
    failed: 'The calendar editor could not be loaded.',
    conversationMissing: 'The Frost conversation could not be opened. Refresh and try again.',
    turnMissing: 'Calendar approval context is unavailable. Refresh and try again.',
    languageMissing: 'Calendar approval language is unavailable. Refresh and try again.',
    contextDenied: 'Calendar approval is not available for this session. Refresh, check owner access, and try again.',
    contextUnavailable: 'Calendar approval context is unavailable. Refresh and try again; if it persists, check calendar approval settings.',
    contextInvalid: 'Calendar approval context could not be verified. Refresh and try again.',
    deleteReview: 'Review event deletion', editor: 'Event editor',
    deleteTitle: 'Delete event', createTitle: 'New event', editTitle: 'Edit event',
    close: 'Close event editor', calendar: 'Calendar', title: 'Title', allDay: 'All day',
    start: 'Start', end: 'End (exclusive for all-day events)', location: 'Location (optional)', notes: 'Notes',
    review: 'Review the account, calendar and exact event details before applying this change.',
    held: 'Calendar changes require review before they can be applied.',
    delete: 'Confirm deletion', save: 'Save event',
    inspect: 'Review Microsoft change', inspectTitle: 'Review this exact change',
    unsupported: 'Only Microsoft event creation and eligible single-event updates can be reviewed here.',
    reviewFailed: 'The change could not be reviewed. Check the fields or reload.',
    decisionUncertain: 'Approval could not be confirmed. Review again before another attempt; no change was sent.',
    heldReview: 'This change is unavailable and cannot be approved here.',
    apply: 'Confirm and apply change', applying: 'Applying the approved change…',
    applyReview: 'Confirming will apply this exact change to the calendar.',
    applied: 'The calendar change was confirmed.',
    applyUncertain: 'The calendar change could not be confirmed. Check the calendar before trying again; it was not retried.',
    updateEffects: 'An update may notify attendees and replaces the event body and any supplied location.',
    account: 'Account ID', calendarId: 'Calendar ID', eventId: 'Event ID', revision: 'Event revision',
    actionId: 'Widget action ID', operation: 'Action', create: 'Create event', update: 'Update event',
    proposed: 'Requested event', source: 'Provider event data (original, technical)',
    write: 'Exact provider request (technical)', none: 'None', yes: 'Yes', no: 'No',
    createChecking: 'Checking for conflicts and creating the event…',
    created: 'Event created.',
    updateChecking: 'Checking for conflicts and updating the event…',
    deleteApplying: 'Deleting the event…',
    updated: 'Event updated.', deleted: 'Event deleted.',
    conflictWarning: 'Warning: another event in this calendar overlaps this time.',
    conflictUnavailable: 'Warning: conflicts in this calendar could not be checked.',
    createUncertain: 'The event could not be confirmed. Check the calendar before trying again; it was not retried.',
    changeUncertain: 'The change could not be confirmed. Check the calendar before trying again; it was not retried.',
    window: { move: 'Move window. Use Alt and arrow keys.', moveHint: 'Drag to move. Use Alt and arrow keys.',
      minimize: 'Minimize window', restore: 'Restore window', resize: 'Resize window. Use arrow keys.',
      resizeHint: 'Drag or use arrow keys to resize.' },
  },
  nl: {
    choose: 'Selecteer eerst een afspraak uit een gekoppeld account.',
    writable: 'Laad en kies een bewerkbare agenda in Instellingen.',
    unavailable: 'De geselecteerde afspraak kon niet worden geladen. Vernieuw voordat je deze bewerkt.',
    readonly: 'Deze afspraak is alleen-lezen. De aanbieder staat geen gecontroleerde wijziging toe.',
    failed: 'De agenda-editor kon niet worden geladen.',
    conversationMissing: 'Het Frost-gesprek kon niet worden geopend. Vernieuw en probeer opnieuw.',
    turnMissing: 'De context voor agendagoedkeuring is niet beschikbaar. Vernieuw en probeer opnieuw.',
    languageMissing: 'De taal voor agendagoedkeuring is niet beschikbaar. Vernieuw en probeer opnieuw.',
    contextDenied: 'Agendagoedkeuring is niet beschikbaar voor deze sessie. Vernieuw, controleer de eigenaarstoegang en probeer opnieuw.',
    contextUnavailable: 'De context voor agendagoedkeuring is niet beschikbaar. Vernieuw en probeer opnieuw; controleer anders de instellingen voor agendagoedkeuring.',
    contextInvalid: 'De context voor agendagoedkeuring kon niet worden gecontroleerd. Vernieuw en probeer opnieuw.',
    deleteReview: 'Verwijdering van afspraak bekijken', editor: 'Afspraak bewerken',
    deleteTitle: 'Afspraak verwijderen', createTitle: 'Nieuwe afspraak', editTitle: 'Afspraak bewerken',
    close: 'Agenda-editor sluiten', calendar: 'Agenda', title: 'Titel', allDay: 'Hele dag',
    start: 'Begin', end: 'Einde (exclusief bij afspraken voor de hele dag)', location: 'Locatie (optioneel)', notes: 'Notities',
    review: 'Controleer het account, de agenda en de volledige afspraak voordat je deze wijzigt.',
    held: 'Agendawijzigingen moeten worden gecontroleerd voordat ze worden uitgevoerd.',
    delete: 'Verwijdering bevestigen', save: 'Afspraak opslaan',
    inspect: 'Microsoft-wijziging bekijken', inspectTitle: 'Deze exacte wijziging bekijken',
    unsupported: 'Hier kunnen alleen nieuwe Microsoft-afspraken en geschikte losse afspraken worden beoordeeld.',
    reviewFailed: 'De wijziging kon niet worden beoordeeld. Controleer de velden of laad opnieuw.',
    decisionUncertain: 'Goedkeuring kon niet worden bevestigd. Beoordeel opnieuw voordat je het weer probeert; er is niets gewijzigd.',
    heldReview: 'Deze wijziging is niet beschikbaar en kan hier niet worden goedgekeurd.',
    apply: 'Wijziging bevestigen en uitvoeren', applying: 'Goedgekeurde wijziging uitvoeren…',
    applyReview: 'Na bevestiging wordt deze exacte wijziging in de agenda uitgevoerd.',
    applied: 'De agendawijziging is bevestigd.',
    applyUncertain: 'De agendawijziging kon niet worden bevestigd. Controleer de agenda voordat je het opnieuw probeert; de wijziging is niet opnieuw uitgevoerd.',
    updateEffects: 'Een wijziging kan deelnemers informeren en vervangt de inhoud en een opgegeven locatie.',
    account: 'Account-ID', calendarId: 'Agenda-ID', eventId: 'Afspraak-ID', revision: 'Revisie van afspraak',
    actionId: 'Widgetactie-ID', operation: 'Actie', create: 'Afspraak maken', update: 'Afspraak wijzigen',
    proposed: 'Gevraagde afspraak', source: 'Gegevens van aanbieder (origineel, technisch)',
    write: 'Exact verzoek aan aanbieder (technisch)', none: 'Geen', yes: 'Ja', no: 'Nee',
    createChecking: 'Conflicten controleren en afspraak maken…',
    created: 'Afspraak gemaakt.',
    updateChecking: 'Conflicten controleren en afspraak wijzigen…',
    deleteApplying: 'Afspraak verwijderen…',
    updated: 'Afspraak gewijzigd.', deleted: 'Afspraak verwijderd.',
    conflictWarning: 'Let op: een andere afspraak in deze agenda overlapt deze tijd.',
    conflictUnavailable: 'Let op: conflicten in deze agenda konden niet worden gecontroleerd.',
    createUncertain: 'De afspraak kon niet worden bevestigd. Controleer de agenda voordat je het opnieuw probeert; de afspraak is niet opnieuw aangemaakt.',
    changeUncertain: 'De wijziging kon niet worden bevestigd. Controleer de agenda voordat je het opnieuw probeert; de wijziging is niet opnieuw uitgevoerd.',
    window: { move: 'Venster verplaatsen. Gebruik Alt en de pijltjestoetsen.',
      moveHint: 'Sleep om te verplaatsen. Gebruik Alt en de pijltjestoetsen.',
      minimize: 'Venster minimaliseren', restore: 'Venster herstellen',
      resize: 'Venster vergroten of verkleinen. Gebruik de pijltjestoetsen.',
      resizeHint: 'Sleep of gebruik de pijltjestoetsen om de grootte te wijzigen.' },
  },
};

export function calendarPresentationIntent(text) {
  const value = typeof text === 'string' ? text.replace(/"[^"]*"|`[^`]*`/g, ' ').slice(0, 10000) : '';
  return !/\b(?:do not|don't|never|niet)\b/i.test(value)
    && /\b(?:calendar|agenda|appointments?|meetings?|afspraken)\b/i.test(value)
    && /\b(?:show|open|what|when|today|tomorrow|week|month|toon|vandaag|morgen)\b/i.test(value);
}

export function calendarVoiceCommand(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (!/\b(?:calendar|agenda|kalender)\b/i.test(value)
      || /\b(?:do not|don't|never|niet)\b/i.test(value) || /["`]/.test(value)) return null;
  const view = /\bmonth(?: view)?|maand\b/i.test(value) ? 'month'
    : /\b(?:time )?grid\b/i.test(value) ? 'grid'
      : /\bcolumns?|kolommen\b/i.test(value) ? 'column'
        : /\b(?:list|agenda) view|lijst\b/i.test(value) ? 'list' : null;
  if (view && /\b(?:show|switch|use|open|toon)\b/i.test(value)) return { action: 'view', view };
  if (/^(?:please )?(?:refresh|reload|ververs) (?:the |my )?(?:calendar|agenda|kalender)[.!]?$/i.test(value)) return { action: 'refresh' };
  if (/^(?:please )?(?:show|open|go to) (?:the |my )?(?:next|previous) (?:week|month|page) (?:in (?:the |my )?)?(?:calendar|agenda)[.!]?$/i.test(value)) {
    return { action: /previous/i.test(value) ? 'previous' : 'next' };
  }
  return null;
}

export function createCalendarWidget(options = {}) {
  const doc = options.document || document, win = options.window || window;
  const fetcher = options.fetch || ((url, init) => win.snfxCsrfFetch(url, init));
  const validate = win.FrostCalendarConfig.validateCalendarConfig;
  const node = (tag, className = '', text = '') => {
    const element = doc.createElement(tag); element.className = className; element.textContent = text; return element;
  };
  const panel = node('section', 'frost-cc-panel frost-native-widget frost-calendar-widget');
  const title = node('h2', 'frost-cc-title', 'Calendar');
  const body = node('div', 'frost-calendar-content');
  const toolbar = node('div', 'frost-native-toolbar');
  const status = node('p', 'frost-native-message', 'Choose calendars using the settings cogwheel.');
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const host = node('div', 'frost-calendar-host');
  const settings = node('form', 'frost-calendar-settings');
  const settingsDialog = node('dialog', 'frost-calendar-settings-dialog');
  settingsDialog.setAttribute('aria-label', 'Calendar settings');
  const settingsStatus = node('p', 'frost-native-message');
  settingsStatus.setAttribute('role', 'status');
  settingsStatus.setAttribute('aria-live', 'polite');
  const settingsContent = node('div', 'frost-calendar-dialog-content');
  settingsContent.append(settingsStatus, settings);
  const settingsWindow = enhanceFrostDialog(settingsDialog, { title: 'Calendar settings',
    content: settingsContent, close: () => settingsDialog.close(), closeLabel: 'Close calendar settings', document: doc });
  const fields = new Map();
  let config = validate({}), calendars = [], frame = null, active = false, generation = 0, selected = null;
  let bridge = null, frameNonce = '';
  let ready = false, discoveryPending = false, calendarsLoaded = false, readsPending = 0, readFailures = [], discoveryFailures = [];
  let configurationId = 0, displayReady = false, queuedCommands = [];
  const controllers = new Set();
  const eventDialogs = new Set();
  function discoveryIssues() {
    const missing = calendarsLoaded && config.entities.some(entry => !calendars.some(
      calendar => calendar.entityId === (typeof entry === 'string' ? entry : entry.entity)));
    return [...discoveryFailures, ...(missing ? ['Some selected calendars are unavailable. Refresh to retry discovery.'] : [])];
  }
  const notice = (text, error = false) => {
    const issues = error ? [] : discoveryIssues();
    if (issues.length) { text = [text, ...issues].join(' '); error = true; }
    for (const target of [status, settingsStatus]) {
      target.textContent = text; target.dataset.state = error ? 'error' : 'ready';
    }
  };
  function post(type, payload = {}) { bridge?.postMessage({ type, ...payload }); }
  function theme() {
    if (!frame) return;
    const style = win.getComputedStyle(panel);
    post('theme', { colors: Object.fromEntries(['--accent', '--text', '--text-muted', '--border', '--card-bg',
      '--surface-control', '--font-mono', '--focus-ring'].map(key => [key, style.getPropertyValue(key).trim()])),
    dark: doc.documentElement.dataset.theme ? doc.documentElement.dataset.theme !== 'light'
      : win.matchMedia('(prefers-color-scheme: dark)').matches });
  }
  function sendConfig() {
    if (!ready || !calendarsLoaded) return;
    displayReady = false;
    post('configure', { configurationId: ++configurationId, config, calendars, language: doc.documentElement.lang || win.navigator.language || 'en',
      timeZone: win.SNFXTime?.preferences.siteTimeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      clockFormat: win.SNFXTime?.preferences.siteTimeFormat || '24' });
    theme();
  }
  const views = node('select');
  views.setAttribute('aria-label', 'Calendar layout');
  for (const [value, label] of [['list', 'Agenda'], ['column', 'Columns'], ['grid', 'Time grid'], ['month', 'Month']]) {
    const option = node('option', '', label); option.value = value; views.append(option);
  }
  function changeView(view) {
    config = validate({ ...config, view }); views.value = view;
    selected = null;
    options.onConfig?.(config); sendConfig();
  }
  views.addEventListener('change', () => changeView(views.value));
  function draft(action) {
    if (!active) return;
    if (selected && selected.conversationId !== (options.conversation?.() || '')) selected = null;
    if (config.accountIds.length) { void editEvent(action); return; }
    if (action !== 'create' && !selected) { notice('Select an event first.'); return; }
    const target = selected ? calendars.find(calendar => calendar.entityId === selected.calendarId) : null;
    const instruction = action === 'create' ? 'Prepare a new calendar event. Ask me for its calendar, title and time.'
      : `${action === 'delete' ? 'Prepare deletion of' : action === 'edit' ? 'Prepare changes to' : 'Review'} the selected calendar event.`;
    const context = selected ? ` Selected source: ${JSON.stringify({
      provider: target?.provider, agentId: target?.agentId, account: target?.account,
      calendarId: target?.id, eventId: selected.eventId,
    })}. Re-read this exact event through its authorized native calendar tool before proposing changes.` : '';
    if (options.propose?.(instruction + context
        + ` Available calendar sources: ${config.sources.join(', ')}. Use the existing authorized OpenClaw calendar tools: Microsoft Graph for Outlook, stock gog for Google. Keep native approvals. `
        + 'Clarify recurrence scope; do not claim a write without its native receipt.') !== true) {
      notice(assistantText('Clear or send your current Frost draft first.'), true); return;
    }
    notice(assistantText('Prepared in Frost. Review and send.'));
  }
  const settingsButton = node('button', 'frost-native-icon-button', '\u2699');
  settingsButton.type = 'button'; settingsButton.title = 'Calendar settings';
  settingsButton.setAttribute('aria-label', 'Calendar settings');
  settingsButton.addEventListener('click', () => {
    renderSettings(); settingsWindow.show(); settingsButton.setAttribute('aria-expanded', 'true');
  });
  settingsButton.setAttribute('aria-haspopup', 'dialog');
  settingsButton.setAttribute('aria-expanded', 'false');
  settingsDialog.addEventListener('close', () => {
    settingsButton.setAttribute('aria-expanded', 'false');
    if (active) settingsButton.focus();
  });
  toolbar.append(views,
    widgetIconButton('Refresh calendar', 'refresh', () => refresh(), doc),
    settingsButton,
    widgetIconButton('Add event', 'plus', () => draft('create'), doc),
    widgetIconButton('Edit selected event', 'calendar', () => draft('edit'), doc),
    widgetIconButton('Delete selected event', 'trash', () => draft('delete'), doc));
  const agent = node('input'); agent.maxLength = 100;
  const googleAccount = node('input'); googleAccount.maxLength = 254; googleAccount.placeholder = 'Existing default account';
  const sourceChoices = new Map();
  const accountChoice = node('select'); accountChoice.multiple = true; accountChoice.size = 3;
  field('Connected personal accounts (shared with Communication)', accountChoice);
  const accountIds = () => [...accountChoice.options].filter(option => option.selected).map(option => option.value);
  async function loadAccounts() {
    const token = generation, controller = new AbortController(); controllers.add(controller);
    try {
      const response = await fetcher('/api/communication/accounts', { cache: 'no-store', signal: controller.signal });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.accounts)) throw new Error(data.error || 'Connected accounts could not be loaded.');
      if (!active || token !== generation) return;
      accountChoice.replaceChildren();
      for (const account of data.accounts.filter(account => account.capabilities.includes('calendar'))) {
        const option = node('option', '', account.label); option.value = account.id;
        option.selected = config.accountIds.includes(account.id); accountChoice.append(option);
      }
    } catch (error) {
      if (active && token === generation) {
        console.warn('[Calendar] Account choices unavailable:', error);
        if (options.surface === 'page' || config.accountIds.length) notice(error.message, true);
      }
    } finally { controllers.delete(controller); }
  }
  for (const [key, label] of [['outlook', 'Outlook'], ['google', 'Google Calendar']]) {
    const toggle = node('input'); toggle.type = 'checkbox'; sourceChoices.set(key, toggle); field(label, toggle);
  }
  const calendarChoices = node('div', 'frost-calendar-choices');
  const advanced = node('textarea'); advanced.rows = 10; advanced.maxLength = 60000;
  advanced.setAttribute('aria-label', 'Advanced calendar options');
  function field(label, input, parent = settings) {
    const wrapper = node('label', 'frost-native-field', label); wrapper.append(input); parent.append(wrapper); return input;
  }
  field('Outlook agent', agent); field('Google account or alias', googleAccount);
  const discover = node('button', '', 'Load calendars'); discover.type = 'button';
  discover.addEventListener('click', () => {
    try { config = validate({ ...config, agentId: agent.value.trim(), accountIds: accountIds(),
      googleAccount: googleAccount.value.trim(), sources: [...sourceChoices].filter(([, input]) => input.checked).map(([key]) => key),
      entities: [] }); }
    catch (error) { notice(error.message, true); return; }
    for (const controller of controllers) controller.abort();
    generation++; readsPending = 0; readFailures = []; discoveryFailures = [];
    discoveryPending = false; calendarsLoaded = false; selected = null; calendars = [];
    options.onConfig?.(config); post('reset'); void discoverCalendars();
  });
  settings.append(discover, calendarChoices);
  const groups = [
    ['Layout', [
      ['days_to_show', 'Days', 'number'], ['start_date', 'Start date or offset', 'text'],
      ['first_day_of_week', 'Week starts', ['monday', 'sunday', 'system']],
      ['show_empty_days', 'Empty days', 'checkbox'], ['show_empty_today', 'Keep today', 'checkbox'],
      ['hide_when_empty', 'Hide empty calendar', 'checkbox'], ['empty_day_text', 'Empty day text', 'text'],
      ['split_multiday_events', 'Split multi-day events', 'checkbox'], ['refresh_interval', 'Refresh (minutes)', 'number'],
    ]],
    ['Event details', [
      ['show_location', 'Location', 'checkbox'], ['show_description', 'Description', 'checkbox'],
      ['show_end_time', 'End time', 'checkbox'], ['show_duration', 'Duration', 'checkbox'],
      ['show_countdown', 'Countdown', ['false', 'true', 'once_per_day']], ['show_progress_bar', 'Event progress', 'checkbox'],
      ['show_past_events', 'Past events', 'checkbox'], ['show_month', 'Month name', 'checkbox'],
      ['show_week_numbers', 'Week numbers', ['iso', 'simple']], ['event_type', 'Event type', ['all', 'timed', 'all_day']],
      ['filter_duplicates', 'Shared events', ['false', 'true', 'ignore_location', 'merge_locations']],
      ['title_max_lines', 'Title lines', 'number'],
      ['description_max_lines', 'Description lines', 'number'], ['past_event_opacity', 'Past opacity (%)', 'number'],
    ]],
    ['Agenda', [
      ['list.compact_days_to_show', 'Compact days', 'number'], ['list.compact_events_to_show', 'Compact events', 'number'],
      ['list.compact_events_complete_days', 'Keep whole days', 'checkbox'],
      ['list.event_order', 'Order', ['earliest_first', 'latest_first']], ['list.skip_first_events', 'Skip first events', 'number'],
    ]],
    ['Columns & time grid', [
      ['column.days_to_show', 'Column days', 'number'], ['time_grid.days_to_show', 'Grid days', 'number'],
      ['time_grid.start_time', 'First hour (HH:mm)', 'text'], ['time_grid.end_time', 'Last hour (HH:mm)', 'text'],
      ['time_grid.slot_minutes', 'Time slots (minutes)', 'number'],
      ['time_grid.show_now_line', 'Now line', 'checkbox'], ['time_grid.multiday_banners', 'Multi-day banners', 'checkbox'],
    ]],
    ['Month', [
      ['month.start', 'Starts at', ['month', 'week']], ['month.weeks', 'Weeks', 'number'],
      ['month.multiday_banners', 'Multi-day banners', 'checkbox'],
    ]],
  ];
  for (const [label, specs] of groups) {
    const group = node('details'); group.append(node('summary', '', label));
    const grid = node('div', 'frost-calendar-config-grid'); group.append(grid); settings.append(group);
    for (const [key, label, type] of specs) {
      const input = node(Array.isArray(type) ? 'select' : 'input');
      if (Array.isArray(type)) {
        input.append(node('option', '', 'Default'));
        for (const value of type) {
          const option = node('option', '', value.replace(/_/g, ' ')); option.value = value; input.append(option);
        }
      } else { input.type = type; if (type === 'number') { input.min = 0; input.max = 1440; } }
      fields.set(key, { input, type }); field(label, input, grid);
    }
  }
  const extras = node('details'); extras.append(node('summary', '', 'All options'));
  extras.append(node('p', 'frost-native-message', 'Layout overrides, filters, labels and typography.'));
  field('Calendar options (JSON)', advanced, extras);
  settings.append(extras);
  const save = node('button', '', 'Apply settings'); save.type = 'submit'; settings.append(save);
  function renderSettings(value = config, updateJson = true) {
    agent.value = value.agentId;
    googleAccount.value = value.googleAccount;
    for (const option of accountChoice.options) option.selected = value.accountIds.includes(option.value);
    for (const [key, input] of sourceChoices) input.checked = value.sources.includes(key);
    calendarChoices.replaceChildren();
    for (const calendar of calendars) {
      const existing = value.entities.find(entry => (typeof entry === 'string' ? entry : entry.entity) === calendar.entityId);
      const row = node('div', 'frost-calendar-choice');
      const toggle = node('input'); toggle.type = 'checkbox'; toggle.checked = Boolean(existing);
      toggle.dataset.calendarEntity = calendar.entityId;
      field(`${calendar.name} · ${{ google: 'Google', microsoft: 'Microsoft', outlook: 'Outlook', apple: 'Apple' }[calendar.provider] || calendar.provider}`, toggle, row);
      const label = node('input'); label.placeholder = 'Calendar name'; label.value = typeof existing?.name === 'string' ? existing.name : '';
      label.setAttribute('aria-label', `${calendar.name} name`); label.dataset.calendarName = calendar.entityId;
      const color = node('input'); color.type = 'color';
      color.value = typeof existing === 'object' && /^#[a-f0-9]{6}$/i.test(existing.color || '') ? existing.color : calendar.color || '#8ccaff';
      color.setAttribute('aria-label', `${calendar.name} color`); color.dataset.calendarColor = calendar.entityId;
      label.dataset.initialValue = label.value; color.dataset.initialValue = color.value;
      row.append(label, color); calendarChoices.append(row);
    }
    for (const [key, { input, type }] of fields) {
      const fieldValue = key.split('.').reduce((object, key) => object?.[key], value);
      if (type === 'checkbox') input.checked = fieldValue === true;
      else input.value = fieldValue === undefined || fieldValue === null ? '' : String(fieldValue);
      input.dataset.initialValue = type === 'checkbox' ? String(input.checked) : input.value;
    }
    if (updateJson) advanced.value = JSON.stringify(value, null, 2);
  }
  advanced.addEventListener('change', () => {
    try { renderSettings(validate(JSON.parse(advanced.value)), false); }
    catch (error) { notice(error.message, true); }
  });
  settings.addEventListener('submit', event => {
    event.preventDefault();
    try {
      const next = JSON.parse(advanced.value);
      next.agentId = agent.value.trim();
      next.googleAccount = googleAccount.value.trim();
      next.accountIds = accountIds();
      next.sources = [...sourceChoices].filter(([, input]) => input.checked).map(([key]) => key);
      for (const [key, { input, type }] of fields) {
        if ((type === 'checkbox' ? String(input.checked) : input.value) === input.dataset.initialValue) continue;
        const parts = key.split('.');
        const parent = parts.length === 2 ? (next[parts[0]] ||= {}) : next;
        const property = parts.at(-1);
        if (type === 'checkbox') parent[property] = input.checked;
        else if (input.value === '') delete parent[property];
        else parent[property] = type === 'number' ? Number(input.value)
          : ['filter_duplicates', 'show_countdown'].includes(key) && ['true', 'false'].includes(input.value) ? input.value === 'true' : input.value;
      }
      const entityId = entry => typeof entry === 'string' ? entry : entry.entity;
      const toggles = [...calendarChoices.querySelectorAll('[data-calendar-entity]')];
      const checked = new Set(toggles.filter(input => input.checked).map(input => input.dataset.calendarEntity));
      const known = new Set(toggles.map(input => input.dataset.calendarEntity));
      const entities = (next.entities || []).filter(entry => !known.has(entityId(entry)) || checked.has(entityId(entry)));
      for (const id of checked) if (!entities.some(entry => entityId(entry) === id)) entities.push({ entity: id });
      next.entities = entities.map(entry => {
        const id = entityId(entry);
        const label = calendarChoices.querySelector(`[data-calendar-name="${id}"]`);
        const color = calendarChoices.querySelector(`[data-calendar-color="${id}"]`);
        if (!label || !color || label.value === label.dataset.initialValue && color.value === color.dataset.initialValue) return entry;
        return { ...(typeof entry === 'object' ? entry : { entity: id }),
          ...(label.value !== label.dataset.initialValue ? { name: label.value.trim() } : {}),
          ...(color.value !== color.dataset.initialValue ? { color: color.value } : {}) };
      });
      if (next.agentId !== config.agentId || next.googleAgentId !== config.googleAgentId
          || next.googleAccount !== config.googleAccount || JSON.stringify(next.sources) !== JSON.stringify(config.sources)
          || JSON.stringify(next.accountIds) !== JSON.stringify(config.accountIds)) {
        throw new Error('Load calendars after changing connections.');
      }
      config = validate(next); views.value = config.view; selected = null;
      options.onConfig?.(config); settingsDialog.close(); sendConfig();
      notice(config.entities.length ? 'Calendar settings updated.' : 'Choose at least one calendar.');
    } catch (error) { notice(error.message, true); }
  });
  body.append(toolbar, status, host);
  panel.append(title, body, settingsDialog);
  async function request(input, { direct = false, deadlineMs = null } = {}) {
    const token = generation, controller = new AbortController(); controllers.add(controller);
    let rejectDeadline;
    const deadline = deadlineMs === null ? null : new Promise((_, reject) => { rejectDeadline = reject; });
    const timer = setTimeout(() => {
      controller.abort();
      rejectDeadline?.(new Error('Calendar read timed out.'));
    }, deadlineMs ?? 30000);
    try {
      const read = async () => {
        const endpoint = input.accountId ? options.surface === 'page' || direct ? '/api/communication/calendar' : '/api/frost/communication/calendar'
          : options.endpoint || '/api/frost/calendar';
        const response = await fetcher(endpoint, { method: 'POST', cache: 'no-store',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || result.message || 'Calendar operation failed.');
        if (!active || token !== generation) throw new Error('Calendar view changed.');
        if (result.source !== (input.accountId ? 'athena-communication-calendar' : input.provider === 'google' ? 'openclaw-google' : 'openclaw-m365') || result.operation !== input.operation || result.complete !== true
            || !Number.isFinite(Date.parse(result.checkedAt))) throw new Error('Calendar response was not verified.');
        return result;
      };
      return await (deadline ? Promise.race([read(), deadline]) : read());
    } finally { clearTimeout(timer); controllers.delete(controller); }
  }
  async function approvalRequest(path, body) {
    const controller = new AbortController(); controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetcher(`/api/frost/calendar/approval/${path}`, {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: controller.signal,
      });
      if (!response.ok) {
        const error = new Error('Calendar approval request unavailable');
        error.status = response.status;
        throw error;
      }
      return await response.json();
    } finally { clearTimeout(timer); controllers.delete(controller); }
  }
  async function discoverCalendars() {
    if (!active || discoveryPending) return;
    discoveryPending = true; discover.disabled = true;
    const token = generation;
    notice('Loading calendars...');
    try {
      const connections = config.accountIds.length ? config.accountIds.map(accountId => ({ accountId }))
        : config.sources.map(provider => ({ provider, agentId: provider === 'google' ? config.googleAgentId : config.agentId,
          ...(provider === 'google' ? { account: config.googleAccount } : {}) }));
      const results = await Promise.allSettled(connections.map(connection => request({ operation: 'calendars', ...connection })));
      if (!active || token !== generation) return;
      const failures = [];
      calendars = results.flatMap((result, index) => {
        if (result.status === 'rejected') { failures.push(result.reason.message); return []; }
        const connection = connections[index], data = result.value, provider = data.provider || connection.provider;
        return [...(provider === 'outlook' && data.calendars.length ? [{ id: 'me', entityId: data.defaultEntityId,
          name: 'Default calendar', color: null }] : []), ...data.calendars].map(calendar => ({
          ...calendar, provider, ...connection, agentId: provider === 'google' ? config.googleAgentId : config.agentId,
          ...(provider === 'google' ? { account: config.googleAccount } : {}),
        }));
      });
      discoveryFailures = failures;
      calendarsLoaded = true;
      renderSettings(); sendConfig();
      const issues = discoveryIssues();
      if (issues.length) notice(issues.join(' '), true);
      else if (!config.entities.length) notice('Choose calendars using the settings cogwheel.');
      else notice('Calendars loaded.');
    } catch (error) { if (active && token === generation) notice(error.message, true); }
    finally { if (token === generation) { discoveryPending = false; discover.disabled = false; } }
  }
  async function editEvent(action) {
    const token = generation;
    let conversationId = options.conversation?.() || '';
    let context = options.surface === 'page' ? null : options.conversationContext?.();
    const locale = (doc.documentElement.lang || win.navigator.language || 'en').toLowerCase();
    let copy = editorCopy[locale.split('-')[0]] || editorCopy.en;
    let resolvedLanguage = null, turnRef = null;
    if (options.surface !== 'page' && !conversationId && options.ensureConversation) {
      const initial = context;
      try {
        await options.ensureConversation(() => active && token === generation
          && options.conversationContext?.()?.generation === initial?.generation);
      } catch {
        if (active && token === generation) notice(copy.conversationMissing, true);
        return;
      }
      if (!active || token !== generation || options.conversationContext?.()?.generation !== initial?.generation) return;
      conversationId = options.conversation?.() || '';
      context = options.conversationContext?.();
    }
    if (options.surface !== 'page' && (!conversationId || context?.id !== conversationId
        || !Number.isSafeInteger(context?.generation))) { notice(copy.conversationMissing, true); return; }
    const current = () => {
      if (!active || token !== generation) return false;
      if (options.surface === 'page') return true;
      const latest = options.conversationContext?.();
      return latest?.id === conversationId && latest.generation === context.generation
        && (options.conversation?.() || '') === conversationId;
    };
    let existing;
    try {
      if (options.surface !== 'page') {
        let contextResult;
        try { contextResult = await approvalRequest('context', { conversationId }); }
        catch (error) {
          if (current()) notice(error?.status === 401 || error?.status === 403 ? copy.contextDenied : copy.contextUnavailable, true);
          return;
        }
        if (!current()) return;
        if (contextResult?.conversationId !== conversationId) { notice(copy.contextInvalid, true); return; }
        if (Object.hasOwn(editorCopy, contextResult.language)) copy = editorCopy[contextResult.language];
        if (contextResult.turnRef === null) { notice(copy.turnMissing, true); return; }
        if (!/^[a-f0-9]{64}$/.test(contextResult.turnRef || '')) { notice(copy.contextInvalid, true); return; }
        if (!Object.hasOwn(editorCopy, contextResult.language)) { notice(copy.languageMissing, true); return; }
        resolvedLanguage = contextResult.language; turnRef = contextResult.turnRef;
      }
      const target = selected && calendars.find(calendar => calendar.entityId === selected.calendarId);
      if (action !== 'create' && !target?.accountId) { notice(copy.choose, true); return; }
      const writable = calendars.filter(calendar => calendar.accountId && calendar.canEdit);
      if (action === 'create' && !writable.length) { notice(copy.writable, true); return; }
      const calendar = target || writable[0];
      if (action !== 'create') existing = (await request({ operation: 'event', accountId: calendar.accountId,
        calendarId: calendar.id, eventId: selected.eventId })).event;
      if (!current()) return;
      if (action !== 'create') {
        if (!existing || existing.id !== selected.eventId) throw new Error(copy.unavailable);
        if (!calendar.canEdit || existing.canEdit === false) {
          notice(copy.readonly, true); return;
        }
      }
      const oneStep = action === 'create' || existing?.oneStepEligible === true;
      const dialog = node('dialog', 'frost-calendar-settings-dialog');
      dialog.setAttribute('aria-label', action === 'delete' ? copy.deleteReview : copy.editor);
      const form = node('form');
      const eventWindow = enhanceFrostDialog(dialog, {
        title: action === 'delete' ? copy.deleteTitle : action === 'create' ? copy.createTitle : copy.editTitle,
        content: form, close: () => dialog.close(), closeLabel: copy.close, labels: copy.window, document: doc,
      });
      const choice = node('select');
      for (const entry of action === 'create' ? writable : [calendar]) {
        const option = node('option', '', entry.name); option.value = entry.entityId; choice.append(option);
      }
      field(copy.calendar, choice, form);
      const summary = field(copy.title, node('input'), form); summary.required = true; summary.maxLength = 1000;
      summary.value = existing?.summary || '';
      const allDay = field(copy.allDay, node('input'), form); allDay.type = 'checkbox'; allDay.checked = Boolean(existing?.start?.date);
      const start = field(copy.start, node('input'), form), end = field(copy.end, node('input'), form);
      start.required = true; end.required = true;
      function populateDates() {
        const dateValue = value => {
          if (!value) return '';
          if (allDay.checked) return (value.date || value.dateTime).slice(0, 10);
          const date = new Date(value.dateTime || value.date + 'T09:00:00');
          return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        };
        start.type = end.type = allDay.checked ? 'date' : 'datetime-local';
        start.value = dateValue(existing?.start); end.value = dateValue(existing?.end);
        if (allDay.checked && !existing) {
          if (!start.value) {
            const today = new Date();
            start.value = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
          }
          if (!end.value || end.value <= start.value) {
            const next = new Date(`${start.value}T12:00:00Z`);
            next.setUTCDate(next.getUTCDate() + 1);
            end.value = next.toISOString().slice(0, 10);
          }
        }
      }
      populateDates(); allDay.addEventListener('change', populateDates);
      const location = field(copy.location, node('input'), form); location.maxLength = 2000; location.value = existing?.location || '';
      const description = field(copy.notes, node('textarea'), form); description.maxLength = 16000; description.value = existing?.description || '';
      if (action === 'delete') for (const input of [choice, summary, allDay, start, end, location, description]) input.disabled = true;
      const message = node('p', '', copy.review);
      message.setAttribute('role', 'status');
      const submit = node('button', '', action === 'delete' ? copy.delete : copy.save); submit.type = 'submit';
      if (!oneStep) { message.textContent = copy.held; submit.disabled = true; }
      form.append(message);
      const reviewArea = node('section', 'frost-calendar-review');
      const reviewButton = node('button', '', copy.inspect); reviewButton.type = 'button';
      let nativeApprove = null;
      if (options.surface !== 'page' && action === 'edit' && !oneStep) form.append(reviewButton, reviewArea);
      form.append(submit); panel.append(dialog);
      eventDialogs.add(dialog);
      dialog.addEventListener('close', () => { eventDialogs.delete(dialog); dialog.remove(); });
      const actionId = (options.randomUUID || (() => globalThis.crypto.randomUUID()))();
      function actionInput() {
        const destination = calendars.find(entry => entry.entityId === choice.value);
        if (!destination?.accountId) throw new Error('Calendar selection unavailable');
        const instant = value => allDay.checked ? { date: value } : { dateTime: new Date(value).toISOString() };
        if (action !== 'delete') {
          if (!start.value || !end.value) throw new Error(copy.reviewFailed);
          const startValue = start.value, endValue = end.value;
          if (allDay.checked
              ? Date.parse(`${endValue}T00:00:00Z`) <= Date.parse(`${startValue}T00:00:00Z`)
              : new Date(endValue).getTime() <= new Date(startValue).getTime()) {
            throw new Error(copy.reviewFailed);
          }
        }
        return { operation: action === 'edit' ? 'update' : action,
          accountId: destination.accountId, calendarId: destination.id,
          ...(existing ? { eventId: existing.id, revision: existing.revision } : {}),
          ...(action === 'delete' ? {} : { event: { summary: summary.value, ...(location.value.trim() ? { location: location.value } : {}),
            description: description.value, start: instant(start.value), end: instant(end.value) } }) };
      }
      if (options.surface !== 'page' && action === 'edit' && !oneStep) {
        let revision = 0, pending = false, dispatchAttempted = false;
        const invalidate = () => {
          if (dispatchAttempted) return;
          revision++; reviewArea.replaceChildren(); message.textContent = copy.held;
          nativeApprove = null; submit.disabled = true; submit.textContent = action === 'delete' ? copy.delete : copy.save;
        };
        form.addEventListener('input', invalidate);
        form.addEventListener('change', invalidate);
        reviewButton.addEventListener('click', async () => {
          if (!current() || !dialog.open || pending || dispatchAttempted) return;
          reviewArea.replaceChildren();
          nativeApprove = null; submit.disabled = true;
          const revisionAtStart = revision;
          let input;
          try {
            input = actionInput();
            const destination = calendars.find(entry => entry.entityId === choice.value);
            if (destination?.provider !== 'microsoft') { message.textContent = copy.unsupported; return; }
            pending = true; reviewButton.disabled = true;
            const snapshot = JSON.stringify(input);
            const result = await approvalRequest('review', { ...input, conversationId });
            if (!current() || !dialog.open || revision !== revisionAtStart || JSON.stringify(actionInput()) !== snapshot) return;
            const args = result?.action?.args, origin = result?.origin, source = result?.reviewSource;
            const write = source?.write, update = input.operation === 'update';
            const expectedPath = `/v1.0/me/calendars/${encodeURIComponent(input.calendarId)}/events`
              + (update ? '/' + encodeURIComponent(input.eventId) : '');
            if (result.language !== resolvedLanguage || origin?.conversationId !== conversationId
                || origin?.widget !== 'calendar' || origin.language !== resolvedLanguage || origin.turnRef !== turnRef
                || !/^[a-f0-9]{64}$/.test(origin.reviewHash || '')
                || typeof result.receiptExecutionAvailable !== 'boolean'
                || origin.execution !== result.receiptExecutionAvailable
                || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(result.reviewId || '')
                || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(result.action?.actionId || '')
                || result.action?.tool !== `calendar.${input.operation}`
                || args?.provider !== 'microsoft' || args.accountId !== input.accountId
                || args.calendarId !== input.calendarId || args.operation !== input.operation
                || args.eventId !== (input.eventId || null) || args.revision !== (input.revision || null)
                || JSON.stringify(args.event) !== JSON.stringify(input.event)
                || result.calendar?.id !== input.calendarId || typeof result.calendar.name !== 'string'
                || source?.format !== (update ? 'microsoft-event-v1' : 'microsoft-create-v1')
                || source.mutationScope !== 'event' || update && (source.event?.id !== input.eventId
                  || result.existing?.id !== input.eventId || result.existing?.revision !== input.revision)
                || write?.origin !== 'https://graph.microsoft.com' || write.path !== expectedPath
                || write.method !== (update ? 'PATCH' : 'POST')
                || JSON.stringify(write.headers) !== JSON.stringify(update ? { 'If-Match': input.revision } : {})
                || write.effects?.mayNotifyAttendees !== update || write.effects?.replacesBody !== update
                || write.effects?.replacesLocations !== (update && Boolean(input.event.location?.trim())) || !write.body) throw new Error('Review mismatch');
            const technical = JSON.stringify(source.event ?? null, null, 2), planned = JSON.stringify(write, null, 2);
            if (technical.length + planned.length > 1024 * 1024) throw new Error('Review too large');
            const details = node('dl');
            const add = (label, value) => details.append(node('dt', '', label), node('dd', '', value || copy.none));
            add(copy.operation, update ? copy.update : copy.create);
            add(copy.account, args.accountId); add(copy.calendar, result.calendar.name);
            add(copy.calendarId, args.calendarId); add(copy.eventId, args.eventId);
            add(copy.revision, args.revision); add(copy.actionId, result.action.actionId);
            const executable = result.receiptExecutionAvailable;
            const proposed = node('dl');
            const addProposed = (label, value) => {
              const detail = node('dd', '', value || copy.none); detail.style.whiteSpace = 'pre-wrap';
              proposed.append(node('dt', '', label), detail);
            };
            addProposed(copy.title, args.event.summary);
            addProposed(copy.allDay, args.event.start.date ? copy.yes : copy.no);
            addProposed(copy.start, args.event.start.date || args.event.start.dateTime);
            addProposed(copy.end, args.event.end.date || args.event.end.dateTime);
            addProposed(copy.location, args.event.location);
            addProposed(copy.notes, args.event.description);
            reviewArea.append(node('h3', '', copy.inspectTitle), details,
              node('h4', '', copy.proposed), proposed,
              node('h4', '', copy.source), node('pre', '', source.event ? technical : copy.none),
              node('h4', '', copy.write), node('pre', '', planned),
              node('p', '', executable ? copy.applyReview : copy.heldReview));
            message.textContent = executable ? copy.review : copy.held;
            if (update) reviewArea.append(node('p', '', copy.updateEffects));
            if (!executable) return;
            const approve = node('button', '', copy.apply); approve.type = 'button';
            submit.disabled = false;
            submit.textContent = copy.save;
            reviewArea.append(approve);
            nativeApprove = async () => {
              if (!current() || !dialog.open || pending || revision !== revisionAtStart) return;
              try { if (JSON.stringify(actionInput()) !== snapshot) { invalidate(); return; } }
              catch { invalidate(); return; }
              pending = true; approve.disabled = true; reviewButton.disabled = true;
              submit.disabled = true; nativeApprove = null;
              for (const element of [choice, summary, allDay, start, end, location, description]) element.disabled = true;
              message.textContent = copy.applying;
              try {
                const decision = await approvalRequest('decision', { reviewId: result.reviewId });
                if (!current() || !dialog.open || revision !== revisionAtStart) return;
                if (decision?.receiptExecutionAvailable !== executable || !decision.receipt) throw new Error('Decision unavailable');
                dispatchAttempted = true;
                const dispatched = await approvalRequest('dispatch', {
                  ...input, conversationId, actionId: result.action.actionId, origin, receipt: decision.receipt,
                });
                if (!current() || !dialog.open) return;
                if (dispatched?.source !== 'frost-widget-calendar' || dispatched.result?.verified !== true) {
                  throw new Error('Dispatch unconfirmed');
                }
                reviewArea.replaceChildren(); message.textContent = copy.applied;
              } catch {
                if (current() && dialog.open) {
                  reviewArea.replaceChildren(); message.textContent = dispatchAttempted ? copy.applyUncertain : copy.decisionUncertain;
                }
              } finally {
                pending = false;
                if (current() && dialog.open && !dispatchAttempted) {
                  for (const element of [choice, summary, allDay, start, end, location, description]) element.disabled = false;
                  reviewButton.disabled = false;
                }
              }
            };
            approve.addEventListener('click', nativeApprove);
          } catch {
            if (current() && dialog.open && revision === revisionAtStart) message.textContent = copy.reviewFailed;
          } finally {
            pending = false;
            if (current() && dialog.open) reviewButton.disabled = false;
          }
        });
      }
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (oneStep) {
          if (submit.disabled || !current() || !dialog.open) return;
          let input;
          try { input = actionInput(); }
          catch { message.textContent = copy.reviewFailed; return; }
          submit.disabled = true;
          for (const element of [choice, summary, allDay, start, end, location, description]) element.disabled = true;
          message.textContent = action === 'create' ? copy.createChecking : action === 'edit' ? copy.updateChecking : copy.deleteApplying;
          let warning = '';
          if (action !== 'delete') {
            try {
              const from = input.event.start.dateTime || `${input.event.start.date}T00:00:00Z`;
              const to = input.event.end.dateTime || `${input.event.end.date}T00:00:00Z`;
              const result = await request({ operation: 'events', accountId: input.accountId,
                calendarId: input.calendarId, start: from, end: to }, { deadlineMs: 2000 });
              if (result.accountId !== input.accountId || !Array.isArray(result.events)
                  || result.events.some(item => item.status !== 'cancelled'
                    && (!Number.isFinite(Date.parse(item.start?.dateTime || item.start?.date))
                      || !Number.isFinite(Date.parse(item.end?.dateTime || item.end?.date))))) throw new Error('Invalid calendar events');
              if (result.events.some(item => item.status !== 'cancelled' && (action !== 'edit' || item.id !== input.eventId)
                  && Date.parse(item.start?.dateTime || item.start?.date) < Date.parse(to)
                  && Date.parse(item.end?.dateTime || item.end?.date) > Date.parse(from))) warning = copy.conflictWarning;
            } catch { warning = copy.conflictUnavailable; }
          }
          if (!current() || !dialog.open) return;
          try {
            const result = await request({ ...input, confirmed: true, actionId }, { direct: true });
            if (!result.verified) throw new Error('Unconfirmed calendar write');
            if (!current() || !dialog.open) return;
            message.textContent = [action === 'create' ? copy.created : action === 'edit' ? copy.updated : copy.deleted, warning].filter(Boolean).join(' ');
            selected = null; post('refresh');
          } catch {
            if (current() && dialog.open) message.textContent = [action === 'create' ? copy.createUncertain : copy.changeUncertain, warning].filter(Boolean).join(' ');
          }
          return;
        }
        if (options.surface !== 'page') {
          if (!submit.disabled && nativeApprove && dialog.open) void nativeApprove();
          return;
        }
        submit.disabled = true;
        try {
          const result = await request({ ...actionInput(), confirmed: true, actionId });
          if (!result.verified) throw new Error('The provider change was not verified. Inspect the calendar before repeating it.');
          dialog.close(); selected = null; post('refresh'); notice('Calendar change confirmed.');
        } catch (failure) { message.textContent = failure.message + ' Close and reload before another attempt. No automatic retry was made.'; }
      });
      eventWindow.show();
    } catch (failure) { if (current()) notice(options.surface === 'page' ? failure.message : copy.failed, true); }
  }
  function createFrame() {
    frameNonce = [...win.crypto.getRandomValues(new Uint8Array(16))]
      .map(value => value.toString(16).padStart(2, '0')).join('');
    frame = node('iframe', 'frost-calendar-frame');
    frame.title = 'Calendar'; frame.src = `/ui/calendar.html?v=14#${frameNonce}`;
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('allow', 'fullscreen'); frame.referrerPolicy = 'no-referrer';
    host.append(frame);
  }
  function connectFrame(event) {
    if (!active || !frame || event.source !== frame.contentWindow || event.origin !== 'null'
        || event.data?.channel !== 'frost-calendar' || event.data.nonce !== frameNonce
        || event.ports?.length !== 1) return;
    bridge?.close();
    const port = event.ports[0];
    bridge = port;
    port.onmessage = ({ data }) => { if (active && bridge === port) return message(data, port); };
    ready = true; sendConfig();
  }
  async function message(data, port) {
    if (!data || typeof data !== 'object') return;
    const token = generation;
    if (data.type === 'configured' && data.configurationId === configurationId) {
      displayReady = true;
      for (const action of queuedCommands) post('command', { action });
      queuedCommands = [];
      return;
    }
    if (data.type === 'selected') {
      const known = calendars.some(calendar => calendar.entityId === data.calendarId);
      if (known && typeof data.eventId === 'string' && data.eventId.length <= 512) {
        selected = { calendarId: data.calendarId, eventId: data.eventId, conversationId: options.conversation?.() || '' };
        notice(config.accountIds.length ? 'Event selected. Use Edit or Delete to review a change.'
          : assistantText('Event selected. Edit or delete through Frost.'));
      }
      return;
    }
    if (data.type === 'draft') { draft('create'); return; }
    if (data.type === 'error') { notice('Calendar display failed. Check settings or refresh.', true); return; }
    if (data.type !== 'read' || !Number.isSafeInteger(data.requestId)) return;
    if (!readsPending) readFailures = [];
    readsPending++;
    let checkedAt;
    try {
      const calendar = calendars.find(calendar => calendar.entityId === data.entityId);
      if (!calendar || !config.entities.some(entry => (typeof entry === 'string' ? entry : entry.entity) === data.entityId)) {
        throw new Error('Select this calendar in Settings first.');
      }
      const result = await request({ operation: 'events', provider: calendar.provider, agentId: calendar.agentId,
        ...(calendar.accountId ? { accountId: calendar.accountId } : {}),
        ...(calendar.provider === 'google' ? { account: calendar.account } : {}), calendarId: calendar.id,
        start: data.start, end: data.end });
      if (token !== generation || port !== bridge) return;
      post('result', { requestId: data.requestId, events: result.events });
      checkedAt = result.checkedAt;
    } catch (error) {
      if (active && token === generation && port === bridge) {
        selected = null; readFailures.push(error.message);
        post('result', { requestId: data.requestId, error: error.message }); notice(error.message, true);
      }
    } finally {
      if (token === generation) readsPending--;
      if (token === generation && port === bridge) {
        const failures = [...discoveryIssues(), ...readFailures];
        if (failures.length) notice([...new Set(failures)].join(' '), true);
        else if (!readsPending && checkedAt) notice(`Updated ${new Date(checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
      }
    }
  }
  function conversationChanged() {
    if (options.surface === 'page') return;
    selected = null;
    for (const dialog of eventDialogs) dialog.close();
  }
  win.addEventListener('message', connectFrame);
  win.addEventListener('snfx:native-conversation-changed', conversationChanged);
  win.addEventListener('snfx:time-settings', sendConfig);
  const themeObserver = new win.MutationObserver(theme);
  themeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'] });
  function clearReads() {
    generation++; discoveryPending = false; calendarsLoaded = false; discover.disabled = false;
    displayReady = false; queuedCommands = [];
    readsPending = 0; readFailures = []; discoveryFailures = [];
    for (const controller of controllers) controller.abort();
    controllers.clear(); calendars = []; selected = null;
  }
  function stop() {
    active = false; ready = false; clearReads();
    if (settingsDialog.open) settingsDialog.close();
    for (const dialog of eventDialogs) dialog.close();
    bridge?.close(); bridge = null; frameNonce = '';
    frame?.remove(); frame = null;
  }
  function refresh() {
    if (!active || discoveryPending) return;
    selected = null;
    if (!calendars.length || discoveryIssues().length) void discoverCalendars();
    else post('refresh');
  }
  function command(value) {
    if (!active || !value) return null;
    if (value.action === 'view') changeView(value.view);
    else if (value.action === 'refresh') refresh();
    else if (['next', 'previous'].includes(value.action)) {
      if (!displayReady) {
        if (queuedCommands.length >= 10) throw new Error('Calendar is still loading. Try again shortly.');
        queuedCommands.push(value.action);
      } else { selected = null; post('command', { action: value.action }); }
    }
    else return null;
    return { handled: true, message: value.action === 'view' ? 'Calendar layout updated.'
      : value.action === 'refresh' ? 'Refreshing calendar.' : 'Changing calendar page.' };
  }
  return { element: panel, start() {
    if (active) return; active = true; createFrame(); void loadAccounts();
    if (options.surface === 'page' && !config.accountIds.length) notice('Choose a connected personal account in Settings.');
    else void discoverCalendars();
  }, stop, clear() { stop(); config = validate({}); renderSettings(); notice('Sign in to load your calendar.'); },
  destroy() { stop(); themeObserver.disconnect(); win.removeEventListener('message', connectFrame);
    win.removeEventListener('snfx:native-conversation-changed', conversationChanged);
    win.removeEventListener('snfx:time-settings', sendConfig); },
  configure(value) {
    if (settingsDialog.open || [...eventDialogs].some(dialog => dialog.open)) return false;
    const next = validate(value || {});
    if (JSON.stringify(next) === JSON.stringify(config)) return true;
    const sourceKeys = ['sources', 'accountIds', 'agentId', 'googleAgentId', 'googleAccount'];
    const sourceChanged = sourceKeys.some(key => JSON.stringify(next[key]) !== JSON.stringify(config[key]));
    config = next; views.value = config.view; selected = null;
    if (active) {
      if (sourceChanged) {
        clearReads(); post('reset'); void loadAccounts();
        if (options.surface !== 'page' || config.accountIds.length) void discoverCalendars();
        else notice('Choose a connected personal account in Settings.');
      } else sendConfig();
    }
    return true;
  },
  config: () => config, command,
  context() {
    if (!active || !selected || selected.conversationId !== (options.conversation?.() || '')) return null;
    const calendar = calendars.find(calendar => calendar.entityId === selected.calendarId);
    return calendar ? { provider: calendar.provider, agentId: calendar.agentId, account: calendar.account,
      calendarId: calendar.id, eventId: selected.eventId } : null;
  },
  voice(text) {
    return command(calendarVoiceCommand(text));
  } };
}
