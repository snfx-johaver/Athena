import { AsyncLocalStorage } from "node:async_hooks";
import { n as prepareGatewaySessionEntryReadOnlyInWorker } from "./session-utils-store-worker-C2F2s3T3.mjs";
import { c as withSessionEntriesFromStoresInWorker } from "./session-entry-read-runtime-CgqUrGct.mjs";
import { intersectSessionPermissionModes } from "./gateway-caller-context-Be176_GV.mjs";

const effects = new AsyncLocalStorage();
const modes = new Set(["read-only", "guarded", "workspace", "full"]);
const refuse = () => { throw new Error("Plugin effect policy authority is unavailable or no longer current"); };

function validMode(mode) {
	if (mode !== undefined && !modes.has(mode)) refuse();
	return mode;
}

export async function withPluginEffectContext(binding, run) {
	if (!binding.runId || !binding.sessionId || !binding.sessionKey || !binding.agentId
		|| typeof binding.assertCurrent !== "function") refuse();
	const captured = Object.freeze({
		runId: binding.runId,
		sessionId: binding.sessionId,
		sessionKey: binding.sessionKey,
		agentId: binding.agentId,
	});
	let active = true;
	let authority;
	const assertActive = () => {
		if (!active) refuse();
		binding.assertCurrent();
	};
	try {
		assertActive();
		const prepared = await prepareGatewaySessionEntryReadOnlyInWorker({
			cfg: binding.config ?? {},
			key: captured.sessionKey,
			agentId: captured.agentId,
			env: binding.env,
			assertActive,
		});
		assertActive();
		const entry = prepared?.loaded?.entry;
		const plan = prepared?.readPlan;
		if (entry?.sessionId === captured.sessionId && typeof entry.lifecycleRevision === "string"
			&& plan && Array.isArray(plan.reads) && typeof plan.assertCurrent === "function"
			&& typeof plan.selectPrepared === "function") {
			const revision = entry.lifecycleRevision;
			const ceiling = intersectSessionPermissionModes(
				validMode(binding.permissionMode), validMode(entry.permissionMode));
			authority = Object.freeze({
				...captured,
				async withPermissionMode(consume) {
					if (typeof consume !== "function") refuse();
					assertActive();
					plan.assertCurrent();
					await withSessionEntriesFromStoresInWorker(plan.reads, reads => {
						assertActive();
						const current = plan.selectPrepared(reads);
						if (!current || current.sessionId !== captured.sessionId
							|| current.lifecycleRevision !== revision) refuse();
						const mode = intersectSessionPermissionModes(ceiling, validMode(current.permissionMode));
						assertActive();
						const result = consume(mode);
						if (result && typeof result.then === "function") {
							Promise.resolve(result).catch(() => {});
							refuse();
						}
						assertActive();
					});
					assertActive();
					plan.assertCurrent();
				},
				async getPermissionMode() {
					let mode;
					await this.withPermissionMode(value => { mode = value; });
					return mode;
				},
			});
		}
		return await effects.run({ ...captured, authority }, run);
	} finally {
		active = false;
	}
}

export function createPluginPermissionReader(binding) {
	const expected = Object.freeze({ ...binding });
	let captured;
	const resolve = () => {
		if (!captured) {
			const current = effects.getStore();
			if (!current?.authority || ["runId", "sessionId", "sessionKey", "agentId"]
				.some(key => current[key] !== expected[key])) refuse();
			captured = current.authority;
		}
	};
	const reader = async () => {
		resolve();
		return captured.getPermissionMode();
	};
	reader.withCurrent = async consume => {
		resolve();
		return captured.withPermissionMode(consume);
	};
	return reader;
}
