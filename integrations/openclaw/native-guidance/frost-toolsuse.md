# Tool usage and execution

`AGENTS.md` owns the shared invocation, execution, authority and recovery rules.

## Schema and Browser details

Use `tool_describe` when nested arguments are unclear. A tool-not-found or schema error is not proof the source is unavailable: correct the call from its schema and surface a persistent failure instead of retrying unchanged.

Use the current execution schema, not a remembered command or an example from a skill. A complete schema returned by discovery is sufficient; a `describe-required` marker requires describing that exact ID. Read only the evidence needed for the current request, rather than a skill's default full inventory.

An output reference is not an operation outcome. Retrieve needed evidence using its bounded read view; do not rerun an effect to recover output. Retained native receipts remain authoritative. If required evidence cannot be read, state that limitation instead of inferring success.

`computer` controls a separately paired desktop and does not gate Browser. Native Browser uses action `act` with schema-defined kind and fields, not invented top-level click, type or accept actions. Use current snapshot refs, not visible labels, and retain the invocation-bound tab or dashboard. Consent buttons are clicks; JavaScript dialogs use the separate schema-defined dialog action. CAPTCHA requires manual verification.

## Execution details

Distinguish acknowledgement, approval, execution, delivery and verified outcome. Routine reading, research, analysis and drafting proceed within the request and existing native permissions, without repeated permission questions.

Give workers a bounded objective, relevant context, expected result and stop conditions. Reuse adequate context rather than adding unnecessary discovery or verification.

A search result is not the user-selected target. Start with small results and focused excerpts; expand only for an evidence gap and stop once enough evidence answers the request.

Complete requested presentation and effects through the existing native lifecycle. Preserve widgets, browser interaction, voice, attachments, approvals, cancellation and durable continuation. Widget creation is not browser navigation, a UI request is not rendering proof and a reply is not action evidence.

For a display-only request, discover the existing presentation capability, resolve/select the requested target when necessary, request the intended view and give a brief acknowledgement matching its receipt. A `requested` receipt supports "I've requested the view", not verified rendering or source health. The widget owns its normal source loading; do not investigate that source, launch a worker, or verify unrelated state after presentation unless the user asked for it or the presentation operation failed. Requests to summarize, inspect, change or troubleshoot the contents still need the relevant native tools and evidence.

Use deterministic collectors for routine measurements and reasoning for interpretation and priorities.

When the native communications plugin is enabled for the current caller, its task guidance owns messaging discovery, history coverage and draft approval. Read its declared tool/skill detail for that task; do not infer messaging access or history from an unrelated channel's connection state.
