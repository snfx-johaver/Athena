import { AsyncLocalStorage } from "node:async_hooks";
import { n as prepareGatewaySessionEntryReadOnlyInWorker } from "./session-utils-store-worker-DXU9dAPH.mjs";
import { intersectSessionPermissionModes } from "./gateway-caller-context-B7uUpcbg.mjs";

const effects = new AsyncLocalStorage();
const modes = new Set(["read-only", "guarded", "workspace", "full"]);
const refuse = () => { throw new Error("Plugin effect policy authority is unavailable or no longer current"); };

function validMode(mode) {
	if (mode !== undefined && !modes.has(mode)) refuse();
	return mode;
}

/** Retain the exact host-selected database, not a copy of the turn's policy. */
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
	let retained;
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
		// Absence is not the same as an existing row with native default permissions.
		if (entry?.sessionId === captured.sessionId && typeof entry.lifecycleRevision === "string"
			&& prepared.readPlan) {
			retained = prepared.readPlan.retainNative();
			const revision = entry.lifecycleRevision;
			const ceiling = intersectSessionPermissionModes(
				validMode(binding.permissionMode), validMode(entry.permissionMode));
			authority = Object.freeze({
				...captured,
				getPermissionMode() {
					assertActive();
					const current = retained.readCurrent();
					if (!current || current.sessionId !== captured.sessionId
						|| current.lifecycleRevision !== revision) refuse();
					const mode = intersectSessionPermissionModes(ceiling, validMode(current.permissionMode));
					assertActive();
					return mode;
				},
			});
		}
		return await effects.run({ ...captured, authority }, run);
	} finally {
		active = false;
		retained?.release();
	}
}

/** Capture on first use inside execution; assembly itself grants no effect authority. */
export function createPluginPermissionReader(binding) {
	const expected = Object.freeze({ ...binding });
	let captured;
	return () => {
		if (!captured) {
			const current = effects.getStore();
			if (!current?.authority || ["runId", "sessionId", "sessionKey", "agentId"]
				.some(key => current[key] !== expected[key])) refuse();
			captured = current.authority;
		}
		return captured.getPermissionMode();
	};
}
