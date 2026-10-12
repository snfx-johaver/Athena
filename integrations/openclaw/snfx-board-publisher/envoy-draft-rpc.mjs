import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { loadSpool, persistSpool } from "./action-consumer.mjs";

const require = createRequire(import.meta.url);
const { validateSource } = require("../../../lib/envoyDraftContract");
export const DRAFT_METHOD = "snfx.envoyDraft.prepare";

export function createDraftRpc({
  runtime, prepare, endpoint, token, trustedDeviceId,
  spoolPath = "/home/node/.openclaw/state/snfx-envoy-draft-rpc-receipts.jsonl",
  fetchImpl = fetch,
}) {
  const active = new Map();
  const pending = new Set();
  let stopped = false;
  let records;
  const hashes = source => createHash("sha256").update(JSON.stringify({
    ...source, action: { ...source.action, lease_expires_at: undefined },
  })).digest("hex");
  const blocked = summary => ({
    status: "blocked", operation: "linkedin.draft", summary,
    errors: ["envoy_authenticated_draft_blocked"],
  });
  async function handler({ params, client, signal, hasCurrentClientAuthority, respond }) {
    let monitor;
    let authorityMonitor;
    let controller;
    let record;
    const authority = () => {
      signal?.throwIfAborted();
      controller?.signal.throwIfAborted();
      if (stopped || typeof hasCurrentClientAuthority !== "function"
          || hasCurrentClientAuthority() !== true) throw new Error("Authenticated draft caller is no longer active");
      const configured = runtime.config.current()?.plugins?.entries?.["snfx-board-publisher"]?.config?.trustedSNFXDeviceId;
      if (configured !== trustedDeviceId) throw new Error("Trusted SNFX draft identity changed");
    };
    try {
      if (!/^[a-f0-9]{64}$/.test(trustedDeviceId || "")
          || client?.connect?.role !== "operator"
          || client?.connect?.device?.id !== trustedDeviceId) {
        throw new Error("Only the configured paired SNFX operator device may prepare a draft");
      }
      if (!params || typeof params !== "object" || Array.isArray(params)
          || Object.keys(params).length !== 2
          || typeof params.action_id !== "string" || typeof params.worker_id !== "string"
          || !/^[a-f0-9-]{36}$/i.test(params.action_id || "")
          || !/^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{2,159}$/.test(params.worker_id || "")
          || Object.keys(params).some(key => !["action_id", "worker_id"].includes(key))) {
        throw new Error("An exact claimed ENVOY action and worker identity are required");
      }
      if (typeof hasCurrentClientAuthority !== "function") {
        throw new Error("Native authenticated caller authority is unavailable");
      }
      authority();
      if (active.size || active.has(params.action_id)) throw new Error("Authenticated draft execution is busy; no duplicate inference was started");
      controller = new AbortController();
      active.set(params.action_id, controller);
      const bounded = AbortSignal.any([
        ...(signal ? [signal] : []), controller.signal, AbortSignal.timeout(120000),
      ]);
      authorityMonitor = setInterval(() => {
        if (bounded.aborted) return;
        try { authority(); } catch (error) { controller.abort(error); }
      }, 100);
      const readSource = async () => {
        authority();
        const response = await fetchImpl(`${endpoint.replace(/\/+$/, "")}/${params.action_id}/source`, {
          method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ worker_id: params.worker_id }),
          signal: AbortSignal.any([bounded, AbortSignal.timeout(10000)]),
        });
        if (!response.ok) throw new Error("Current authorized ENVOY draft source is unavailable");
        if (response.headers?.get("x-snfx-envoy-draft-transport-ready") !== "true") {
          throw new Error("SNFX has not enabled the verified ENVOY draft transport");
        }
        const source = await response.json();
        if (source.action?.id !== params.action_id) throw new Error("Claimed draft identity mismatch");
        validateSource(source.action, source);
        authority();
        return source;
      };
      const source = await readSource();
      const binding = hashes(source);
      records ||= await loadSpool(spoolPath);
      const replay = records.get(params.action_id);
      if (replay) {
        if (replay.binding !== binding || replay.worker_id !== params.worker_id) {
          throw new Error("Durable draft receipt conflicts with this source or worker");
        }
        if (replay.status === "completed") await prepare.verifyBeforeAck({ result: replay });
        authority();
        respond(true, replay);
        return;
      }
      record = { id: params.action_id, worker_id: params.worker_id, binding,
        ...blocked("Draft execution was admitted; an interrupted attempt cannot be inferred again.") };
      await persistSpool(spoolPath, record);
      records.set(params.action_id, record);
      let checking = false;
      monitor = setInterval(async () => {
        if (checking || bounded.aborted) return;
        checking = true;
        try {
          if (hashes(await readSource()) !== binding) throw new Error("Draft source changed during execution");
        } catch (error) {
          controller.abort(error);
        } finally {
          checking = false;
        }
      }, 2000);
      const assertCurrent = async () => {
        bounded.throwIfAborted();
        if (hashes(await readSource()) !== binding) throw new Error("Draft source changed during execution");
      };
      const result = await prepare({ action: source.action, source, signal: bounded, assertCurrent });
      await assertCurrent();
      record = { ...record, ...result };
      await persistSpool(spoolPath, record);
      records.set(params.action_id, record);
      authority();
      respond(true, record);
    } catch (error) {
      if (record && controller && record.status !== "completed") {
        record = { ...record, ...blocked(error.message) };
        await persistSpool(spoolPath, record);
        records.set(record.id, record);
      }
      respond(false, undefined, { code: "UNAVAILABLE", message: error.message });
    } finally {
      clearInterval(monitor);
      clearInterval(authorityMonitor);
      if (controller) {
        active.delete(params.action_id);
        controller.abort(new Error("Authenticated draft request settled"));
      }
    }
  }
  return {
    handler(options) {
      const operation = handler(options);
      pending.add(operation);
      operation.then(() => pending.delete(operation), () => pending.delete(operation));
      return operation;
    },
    async stop() {
      stopped = true;
      for (const controller of active.values()) controller.abort(new Error("Draft plugin transport stopped"));
      await Promise.all([...pending]);
    },
  };
}

export function createDraftBridgeAdapter({ endpoint, token, verifyBeforeAck, fetchImpl = fetch }) {
  const prepare = async ({ action, signal, workerId }) => {
    const response = await fetchImpl(`${endpoint.replace(/\/+$/, "")}/${action.id}/prepare`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ worker_id: workerId }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(130000)]),
    });
    if (!response.ok) throw new Error(`Authenticated ENVOY draft bridge rejected execution (HTTP ${response.status})`);
    const body = await response.json();
    if (!body.result || !["completed", "blocked"].includes(body.result.status)) {
      throw new Error("Authenticated ENVOY draft bridge returned no durable outcome");
    }
    return body.result;
  };
  prepare.verifyBeforeAck = verifyBeforeAck;
  return prepare;
}
