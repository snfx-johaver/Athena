'use strict';

const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { argsHash } = require('../integrations/openclaw/snfx-calls/effect-key.cjs');
const { evaluateSession, SESSION_OK } = require('./sessionGuard');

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
  const native = origin?.nativeSession;
  const callOrigin = origin?.widget === 'calls'
    && Object.keys(origin).length === 4 && UUID.test(origin.conversationId || '')
    && /^[a-f0-9]{64}$/.test(origin.revision || '')
    && native && typeof native === 'object' && !Array.isArray(native)
    && Object.keys(native).length === 3 && /^[a-z0-9_-]{1,80}$/i.test(native.agentId || '')
    && text(native.sessionKey) && native.sessionKey.startsWith(`agent:${native.agentId}:`)
    && text(native.sessionId);
  const calendarOrigin = origin?.widget === 'calendar'
    && Object.keys(origin).length === 6 && UUID.test(origin.conversationId || '')
    && /^[a-f0-9]{64}$/.test(origin.turnRef || '')
    && /^[a-f0-9]{64}$/.test(origin.reviewHash || '')
    && typeof origin.execution === 'boolean'
    && (origin.language === null || origin.language === 'en' || origin.language === 'nl');
  if (!input || Object.keys(input).some(key => !['actionId', 'idempotencyKey', 'taskId', 'tool', 'args', 'guardArgs'].includes(key))
      || !UUID.test(input.actionId || '') || !text(input.idempotencyKey) || !text(input.taskId)
      || !input.args || typeof input.args !== 'object' || Array.isArray(input.args)
      || !(callOrigin || calendarOrigin)
      || !(origin.widget === 'calls' && input.tool === 'twilio.call'
        || origin.widget === 'calendar' && ['calendar.create', 'calendar.update', 'calendar.delete'].includes(input.tool))
      || origin.widget === 'calendar' && (!input.guardArgs || typeof input.guardArgs !== 'object' || Array.isArray(input.guardArgs))
      || origin.widget === 'calls' && input.guardArgs !== undefined) fail('invalid-widget-action');
  return snapshot({ actionId: input.actionId, idempotencyKey: input.idempotencyKey, taskId: input.taskId,
    tool: input.tool, args: input.args, guardArgs: input.guardArgs ?? null, origin });
}

async function authenticatedOwner(client, request, ownerPrincipal) {
  const configured = ownerPrincipal();
  if (typeof configured !== 'string' || !configured.startsWith('admin:') || !UUID.test(configured.slice(6))) {
    fail('widget-owner-unconfigured');
  }
  if (!request || !text(request.sessionID) || request.aborted || request.socket?.destroyed
      || evaluateSession(request) !== SESSION_OK || request.session.userId !== configured
      || !text(request.session.username) || !Number.isInteger(request.session.credentialVersion)) {
    fail('widget-owner-required');
  }
  const sessionId = request.sessionID;
  const { rows } = await client.query(`SELECT sess FROM user_sessions
    WHERE sid=$1 AND expire > clock_timestamp() FOR SHARE`, [sessionId]);
  const session = rows[0]?.sess;
  if (evaluateSession({ session }) !== SESSION_OK || session.userId !== configured
      || session.username !== request.session.username
      || session.credentialVersion !== request.session.credentialVersion) fail('widget-owner-required');
  const owner = await client.query(`SELECT id FROM admin_users WHERE id=$1 AND username=$2
    AND credential_version=$3 AND NOT must_change_credentials FOR SHARE`,
  [configured.slice(6), session.username, session.credentialVersion]);
  if (!owner.rows.length || request.sessionID !== sessionId || request.aborted || request.socket?.destroyed
      || evaluateSession(request) !== SESSION_OK || request.session.userId !== configured
      || request.session.username !== session.username
      || request.session.credentialVersion !== session.credentialVersion) fail('widget-owner-required');
  return { id: configured.slice(6), username: session.username, credentialVersion: session.credentialVersion,
    sessionHash: digest(sessionId) };
}

function createFrostWidgetReceipts({ getPool, ownerPrincipal = () => process.env.KEEPER_REVIEW_OWNER_USER_ID }) {
  async function authorize(request) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      await authenticatedOwner(client, request, ownerPrincipal);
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
      const owner = await authenticatedOwner(client, request, ownerPrincipal);
      if (expectedSessionHash !== undefined && owner.sessionHash !== expectedSessionHash) fail('widget-owner-required');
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
      const current = await authenticatedOwner(client, request, ownerPrincipal);
      if (current.id !== owner.id || current.username !== owner.username
          || current.credentialVersion !== owner.credentialVersion || current.sessionHash !== owner.sessionHash) {
        fail('widget-owner-required');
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

async function lockWidgetReceipt(client, { request, receipt, origin }, input,
  ownerPrincipal = () => process.env.KEEPER_REVIEW_OWNER_USER_ID) {
  if (!receipt || !UUID.test(receipt.id || '') || !TOKEN.test(receipt.token || '')
      || Object.keys(receipt).length !== 2) fail('widget-receipt-unavailable');
  const action = binding(input, origin);
  const owner = await authenticatedOwner(client, request, ownerPrincipal);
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
