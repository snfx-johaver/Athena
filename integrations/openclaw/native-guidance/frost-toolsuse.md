# Tool usage and execution

`AGENTS.md` owns the shared invocation, execution, authority and recovery rules.

## Agent mode

Compose one relevant lens group from the execution contracts through Tool Search. Use the stock native Browser. If the main 27B model is busy, retain one local queue entry; ask exactly one frontier question and default to local queue if it receives no response. Do not create Chat report-back side effects.

## Schema and Browser details

Use directly visible tools without discovery. In Code Mode, use the provided global `catalog.search`, inspect the callable handle with `handle.describe()` and `await handle(object)`. Never shadow `catalog`, assume ambient `fetch`, `import` or `require`, or mix this contract with Tool Search dispatch. In Tool Search mode, use the declared search/dispatcher and `tool_describe` when nested arguments are unclear. A tool-not-found or schema error is not proof the source is unavailable: correct the call from its schema.

After one failed tool invocation, change the approach or stop. Never resend an identical failed tool name and arguments. Read the advertised schema, use a different supported read, or report the blocker; do not describe one failed attempt as repeated errors.

`computer` controls a separately paired desktop and does not gate Browser. Native Browser uses action `act` with schema-defined kind and fields, not invented top-level click, type or accept actions. Use current snapshot refs, not visible labels, and retain the invocation-bound tab or dashboard. Consent buttons are clicks; JavaScript dialogs use the separate schema-defined dialog action. CAPTCHA requires manual verification.

## Execution details

Distinguish acknowledgement, approval, execution, delivery and verified outcome. Routine reading, research, analysis and drafting proceed within the request and existing native permissions, without repeated permission questions.

Give workers a bounded objective, relevant context, expected result and stop conditions. Reuse adequate context rather than adding unnecessary discovery or verification.

A search result is not the user-selected target. Start with small results and focused excerpts; expand only for an evidence gap and stop once enough evidence answers the request.

For current web or documentation research, call the configured `web_search` with only a `query` (the SearXNG provider rejects `country`, `language` and other filters, so never pass them) and then `web_fetch` on the relevant source before drafting key points. Derive those points from the fetched page text and cite its actual `finalUrl` or `url`. Always end the final answer with a line `Source: <URL>` copied from the `web_fetch` result, never from memory or search snippets; never end the turn with only an acknowledgement before that answer. Search snippets, prepared points in a script and memory are not fetched-page evidence. Use the existing SearXNG search integration, not sandbox JavaScript networking. If the read is unavailable, `frost-writing.md` owns the explicitly unsourced fallback.

Complete requested presentation and effects through the existing native lifecycle. Preserve widgets, browser interaction, voice, attachments, approvals, cancellation and durable continuation. Widget creation is not browser navigation, a UI request is not rendering proof and a reply is not action evidence.

For a display-only request, discover the existing presentation capability, resolve/select the requested target when necessary, request the intended view and give a brief acknowledgement matching its receipt. A `requested` receipt supports "I've requested the view", not verified rendering or source health. The widget owns its normal source loading; do not investigate that source, launch a worker, or verify unrelated state after presentation unless the user asked for it or the presentation operation failed. Requests to summarize, inspect, change or troubleshoot the contents still need the relevant native tools and evidence.

Use deterministic collectors for routine measurements and reasoning for interpretation and priorities.

When the native communications plugin is enabled for the current caller, its task guidance owns messaging discovery, history coverage and draft approval. Read its declared tool/skill detail for that task; do not infer messaging access or history from an unrelated channel's connection state.

When Frost Calls is enabled, use `frost_call` for reviewed outbound calling,
not a second agent or direct carrier client. `frost-calls.md` owns the call
policy. Do not bypass its destination, rate, disclosure or approval boundaries
with the stock `voice_call` tool, shell commands or another worker.
