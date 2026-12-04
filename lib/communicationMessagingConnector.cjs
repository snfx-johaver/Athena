'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { phoneIdentity } = require('./communicationPhoneIdentity.cjs');
const { validateSignalSnapshotRecord } = require('./communicationSignalSnapshot.cjs');
const SCHEMA = 'athena.messaging.v1';
const SNAPSHOT_SCHEMA = 'athena.messaging.snapshot.v1';
const MAX_BYTES = 1024 * 1024;
const MAX_ARCHIVE_RECORDS = 250;
const HISTORY_QUARANTINE = 'history-quarantine';
const SPOOL_FILE = /^[0-9]{13}-[a-f0-9-]{36}\.json$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = code => { throw Object.assign(new Error(code), { code }); };
const errorCode = error => /^(connector-[a-z0-9-]+|E[A-Z0-9_]+)$/.test(error.code || error.message || '')
  ? error.code || error.message : 'connector-operation-unconfirmed';
const required = value => typeof value === 'string' && value.length > 0 && value.length <= 2048 && !value.includes('\0');
const instant = value => Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime());
const jid = value => required(value) && /^[^@\s]+@(s\.whatsapp\.net|g\.us|lid|c\.us)$/.test(value);

function whatsappExternalId(chat, id, direction, sender) {
  if (!jid(chat) || !required(id) || !['sent', 'received'].includes(direction)
      || direction === 'received' && chat.endsWith('@g.us') && !jid(sender)) fail('connector-provider-identity-required');
  return JSON.stringify([chat, id, direction, direction === 'received' && chat.endsWith('@g.us') ? sender : '']);
}
function validateSnapshotManifest(manifest) {
  const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value;
  if (!manifest || manifest.schema !== SNAPSHOT_SCHEMA || manifest.type !== 'manifest'
      || !['whatsapp', 'signal'].includes(manifest.channel) || typeof manifest.accountId !== 'string'
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(manifest.accountId)
      || !/^[a-f0-9]{64}$/.test(manifest.snapshotSha256 || '')
      || !(manifest.backupAsOf === null || iso(manifest.backupAsOf))
      || !['backup-metadata', 'unknown'].includes(manifest.backupAsOfEvidence)
      || (manifest.backupAsOf === null) !== (manifest.backupAsOfEvidence === 'unknown')
      || !iso(manifest.exportObservedAt) || !manifest.coverage || typeof manifest.coverage !== 'object'
      || Array.isArray(manifest.coverage)
      || !Number.isSafeInteger(manifest.coverage.recordCount) || manifest.coverage.recordCount < 0
      || manifest.coverage.accountComplete !== false
      || !(manifest.coverage.messageTimestampStart === null || iso(manifest.coverage.messageTimestampStart))
      || !(manifest.coverage.messageTimestampEnd === null || iso(manifest.coverage.messageTimestampEnd))
      || manifest.coverage.messageTimestampStart && manifest.coverage.messageTimestampEnd
        && manifest.coverage.messageTimestampStart > manifest.coverage.messageTimestampEnd
      || Buffer.byteLength(JSON.stringify(manifest)) > MAX_BYTES) fail('connector-invalid-snapshot-manifest');
  const allowed = ['schema','type','channel','accountId','snapshotSha256','backupAsOf',
    'backupAsOfEvidence','exportObservedAt','coverage'];
  if (Object.keys(manifest).some(key => !allowed.includes(key))) fail('connector-invalid-snapshot-manifest');
  return manifest;
}
function validateSnapshotRecord(record, manifest) {
  if (manifest.channel === 'signal') return validateSignalSnapshotRecord(record, manifest);
  const safeText = (value, max = 2048) => typeof value === 'string' && value.length > 0
    && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
  const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value;
  if (!record || typeof record !== 'object' || Array.isArray(record)
      || Object.keys(record).some(key => !['externalId','timestamp','scope','subject','text','sender','direction',
        'revision','replyReference','providerUrl','conversation','participants','attachments','provenance','metadata'].includes(key))
      || Object.hasOwn(record, 'expiresAt') || Object.hasOwn(record, 'disappearing')
      || Object.hasOwn(record, 'retentionKnown') || record.deleted === true
      || !safeText(record.externalId) || !iso(record.timestamp)
      || !['sent','received','unknown'].includes(record.direction)
      || typeof record.text !== 'string' || Buffer.byteLength(record.text) > 262144
      || Buffer.byteLength(JSON.stringify(record)) > MAX_BYTES
      || !record.conversation || typeof record.conversation !== 'object' || Array.isArray(record.conversation)
      || !safeText(record.conversation.externalId, 500)
      || !['direct','group','newsletter','broadcast','unknown'].includes(record.conversation.type)
      || !record.provenance || typeof record.provenance !== 'object' || Array.isArray(record.provenance)
      || record.provenance.acquisition !== 'backup-import'
      || record.provenance.snapshotSha256 !== manifest.snapshotSha256
      || record.provenance.sourceRowId !== undefined && !/^\d{1,32}$/.test(record.provenance.sourceRowId)
      || !record.provenance.providerRetention || typeof record.provenance.providerRetention !== 'object'
      || Array.isArray(record.provenance.providerRetention)
      || typeof record.provenance.providerRetention.known !== 'boolean'
      || !Array.isArray(record.attachments || []) || (record.attachments || []).length !== 0
      || !Array.isArray(record.participants || []) || (record.participants || []).length > 200) {
    fail('connector-invalid-snapshot-record');
  }
  const retention = record.provenance.providerRetention;
  const retentionKeys = Object.keys(retention);
  if (retention.known === false && (retentionKeys.length !== 1 || retentionKeys[0] !== 'known')
      || retention.known === true && (retentionKeys.length !== 3 || retention.disappearing !== true
        || !iso(retention.expiresAt))
      || record.provenance.providerEphemeralObserved !== undefined
        && typeof record.provenance.providerEphemeralObserved !== 'boolean'
      || record.provenance.providerDurationSeconds !== undefined
        && record.provenance.providerDurationSeconds !== null
        && (!Number.isSafeInteger(record.provenance.providerDurationSeconds) || record.provenance.providerDurationSeconds < 0)
      || record.provenance.providerAfterReadDurationSeconds !== undefined
        && record.provenance.providerAfterReadDurationSeconds !== null
        && (!Number.isSafeInteger(record.provenance.providerAfterReadDurationSeconds)
          || record.provenance.providerAfterReadDurationSeconds < 0)
      || record.provenance.providerExpireTimestampMs !== undefined
        && record.provenance.providerExpireTimestampMs !== null
        && (!Number.isSafeInteger(record.provenance.providerExpireTimestampMs)
          || record.provenance.providerExpireTimestampMs < 1)) {
    fail('connector-invalid-snapshot-retention');
  }
  const metadata = record.metadata;
  if (metadata !== undefined && (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)
      || Object.keys(metadata).some(key => !['messageType','media','lifecycle','actionType'].includes(key)))) {
    fail('connector-invalid-snapshot-metadata');
  }
  if (metadata?.messageType !== undefined && !safeText(metadata.messageType, 100)) fail('connector-invalid-snapshot-metadata');
  if (metadata?.actionType !== undefined && (!Number.isSafeInteger(metadata.actionType) || metadata.actionType < 0)) {
    fail('connector-invalid-snapshot-metadata');
  }
  if (metadata?.media !== undefined && (!Array.isArray(metadata.media) || metadata.media.length > 100
      || metadata.media.some(item => !item || typeof item !== 'object' || Array.isArray(item)
        || Object.keys(item).some(key => !['type','mimeType','sizeBytes'].includes(key))
        || !safeText(item.type, 100)
        || item.mimeType !== undefined && !safeText(item.mimeType, 200)
        || item.sizeBytes !== undefined && (!Number.isSafeInteger(item.sizeBytes) || item.sizeBytes < 0)))) {
    fail('connector-invalid-snapshot-metadata');
  }
  if (metadata?.lifecycle !== undefined && (!metadata.lifecycle || typeof metadata.lifecycle !== 'object'
      || Array.isArray(metadata.lifecycle)
      || Object.keys(metadata.lifecycle).some(key => !['status','actor'].includes(key))
      || !['revoked','view-once','system'].includes(metadata.lifecycle.status)
      || !['self','other','unknown'].includes(metadata.lifecycle.actor))) {
    fail('connector-invalid-snapshot-metadata');
  }
  if (!record.text && !metadata?.messageType && !metadata?.media?.length && !metadata?.lifecycle) {
    fail('connector-empty-snapshot-record');
  }
  for (const participant of record.participants || []) {
    if (!participant || typeof participant !== 'object' || Array.isArray(participant)
        || !safeText(participant.identity, 500)) fail('connector-invalid-snapshot-record');
  }
  const rowId = record.provenance.sourceRowId;
  if (rowId !== undefined && !/^\d{1,32}$/.test(rowId)) fail('connector-invalid-snapshot-record');
  let canonical = false;
  if (record.direction !== 'unknown' && record.provenance.providerMessageId
      && record.provenance.providerChatId === record.conversation.externalId) {
    try {
      canonical = record.externalId === whatsappExternalId(record.conversation.externalId,
        record.provenance.providerMessageId, record.direction, record.sender);
    } catch { canonical = false; }
  }
  if (!canonical) {
    const identity = record.provenance.archiveIdentity;
    const snapshotRowId = JSON.stringify(['whatsapp-backup', manifest.accountId, manifest.snapshotSha256, rowId]);
    if (!rowId || record.externalId !== snapshotRowId
        || !identity || identity.kind !== 'snapshot-row' || identity.collectionId !== manifest.accountId
        || identity.snapshotSha256 !== manifest.snapshotSha256 || identity.sourceRowId !== rowId) {
      fail('connector-invalid-snapshot-identity');
    }
  }
  return record;
}
function validateSnapshotEnvelope(envelope, manifest, config) {
  if (!envelope || envelope.schema !== SCHEMA || envelope.channel !== manifest.channel
      || envelope.accountId !== config.accountId) fail('connector-source-mismatch');
  return validateSnapshotRecord(envelope.record, manifest);
}
function validateEnvelope(envelope, config, now = Date.now()) {
  const { channel, accountId, allowedChats } = config;
  if (!envelope || envelope.schema !== SCHEMA || envelope.channel !== channel || envelope.accountId !== accountId
      || !['whatsapp', 'signal'].includes(channel)) fail('connector-source-mismatch');
  const record = envelope.record;
  if (!record || !required(record.externalId) || !required(record.conversation?.externalId)
      || !['sent', 'received'].includes(record.direction) || typeof record.timestamp !== 'string'
      || !Number.isFinite(Date.parse(record.timestamp))) {
    fail('connector-invalid-record');
  }
  if (!conversationAllowed(record.conversation.externalId, config)) {
    return { withheld: 'outside-authorized-scope' };
  }
  if (channel === 'whatsapp' && record.externalId !== whatsappExternalId(record.conversation.externalId,
    record.provenance?.providerMessageId, record.direction, record.sender)) fail('connector-noncanonical-id');
  if (channel === 'whatsapp' && record.deleted === true) return { withheld: 'unsupported-control-event' };
  if (record.deleted === true) return { ...envelope, record: {
    externalId: record.externalId, conversation: { externalId: record.conversation.externalId },
    timestamp: record.timestamp, sender: record.sender || '',
    direction: record.direction, deleted: true, retentionKnown: true,
    provenance: { acquisition: record.provenance?.acquisition || 'provider-live',
      providerMessageId: record.provenance?.providerMessageId, providerChatId: record.conversation.externalId },
  } };
  if (channel === 'signal') {
    if (record.retentionKnown !== true || typeof record.disappearing !== 'boolean'
        || record.disappearing && !record.expiresAt) return { withheld: 'retention-unknown' };
    if (record.metadata?.viewOnce === true) return { withheld: 'view-once' };
    if (record.expiresAt && !Number.isFinite(Date.parse(record.expiresAt))) fail('connector-invalid-expiry');
    if (record.expiresAt && Date.parse(record.expiresAt) <= now) return { withheld: 'expired' };
    if (typeof record.text !== 'string' || Buffer.byteLength(record.text) > 262144
        || Buffer.byteLength(JSON.stringify(envelope)) > MAX_BYTES) fail('connector-record-too-large');
    return envelope;
  }
  const providerExpiry = record.expiresAt ?? record.provenance?.providerRetention?.expiresAt;
  if (providerExpiry !== undefined && providerExpiry !== null
      && (typeof providerExpiry !== 'string' || !Number.isFinite(Date.parse(providerExpiry)))) {
    fail('connector-invalid-expiry');
  }
  const viewOnce = record.metadata?.viewOnce === true || record.metadata?.lifecycle?.status === 'view-once'
    || record.provenance?.providerRetention?.viewOnce === true;
  if (typeof record.text !== 'string' || Buffer.byteLength(record.text) > 262144) fail('connector-record-too-large');
  const existingRetention = record.provenance?.providerRetention;
  const disappearing = typeof record.disappearing === 'boolean' ? record.disappearing
    : typeof existingRetention?.disappearing === 'boolean' ? existingRetention.disappearing : null;
  const expiresAt = providerExpiry ?? null;
  const retentionKnown = record.retentionKnown === true && disappearing !== null
    && (!disappearing || expiresAt !== null);
  const provenance = record.provenance && typeof record.provenance === 'object' && !Array.isArray(record.provenance)
    ? record.provenance : {};
  const evidence = existingRetention && typeof existingRetention === 'object' && !Array.isArray(existingRetention)
    ? existingRetention : {};
  const metadata = record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
    ? record.metadata : {};
  const otherMetadata = { ...metadata };
  delete otherMetadata.viewOnce;
  const actor = ['self', 'other', 'unknown'].includes(metadata.lifecycle?.actor)
    ? metadata.lifecycle.actor : 'unknown';
  const normalizedMetadata = viewOnce
    ? { ...otherMetadata, lifecycle: { status: 'view-once', actor } } : otherMetadata;
  const normalized = { ...envelope, record: {
    ...record,
    ...(expiresAt ? { expiresAt } : {}),
    retentionKnown,
    disappearing,
    ...(Object.keys(normalizedMetadata).length ? { metadata: normalizedMetadata } : {}),
    provenance: { ...provenance, providerRetention: {
      ...evidence, known: retentionKnown,
      ...(disappearing !== null ? { disappearing } : {}),
      ...(expiresAt ? { expiresAt } : {}),
    } },
  } };
  if (Buffer.byteLength(JSON.stringify(normalized)) > MAX_BYTES) fail('connector-record-too-large');
  return normalized;
}
function conversationAllowed(chat, config) {
  if (config.channel === 'signal' && config.signalScope === 'account') return true;
  return Array.isArray(config.allowedChats) && config.allowedChats.includes(chat);
}

const WHATSAPP_WRAPPERS = [
  ['viewOnceMessageV2Extension', true], ['viewOnceMessageV2', true], ['viewOnceMessage', true],
  ['ephemeralMessage', false], ['documentWithCaptionMessage', false],
];
const WHATSAPP_MEDIA = [
  ['imageMessage', 'image'], ['videoMessage', 'video'], ['audioMessage', 'audio'],
  ['documentMessage', 'document'], ['stickerMessage', 'sticker'],
];
function unwrapWhatsAppMessage(input) {
  let message = input, viewOnce = false;
  for (let depth = 0; depth < 8; depth++) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) break;
    let nested;
    for (const [key, isViewOnce] of WHATSAPP_WRAPPERS) {
      const wrapper = message[key];
      if (!wrapper || typeof wrapper !== 'object' || Array.isArray(wrapper)) continue;
      if (isViewOnce) viewOnce = true;
      if (wrapper.message && typeof wrapper.message === 'object' && !Array.isArray(wrapper.message)) {
        nested = wrapper.message;
      }
      break;
    }
    if (!nested || nested === message) break;
    message = nested;
  }
  return { message, viewOnce };
}
function whatsappMediaMetadata(message) {
  const media = [];
  let messageType;
  for (const [key, type] of WHATSAPP_MEDIA) {
    const payload = message?.[key];
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) continue;
    messageType ||= key;
    const item = { type };
    const mimeType = payload.mimetype ?? payload.mimeType;
    if (typeof mimeType === 'string' && mimeType.length > 0 && mimeType.length <= 200
        && !/[\u0000-\u001f\u007f]/.test(mimeType)) item.mimeType = mimeType;
    const sizeBytes = Number.isSafeInteger(payload.fileLength) ? payload.fileLength : payload.sizeBytes;
    if (Number.isSafeInteger(sizeBytes) && sizeBytes >= 0) item.sizeBytes = sizeBytes;
    media.push(item);
  }
  return { ...(messageType ? { messageType } : {}), ...(media.length ? { media } : {}) };
}
function whatsappEvent(event, config, now = Date.now()) {
  const info = event?.info;
  if (!info || !instant(info.timestamp * 1000) || typeof info.isFromMe !== 'boolean'
      || !jid(info.chat) || !required(info.id)) fail('connector-provider-identity-required');
  if (!config.allowedChats.includes(info.chat)) return { withheld: 'outside-authorized-scope' };
  const direction = info.isFromMe ? 'sent' : 'received', rawMessage = event.message || {};
  const unwrapped = unwrapWhatsAppMessage(rawMessage), message = unwrapped.message;
  const protocol = message.protocolMessage;
  if (protocol) return { withheld: 'unsupported-control-event' };
  const rawRetention = event.athenaRetention;
  if (rawRetention !== undefined && rawRetention !== null
      && (typeof rawRetention !== 'object' || Array.isArray(rawRetention))) {
    fail('connector-invalid-retention-evidence');
  }
  const retention = rawRetention ?? undefined;
  if ((retention?.schema !== undefined && (!Number.isInteger(retention.schema) || retention.schema < 1))
      || (retention?.known !== undefined && typeof retention.known !== 'boolean')
      || (retention?.expiresAt !== undefined && retention.expiresAt !== null
        && (typeof retention.expiresAt !== 'string' || !Number.isFinite(Date.parse(retention.expiresAt))))
      || (retention?.disappearing !== undefined && typeof retention.disappearing !== 'boolean')
      || (retention?.viewOnce !== undefined && typeof retention.viewOnce !== 'boolean')) {
    fail('connector-invalid-retention-evidence');
  }
  const expiresAt = retention?.expiresAt || undefined;
  const disappearing = typeof retention?.disappearing === 'boolean' ? retention.disappearing : null;
  const mediaMetadata = whatsappMediaMetadata(message);
  const viewOnce = retention?.viewOnce === true || unwrapped.viewOnce || message.viewOnce === true
    || WHATSAPP_MEDIA.some(([key]) => message?.[key]?.viewOnce === true);
  const retentionKnown = retention?.schema === 1 && retention.known === true && retention.viewOnce === false
    && disappearing !== null && (!disappearing || Boolean(expiresAt)) && !viewOnce;
  const nativeText = message.conversation ?? message.extendedTextMessage?.text
    ?? message.imageMessage?.caption ?? message.videoMessage?.caption ?? message.audioMessage?.caption
    ?? message.documentMessage?.caption;
  if (nativeText !== undefined && nativeText !== null && typeof nativeText !== 'string') {
    fail('connector-invalid-message-text');
  }
  const text = typeof nativeText === 'string' ? nativeText : '';
  const metadata = { ...mediaMetadata, ...(viewOnce ? { lifecycle: { status: 'view-once', actor: 'unknown' } } : {}) };
  if (typeof nativeText !== 'string' && !viewOnce && !mediaMetadata.messageType) return { withheld: 'unsupported-message' };
  const providerRetention = { known: retentionKnown,
    ...(retention?.schema !== undefined ? { schema: retention.schema } : {}),
    ...(disappearing !== null ? { disappearing } : {}),
    ...(typeof retention?.viewOnce === 'boolean' ? { viewOnce: retention.viewOnce } : {}),
    ...(expiresAt ? { expiresAt } : {}),
  };
  const record = { externalId: whatsappExternalId(info.chat, info.id, direction, info.sender),
    timestamp: new Date(info.timestamp * 1000).toISOString(), direction,
    conversation: { externalId: info.chat, type: info.chat.endsWith('@g.us') ? 'group' : 'direct' },
    sender: info.sender || '', text, retentionKnown,
    disappearing,
    ...(expiresAt ? { expiresAt } : {}),
    ...(Object.keys(metadata).length ? { metadata } : {}),
    participants: jid(info.sender) ? [{ identity: info.sender, role: 'sender', providerIdentity: info.sender }] : [],
    provenance: { acquisition: config.history ? 'provider-history' : 'provider-live',
      providerMessageId: info.id, providerChatId: info.chat, eventTimestamp: info.timestamp, providerRetention },
  };
  return validateEnvelope({ schema: SCHEMA, channel: 'whatsapp', accountId: config.accountId, record }, config, now);
}

function signalEvent(event, config, now = Date.now()) {
  if (event?.account !== config.signalAccount) fail('connector-source-mismatch');
  const envelope = event.envelope;
  if (!envelope) fail('connector-invalid-signal-event');
  const syncMessage = envelope.syncMessage;
  const hasSentSync = syncMessage && typeof syncMessage === 'object' && Object.hasOwn(syncMessage, 'sentMessage');
  const sent = hasSentSync ? syncMessage.sentMessage : null;
  if (hasSentSync && (!sent || typeof sent !== 'object' || Array.isArray(sent))) {
    fail('connector-invalid-signal-event');
  }
  const hasSentEdit = hasSentSync && Object.hasOwn(sent, 'editMessage');
  const sentEdit = hasSentEdit ? sent.editMessage : null;
  if (hasSentEdit && (!sentEdit || typeof sentEdit !== 'object' || Array.isArray(sentEdit)
      || !sentEdit.dataMessage || typeof sentEdit.dataMessage !== 'object' || Array.isArray(sentEdit.dataMessage)
      || sent.remoteDelete)) fail('connector-invalid-signal-event');
  const data = hasSentSync ? hasSentEdit ? sentEdit.dataMessage : sent
    : envelope.editMessage?.dataMessage || envelope.dataMessage;
  if (!data) return { withheld: 'unsupported-message' };
  const sender = envelope.sourceUuid;
  if (!/^[a-f0-9-]{36}$/i.test(sender || '') || !instant(data.timestamp)) fail('connector-provider-identity-required');
  const groupInfo = data.groupInfo || (hasSentSync ? sent.groupInfo : null);
  let chat = groupInfo?.groupId || sender;
  if (hasSentSync) {
    if (typeof envelope.sourceNumber === 'string'
        && phoneIdentity(envelope.sourceNumber) !== config.signalAccount) fail('connector-source-mismatch');
    if (groupInfo) {
      if (!required(groupInfo.groupId)) fail('connector-provider-identity-required');
      chat = groupInfo.groupId;
    } else {
      if (!/^[a-f0-9-]{36}$/i.test(sent.destinationUuid || '')) fail('connector-provider-identity-required');
      chat = sent.destinationUuid;
    }
  }
  if (!conversationAllowed(chat, config)) return { withheld: 'outside-authorized-scope' };
  if (hasSentEdit && data.remoteDelete) fail('connector-invalid-signal-event');
  let deleted = Boolean(data.remoteDelete);
  const target = hasSentSync
    ? hasSentEdit ? sentEdit.targetSentTimestamp : deleted ? data.remoteDelete.targetTimestamp : data.timestamp
    : deleted ? data.remoteDelete.targetTimestamp : envelope.editMessage?.targetSentTimestamp || data.timestamp;
  if (!instant(target)) fail('connector-provider-identity-required');
  let unsafeEditRedaction = false;
  const redactUnsafeEdit = () => {
    if (!hasSentEdit) return false;
    deleted = true;
    unsafeEditRedaction = true;
    return true;
  };
  if (!deleted && hasSentSync && groupInfo && groupInfo.type !== 'DELIVER' && !redactUnsafeEdit()) {
    return { withheld: 'unsupported-control-event' };
  }
  if (!deleted && data.viewOnce === true && !redactUnsafeEdit()) return { withheld: 'view-once' };
  if (!deleted && data.viewOnce !== false && !redactUnsafeEdit()) return { withheld: 'retention-unknown' };
  if (!deleted && (!Object.hasOwn(data, 'expiresInSeconds') || data.expiresInSeconds !== 0)
      && !redactUnsafeEdit()) return { withheld: 'retention-unknown' };
  if (!deleted && (data.isExpirationUpdate || data.isEndSession || data.isProfileKeyUpdate
      || typeof data.message !== 'string') && !redactUnsafeEdit()) return { withheld: 'unsupported-message' };
  const sourcePhone = phoneIdentity(envelope.sourceNumber);
  const destinationPhone = hasSentSync ? phoneIdentity(sent.destinationNumber) : null;
  const participants = [{ identity: sender, role: 'sender', providerIdentity: sender },
    ...(sourcePhone ? [{ identity: sourcePhone, role: 'sender', providerIdentity: sender }] : []),
    ...(hasSentSync && !groupInfo ? [
      { identity: chat, role: 'recipient', providerIdentity: chat },
      ...(destinationPhone ? [{ identity: destinationPhone, role: 'recipient', providerIdentity: chat }] : []),
    ] : [])];
  const record = { externalId: JSON.stringify([chat, sender, target]), timestamp: new Date(target).toISOString(),
    revision: String(data.timestamp), direction: hasSentSync ? 'sent' : 'received', sender,
    conversation: { externalId: chat, type: groupInfo ? 'group' : 'direct' },
    text: deleted ? '' : data.message, deleted, retentionKnown: true, disappearing: false,
    participants,
    provenance: { acquisition: 'provider-live', providerMessageId: String(target), providerChatId: chat,
      providerSenderId: sender, eventTimestamp: data.timestamp,
      retentionEvidence: unsafeEditRedaction ? 'unsafe-sent-edit-redaction'
        : deleted ? 'provider-remote-delete' : { expiresInSeconds: 0, provider: 'signal-cli-json' } },
  };
  return validateEnvelope({ schema: SCHEMA, channel: 'signal', accountId: config.accountId, record }, config, now);
}

function connectorConfig(input) {
  const archiveMode = ['whatsapp-backup-archive', 'signal-backup-archive'].includes(input?.mode);
  if (!input || !['signal', 'whatsapp'].includes(input.channel) || !required(input.accountId)
      || !/^[a-f0-9-]{36}$/i.test(input.sourceId || '') || !path.isAbsolute(input.tokenFile || '')
      || !path.isAbsolute(input.spool || '')
      || input.mode !== undefined && !archiveMode
      || archiveMode && input.mode !== input.channel + '-backup-archive') fail('connector-invalid-configuration');
  const signalScope = !archiveMode && input.channel === 'signal' ? input.signalScope ?? 'selected-chats' : undefined;
  const validChats = Array.isArray(input.allowedChats) && input.allowedChats.length > 0
    && input.allowedChats.length <= 10000 && input.allowedChats.every(required)
    && !input.allowedChats.includes('*');
  if (archiveMode) {
    if (input.allowedChats !== undefined && (!Array.isArray(input.allowedChats) || input.allowedChats.length !== 0)
        || input.signalScope !== undefined || input.signalAccount !== undefined) fail('connector-invalid-configuration');
  } else if (input.channel === 'signal') {
    if (!/^\+[1-9][0-9]{6,14}$/.test(input.signalAccount || '')
        || !['selected-chats', 'account'].includes(signalScope)
        || signalScope === 'account' && input.allowedChats !== undefined
          && (!Array.isArray(input.allowedChats) || input.allowedChats.length !== 0)
        || signalScope === 'selected-chats' && !validChats) fail('connector-invalid-configuration');
  } else if (input.signalScope !== undefined || !validChats) fail('connector-invalid-configuration');
  const endpoint = new URL(input.endpoint);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password
      || endpoint.pathname !== '/api/communication/native/corpus' || endpoint.search || endpoint.hash) {
    fail('connector-private-https-required');
  }
  return { ...input, ...(signalScope ? { signalScope } : {}), archiveMode, endpoint: endpoint.href };
}
function createConnector(input, { fetchImpl = globalThis.fetch, now = Date.now, signal, wait = sleep } = {}) {
  const config = connectorConfig(input);
  async function request(body) {
    const content = JSON.stringify(body);
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      const token = fs.readFileSync(config.tokenFile, 'utf8').trim();
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) fail('connector-invalid-credential');
      const requestSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(35000)])
        : AbortSignal.timeout(35000);
      const response = await fetchImpl(config.endpoint, { method: 'POST', redirect: 'error',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: content, signal: requestSignal });
      signal?.throwIfAborted();
      if (config.archiveMode && response.status === 429 && attempt < 3) {
        const header = response.headers?.get('Retry-After')?.trim();
        const date = header && new Date(header);
        const delay = header && /^\d+$/.test(header) ? Number(header) * 1000
          : date && date.toUTCString() === header ? date.getTime() - now() : NaN;
        // Never shorten a server cooldown to fit the bounded retry budget.
        if (Number.isFinite(delay) && delay > 0 && delay <= 900000) {
          await response.body?.cancel();
          await wait(delay, undefined, { signal });
          continue;
        }
      }
      if (!response.ok) fail('connector-request-rejected-' + response.status);
      const data = await response.json();
      if (!data || typeof data !== 'object') fail('connector-invalid-receipt');
      return data;
    }
  }
  async function authorized() {
    const result = await request({ operation: 'sources' });
    if (!Array.isArray(result.sources)) fail('connector-invalid-receipt');
    const source = result.sources.find(s => s.id === config.sourceId);
    const archiveAuthorized = config.archiveMode && source?.archive?.kind === config.channel + '-backup'
      && source.archive.collectionId === config.accountId
      && source.archive.retention === (config.channel === 'signal' ? 'CONSERVATIVE' : 'FOREVER');
    if (!source || (config.archiveMode ? !archiveAuthorized : source.accountId !== config.accountId)
        || source.type !== config.channel
        || source.enabled !== true || source.ingestionEnabled !== true || source.corpusEnabled !== true
        || source.capabilities?.ingest !== true || source.capabilities?.stableIds !== true
        || !config.archiveMode && config.channel === 'signal' && (source.capabilities?.liveRead !== true
          || source.capabilities?.liveEvents !== true || source.capabilities?.retention !== 'KNOWN')) {
      const error = Object.assign(new Error('connector-source-not-authorized'), {
        code: 'connector-source-not-authorized'
      });
      if (source?.enabled === false) error.purged = purgeSpool();
      throw error;
    }
    return source;
  }
  function files() {
    fs.mkdirSync(config.spool, { recursive: true, mode: 0o700 });
    return fs.readdirSync(config.spool).filter(name => SPOOL_FILE.test(name)).sort();
  }
  function quarantinedFiles() {
    const directory = path.join(config.spool, HISTORY_QUARANTINE);
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory).filter(name => SPOOL_FILE.test(name)).sort();
  }
  function removeQuarantine(name) {
    const directory = path.join(config.spool, HISTORY_QUARANTINE);
    fs.unlinkSync(path.join(directory, name));
    const metadata = path.join(directory, `${name}.retention`);
    if (fs.existsSync(metadata)) fs.unlinkSync(metadata);
  }
  function discardQuarantine(withheld) {
    const names = quarantinedFiles();
    for (const name of names) {
      removeQuarantine(name);
      withheld['historical-unqualified'] = (withheld['historical-unqualified'] || 0) + 1;
    }
    return names.length;
  }
  function purgeSpool() {
    const active = fs.existsSync(config.spool) ? files() : [];
    const quarantined = quarantinedFiles();
    const purged = { active: 0, quarantined: 0 };
    try {
      for (const name of active) {
        fs.unlinkSync(path.join(config.spool, name));
        purged.active++;
      }
      for (const name of quarantined) {
        removeQuarantine(name);
        purged.quarantined++;
      }
    } catch (error) {
      Object.assign(error, { purged });
      throw error;
    }
    return purged;
  }
  function stage(envelope) {
    const checked = validateEnvelope(envelope, config, now());
    if (checked.withheld) return checked;
    if (checked.record.provenance?.acquisition !== 'provider-live') return { withheld: 'historical-unqualified' };
    if (files().length >= 1000) fail('connector-outbox-full');
    const target = path.join(config.spool, `${String(now()).padStart(13, '0')}-${randomUUID()}.json`);
    const temporary = target + '.pending';
    const content = JSON.stringify(checked);
    if (Buffer.byteLength(content) > MAX_BYTES) fail('connector-record-too-large');
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try { fs.writeFileSync(fd, content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, target);
    return { staged: true };
  }
  async function capture(event, history = false) {
    if (history) return { withheld: 'historical-unqualified' };
    await authorized();
    const settings = { ...config, history };
    const envelope = config.channel === 'whatsapp' ? whatsappEvent(event, settings, now()) : signalEvent(event, settings, now());
    return envelope.withheld ? envelope : stage(envelope);
  }
  async function send(records, checkpoint, stream = 'live') {
    if (!Array.isArray(records) || !records.length || records.length > 25) fail('connector-invalid-batch');
    const result = await request({ operation: 'ingest', sourceId: config.sourceId,
      input: { records, checkpoint, stream } });
    if (result.origin !== 'LOCAL_CORPUS' || result.complete !== false || !Array.isArray(result.results)
        || result.results.length !== records.length
        || result.results.some((row, i) => row.externalId !== records[i].externalId || !required(row.id))
        || JSON.stringify(result.checkpoint) !== JSON.stringify(checkpoint)) fail('connector-invalid-receipt');
    return result;
  }
  async function sendArchive(manifest, records, checkpoint, complete) {
    if (!config.archiveMode || !Array.isArray(records) || records.length > MAX_ARCHIVE_RECORDS
        || Buffer.byteLength(JSON.stringify(records)) > MAX_BYTES) fail('connector-invalid-batch');
    const result = await request({ operation: 'archive-import', sourceId: config.sourceId,
      input: { manifest, records, checkpoint, complete } });
    if (result.origin !== 'LOCAL_CORPUS' || result.complete !== false
        || typeof result.snapshotExhausted !== 'boolean'
        || complete === true && result.snapshotExhausted !== true || result.accountHistoryComplete !== false
        || !Array.isArray(result.results) || result.results.length !== records.length
        || result.results.some((row, i) => row.externalId !== records[i].externalId || !required(row.id))
        || JSON.stringify(result.checkpoint) !== JSON.stringify(checkpoint)) fail('connector-invalid-receipt');
    return result;
  }
  async function drain() {
    const lockPath = path.join(config.spool, '.drain.lock');
    files();
    const lock = fs.openSync(lockPath, 'wx', 0o600);
    try {
      const batch = files().slice(0, 25), records = [], retained = [];
      let discardedHistory = 0;
      const withheld = {};
      try {
        const validated = [];
        for (const name of batch) {
          const target = path.join(config.spool, name);
          if (fs.statSync(target).size > MAX_BYTES) fail('connector-record-too-large');
          const saved = JSON.parse(fs.readFileSync(target, 'utf8'));
          const envelope = validateEnvelope(saved, config, now());
          if (envelope.withheld) {
            fs.unlinkSync(target);
            withheld[envelope.withheld] = (withheld[envelope.withheld] || 0) + 1;
            if (saved?.record?.provenance?.acquisition !== 'provider-live') discardedHistory++;
            continue;
          }
          validated.push({ name, target, saved, envelope });
        }
        discardedHistory += discardQuarantine(withheld);
        for (const item of validated) {
          const acquisition = item.saved?.record?.provenance?.acquisition;
          if (item.envelope.record.deleted === true && acquisition !== 'provider-live') {
            fs.unlinkSync(item.target);
            withheld['historical-deletion'] = (withheld['historical-deletion'] || 0) + 1;
            discardedHistory++;
            continue;
          }
          if (acquisition !== 'provider-live') {
            fs.unlinkSync(item.target);
            withheld['historical-unqualified'] = (withheld['historical-unqualified'] || 0) + 1;
            discardedHistory++;
            continue;
          }
          if (records.length && Buffer.byteLength(JSON.stringify([...records, item.envelope.record])) > MAX_BYTES) break;
          records.push(item.envelope.record); retained.push(item.name);
        }
        if (records.length) await authorized();
        if (records.length) {
          await send(records, { lastEvent: retained.at(-1), deliveredAt: new Date(now()).toISOString() });
          for (const name of retained) fs.unlinkSync(path.join(config.spool, name));
        }
      } catch (error) {
        if (Object.keys(withheld).length) Object.assign(error, { withheld });
        if (discardedHistory) Object.assign(error, { discardedHistory });
        throw error;
      }
      return {
        delivered: records.length,
        pending: files().length,
        discardedHistory,
        withheld,
      };
    } finally { fs.closeSync(lock); fs.unlinkSync(lockPath); }
  }
  return { config, authorized, capture, stage, send, sendArchive, drain };
}

module.exports = { SCHEMA, SNAPSHOT_SCHEMA, MAX_BYTES, MAX_ARCHIVE_RECORDS, hash, errorCode, whatsappExternalId, validateEnvelope,
  validateSnapshotManifest, validateSnapshotRecord, validateSnapshotEnvelope, whatsappEvent, signalEvent,
  connectorConfig, createConnector };
