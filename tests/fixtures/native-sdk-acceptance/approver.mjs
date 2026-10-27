// Native operator-approvals client for the disposable fixture. Resolves each
// exec approval request with the next decision in APPROVER_DECISIONS, then
// replays a second resolve of the same id to measure replay handling.
import { t as GatewayClient } from '/app/dist/client-3bxKJdYL.mjs';
import { i as NAMES, r as MODES, t as CAPS } from '/app/dist/client-info-S_xwnr2o.mjs';
import { t as getOperatorApprovalRuntimeToken } from '/app/dist/operator-approval-runtime-token-CKoktWtF.mjs';

const decisions = (process.env.APPROVER_DECISIONS || 'deny,allow-once').split(',');
const log = (...a) => console.log(new Date().toISOString(), ...a);
let client;
let n = 0;

const settle = async (id) => {
  const decision = decisions[n++] ?? 'deny';
  try {
    const r = await client.request('exec.approval.resolve', { id, decision });
    log('RESOLVE', decision, JSON.stringify(r).slice(0, 200));
  } catch (e) { log('RESOLVE-ERR', decision, String(e.message).slice(0, 200)); }
  try {
    const r = await client.request('exec.approval.resolve', { id, decision: 'allow-once' });
    log('REPLAY-RESOLVED', JSON.stringify(r).slice(0, 200));
  } catch (e) { log('REPLAY-ERR', String(e.message).slice(0, 200)); }
};

client = new GatewayClient({
  url: 'ws://127.0.0.1:18789',
  token: process.env.FX_TOKEN,
  approvalRuntimeToken: getOperatorApprovalRuntimeToken(),
  clientName: NAMES.GATEWAY_CLIENT,
  clientDisplayName: 'fixture-approver',
  mode: MODES.BACKEND,
  caps: [CAPS.APPROVALS],
  scopes: (process.env.APPROVER_SCOPES || 'operator.approvals,operator.admin').split(','),
  deviceIdentity: null,
  onHelloOk: () => log('HELLO'),
  onConnectError: (e) => log('CONNECT-ERR', String(e.message).slice(0, 200)),
  onClose: (c, r) => log('CLOSE', c, String(r).slice(0, 120)),
  onEvent: (evt) => {
    const name = evt.event ?? evt.type;
    if (name === 'health' || name === 'update.available' || name === 'tick') return;
    log('EVENT', name, JSON.stringify(evt.payload ?? {}).slice(0, 400));
    if (name === 'exec.approval.requested') {
      const id = evt.payload?.id ?? evt.payload?.approvalId;
      if (id) settle(id);
    }
  }
});
client.start();
setInterval(() => {}, 1000);
