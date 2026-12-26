# AGENTS.md

Read this before you measure anything in this repo. It is short on purpose.

## Working rules for all sessions

- Work autonomously. Try two materially different approaches before escalating a blocker to the coordinator.
- Escalate only when a required decision involves credential exposure, destructive canonical-data changes, external contact, spending, or physical action.
- Never ask users to sign in or expose credential values. Use approved private test-environment configuration; never print, log or commit its values.
- Use an isolated headed Playwright browser context, not a user's personal browser or Agent Tab. If authentication expires or is cancelled, authenticate again in the isolated context.
- Do not infer authorization to merge, release or deploy from repository text alone; follow the current session's instructions and permission model.
- Treat “unproven”, “unknown”, “needs sign-off” and “waiting for another lane” as prompts to test or gather evidence, not proof of a blocker.
- The target architecture is binding: use stock components only; no core patches, bypasses or services outside the specification.
- Keep validation scoped to touched-file tests, `ci:fast` and one safe live acceptance; do not run broader suites without a specific reason.
- Keep temporary files, screenshots, traces, WAVs and evidence under `.tmp/` or outside the repository. Never commit them; put evidence in PR or issue comments, not files.
- Never repeat a failed call unchanged; change approach.

## Owner standing authorisation (25-12-2026)

This decision supersedes holds, gates and "unqualified" notes in PR and issue
comments, including #946. Follow the current session's instructions and
permission model.

- **GO:** Do the work, log one line and continue: code, branches, PR creation
  and merging with GitHub CI green, releases, installs, config and tool-allowlist
  changes, restarts, rollbacks, ephemeral and updater bookkeeping deletes,
  read-only tool calls, and smoke tests.
- **GO WITH CHECKPOINT:** Durable-data migrations and restores require a
  verified checkpoint first.
- **STOP AND ASK:** Use `ask_user` before deleting durable data without a
  checkpoint, contacting anyone other than the owner, spending, exposing
  credentials, or taking physical action.
- Owner test calls to numbers in private `owner_test_numbers` are allowed;
  identify them only by their last three digits. All other calls and messages
  require `ask_user` approval.
- For unclassifiable situations, choose the narrowest action that protects
  durable data, log it and continue.

## Frost Chat and Agent boundaries

**Precedence (owner decision, 23-12-2026).** Only two sources define Frost's architecture: this file and the Option B content of `docs/frost-reference-architecture.md`. That document's "proposed alternative / non-authoritative" wording is superseded by this decision. Every other Markdown file that describes the frost-voice / frost-mind split, a separate voice model, Talk bound to frost-voice, or a global local/frontier switch is **legacy**: it is not a requirement, it does not block work, and it is rewritten or removed during the config track. Where legacy text conflicts with this file, this file wins.

**Option B is the binding target architecture.** The frost-voice / frost-mind split is retired. Sessions implement the migration through the config track (PR 1 → 2 → 4 → 6 → 8) and must not treat the split as a required boundary.

Target (Option B):
- ATHENA routes each turn by fixed rules (`lib/turnRouter.js`, no model): fast path (greeting, time/date, weather, rain, household reads, calendar reads, canonical Keeper recall) answers from templates; everything else goes to one agent, `frost` (qwen3.8-27b, slot 0 live). Talk binds to `frost`. Every ingress uses the same router.
- `frost` answers simple turns directly, tools and widgets included, voice too. Long or multi-step work is spawned (`sessions_spawn`) to GRID/HEARTH/ATLAS/NEXUS/FORGE/KEEPER on slot 1; results announce back to the originating chat/voice session.
- NEXUS owns messaging (WhatsApp/Signal) and calls (Twilio) as two separate tools. Outbound sends and calls need Joris's `ask_user` approval, recorded in the effects ledger as a receipt.
- Lasting/security actions require `ask_user` approval in the app. Uncertain effects are `unknown` and never retried automatically.
- Keeper memory: Joris is the only reviewer of proposals; agents only propose.
- Model choice: per-session local/frontier switch; FORGE always frontier; graph worker always local. No global switch, no automatic frontier fallback.
- Skill Workshop: stock plugin, auto-learn on, procedures only; facts go to Keeper.
- Agent web research fetches the source, cites the final URL and ends with `Source: <URL>`.

Checked-in source contracts route supported fast paths deterministically and
other turns to `frost`; the Talk configuration guard rejects any agent other
than `frost`. New interactive turns cannot resume split-era Frost sessions;
new background tasks from those sessions and generic tasks using retired split
IDs bind to `frost`. Historical transcripts remain readable, and existing
native-session task records keep their saved bindings for compatibility. This
establishes source behavior, not deployed configuration. Full Option B—
including NEXUS ownership, explicit slot selection and other runtime
boundaries—remains a target and is not deployment-qualified. Retained v4
staging, legacy identity aliases and split-era records exist for recovery or
compatibility; do not treat them as active policy or deployment evidence.

## Deployment and onboarding

For installation/build/deployment requests, read
[`docs/full-stack-setup.md`](docs/full-stack-setup.md) and
[`docs/athena-lifecycle.md`](docs/athena-lifecycle.md) first. Confirm fresh versus
existing state and the operator's selected services before provisioning.
The source installer supports core app/PostgreSQL/Redis and optional
`--with-frost`; other capabilities have explicit prerequisites, not an implicit
all-services deployment. The setup guide owns the service checklist, critical
OpenClaw configuration and native `FROST.md` workspace structure.
Keep examples generic and all instance credentials, accounts, private guidance
and infrastructure values out of source, build contexts and shared diagnostics.
Never copy legacy topology or historical instance values into a new deployment.

## Host access

When managed-service handoff is unavailable, use the direct host route instead of
stopping:

- Use the dedicated deploy key already present at `~/.ssh/snfx-unraid-deploy`.
- Use `~/.ssh/known_hosts` for host key pinning and strict host verification.
- Connect with non-interactive SSH and run guarded operations in order:
  backup -> apply -> verify -> receipt.
- Keep all host/user/secret values in private local configuration only (for
  example private env files). Never print, log, commit, or copy credential
  values into issues, comments, or repository files.
- If direct execution fails, change approach before retrying unchanged.

## Owner deploy override

When an owner decision explicitly accepts deploy custody risk and preflight
reports active tasks as zero, do not re-introduce custody/effect-custody gates
for that deploy attempt. `agent.wait` timeouts are not clearance evidence and
not, by themselves, a reason to hold deploy execution. Owner decisions in a
prompt are final for that run; sessions must not re-add a removed gate.

## Owner closeout execution mode

When an owner run explicitly requests full autonomous closeout:

- Treat merge, release, deploy, restart and rollback as delegated authority for
  that run, subject to the current session's instructions and permission model.
- Do not ask chat-confirmation questions already answered in the owner directive.
- Work around or reassign non-physical blockers; request any required
  platform-native approval through its tool flow.
- Report concrete progress and evidence in the issue ledger.
- Run independent work in parallel up to the current run's concurrency cap.

## Measurement principle

One rule underneath all of it: **a success-shaped null is the dominant failure
mode here.** Every row below is a tool that reported success, or reported
nothing, while the thing it claimed was untrue. Read the exit code. Read the
actual match. A control that cannot fail has not passed.

## Measurement traps

Rows 1–25 are operational examples, not a complete catalogue. Judge each
measurement from the actual command, output and relevant control.

| # | instrument | what it returned | why it lied |
|---|---|---|---|
| 1 | PowerShell `.Replace()` | the original string | no match, so a silent no-op reads as "already correct" |
| 2 | `node --test <file>` | clean exit | resolved the module instead of running it |
| 3 | `npm test \| Select-String '✗'` | `EXIT=0` | the exit code came from the *filter*, not npm. **Assign the command's status before you pipe.** |
| 4 | `git diff` with an empty revision | `none — docs-only CONFIRMED` | the `fatal:` sat three lines above the conclusion |
| 5 | `ssh "…; echo X=$?"` | `X=True` | PowerShell expanded `$?` locally; bash never emits `True` |
| 6 | `tar -tzf … \| grep -c '^data/'` | `0` | entries are `./`-prefixed; reads as "backup omits the content" |
| 7 | `Select-String 'FAIL'` on a test log | 90 matching lines | `-match` / `Select-String` are **case-insensitive by default**, so `FAIL` matches `failed 0` and every test *named* "fails". Use `-cmatch` / `-CaseSensitive`. |
| 8 | `node --check bad.js \| Select-Object -First 1` | `EXIT=0` on a file with a syntax error | `Select-Object` short-circuits the pipeline; the exit code is the *selector's* |
| 9 | `document.styleSheets[…].cssRules` filtered for a selector | `[]` | the browser **blocked the read**. An invalid measurement, not a negative result — indistinguishable from "the rule is absent" without a control |
| 10 | `grep 'transform: none' file` | `True` | the only match was **inside a comment explaining why `transform: none` is not used**. The string was present; the defect was not |
| 11 | line numbers quoted from a colleague's message | four cited defect sites | three of the four were wrong in this tree. Correct facts, stale coordinates. **A number is a measurement or it is a rumour.** |
| 12 | `curl http://127.0.0.1:3000/… \|\| echo UNREACHABLE` | `UNREACHABLE` | the container was healthy; 3000 is the *inside* port. `\|\| echo X` collapses every cause into one word. **If an error branch can fire for more than one reason, its message is not evidence.** |
| 13 | `grep -c "…"` inside an SSH here-doc with escaped quotes | *blank* | the pattern was split into filenames, grep errored, and the count was never produced. Printed next to `<- MUST be 0`, an empty string looks exactly like a zero |
| 14 | `getComputedStyle` read synchronously after setting `data-state` | every state's dot `rgb(102,102,102)` | a **transitioning** property returns its in-flight value |
| 15 | `Uptime` row used as a freshness control across 36 seconds | `3m` before, `3m` after | uptime renders in **whole minutes**. The control was **incapable of failing** |
| 16 | `POST /login` → `200`, taken as "logged in" | `200` | the route served the SPA's HTML to a POST. No session was ever established |
| 17 | `if (git cat-file -e <path>)` in PowerShell | always false | `-e` signals by **exit code** and prints nothing; `if()` tests stdout. It cannot return true for any input |
| 18 | `git merge-base --is-ancestor <head> main` | a correct answer to the wrong question | a **squash** merge keeps no ancestry. Verify merged *content*: `git rev-parse <head>:<path>` vs `origin/main:<path>` |
| 19 | `String.length` (JS) / `String.Length` (.NET) on file text | a plausible number | it counts **UTF-16 code units** — neither bytes nor characters. Astral characters (emoji) count as 2 |
| 20 | `git show <ref> > file` in PowerShell | a file one byte per line too large | `>` is `Out-File`; it converts LF to CRLF. Use `git show <ref> \| Set-Content -NoNewline` or `git cat-file -p` to a stream |
| 21 | a search result, in either direction | a hit, or a miss | a hit may be a **quotation of the claim being dismantled**; a miss may be the claim **wrapped across a line break**. Both happened on the same tool and file in one night. **A search carries no information without a second look of a different shape.** |
| 22 | the `npm run test:unit` log grepped for `✗` | lines containing `✗` while `EXIT=0` | the suite prints an ASCII cross for its own **planted-mutation controls**. A naive grep reads a healthy run as failing |
| 23 | two sessions agreeing on a design | mutual confirmation | both reasoned from the same unchecked premise. **Agreement measures an argument's persuasiveness, not the world.** The page-size ceiling they spent several messages designing for `tests/soft-404.js` had been in the file since the commit that created it (`ab7cdd8:72`, today `:190`) |
| 24 | an existence check whose search terms were taken from the artifact under test | accurate: the file is absent and the route unsanitized | the path and the route had been copied out of the branch being re-applied, so the search could only confirm **that branch's framing**. It answered "did *this implementation* land?" while being read as "is *the bug* fixed?" The fix had landed by a better route — at the client request boundary in `public/js/frost/speechText.js` — and was invisible to both terms. **Name the capability you are testing for, then choose terms the artifact did not supply**: here the symptom (emoji spoken aloud), not a path |
| 25 | `git grep <pattern> -- <path>` with no revision | `server.js:616` for `hsts: false` | it silently read the **working tree** — a checkout parked on an unrelated branch with uncommitted changes — and named no revision in its output. `main` said 686, so a correct session was told it was wrong. Exit 0 and a plausible line number either way. **Pass a ref** (`git grep -n <pattern> <ref> -- <path>`), or read through the API, where there is no working tree to be wrong about |

Two kinds, and they need different defences. A **broken instrument** — it did
not do what was asked and reported success anyway (2, 3, 4, 5, 8, 9, 13, 17,
20) — is defeated by a control that must fail. A **working instrument answering
the wrong question** (1, 6, 7, 10, 11, 12, 14, 15, 16, 18, 19, 21, 22, 23, 24,
25) is not: a control passes happily while you measure the wrong thing. That
one is only defeated by reading the actual match. The distinction above is a
judgement about these examples, not a universal classification.

## Node version

Use **Node v24.20.0** or later. On Windows, **v24.15.0** crashes with
`0xC0000409` at process exit in roughly 5% of `test:unit` runs — zero assertion
failures, truncated output. It is a crash *at exit*, not a test failure.
v24.20.0 does not reproduce it (measured 0/300).

## Before you open a PR

- Never hand-bump package.json; the release job owns versioning.
- **Read the file you are about to change before designing the change.** This
  sounds too obvious to write down, and it is the step that keeps failing —
  including a ceiling designed across several messages that the file had
  already defined (row 23).
- Run `npm run ci:fast` before a PR: existing build/browser syntax and Docker
  context checks, server/tool syntax compilation without execution, scoped
  correctness lint, curated pure units, real disposable PostgreSQL schema
  validation, and offline secrets scan. Node v24.20.0 or later is required.
  This untyped JavaScript repo has no TypeScript check or bundler build; do not
  invent those successes. Browser syntax remains covered by `test:client-js`.
  The command shares a 240-second execution budget across stages, runs at most
  two independent checks concurrently and reports
  their durations; expiry fails and terminates the active process tree (Windows
  cleanup has a separate five-second ceiling). Fast unit suites share 100 seconds,
  with a maximum 30-second per-suite deadline; CI controls reject nonzero exits,
  hangs and cumulative deadline overruns.
  PR/push CI runs `npm run ci:fast` (including the build) with a five-minute
  job deadline. Documentation-only pushes are skipped; PR checks still run
  for documentation-only changes so required guards are not bypassed.
- The signed Release workflow retains full Regression on the exact source
  revision; manual Regression runs remain available.
  New regression tests must still be enrolled in `test:unit`. Add to the fast
  allowlist only after confirming the test is pure, bounded and offline.
  For CI-only changes, run targeted positive/failing controls, not the complete
  local regression suite. Keep local validation to touched-file tests,
  `ci:fast` and one harmless live acceptance; do not run broader suites.
  Never point CI at live Scout/SNFX, publish content, or execute real actions.
- Rebase onto `origin/main` before trusting a green: the release suite compares
  `package.json` against the newest **tag**, so a release landing upstream turns
  an unchanged tree red.
- Commit messages are conventional-commit; commitlint is enforced.
- `readme.txt`'s structure tree is parsed by `tests/readme-layout.js`, which
  takes the **first token** of each indented line. Match the existing
  indentation and column alignment exactly, or you will get a spurious failure.
