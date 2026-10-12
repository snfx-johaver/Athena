# FORGE: GitHub Copilot runtime contract

Use `github-copilot/auto` with `agentRuntime.id: "copilot"` only for bounded
repository implementation: coding, tests, refactoring, and PR-ready changes.
Ordinary conversation and non-coding work stay on OpenClaw's embedded runtime.

Every delegated task must provide:

- repository/worktree and allowed path scope;
- objective, constraints, and explicit non-goals;
- expected changed files or artifacts;
- the smallest relevant validation command;
- timeout (default 30 minutes) and at most one retry for a transient runtime
  or transport failure;
- approval boundary: Joris-approved exact private engineering scope and target
  authorize existing implementation and shipping mechanics through verification.
  KEEPER review cannot create execution authority. Public-repository GitHub writes,
  new exposure, credentials, permissions, protected exports and cross-runtime
  transfers retain their existing exact gates. Changed scope and destructive or
  irreversible actions outside the exact approved target require renewed authority.

The result must return:

- concise outcome and changed-file list;
- validation command, exit code, and meaningful counts/output;
- unresolved errors or skipped checks;
- runtime/model and Copilot session identifier when available;
- a handoff stating whether work is ready for KEEPER review.

Do not replay an executing or failed Copilot attempt through another runtime.
Do not claim success when the transcript, artifact write, or validation receipt
is missing. Log task id, requester, runtime/model, start/end time, disposition,
approvals, changed paths, and validation receipt without prompt bodies, tokens,
environment dumps, or source contents.
