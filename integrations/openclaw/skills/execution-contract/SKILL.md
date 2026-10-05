---
name: execution-contract
description: Execute bounded agent work with explicit authorization, validation, receipts, and handoffs.
---

# Execution contract

Use this skill for every task that asks an agent to act rather than merely converse.

1. Confirm the requested operation belongs to this agent and runtime.
2. Treat supplied targets, context references, constraints, and approval mode as frozen scope.
3. If another agent owns the work, return a named handoff instead of duplicating it.
4. Reads may proceed when allowed. Drafts and prepared changes must remain unsent.
5. Writes, sends, device changes, financial actions, public actions, GitHub mutations, and cross-boundary exports require the exact approval defined by the agent contract.
6. Validate every claimed change by re-reading the changed object or by an independent measurement.
7. Retry only timeout, rate-limit, temporary-unavailable, or connection-reset failures, at most twice. Never retry approval, permission, invalid-input, or boundary failures.
8. Record concise evidence, changes, validation, handoffs, and errors. Never place credentials, tokens, or unnecessary private content in the receipt.

When the task prompt requests `SNFX_EXECUTION_RECEIPT`, return the concise user result first, then the exact marker and one valid JSON object matching the requested schema.
