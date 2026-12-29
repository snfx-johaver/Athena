'use strict';

const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { argsHash } = require('../integrations/openclaw/snfx-calls/effect-key.cjs');
const { evaluateSession, SESSION_OK } = require('./sessionGuard');
const { verifyOwnerAccount } = require('./ownerAccount');

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const digest = value => createHash('sha256').update(value).digest('hex');
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 1024
  && !/[\u0000-\u001f\u007f]/.test(value);
const fail = code => { throw Object.assign(new Error(code), { code }); };

function snapshot(value) {
  function check(item, depth) {
    if (depth > 20) fail('invalid-widget-action');
    if (item === null || typeof item === 'string' || typeof item === 'boolean'
        || typeof item === 'number' && Number.isFinite(item)) return;
    if (Array.isArray(item)) return item.forEach(child => check(child, depth + 1));
    if (!item || Object.getPrototypeOf(item) !== Object.prototype) fail('invalid-widget-action');
    for (const [key, child] of Object.entries(item)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) fail('invalid-widget-action');
      check(child, depth + 1);
    }
  }
  check(value, 0);
  const json = JSON.stringify(value);
  if (!json || Buffer.byteLength(json) > 32768) fail('invalid-widget-action');
  return JSON.parse(json);
}

function binding(input, origin) {
  const calendarOrigin = origin?.widget === 'calendar'
    && Object.keys(origin).length === 6 && UUID.test(origin.conversationId || '')
    && /^[a-f0-9]{64}$/.test(origin.turnRef || '')
    && /^[a-f0-9]{64}$/.test(origin.reviewHash || '')
    && typeof origin.execution === 'boolean'
    && (origin.language === null || origin.language === 'en' || origin.language === 'nl');
  if (!input || Object.keys(input).some(key => !['actionId', 'idempotencyKey', 'taskId', 'tool', 'args', 'guardArgs'].includes(key))
      || !UUID.test(input.actionId || '') || !text(input.idempotencyKey) || !text(input.taskId)
      || !input.args || typeof input.args !== 'object' || Array.isArray(input.args)
      || !calendarOrigin
      || !['calendar.create', 'calendar.update', 'calendar.delete'].includes(input.tool)
      || !input.guardArgs || typeof input.guardArgs !== 'object' || Array.isArray(input.guardArgs)) fail('invalid-widget-action');
  return snapshot({ actionId: input.actionId, idempotencyKey: input.idempotencyKey, taskId: input.taskId,
    tool: input.tool, args: input.args, guardArgs: input.guardArgs ?? null, origin });
}

const refuseOwner = reason => {
  throw Object.assign(new Error('widget-owner-required'), { code: 'widget-owner-required', ownerReason: reason });
};

async function authenticatedOwner(client, request) {
  if (!request || !text(request.sessionID) || request.aborted || request.socket?.destroyed) refuseOwner('session-stale');
  const sessionId = request.sessionID;
  const live = { userId: request.session?.userId, username: request.session?.username,
    credentialVersion: request.session?.credentialVersion, linkedAdminId: request.session?.linkedAdminId,
    microsoftOwnerGeneration: request.session?.microsoftOwnerGeneration,
    microsoftIssuer: request.session?.microsoftIdentity?.issuer,
    microsoftSubject: request.session?.microsoftIdentity?.subject };
  let owner;
  try { owner = await verifyOwnerAccount(client, { session: request.session, sessionId }); }
  catch (error) {
    if (error.code === 'owner-account-required') refuseOwner(error.ownerReason);
    throw error;
  }
  if (request.sessionID !== sessionId || request.aborted || request.socket?.destroyed
      || evaluateSession(request) !== SESSION_OK || request.session.userId !== live.userId
      || request.session.username !== live.username
      || request.session.credentialVersion !== live.credentialVersion
      || request.session.linkedAdminId !== live.linkedAdminId
      || request.session.microsoftOwnerGeneration !== live.microsoftOwnerGeneration
      || request.session.microsoftIdentity?.issuer !== live.microsoftIssuer
      || request.session.microsoftIdentity?.subject !== live.microsoftSubject) refuseOwner('session-stale');
  return { ...owner, sessionHash: digest(sessionId) };
}

function createFrostWidgetReceipts({ getPool }) {
  async function authorize(request) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      await authenticatedOwner(client, request);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async function issue(request, input, origin, { expectedSessionHash, notAfter } = {}) {
    const action = binding(input, origin);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const owner = await authenticatedOwner(client, request);
      if (expectedSessionHash !== undefined && owner.sessionHash !== expectedSessionHash) refuseOwner('session-stale');
      if (notAfter !== undefined && (!Number.isFinite(notAfter) || Date.now() >= notAfter)) fail('widget-review-expired');
      const id = randomUUID(), token = randomBytes(32).toString('base64url');
      await client.query(`INSERT INTO frost_widget_receipts
        (id,token_hash,owner_id,owner_username,credential_version,session_hash,action_id,widget,binding_hash,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp() + interval '2 minutes')`,
      [id, digest(token), owner.id, owner.username, owner.credentialVersion, owner.sessionHash,
        action.actionId, action.origin.widget, argsHash(action)]);
      await client.query('INSERT INTO audit_log(username,action,details,ip) VALUES ($1,$2,$3,$4)',
        [owner.username, 'frost.widget.approval', JSON.stringify({ receiptId: id, actionId: action.actionId,
          widget: action.origin.widget, bindingHash: argsHash(action) }), request.ip || null]);
      const current = await authenticatedOwner(client, request);
      if (current.id !== owner.id || current.username !== owner.username
          || current.credentialVersion !== owner.credentialVersion || current.sessionHash !== owner.sessionHash) {
        refuseOwner('session-stale');
      }
      if (notAfter !== undefined && Date.now() >= notAfter) fail('widget-review-expired');
      await client.query('COMMIT');
      return { id, token };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  return { authorize, issue };
}

async function lockWidgetReceipt(client, { request, receipt, origin }, input) {
  if (!receipt || !UUID.test(receipt.id || '') || !TOKEN.test(receipt.token || '')
      || Object.keys(receipt).length !== 2) fail('widget-receipt-unavailable');
  const action = binding(input, origin);
  const owner = await authenticatedOwner(client, request);
  const { rows } = await client.query(`SELECT id FROM frost_widget_receipts
    WHERE id=$1 AND token_hash=$2 AND owner_id=$3 AND owner_username=$4 AND credential_version=$5
      AND session_hash=$6 AND action_id=$7 AND widget=$8 AND binding_hash=$9
      AND consumed_at IS NULL AND expires_at > clock_timestamp() FOR UPDATE`,
  [receipt.id, digest(receipt.token), owner.id, owner.username, owner.credentialVersion, owner.sessionHash,
    action.actionId, action.origin.widget, argsHash(action)]);
  if (!rows.length) fail('widget-receipt-unavailable');
  return { id: rows[0].id, ownerId: owner.id };
}

module.exports = { createFrostWidgetReceipts, lockWidgetReceipt, widgetEffectBinding: binding };
