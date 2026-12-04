'use strict';

const { phoneIdentity } = require('./communicationPhoneIdentity.cjs');
const fail = code => { throw Object.assign(new Error(code), { code }); };
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const keys = (value, allowed) => plain(value) && Object.keys(value).every(key => allowed.includes(key));
const id = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const instant = value => Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime());
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === value;
const aci = value => typeof value === 'string'
  && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const localId = (manifest, row) => JSON.stringify(['signal-backup', manifest.accountId, manifest.snapshotSha256, row]);
const chatId = (manifest, chat) => JSON.stringify(['signal-backup-chat', manifest.accountId, manifest.snapshotSha256, chat]);

function aliases(author) {
  if (!keys(author, ['recipientId', 'aci', 'phone']) || !id(author.recipientId)
      || author.aci !== null && !aci(author.aci)
      || author.phone !== null && (!phoneIdentity(author.phone) || author.phone.includes('@'))) {
    fail('connector-invalid-signal-author');
  }
  return [...(author.aci ? ['aci:' + author.aci.toLowerCase()] : []),
    ...(author.phone ? [phoneIdentity(author.phone)] : [])];
}

// This is an operator-side decoded contract, not a decoder for encrypted backups.
function normalizeSignalSnapshotRecord(input, manifest) {
  if (!keys(input, ['schema', 'rowId', 'chat', 'author', 'direction', 'sentAtMs', 'kind', 'text',
    'editedAtMs', 'editHistoryObserved', 'retention', 'attachments'])
      || input.schema !== 'athena.signal.decoded.v2' || !id(input.rowId)
      || !keys(input.chat, ['id', 'type']) || !id(input.chat.id)
      || !['direct', 'group', 'self'].includes(input.chat.type)
      || !['incoming', 'outgoing', 'unknown'].includes(input.direction)
      || !instant(input.sentAtMs) || !['standard', 'system', 'remoteDeleted', 'poll'].includes(input.kind)
      || typeof input.text !== 'string' || input.text.includes('\0') || Buffer.byteLength(input.text) > 262144
      || input.editedAtMs !== null && (!instant(input.editedAtMs) || input.editedAtMs < input.sentAtMs)
      || input.editHistoryObserved !== undefined && typeof input.editHistoryObserved !== 'boolean'
      || !keys(input.retention, ['known', 'disappearing', 'expiresAtMs', 'viewOnce'])
      || typeof input.retention.known !== 'boolean'
      || ![true, false, null].includes(input.retention.disappearing)
      || ![true, false, null].includes(input.retention.viewOnce)
      || input.retention.expiresAtMs !== null && !instant(input.retention.expiresAtMs)
      || !Array.isArray(input.attachments) || input.attachments.length > 100
      || input.attachments.some(item => !keys(item, ['availability'])
        || !['authenticated-local', 'missing', 'key-unavailable'].includes(item.availability))
      || Buffer.byteLength(JSON.stringify(input)) > 1024 * 1024) fail('connector-invalid-signal-decoded-record');
  const authorAliases = aliases(input.author);
  const retention = input.retention;
  if (input.kind === 'remoteDeleted') return { withheld: 'remote-deleted' };
  if (retention.viewOnce === true) return { withheld: 'view-once' };
  if (!retention.known || retention.viewOnce !== false || typeof retention.disappearing !== 'boolean'
      || retention.disappearing && retention.expiresAtMs === null
      || !retention.disappearing && retention.expiresAtMs !== null) return { withheld: 'retention-unknown' };
  if (retention.expiresAtMs !== null && retention.expiresAtMs <= Date.parse(manifest.exportObservedAt)) {
    return { withheld: 'expired' };
  }
  const record = {
    externalId: localId(manifest, input.rowId),
    timestamp: new Date(input.sentAtMs).toISOString(),
    text: input.text,
    sender: authorAliases[0] || '',
    direction: { incoming: 'received', outgoing: 'sent', unknown: 'unknown' }[input.direction],
    conversation: { externalId: chatId(manifest, input.chat.id), type: input.chat.type },
    participants: authorAliases.map(identity => ({ identity, role: 'sender' })),
    attachments: [],
    retentionKnown: true, disappearing: retention.disappearing,
    ...(retention.expiresAtMs !== null ? { expiresAt: new Date(retention.expiresAtMs).toISOString() } : {}),
    ...(input.editedAtMs !== null ? { revision: String(input.editedAtMs) } : {}),
    provenance: { acquisition: 'backup-import', snapshotSha256: manifest.snapshotSha256,
      sourceRowId: input.rowId, sourceChatId: input.chat.id,
      authorRecipientId: input.author.recipientId, authorAliases, identityStatus: authorAliases.length ? 'EXACT_ALIAS' : 'UNKNOWN',
      format: 'signal-android-local-v2', editedAtMs: input.editedAtMs,
      editHistoryObserved: input.editHistoryObserved ?? null,
      providerRetention: { known: true, disappearing: retention.disappearing, viewOnce: false,
        expiresAt: retention.expiresAtMs === null ? null : new Date(retention.expiresAtMs).toISOString() } },
    metadata: { messageType: input.kind, media: input.attachments.map(item => ({ availability: item.availability })) },
  };
  return { record: validateSignalSnapshotRecord(record, manifest) };
}

function validateSignalSnapshotRecord(record, manifest) {
  const p = record?.provenance, r = p?.providerRetention;
  if (!keys(record, ['externalId', 'timestamp', 'text', 'sender', 'direction', 'conversation', 'participants',
    'attachments', 'retentionKnown', 'disappearing', 'expiresAt', 'revision', 'provenance', 'metadata'])
      || !keys(p, ['acquisition', 'snapshotSha256', 'sourceRowId', 'sourceChatId', 'authorRecipientId',
        'authorAliases', 'identityStatus', 'format', 'editedAtMs', 'editHistoryObserved', 'providerRetention'])
      || p.acquisition !== 'backup-import' || p.snapshotSha256 !== manifest.snapshotSha256
      || p.format !== 'signal-android-local-v2' || !id(p.sourceRowId) || !id(p.sourceChatId)
      || !id(p.authorRecipientId) || record.externalId !== localId(manifest, p.sourceRowId)
      || !iso(record.timestamp) || typeof record.text !== 'string' || record.text.includes('\0')
      || Buffer.byteLength(record.text) > 262144
      || !['received', 'sent', 'unknown'].includes(record.direction)
      || !keys(record.conversation, ['externalId', 'type'])
      || record.conversation.externalId !== chatId(manifest, p.sourceChatId)
      || !['direct', 'group', 'self'].includes(record.conversation.type)
      || !Array.isArray(p.authorAliases) || p.authorAliases.length > 2
      || new Set(p.authorAliases).size !== p.authorAliases.length
      || p.authorAliases.some(value => typeof value !== 'string' || !(value.startsWith('aci:') && aci(value.slice(4))
        && value === value.toLowerCase()) && phoneIdentity(value) !== value)
      || record.sender !== (p.authorAliases[0] || '')
      || p.identityStatus !== (p.authorAliases.length ? 'EXACT_ALIAS' : 'UNKNOWN')
      || JSON.stringify(record.participants) !== JSON.stringify(p.authorAliases.map(identity => ({ identity, role: 'sender' })))
      || !Array.isArray(record.attachments) || record.attachments.length !== 0
      || record.retentionKnown !== true || typeof record.disappearing !== 'boolean'
      || !keys(r, ['known', 'disappearing', 'viewOnce', 'expiresAt'])
      || r.known !== true || r.disappearing !== record.disappearing || r.viewOnce !== false
      || (record.disappearing ? !iso(record.expiresAt) || r.expiresAt !== record.expiresAt
        : record.expiresAt !== undefined || r.expiresAt !== null)
      || p.editedAtMs !== null && (!instant(p.editedAtMs) || p.editedAtMs < Date.parse(record.timestamp))
      || ![true, false, null].includes(p.editHistoryObserved)
      || record.revision !== (p.editedAtMs === null ? undefined : String(p.editedAtMs))
      || !keys(record.metadata, ['messageType', 'media'])
      || !['standard', 'system', 'poll'].includes(record.metadata.messageType)
      || !Array.isArray(record.metadata.media) || record.metadata.media.length > 100
      || record.metadata.media.some(item => !keys(item, ['availability'])
        || !['authenticated-local', 'missing', 'key-unavailable'].includes(item.availability))
      || Buffer.byteLength(JSON.stringify(record)) > 1024 * 1024) fail('connector-invalid-signal-snapshot-record');
  return record;
}

module.exports = { normalizeSignalSnapshotRecord, validateSignalSnapshotRecord };
