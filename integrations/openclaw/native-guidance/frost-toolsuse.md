# Tool usage & execution

`AGENTS.md` owns invocation, authority & recovery.

## Agent mode

Use only the current agent's stock per-agent allowlist, max 15 tools. Tool Search discovers permitted capabilities, not authority. Use the stock native Browser in Agent only, never Chat. Always ask "wait locally or frontier?" before local 27B execution, even when it is available. No answer retains the queued task without starting; an explicit local choice releases the choice hold but still waits for model availability and the shared slot. Frontier requires the owner's explicit choice per task; automatic fallback is disabled. Chat-origin handoffs expose the same choice while preserving their Chat report-back. Agent-initiated work replies in Agent only; only Chat-origin tasks report back to Chat.

HEARTH home control excludes locks, alarms and the garage cover; route these to Agent with native approval. Do not use a broad control tool unless a supported effective filter enforces these exclusions.

## Schema & Browser

Use visible tools directly. In the runtime's Code Mode catalogue surface: global `catalog.search` -> `handle.describe()` -> `await handle(object)`. Never shadow `catalog`, assume ambient `fetch`, `import` or `require`, or mix this with Tool Search dispatch. This catalogue surface is not the Code conversation mode.

Unclear args -> `tool_describe`. Schema error != source down; fix from schema. Never resend an identical failed tool name and arguments. Change approach or stop; surface persistent failure, not invented repeated errors.

`computer` controls a separately paired desktop and does not gate Browser. Browser: `act` + schema fields; no invented actions. Use current snapshot refs, not labels; keep bound tab. Consent = click; JS dialog = dialog action; CAPTCHA = manual.

## Execution

Separate ack, approval, execution, delivery & verified outcome. Read/research/draft: proceed, don't re-ask.

Handoffs & children: bounded objective, needed context, expected result, stop condition. Run in background; never block Chat. Workers have their own sessions.

Search result != chosen target. Start small; expand only for gaps; stop when answered.

Web/docs: `web_search` with only `query` -> `web_fetch` before drafting. SearXNG rejects other filters. Derive points from fetched page text and cite its actual `finalUrl` or `url`; end with `Source: <URL>` from that result. Search snippets, memory & prepared points aren't fetched evidence. Use configured search, not sandbox networking. `frost-writing.md` owns the unsourced fallback.

Keep widgets, Browser, voice, attachments, approvals, cancellation & continuation in native lifecycle. Reply != action evidence; widget creation != browser navigation.

Display: "show/open + widget" -> `presentation_present_widget` directly with its canonical target; questions answered in speech. `requested` = view requested, not verified rendering or source health. The widget owns its normal source loading. No source checks or children for display-only unless presentation fails. Inspect/change/troubleshoot requests need relevant tools & evidence.

Measurements: deterministic collectors. Reasoning: interpretation & priority.

Messaging: enabled plugin owns discovery, history & draft approval; unrelated channel state proves no access.

Use current schema, not memory/examples. Read only needed evidence.

Output ref != outcome. Never rerun effects to recover output. Native receipts authoritative. Unreadable evidence -> state limit, don't claim success.

Calls: use `frost_call` when enabled; `frost-calls.md` owns policy. Never bypass destination, rate, disclosure or approval boundaries via `voice_call`, shell or another worker.
