# Frost Command Center — Architecture and Rollback Plan (snfx.nl 5.0.0)

Retired model identities are redacted. Historical measurements below describe
the original deployment, not a replacement model.

Status: **implemented.** Sections 0–19 were written before any code, as the
spec requires, and have been left as they were written. Where implementation
proved a plan wrong, the correction is recorded rather than the original
quietly edited (apart from model-identity redaction) — decision 6 is the clearest
example, and the disagreement is
more useful than a tidy document would have been.

Baseline audited: commit `cb48676` (`chore(release): 4.24.0`), tag `pre-snfx-5.0`.

Everything in this document was read out of the running code and the running
production host. Where documentation and code disagreed, the code won and the
discrepancy is recorded.

---

## Audit findings, and where each one ended up

The audit produced fourteen findings. This table is the map from those to the
commits that resolved them, so nothing quietly disappears.

| | Finding | Outcome |
| --- | --- | --- |
| P1 | Four independent `getUserMedia` calls | Fixed — `AudioHub`, reference counted |
| P2 | Training/test split leaked across recordings | Fixed — `GroupShuffleSplit` |
| P3 | Windows overlapping a wake word edge labelled positive | Fixed — `window_labels()` |
| P4 | Positive class weight computed but never passed to the loss | Fixed — `pos_weight` |
| P5 | Wake word ONNX graphs untracked, present only on the NAS | Fixed — tracked and hash-verified |
| P6 | Detection threshold 0.5, not the tuned 0.85 | Fixed |
| P7 | `sttUrl` leaked a LAN address to the browser | Fixed |
| P8 | Loader hid on a timer, not on assets loading | Fixed |
| P9 | Serial generate → synthesise → play, and a flat 2000 ms hangover | Both fixed |
| P10 | `onAudioLevel` reported from two places | Fixed |
| P11 | Dead `_recordingStartTime` | Removed |
| P12 | `models-alternative` 127 MB, one file referenced | **Deferred** — see decision 6 |
| P13 | Reasoning tokens generated and discarded unread | Fixed — measured, 1.9 s |
| P14 | Cold start after model eviction | Fixed — `modelWarmer` |

## What shipped, and what it is worth

| Change | Effect | Evidence |
| --- | --- | --- |
| Reasoning disabled | ~1.9 s per turn | **Measured** on the NAS, 3 runs each way |
| Model kept resident | 2307 ms → 45 ms cold | **Measured** |
| Endpointing split 2000 → 900/2500 ms | ~1.1 s per turn | **Reasoned** from conversational timing |
| Streaming speech | speaks before generation finishes | Unit-tested; **not heard** |
| One microphone | removes 3 redundant streams | Unit-tested; **not observed live** |
| Loader gated on assets | removes the fox pop | Unit-tested; **not seen** |
| Wake word pipeline | measurement is now honest | 32 + 39 checks; **no accuracy figure — see decision 20** |
| Command centre | three modes, off by default | 49 + 35 checks; **never rendered** |

The right-hand column is the important one. This environment has no browser, no
microphone and no way to hear TTS, so "tested" and "verified" are not the same
word here and are not used interchangeably.

---


## 0. Verified production baseline

Recorded twice, because production moved during development. The second row set
is the one that matters for rollback; the first is kept because the tag and
image from it still exist and must not be deleted.

**Baseline as audited (superseded)**

| Item | Value |
| --- | --- |
| Version | 4.24.0 |
| Commit | `cb48676` |
| Branch | `main` |
| Docker image | `snfx-online-snfx-online:latest` |
| Image digest | `sha256:aff60e73b714c9240cb0f18f47db9ac256e2bda592cabdb16b506423540af01c` |
| Image built | 2026-09-03 01:40:22 +0200, 1.71 GB |
| Preserved as | `snfx-rollback:pre-snfx-5.0` (same digest) |
| Recoverable tag | `pre-snfx-5.0` (pushed to origin) |

**Baseline immediately before 5.0 (the rollback target)**

| Item | Value |
| --- | --- |
| Version | 4.24.3 |
| Commit | `083a450` |
| Image digest | `sha256:bf1ac56436ba129ed6d49bb70397d7777f737320d4d3241f0427f7a58875c8a5` |
| Preserved as | `snfx-rollback:pre-snfx-5.0-4.24.3` (same digest) |
| Recoverable tag | `pre-snfx-5.0-4.24.3` (pushed to origin) |
| Re-verified | health 200, homepage 200, `{"status":"ok"}`, container healthy |

**Common to both**

| Item | Value |
| --- | --- |
| Deploy directory | `/mnt/user/appdata/snfx-online` on the UNRAID host |
| Compose | `docker-compose.yml` at the deploy root, `build: .` |
| Container | `snfx-online`, healthy, port `${BIND_ADDR}:9900 -> 3000` |

Note on verifying health from the NAS shell: the port is published to
`192.168.1.5:9900`, not `0.0.0.0`, so `curl localhost:9900` returns nothing and
looks like an outage. Use `curl http://192.168.1.5:9900/api/health`.

**How the commit was verified.** The deploy directory is not a git checkout, so
"which commit is running" cannot be read directly. Instead `git hash-object` was
run on the host for six representative tracked files and compared against
`git ls-tree` at `cb48676`:

```
34f7999c45fcea7a9e324750830621cefe6a31ff  server.js
d20c23657c156e8ec6dc3db9aff7b168a4a075bf  public/js/app.js
3d9f8a78c5f7b41e37968412494648d83f185dc3  public/js/scene.js
d3986dc8a9e075c45fab7b9d327b6f21c211e663  public/js/frost/VoiceController.js
12a2ee65f267c7117f4af420558b6b9f3e24a8f6  lib/postGallery.js
f6139cc3eabb63b6ed23c46c2894d78fa3e8bab9  package.json
```

All six match byte-for-byte. This also proves the deployed tree has LF endings,
i.e. the `core.autocrlf` hazard did not fire on the 4.24.0 deploy.

**Persistent data state.** `./data` is a bind mount and is the live content
store. The repo copies are stale by design (`data/content.json` is 2,931 B in
git, 4,383 B live). `./public/uploads` is likewise a bind mount with 17 files on
the host. Neither may be overwritten by a deploy. Postgres (`snfx-postgres`),
Redis (`snfx-redis`) and the AI services (`ollama`, `voice-snfx-whisper`,
`voice-coqui-xtts`, `voice-kokoro-tts`, `searXNG`, `openclaw`) run as separate,
pre-existing containers and are untouched by this release.

**Environment variables present in production `.env`** (names only):
`ALLOWED_ORIGINS`, `BIND_ADDR`, `FROST_INGEST_TOKEN`, `KOMETA_LOGS_DIR`,
`KOMETA_WORKIT_FILE`, `LOCALAI_API_KEY`, `LOCALAI_BASE_URL`, `PG_DATABASE`,
`PG_HOST`, `PG_PASSWORD`, `PG_PORT`, `PG_USER`, `REDIS_HOST`, `REDIS_PORT`,
`SEARXNG_BASE_URL`, `SESSION_SECRET`.

`FROST_COMMAND_CENTER_ENABLED` is **not** present; absent means disabled, which
is the required default.

---

## 1. Current architecture

Node.js 24 + Express 5, CommonJS, no bundler in the production path. `vite` is a
devDependency and `npm run build` exists, but the Dockerfile never invokes it —
`public/` ships exactly as committed and the browser loads ES modules directly.
**Discrepancy recorded: the presence of a `build` script implies a build step
that production does not perform.**

- `server.js` — a single 141 KB monolith holding every route (64 route
  registrations), the CSP, sessions, CSRF, rate limiting, the WebSocket upgrade
  handler and the boot sequence.
- `lib/` — 23 small, well-factored, individually unit-tested modules. This is
  where new logic belongs; the repo's own convention is "logic in `lib/`, wiring
  in `server.js`".
- `public/js/app.js` (210 KB) — site logic, templates, GSAP.
- `public/js/scene.js` (125 KB) — the Three.js arctic-fox scene.
- `public/js/frost/` — the voice subsystem (`VoiceController.js`,
  `WakeWordDetector.js`, `wake-word-processor.js`, `config.js`).
- `public/ui/styles/tokens.css` — **CSS design tokens already exist** and are the
  correct foundation to extend rather than replace.
- Storage: PostgreSQL (`dal`), Redis + BullMQ (social), and JSON files under
  `data/` for content/settings.
- Auth: session cookie `__snfx_sid`, `requireAuth`, `verifyCsrf`, plus Microsoft
  OAuth. All `/api/ai/*` routes are behind `requireAuth`.
- Rate limiting: `aiLimiter` 30 req/min; WebSocket 120 msg/min and 5 concurrent
  connections per IP.
- Three.js is loaded from `cdn.jsdelivr.net` via import map, and
  `onnxruntime-web` likewise. Both are already allow-listed in the CSP.

## 2. Current voice pipeline

Two independent paths exist, and **the HTTP path is the one that actually
serves users** — the realtime WebSocket path is attempted first but its backing
`AIpipeline` model is not configured in production
(`localaiPipelineModel: ""`), so it falls back.

HTTP path, as implemented today:

```
WakeWordDetector (own getUserMedia + own AudioContext + AudioWorklet)
  -> onDetected -> VoiceController.startRecording()
       -> a SECOND getUserMedia + a SECOND AudioContext + MediaRecorder
       -> RMS silence detection, 2000 ms hangover, 10 s cap
       -> _convertToWav (decode + full OfflineAudioContext re-render)
       -> base64 -> POST /api/ai/transcribe  (waits for the whole result)
       -> POST /api/ai/chat  (SSE, but the text is fully buffered when
          conversationActive, so streaming buys nothing in voice mode)
       -> POST /api/ai/tts   (waits for the entire audio file)
       -> new Audio(blobUrl).play()
       -> setTimeout(400) -> startRecording() again
```

Server side: `/api/ai/transcribe` proxies to faster-whisper,
`/api/ai/chat` proxies to Ollama/LocalAI (or OpenAI), `/api/ai/tts` selects
between Coqui XTTS and Kokoro using the health-first probe in
`lib/ttsProvider.js`. That module is the best-engineered thing in the voice
stack and is the template this release follows for its feature flag.

Wake-word inference is genuine openWakeWord run in-browser:
`melspectrogram.onnx` -> `embedding_model.onnx` -> `frost.onnx`, with
`CHUNK_SIZE=1280`, `MEL_BANDS=32`, `MEL_FRAMES_PER_CHUNK=5`, `MEL_WINDOW=76`,
`MEL_HOP=5`, `N_CONTEXT=16`. These constants are **identical** to
`wakeword/training/preprocess.py`, so the browser and the trainer agree on
feature extraction. That was checked specifically because a mismatch there would
have been the obvious explanation for poor accuracy — it is not the cause, and
changing the feature path would require a retrain for no reason.

## 3. Current chat pipeline

`public/js/app.js` renders the on-site chat and calls `/api/ai/chat` directly,
consuming the SSE stream token by token. `VoiceController._doChat()` duplicates
that logic for the voice path with its own history array. Two independent
histories exist; they never merge. Markdown is rendered through
`lib/frostMarkdown.js`, which has its own DoS test.

## 4. Current OpenClaw integration

**There is none in this repository.** `openclaw` runs as a container on the same
host, alongside an MCP hub and several MCP proxies, but `server.js` contains no
reference to it and no route reaches it. The only "agent"-shaped feature in the
repo is `frost_agents` / `frost_boards`: a private content cockpit whose rows
are pushed in by an external producer via `POST /api/frost/boards`.

**Naming collision — recorded.** That existing feature is *already called*
"Frost Command Center" in `migrate/schema.sql` and in `public/js/app.js`
(`.fcc-*` CSS classes). The 5.0 feature in this spec is a different thing with
the same name. Decision: the existing schema block, route names and `.fcc-*`
classes are **left completely untouched**; the new work uses the `frost-cc-*`
prefix and the `FROST_COMMAND_CENTER_ENABLED` flag. Renaming the old feature
would be exactly the unrelated refactoring the spec forbids.

Consequence for this release: the right rail must show real activity or nothing.
Since no agent/tool activity source exists, the right rail will render only what
the existing pipeline genuinely reports (voice state, service degradation, tool
events if and when a source appears) and will otherwise be **hidden**, per spec
lines 279–280.

## 5. Current deployment process

PR CI (`.github/workflows/ci.yml`) runs fast offline checks; main/manual
`regression.yml` runs the full enrolled suite and local-server integration.
`release.yml` independently auto-cuts a
version bump via `commit-and-tag-version` on push to `main`. Deployment to the
NAS is manual: archive the tracked tree, copy it to
`/mnt/user/appdata/snfx-online`, extract, then
`docker compose up -d --build snfx-online`.

Three hazards are load-bearing and are documented here because the rollback
script must respect them:

1. `data/` is tracked in git *and* bind-mounted as live state. Any extract over
   the deploy directory **must exclude `data/`**.
2. `git archive` honours `core.autocrlf`, which is `true` on the Windows
   checkout, and will silently rewrite the whole tree to CRLF on the Linux host.
   Archives must be produced with
   `git -c core.autocrlf=false -c core.eol=lf archive`.
3. `public/models` (306 MB), `public/audio` (147 MB) and
   `public/models-alternative` (127 MB) are tracked, making a full archive
   ~633 MB. Unchanged asset trees are excluded by pathspec; tar does not touch
   what is not in the archive.

## 6. Components that will be reused

Everything. No new runtime service, no new port, no new database, no new broker,
no new model server, no new agent runtime, and **no new npm dependency**.

Reused directly: Express app and route table; `requireAuth` / `verifyCsrf`;
session cookie; the existing `/api/ai/chat|transcribe|tts|config` routes; the
existing `/api/ai/realtime` WebSocket upgrade path; the Three.js scene and the
fox assets; GSAP; `public/ui/styles/tokens.css`; `lib/ttsProvider.js`'s
`parseFlag` tri-state resolver; `lib/featureDefaults.js`'s merge-stored-over-code
pattern; the settings admin UI; the Docker Compose deployment.

## 7. Problems, risks and duplication discovered

Ordered by severity. Each was proven from the code, not inferred.

**P1 — Duplicate microphone streams and duplicate AudioContexts.**
`WakeWordDetector.initialize()` opens `getUserMedia` + an `AudioContext`.
`VoiceController.startRecording()` opens a *second* `getUserMedia` + a *second*
`AudioContext`. `_startRealtimeMic()` opens a *third* of each. The wake-word
detector is only `pause()`d, never released, so during a conversation two live
capture streams and two-to-three `AudioContext`s coexist. This directly violates
spec lines 345–346 and quality requirements 628–629, and is a plausible
contributor to both wake-word unreliability and perceived latency.

**P2 — The wake-word training pipeline cannot measure itself.**
`wakeword/training/train.py` calls
`train_test_split(X, y, test_size=0.2, stratify=y)` on *individual sliding
windows*. `preprocess.py` emits one window per embedding step, and consecutive
windows share 15 of their 16 embeddings, so near-identical windows from the same
recording land on both sides of the split. Reported validation accuracy and AUC
are therefore optimistic to the point of meaninglessness and do not predict
real-world behaviour. **This is the root problem behind "the wake word is
unreliable": there is currently no way to tell whether a change helps.**

**P3 — Positive-clip label noise.** `preprocess.py::process_directory` labels
*every* 16-embedding window from a positive clip as `1`, including windows that
contain only leading silence, breath or the tail after the word. The classifier
is therefore taught that room tone in a positive recording is the wake word,
which degrades threshold calibration in exactly the way a user experiences as
random firing.

**P4 — `pos_weight` is inert.** `train.py` uses
`nn.BCELoss(weight=torch.tensor([pos_weight]))`. `BCELoss`'s `weight` is a
*per-element* weight, not a positive-class weight; a one-element tensor
broadcasts across every element, so it scales the entire loss by 3.0 and
rebalances nothing. Only `BCEWithLogitsLoss` has a true `pos_weight`.

**P5 — The wake-word ONNX graphs are not reproducible.**
`.gitignore` excludes `public/models/wakeword/*.onnx`, so `melspectrogram.onnx`,
`embedding_model.onnx` and `frost.onnx` are **not in the repository**. They exist
only on the production host, hand-copied on 2026-05-20 and 2026-05-22, and
survive deploys purely because `tar -x` does not delete. `frost.onnx.data` *is*
tracked, because it does not match the `*.onnx` glob — so the weights ship but
the graphs do not. A fresh clone builds an image with a permanently broken wake
word, silently.

**P6 — Production threshold is 0.5, not 0.85.**
`settings.json` has `localaiWakewordThreshold: ""`, so
`/api/ai/config` returns `parseFloat("") || 0.5` = **0.5**, and
`loadVoiceConfig()` overwrites the client's 0.85 default with it. The intended
threshold and the effective threshold differ by a wide margin, in the direction
of more false accepts.

**P7 — An internal LAN address is sent to the browser.**
`/api/ai/config` returns `sttUrl: int.sttUrl || 'http://192.168.1.5:10020'`.
No client code reads it. It is behind `requireAuth`, but it still violates
quality requirement line 635.

**P8 — The loader hides before the fox is loaded.** `#loader` exists and is the
right mechanism, but `hideLoader()` fires on a fixed `setTimeout(..., 400)`
while `GLTFLoader.load()` and `TextureLoader.load()` are un-awaited callbacks.
The live model is `fox.glb` at **8.5 MB**. The loader therefore disappears
roughly 400 ms in, while several megabytes are still in flight — which is
precisely the "fox head and texture load slowly, with a visible pop" defect.
`updateLoader('MODEL READY')` is emitted at construction time and is simply not
true.

**P9 — Serial voice pipeline.** Nothing overlaps. Time-to-first-audio is
`silence_hangover(2000 ms) + wav_re-render + upload + full STT + full LLM +
full TTS`. The SSE stream is deliberately buffered in voice mode
(`if (!this.conversationActive)`), so streaming currently buys nothing.

Combined with P13 and P14, the measured worst case before a user hears anything
is roughly `2000 ms silence wait + 2307 ms cold start + 1900 ms reasoning + STT
+ full LLM + full TTS`. Over six seconds of that is avoidable without changing a
single model.

**P13 — The chat model spends ~1.9 s per turn generating text nobody ever
sees. This is the single largest cause of the slow speech loop, and it was
measured, not estimated.**

`localaiChatModel` was the retired lightweight local model, a *reasoning* model, and nothing in the
request disables reasoning. Ollama returns the chain-of-thought in a separate
`reasoning` field, so Frost does not *speak* its own thinking — spec line 432 is
not violated — but the tokens are still generated, still cost GPU time, and are
then thrown away by every client in the codebase. Nothing in `server.js`,
`app.js`, `VoiceController.js` or `frostMarkdown.js` reads `reasoning`.

Measured against the live service (`http://192.168.1.5:10000`, Ollama 0.33.1,
RTX PRO 4500 Blackwell 32 GB), model warm, three runs each, timing the first
SSE chunk containing a **non-empty** `delta.content`:

| Reasoning | Run 1 | Run 2 | Run 3 |
| --- | --- | --- | --- |
| On (current production behaviour) | 2086 ms | 2003 ms | 1729 ms |
| Off (`reasoning_effort: "none"`) | 23 ms | 29 ms | 29 ms |

On a streamed 400-token voice answer the split was **187 reasoning chunks to 60
content chunks** — 75 % of generation time produced nothing the user can hear.

There is a second, worse failure mode. In a non-streamed 200-token request the
response came back with `finish_reason: "length"` and only ~35 tokens of real
answer, because reasoning had consumed the rest of the budget. Under a token cap
this model can truncate or entirely swallow its own answer.

Two controls were tested. `/no_think` in the system prompt — the
then-documented model soft switch — **does not work** through Ollama's OpenAI-compatible layer;
reasoning was still emitted. Both `reasoning_effort: "none"` on
`/v1/chat/completions` and `think: false` on the native `/api/chat` eliminate it
completely. Since `server.js` already targets `/v1/chat/completions`, the fix is
`reasoning_effort` and needs no endpoint change.

**P14 — Cold-start stall.** The chat model is evicted after roughly an hour
idle; the GPU was observed at 276 MiB with nothing resident. The first request
after eviction cost **2307 ms** before any token, on top of everything else.
Warm short requests complete in **45 ms**. For an assistant used a few times a
day, a large share of real interactions pay this penalty.

**P10 — Duplicate audio-level callback.** `onAudioLevel` is invoked once in the
worklet `onmessage` handler and again inside `_processChunk` for the same chunk.

**P11 — Dead code in `startRecording`.** `this._recordingStartTime` is never
assigned, so `recordingDuration` is computed from `undefined`. The value is
unused, and a correct duplicate check follows it, so this is latent rather than
live — but it is wrong.

**P12 — `public/models-alternative` is 127 MB across 123 files, of which
exactly one (`home/jellyfish.json`) is referenced anywhere in the codebase.**
It is inside `COPY public/ ./public/` and therefore ships in the image.

## 8. Proposed 5.0 user experience

One responsive interface, one state model, three presentation modes.

- **Ambient** — the existing landing page, unchanged in character. The Three.js
  fox remains the anchor. A single restrained status affordance appears near the
  existing voice control; no gauges, no dashboard, nothing that moves for
  decoration.
- **Conversation** — entered by the wake word, by clicking Frost, by focusing
  the existing chat, or by the accessible voice button. The conversation is
  centred and readable. A lightweight energy ring visualises real measured mic
  or TTS amplitude. Explicit state is always legible: `idle`, `arming`,
  `listening`, `transcribing`, `thinking`, `executing`, `speaking`,
  `interrupted`, `degraded`, `error`. Mic, mute, stop and close are visible and
  keyboard reachable. Returning to ambient preserves the transcript.
- **Command centre** — an optional full-screen desktop/4K layout using the same
  components. Left rail: real service status from existing health mechanisms
  only. Right rail: genuine activity only, hidden when there is none. Footer:
  voice state, realtime connection state, measured latency.

Visual direction extends `public/ui/styles/tokens.css` with surface, border,
glow, depth, duration and easing tokens derived from the existing palette.
`prefers-reduced-motion` is honoured throughout.

## 9. Smallest coherent implementation (the vertical slice)

Wake word -> `arming` -> `listening` -> existing STT -> existing
`/api/ai/chat` stream -> existing TTS -> barge-in interruption -> back to
ambient, all rendered through the new state model, with **no backend behaviour
change**. The slice is what proves the state model is real before any layout
work is attempted.

## 10. Files expected to change

New:
- `lib/frostCommandCenter.js` — flag resolution + client bootstrap payload.
- `public/js/frost/FrostState.js` — the shared state machine.
- `public/js/frost/AudioHub.js` — single mic stream / single AudioContext owner.
- `public/js/frost/CommandCenter.js` — the mode UI (lazy-loaded).
- `public/css/frost-command-center.css` — tokens + mode styling (lazy-loaded).
- `scripts/rollback-snfx-5.0.sh`, `scripts/deploy-snfx-5.0.sh`.
- `wakeword/training/evaluate.py` — the honest evaluation harness.
- `docs/frost-command-center.md`, `docs/releases/snfx-5.0.md`,
  `docs/releases/snfx-5.0-rollback.md`.
- Tests under `tests/`.

Modified:
- `server.js` — flag wiring, `/api/frost/command-center` bootstrap, remove the
  `sttUrl` LAN leak, extend `/api/ai/config`.
- `public/js/frost/VoiceController.js` — consume `AudioHub`, emit state, allow
  interruption, remove the duplicate level callback.
- `public/js/frost/WakeWordDetector.js` — accept an injected stream/context.
- `public/js/scene.js` — gate `hideLoader()` on real asset readiness.
- `public/index.html`, `public/ui/styles/tokens.css`, `lib/featureDefaults.js`
  (admin toggle), `package.json`, `CHANGELOG.md`, `.env.example`.
- `wakeword/training/preprocess.py`, `train.py` — correctness fixes.

## 11. Dependencies expected to be added

**None.** No runtime dependency, no devDependency, no new service, no new port.

## 12. Security and privacy implications

- The flag is resolved **server-side only**. The client receives a boolean in a
  bootstrap payload; there is no query-parameter override, so an unauthenticated
  visitor cannot turn the feature on.
- No new routes that are not behind `requireAuth`, except the bootstrap payload,
  which contains one boolean and no configuration.
- `sttUrl` is removed from `/api/ai/config`, closing the LAN-address leak (P7).
- Raw microphone audio is still never retained; the diagnostics added are
  numeric (state, score, timing) and contain no audio.
- Model-generated content continues to go through the existing sanitiser before
  rendering.
- Existing CSP, CSRF, session and rate-limit boundaries are untouched. The new
  CSS/JS are same-origin, so no CSP directive changes.

## 13. Performance implications

- All command-centre CSS/JS is lazy-loaded and only when the flag is on, so the
  flag-off path loads **zero** additional bytes.
- Collapsing three microphone streams into one and three `AudioContext`s into
  one is a net reduction in resident audio resources.
- Gating the loader on real asset readiness does not make `fox.glb` download
  faster; it stops the site from *pretending* it is ready. It changes a visible
  pop into an honest, slightly longer loading state. Actual first-paint bytes
  are unchanged.
- No new continuous GPU work: the energy ring animates only while listening or
  speaking, and not at all under `prefers-reduced-motion`.

## 14. Data migration requirements

**None.** No schema change, no new table, no column change, no migration.
The one new persisted value is an optional boolean inside the existing
`settings.integrations` JSON object in `data/settings.json`. It is additive and
absent-means-default, so 4.24.0 reads the file unchanged and ignores the key.
No existing configuration key is renamed or removed.

## 15. Feature rollback design (Level 1)

Precedence, using the existing `parseFlag` tri-state resolver so that a stored
`false` is honoured rather than falling through:

1. `settings.integrations.frostCommandCenterEnabled` (admin toggle, live —
   `data/` is a bind mount, so this takes effect with **no restart at all**)
2. `process.env.FROST_COMMAND_CENTER_ENABLED`
3. default `false`

Turning it off stops the server emitting the enable flag, so the lazy-loaded
bundle is never requested and the legacy interface runs unchanged. No rebuild,
no restart, no database change, no duplicate services.

## 16. Full-release rollback design (Level 2)

`scripts/rollback-snfx-5.0.sh` retags `snfx-rollback:pre-snfx-5.0` back to
`snfx-online-snfx-online:latest` and recreates the container **without
rebuilding**, so the preserved 4.24.0 image is restored bit-for-bit. It requires
an explicit typed acknowledgement, never prints secrets, reports each step, runs
`/api/health` verification afterwards and exits non-zero on failure. It never
touches `data/` or `public/uploads`. If the image is missing it falls back to
restoring the `pre-snfx-5.0` tree by archive, excluding `data/`, with LF endings
forced.

## 17. Test strategy

Node's built-in assert, one file per behaviour, matching the existing 56-test
convention and added to `npm run test:unit`. Because the repo has no browser
harness, browser-side logic is made testable by extracting it into modules with
no DOM dependency (`FrostState`) and by parsing the client sources and asserting
structural invariants — the pattern `tests/client-js-parse.js` already
establishes. Rollback is tested by asserting the script's safety properties and
by executing the real feature-off path.

## 18. Rollout gates

1. Full unit suite green, including every new test.
2. `npm run test:security` green.
3. Feature-off path proven to produce byte-identical client behaviour to 4.24.0.
4. Feature-on path proven to load and to gate correctly.
5. Rollback script proven safe.
6. Deploy 5.0.0 with `FROST_COMMAND_CENTER_ENABLED=false`.
7. Verify production behaves exactly as 4.24.0 did.

## 19. Abort criteria

Any of: repeated false wake-word activation; wake-word self-trigger from TTS;
microphone lockup; duplicate AI/TTS requests; broken auth; unstable WebSocket;
substantial page-load regression; exposure of secrets or internal endpoints;
flag failure; inability to restore the previous interface. Response: set
`FROST_COMMAND_CENTER_ENABLED=false` (Level 1); if that does not restore
stability, run `scripts/rollback-snfx-5.0.sh` (Level 2).

---

## Decisions taken without consultation

The owner asked to be asked as little as possible. These are the judgement calls
made, and why.

1. **Do not touch the mel/embedding feature path.** It matches the trainer
   exactly. Changing it would require a retrain and is not the cause of the
   accuracy problem.
2. **Do not retrain the model.** The corpus is not present in this worktree and
   the spec forbids fabricating accuracy numbers. Fix the pipeline so a future
   retrain is *measurable* instead.
3. **Track the three ONNX graphs (2.4 MB total).** `frost.onnx.data` is already
   tracked at 610 KB; tracking the graphs makes the build reproducible and
   removes a silent single point of failure. Attribution added to
   `THIRD_PARTY_NOTICES.md`.
4. **Keep the existing "Frost Command Center" DB feature untouched** and
   namespace the new work `frost-cc-*`.
5. **Right rail hidden by default.** No OpenClaw integration exists in this repo,
   and inventing activity would violate spec lines 279–280.
6. **`public/models-alternative` is left exactly as it is — neither deleted nor
   excluded.** This reverses the plan's original intent, and the reversal is
   worth recording. Only `/models-alternative/home/jellyfish.json` is referenced
   (`scene.js:2069`), so 127 MB across 123 files looked like obvious dead weight.
   But `tests/docker-build-context.js` deliberately fails when any file inside a
   `COPY`d directory is excluded by `.dockerignore` — a guard that exists because
   a silently missing asset is exactly the class of bug this release spent a day
   on elsewhere (see decision 12). Excluding the directory would mean relaxing
   that guard for a benefit that turns out to be small: image size affects deploy
   time, not page load, and the fox pop was caused by loader timing rather than
   by bytes on disk. Weakening a correctness guard to save deploy seconds is a
   bad trade. Deferred, deliberately, with the reasoning here so the next person
   does not have to rediscover it.

7. **No Ollama model is added, replaced or removed, despite explicit permission
   to do so.** The owner offered a model change mid-release. It was measured
   rather than assumed, and the measurement says the model is not the problem:
   with reasoning disabled, the retired lightweight local model returns its first token in **23–29 ms**
   warm. The 1.9 s that users experience as "the model is slow" is entirely
   reasoning-mode overhead, and it is removed by one request field. Swapping to a
   smaller model would have masked the real defect, cost quality, and added an
   unnecessary variable to a release that already changes the interface. The
   permission is noted and deliberately unused; `localaiReasoningEffort` is
   exposed as a setting so the decision stays reversible without a code change.

8. **Reasoning is disabled globally, not only for the voice path.** No client in
   this codebase reads the `reasoning` field, so on the text path the tokens are
   equally invisible and equally wasteful. Making the behaviour uniform also
   avoids two chat paths that answer the same question differently. The setting
   allows `none` / `low` / `medium` / `high`, defaulting to `none`.

9. **Cold start is fixed in the application, not on the host.** A warm-up ping
   keeps the model resident from inside the app, so the fix travels with the
   repository and survives a host rebuild. Changing `OLLAMA_KEEP_ALIVE` on the
   NAS would work too, but it is undocumented, invisible to this codebase and
   would silently not apply to a fresh environment.

10. **One microphone, reference counted — not single ownership.** Four code
    paths each called `getUserMedia`. The obvious fix is to give one component
    the stream and have the others ask it, but the consumers genuinely overlap:
    the wake word detector is listening while the recorder records. Reference
    counting is the only model that handles overlap without one consumer's
    teardown deafening another.

    Sample rates are **pooled, not unified**. An `AudioContext`'s rate is fixed
    at construction and the realtime path needs 24 kHz, so a single shared
    context cannot serve everyone. A small pool keyed by rate can.

    This change introduced a second-order bug that is worth recording because it
    is the kind sharing always creates. Once the context is shared it *outlives*
    any individual consumer, so nodes hung off it — an analyser, a processor, a
    source — are no longer torn down when that consumer closes its own context,
    because it no longer has one. Every recording would have left another live
    node in the same graph. Fixed centrally with a `consumerId -> nodes` map and
    disconnect-on-release, rather than by asking each call site to remember.

11. **Mode is derived, never assigned.** `deriveMode()` is pure; `apply()` writes
    the DOM; there is no third path. This codebase has already produced the
    alternative twice — six independent voice booleans, and an audio level
    reported from two places — and the symptom here would be the interface stuck
    full-screen after an interrupted turn.

    The flag is the first check and returns unconditionally, tested against every
    combination of the other inputs. `degraded`, `error` and unknown states
    derive **ambient**, not conversation: announcing a failure full-screen would
    be obnoxious, and a state added in future should degrade towards the quiet
    end rather than the loud one.

12. **Panel state is observed, not reported.** `.open` is toggled from `Frost.js`
    *and* from `app.js`, which is 4,700 lines of legacy this release has no
    business rewriting. Threading a callback through it would mean finding every
    toggle and trusting that no future one is added without it. A
    `MutationObserver` makes the mode a consequence of the panel's actual state —
    the same principle as the pure `deriveMode()`, applied across a module
    boundary that is not ours to change.

13. **The wake word models are tested via `git ls-files`, not `fs.existsSync`.**
    The models were missing from git but present on the NAS build context, which
    still had them from an old `tar -x`. A filesystem check would therefore pass
    on precisely the machine where the problem is invisible, and fail only in CI
    — the worst possible split. Asserting on what git tracks tests the actual
    claim.

14. **The end-of-utterance window is split in two rather than lowered.** A flat
    2000 ms was the largest fixed cost in a voice turn. Simply lowering it would
    have clipped anyone who paused to think before starting. Before speech and
    after speech are different situations and now get different windows: 2500 ms
    (more patient than before) and 900 ms (much less). Named constants, because
    900 ms is the number most likely to want tuning against a real voice and this
    environment has no microphone to tune it with.

15. **Silence is polled on a timer, not on animation frames.** `rAF` is throttled
    hard in background tabs and halted outright in some browsers, so a recording
    started before the user switched tabs would never end itself — the 10 s
    ceiling was quietly load-bearing. A 50 ms interval is frame-rate independent
    and keeps running when hidden.

16. **Line endings are pinned in `.gitattributes` rather than in the deploy
    command.** The CRLF trap was costing real time: `git archive` honours
    `core.autocrlf`, which is `true` on the Windows checkout, so archives arrived
    on the Linux host with CRLF on every text file and shell scripts failed with
    errors that read like corruption. The documented workaround was to remember
    `-c core.autocrlf=false` on every invocation. Remembering is not a control.
    `* text=auto eol=lf` makes it a property of the repository. Verified by
    building an archive *without* the flag and confirming zero CR bytes.

17. **`Release-As:` is wired into the version bump.** The bundled changelog
    writer already recognised the footer; the bump did not, so using it would
    have produced a CHANGELOG and a `package.json` that disagreed silently. This
    mattered because Conventional Commits can only reach a major version through
    `BREAKING CHANGE:` — a claim about compatibility that would have been false
    here. Inventing a breaking change to move a number would have put a permanent
    falsehood in the changelog. The hook prints nothing in the normal case, so
    ordinary releases are unaffected.

18. **The deploy traps are encoded as refusals, not as documentation.** A payload
    containing `data/` is rejected outright rather than warned about, because
    overwriting live content is silent, irreversible and the single most
    destructive mistake available. CRLF payloads are rejected. The running image
    is preserved *before* the build, not after. The container is proved able to
    write both bind mounts — the `EACCES` crash-loop this host suffered was
    invisible to a health check, because the failure only appears when the app
    first tries to write.

19. **The right rail ships empty and hidden.** It is created, and
    `.frost-cc-rail:empty` collapses the grid to one column. There is an
    `openclaw` container on the NAS but `server.js` has no integration with it,
    so anything shown here would be invented. An empty panel with a heading reads
    as broken; an absent one reads as absent.

20. **No accuracy figure is published for the wake word.** The pipeline that
    would produce one was itself the defect — data leakage put windows from the
    same recording on both sides of the split, so any prior number was measuring
    memorisation. A figure from before the fix is meaningless and one from after
    requires a real retraining run on the 371/56 corpus, which this environment
    cannot do. Spec line 376 forbids fabricating one, and a plausible-looking
    number would have been worse than none.


21. **The rollback baseline is 4.24.3, not the `pre-snfx-5.0` tag.** Production
    moved while 5.0 was being built: 4.24.1 and 4.24.2 (docs/chore) and 4.24.3
    (the `/api/posts` shape correction) all shipped after the tag was cut. The
    tag and its image were preserved as instructed and are *not* deleted, but
    they stopped being the thing production was running, so rolling back to
    them would have silently reverted three shipped releases along with 5.0 —
    a rollback that causes a second incident. Added `pre-snfx-5.0-4.24.3`
    (commit `083a450`) and preserved `snfx-rollback:pre-snfx-5.0-4.24.3`
    (`sha256:bf1ac56436ba`) as the real target. The rollback script now reads
    `ROLLBACK_IMAGE`, `BASELINE_TAG` and `BASELINE_VERSION` from the
    environment with the 4.24.3 pair as defaults, so the next baseline move is
    an argument rather than an edit.

22. **The release gates were mutation-tested rather than trusted.** Six of the
    first-run failures were the test's fault, not the code's, and fixing a
    failing assertion by relaxing it is how a suite ends up guarding nothing.
    After making them pass, three real regressions were injected — an unscoped
    CSS selector, a `return` placed above the flag guard, and one voice state
    dropped from the engaged set — and each was caught. The flag-guard mutation
    is caught twice, with the exhaustive sweep reporting 22 of 44 combinations
    escaping ambient.

23. **A vocabulary join is now asserted that no language enforces.**
    `FrostModes` decides what counts as an engaged voice state by comparing
    string names that `FrostState` produces, and nothing connects the two. A
    rename would leave every voice turn stuck in ambient, silently, with no
    error anywhere. The gate derives the emittable set from `stateFromFlags`
    and asserts each member leaves ambient. Found by accident — a draft gate
    guessed `recording`/`processing` when the real names are
    `listening`/`thinking` — but the failure mode it exposes is real.