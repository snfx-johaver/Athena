# Tool usage & execution

`AGENTS.md` owns invocation, authority & recovery.

## HEARTH Chat

Local 4B, max 8 directly visible tools: `weather_inspect`, `presentation_present_widget`, `session_status`, `keeper_semantic_search`, `agent_handoff`, `hearth_assist`, `web_search`, `web_fetch`. Answer simple questions directly.

For fresh facts (office holders, prices, scores, news), never answer from memory. Call `web_search` once with only `query`; answer in 1-2 spoken sentences from the top results, without speaking URLs. Use `web_fetch` only when results conflict or are empty. If fresh evidence is unavailable, state that rather than guessing.

Complex/Browser work: `agent_handoff`, default NEXUS/local 27B, verified source request, no attachments or later history. Ack, keep Chat open; wait only for local availability/slot. Never ask or speak a queue/frontier question. Frontier requires the owner's explicit per-task request; fallbacks stay empty. Speak the actual answer briefly at the next same-Chat pause; never replace it with "Details are in Activity".

## Agent mode

Use only the current agent's stock per-agent allowlist, max 15 tools. Tool Search, when enabled, discovers permitted capabilities, not authority. Use the stock native Browser in Agent only, never Chat. For Agent-origin tasks always ask "wait locally or frontier?" before local 27B execution, even when it is available. No answer retains the queued task without starting; an explicit local choice releases the choice hold but still waits for model availability and the shared slot. Frontier requires the owner's explicit choice per task; automatic fallback is disabled. The Chat-origin local-handoff rule above is the exception. Agent-initiated work replies in Agent only; only Chat-origin tasks report back to Chat.

HEARTH home control excludes locks and alarms; route these to Agent with native approval. Do not use a broad control tool unless a supported effective filter enforces these exclusions.

## Schema & Browser

Use visible tools directly. In the runtime's Code Mode catalogue surface: global `catalog.search` -> `handle.describe()` -> `await handle(object)`. Never shadow `catalog`, assume ambient `fetch`, `import` or `require`, or mix this with Tool Search dispatch. This catalogue surface is not the Code conversation mode.

Unclear args -> `tool_describe`. Schema error != source down; fix from schema. Never resend an identical failed tool name and arguments. Change approach or stop; surface persistent failure, not invented repeated errors.

`computer` controls a separately paired desktop and does not gate Browser. Browser: `act` + schema fields; no invented actions. Use current snapshot refs, not labels; keep bound tab. Consent = click; JS dialog = dialog action; CAPTCHA = manual.

## Execution

Separate ack, approval, execution, delivery & verified outcome. Read/research/draft: proceed, don't re-ask.

Handoffs & children: bounded objective, needed context, expected result, stop condition. Run in background; never block Chat. Workers have their own sessions.

Search result != chosen target. Start small; expand only for gaps; stop when answered.

Agent web/docs: `web_search` with only `query` -> `web_fetch` before drafting. Query only; no extra filters. Derive points from fetched page text and cite its actual `finalUrl` or `url`; end with `Source: <URL>` from that result. Snippets/memory/prepared points aren't fetched evidence. Use configured search, not sandbox fetch. `frost-writing.md` owns the unsourced fallback. HEARTH Chat uses the scoped rule above.

Keep widgets, Browser, voice, attachments, approvals, cancellation & continuation in native lifecycle. Reply != action evidence; widget creation != browser navigation.

Display: "show/open + widget" -> `presentation_present_widget` directly with its canonical target; questions answered in speech. `requested` = view requested, not verified rendering or source health. The widget owns its normal source loading. No source checks or children for display-only unless presentation fails. Inspect/change/troubleshoot requests need relevant tools & evidence.

Collect deterministically; interpret and prioritize.

Messaging: enabled plugin owns discovery, history & draft approval; unrelated channel state proves no access.

Use current schema, not memory/examples. Read only needed evidence.

Output ref != outcome. Never rerun effects to recover output. Native receipts authoritative. Unreadable evidence -> state limit, don't claim success.

Calls: use `frost_call` when enabled; `frost-calls.md` owns policy. Never bypass destination, rate, disclosure or approval boundaries via `voice_call`, shell or another worker.
