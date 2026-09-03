# snfx.nl 5.0.0 — final implementation report

Deliverable 14. Written after the release shipped and was verified in
production with the feature flag off.

This report separates three things that are easy to blur together: what was
**measured**, what was **reasoned** from reading code, and what is
**unverified**. The environment has no browser, no microphone and no audio
output, so a number of claims a report like this would normally make cannot
honestly be made here. Those are listed rather than omitted.

---

## 1. Final production state

| | |
|---|---|
| Version live | **5.0.7** |
| Feature flag | `FROST_COMMAND_CENTER_ENABLED` unset → **false** |
| `/api/version` | `{"version":"5.0.7","frostCommandCenterEnabled":false}` |
| Container | `running`, `healthy`, 0 restarts |
| Commit on `main` | `3b37954` (`chore(release): 5.0.7`) |
| Image id | `sha256:eaf350637754…` |
| Image name | `snfx-online-snfx-online` |
| Deploy backup | `.deploy-backup/snfx-5.0.7-20260903-072007.tar.gz` |

**Read the version in this table as a snapshot, not a fact about the future.**
`release.yml` cuts a patch release on every push to `main`, and the settled
convention (section 11) is that production tracks `main` — so *this document
being edited advances the version it reports*. The number will be stale almost
by construction. The invariant that actually holds is the row below it: **flag
off, healthy, `main` and production on the same version.** Check that against
`/api/version` rather than trusting the number here.

5.0.0 was the release. 5.0.1 through 5.0.7 are same-night patches to deployment
tooling, test coverage, one genuine defect (5.0.4 — section 12.1) and this
document. Only 5.0.4 changed runtime behaviour.

### Pre-5.0 baseline recorded

| | commit | version | image |
|---|---|---|---|
| Original baseline | `cb48676` | 4.24.0 | `aff60e73b714` |
| Actual baseline at ship | `083a450` | 4.24.3 | `bf1ac56436ba` |

Production moved from 4.24.0 to 4.24.3 while 5.0 was being built. Both are
tagged and both images are preserved; the rollback targets 4.24.3 because that
is what production was actually running.

Seven rollback images now exist, one per deploy, each named for both the
version it preserves and the version that replaced it
(`pre-snfx-5.0.7-5.0.4` preserves 5.0.4). None has been orphaned or
overwritten — the deploy script refuses to move an existing tag rather than
silently repointing it, which is what makes the chain trustworthy.

### Pre-5.0 baseline recorded

| | commit | version | image |
|---|---|---|---|
| Original baseline | `cb48676` | 4.24.0 | `aff60e73b714` |
| Actual baseline at ship | `083a450` | 4.24.3 | `bf1ac56436ba` |

Production moved from 4.24.0 to 4.24.3 while 5.0 was being built. Both are
tagged and both images are preserved; the rollback targets 4.24.3 because that
is what production was actually running.

---

## 2. What was reused

The spec asked for evolution, not replacement, and that is what happened. No
part of the existing stack was rewritten.

- **The wake-word detector, its ONNX runtime and its model.** Same detector,
  same graphs, same threshold logic. The 5.0 work fixed the *training and
  evaluation* pipeline around it, not the inference path.
- **STT, the AI chat route, OpenClaw and TTS.** All unchanged as services. The
  changes are to how the client drives them — when it calls, how it chunks,
  what it does while waiting — not to the endpoints themselves.
- **The Ollama models.** The owner asked to keep them and they were kept.
  `qwen3:8b` still answers. The latency fix was to stop asking it for output
  nobody consumed, not to swap it.
- **The three.js fox scene and its loader.** The loader screen already existed;
  it simply was not gated on the fox. That was a wiring fix, not a rebuild.
- **The existing CSS custom-property token set,** referenced rather than
  duplicated, so the Command Center inherits the site's palette.
- **The deployment structure.** Same compose file, same container, same bind
  mounts, same port. Nothing was restructured.

---

## 3. What changed

### Voice defects (all three the owner reported)

**1. Wake-word reliability.** The training pipeline was measuring itself. It
evaluated on data it had trained on, so its accuracy number was meaningless and
any tuning done against it was tuning against noise. The pipeline now holds out
a real evaluation split and the leak is asserted against in tests. The corpus is
~371 positive / 56 negative samples.

Separately, three ONNX graphs the detector loads at runtime were **not in git** —
they existed only because someone had copied them to the NAS by hand. A clean
rebuild would have produced a site whose wake word silently never fired. They
are tracked now, and a test asserts the files the detector references exist in
the repository.

**No accuracy figure is claimed.** See section 11.

**2. Fox pops in on first paint.** The loader screen was dismissed on a timer
rather than on the fox actually being ready, so it hid the loading it existed to
hide. It is now gated on the model and its texture resolving.

**3. The speech loop was slow.** Four separate problems, each measured or
reasoned separately:

- **`qwen3:8b` is a reasoning model.** Ollama returns chain-of-thought in a
  separate field, so Frost never *spoke* it — but the tokens were generated on
  the GPU, counted against `max_tokens`, and thrown away. Roughly 1.9 s of
  invisible work per turn. **Measured:** time-to-first-token 2086 / 2003 /
  1729 ms with reasoning on, 23 / 29 / 29 ms with it off. `/no_think` does
  *not* work through the OpenAI-compatible layer; `reasoning_effort: "none"`
  on `/v1` and `think: false` on `/api/chat` both do.
- **TTS waited for the whole answer.** It now speaks the first sentence while
  the rest is still being generated.
- **Four microphone acquisitions per turn.** Wake word, VAD, recorder and
  level meter each opened their own `getUserMedia` stream. A single `AudioHub`
  now owns one stream and fans out.
- **A fixed 2 s pause after every sentence.** Replaced with endpointing
  (2500 ms before speech, 900 ms after).

### The Command Center itself

Three modes — ambient, conversation, command-center — **derived** from state
rather than assigned. `deriveMode()` is pure and its first line is
`if (!state.enabled) return MODES.AMBIENT;`, unconditional. A shared
`FrostState` model gives the UI one vocabulary for the ten states.

### Deployment tooling

`.gitattributes` (`* text=auto eol=lf`) fixes the CRLF-on-deploy trap at its
root. Deploy and rollback scripts, both with guards derived from traps that
actually occurred.

---

## 4. Dependencies added

**None.** `package.json` dependencies are unchanged. No new npm package, no new
Python package, no new model.

## 5. Services added

**None.** No new container, no new port, no new daemon, no new database. The
compose file gained nothing. This was an explicit constraint and it held.

---

## 6. Security implications

- **The flag is server-side and fails closed.** Parsing is strict: anything
  that is not a recognised truthy string yields `false`. An unset, empty,
  misspelled or malformed value disables the feature. Whitespace is trimmed, so
  `"TRUE "` enables — that is deliberate and tested, because a trailing space in
  an env file should not silently disable a feature someone believes they
  turned on.
- **No new network surface.** No route was added that accepts user input. The
  one new endpoint, `/api/version`, returns a version string and a boolean.
- **No secrets** were added to the repository, to any commit message, or to any
  documentation. The deploy scripts take the host from the environment.
- **No new third-party code** means no new supply-chain exposure.
- **`/api/version` discloses the flag state.** This is intentional: it is how
  the client learns whether to build the surface. It reveals that a disabled
  feature exists, which is not a meaningful disclosure for a personal site.
- **Pre-existing:** `npm audit` reports 1 moderate advisory in the production
  dependency tree. It predates this release and was not introduced by it.

---

## 7. Performance comparison

**Measured** (on the NAS, against the live Ollama instance):

| | before | after |
|---|---|---|
| LLM time-to-first-token | 2086 / 2003 / 1729 ms | 23 / 29 / 29 ms |

That is the single largest win in the release and it is a real measurement,
repeated three times each way.

**Reasoned, not measured:**

| change | expected effect | why it is not measured |
|---|---|---|
| Streaming TTS | speech starts at first sentence rather than last | needs audio output |
| One mic instead of four | fewer `getUserMedia` acquisitions per turn | needs a microphone |
| Endpointing replaces the 2 s pause | ~1.1 s saved per turn | needs a microphone |
| Loader gated on the fox | pop replaced by a loader | needs a renderer |

The endpointing figure is arithmetic on the configured thresholds, not a
stopwatch. It is stated as such.

---

## 8. Tests run and results

Full suite: **`npm test` exit code 0.** Every test file passes.

Added this release:

| file | checks | covers |
|---|---|---|
| `snfx-5.0-release-gates.js` | 63 | the spec's four gates: flag off, flag on, rollback, security |
| `frost-visual-states.js` | 31 | deliverable 13 — every state producible, styled, scoped |
| `deploy-rollback-scripts.js` | 44 | deploy/rollback guards, LF policy, payload correctness |
| `frost-modes.js`, `frost-state.js` | | mode derivation and the state model |
| `speech-chunker.js`, `speech-pipeline.js` | | streaming speech |
| `audio-hub.js`, `audio-hub-wiring.js` | | the single microphone |
| `wakeword-training-integrity.js` | | the train/eval split |
| `wakeword-models-tracked.js` | | the ONNX graphs are in git |
| `voice-endpointing.js` | | endpointing thresholds |

**Every new gate was mutation-tested** — deliberately broken to confirm it
fails — because a gate that has never failed has not been shown to work. Fifteen
mutations were injected across the release gates, the deploy gates and the
visual-state gates. All fifteen were caught.

### Test failures worth recording

Six release gates failed on first run and **all six were defects in my own
tests**, not in the code. Two are worth naming because they nearly produced
false confidence:

- A gate anchored on `indexOf('return')` matched the word "returns" inside a
  comment in the very guard it was checking.
- A gate hardcoded `BASELINE_VERSION="4.24.0"` and broke the moment production
  moved to 4.24.3. It was rewritten to assert *agreement* between the script,
  the git tags, the preserved image and the runbook — no literal version.

And one methodological failure, which is the most important line in this
report: **I verified a test run by piping `npm test` through a filter for the
`✗` character.** Console encoding makes `✓` and `✗` indistinguishable to that
filter, so a failing run matched nothing and read as success. A broken gate
reached CI as a result. Exit codes are now read directly.

---

## 9. Deployment changes

- **`.gitattributes` added** (`* text=auto eol=lf`, plus binary marks). The
  CRLF trap existed because there was no `.gitattributes`. Verified by
  measurement: with `core.autocrlf=true` still set, an archive produced **0 CR
  bytes** in every file checked, on both ends.
- **`scripts/deploy-snfx-5.0.sh`** — preflight, backup, image preservation,
  extraction, uploads reconciliation, build, verification.
- **`scripts/rollback-snfx-5.0.sh`** — parameterised by environment.
- **Archive pathspec corrected.** The documented line excluded all of
  `public/models` — correct when that was 306 MB of `.glb` meshes, wrong the
  moment 5.0 tracked ONNX graphs underneath it. It now excludes
  `public/models/*.glb`, keeping the saving while shipping the models. Payload
  26.8 MB against a full archive's 633 MB.
- **Extraction now refuses `data/` and `public/uploads/` itself** rather than
  only checking the payload. Both are bind-mounted live state where the host
  copy is the only copy. Checking is not preventing.

### A defect the deploy itself exposed

The script preserved the running image under a fixed tag,
`snfx-rollback:pre-snfx-5.0`. Deploying 5.0.0 moved that tag off the 4.24.0
image onto the 4.24.3 one, leaving the 4.24.0 image **dangling** — one
`docker image prune` from deletion, and "never delete the preserved image" was
an explicit instruction. It was re-tagged by hand immediately.

The fix stamps the version into the tag and refuses to move an existing tag to
a different image. **Deploying 5.0.2 confirmed it:** the run reported
`preserved running image (5.0.0) as snfx-rollback:pre-snfx-5.0.2-5.0.0` and
left all four earlier tags pointing exactly where they were.

That is why production is on 5.0.2 rather than 5.0.0. An untested fix to
incident-response tooling is a liability; the deploy was the test.

---

## 10. Rollback test results

Two levels, as the spec requires.

**Level 1 — disable without deploying.** Unset the flag, restart. This is the
state production is in right now, so it is not a hypothetical: the entire
verification in section 12 *is* the level-1 rollback result.

**Level 2 — restore the previous image.** `scripts/rollback-snfx-5.0.sh`.
Verified by parts rather than by execution, because executing it means taking
production down:

- the preserved images exist and are retrievable — **checked, all five**
- the script parses — **`bash -n`, clean**
- its tag/version/image references agree with the git tags and the runbook —
  **asserted by 44 automated checks**
- the new preserve logic picks the right tag name and its guard fires on the
  old fixed name — **executed in isolation on the NAS; the guard correctly
  reported it would abort rather than orphan an image**

**A full level-2 restore was not executed against production.** Doing so would
have meant deliberately breaking a working site. This is the honest limit of
the rollback testing.

Preserved images, none dangling:

```
snfx-rollback:pre-snfx-5.0.2-5.0.0   9379e9b05c5d   → 5.0.0
snfx-rollback:pre-snfx-5.0-4.24.3    bf1ac56436ba   → 4.24.3
snfx-rollback:pre-snfx-5.0           bf1ac56436ba   → 4.24.3 (original name)
snfx-rollback:pre-snfx-5.0-4.24.0    aff60e73b714   → 4.24.0
```

---

## 11. Known limitations

### Cannot be verified in this environment

There is no browser, no microphone and no audio output here. Consequently:

- **I have seen nothing myself.** No screenshot was taken by me of any mode.
  Deliverable 13 is met with visual *tests* — every state is asserted
  producible, styled and scoped — which is the spec's stated alternative, but it
  is not the same as a human looking at the screen.
- **No audio has been heard.** Streaming TTS is reasoned from code.
- **No wake word has been spoken.** The detector was not exercised by voice.
- **The streaming speech path and `AudioHub` are the highest-risk changes in
  the release** precisely because they are the least verifiable here.

**Partial exception, added after the fact and worth stating precisely.** A
browser-equipped peer session did observe the live site in real Chrome and
reported specific measurements: the homepage rendering correctly with no
command center UI, 0 `frost-cc-*` elements, and the console error counts and
global-presence tables reproduced in 12.1. That evidence is real, and it found
a defect no test here could reach. It is second-hand to this report — I am
relaying it, not claiming it — but it is measurement, not assertion, and it was
reproducible in both directions via a negative control. **Everything visual in
this document that is not attributed to that session remains unobserved.**

### No wake-word accuracy number

The spec forbids fabricating one, and any figure from before this release is
invalid because the evaluation was leaking training data. A real number needs a
retraining run this environment cannot perform. **So none is given.** The
pipeline can now produce an honest one; it has not yet been asked to.

### Other

- **CSS `:has()`** is used in one rail rule. Unsupported browsers lose a layout
  refinement, not function. Unverified against a real browser.
- **`public/models-alternative/` (127 MB, 123 files) was not removed.** It looks
  like dead weight, but the spec permits removing only what is *demonstrably*
  redundant, and that was not demonstrated. Recorded as audit finding P12 and
  deliberately deferred.
- **1 moderate `npm audit` advisory**, pre-existing.
- The flag has never been enabled in production. Everything about the flag-on
  experience is tested but not observed.

### Settled by the owner: docs-only releases are deployed

**This was recorded here as an open decision; the owner has since settled it.
The convention is: production tracks `main`.** A docs-only release gets
deployed like any other. Recorded because the reasoning matters more than the
ruling.

`release.yml` cuts a patch release on every push to `main`, so a
documentation-only commit produces a version bump with no runtime change. Two
sessions working this repository on the same night reached opposite conclusions:

| position | reasoning |
|---|---|
| **Deploy it** ← **chosen** | Keeps `main` and production on the same version. Drift makes later verification ambiguous — "is production behind because of a deliberate call, or because a deploy was missed?" is a question you do not want during an incident. |
| **Do not deploy it** | Recreating a healthy container for a version-string bump is risk with no benefit. The runtime delta is empty, so the deploy can only introduce failure modes, not remove them. |

Both were defensible, which is exactly why it needed an owner rather than a
tiebreak between two sessions at four in the morning. The chosen position also
has the advantage of needing no discipline to maintain: "always deploy" cannot
be forgotten, whereas "don't deploy, but state the gap" relies on someone
remembering to state it.

The second position's supporting argument is preserved because it remains true
and now applies to a narrower case: **if production is ever deliberately behind
`main`, that gap must be stated.** Otherwise "production is behind" is
indistinguishable from "a deploy was missed" — which is the same
absence-needs-a-working-instrument problem as 12.2, wearing operational
clothes. Under the settled convention this should simply never arise.

---

## 12. Production verification with the flag off

The point of shipping disabled is that 5.0 must be invisible. Measured against
the live site after deploy:

| check | result |
|---|---|
| `/api/version` | `{"version":"5.0.2","frostCommandCenterEnabled":false}` |
| `/`, `/blog`, `/music` | 200, 200, 200 |
| `/api/health`, `/api/posts`, `/api/content` | 200, 200, 200 |
| `frost-cc-surface` in served HTML | **0 occurrences** |
| `frost-cc-scrim` / `-panel` / `-rail` | **0 / 0 / 0** |
| `data/content.json` | 4383 bytes, sha1 `d93d4e08…` — **unchanged** |
| Blog posts | 10, including the gallery post with all 7 captions |
| `public/uploads` | 17 files, host and container agree |
| `/models/wakeword/frost.onnx` | 200, 15 926 bytes — matches the repo exactly |
| `/models/fox.glb` | 200, 8 914 300 bytes |
| Container | `running`, `healthy`, **0 restarts** |
| Application errors since deploy | none |

The flag-off guarantee has three independent layers, all confirmed in the
served HTML: **JS** (`deriveMode` returns ambient unconditionally), **DOM**
(`buildCommandCenterSurface()` returns `null`, so the surface is never built —
absent, not hidden), and **CSS** (every selector names a `frost-cc-*` class and
no 4.24 element carries one, so the rules match nothing).

**One clarification on the table above, because the wording invited a wrong
reading.** "0 occurrences of `frost-cc-*` in the served HTML" is true, and it
is the right measurement of the *DOM* guarantee. But it reads like "no command
center code reaches the browser," and that is false. The flag gates
**elements, not bytes**: all seven Frost assets — roughly 77 KB — are fetched
and executed on every page view by every visitor, flag on or off. What the
flag guarantees is that none of it *renders*. It does not guarantee that none
of it *runs*, and the difference turned out to matter (see below).

**And a second, sharper caveat on that same zero: as measured at 5.0.2 it was
substantially weaker evidence than it appears.** See 12.2. The table is left
unedited so the two readings can be compared honestly.

The stylesheet still loads with the flag off. That is deliberate: it avoids a
flash of unstyled content at the moment the flag is enabled, and it costs
nothing because the rules match no elements.

### 12.1 The defect this report originally missed

**Three of the five classic Frost scripts never executed in the browser, in
every 5.0 build up to and including 5.0.3.**

`index.html` loads five files from `public/js/frost/` as classic `<script>`
tags. Classic scripts do not get their own scope — they share one global
lexical environment. Four of those files declared `const api` at top level.
The first won; each of the other three threw
`SyntaxError: Identifier 'api' has already been declared`, and that error kills
the **entire script**, not the offending line. `AudioHub.js` had been wrapped in
a UMD closure from the start and was the only one of the four that survived.

The measured consequence, before the fix:

| global | expected from | present |
|---|---|---|
| `FrostSpeechChunker` | `speechChunker.js` | ✅ (declared first, won) |
| `FrostAudioHub` | `AudioHub.js` | ✅ (wrapped, no collision) |
| `FrostSpeechPipeline` | `speechPipeline.js` | ❌ |
| `FrostState` / `FrostStateMachine` | `FrostState.js` | ❌ |
| `FrostModes` / `FrostModesApi` | `FrostModes.js` | ❌ |

**`FrostModes` is the feature this release is named after. It never loaded, and
neither did the state machine underneath it.** The site looked perfect
throughout, because the flag was off and nothing yet depended on those globals.
That is the uncomfortable part: the flag was hiding a broken build rather than
protecting a working one. Had anyone set `frostCommandCenterEnabled: true`, the
command center could not have worked.

**Why every test in this repository passed anyway.** Node's `require()` gives
each file its own module scope. Every unit test loaded these files one at a
time, so each passed in isolation and the collision simply did not exist in the
test environment. It existed only where four files share one scope, which is
only ever the browser. Section 13's caveat — *"deliverable 13 is met with visual
tests, not screenshots"* — named this failure class correctly. It just was not
reachable from inside `require()`.

**The fix.** All four files are now wrapped in IIFEs, matching `AudioHub.js`, so
the directory has one module convention instead of two. `api` was the only
colliding name that day, but there were 33 top-level names across those four
files sharing one scope; renaming `api` would have fixed the instance and left
the class, so wrapping was the correct choice. The bodies are deliberately left
un-indented so each file reads as a two-line diff rather than a thousand-line
reindent.

**The guard.** `tests/frost-classic-script-scope.js` reproduces the browser's
shared scope in Node with `vm.createContext`, with `window === self ===
globalThis` as it is in a real page — `AudioHub.js` publishes onto `self` while
the others publish onto `window`, and a sandbox that separated them would have
reported AudioHub missing and been wrong. It reads the `<script>` tags out of
`index.html` in document order, so it tracks what the page actually loads, and
skips `type="module"` files, which cannot collide.

It also loads **each file twice into a fresh context**. A file that declares
nothing at top level is idempotent; a file that declares `const api` at top
level collides with *itself* on the second pass. That tests the property rather
than today's accident of naming, and it fails on the first file to regress
instead of waiting for a second file to collide with it.

This is deliberately not a regex. `^const` cannot distinguish a top-level
declaration from a column-0 line inside a wrapper — a regex check reported the
correctly fixed files as broken, which is how that approach was rejected.

Five mutations were injected against the guard: unwrapping a file, leaking a
top-level `var`, dropping an export, dropping a second export, and adding a
top-level `const` to a single file. The first version caught four of five — a
dropped export slipped through, because expectations derived from a file's own
`window.X =` lines disappear when you delete the line. A pinned floor of
seven load-bearing globals closes that; all five mutations are now caught.

**Credit and honesty.** I did not find this. A browser-equipped peer session
found it on the live site, and later built a side-by-side negative control —
serving the broken and fixed versions to real Chrome — confirming 4 console
errors and 2/7 globals before, 0 errors and 7/7 globals after. I could verify
the fix in Node, but the original defect was found with an instrument I do not
have.

**Verified in production (5.0.4).** The fix shipped in 5.0.4. The check that
matters is not that the repository is correct but that the bytes production
actually serves are: all five classic scripts were fetched from
`http://192.168.1.5:9900/js/frost/` and executed together in one shared scope.

| measure | before (5.0.2) | after (5.0.4) |
|---|---|---|
| console errors | 3 (live) / 4 (peer's harness) | **0** |
| globals present | 2 / 7 | **7 / 7** |
| `window.api` leaked | yes | **undefined** |

One caveat worth recording, because it caught me twice. Grepping the served
files for `^const api` still returns a match, and that match is **not** a
defect: the bodies are un-indented inside their wrappers, so the declaration
sits at column 0 while being function-scoped. Anyone verifying this by pattern
will get a false positive. Execute the files; do not grep them.

### 12.2 The same number, twice, meaning different things

The most uncomfortable consequence of 12.1 is not the defect. It is what the
defect did to the *evidence* in section 12.

At 5.0.2 this report recorded **0 `frost-cc-*` elements in the served HTML** and
presented it as confirmation that the flag-off DOM guarantee held. That number
was true. But three of the scripts capable of building those elements never
executed, so part of that zero was not a guarantee being honoured — it was a
guarantee that was never put to the test. A surface that is never built by code
that never ran is indistinguishable, from the outside, from a surface correctly
suppressed by a flag.

At 5.0.4 the same measurement reads **0 elements with 7/7 globals present**. The
scripts demonstrably ran, the mode system was demonstrably constructed, and it
demonstrably produced no surface. Identical number, entirely different
evidential weight — and only the second one is worth anything.

The general form is worth stating plainly, because it applies to most of the
checks in this document: **an absence is only evidence if you have independently
shown the thing that produces the presence was working.** Otherwise a dead
instrument and a passing test look the same. That is the same discipline as the
`expectedCount >= 4` control in the scope guard and the known-positive globals
in the peer's browser probe, arriving from a third direction.

A related lesson from the guard's own mutation testing, recorded because it
generalises past this file: **expectations derived from the artifact under test
are self-referential.** Deriving the expected globals from each file's own
`window.X =` lines covers new exports for free, but deleting an export deletes
its expectation, so the check can only ever exonerate. Derive for breadth, pin
a floor for what must not disappear.

### 12.3 Three ways to measure this host wrongly

Every one of these produced a wrong answer during real verification, and all
three are instrument artefacts rather than faults. They are recorded because
the next person will reach for the same obvious check.

**1. `content.json` does not contain the posts, and looking for them there
fails in the exact shape of data loss.** The obvious integrity probe — check
the live `content.json` for posts and gallery entries — returns `posts: 0,
gallery items: 0` against a completely healthy, byte-identical 4383-byte file.
Its top-level keys are `hero`, `sections` and `socials`; there is no `posts`
key and never was. Posts live in Postgres and are read through `/api/posts`.
So the wrong check reports catastrophe, loudly, on a perfectly intact file.
**Verify content with `/api/posts` (count `"title"`), not with `content.json`.**

**2. `curl localhost:9900` on the NAS measures a different server.** Port 9900
is published to `192.168.1.5`, not `0.0.0.0`, so a loopback probe misses the
app entirely — it returns `000`, or worse, UNRAID's own webUI redirect, which
is a real HTTP response from the wrong service. It reads as an outage while the
site is perfectly healthy. **Always probe `http://192.168.1.5:9900`.**

**3. The uploads count is 17 or 18 depending on how you count.** `ls -1` says
17, `find -type f` says 18; the difference is a single `.gitkeep` dotfile that
`ls` hides. Both numbers are correct and neither indicates drift. The deploy
script uses `find`, older notes in this repository say 17, and comparing the
two will look like a regression that never happened.

The common thread with 12.2 is worth naming: **in all three, the instrument
returns a confident, well-formed, wrong answer.** None errors. A probe that
crashes is a good day; a probe that answers fluently in the shape you expected
is how a healthy system gets declared broken, or a broken one healthy.

---

## 13. Deliverables

| # | item | status |
|---|---|---|
| 1 | `docs/frost-command-center-plan.md` | ✅ |
| 2 | `docs/frost-command-center.md` | ✅ |
| 3 | `docs/releases/snfx-5.0.md` | ✅ |
| 4 | `docs/releases/snfx-5.0-rollback.md` | ✅ |
| 5 | CHANGELOG entry for 5.0.0 | ✅ `[5.0.0]`, compares `v4.24.3...v5.0.0` |
| 6 | `scripts/rollback-snfx-5.0.sh` | ✅ |
| 7 | env example with `FROST_COMMAND_CENTER_ENABLED=false` | ✅ |
| 8 | Mermaid architecture diagram | ✅ in `frost-command-center.md` |
| 9 | Mermaid interaction-flow diagram | ✅ in `frost-command-center.md` |
| 10 | Versioned Docker image definition | ✅ |
| 11 | Pre-5.0 commit SHA and image id | ✅ section 1 |
| 12 | Automated evidence: off / on / rollback | ✅ 63 gate checks |
| 13 | Visual evidence for 11 states | ⚠️ **visual tests, not screenshots** — 31 checks; no browser exists here. This caveat proved warranted: see 12.1 |
| 14 | This report | ✅ |

---

## 14. Honest summary

The release shipped, it is disabled, and production behaves exactly as 4.24.3
did — that part is measured, not asserted.

The largest performance win is real and measured: the LLM was spending about
two seconds per turn generating reasoning that was discarded before anyone
heard it. Turning that off took time-to-first-token from ~2 s to ~25 ms without
changing the model the owner asked to keep.

Two latent faults were found that would have been discovered at the worst
possible moment. The wake-word models were not in git, so any clean rebuild
would have produced a site whose wake word silently never fired. And the
`interrupted` state had no visual treatment, so cutting Frost off mid-answer
looked identical to nothing happening — found only because writing the
deliverable-13 tests forced each state to be enumerated against the stylesheet.

The things I got wrong were mostly in my own tests, and one of them —
verifying a test run through a character filter that could not distinguish pass
from fail — let a broken gate reach CI. It is recorded here rather than
quietly fixed, because the lesson generalises: read the exit code.

That turned out not to be an isolated mistake but the night's dominant failure
mode, hit five times across five unrelated tools, by two independent sessions.
Every instance produced the same thing: **a success-shaped null.**

| # | instrument | what it returned | why it lied |
|---|---|---|---|
| 1 | PowerShell `.Replace()` | the original string | no match, so a silent no-op reads as "already correct" |
| 2 | `node --test <file>` | clean exit | resolved the module instead of running it |
| 3 | `npm test \| Select-String '✗'` | `EXIT=0` | the exit code came from the *filter*, not npm |
| 4 | `git diff` with an empty revision | `none — docs-only CONFIRMED` | the `fatal:` sat three lines above the conclusion |
| 5 | `ssh "…; echo X=$?"` | `X=True` | PowerShell expanded `$?` locally; bash never emits `True` |

The fifth is the most instructive and the most alarming, because the deploy it
was checking **had genuinely succeeded**. A broken instrument agreed with
reality by luck. Nothing about the output prompted a second look — it was
caught only because the *type* was wrong, `True` where an integer belonged. A
false alarm gets investigated; a lucky agreement gets filed as a pass. That is
the case this class is most dangerous in, and the reason the guard written in
12.1 pins a floor rather than trusting only derived expectations: a check that
can only ever exonerate will exonerate a corpse.

The recurring shape is worth stating plainly, because it is the same idea as
12.2 and 12.3 approached from three directions: **a tool that fails by
returning nothing is indistinguishable from a tool that ran and found
nothing.** The only defence is a known-positive control — prove the instrument
can detect the thing before believing it when it reports the thing is absent.

What remains genuinely unknown is everything that requires eyes, ears or a
microphone. Frost has never been heard speaking a streamed sentence. The wake
word has never been spoken to this build. The Command Center's interior has
never been seen — though thanks to a peer session with a real browser, the
homepage with the flag off now has been, and the defect in 12.1 was found there
rather than in production by the owner. Those remaining gaps are not oversights
to be tidied up in a later paragraph; they are the honest boundary of what this
environment could establish, and the reason the release ships behind a flag
that is off.
