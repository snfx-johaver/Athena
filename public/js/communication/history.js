export function createHistoryView(options = {}) {
  const doc = options.document || document;
  const node = (tag, value, parent) => {
    const el = doc.createElement(tag);
    if (value !== undefined) el.textContent = value;
    parent?.append(el);
    return el;
  };
  const element = node('section');
  element.className = 'communication-history';
  element.setAttribute('aria-label', 'Communications history');
  node('h2', 'Search retained communications', element);
  node('p', 'Only acquired, unexpired content is searched. Empty results never prove that nothing exists upstream.', element);
  const form = node('form', undefined, element);
  form.className = 'communication-history-controls';
  function input(label, type = 'text', parent = form) {
    const wrapper = node('label', label, parent);
    const el = node('input', undefined, wrapper); el.type = type; return el;
  }
  function button(label, work, parent = element) {
    const el = node('button', label, parent); el.type = 'button';
    el.addEventListener('click', () => void run(work)); return el;
  }
  const query = input('Keywords', 'search'); query.maxLength = 500;
  const participant = input('Participant email / telephone / channel identity'); participant.maxLength = 500;
  const entity = input('Explicit person/entity ID'); entity.maxLength = 36;
  const conversation = input('Conversation ID'); conversation.maxLength = 36;
  const after = input('From', 'date'), before = input('Before', 'date');
  const sourceLabel = node('label', 'Source', form), sourceSelect = node('select', undefined, sourceLabel);
  const all = node('option', 'All sources', sourceSelect); all.value = '';
  const submit = node('button', 'Search', form); submit.type = 'submit';
  const notice = node('p', '', element); notice.setAttribute('role', 'status'); notice.setAttribute('aria-live', 'polite');
  const results = node('div', undefined, element), reading = node('section', undefined, element);
  reading.setAttribute('aria-label', 'Exact retained record');
  const more = button('More results', () => search(true)); more.hidden = true;
  const live = button('Search selected email provider instead', async () => {
    if (!sourceSelect.value || !query.value.trim()) throw new Error('Select one email source and enter keywords.');
    const result = await request({ operation: 'live', input: { sourceId: sourceSelect.value, query: query.value.trim(),
      ...(after.value ? { after: new Date(after.value).toISOString() } : {}),
      ...(before.value ? { before: new Date(before.value).toISOString() } : {}) } });
    results.replaceChildren(); renderResults(result.results, true);
    notice.textContent = result.coverage.message; more.hidden = true;
  });
  live.setAttribute('aria-label', 'Search selected email provider instead of the local corpus');
  const sourcePanel = node('details', undefined, element);
  node('summary', 'Sources, coverage and synchronization', sourcePanel);
  node('p', 'Synchronization is opt-in. Controls require a Communications administrator. Pausing keeps retained content; local deletion never deletes provider data.', sourcePanel);
  const archiveSetup = node('details', undefined, sourcePanel);
  node('summary', 'Create a WhatsApp backup archive', archiveSetup);
  node('p', 'Creates a separate operator-bound collection with local Forever retention. It does not prove which provider account created the backup or enable live WhatsApp capture.', archiveSetup);
  const collectionId = input('Operator-assigned backup collection ID', 'text', archiveSetup);
  collectionId.maxLength = 128;
  button('Create separate archive source', async () => {
    const result = await request({ operation: 'create-whatsapp-archive', collectionId: collectionId.value.trim() }, true);
    notice.textContent = `Created ${result.label}. Enable it explicitly before importing. Provider account identity and backup capture time remain unknown unless the snapshot proves them.`;
    await loadSources();
  }, archiveSetup);
  const sourceRows = node('div', undefined, sourcePanel);
  button('Refresh source status', loadSources, sourcePanel);
  const identityPanel = node('details', undefined, element);
  node('summary', 'Explicit identity links (administrator)', identityPanel);
  node('p', 'Link only identities proven to belong to the same person. Similar names are not evidence. Leave the group ID empty to create a new identity group.', identityPanel);
  const linkIdentities = input('Identities, comma-separated', 'text', identityPanel);
  const linkEntity = input('Existing group/entity UUID (optional)', 'text', identityPanel);
  const evidence = input('Evidence for this link', 'text', identityPanel);
  button('Save explicit identity link', async () => {
    const result = await request({ operation: 'link',
      identities: linkIdentities.value.split(/[,;\n]/).map(s => s.trim()).filter(Boolean),
      ...(linkEntity.value ? { entityId: linkEntity.value.trim() } : {}), evidence: evidence.value.trim() }, true);
    entity.value = result.entityId; linkEntity.value = result.entityId;
    notice.textContent = 'Identity link saved: ' + result.entityId;
  }, identityPanel);
  let active = false, busy = false, controller, generation = 0, cursor = null, lastFilters;
  async function request(body, admin = false) {
    const current = generation, signal = controller?.signal;
    const check = () => {
      if (!active || current !== generation || signal?.aborted) throw new Error('Communications view is no longer active.');
    };
    check();
    if (options.request) {
      const result = await options.request(body, { admin, signal });
      check(); return result;
    }
    const transport = options.fetch || window.snfxCsrfFetch;
    if (typeof transport !== 'function') throw new Error('Authenticated Communications transport unavailable.');
    const response = await transport(admin ? '/api/admin/communication/corpus' : '/api/communication/corpus', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: controller?.signal,
    });
    const result = await response.json();
    check();
    if (!response.ok) throw new Error(result.error || 'Communications request failed.');
    return result;
  }
  async function run(work) {
    if (!active || busy) return;
    busy = true;
    const current = generation;
    try { await work(); }
    catch (error) { if (active && current === generation) notice.textContent = error.message; }
    finally { if (current === generation) busy = false; }
  }
  function senderLabel(record) {
    const sender = record.sender || 'Sender not identified';
    const participants = (record.participants || []).filter(p => p.role === 'sender');
    const contacts = new Map(participants.flatMap(p => p.contactMatch?.status === 'MATCHED'
      ? p.contactMatch.contacts.map(c => [c.recordId, c]) : []));
    if (participants.some(p => p.contactMatch?.status === 'AMBIGUOUS') || contacts.size > 1) {
      return sender + ' (ambiguous contact matches)';
    }
    if (contacts.size === 1) {
      const contact = [...contacts.values()][0];
      return `${contact.name || contact.contactId} (${sender})`;
    }
    return sender + (participants.some(p => p.contactMatch) ? ' (unmatched contact)' : '');
  }
  function participantLabel(participant) {
    const match = participant.contactMatch;
    if (match?.status === 'MATCHED') return `${participant.identity} (${match.contacts[0].name || match.contacts[0].contactId})`;
    return participant.identity + (match ? ` (${match.status === 'AMBIGUOUS' ? 'ambiguous contact matches' : 'unmatched contact'})` : '');
  }
  function displayRecord(result) {
    reading.replaceChildren();
    const r = result.record;
    node('h3', r.subject || '(No subject)', reading);
    node('p', `${r.label || ''} | ${result.origin} | ${r.occurred_at || r.timestamp} | ${senderLabel(r)}`, reading);
    if (r.expires_at) node('p', 'Local expiry: ' + r.expires_at, reading);
    node('pre', r.body ?? r.text ?? '', reading);
    if (r.metadata?.messageType) node('p', 'Native message type: ' + r.metadata.messageType, reading);
    for (const media of r.metadata?.media || []) {
      node('p', `Media metadata: ${media.type || media.availability || 'unknown'}${media.mimeType ? ' (' + media.mimeType + ')' : ''}`
        + `${media.sizeBytes !== undefined ? ' - ' + media.sizeBytes + ' bytes' : ''}; no media bytes stored`, reading);
    }
    if (r.metadata?.lifecycle?.status) {
      node('p', `Provider lifecycle status: ${r.metadata.lifecycle.status}; actor: ${r.metadata.lifecycle.actor || 'unknown'}`, reading);
    }
    node('p', 'Participants: ' + (r.participants || []).map(participantLabel).join(', '), reading);
    for (const a of r.attachments || []) node('p', `Attachment: ${a.filename || a.name} (${a.content_type || a.contentType || 'unknown type'}) - metadata only`, reading);
    for (const c of result.context || []) node('p', `${c.occurred_at}: ${c.excerpt}`, reading);
    const details = node('details', undefined, reading); node('summary', 'Provenance', details);
    node('pre', JSON.stringify(r.provenance, null, 2), details);
  }
  function renderResults(rows, provider = false) {
    for (const r of rows) {
      const article = node('article', undefined, results);
      node('p', `${r.label || ''} | ${r.occurred_at || r.timestamp} | ${senderLabel(r)} | ${r.origin}`, article);
      button(r.subject || '(No subject)', async () => displayRecord(await request(provider
        ? { operation: 'live-read', input: r.liveReference }
        : { operation: 'read', recordId: r.id, contextLimit: 2 })), article);
      if (r.excerpt) node('p', r.excerpt, article);
      else if (r.provenance?.acquisition === 'backup-import') {
        node('p', `No text body; ${r.provenance.currentProviderState || 'provider status unknown'}`
          + `${r.provenance.backupAsOf ? '; backup as of ' + r.provenance.backupAsOf : '; backup date unknown'}.`, article);
      }
      if (r.metadata?.messageType) node('small', 'Message type: ' + r.metadata.messageType, article);
      if (r.conversation_id) node('small', 'Conversation: ' + r.conversation_id, article);
    }
  }
  async function search(append = false) {
    const filters = append ? lastFilters : {
      ...(query.value.trim() ? { query: query.value.trim() } : {}),
      ...(participant.value.trim() ? { participant: participant.value.trim() } : {}),
      ...(entity.value.trim() ? { entityId: entity.value.trim() } : {}),
      ...(conversation.value.trim() ? { conversationId: conversation.value.trim() } : {}),
      ...(sourceSelect.value ? { sourceIds: [sourceSelect.value] } : {}),
      ...(after.value ? { after: new Date(after.value).toISOString() } : {}),
      ...(before.value ? { before: new Date(before.value).toISOString() } : {}), limit: 10,
    };
    const result = await request({ operation: 'search', filters: { ...filters, ...(append && cursor ? { cursor } : {}) } });
    if (!append) { results.replaceChildren(); reading.replaceChildren(); }
    lastFilters = filters; cursor = result.nextCursor; more.hidden = !cursor;
    renderResults(result.results);
    notice.textContent = `${result.results.length} result(s). ${result.coverage.message} Sources searched: ${result.coverage.sourcesSearched.length}; unavailable: ${result.coverage.sourcesUnavailable.length}.`;
  }
  async function loadSources() {
    const result = await request({ operation: 'sources' });
    const selected = sourceSelect.value;
    sourceSelect.replaceChildren(all); sourceRows.replaceChildren();
    for (const source of result.sources) {
      const archive = ['whatsapp-backup', 'signal-backup'].includes(source.archive?.kind);
      const foreverMessage = source.type === 'whatsapp' && source.config.retentionDays === null;
      const option = node('option', source.label, sourceSelect); option.value = source.id;
      const row = node('article', undefined, sourceRows);
      node('h3', source.label, row);
      const acquisition = source.syncEnabled ? 'scheduled sync enabled'
        : source.ingestionEnabled ? 'qualified push boundary enabled; no scheduled sync'
          : 'paused or unqualified';
      node('p', `Connection: ${source.connectionState || source.connected}; availability: ${source.available || 'UNKNOWN'}; corpus: ${source.corpusEnabled ? source.corpus : 'disabled'}; acquisition: ${acquisition}; coverage: ${source.coverage}`, row);
      node('p', `Method: ${source.capabilities.method}; last successful sync: ${source.lastSuccess || 'never'}; observed timestamps: ${source.earliest || 'unknown'} to ${source.latest || 'unknown'}`, row);
      node('p', `${source.implementation}${source.version ? ' ' + source.version : ''}. ` + source.sync.map(s => s.status + (s.errorCode ? ': ' + s.errorCode : '')).join('; '), row);
      if (source.connectorLimitation) node('p', source.connectorLimitation, row);
      if (archive) node('p', `Archive collection: ${source.archive.collectionId}; `
        + (foreverMessage ? 'local retention: Forever; provider expiry/status: metadata only; '
          : `local retention: ${source.config.retentionDays} days; conservative Signal expiry applies; `)
        + `account identity: unknown; capture time: ${source.archive.backupAsOf || 'unknown'}.`, row);
      const settings = node('details', undefined, row); node('summary', 'Acquisition settings', settings);
      if (source.type === 'email') node('p', 'Email cache period is configured in Admin > Communication > Email cache.', settings);
      const since = input('Acquire from', 'date', settings);
      since.value = (source.config.since || new Date(Date.now() - 30 * 86400000).toISOString()).slice(0, 10);
      const until = input('Acquire before (optional)', 'date', settings); until.value = source.config.until?.slice(0, 10) || '';
      since.closest('label').hidden = until.closest('label').hidden = source.type !== 'calendar';
      const retention = input('Local retention, days (1-3650)', 'number', settings);
      retention.value = source.config.retentionDays || 365; retention.min = '1'; retention.max = '3650';
      retention.closest('label').hidden = source.type === 'email' || foreverMessage;
      const scope = input(source.type === 'calendar' ? 'Calendar ID (optional)' : 'Folder ID (optional)', 'text', settings);
      scope.closest('label').hidden = !['email','calendar'].includes(source.type);
      scope.value = source.config.folderId || source.config.calendarId || '';
      const save = async enable => {
        const calendarOrContact = ['calendar', 'contacts'].includes(source.type);
        await request({ operation: 'configure', sourceId: source.id, config: {
          enabled: enable,
          ...(calendarOrContact ? { since: new Date(since.value).toISOString(),
            until: until.value ? new Date(until.value).toISOString() : null } : {}),
          ...(source.type !== 'email' && !foreverMessage ? { retentionDays: Number(retention.value) } : {}),
          ...(source.type === 'email' ? { folderId: scope.value } : {}),
          ...(source.type === 'calendar' ? { calendarId: scope.value } : {}),
        } }, true);
        notice.textContent = 'Acquisition settings saved. Coverage remains partial.';
        await loadSources();
      };
      if (archive) {
        node('p', 'Import is a separate, explicit snapshot operation. No live-account equivalence or complete account history is claimed.', settings);
        button(source.enabled ? 'Pause archive import' : foreverMessage ? 'Enable Forever archive' : 'Enable Signal archive',
          () => save(!source.enabled), settings);
      } else {
        if (foreverMessage) node('p', 'Local message retention defaults to Forever. Provider expiry remains metadata; source enablement and existing account authorization are unchanged.', settings);
        button('Save and resume', () => save(true), settings);
      }
      if (!archive) button('Pause', () => request({ operation: 'configure', sourceId: source.id, config: { enabled: false } }, true).then(loadSources), settings);
      if (['email','calendar','contacts'].includes(source.type)) button('Synchronize one batch / retry', async () => {
        const sync = await request({ operation: 'sync', sourceId: source.id }, true);
        notice.textContent = `${sync.count} record(s) processed; ${sync.caughtUp ? 'polling' : 'more batches pending'}. Coverage is partial.`;
        await loadSources();
      }, settings);
      else if (!archive) node('p', 'Connector-dependent: administrator qualification and an authorized push adapter are required. No historical access or expiry semantics are inferred.', settings);
      button('Delete local retained content and disconnect corpus', async () => {
        const confirm = options.confirm || (message => window.confirm(message));
        if (!confirm('Delete this source\'s locally retained content and stop corpus acquisition? Provider data is unchanged.')) return;
        await request({ operation: 'disconnect', sourceId: source.id, confirmation: 'DELETE LOCAL RETAINED CONTENT' }, true);
        results.replaceChildren(); reading.replaceChildren(); await loadSources();
      }, settings);
    }
    sourceSelect.value = selected;
  }
  form.addEventListener('submit', event => { event.preventDefault(); void run(() => search()); });
  return { element,
    start() { if (active) return; active = true; controller = new AbortController(); void run(loadSources); },
    stop() { active = false; busy = false; generation++; controller?.abort(); },
    clear() { this.stop(); results.replaceChildren(); reading.replaceChildren(); sourceRows.replaceChildren(); cursor = null; },
  };
}
