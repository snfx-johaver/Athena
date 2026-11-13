# snfx.nl 5.0.0 — final implementation report

Retired model identities are redacted. Historical measurements below describe
the original deployment, not a replacement model. The measurement-trap register
is unchanged.

Deliverable 14. Written after the release shipped and was verified in
production with the feature flag off. **The flag was later enabled deliberately
on 2026-09-03 at ~11:18, on the owner's instruction; sections 1 and 12 are dated
measurements of the flag-off state, not descriptions of production now — see
13.9.**

This report separates three things that are easy to blur together: what was
**measured**, what was **reasoned** from reading code, and what is
**unverified**. The environment has no browser, no microphone and no audio
output, so a number of claims a report like this would normally make cannot
honestly be made here. Those are listed rather than omitted.

---

## 1. Final production state

| | |
|---|---|
| Version live | **5.5.2** |
| Feature flag | enabled in `data/settings.json` → **true** |
| `/api/version` | `{"version":"5.5.2","frostCommandCenterEnabled":true}` |
| Container | `running`, `healthy`, 0 errors in the log buffer |
| Commit on `main` | `639742d` (`chore(release): 5.5.2`) |
| Image id | `sha256:15a61e8400a3…` |
| Image name | `snfx-online-snfx-online` |
| Deploy backup | `.deploy-backup/pre-5.5.2-20260904-031339.tar.gz` |
| Deployed | 2026-09-04, from 5.4.24 — three releases at once |

**Read the version in this table as a snapshot, not a fact about the future.**
`release.yml` cuts a patch release on every push to `main`, and the settled
convention (section 11) is that production tracks `main` — so *this document
being edited advances the version it reports*. The number will be stale almost
by construction. Check `/api/version` rather than trusting the number here.

> **Correction, recorded 2026-09-03 (see 13.9).** The paragraph above used to end
> by naming the invariant that survives the stale version: *"flag off, healthy,
> `main` and production on the same version."* **The flag row is no longer true.**
> The command centre was enabled in `data/settings.json` at **~11:18 on
> 2026-09-03**, by the peer session on the owner's explicit instruction;
> production has served `frostCommandCenterEnabled: true` for every
> release from **5.1.1** onward. The table above remains an accurate measurement
> *of 5.0.7*, when the key was genuinely absent. It is not a description of
> production now.
>
> The paragraph is left in place rather than quietly rewritten, because the error
> is the instructive part: it was written to warn a reader which row would go
> stale, it picked the version correctly, and it then promoted the flag to an
> invariant — and the flag is the row that moved. A staleness warning that names
> what is stable is making a second claim, and that claim needs the same expiry
> discipline as the first.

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
  The retired lightweight local model still answered. The latency fix was to stop asking it for output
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

- **The retired lightweight local model was a reasoning model.** Ollama returns chain-of-thought in a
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
- **Pre-existing, exploitable, and fixed here:** the chat renderer wrote the
  model's reply into `innerHTML` **without escaping it**, reachable from
  arbitrary third-party page text via the SearXNG search proxy. This was found
  while assessing the UI addendum, not during this release's own security work —
  which is itself worth noting, since section 6 had already been written and
  signed off without it. Full analysis in **12.7**; covered by
  `tests/frost-markdown-escaping.js`, mutation-proven 7/7.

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

### 5.4.6 deploy record (carries PRs #79 and #80)

Baseline **re-verified rather than trusted** — read from the container's own
`package.json`, not `/api/version`, because the API is the thing under test.

```
baseline (container)  5.4.4
backup                .deploy-backup/pre-5.4.6-20260903-190510.tar.gz (437M)
archive               22,408,912 B   269 entries
  MUST-NOT  data/ 0 · public/models 0 · public/audio 0 · models-alternative 0
  MUST-EXIST (same subject)  package.json 1 · index.html 1 · Frost.js 1
                             VoiceController.js 1 · server.js 1 · compose 1
  MUST-NOT control  ZZZ/nope.txt 0
MD5 both ends         c9f6d5c12b644090e6c24121f599546b   MATCH
blob hashes           git hash-object == git ls-tree     7/7 MATCH
data/content.json     4383 B, mtime 01:44:17.593081843   UNCHANGED after
                      extract AND after rebuild
uploads               host 17 / container 17, nothing shadowed
container             Up (healthy)
after                 5.4.6 · Frost.js?v=23 · VoiceController.js?v=16
endpoints             / 200 · /blog 200 · /api/health 200 · must-404 404
```

The deploy control was **`micPermissionFromDeviceError` non-zero in
`VoiceController.js` specifically** — 3 occurrences in comment-stripped code, 6
in raw. Checking `Frost.js` for the same symbol would have correctly returned
**0** and produced a confident false report of a failed deploy; that zero is
recorded above as a deliberate reading, not an omission.

Two readings needed pairing to mean anything:

- **`Frost.js` is byte-identical to 5.4.4 (58,148 B).** That is expected — the
  only change was `?v=15` → `?v=16`, the same length — but an identical size is
  also exactly what a stale cache looks like. Discriminated by content: the
  served bytes import `VoiceController.js?v=16`, and `?v=15` appears **0**
  times. *A size that cannot change is not evidence of a file that did.*
- **The classifiers were executed, not grepped**, against the bytes production
  actually serves: 7/7 behavioural cases pass, including the two that only #80
  makes possible — `TypeError` and `NetworkError` return `null` from the
  declining classifier while the total one still answers `unavailable`.

---

### 5.4.9 deploy record (carries PRs #82 and #83)

Baseline read from the container's own `package.json`, as always.

```
baseline (container)  5.4.7
backup                .deploy-backup/pre-5.4.9-20260903-195720.tar.gz (54M)
archive               25,681,920 B   273 entries
  MUST-NOT  data/ 0 · public/models 0 · public/audio 0 · models-alternative 0
  MUST-EXIST (same subject)  package.json 1 · index.html 1 · Frost.js 1
                             VoiceController.js 1 · WakeWordDetector.js 1
  MUST-NOT control  ZZZ_NO_SUCH_FILE 0
MD5 both ends         abedf661154343b70fc47e94d72ab0b9   MATCH
blob hashes           git hash-object == git ls-tree     6/6 MATCH
data/content.json     4383 B, mtime 01:44:17.593081843   UNCHANGED after
                      extract AND after rebuild
uploads               host 17 / container 17, nothing shadowed
container             Up (healthy)
after                 5.4.9 · Frost.js?v=24 · VoiceController.js?v=17
                             WakeWordDetector.js?v=8   (all three moved together)
endpoints             / 200 · /blog 200 · /api/health 200 · must-404 404 (0 B)
                      wake-word-processor.js?v=1 200 (2396 B)
```

**Asset versions moved together, and that mattered.** The versioning gate caught
that three served files had changed with none of them bumped — a cached
`VoiceController.js?v=16` would have kept the old classifier for seven days
against `immutable, max-age=604800`. Bumping is not cosmetic on this project.

The presence controls read:

```
WakeWordSetupError   WakeWordDetector.js 4 · Frost.js 0 · VoiceController.js 1
ZZZ_NO_SUCH_SYMBOL   0 in all three
```

The `1` was a surprise and is lesson 62 — I had written the identifier into the
corrected comment, so a grep control disagreed with my own published prediction.

**Verified behaviourally, because a count could not answer the question.** The
suite was run against the bytes production actually serves, downloaded over
HTTPS: **30/30**, including the pairing that is the whole point —

```
AbortError from getUserMedia -> 'unavailable'   (still works)
AbortError from addModule    -> null            (records nothing)
```

A string grep finds `WakeWordSetupError` whether or not the constructor ever sets
`name`, and `name` is the entire mechanism. Executing it is the only check that
distinguishes a shipped identifier from a wired one.

### 5.4.12 deploy record (carries PRs #84, #85 and #86)

Three releases shipped in one deploy: 5.4.10 (lesson 62 + the 5.4.9 record),
5.4.11 (`FrostTimeoutError` + shared `fetchWithDeadline`), 5.4.12 (wake-word
visibility).

```
baseline (container)  5.4.9
archive               28.8 MB
  MUST-NOT  data/ 0 · public/audio 0 · models-alternative 0 · public/uploads 0
  CRLF check           clean
container             Up (healthy)
after                 5.4.12 · Frost.js?v=26
  Frost.js?v=26        imports VoiceController.js?v=19, errors.js?v=1
  VoiceController?v=19 imports WakeWordDetector.js?v=9
/api/version          {"version":"5.4.12","frostCommandCenterEnabled":true}
/app/data writable · data/content.json parses
FROST_COMMAND_CENTER_ENABLED  unset -> defaults to false
```

**Verified against the bytes production serves**, downloaded over HTTPS, not the
repo copies:

```
tests/wake-word-visibility.js       62 checks, 0 failed
tests/worklet-error-attribution.js  30 checks, 0 failed   <- 5.4.9 not re-broken
```

The second suite is the one that matters here. The 5.4.12 change adds a second
error-derived writer near the classifier the 5.4.9 fix repaired; running the
older suite against the newer served bytes is what distinguishes "my new feature
works" from "my new feature works and the previous one still does".

#### The upload path had been broken since 4.24.0, and my own check told me so

The deploy emitted:

```
warn container cannot write /app/public/uploads -- image uploads will fail
```

Cause, measured rather than guessed:

```
host dir     drwxrwxr-x 1 root root   (0775 root:root)
container    uid=100(snfx) gid=101(snfx)
```

The container matches neither owner nor group, so it falls through to *others* —
`r-x`, no write. The bind mount arrived in 4.24.0 with these permissions, so
**image uploads have been failing in production since that release**. Not a
regression from this deploy: my payload excludes `public/uploads` entirely.

Repaired without touching contents — `chgrp` to the container's gid and `g+w` on
the directory only, never a recursive `chown`:

```
before   17 files · listing md5 ca1ae9f0...
after    17 files · listing md5 ca1ae9f0...   IDENTICAL
probe    WRITE_OK (as the container), probe removed, count still 17
```

**This is a miss on my part and it is worth being precise about where.** The
warning was emitted by the 5.4.9 deploy too. The 5.4.9 record above logs
`uploads host 17 / container 17` — the *shadowing* check — and is silent on the
*writability* check that ran three lines later. I recorded the result I had
predicted and skipped the one I had not. A warning in a wall of `ok` lines is
not a finding until someone writes it down.

So the check now repairs itself rather than asking again:

```sh
uploads_writable() { docker exec "$CONTAINER" sh -c 'touch .../.writecheck && rm -f ...'; }
if uploads_writable; then ok; else
  APP_GID="$(docker exec "$CONTAINER" id -g)"   # asked, never hardcoded
  chgrp "$APP_GID" "$HOST_UPLOADS"; chmod g+w "$HOST_UPLOADS"
  uploads_writable && ok "(repaired)" || warn "STILL cannot write"
fi
```

Two deliberate choices. **The gid is read from the container**, never written as
a literal `101` — a hardcoded number would be correct only while the Dockerfile's
`adduser` happens to land on it, which is a fact living in another file that can
change without anything here failing. That is the mutation-testing survivor from
#86 in a shell script: *correct by an invariant nobody is checking.* And the
repair is **bracketed by its own file count**, because permissions work must
prove it did not touch contents.

That bracket had the bug in it on the first draft. I compared against `HOST_COUNT`
— captured ~50 lines earlier, *before* a `docker cp` reconciliation that is
allowed to add files. A successful reconcile would have made the integrity guard
`die` on a healthy deploy. Fixed by re-measuring immediately before the repair:
**measure the interval you are actually guarding, not the one you happened to
have a number for.**

#### The repair branch only runs when the thing is broken, so I broke it on purpose

Having just fixed production, the `else` branch could no longer be reached by a
normal deploy — the code would have shipped unexecuted. Tested by extracting the
block from the real script by anchor and running it against the real container:

```
EXTRACT_OK: 39 lines                       <- the probe found code
ARM 1  permission reverted to root:root
       warn ... repairing to gid 101
       ok   container can write (repaired)
       ok   uploads intact after repair (18 files)
ARM 2  control, already healthy
       ok   container can write             <- and NO repair line
listing md5 identical across both arms · ALL_ARMS_PASS
```

Three things in that harness exist because of earlier mistakes in this release.
**The extraction asserts it found the block** — an empty `sed` range would have
made every arm pass silently, which is the vacuous-probe failure from §14
lesson 55. **Arm 2 is a control**: without it, a repair that fired
unconditionally would look identical to one that fired correctly. And
`HOST_COUNT` is seeded to a deliberately wrong `999`, so the stale-baseline bug
above would resurface as a `die` rather than staying dormant.

**The two file counts in that output are both correct and are not the same
measurement.** `ls -1` reports 17, `find -type f` reports 18; the difference is
`.gitkeep`, hidden from one and counted by the other. Nothing was left behind by
the probes — but two instruments with the same name reporting different
populations is exactly what §14 lesson 57 is about, and it appeared here in
my own verification output rather than in the product.

---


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

**An intermittent Windows-only test-runner crash that I could not reproduce.**
One `npm test` run exited `-1073740791` (0xC0000409, `STATUS_STACK_BUFFER_OVERRUN`)
with zero reported failures and no diagnostic output, stopping the `&&` chain at
suite 8 of 88. The suite that was running passes 3/3 standalone, and a full
re-run with the identical working tree exited 0 end-to-end. Roughly one run in
three. It is listed here rather than explained because **an intermittent fault I
cannot reproduce is not a fault I have diagnosed** — see §14 lesson 66 for the
false attribution I nearly published about it. CI runs on Linux and is the
authoritative gate; it has not exhibited this.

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

### The non-secure-context branch — measured in a browser, and it does not execute

**Superseded by a peer measurement. See §14 lesson 67.** The text below described
the stub, and the stub verifies the behaviour of a branch Chrome never takes.

A peer served the live site over plain HTTP on a **LAN IP** — `127.0.0.1` is a
secure context in Chrome, so localhost cannot reproduce this — and found that in
an insecure context `navigator.mediaDevices` is `undefined`, so `hub.acquire()`
throws before `_attachWorklet()`'s guard is ever reached. Their control: the
HTTPS warning printed **0** times while `modelsLoaded` read **1**.

Two consequences, both now fixed in 5.4.14:

- My claim that this path made a *positive false claim* was **wrong** — the
  panel already said `unavailable`.
- `unsupported` had one writer and it was unreachable, so `needs https` could
  never render. `initialize()` now records it **before** the device is touched,
  and `_wakeWordStatus()` ranks it above the setup failure it causes.

The stub is kept, with what it proves relabelled: it verifies the fallback on
engines that expose `mediaDevices` insecurely, which is why the recording site
deliberately does not `return`. On Chromium that branch is unreachable; on other
engines it is live. The original description follows.

`_attachWorklet()` has a branch that fires when `window.isSecureContext` is
false: it warns, falls back to a bare analyser so the mic meter still moves, and
**returns before `this.running = true`**. It has been the longest-standing
unmeasured path in this release, and it is the same method whose *other* branch
carried the fabricated accuracy claim, so it deserved better than a reading.

It is now measured — with a precise limit on what that word covers.
`tests/wake-word-secure-context.js` extracts the method from the served source by
brace-matching and **executes both branches** against a stubbed audio graph, 20
checks. Every insecure-branch assertion is paired with the same assertion on the
secure branch, so a harness that reached neither cannot report success. The
invariant it exists to hold is one sentence: **an insecure context must never
leave `running` true**, because `running` is what the rest of the system reads as
"we are listening", and the comment at `resumeFromSuspend` already says the
truth is whether the graph exists.

What that does **not** establish: no real browser has ever run this code over
plain HTTP. The stub is my model of `AudioContext`, `audioWorklet.addModule` and
`createAnalyser`, and a model that is wrong in the same direction as the code
will agree with it. The honest claim is *the branch does what the source says it
does*, not *the branch behaves correctly in Chrome on `http://`*. Production is
HTTPS, so the branch is unreachable there by design — which is why it has stayed
unmeasured for so long and why executing it was worth the effort anyway: an
unreachable path is exactly where a lie survives.

Its mutation harness is `tests/wake-word-secure-context.mutations.js` (7/7
killed, deliberately outside CI). It produced lesson 60, which is the more
useful output of the two.

### Other

- **CSS `:has()`** is used in one rail rule. Unsupported browsers lose a layout
  refinement, not function. Unverified against a real browser.
- **`public/models-alternative/` (127 MB, 123 files) was not removed.** It looks
  like dead weight, but the spec permits removing only what is *demonstrably*
  redundant, and that was not demonstrated. Recorded as audit finding P12 and
  deliberately deferred.
- **1 moderate `npm audit` advisory**, pre-existing.
- ~~The flag has never been enabled in production. Everything about the flag-on
  experience is tested but not observed.~~ **FALSE as of ~11:18 on 3 September**,
  and this line is the last of the flag-off claims to be corrected — the others
  were found and annotated in §1, §12 and §13.9 a day earlier. It survived that
  pass because I corrected the sites that mentioned a *date* and this one states
  the property with no date attached, so it did not match. Recorded as its own
  small lesson: **a search for stale claims keyed on the evidence they cite will
  miss the ones that cite none.** The flag-on experience has since been observed
  extensively by the peer session in a real browser — see §12 and §13.9.

### Left for the owner: database backup schedule and retention

5.0.9 makes the deploy script take a verified `pg_dump` before it replaces the
container, which closes the gap in 12.4 for the case the gap was found in. It
deliberately does **not** decide the broader policy.

- **There is still no scheduled backup.** The database is protected at deploy
  time and at no other time. A deploy is not the likeliest way to lose data —
  it is simply the moment this project controls. Anything else that damages
  Postgres between deploys is covered only as far back as the last deploy.
- **Nothing prunes the dumps.** They are ~172 KB each against 32 MB tarballs,
  and the tarballs have no retention either, so this adds 0.5% to an existing
  unbounded growth rather than a new problem. Deliberate: untested code whose
  job is to *delete backups* is a worse risk than disk usage, and a retention
  policy is a judgement about how far back the owner wants to be able to go.
- **The backup does not block a deploy when it fails.** It warns, twice,
  including in the closing summary. A deploy has no known path to data loss, so
  refusing to ship an urgent fix because Postgres hiccuped trades a certain
  cost against a hypothetical one. If the owner would rather never deploy
  unbacked, that is a one-line change from `warn` to `die`.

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

### The microphone still hears the room, and 5.1.5 does not fix that

Two microphone defects were reported. They look alike and they are not alike,
and conflating them would let the second one ship as "fixed".

| | **fabrication on silence** | **far-field speech** |
|---|---|---|
| observed | `"Thank you very much."` appeared as the owner's turn in a silent room, and was answered | a Google Home ~3 m away announced the washing machine had finished; it was transcribed as `"We're watching the team, that's all"` and answered |
| what the microphone captured | **no speech** | **real speech** |
| `no_speech_prob` | high | **low — correctly** |
| caught by `lib/speechEvidence.js`? | yes | **no, and it should not be** |
| status after 5.1.5 | **fixed** | **bounded and instrumented, not gated** |

The gate asks whether there was speech behind this audio, and for the smart
speaker the honest answer is yes. Whisper is not hallucinating; it is
transcribing, accurately, a real human voice that happens not to belong to the
owner. Every signal the gate reads is behaving correctly.

The rule that stops the silence fabrication is *weak acoustics AND filler text*.
The smart speaker fails both halves: the acoustics are confident because it
really is speech, and `"We're watching the team, that's all"` is a sentence, not
filler. It is admitted, correctly, by every signal the gate has.

**Gating this needs speaker identity or a confidence model, and there is no data
to build one from.** No corpus exists of this room, this microphone, this speaker at
this distance. Picking a number now would be inventing evidence — the exact
failure this release has spent its length identifying elsewhere. It would also
be the worst kind, because a threshold set too high silently discards the
owner's real speech, and he would experience that as Frost ignoring him with no
error and nothing to read.

What 5.1.5 does instead:

1. **Bounds the blast radius.** Before this release, `conversationActive` was set
   on a wake word and cleared only by explicit session end. Five separate sites
   re-armed the recorder, each asking `if (this.conversationActive)` — so no
   single place could ever decide to stop. One wake-word hit opened an unbounded
   record → transcribe → record loop. All five now funnel through one gate with
   two policy bounds: three consecutive unusable turns, or two minutes absolute
   from the start of the conversation. These are **policies, not measurements** —
   a policy needs only to be stated and honoured, and needs no corpus.
2. **Records the evidence.** Every accepted turn now logs its `no_speech_prob`
   and `avg_logprob` to the browser console. That is the raw material a real
   threshold would be derived from, and it did not exist before, because
   `server.js` requested Whisper's short response format and returned
   `{ text }` alone.

**Honest boundary:** neither bound helps a *continuously* chatty room inside the
two-minute window. If the television is on and the wake word fires, Frost will
hold a short conversation with the television and then stop. That is strictly
better than the previous behaviour, which was to hold that conversation
indefinitely, and it is not the same as a fix.

Failing closed is cheap here and that asymmetry drove the design: ending a
conversation early costs one wake word; leaving it open costs an open microphone
transcribing the room.
---

## 12. Production verification with the flag off

> **Dated 5.0.2 (2026-09-03, morning).** Every row below is a real measurement of
> a flag-**off** production. The flag was enabled at ~11:18 the same day, so
> this section documents a state production is no longer in. It is kept unedited
> because it is the evidence that shipping-disabled worked; re-running it today
> would measure a different system and answer a different question. See 13.9.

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

### 12.3 Five ways to measure this host wrongly

Every one of these produced a wrong answer during real verification, and all
five are instrument artefacts rather than faults. They are recorded because
the next person will reach for the same obvious check.

**0. `/api/models` returns spaceships.** The obvious endpoint for "is the AI
backend up, and what does it serve" is one path segment away from the right
one, returns HTTP 200, returns a JSON array of names, and has nothing to do
with AI:

```
GET /api/models     -> ["ST-defiant.glb","anubis.glb","scifi_drone.glb", ...]
GET /api/ai/models   -> proxies LocalAI /v1/models; 502 when it is unreachable
```

The first is the site's 3D mesh catalogue. The response *shape* is identical
to what an AI model list would look like, so a left rail fed from it would
have reported "19 models, healthy" while LocalAI was stopped — confidently,
plausibly, and in the one panel whose purpose is honest health. **The name was
more legible than the content**, which is the same mechanism as the
`content.json` trap below and fails in the same direction: not with an error,
but with a believable number. A peer session hit this while building the rail.
The wiring suite now asserts `/api/ai/models` is used and that a bare
`/api/models` appears nowhere, and the assertion is mutation-proven.

**1. `content.json` does not contain the posts, and looking for them there
fails in the exact shape of data loss.** The obvious integrity probe — check
the live `content.json` for posts and gallery entries — returns `posts: 0,
gallery items: 0` against a completely healthy, byte-identical 4383-byte file.
Its top-level keys are exactly two, `hero` and `sections`; there is no `posts`
key and never was. Posts live in Postgres and are read through `/api/posts`.
So the wrong check reports catastrophe, loudly, on a perfectly intact file.
**Verify content with `/api/posts` (count `"title"`), not with `content.json`.**

An earlier draft of this paragraph listed more top-level keys than that, and
the way it got them is itself the lesson. The keys were read with a grep for
`"[a-zA-Z]*":`, which is **depth-blind** — it matches a key at any nesting
level, so names living inside the eight-element `sections` array were promoted
to the top level by the instrument rather than by the file. A peer session
caught the wrong list and attributed it to reading the stale 2931-byte repo
copy instead of the live one. That diagnosis was wrong: the md5 was
`2057fb6b`, the live file, identical to theirs. **Both sides had the right
conclusion and the wrong reason** — the file genuinely holds no posts, but
neither of us had actually parsed it. `node -p "Object.keys(...)"` settles it
in one line and grep cannot.

**2. `data/posts.json` is the same trap, and strictly worse.** It exists on
the host, is 16,882 bytes, parses cleanly, and has not been written since 27
May. It yields **five posts, none with galleries**, against a live site with
ten posts and one seven-caption gallery. Nothing reads it; it predates the
Postgres migration.

The danger is that it fails *plausibly*. `content.json`'s `posts: 0` is absurd
enough to make a careful reader suspicious. `posts: 5, galleries: 0` looks
exactly like a partial data regression that ate half the content and the
gallery feature — a conclusion that gets acted on, at speed, during an
incident. **The source of truth is Postgres**: container `snfx-postgres`,
database `snfx`, table **`blog_posts`** — not `posts`. Querying `posts` returns
`relation "posts" does not exist`, which is true, unhelpful, and easily read as
"the posts aren't in Postgres either."

**3. `curl localhost:9900` on the NAS measures a different server.** Port 9900
is published to `192.168.1.5`, not `0.0.0.0`, so a loopback probe misses the
app entirely — it returns `000`, or worse, UNRAID's own webUI redirect, which
is a real HTTP response from the wrong service. It reads as an outage while the
site is perfectly healthy. **Always probe `http://192.168.1.5:9900`.**

**4. The uploads count is 17 or 18 depending on how you count.** `ls -1` says
17, `find -type f` says 18; the difference is a single `.gitkeep` dotfile that
`ls` hides. Both numbers are correct and neither indicates drift. The deploy
script uses `find`, older notes in this repository say 17, and comparing the
two will look like a regression that never happened.

The common thread with 12.2 is worth naming: **in all four, the instrument
returns a confident, well-formed, wrong answer.** None errors. A probe that
crashes is a good day; a probe that answers fluently in the shape you expected
is how a healthy system gets declared broken, or a broken one healthy.

### 12.4 The backups did not contain the site's content

Found by a peer session while checking 12.3, and it is the most consequential
defect in this document after 12.1 — with the difference that this one was
never triggered.

**For eight deploys, no backup contained the posts.** The deploy script's
tarball is scoped to `/mnt/user/appdata/snfx-online`. The site's ten posts are
rows in the `blog_posts` table in the `snfx-postgres` container, one directory
over, and nothing in `.deploy-backup/` held a copy of them. Verified by listing
the newest backup's contents: 305 entries, `data/` present with 17 entries
including `content.json`, and **zero** `.sql`/`.dump` data files. The two
`.sql` files inside are `migrate/schema.sql` and `002_auth_audit.sql` — schema,
not data.

**Why it looked complete.** The tarball *does* contain a `data/` directory
holding a `posts.json`, so the backup appears to carry the site's posts. It
does not. `data/posts.json` has not been written since 27 May; it parses
cleanly and yields five posts with no galleries, against a live site with ten
posts and a seven-caption gallery. It is a leftover from before the Postgres
migration, and nothing reads it.

**Why a deploy is exactly when it matters.** The initial reasoning was that
deploys do not touch Postgres, making this a theoretical gap. That is wrong.
`server.js` applies DDL to the database *on every boot* — the auth/audit
migration at line 3100 and the Frost Command Center schema block at line 3111,
the latter added by this release. Both are idempotent today, and both only
`warn` on failure. "Idempotent today" is the entire point: **the safety of a
migration is a property of the SQL currently in the image, not a property of
the backup.** A deploy ships a new image and then runs its DDL against the
owner's only copy of the content. The gap was introduced by 5.0 and closed by
5.0.9.

The Frost block was audited in the course of this: 9 `IF NOT EXISTS`, an
`ON CONFLICT (key) DO NOTHING` seed, and zero `DROP`/`TRUNCATE`/`DELETE`/
`UPDATE` statements. It is safe. That is a fact about this release, not a
guarantee about the next one, which is why the backup now exists rather than
the audit being treated as sufficient.

**What was changed** (`scripts/deploy-snfx-5.0.sh`):

- A `pg_dump` runs before the container is replaced, written next to the
  tarball it belongs with as `<label>-<stamp>.sql.gz`.
- **The dump is verified by counting rows inside it**, not by trusting an exit
  code. A dump that fails halfway still exits 0 through a pipe, still gzips,
  and still looks like a backup — the fourth variation tonight on the same
  theme. The count is read out of the `COPY public.blog_posts` block and
  compared against a live `select count(1)`; a mismatch warns that the backup
  is incomplete.
- A known-positive control on `admin_users`, because a zero from a broken
  counter and a zero from an empty table are the same zero, and they read as
  "backup fine, site empty" — the wrong half to believe.
- It **warns rather than aborting.** A deploy has no known path to data loss,
  so refusing to ship an urgent fix because postgres hiccuped would trade a
  certain cost against a hypothetical one. The failure is repeated in the
  closing summary so it cannot scroll past.

`scripts/rollback-snfx-5.0.sh` now states plainly that it does **not** restore
the database, and points at the dumps for the case where the database is what
is actually wrong. That sentence exists precisely because `data/posts.json` in
the tarball implies otherwise.

Retention is deliberately not implemented. The tarballs have none either, and
172 KB per deploy against 32 MB tarballs is not the problem worth solving with
untested code that deletes backups. Schedule and retention are the owner's
call; this closes the gap without inventing policy.

**A note on how the tests for this were written, because the first version was
wrong in the night's characteristic way.** The initial assertions searched the
script for `pg_dump`, `admin_users` and `CONTROL`. All three strings also
appear in the *comments and warning messages describing them*, so mutations
that replaced the real `pg_dump` invocation with `true`, and the real row
counts with hardcoded literals, **passed**. Three of eight mutations survived.
The checks were matching a comment about the thing rather than the thing —
the same error as grepping `^const api` in 12.1 and finding it in correctly
wrapped files. Rebound to the exact assignments (`POSTS="$(dump_rows …)"`), the
suite catches **9 of 9**, including a synthetic prefix-collision case proving
the row counter anchors on `blog_posts ` with the trailing space and does not
silently swallow a `blog_posts_tags` table.

---

### 12.5 The success criterion I signed off unmet

Spec line 691 is one of the fifteen items under *"Do not consider version 5.0
complete unless"*:

> Command-center mode works when enabled.

It did not work. It could not be entered at all, and if entered it was an
opaque full-screen panel containing the single grey word "Idle". I marked
section C delivered across ten releases, 5.0.0 through 5.0.9.

**Two independent defects, both mine.**

`deriveMode()` returns `COMMAND_CENTER` only when `commandCenterRequested` is
true. Exhaustive grep of the running container found the flag initialised to
`false`, a setter, a clear-on-disable, and exactly one real call site —
`Frost.js:379`, passing `false`, the dismissal when the panel closes. Nothing
anywhere passed `true`. **The exit was written against an opener that did not
exist.** The comment I left at that line reads "the next wake word reopens
into a full-screen view the user just dismissed", which assumes an opener; I
wrote the assumption down and never wrote the thing.

And the surface itself was a frame. `buildCommandCenterSurface()` built a
scrim, a grid, a state pill and one deliberately empty rail. Spec 251-272 asks
for five things in the centre, a left rail of service status, a right rail of
agent activity, and a header carrying voice state, connection state and
measured latency. One of those eight existed.

**How it passed 31 tests.** The tests were written by the same session that
wrote the shell, with no browser, and they assert what the shell contains. A
suite cannot distinguish a frame from an interface when the same faculty
produced both. This is 12.2's self-referential-expectation problem operating
at release scale rather than at function scale: derive your expectations from
the artifact and the artifact always conforms.

It took the owner enabling the flag and reporting *"I don't see an interface
at all"* to surface it. He is, for the logged-in view, the only working
instrument either session has.

**A measurement that reframed the repair.** `.frost-panel` is already
`position: fixed; inset: 0; z-index: 9001` and `.frost-cc-surface` was
`z-index: 100`. The panel was not losing to the command centre — **it was
covering it.** Two full-screen overlays, the wrong one in front. So the
surface now sits at 9001, the panel's own value, and hosts the panel inside
it. Taking the number from the element being replaced rather than picking a
large one is what preserves `.frost-orb` (9000) and `.frost-mute-btn` (9001),
both of which would otherwise have floated on top of the command centre. That
regression was found by listing every `z-index >= 90` in `style.css` rather
than by reasoning about the elements that came to mind.

**What §C looks like now**

| spec | built |
|---|---|
| 253-258 centre: conversation, transcript, response | the real `.frost-panel`, reparented — not a second chat UI |
| 260-262 left rail: service status from existing health mechanisms | `/api/health` status + uptime, `/api/version` build, `/api/ai/models` LocalAI reachability + model count, `navigator.onLine`, live value of the real model `<select>` |
| 264-266 right rail: OpenClaw activity, only when genuine | still empty, still hidden — no integration exists, so any content would be invented |
| 268-272 header: voice state, connection, measured latency, assistant state | state pill, mic capturing/idle, WebSocket `readyState`, and two measured spans |
| 277-278 responsive, mobile focused on conversation | rails stack at 900px, disappear at 560px |

**The rails are not symmetrical, and that is the point.** I had applied line
280 — *hide empty panels instead of filling them with fake content* — to both
rails, and used it to justify shipping neither. It justifies the right one:
there is an openclaw container on the NAS but no integration in `server.js`,
so any activity feed would be fabricated. It does not justify the left one.
Line 262 asks for status *"only using data already available through existing
health mechanisms"* and those mechanisms exist. **"No fake content" is not a
licence to ship no content when real content is available.**

**Latency is measured or it is absent.** Spec 271 says measured; 279 forbids
fabricated metrics. What is measurable is bounded by the seam: `stateFromFlags`
collapses four VoiceController booleans and can only ever emit
`listening | speaking | thinking | arming | idle` — there is **no
`transcribing` flag**, so a separate STT figure is not observable from here.
So there is no STT figure. Two spans are honestly measurable and both are
reported: microphone-close to first audible word, and the duration of
`thinking` inside it. Every meter renders **nothing at all** until it has a
value — not `--`, not `0 ms`, because a dash reads as "measured, zero" to
anyone who did not write it.

### 12.6 A gauge wired to reset to green after every alarm

Three sites emitted a hardcoded health claim. The worst of them is not the one
that never updates:

```js
// Frost.js, the error branch
onError: (msg) => {
  statusEl.textContent = '⚠️ ' + msg;
  setTimeout(() => { statusEl.textContent = 'Online — LocalAI'; }, 5000);
}
```

That is not a field that fails to update. **It is a timer that erases true
negative information and replaces it with a false positive.** At the one moment
the status could be informative — something has just failed — it shows the
truth for five seconds and is then *scheduled* to assert the service is up.
With LocalAI stopped, every failed turn ends with the interface claiming
LocalAI is Online. A stale gauge is inert; this one actively converts a correct
alarm into an incorrect all-clear, on a delay, forever.

The other two are ordinary by comparison:

```
Frost.js:248    statusEl.textContent = 'Online — LocalAI';        // idle reset
app.js:4256     '<div class="frost-header-status">Online — LocalAI</div>' +
```

None of the three is a readout. **None of them is an instrument.** The string
is a literal, never derived from anything: LocalAI could be stopped, the
container down, the backend unreachable, and all three would still say Online.
It was in the owner's screenshot while I was writing a section about honest
system health, and step 2 of the repair would have reparented it into the one
surface whose spec section is about exactly that.

Spec 279 forbids fabricating system health; 309 names fake telemetry outright.
Pre-existing describes its origin and is not a defence of carrying it forward.
The health claim is gone from all three; `LocalAI` remains because the provider
is a real configuration fact. The left rail carries the reachability, probed.

**A note on how the third site was found, because it nearly was not.** A peer
session reported one occurrence, in `app.js`, "never reassigned, never bound" —
a codebase-wide conclusion drawn from a two-file search that never touched
`Frost.js`. Their first attempt at the wider search used `grep --include=*.js`,
which BusyBox on this host does not support: it printed a usage block and
exited 1, but the two control lines *below* it in the same script ran and
looked healthy. The natural read of that output is "search ran, no matches,
controls green." **A failing search and a clean result are visually adjacent.**
Same family as the `$?` → `True` case in section 14: the surrounding evidence
was more legible than the failure.

**The probe has a deadline, and the deadline is the point.** `/api/ai/models`
proxies LocalAI's `/v1/models`, and that server-side `fetch` has no timeout of
its own. A LocalAI that hangs rather than refuses would hold the request open
and leave the rail displaying its last good value with a request still in
flight — a stalled instrument that still looks like a working one, which is
the entire subject of section 14. An `AbortController` at 4s renders
"unreachable" instead.

---

### 12.7 The chat window would run whatever the internet told it to

Found while assessing the UI addendum, in code that predates this release and was
never part of its scope. `public/js/app.js` writes the assistant's reply into the
DOM twice:

```js
app.js:4854   div.innerHTML     = formatMarkdown(content);
app.js:5018   msgDiv.innerHTML  = formatMarkdown(assistantText);
```

`formatMarkdown` substituted `**bold**`, `` `code` `` and `[a](b)` into HTML tags
and **never escaped its input**. Anything the model emitted that looked like
markup was markup.

That alone would be a latent bug. What makes it a live vulnerability is where the
text comes from:

> `/api/ai/search` (server.js:2576) proxies **SearXNG** → a third-party page's
> text enters the model's context → the model echoes some of it → it lands
> unescaped in `innerHTML` **inside the owner's authenticated session**, with his
> cookies, on his own domain.

The attacker does not need access to anything. They need a page that ranks for a
search the owner might run. `<img src=x onerror=fetch('/api/admin/...')>` in the
body text of an indexed page is the whole exploit.

**Escaping is necessary and not sufficient.** `javascript:alert(1)` contains no
character that HTML-escaping touches, so `[click](javascript:alert(1))` survives
a correct escaper intact and becomes a working link. Two mechanisms are required
and both are now present:

### The third site, and why the first fix was the wrong shape

The paragraph above was written, committed, released as 5.1.2 and **deployed**
before a colleague asked a question that turned out to be the important one:

> "Your report names `formatMarkdown(reply)` at 4854 and 5018 — the assistant
> path. The **user** bubble also produced a live `<b>`. Is your fix inside
> `formatMarkdown`, or at the two call sites? I can't distinguish those from the
> DOM. You can, in one grep."

The fix was inside `formatMarkdown`, so both bubbles were covered and the answer
to the literal question was "yes, closed". But the question was better than its
answer, because checking it properly meant enumerating **every** dynamic
`innerHTML` in the chat region rather than the two I already knew about — and
that surfaced a **third site the fix did not cover**:

```js
app.js  var html = '🔍 <strong>Web results:</strong><br>';
        data.results.forEach(function (r, i) {
          html += (i + 1) + '. <a href="' + r.url + '" …>' + r.title + '</a><br>';
        });
        searchDiv.innerHTML = html;
```

`r.title` and `r.url` are SearXNG's, which is to say **arbitrary third-party web
pages', rendered raw**. This is strictly worse than the chain documented above,
because it is *shorter*: there is no model in the loop that might decline to echo
the payload. Whatever a page puts in its `<title>` is rendered unconditionally,
and `r.url` lands directly in an `href`, so `javascript:` works too. The only
thing needed is a page that ranks for a search the owner runs.

The lesson is the colleague's, stated exactly:

> **The fix names the sites you found, and the vulnerability is defined by the
> property.** `formatMarkdown` was the thing you searched for; unescaped
> `innerHTML` was the thing that was wrong.

Three consequences, all now in the code:

1. The search render was **extracted into `renderSearchResults()`**, purely so a
   test can *execute* it against hostile payloads. Inline, it could only ever
   have been grep-asserted, and this document already records what a
   grep-asserted security property is worth.
2. A test now pins the **property, not the sites**: every `innerHTML` assignment
   between `appendMessage` and `frostVoice` must be a static literal or pass
   through an escaping renderer. A fourth site cannot be added silently. It is
   mutation-proven by inserting `searchDiv.innerHTML = data.raw`, which it
   catches.
3. That property test carries its own control asserting the region was actually
   located — an empty slice would otherwise pass it for the wrong reason, which
   is the ninth entry in section 14 wearing a different hat.

One further note, because it is the same mistake in miniature: the first version
of the anchor-breakout assertion checked `!/onmouseover=/i.test(html)` and
**failed against correctly-escaped output**. The payload had been escaped to
`onmouseover=alert(1)` sitting harmlessly in the anchor's *text*. The string was
present; the defect was absent. It now tests **attribute position** —
`<a …>` tags are extracted and checked for `on*=` — which is the property the
name always claimed.

- `escapeChatHtml` — escapes `&`, `<`, `>` and `"` **before** any tag
  substitution, so the substitutions remain the only source of markup. `'` is
  deliberately not escaped: every attribute the renderer emits is
  double-quoted, and an apostrophe in prose is not a defect. That is a claim
  about the emitted markup, so it is pinned by the attribute-breakout test
  rather than asserted here.
- `safeChatUrl` — an **allow-list** (`https:`, `http:`, `mailto:`), not a
  deny-list. A deny-list is the intuitive fix and the wrong one: it must
  enumerate every dangerous scheme and gets case, leading whitespace and novel
  schemes wrong. The test pins the allow-list shape explicitly so the intuitive
  regression cannot pass.

`tests/frost-markdown-escaping.js` **executes** the real functions — extracted
from `app.js` by brace-matching — against real payloads, rather than grepping for
the presence of the fix. Two things about it are deliberate:

1. It includes a **control asserting ordinary markdown still renders**. Without
   it, every single security assertion would also pass for a `formatMarkdown`
   that returned the empty string. A test suite that a broken-but-safe function
   passes is not measuring safety, it is measuring silence.
2. Two of its assertions are named honestly rather than flatteringly. The
   uppercase-scheme and leading-whitespace cases **cannot fail** against an
   allow-list, because an allow-list fails *closed* on both. Naming them "is
   neutralised" would have read as protection that was not there; they are now
   labelled as such and paired with controls that pin what `/i` and `.trim()`
   actually buy, which is the *usability* half.

That second point emerged from the mutation run. Two of the first five mutations
were reported MISSED — and the tests were right; **the mutations were wrong.**
Making the allow-list case-sensitive or dropping the trim rejects *more* URLs, so
neither introduces a defect. Re-mutating with the realistic regression (allow-list
→ deny-list) gives **7 caught, 0 missed**. A mutation that survives is not
automatically a gap in the tests; it can be a mutation that does not break
anything, and the two are distinguished only by reading it.

Separately, and recorded for the addendum's performance work: line 5018 rebuilds
the **entire** message `innerHTML` on **every streamed token**.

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

### 5.4.14 — `needs https` made reachable, muted wake meter painted

PR #88, merged `32b2f35`, released `0749035`, deployed and verified.

Two peer-measured refutations of claims I made reviewing 5.4.12. Both fixes
are in section 14, lessons 67 and 68. What is recorded here is the deploy
evidence.

```
/api/version   {"version":"5.4.14","frostCommandCenterEnabled":true}
index.html     Frost.js?v=27
served         Frost.js?v=27          200   61,742 B
               VoiceController.js?v=20 200   74,889 B
               WakeWordDetector.js?v=10 200  29,499 B
```

Verified against the **served bytes**, not the repo copies:

```
WWD  isSecureContext sites = 2 (exactly)   recorder idx 7,086 < hub.acquire idx 12,088
WWD  recording site returns = False        <- load-bearing; see lesson 67
VC   unsupported -> setupFailed -> muted -> null guard   (comment-stripped)
F    surfaceEls.wakeMeter.set('muted') present
     ZZZ_NO_SUCH_SYMBOL in WWD = 0         <- control
```

All three served files are content-identical (LF-normalised) to the repo
files the suite graded — `492E882B5C7D`, `BC9C1F4F1F3F`, `EFEEEFC0E157` —
with a negative control proving the comparison discriminates. **Production
runs exactly the code that 71 checks and 24 mutants were run against.**

The uploads permission check added in 5.4.13 printed `ok container can write
/app/public/uploads` again, unprompted, in a second real deploy.

Two probe defects caught during this verification, both mine, both the same
shape as the ones in section 14:

- My ordering probe searched for `wakeWordSetupFailed) return 'unsupported'`.
  It returns `'unavailable'`. The string never matched, the check reported
  `ordered=False`, and **the code was correct the whole time**. A probe that
  cannot match reports a failure indistinguishable from a real one.
- My payload gate counted `^public/models/wakeword/.*\.onnx$` and got 3 where
  my 5.4.13 note said 5. Neither number was the file count: the directory
  holds **4** files and `frost.onnx.data` does not end in `.onnx`. Resolved by
  comparing the payload against `git ls-tree` for that path — 4 and 4,
  identical names. **Compare against the source of truth, not against a
  number you wrote down last time.**

### 5.4.16 --- the detector reference the `needs https` fix reads through

PR #90, merged `2997413`, released `939f1ba`, deployed and verified.

A peer-measured finding: `_wakeWordStatus()` opens with `if (det && det.unsupported)`,
which **short-circuits on a null detector**, and the comment directly beneath it
claimed the detector "is torn down on failure and cannot be asked afterwards".
The fix shipped in 5.4.14 was correct only because that sentence was false.
Recorded as lesson 69; the comment now documents the invariant the code actually
relies on.

```
/api/version    {"version":"5.4.16","frostCommandCenterEnabled":true}
index.html      Frost.js?v=28
resolved chain  Frost.js?v=28 -> VoiceController.js?v=21 -> WakeWordDetector.js?v=10
served          Frost.js?v=28             200    61,742 B
                VoiceController.js?v=21   200    75,957 B
                WakeWordDetector.js?v=10  200    29,499 B
```

Each link in the chain was resolved from the file that references it, not from
`index.html`, which only names Frost. All three served files are content-identical
(LF-normalised) to the repo files the suite graded, with a negative control
proving the comparison discriminates.

`Frost.js` is 61,742 B at v=28 and was 61,742 B at v=27. **A size that cannot
change is not evidence that the file did not**: the only edit was an import
line going `?v=20` to `?v=21`, the same length. The content check is the hash,
and it is the reason the size is a footnote here rather than a conclusion.

The verification instrument itself was wrong on the first pass and reported a
false difference on exactly one of the three files. That is lesson 71, and it is
the most useful thing this deploy produced.

Payload gate: 282 entries, 27.53 MB, all five must-not patterns 0, all seven
must-exist patterns 1, wake-word model files counted against `git ls-tree` ---
4 and 4. The uploads permission check added in 5.4.13 printed `ok` again,
unprompted, in a fourth real deploy.

### 5.4.17 --- tests and docs, byte-identical runtime, and a regress worth naming

PR #91, merged `f57fc0c`, released `7696fb5`, deployed and verified. Contains the
message-observable test owed to the peer session and lesson 71. No file under
`public/` changed, so no asset version was bumped.

Deployed anyway, under the convention settled earlier in section 11: a release
that exists on `main` but not in production makes `/api/version` disagree with
the repository, and the peer attributes every measurement by sampling that
endpoint inside each browser context. A stale label there costs more than a
no-op deploy.

Verified with the **repaired** instrument from lesson 71 --- bytes to a file, no
pipeline in the path:

```
/api/version   5.4.17          index.html -> Frost.js?v=28   (chain unchanged)
Frost.js?v=28              IDENTICAL  200   61,742 B   13be26e21d51
VoiceController.js?v=21    IDENTICAL  200   75,957 B   37d92febe775
WakeWordDetector.js?v=10   IDENTICAL  200   29,499 B   efeeefc0e157
negative control (repo Frost vs served VoiceController)    discriminates
```

All three hashes are identical to those recorded for 5.4.16, which is the actual
claim being made: **the runtime bytes did not change, and that is measured rather
than inferred from the diff.** The same file that the broken instrument called
DIFFER now reads IDENTICAL, which is the closing control on lesson 71.

**The regress, stated rather than hidden.** Writing a deploy record is a commit;
a commit to `main` cuts a release; deploying that release owes a record. The
record for release N can only ever land in release N+1, so the last release in
any chain is necessarily undocumented by its own report. That is not a defect to
be engineered away, it is a fixed point --- and the honest response is to say
which key survives it. **The durable attribution key is the runtime hash, not the
version label.** The three hashes above identify the code under test regardless
of what number `/api/version` is displaying, and they are what the peer's arms
should be matched against if the two ever disagree.

### 5.4.18 --- the verdict outlives the detector, and a deploy gate that lied

PR #92, merged `812b2ae`, released `e43ecdd`. Fixes the lifetime defect the peer
measured (lesson 72), corrects the 5.4.16 comment that argued for it, and
rewrites lesson 71's mechanism, which they refuted.

```
/api/version   5.4.18   index.html -> Frost.js?v=29 -> VoiceController.js?v=22 -> WakeWordDetector.js?v=10
Frost.js?v=29              IDENTICAL   d26e325010de   (was 13be26e21d51)
VoiceController.js?v=22    IDENTICAL   5c2c9dac6930   (was 37d92febe775)
WakeWordDetector.js?v=10   IDENTICAL   efeeefc0e157   (unchanged, correctly)
negative control (repo Frost vs served VoiceController)    discriminates
```

`WakeWordDetector.js` keeping the hash it has held since 5.4.14 is the useful
reading here: the fix is entirely controller-side, and the bytes say so.

**The deploy exposed a defect in its own verification.** The gate printed

```
ok  FROST_COMMAND_CENTER_ENABLED=<unset, defaults to false>
```

while the app it had just verified was serving `frostCommandCenterEnabled: true`.
Both are accurate about what they measured. `isCommandCenterEnabled()` resolves
`settings.json`'s key, then its `integrations` sub-object, and only then the
environment --- so the gate was reporting **one of three inputs, labelled as the
decision**. On this host the env var is unset and settings say true.

That is the release's own recurring shape, found in the tooling that checks for
it: a reading that is true about the thing it measured and false about the thing
the reader will take it for. It is worse than printing nothing, because a line
under `==> Verifying` is read as confirmation --- and the property it appears to
confirm is the feature flag, which is the entire rollback story.

Fixed by asking the app what it decided, via the `/api/version` it already serves
to every browser, so the gate has no second source of truth to drift from. A
failed read now warns instead of falling back to the env var, because falling
back would be the original defect wearing an error path. Four checks in
`tests/deploy-rollback-scripts.js` hold it, and the script was syntax-checked by
the real interpreter on the NAS rather than locally.

### 13.8 5.4.19 --- the fixed gate, checked by using it

Deployed from PR #93 (`bba5b80`, release `06ce9e6`). The new script was scp'd to
`/tmp/deploy-new.sh` and run **from there** rather than from the deploy directory,
for two reasons: bash reads a script incrementally, so a deploy that extracts a new
copy of the script it is currently executing is reading a file that changes
underneath it; and running the new copy is the only way this deploy exercises the
gate it shipped. `DEPLOY_DIR` is hardcoded, so location does not change behaviour.

The gate printed what it had been unable to say for six previous deploys:

```
ok   command centre is true (as the app itself reports it)
ok     from env FROST_COMMAND_CENTER_ENABLED=<unset>, plus data/settings.json
```

Headline is the decision; the env var is demoted to an input, named as one. This
line is the evidence for lesson 76, produced by the fix rather than asserted about
it.

**The verification claim for this release is an identity, not a difference.**
5.4.19 changed no file under `public/`, so the predicted result was that all three
runtime hashes match 5.4.18's exactly:

```
api                      5.4.19  frostCommandCenterEnabled: true
Frost.js?v=29            d26e325010de   IDENTICAL
VoiceController.js?v=22  5c2c9dac6930   IDENTICAL
WakeWordDetector.js?v=10 efeeefc0e157   IDENTICAL
negative control                        discriminates
```

Worth stating because a suite of `IDENTICAL` rows reads like a null result, and
here it is the assertion: a tooling-only release that moved a shipped byte would
be a defect, and this is the instrument that would have caught it. The negative
control is what separates "all three agree" from "the comparison is broken" ---
the distinction §14's catalogue exists for.

Accepting a known regress: the terminal release's own deploy record necessarily
lags the release, since the record is written after the deploy it describes. The
runtime hashes above are the durable attribution key, not this document's ordering.

### 13.9 The flag has been on since ~11:18, and this report said otherwise

Chasing the 13.7 gate defect to its end meant asking the question the gate had
been answering wrongly: *what has the flag actually been, and since when?* The
answer changes claims in sections 1 and 12.

Live `data/settings.json` carries `"frostCommandCenterEnabled": true` at top
level. The env var is unset and absent from `docker-compose.yml`, and
`integrations` is empty — so settings is the only input that is set, which is
why `isCommandCenterEnabled()` returns true.

Dated across every deploy backup, with a per-row control (below):

```
07:20  snfx-5.0.7    key absent      flag off
07:30  snfx-5.0.8    key absent      flag off
        ---- enabled ~11:18, see below ----
13:39  files-511     "...":  true    flag ON
...    every later backup            flag ON
22:57  snfx-5.4.20                   flag ON
```

**Who turned it on, and when.** The peer session did, at **~11:18**, on Joris's
explicit instruction — *"flip it and show me"* — and the same session then found
that the headline feature of 5.0 was an empty shell, produced the gap analysis
and handed over the work that became 5.1.1. So "every release from 5.1.1 onward
ran with the flag on" is not a coincidence alongside that finding; it is the same
event. Their checkpoints are timestamped by the app at 11:18:20 and 11:56:53.

**I originally dated this 12:59:12, from the file's mtime, and that was wrong.**
`settings.json` holds around fifteen fields — `siteName`, `theme`, `accentColor`,
`mainModel`, `defaults{}` and more — and any admin change rewrites the whole
file. The mtime is an upper bound on when the *file* last changed and says
nothing about when the *field* last changed. Something else was edited at 12:59,
an hour and a half after the flag went on. The backups were the real evidence and
they bracket it correctly; the mtime added nothing but false precision. See
lesson 79.

**Production has run with the command centre enabled for every release from
5.1.1 onward.** That is the flag working as designed — it exists to be turned on,
and it was turned on deliberately. What is wrong is this document, which describes
flag-off as the shipped state in its opening line, its summary table and a
section heading, and a deploy gate that reinforced it six times in a row.

The two defects compound in the direction that hides them. 13.7's gate read the
env var, which is genuinely unset, and printed a confident *false*. This report
said the same. Two independent-looking sources agreeing, both reading the same
wrong input. The peer's browser measurements have shown `surfaceBuilt=true` and
`meterCount=5` throughout — that was the contradicting evidence, sitting in plain
sight in their reports, and neither of us reconciled it against my "flag off"
because each of us was measuring the half we owned.

Sections 1 and 12 are annotated rather than rewritten. They are correct
measurements of a state that existed; deleting them would destroy the evidence
that shipping-disabled actually worked, which was a gate of the release.

**How the dating was almost fabricated.** The first scan extracted
`data/settings.json` from each backup and printed `KEY-ABSENT` for every one of
twelve rows — including a backup taken four minutes earlier, which necessarily
contained the live file I had just read the key from. The contradiction is what
saved it: the archives store `./data/settings.json`, my pathspec lacked the `./`,
and `tar` matched no member and exited quietly. Twelve empty extractions, each
labelled with a conclusion it could not support.

That is the peer's lesson 68 — *never label a negative result with its
conclusion* — reproduced by me within hours of them filing it, in a scan built to
audit a defect of exactly this shape. The label `KEY-ABSENT` asserted a cause;
the honest label was `no output, cause unknown`. Re-run with a must-succeed
control per row (`siteName`, which is present in every settings file ever
written) the same twelve rows came back `ok` and `true`, and the control column
is what makes the four `key absent` rows at the bottom mean absence rather than
failure.

Had the contradiction not been available — had I scanned only the old backups,
where `absent` was the true answer — the void run and the real one would have
been indistinguishable, and I would have published a correct conclusion supported
by nothing. The rescue was luck in its timing and structure in its form: a
must-fire control turns that luck into a property of the instrument.

### 13.10 The STT path fired in production for the first time

Every claim in §11 about the speech loop being unexercised was accurate and is now
superseded. On the evening of 3 September the owner spoke to Frost and the peer
session captured the result from the live container logs.

```
Whisper turn, 24h                        : 7
Whisper turn, 20m                        : 7      <- all of them, in the window he spoke
control  must-exist "PostgreSQL connected" : 3
control  must-NOT   "ZZZ_NO_SUCH_LINE"     : 0
```

The reading that mattered was the pairing. `0 over 24h` had been true, and the
identical instrument now reports `7 over 20m` with a must-exist control at 3 and a
must-not control at 0. **The counter was correct and the path was simply
unexercised** — a dead-looking measurement that was measuring correctly, which is
the inverse of everything else in §14 and the reason both halves were worth
stating separately.

**First production evidence that the hallucination gate works.** Six of the seven
turns were Whisper silence fabrications and every one was dropped:

```
verdict              n     text                        no_speech_prob
keep                 1     "Hey Frost, how are you…"   0.172
filler-weak-speech   6     "Thank you." ×4             0.836 – 0.887
                           "Thank you for watching." ×2
```

`"Thank you."` and `"Thank you for watching."` are Whisper's canonical silence
artifacts — YouTube-subtitle training residue. **Separation was total: 0.172
against 0.836–0.887, with no overlap.** The accepted turn completed the loop
through three TTS requests with XTTS liveness OK and zero real errors. The gate
was built against exactly this adversary and had never met it until now.

The same log carried the defect recorded as lesson 82 — every one of those six
rejections logged `client: null`. Fixed in 5.4.22, and the evidence from these
six is gone either way.

**Corrected after the fact:** this section first said each of the six "threw away
a real measured room floor." Neither of us could have known that. The chat
microphone posts to the same route with no analyser at all, so a `client: null`
row may never have had a measurement to discard (§13.12). What the evidence
supports is narrower: the six arrived interleaved with TTS requests and with no
manual clicks between them, which matches Frost's auto-resume loop rather than a
button pressed once per turn. That is circumstantial, and it is now labelled as
such. From 5.4.23 the `source` field settles it outright.

### 13.11 5.4.22 --- the causal flag gate runs for the first time

PR #95 changed the deploy gate to read the endpoint the surface actually
consults, but it touched only `docs/`, `scripts/` and `tests/` --- no runtime
file --- so production went 5.4.20 → 5.4.22 and the new gate's **first real
execution was the 5.4.22 deploy**. The peer made this point before I did. A gate
that has never run is a gate nobody has seen fail.

It ran, and it printed what it was designed to print:

```
ok   running version 5.4.22
ok   command centre is true (from /api/settings/public, the endpoint the surface reads)
ok     from env FROST_COMMAND_CENTER_ENABLED=<unset>, plus data/settings.json
ok     /api/version agrees (true), so the two call sites are still in step
ok   host uploads dir holds 18 files
ok   no uploads were only present inside the image
```

The headline is attributed to the causal reader; `/api/version` appears as a
cross-check that can only ever say *the two call sites are in step*, never as the
answer. `FROST_COMMAND_CENTER_ENABLED=<unset>` is printed **beside** a `true`
verdict, which is the whole point --- the old gate would have read that unset env
var and reported the feature off while the site served it on.

Served bytes, resolved from the file that references each, `curl.exe -o` and
`Get-FileHash` throughout, never `curl | Out-String`:

```
index.html -> Frost.js?v=30              61,742 B  9e3181cd216c   identical to local
Frost.js   -> VoiceController.js?v=23    80,533 B  f075b56aee0c   identical to local
VC.js      -> WakeWordDetector.js?v=10   29,499 B  efeeefc0e157   identical to local, unchanged
negative control: Frost.js vs VC.js hashes differ (the instrument discriminates)
```

And the fix verified in the shipped bytes rather than in the repo:

```
VC:1100  this._turnAcoustics = acoustics.polls > 0 ? {
VC:1101  peak: acoustics.peak,          <- unconditional
VC:1108  loudFrames: acoustics.frames,  <- unconditional
VC:1177  acoustics.polls += 1
poll increment at offset 458, loudness guard at 707 -- increment first
acoustics.frames += 1 still inside the guard, so the averaging argument is intact
```

That last pair is the property everything hangs on, checked over the bytes a
browser receives. Mutants 5 and 6 of the acoustics harness are exactly the two
ways it breaks.

### 13.12 `client: null` had a second producer, and I had written it down myself

The peer found it: **`/api/ai/transcribe` has two callers and one route-level log
line.**

```
public/js/frost/VoiceController.js   Frost's voice loop -- measures acoustics, sends them
public/js/app.js:4785                the site chat microphone button -- no analyser at all
```

The chat mic posts `{ audio, model }` and no `acoustics`, so
`sanitiseAcoustics(undefined)` returns `null` and the row reads `client: null`
--- byte-identical to the row a *broken Frost analyser* produces. Two causes, one
value, in the field 5.4.22 had just been released to disambiguate. I verified
every claim at source before acting, and ran the census neither of us had run:
two callers in the whole repo, no third.

**The concrete cost was a falsification test I had published.** I told the peer:
*"`client: null` on a dropped turn after 5.4.22 means the fix is wrong or didn't
land, and mutants 5/6 are the first place to look."* On a chat-mic turn that
criterion fires, and it accuses a file the turn never entered. I handed someone a
red flag that a healthy system raises.

The corrected form: **`source: "frost-voice"` and `client: null` together** mean
the fix is wrong or did not land. The source field is now what makes the
criterion sound.

**The fix.** Each caller names itself; the server sanitises against a closed set
and logs it on both the turn row and the drop row.

```js
const KNOWN_TURN_SOURCES = Object.freeze(['frost-voice', 'chat-mic']);
sanitiseTurnSource(undefined)        -> 'unidentified'   // said nothing (cached old client)
sanitiseTurnSource('something-else') -> 'unrecognised'   // said something unknown (bug or probe)
```

Three decisions worth recording, all mine to make under the standing instruction:

1. **Not `model`.** It already distinguishes the two callers *today*, and the
   peer flagged the risk correctly: `model` is configurable from settings, so the
   day both callers point at one Whisper model the discriminator silently stops
   discriminating and no test fails. A field whose job is to identify the caller
   must mean nothing else.
2. **A closed set, not an echo.** Every value returned is one of five literals,
   so a newline or escape sequence in a browser-supplied string cannot reach the
   log *at all* --- injection is impossible by construction rather than filtered.
   The cost is that an unlisted caller logs `unrecognised` instead of its name;
   that cost is paid by the census test below, at CI time, which is a better
   place to find it than in log forensics.
3. **Two failure words, not one.** `unidentified` and `unrecognised` have
   different causes and different responses --- one resolves itself as caches
   expire, the other is a bug or a probe. Collapsing them would have repeated the
   exact mistake being fixed.

**`tests/transcribe-source-census.js` (26 checks)** is the part that survives me.
It walks `public/`, finds every fetch-like call to the route (literal or via
`WHISPER_ENDPOINT`), and requires each to name itself with a source the server
knows --- plus the reverse, that every declared source is actually sent by some
caller. Both directions matter: the forward one catches a new caller, the reverse
catches a stale entry that makes the corpus look like it has a producer it does
not.

The extractor has three positive controls, because a census that finds nothing
passes every check about what it found: it must report a missing `source` as
missing, read a present one, and **not** satisfy a missing one by borrowing the
next call site's. Two mutants, predicted to fail 2 checks each and observed to
fail exactly 2 each: removing `source` from `app.js`, and a typo in a source
name.

**What I actually got wrong here is worse than not knowing.** `VoiceController.js`
line 1347 --- my own comment, in the file I was reasoning about --- says the
server-side gate *"also covers app.js's microphone button, which had no filter at
all."* I documented the second producer while justifying moving the gate to the
server, and then wrote a one-producer falsification criterion anyway. The census
I failed to perform, I had already performed, for a different purpose, and never
re-read. See lesson 85.

**The peer's own retraction is worth recording** because it is the same failure
in the other direction: they told me the six dropped turns "each carry a real
measured room floor that was thrown away", which they could not have known ---
if any came from the chat mic there was no room floor to throw away. They had a
mechanism true of one producer and applied it to a population they had not
checked had one producer. Those six are **not** retroactively resolvable, which
is the strongest argument for this fix: had `source` been logged, they would be.

### 13.13 5.4.24 --- a constant above the ceiling of its own input

The peer put a live microphone in front of the instrument shipped in 5.4.22 and
it falsified, on its first run, the constant it sits underneath. Twenty turns,
two sessions, normal and deliberately quiet speech:

| verdict | text | `peak` | `loudFrames` | `polls` |
|---|---|---|---|---|
| keep | "Hey Frost, how are you doing?" | 19 | 0 | 50 |
| keep | "Hey folks, how are you doing?" | 17 | 0 | 50 |
| filler-weak-speech | "Oh" | 8 | 0 | 50 |
| filler-weak-speech | "Thank you." (x17) | 1 | 0 | 50-51 |

**Max `peak` across all twenty turns was 19. The guard was `maxAmplitude > 25`.**
Nothing had ever crossed it --- not noise, not a syllable, not clearly
transcribed speech that the system accepted and answered.

I had framed this in §9 as a noise-floor question: *"whether the room floor sits
just under 25 or nowhere near it."* That framing is wrong in a way worth
recording, because it implies the gate is roughly right and the floor is close,
and the remedy it suggests is a quieter room. The measurement inverts it. The
floor is 1 --- nowhere near. It is the **signal** that sits under the gate. A
threshold above its own input is not mistuned; it is off, and it has never had a
working regime at any point in its life. `peak` itself discriminates cleanly
(1 / 8 / 17-19 for silence / syllable / speech); only the constant on top of it
was dead.

**One constant, three defects.** All three follow from the same comparison:

1. `meanLevel` and `tilt` are gated on `frames > 0`, so both were null on 20 of
   20 turns. The two fields whose entire purpose is answering *"how far away was
   it?"* had never produced a single reading.
2. `heardSound` is set inside the guard, so endpointing always chose the 2500 ms
   *pre*-speech window instead of the 900 ms post-speech one.
3. **The one neither of us saw at first, and the reason this is a correctness
   bug rather than a latency one.** `lastSoundTime` is *also* only refreshed
   inside that guard. It therefore never refreshed, and the stop condition
   degenerated to `now - recordingStart > 2500`. **Every recording was a fixed
   2.5 second window from the moment the microphone opened, and any utterance
   longer than that was cut off mid-sentence.** The 10 s `maxTimer` could never
   fire. `polls` pinned at exactly 50-51 on all twenty turns --- 2500 ms at a
   50 ms poll --- is the arithmetic proof. The peer read this as "1.6 s of dead
   air after every utterance", which is the same mechanism seen from the
   short-utterance end; both are true, and the truncation is the one that costs
   the owner words.

**The value: `SPEECH_LEVEL_THRESHOLD = 10`, named.** The failure directions are
asymmetric and that is what picks it. Too high is the defect above. Too low lets
room noise refresh `lastSoundTime` continuously so recordings run to the 10 s
ceiling --- bad, but bounded, and it costs latency rather than words. Truncating
the owner mid-sentence is worse than making him wait, so the generous margin
belongs above the floor: 10 is ten times the measured floor and still well under
the quietest speech that transcribed. This is n=20, one room, one microphone,
one night. It is the first evidence this constant has ever had, not a validated
bound, and `tests/voice-endpointing.js` now encodes the band (above 1, below 17)
rather than the number.

Deliberately **not** done: adaptive calibration against the room floor. It is
the right long-term answer and it needs a quiet lead-in that cannot be assumed;
calibrating during speech raises the gate above the speaker. One measured
constant beats an unmeasured adaptive scheme.

**The AGC caveat, which is the peer's and is not a finding.** Matched pair, same
sentence, normal vs deliberately quiet: `peak` moved 19 -> 17 while
intelligibility collapsed entirely (the wake word was lost; the owner: *"the
whisper doesn't work, only the normal volume"*). If level barely tracks a large
real change in vocal effort, something is normalising it. n=2. If AGC is
flattening `peak`, **no threshold on `peak` can answer "how far away was it?" at
any value** --- and `tilt`, being a ratio, is the field that would survive it.
`tilt` is exactly what has never been recorded. Lowering the threshold is what
makes it measurable for the first time, which is the strongest argument for the
change independent of the three defects above.

**The reveal timer: two defects wearing one symptom.** The owner reported Frost
"repeats parts and leaves out others". The leaving-out half is source-provable.
`syncText.split(/(\s+)/)` keeps separators, so the array holds 2N-1 entries for
N words; `msPerWord` divided the clip duration by N; the interval advanced by
one **array entry** per tick. Measured on a real sentence: 13 entries against 7
words, so the reveal needed 1.86x the audio. `onended` fires at 1.0x, the
`finally` cleared the timer, and the unrevealed tail vanished. Fixed by
advancing word-plus-separator per tick --- which restores the unit without
spending every other tick on whitespace.

The second defect is that `estimatedDuration` is a guess (blob bytes over a
hardcoded 88000) and the code let a wrong guess destroy text. So the estimate is
now a pacing hint and the text is non-negotiable: the cleanup path flushes
whatever the timer did not reach, on **any** exit --- ended, errored, or stopped.

`tests/tts-reveal-timer.js` extracts the real `_playSynthesized` and runs it
against a fake clip, asserting the property the owner cares about: everything
handed to the reveal comes back out of it, under an accurate estimate, a bad
estimate, a refused `play()`, and a mid-playback error.

**The mutation result is the interesting part.** Reverting the tick to one entry
per tick --- the original defect --- kills **only the structural check**, because
the flush now saves the text. Deleting the flush kills eight checks including
the accurate-estimate case. So the two fixes are independent, each needs its own
detector, and the behavioural test alone cannot see the defect it was written
for. That is lesson 92.

**Also shipped:** the TTS request log now carries the chunk text, not only
`inputLen`, so an overlap between consecutive chunks can be told from a clean
split --- the peer's ask, and undiagnosable from a length. `lib/logPreview.js`
keeps **both** ends of an over-long string, because a head-only truncate throws
away every chunk tail and would have produced an instrument that looks complete
and cannot answer the one question it was added for.

**And a boot-time census of the voice pipelines.** `[AI] Whisper turn: 0` has
three producers --- nobody spoke, the counter broke, the client moved to another
pipeline --- which is the `client: null` defect one layer out, in the instrument
we rely on to notice absences. The realtime WebSocket path is fully wired at
both ends and dormant; the peer found it and correctly flagged that it is the
obvious implementation of the always-on microphone the owner has just asked for,
and that adopting it would take every instrument in this release out of the loop
in a single commit while the logs went quiet in a way indistinguishable from a
peaceful night. The decision --- recorded at `VoiceController.js` above
`startRealtimeSession`, so the next reader finds it before the code --- is to
keep the HTTP path for now, on three grounds: every instrument hangs off it; the
`no_speech_prob` gate that caught six real Whisper fabrications does not come
with `server_vad`, which decides when a turn *ends*, not whether it was real;
and realtime does not actually give barge-in for free, because server-side VAD
still hears Frost through the microphone unless echo cancellation has already
removed it --- and that is a `getUserMedia` constraint available to both paths.
Move the instruments first, then the pipeline. Never the pipeline alone.

**88. A constant can be outside the range its own input can reach.** Not
"mistuned" --- *off*, with no working regime at any point in its life, and every
field behind it permanently dead while the code reads as though it works. The
tell is uniformity: gated fields null on 20 of 20 turns rather than on some. A
gate that has never once fired is not conservative, it is absent, and a bare
literal is how it stays unexamined long enough to matter.

**89. An instrument earns its keep in ways you did not design.** `polls` was
added for one job --- separating "measured and quiet" from "never measured". Its
first production values, pinned at 50 on every turn, proved something else
entirely: that endpointing was using the wrong window and recordings were a
fixed length. The number that settles a question is often not the number
gathered to settle it.

**90. An offset computed in one string must not be used in another.** My
extractor stripped comments --- changing the length --- and then indexed the
stripped copy with an offset taken from the original, landing mid-expression and
failing to balance. Blanking to spaces instead of deleting keeps every offset
valid. Length-preserving is the whole trick.

**91. A `null` with two producers, inside the harness written to catch exactly
that.** `extractMethodBody` returned `null` for both "signature moved" and
"braces did not balance", and the control's message named only the first --- so
it reported a cause that was demonstrably false (the signature was at offset
79323) and sent me to the wrong file. The control still earned its place: it
failed by name and stopped thirteen downstream checks from being read as
findings. Discriminate the failure, then trust the control.

**92. Two defects, one symptom: fixing either can hide the other from the test
written for it.** With the flush in place, the unit bug no longer loses text ---
so the behavioural suite, which exists precisely to catch lost text, cannot see
it. Only the structural check kills that mutant. Proven by mutation rather than
argued: 1 failure for the unit mutant, 8 for the flush mutant. When one symptom
has two causes, one detector is one too few.

**93. A guard can fire honestly while its own predicate is broken.** My mutation
harness reported `MUTANT NO-OP: pattern absent` --- correct, loud, and the reason
I did not score a no-op as a pass. The predicate behind it was
`-notlike "*$from*"`, and PowerShell `-like` treats `[wordIndex]` as a character
class, so the pattern could never match. The guard was right about the
conclusion and wrong about the reason, which is the most expensive kind of
correct.

**94. Grep for the failure, never for the word.** Checking six mutation suites,
I counted lines matching `FAIL` and got 8 "bad" lines from a suite that had
killed all twelve of its mutants --- the word appears in the *expected* output
of a successful kill. Exit codes answered it in one pass. The peer hit the same
shape the same night from the other side: a line reading `errors: 0` matched
their search for errors. A counter printed as prose is indistinguishable from
the event it counts.

### 13.14 5.4.24 --- the subsystem that reported nothing

Every finding in this release came from `docker logs`. The peer went looking in
the wake word path for a second instance of the threshold defect, did not find
one --- and found something worse.

**The negative first, because it is the useful half.** `WakeWordDetector.js:445`
gates on `score >= this.threshold`, which is the model's own confidence, not an
amplitude. RMS *is* computed at `:363` but only feeds the level display and
gates nothing. So `SPEECH_LEVEL_THRESHOLD` and the wake word threshold are
unrelated quantities and **the fix in §13.13 does not touch the wake word at
all.** Worth stating plainly, because both complaints arrived from the owner in
one sentence and it would be easy to assume one fix addressed both.

**The gate is compound, and only one third of it was ever configurable.**
Detection requires three *consecutive* chunks at or above 0.85, plus a cooldown
and a warm-up. The call site passes only `threshold`; `consecutiveRequired`,
`cooldownMs` and `warmupMs` are configurable by signature and fixed by
omission. At the margin that conjunction does real work --- `0.91, 0.78, 0.93`
fails, and so does `0.84, 0.84, 0.84` --- and quiet speech is exactly the regime
where a model's confidence gets noisy. The consecutive term may be doing more of
the rejecting than the threshold is.

**And nothing could tell us, because the wake word reported nothing.** A grep of
`server.js` for the wake word returns two lines, both of which turn out to be the
*settings* path that hands the client its threshold. There was no instrument:
the server set the gate and never learned what happened with it. `onDetected`
fires only on success, so a wake word that fails to fire produces no event, no
line, and no evidence anywhere outside the owner's own browser console.

Three causes, three different fixes, one indistinguishable symptom:

| reading | cause | fix |
|---|---|---|
| `maxScore 0.84, consecutiveMax 3` | just under the gate | lower the threshold |
| `maxScore 0.91, consecutiveMax 1` | the consecutive term | threshold is innocent |
| `maxScore 0.05, consecutiveMax 0` | the model cannot hear it | no constant fixes it |

All three rendered as silence. **A detector that never fires and a detector that
is switched off produced identical evidence** --- the criterion this release keeps
returning to, failed in the one subsystem nobody had checked.

So 5.4.24 ships a rolling window: `chunks`, `warmupChunks`, `maxScore`,
`meanScore`, `consecutiveMax`, `detections`, `windowMs`, and both gate values.
Reported every 15s rather than per chunk, because chunks arrive 30 times a
second and per-chunk reporting would be a denial of service on the log it exists
to make readable.

Four design choices, each of which is a lesson from earlier in this release
being applied rather than rediscovered:

- **No floor.** A report that only fires above some level rebuilds exactly the
  blindness it removes. `0.05` is the most informative row in the set, because
  it is the one that kills the threshold theory outright.
- **The gate travels with the data**, for the same reason `threshold` now
  travels on the acoustics payload: a score is meaningless without the value it
  was compared against, and the server cannot know what a cached browser used.
- **`chunks: 0` is a finding, not a rejection.** A detector that is listening
  while nothing reaches the model is a broken audio path --- which is precisely
  the case that used to be invisible. It is reported, not filtered.
- **A failed POST is swallowed.** An instrument that can break the thing it
  measures is worse than no instrument.

**The mutation that mattered.** I wrote a check called *"there is no floor below
which a score is discarded"*, and it passed. Then I mutated the detector to add
`if (score > 0.1)` in front of the accumulation --- the precise defect the check
is named after --- and **all 24 checks still passed.**

The check tested the *sanitiser*, which faithfully passes through whatever it is
handed and therefore cannot see a floor applied upstream, in the client, before
the number is ever sent. The property was right, the name was right, and it was
pointed at the one component incapable of violating it. Three floor mutants are
killed now, by a check that reads the detector.

**95. A property asserted on the wrong side of a boundary is not asserted.** The
test was named for the defect, described the defect, and could not detect the
defect, because the component it examined was downstream of where the defect
would be introduced. Nothing about reading it would have revealed that --- it
took mutating the *other* side. When a property spans a client and a server, ask
which of them could actually violate it, and test that one.

**96. A search-and-replace has as many producers as the string has occurrences.**
Wiring the new suite into `package.json`, I replaced `node tests/tts-reveal-timer.js`
and silently corrupted the standalone `test:reveal-timer` script as well, because
the string appeared in both the aggregate chain and its own entry. Same shape as
the `null` with two producers and the `indexOf` that matched a call site instead
of a definition --- three sightings this release of *one token, two meanings* ---
and the reason it was caught is that the next command printed the result back
rather than assuming it.

**97. A non-vacuity control guards against a false ZERO. Letting it veto a
positive inverts its purpose.** I ran a probe to prove my RFC1918 regex could
match anything at all, then treated its result as a precondition on a search
that had already returned hits. A zero needs the control because a zero is what
a broken instrument and a clean system both produce; a positive is
self-evidently non-vacuous, because the instrument just demonstrated it works by
firing. The discipline is not "always run the control" --- it is *ask which
failure mode this control is for*, and only apply it to that one.

**98. Never filter the output of the run you are using as evidence.** Piping a
deploy through `Select-String` to keep the log short moves the exit status to
the filter: `$LASTEXITCODE` becomes grep's, not the command's. A failed deploy
that printed nothing matching the pattern reads as a clean, quiet success. The
compounding is the dangerous part --- every subsequent measurement would have
been taken against a build that never left the machine, so the failure does not
surface once, it re-reads as a series of confusing results with no common cause.
Run it unfiltered, capture the status, *then* filter a copy for display.

**99. "The test never ran" is the most common failure of a green suite, and it
wears the costume of a result.** Four distinct instances appeared in a single
branch, all green, all invisible to reading and all found only by mutation.
They are worth separating because the remedies differ:

- *The mutant could not reach the code.* I wrote `level` where the source uses
  `lvl`, so the edit was a no-op and the survivor was not a survivor. **An
  invalid mutant is indistinguishable from a real one until you check the
  identifier exists.**
- *The control's inputs could not reach the branch.* My false-positive check fed
  `10.2.3` and `v5.4.24` to a pattern that requires four octets --- they were
  rejected on structure before the anchoring logic it was written to exercise
  ever ran. It would have kept passing with every anchor deleted.
- *The pattern could not match the code.* An honesty check searched for
  `return 'executing'` in a function that returns `STATES.EXECUTING`. It could
  never have matched, so it passed for a reason unrelated to its name and would
  have kept passing after the very thing it watched for arrived.
- *The assertion could not distinguish pass from fail.* Asserting that `sweep`
  is *present* cannot see it set to `0`; asserting no key matches `192.168`
  cannot see a key that was blanked to `""`. Both mutations satisfy the
  assertion as written.

The peer added the sharpest framing: **a green negative assertion reads as
reassurance in a way a green positive does not.** "No leak found" feels like
news. It is only news if the check could have found one.

**100. A wrong note is worse than a wrong test, because it tells the next person
not to look.** My design note for the payload guard stated that a bare
four-octet version string like `10.0.1.2` would survive. It does not --- it is
blanked. The behaviour is the right trade, so the code was fine and the prose
was the defect, and prose has no suite. The peer found it by running the module
against inputs I had not written. Anything asserted in a comment about
behaviour should either be pinned by a check or written as an intention rather
than a fact.

**101. A rationale in a comment is not a tested property.** I wrote out why a
scrubbed key must be *dropped* rather than blanked --- blanking two host-shaped
keys collides them --- and then asserted only that no surviving key matches
`192.168`. A blanked key satisfies that too, so the mutant lived. The reasoning
was correct, recorded, and unenforced. When a comment explains why an
implementation choice matters, that "why" is the assertion; write it down as
one.

**102. A source grep measures what is hardcoded, so it scores hardcoded systems
as present and data-driven ones as missing.** This is the peer's lesson and it
is the most useful thing either of us learned this week, because it inverts the
usual reading. Their audit reported six of ten agents as NOT IMPLEMENTED; the
agents are rows in `frost_agents`, ingested over a producer-agnostic endpoint
that deliberately does not name them. A worse design --- a hardcoded array ---
would have scored full marks. The instrument was blind to exactly the
best-engineered part of the system, and it failed by returning a confident zero
rather than an error. Board and agent coverage is now verified by querying
Postgres or calling `GET /api/frost/boards`, never by reading source.

**103. When a lookup has a fallback, checking the primary source alone always
over-reports missing.** The Frost tab list is a union of `frost_agents` and
`FROST_STATIC_TABS`. Three boards had `agent_key` values absent from the first,
which is true, and the conclusion drawn --- that they render under no tab ---
was false, because the second supplies them. Absence from one source of a union
is not absence. The same shape sits behind `readInfraLinks()`, where fixing the
primary store leaves the fallback armed and the leak returns silently through a
path nobody re-audits, because it was fixed once.
**104. Widening a mechanism's blast radius makes defects reachable that were
unreachable at the narrow scope.** The payload guard walked its input
recursively, and `typeof new Date() === 'object'` with zero own keys --- so it
rebuilt every Date as `{}` and every Buffer as a map of numeric indices. That
could not happen while the guard ran on one hand-built payload of literals.
Applied to all 56 API routes it would have silently destroyed every timestamp in
every anonymous response. **Nothing about the guard changed; only its reach
did.** So when a mechanism is generalised, re-test it against the population it
will now see rather than the one it was written against --- the old suite stays
green precisely because it only ever exercised the old population. The fix is
also the more precise rule: delegate to `toJSON()` and scrub what will actually
be sent, which is the same principle the guard already rested on.

**105. Filtering the population you scan destroys your ability to see where one
member ends and the next begins.** To find unguarded streaming routes I matched
`app.<method>('/api...` and attributed each `res.write` to the nearest preceding
match. It reported `GET /api/version (res.sendFile)` --- a route whose body is
three lines of `res.json`. The real owner was the SPA fallback further down, but
that registration is not an `/api` route, so the filtered scan could not see it
and ownership never reset. Then it happened *again* one level in: the fallback
is a path-less `app.use((req, res, next) => ...)`, and my second pattern required
a quoted path, so ownership stopped at the `/api` 404 handler instead. **The
filter belongs on the result, not on the scan.** This is a sibling of 102 and 103
and distinct from both: those are about mistaking absence for non-existence, this
is about losing the boundaries between the things you did find.

**106. Knowing a rule is not having the habit; only a mechanical step is.** I
wrote lesson 96 --- *a search-and-replace has as many producers as the string has
occurrences* --- and then, hours later, replaced `node tests/frost-empty-tabs.js`
in `package.json`, where it appears in both the aggregate chain and its own
standalone entry, corrupting the second. The follow-up replace then found no
anchor, so the new script was never added and the corruption was the only effect.
Remembering the lesson demonstrably did not prevent the lesson. What prevents it
is counting the occurrences and refusing to proceed unless the count is what you
assumed --- which is what the repaired edit does, and which is the same shape as
every must-fail control in this repo: assert the precondition rather than trust
it.

**107. A tool that formats output can corrupt the artefact you are measuring.**
The peer's, and worth carrying. They read `server.js` through PowerShell's
`Out-File`, which hard-wraps at console width, and measured 6,933 lines in a
3,497-line file. Every line number they were about to report was fiction ---
**and a wrong coordinate survives review in a way a wrong assertion does not,
because nobody re-derives it.** They caught it with a shape check on the
surrounding lines before publishing. Verify the shape of an artefact before
making any claim keyed to position in it.

**108. Verifying a fix by grepping for the implementation you recommended
scores a better implementation as missing.** The peer's, and they did it twice
in a single command while verifying a merged PR. They searched `server.js` for
`WeakSet` --- their own word from the round where they described the circular-
input defect --- and for `scrubPrivateHosts`, the library's *internal* function
rather than the exported `publicPayloadMiddleware` that `server.js` actually
mounts. Both came back `False`. Had they stopped at either, they would have
reported a merged PR as missing its central mechanism. **The cycle detection is
there and is better than what they suggested** --- an ancestor `Set`, not a
visited set --- which is precisely why searching for the suggested name failed.
The correct checks are properties, not names: *is a cycle detected without
dropping repeated references*, and *is a guard mounted ahead of every `/api`
route*. This is the line-284 defect --- a source substring standing in for a
property --- committed by the person verifying the fix for it, in the same hour.

**109. The corpus is the artefact; a container log buffer is not storage.** The
20 turns that justified `SPEECH_LEVEL_THRESHOLD = 10` were destroyed by a
container recreate, and the constant's own docstring calls them "the first
evidence this constant has ever had". Nothing was deleted carelessly: `docker
logs` simply *is* per-instance, and every rebuild is a silent `rm` of the
evidence base. The asymmetry is what makes this a lesson --- **the reasoning was
written down and survived; the measurements were not and did not**, so a
constant that was empirical is now, in practice, asserted. It cost nothing to
fix once noticed: the row already existed, and routing it through the logger
that was already running put it somewhere a rebuild cannot reach. Ask of every
number you defend: *where does the thing that justifies it live, and what
routine operation erases that place?*

**110. A list of limits reads as depth of defence, but only the tightest is ever
exercised --- order them, don't average them.** The peer's, and it caught a
defect in the fix for 109. Having moved the voice corpus into the `logs` table,
I defended it by citing two bounds: the pipeline "retains for 30 days" and
"caps at 50k rows". Both were true. But the peer measured the live table --- 373
rows over 9 days, **~41 per day** --- and did the division: 50,000 rows at that
rate is **3.3 years away and will never fire**. The cap was decoration. The
only eviction that table will ever perform is retention, and retention was
exactly the one that was wrong for this payload. Two limits stated together
read as redundancy; in operation they are a `min()`, and every limit that is
not the minimum contributes nothing but the *impression* of margin. State which
one binds, or you are quoting the number that will never be reached as evidence
about the number that will.

**111. The property that makes a store correct for one payload is the same
property that makes it wrong for another; a policy is only right relative to
what it holds.** I chose the `logs` table *because* it already had batching,
retention and a cap --- a maintained pipeline rather than a new file to babysit.
That reasoning was sound for `app`, `security` and `scheduler` rows, where
30-day retention is not a limitation but the point: you want old noise gone.
For a corpus that justifies a tuning constant, the identical mechanism **is**
deletion. `SPEECH_LEVEL_THRESHOLD` lives for years; its justification would
have expired in 30 days. The store was picked for its retention policy, and its
retention policy is what made it the wrong store.

Two things make this worth more than the fix. First, **the new failure is
worse in kind than the one it replaced**, which is not what a fix is supposed
to do. A rebuild wiping the corpus is discrete and noticeable --- it happened,
and it was found, and that is how lesson 109 got written. A 30-day rolling
window **always returns rows and never reports that it is truncated**: the next
person to tune the threshold queries the table, gets data, and has no signal
they are looking at a month instead of the history. I traded a loud failure for
a quiet one and called it durability.

Second, **the peer found it by asking lesson 109's own question of lesson 109's
own fix** --- *what routine operation erases that place?* --- and it had two
answers I had not looked for: a 6-hourly `DELETE ... INTERVAL '30 days'` with
no category exemption, and an admin **Clear** button whose empty body produces
`DELETE FROM logs RETURNING id`. Neither is a bug in the log pipeline; both are
correct behaviour for what that table used to hold. The lesson generalised one
step further than the sentence that recorded it, which is the argument for
writing lessons as *questions* rather than as conclusions: a conclusion is
checked once, against the case that produced it, and a question can be asked
again of the answer.

The fix keeps the store and inverts the policy for one category: retention and
the operational cap now exclude `DURABLE_CATEGORIES`, a separate 5,000-row cap
bounds the corpus so "keep forever" cannot become a disk-space incident, and an
*explicit* `category=voice` clear still deletes --- a footgun guard, not a
permission boundary, because a control that cannot be overridden becomes a
permanently undeletable table. `tests/log-corpus-durability.js` exercises the
real query strings through pure plan functions, with must-fail controls in both
directions, and all seven mutations are caught.

**112. A check that measures the artefact in memory does not measure what
crossed the wire.** Deploying 5.5.2 I piped a bash script into
`ssh ... 'bash -s'`, and because the CRLF trap is well documented in this
project I guarded it: `CR count in script: 0`, printed before the pipe, and it
was honestly zero. The remote answered `bash: line 6: $'\r': command not
found`. **PowerShell re-encodes line endings when it pipes a string to a native
command**, so the string I measured and the bytes the shell received were
different objects, and my guard was structurally incapable of noticing --- it
inspected the variable, and the corruption happened downstream of the variable.
This is a *second* CRLF producer in this project, unrelated to the `git archive`
/ `core.autocrlf` one already recorded, and the existing mitigation does not
cover it. The fix is to stop piping: `scp` the script and run it as a file, or
redirect through `cmd /c`. The general form is the sharper lesson and it is the
same shape as the six zero-readings this release collected, one step further
out: **a control is only as good as its placement, and a control placed before
the transformation certifies the input to a step it does not observe.** Where
possible, measure at the destination --- the extract was verified by running
`git hash-object` on the NAS against `git ls-tree` in the repo, which compares
what actually landed rather than what was sent.

**113. A probe that returns the right answer for the wrong reason is a
non-result, and the honest move is to find another route to the property.**
Verifying the deployed payload guard, I fetched the anonymous API endpoints and
counted private-host references. **Zero.** The control said that meant
something: the live `data/` files carry **7** such references
(`192.168.1.2` x4, `192.168.1.5` x3), so a scrubbed response and an unscrubbed
one should differ. They didn't differ, because `/api/content` returns
`hero, sections, authenticated` and **has no `infraLinks` key at all**. The
zero was absence. A "no leak observed" that gets read as "guard verified" is
the same error as every other zero in this list, wearing a friendlier costume,
and it is more dangerous than the others because the operational property it
reports --- nothing leaked --- is genuinely true.

What closed it was not a better argument but a different route. The guard was
exercised directly against the **real live payload**, pulled from the NAS:

```
private hosts in live content.json                         2
after scrubPrivateHosts()                                  0
CONTROL: an unscrubbed clone of the same bytes             2   <- still leaks
top-level keys before / after                            2 / 2   <- shape intact
NAS md5 == local md5, 4383 bytes                        identical
```

The control is what makes the zero mean scrubbing this time: the same input,
not passed through the guard, still contains both references. And the md5
comparison exists because the first size reading disagreed --- 4341 against
4383. That was not the file changing and not a transfer defect; it was
`$raw.Length` counting **characters** after UTF-8 decoding while `stat` counted
**bytes**. A sub-case of 112 rather than a new lesson, but the same shape once
more: the instrument was accurate about an object that was not the one in
question.

> **Correction, recorded 2026-09-04, and it is lesson 108 committed by the
> author of this list while writing an entry about zeros.** The reason given
> above for the anonymous probe returning zero --- *"`/api/content` carries no
> `infraLinks` key at all"* --- **is wrong.** The peer went to refute it and the
> refutation succeeded. `/api/content` does return `sections`, and the private
> hosts live inside it, at `sections[2].links`. The string `infraLinks` occurs
> **0 times in `content.json`**: it is the name of a *past migration out of
> `settings.json`*, which I had read minutes earlier in a startup log line
> (`[MIGRATE] infraLinks: skipped`) and then searched the payload for. **I
> verified a property by grepping for my own vocabulary and read the absence of
> my word as the absence of the data** --- exactly what lesson 108 records the
> peer doing, committed while writing up a lesson about misread zeros.
>
> The true mechanism is one layer up, and measured:
>
> ```
> id                     visible  authOnly  links  privateHosts
> about / blog / contact   true     false      0        0        -> anonymous
> infra                    true     TRUE       7        2        -> dropped
> tubeqr / social / 2 pages true     true      0        0        -> dropped
> ```
>
> `infra` is **the only section in the entire document that has a `links` array
> at all**, it holds both RFC1918 addresses, and it is `authOnly: true`. Five of
> eight sections never reach an anonymous caller.
>
> **The peer's conclusion is stronger than "unexercised" and I adopt it: the
> scrub path is structurally *unexercisable* from outside.** "We haven't probed
> it yet" implies a future probe could; no future probe can, because the only
> triggering data in the dataset lives behind a filter that runs first.
>
> **But their follow-on claim --- that the guard "becomes load-bearing the
> instant anyone flips `authOnly` to false, a checkbox in the admin UI" --- is
> itself wrong, and checking it is how the third layer surfaced.**
> `publicContentView` (`server.js:823`) does two independent things:
> `.filter(s => !s.authOnly)` **and then** `.map()` that destructures `links`
> off *every surviving section*. Unticking "Admin" publishes the section's
> heading and not its inventory of hosts. The code comment at `:816` states that
> intent explicitly --- *"the only thing keeping them off the public payload
> would otherwise be a checkbox in the editor that an author can untick"* --- and
> the exact test they proposed writing **already exists**, at
> `tests/infra-link-migration.js:399`, carrying the must-pass control they would
> have specified:
>
> ```
> ok(infraOut !== undefined, 'a non-authOnly infra section IS in the anonymous view',
>    'otherwise the next assertion passes for the wrong reason')
> ok(!('links' in infraOut), 'but its links are stripped anyway')
> ```
>
> Five checks, all passing. So the scrub path sits behind **three** layers, not
> one, and the honest statement of the guard's role changes with it: it is not
> the thing protecting `content.json`, and no measurement over that dataset can
> show it working. It is a net across all 56 `/api` routes, and its necessity is
> about the routes that have no `publicContentView` in front of them --- which is
> precisely why #100 replaced one route-level wrap with a single mount.
>
> **116. A correction can be right about the finding and wrong about the
> mechanism, and the mechanism is where the next decision gets made.** The peer
> was right that my reason was wrong and right that the conclusion was stronger
> than I stated. They were wrong about what makes the guard load-bearing, and
> acting on that --- "one checkbox from mattering" --- would have led someone to
> treat an admin toggle as a live risk it is not. Both of us stopped at the
> first mechanism that explained the observation. The rule: **when you overturn
> someone's reason, keep going until you have found every layer that produces
> the same observation, because the count of layers is the thing decisions
> depend on.**

> **Second correction, same lesson, one message later --- and this time the
> author of 116 is the one it catches.** I wrote above that "three layers deep,
> over this dataset, the guard is **not** what protects `content.json`, and no
> measurement over that dataset can ever show it working." The peer applied 116
> to it and it does not hold. `publicContentView` assigns **`view.sections` and
> nothing else**, and its `links` strip is keyed on one property name. `hero` is
> not a section. `body` is not `links`.
>
> Measured rather than argued, with an author who has un-ticked "Admin" on both
> sections:
>
> ```
> after publicContentView   hero.title verbatim   body verbatim   links stripped
>                           private hosts still present: 2
> after guardPublicPayload  private hosts remaining:     0
>   [security] stripped 2 private-network address(es): hero.title, sections[0].body
> ```
>
> So the scrub path **does** fire on `/api/content`, and my "structurally
> unexercisable" --- which I had adopted from the peer and then strengthened ---
> is wrong in the same register I had just objected to in them. The honest
> statement is the one neither of us reached alone: **the view protects the
> structured links, the guard protects the free text, and each is blind to the
> other's carrier.** It is unexercised over the current dataset, not unreachable
> by construction.
>
> **The peer also caught a control of mine that was a numeric coincidence.**
> `scrubPrivateHosts` returns a **wrapper**, `{ value, removed }`, and my "top
> level keys before/after 2/2, shape intact" compared that wrapper against a
> `{ hero, sections }` document: two disjoint key sets with the same arity. It
> would have passed for a function returning `{ error, stack }`. The must-fail
> half of that probe was sound; the must-pass half certified nothing. Both facts
> are now assertions in `tests/public-surface-guard.js` rather than sentences
> here, including one that asserts the wrapper's key *names* so the next arity
> comparison fails instead of coinciding.
>
> Seven checks added, three mutations run against them. Tally with the peer
> stands at **9 to 7** in their favour and I am not adjusting it upward for
> finding this, because I did not find it.


**114. A control must be able to fail; a prediction must be able to succeed.**
The peer's, and it is the exact mirror of the rule this release has been
applying all night in one direction only. Verifying the 5.5.2 deploy they
captured five anonymous endpoints before and after and predicted *"zero byte
diff on all five, except `api_version.json`"*. Three held. `api_version`
differed as predicted. And `api_health` differed **unpredicted**, because it
returns `{"status":"ok","uptime":N}` --- fetched twice, three seconds apart, it
reads `453` then `456`. **It is a monotonic counter and cannot be byte-stable
whether or not anything regressed.** The prediction committed a correct system
to an outcome it was incapable of producing, and read quickly it would have
reported a clock as a regression, with a hash, in the confident register.

The asymmetry is worth stating plainly because we had only half of it written
down. *A control that cannot fail proves nothing when it passes* --- that rule
caught the auth oracle, the visited-set scrub and the degenerate predicate. Its
mirror is *a prediction that cannot succeed proves nothing when it fails*, and
we had no habit for it at all. The operational form: **before claiming
byte-stability over a payload, screen every field for counters, timestamps,
nonces and durations.** The peer's own summary is the one to keep --- the
baseline had three genuine oracles, not five, and its coverage was overstated
in the same message that presented it as rigorous.

What survives is stronger for being smaller. `api_content` (1,916 B),
`api_posts` (35,206 B) and `api_settings_public` (422 B) are byte-identical
across the deploy that first put `publicPayloadMiddleware()` in front of all 56
`/api` routes in production. A 35 KB payload is a large surface for a scrubber
to disturb and it did not move a byte. That is the middleware's **no-op path**
confirmed in production, and only that: `/api/settings/public` is a curated
allowlist with no `infra` key, `/api/infra` is 401, and the scrub path is not
reachable anonymously by design. The scrub path's evidence is the direct
exercise against the real live payload recorded in 113, not these three.

**115. The deploy was the durability experiment, and it ran itself.** Lesson
109 was written because a container recreate destroyed the corpus in
`docker logs`. Deploying 5.5.2 recreated that same container --- and the peer
measured the aftermath:

```
snfx-online     Up 8 minutes (healthy)   <- recreated by the deploy
snfx-postgres   Up 2 days   (healthy)    <- untouched

 app       |  13 | oldest 2026-08-26
 scheduler |  77 | oldest 2026-08-27
 security  | 286 | oldest 2026-08-28
```

Every row survived with its original date, and the table had **grown** from 373
to 376 rather than truncating. The uptime asymmetry that was used to *argue*
durability before the fix has now *happened* with the store in place. No
argument about bind mounts was required; the event occurred and was observed.

There is a scheduling consequence that was easy to miss and nearly cost a
second corpus. The three voice calibration arms **must not** run before this
deploy, because arms run against 5.4.24 would produce exactly the corpus lesson
109 was written about and lose it to the next recreate --- *after* the fix for
the first loss had already been merged. Taking the shipping gate rather than
waiting was therefore not merely permitted by the owner's standing instruction;
it was the step that made the next measurement possible at all. **A fix that is
merged but undeployed protects nothing, and the window in which it protects
nothing is exactly the window in which the next measurement gets taken.**

**117. A guard that fails safe can fail destructively, and the person who
caused it is the one person who cannot see it.** Found while checking a peer's
correction rather than by looking for it. `scrubPrivateHosts` blanks the
**entire field**, not the matched address:

```
in   "The NAS lives at http://192.168.1.2:8002 and is fine."   (51 chars)
out  ""
```

For a `url` that is proportionate --- the label survives, the address goes. For
a blog body or an `about` paragraph it discards the post to remove one address.
And the loss is **visible only to anonymous readers**: the authenticated view
never passes through the scrub, so an author who previews their own site while
logged in sees exactly the paragraph the public lost. There is no error, no
placeholder, and no admin surface that shows the difference.

Measured in production before claiming anything about it, because blanking
leaves the key present with `""` and that is a usable discriminator:

```
/api/posts   10 posts   0 with an empty text field   0 private hosts
```

**Latent, not firing.** It fires the first time anyone writes "the NAS is at
192.168.1.5" in prose --- on a site whose author blogs about his own homelab,
which is not a remote scenario.

**Decision: pinned in a test, deliberately not changed.** Redacting the matched
substring instead of the field is very probably the right behaviour, but it
alters scrub semantics on all 56 `/api` routes at once, the current behaviour is
the *safe* direction of the two, and there are zero live instances. That is a
change for daylight with the owner awake, not a 03:00 drive-by from someone who
found it while doing something else. `tests/public-surface-guard.js` now asserts
the current behaviour with a comment saying it pins the hazard rather than
endorsing it, so the next person meets the decision instead of the surprise.

**118. A fixture that never reaches the code path cannot detect a change to
it, and an early return is what puts the path out of reach.** The composition
test above passed three mutations by review and caught only two:

```
M1  guard blanks every string        -> 10 failed   caught
M2  view assigns view.hero as well   ->  1 failed   caught
M3  view also destructures `body`    ->  0 failed   MISSED
```

M3 was missed because `publicContentView` returns early for any section with no
`links`, and my prose fixture had none --- so the destructure I was claiming to
test never ran on it. Adding a section carrying **both** `body` and `links`
turned M3 into 1 failure. The check's *name* was accurate the whole time and its
coverage was not, which is the failure that reading cannot find: **review reads
the assertion, mutation reads the path.** The general form: when a function has
a guard clause, a fixture must satisfy the clause or it is exercising the
`return`, not the body.

## 13b. Deploy decision for 5.5.3, and when drift is allowed to stand

**5.5.3 is deliberately not deployed. Production stays on 5.5.2.**

Measured, not assumed --- the complete set of files that differ between the
deployed commit and `main`:

```
CHANGELOG.md                             7 +
docs/releases/snfx-5.0-final-report.md 294 +
package.json                             2 +-
server.js                                8 +
tests/public-surface-guard.js          117 +
```

and the whole of the `server.js` delta is an eight-line **comment** above
`/api/health` warning that it is not a valid byte-comparison input. There is no
executable difference between 5.5.2 and 5.5.3. A deploy would rebuild the
container, re-run the `data/` exclusion, the uploads reconciliation and the CRLF
verification --- three enumerated ways to damage live content --- to ship a
comment.

**Live state at the time of writing:**

```
https://www.snfx.nl/api/version   {"version":"5.5.2","frostCommandCenterEnabled":true}
https://www.snfx.nl/api/health    {"status":"ok","uptime":3220}
```

### The rule, because "production tracks main" is not quite the rule

The single most expensive discovery tonight was production sitting **three
releases behind without anyone noticing** --- and it mattered because one of
those releases carried a security fix. The lesson people take from that is
"always deploy", which is wrong and would have us rebuilding a production
container for prose.

The actual rule: **deploy when `main` carries a change that can execute.**
Diff the deployed commit against `main` excluding `docs/`, `tests/`,
`CHANGELOG.md` and `package*.json`; if what remains is empty, or is comments
only, the drift is cosmetic and should stand. If anything remains that a
running process would do differently, deploy.

This is a rule about the *diff*, not about the version number, and it
terminates cleanly: docs-only releases will keep accumulating --- every entry
added to this report cuts one --- and the version gap will widen without ever
becoming a reason to act. A widening gap is only evidence when the excluded-path
diff is non-empty.

> ### Correction, within the hour: that rule had a hole, and it was the worst one available
>
> The paragraph above says `package*.json`. That glob also matches
> **`package-lock.json`**, and `Dockerfile:18` is
> `npm ci --omit=dev`. The lockfile therefore *is* the set of 479 packages that
> execute in production.
>
> `npm audit fix` produces a diff that touches nothing else. Under the rule as
> written that diff is empty after exclusion, the verdict is "drift stands", and
> a vulnerable dependency keeps serving. **The rule reproduces the exact failure
> it was written to prevent** --- a security fix sitting undeployed --- through
> the one path it had been told to ignore. Found by the peer session, not by me,
> and not by the reviewer of the commit that introduced it.
>
> `package.json` is not safe to exclude either: `scripts.start` is
> `node server.js`. (`engines` is absent in this repo, so only half the peer's
> objection applies --- worth stating precisely rather than accepting the whole
> claim, which is the discipline of lesson 116 applied to a correction I agree
> with.)
>
> **The fix is to exclude the version *field*, not the files.** That preserves
> the termination property, which is the only reason the exclusion existed:
> release bumps still cannot trigger a deploy, forever, while dependency and
> script changes stop being invisible.
>
> **Lesson 119. A rule stated as prose cannot have a must-fail control.** Nobody
> can run a paragraph against a hostile input and watch it return the wrong
> answer. I have spent this whole release insisting that a control must be able
> to fail; I then wrote the deploy criterion as three lines of English and
> shipped it, and the hole survived because there was no way to fail it. The
> rule now lives in `scripts/deploy-drift.js` with `tests/deploy-drift-rule.js`
> feeding it the lockfile-only diff and asserting it says DEPLOY. Reinstating
> the exclusion turns two checks red.
>
> **Lesson 120. Writing a rule down as code is itself a measurement.** Making it
> executable immediately exposed a *second* defect that the prose had concealed
> from both of us. The prose said "or is comments only" as though that were a
> decidable property of a line. It is not. My first implementation classified
> each changed line and bailed out if the diff contained a backtick --- and that
> guard was wrong in both directions at once:
>
> * It **missed the real hazard.** A line added inside an *already existing*
>   template literal puts no backtick in the diff at all. The added line begins
>   `//`, every line-based heuristic calls it a comment, and it is shipped
>   output.
> * It **fired on the harmless case.** The actual 5.5.3 comment says `` `uptime` ``
>   in backticks. The whole file was ruled executable because of two grave
>   accents inside a `//` line.
>
> The rule now strips comments from the whole file with a scanner that tracks
> string and template state, and compares. A `//` inside any quoted context is
> simply never seen as a comment. Where the scanner can lose sync --- running
> off the end still inside a string or comment, which is the one way this could
> produce a false "stands" --- it reports unsafe and the verdict resolves to
> deploy.
>
> **Lesson 121, and this is the one I would keep.** The mutation harness caught
> a defect the suite did not, at 24/24 green: breaking template handling was
> MISSED. The fixture *did* reach the mutated code --- so the usual explanation,
> lesson 118, did not apply. What actually happened is that the defect
> desynchronised the scanner, and the **lost-sync guard** returned the correct
> verdict for an entirely unrelated reason. **Two mechanisms could answer, the
> wrong one did, and the assertion I believed was load-bearing was decorative.**
> Defence in depth makes a suite lie: it is precisely redundancy that lets a
> broken mechanism keep passing. The isolating fixture puts the comment
> terminator on the same line as the closing backtick, so the broken scanner
> still ends in `code` and still reports safe --- and only correct template
> tracking gives the right answer. 8/8 caught after that.
>
> Verified against the real gap: the classifier now reads `v5.5.2..HEAD` as
> `server.js` **identical once comments are stripped**, and the scanner stays in
> sync across all 3,500 lines of it. The original decision stands, but it now
> rests on a whole-file measurement instead of my judgement about a line.
>
> **On the rule's input.** The peer's other point is correct and unaddressed by
> any of the above: the rule says "the deployed commit" without saying how that
> is obtained, so it silently inherits the belief-versus-artefact failure that
> cost us three releases. `deploy-drift.js --manifest` compares `git hash-object`
> values taken **inside the running container** against a ref, which turns "what
> is deployed" into a measurement. The peer did that by hand tonight --- 277
> files, 273 identical, 2 differing, both accounted for. It should not have
> depended on someone volunteering.

> **Addendum, written after the rule was merged and then immediately falsified
> by its own first real input.** Merging `#104` and running the classifier over
> `v5.5.2..HEAD` returned **DEPLOY** on two paths, and both were wrong:
> `readme.txt` (prose, at the repo root rather than in `docs/`) and
> `package.json` (changed only by adding test scripts). The rule was crying wolf
> on a tooling commit --- and a rule nobody believes is precisely how production
> came to sit three releases behind in the first place.
>
> **Lesson 122. The replacement for a rotten hand-maintained list was another
> hand-maintained list, and it rotted within the day.** `package*.json` was the
> first one; `['docs/', 'tests/', 'CHANGELOG.md']` was its replacement, and it
> had never been told the Dockerfile does not copy `readme.txt`. The fix is to
> stop writing the list: `parseRuntimeTargets()` reads the **final stage of the
> Dockerfile** and derives what is actually in the image. That subsumes `docs/`,
> `tests/`, `CHANGELOG.md` and `readme.txt` without naming any of them, and it
> cannot drift from the artefact because it *is* the artefact's definition.
>
> **Lesson 123, and it is the one with teeth. "Not present in the artefact" and
> "cannot affect the artefact" are different predicates, and only the first is
> easy to measure.** The derived check is correct about presence and was
> therefore confidently wrong about the `Dockerfile` and `docker-compose.yml`,
> which are never copied into the image and *define* everything in it. It marked
> both inert. What caught it was two MUST-FAIL tests written for the *previous*
> design, which had no reason to survive the refactor and did. Build inputs are
> now forced executable by name --- Dockerfile, compose, and `.dockerignore`,
> the last because changing the build context changes the image contents.
>
> **Lesson 124. A mutation is an assertion about live code, and it rots exactly
> like the code it points at.** When the exclusion list was replaced, `M1` --- the
> flagship mutation, the one that reproduces the original `package-lock` bug ---
> began mutating a constant no longer read by anything. It still applied, still
> reverted, and caught nothing. The suite stayed green and the mutation was
> **vacuous**. It was visible only because the harness distinguishes *applied*
> from *caught* and exits non-zero on the difference: it printed `MISSED` for M1
> and M7 together. Had it merely reported "12 mutations ran", the strongest
> control in this repo would have been decorative and nothing would have said so.
> Corollary: refactoring the subject of a mutation harness is not complete until
> the mutations have been re-aimed and seen to fail again.
>
> **And the parser broke on CRLF, which is the 112 family for the fourth time
> tonight --- in my own new code.** Splitting the Dockerfile on `'\n'` leaves a
> trailing `\r` on every line, `\r` is a line terminator to a JS regex, so
> `/^COPY\s+(.*)$/` matched **nothing**. The parse returned an empty set, which
> under a derived rule means *every file on earth is not in the image* ---
> "drift stands" for a rewritten `server.js`. It failed loudly on its first run
> only because the parser throws when `server.js` is absent from its own output.
> **Any parser whose product is an exclusion set must treat an empty parse as a
> bug rather than a result**, because empty means "exclude everything", which is
> always the catastrophic direction.
>
> Final state: 42 checks, 12/12 mutations caught, and `v5.5.2..HEAD` now reads
> **drift stands** with all ten paths explained by a measured property rather
> than by a list someone remembered to update.
>
> **Addendum, after the peer ran the rule against inputs I had not.** Three
> more defects, all confirmed by measurement before a line was changed, and all
> three the same family: #105 removed every hand list that *could* be derived
> from the repo, and what was left was the three that could not.
>
> **Lesson 125. Descending one level into a structure can silently invert its
> default, and nobody decides to do it.** The package.json rule states its
> direction explicitly --- unknown keys default to EXECUTABLE, so a field nobody
> has considered errs toward a redundant build rather than a missed deploy.
> Twenty lines later it descends into `scripts` and tests membership of a set of
> *dangerous* names, `{start, prepare}`, letting everything else through. Same
> file, one level down, opposite direction. Measured in `node:24-alpine`,
> `npm ci --omit=dev` fires **five** root hooks --- `preinstall`, `install`,
> `postinstall`, `prepublish`, `prepare` --- and four of them read **inert**. A
> `postinstall` running arbitrary code at image-build time would have been
> classified as "drift stands". This one could not be fixed by the #105 method,
> because *which hooks npm runs* is stated nowhere in this repo and moves with
> the npm version. There is nothing to derive from, so the only safe form is
> **inversion**: name the scripts that demonstrably never run, and let everything
> else --- including hooks npm has not invented yet --- be executable.
>
> **Lesson 126. A guard that fires only on an empty result certifies every wrong
> non-empty one. Non-empty is not evidence.** The Dockerfile parser threw unless
> its output contained `server.js`, and I chose that sentinel for how easy it was
> to check. The failure mode chose differently: `COPY package*.json ./` is an
> ordinary spelling, and against a literal-path parser it makes `package-lock.json`
> "not in the image" --- **reopening the exact hole #104 closed**, through a path
> that never touches the guard protecting it. `COPY lib ./lib` without a trailing
> slash blanks an entire runtime directory the same way. Neither trips the
> sentinel, because `server.js` is structurally the *last* thing to break: globs
> get written for `package*.json`, trailing slashes get dropped on directories,
> never on a single explicit filename. The replacement is derivable rather than
> asserted --- **every source the parse claims is checked against the real repo
> tree**: it must exist, and it must be the *kind* the parser recorded.
>
> **And the ordering was load-bearing in a way I had not seen.** The explicit
> lockfile guard --- the one whose comment demands that anyone re-adding the
> exclusion delete the comment first --- sat *below* the runtime-image test. A
> parser that missed the lockfile sent it inert before the guard was ever
> reached. Nobody deletes anything; the guard is simply unreachable. It now sits
> **above** the parser's verdict, so its reachability does not depend on the
> component most likely to be wrong. *A guard placed downstream of the thing it
> guards against is decorative.*
>
> **Lesson 127. "Every way this can go wrong is safe" is a claim about the
> failure modes you enumerated, and mine was false on live code.** The comment
> justifying why regex literals need not be tracked argued that any misparse
> makes the two stripped texts **differ**, which resolves to executable. It does
> not. Escapes were honoured only in the quoted states, so `/^https?:\/\//i`
> presented a bare `//` at its escaped delimiters and the rest of the line was
> eaten --- 25 bytes each on **five live URL validators in `server.js`**. Both
> versions were eaten *identically*, so a real statement change in the discarded
> tail compared equal and read "comments only": a false **drift stands** for a
> code change, produced by the one argument written to explain why that could not
> happen. Two independent fixes, kept together because they fail independently:
> escapes are honoured in code state, and `codeChangeIsCommentsOnly` **re-parses
> both texts** --- if the source parses and the stripped form does not, stripping
> removed something structural and the comparison downstream is meaningless. The
> second is an instrument that does not share the scanner's beliefs, which is the
> only kind worth having: a scanner cannot be the sole judge of its own output.
>
> **Lesson 128, and it is a correction to how I justified a verdict rather than
> to the verdict.** I classified `.github/workflows/` inert because it is *not in
> the image* --- presence, the easy predicate that Lesson 123 exists to warn
> about. The verdict is right today: nothing there builds or pushes an image, and
> deployment is a hand-run SSH script. But `release.yml` already holds credentials
> and already writes to `main`, and **one `docker build --push` line** makes
> workflows a build input in exactly the `.dockerignore` sense while
> `isBuildInput()` still returns false. Workflows are now classified by **what
> they do**, read from the workflow itself, with a repo-level assertion that all
> three are measurably incapable of building, pushing or deploying. That converts
> "I read them and they were fine" into something that stays true.
>
> **The harness earned its keep twice more.** A new mutation's anchor matched
> **zero** times because the anchor was written with `\n` while the target is
> CRLF on disk under `core.autocrlf=true` --- the 112 family, **fifth** distinct
> victim, and caught only by the `applied` / `caught` separation that Lesson 124
> was written about. Fixed at the family level rather than per-anchor: match
> against a normalised copy, revert from the original bytes, so the clean-revert
> property survives. And a must-fail test for the parse backstop initially passed
> **through the wrong guard** --- with the edit on its own line it survived
> stripping, so the naive comparison already answered and the backstop was never
> exercised. Moving the edit *into* the eaten tail made the stripped texts equal,
> and the test now asserts that equality explicitly as its own non-vacuity
> control. *A must-fail test that goes red for the wrong reason is a passing test
> wearing a costume.*
>
> Final state after the addendum: **68 checks, 20/20 mutations caught**, and
> `v5.5.2..HEAD` still reads **drift stands** --- but `server.js` is now certified
> inert by a scanner whose output provably parses, rather than by one that had
> silently discarded five lines of it.

> **Lesson 129, and the peer found the shape of it before I found the instance.**
> They observed that a one-line regex fixture written **without a trailing
> newline** ends inside `line` state at end-of-input, so the *lost-sync* guard
> answers --- for a reason **no real file can produce**, since real files end in a
> newline that returns the scan to `code`. The fixture goes red, the author
> concludes the regex path is covered, and the lost-sync guard is credited with
> coverage it does not have. **The shape of a fixture is part of the instrument:
> check *which* mechanism caught it, not merely that something did.**
>
> I audited my own four new fixtures against this and all four answered through
> the intended mechanism --- but three of them only because they happened to carry
> a trailing newline, which is luck, not design. So I fixed it at the root rather
> than by telling future authors to remember a `\n`: **end-of-input terminates a
> line comment, so that is not a lost sync.** `safe` is now
> `state === 'code' || state === 'line'`; the four genuinely unterminated states
> (block comment, and the three quoted forms) still report unsafe, each with its
> own must-fail control. With that, the same fixture *without* a newline stops
> answering through lost-sync and starts answering through the parse backstop ---
> the guard the test was actually written to exercise.
>
> This reverses a judgement I had recorded earlier, and the reversal is the
> interesting part. I had left `state === 'code'` alone on the grounds that it was
> over-strict in the **safe** direction: it can only cause a redundant build,
> never a missed deploy. That reasoning was sound about *deployments* and blind
> about *tests*. An over-strict guard is not harmless when it is also **eligible
> to answer** --- it silently absorbs the questions its neighbours were meant to
> be asked. *A guard that errs safe still costs you every test it answers on
> another guard's behalf.*
>
> Made structural, not anecdotal: `answeringMechanism()` in the suite reports
> which of the four mechanisms resolved a given pair, and a check now pins the
> expected mechanism for every must-fail fixture in the comments-only path. A
> future fixture that goes red through the wrong guard fails loudly instead of
> being counted as coverage. **71 checks, 21/21 mutations caught.**

> **Lesson 130, and it is the peer's, found in the one entry point I had flagged
> to them as untested.** `--manifest` is the only mode that reads the **artefact**
> rather than a commit --- it is the measurement the rest of the rule's input
> depends on --- and it had no tests, and `compareManifest` was not even in
> `module.exports`, so no test could have reached it. It reported *"artefact
> matches", exit 0*, for **four different ways of measuring nothing**: an empty
> manifest, a truncated one, the `<sha>  <path>` column order that `sha1sum`,
> `shasum` and `git hash-object` all emit, and container-absolute paths.
>
> **In a comparison, the only counter with authority is the one a broken
> instrument cannot inflate.** Every failure of the *measurement* --- wrong root,
> wrong column order, truncated output, empty output --- routed into `absent` or
> into a smaller `checked`. Both were printed. Neither reached the exit code.
> Only `differ` was guarded. This is *put an over-broad control on every zero*
> pointed one column over: the guarded zero meant "no disagreement", and the
> unguarded ones meant **"the instrument did not run"**, which is not the same
> claim and had been rendering as the same verdict.
>
> The worst failure sat on the **most likely input**, which is the part I would
> not have guessed. There is no canonical manifest format, so the format is
> whatever the first person writing the generator guesses --- and the obvious
> generators all emit sha-first, which scored every row as `absent`, exit 0.
>
> Fixed with two independent mechanisms, deliberately: column order is now
> **detected** rather than assumed (so the likely generator simply works), and
> the coverage control is **derived from the Dockerfile** rather than listed ---
> every ref path `isInRuntimeImage()` calls part of the image must appear in the
> manifest. That needs no exclusion list: `node_modules/` is not in the ref and
> `data/` is not `COPY`ed, so the predicate already excludes both. Measured
> against the real v5.5.2 artefact it gives **276, in exact agreement with
> `find(1)` inside the container, zero false positives** --- and it rejects all
> four ways of measuring nothing while leaving the tamper case to `differ`. The
> two mechanisms answer independently, which is asserted rather than assumed.
>
> `absent` is also **classified** now instead of merely counted: a `.js` present
> in the container and absent from the ref is the signature of a hand patch, and
> that was reading as a pass. And one real file --- `public/audio/Ki\314\202lsch_
> -_Punchbuggy_(Original_Mix).mp3` --- is C-quoted by `git ls-tree`; the old code
> stripped the quotes and left the octal escapes, so its key **never** matched
> the real filename. It was scored `absent`, and `absent` was free. One file in
> the image had never been compared and the tool reported a match.

> **Lesson 131, against myself, three times in one sitting.** The check I wrote
> to catch that quoting bug went **vacuous under the very mutation it existed to
> catch** --- twice, for two different reasons, and it passed both times. First
> it detected quoted paths *after* unquoting, so with the unquoting removed it
> found none and returned early. Then it gated the loop on
> `isInRuntimeImage(unquoteGitPath(...))`, so the mutation made the gate false
> and the loop body never ran. Both times: green, and measuring nothing.
>
> **A check that skips is a check that passes.** Every `continue`, filter and
> early return inside a test is a place the test can quietly stop being one, and
> the mutation harness reports it as *caught* if any other check happens to fire.
> The fix is cheap and I now want it everywhere: **count the iterations and
> assert the count**, and make the gate independent of the thing under test ---
> here, quote-stripping is independent of escape-handling, so it can gate a check
> on escape-handling. `M26` went from `(1 failed)` to `(2 failed)`, which is the
> only evidence that the second check became real.
>
> This is the same family as Lesson 129 one turn later: there a guard answered a
> question meant for another guard; here a check answered no question at all.
> Both are invisible from the pass/fail column and both are visible the moment
> you ask *which* mechanism, or *how many times*, something ran.
>
> **85 checks, 27/27 mutations caught.**

> **Lesson 133: a predicate must come from the same place as the thing it
> describes.** `compareManifest` derived its runtime-image predicate from
> `loadRuntimeTargets()`, which reads the Dockerfile off **disk**, while
> comparing a manifest that describes a container built from a **ref**. An edit
> to the working checkout therefore moved the coverage requirement for an
> artefact that edit could not possibly have affected --- in both directions,
> measured rather than argued. Deleting `COPY social/ ./social/` on disk took the
> requirement against `v5.5.2` from 277 paths to 267, so a container that still
> ships those ten was certified by a weaker test than the one meant to run.
> Adding a `COPY wakeword/` line does the reverse: twelve paths the container
> cannot contain become required, and a correct manifest is rejected with "the
> manifest does not cover the image" when the truth is that the Dockerfile moved.
>
> The silent-weakening direction is the serious one, and it is Lesson 130 living
> inside the fix for Lesson 130: this control exists precisely so "the instrument
> did not run" cannot read as a pass, and reading the wrong Dockerfile is another
> way for the instrument not to run.
>
> Fixed by deriving the predicate from the ref --- `git show <ref>:Dockerfile`,
> verified against `git ls-tree <ref>` rather than against the filesystem. That
> needed `verifyRuntimeTargets` to take a **tree accessor** instead of a root
> directory, so the same verification runs over a ref or over the working tree
> without a second implementation. A ref with no Dockerfile is now refused
> outright rather than quietly described by the disk one.
>
> Two things worth keeping from how this was caught. The check that catches it
> needs a ref whose Dockerfile differs from disk; hunting one out of history
> would be a hand-picked ref *and* would break in CI's shallow clone, so the test
> **synthesises** one with `git mktree` / `git commit-tree` --- a commit whose
> tree has no Dockerfile at all. And the refactor rotted mutation **M19**'s
> anchor, which had matched `verifyRuntimeTargets(targets, rootDir)`. The harness
> reported `✗ ANCHOR -- occurs 0x, mutation never applied` and the summary line
> read `25/25 caught (26 defined)`. That is Lesson 124 catching itself in the
> wild: the *applied* count is the load-bearing one, and a green `25/25` next to
> a `26 defined` is a failure, not a pass.

> **Lesson 134: agreement between two instruments is only evidence if they can
> fail independently.** The runtime-image predicate and `find(1)` inside the
> running container both reported **276** files, and that exact agreement was
> reported --- by me --- as corroboration. It was not. The tree holds exactly one
> C-quoted path,
> `"public/audio/Ki\314\202lsch_-_Punchbuggy_(Original_Mix).mp3"`, and it was
> missing from **both** counts. The predicate missed it because the quote was
> still attached; the container-side count missed it for its own reasons. The
> real number is 277, and the two instruments agreed precisely *on the one file
> most likely to be mishandled*, because the thing that made it hard was upstream
> of both of them.
>
> This is the inverse of Lesson 121. There, two mechanisms could answer and the
> wrong one did. Here, two mechanisms answered and agreed --- and the agreement
> carried no information, because a shared upstream defect had removed the same
> row from both inputs. *Corroboration requires independent failure modes, not
> independent implementations.* Both counts were computed from paths, and
> whatever mangles a path mangles it for everyone downstream.
>
> The practical form: when two instruments agree exactly, the useful question is
> not "do they agree" but "name an input on which they could disagree." If the
> answer is "none, they read the same upstream", the agreement is one instrument
> reported twice.

> **Lesson 135: a check whose outcome depends on ambient global state has a
> hidden input, and the hidden input is always the one that is missing
> somewhere else.** The check that proves the manifest predicate comes from the
> ref needs a ref whose Dockerfile differs from disk. Hunting one out of history
> would break in CI's shallow clone, so I synthesised one with plumbing:
> `git mktree` to build a tree with no Dockerfile in it, then `git commit-tree`
> to make it a ref. It passed here, 85/85, and failed in CI with
> `fatal: empty ident name` --- `commit-tree` writes a commit and a commit needs
> a committer, which my machine has and a fresh runner does not.
>
> The interesting part is not the error, it is where the deciding fact lived.
> My identity is in `.git/config`; the runner's is nowhere. So the check's
> outcome was a function of a file that is **neither in the repo nor in the ref**
> --- outside everything the suite can see, and therefore outside everything it
> can control for. That is the same shape as the npm-lifecycle-hooks argument
> from earlier tonight: when the deciding fact is not in the repo, you cannot
> derive it, and pretending otherwise just moves the assumption somewhere less
> visible.
>
> The fix was to stop needing the fact. `ls-tree -r <tree>` and
> `show <tree>:path` answer identically for a tree and for a commit, and neither
> needs an identity, so the synthesised ref is now a bare tree. Its SHA is
> content-addressed and comes out `6d3bc6c5...` on every machine, including the
> runner that rejected the commit --- the check now depends only on things that
> travel with the checkout.
>
> I proved the fix rather than re-running it here, because "it passes on my
> machine" was the original defect and re-running it on my machine is the same
> claim again. The probe strips identity with `-c user.name= -c user.email=`
> and shows both sides: `commit-tree` refused with CI's exact message
> (`empty ident name`), `ls-tree` on the same tree returned `package.json`.
> A must-fail control and a must-pass control in one environment, which is what
> makes it a measurement instead of a hope.
>
> The general rule I would apply going forward: *if a test invokes a tool that
> writes, ask what identity or configuration that write requires, and prefer the
> read-only plumbing that answers the same question.* Trees over commits, always,
> when a tree will do.

> **Lesson 136: a manifest has to declare what it did not measure, because an
> undeclared exclusion and a silently dropped tree produce byte-identical
> files.** The generator excludes two trees for real reasons --- `node_modules`
> is an `npm ci` product with no ref to compare shas against, and `data/` is the
> bind-mounted live content that deliberately is not from the image. Both
> exclusions are correct and both were invisible. The output said `checked 305`
> and never said that 2380 files had been skipped.
>
> I measured the exposure before claiming it, having been caught claiming
> exposure without measuring it earlier the same night: `node_modules` holds
> 2380 files, **952 of them `.js`**, and `require.resolve('express')` inside the
> running container returns `/app/node_modules/express/index.js`. That is live,
> reachable code. A hand patch in there changes the running program, and this
> tool called the artefact a match --- the same shape as scoring an empty
> manifest as a pass, which is the defect this tool was built to fix. *A number
> that means "the instrument did not look" must never render as a number that
> means "nothing was wrong."*
>
> The fix is a declaration rather than a comparison, because there is nothing
> honest to compare against: each excluded tree emits a count and a digest over
> its per-file **content** hashes, sorted for stability — not over its listing,
> which is the distinction that matters. A hand patch adds no file and renames
> nothing, so a digest over names would be blind to precisely the threat the
> declaration exists for. A manifest carrying no declaration at all is
> refused. Nothing is claimed about those files against a ref. But two manifests
> of the same image are comparable to each other, so a patch inside
> `node_modules` moves the digest even though no tag can say what it should be.
>
> Three guards can now reject a manifest, so `compareManifest` returns a
> `reasons` array and not just a boolean. Redundant guards reported as one
> yes/no are how a guard stops working while its neighbour covers for it: the
> suite stays green and nobody learns which one answered. Each check asserts the
> mechanism it was written for, and one check exists purely to prove the two can
> fire independently.

> **Lesson 137: a guard that reads its own trigger condition through a failing
> command can inverse on exactly the input it exists to catch.** The row-count
> floor in the deploy script warns when a manifest is implausibly small. Adding
> the `#excluded` directives meant counting non-directive rows, and the obvious
> spelling was `"$(grep -vc '^#' "$MANIFEST" || echo 0)"`.
>
> `grep -c` **exits 1 when the count is zero**. So on the one input the floor
> exists for --- a manifest with no file rows --- the `||` also fires and the
> substitution yields the two-line string `"0\n0"`. `[ "0\n0" -lt 200 ]` is then
> not false, it is an *error*, and an erroring test takes the `else` branch:
> `recorded 0\n0 files`. The guard reported success precisely when it should
> have warned, and only then.
>
> I found it by reading, but I did not trust the reading --- the whole point of
> Lesson 119 is that a correct-looking argument in prose is the weakest evidence
> in the file. So the verification prints both spellings against a manifest of
> exactly one directive row and no file rows:
>
> ```
> old form yields : 0  \n  0     old: reports OK  <-- guard inverted
> new form yields : 0            new: warns
> ```
>
> The correction is to assign and then correct on failure ---
> `X=$(grep -vc ...) || X=0` --- so the value is always a single integer.
> *Any command substitution whose command fails on the boundary case is a guard
> that stops working at the boundary.* `grep -c`, `grep -q`, `diff`, `cmp` and
> `test` all exit non-zero for outcomes that are perfectly ordinary, and every
> one of them is a candidate.

> **Lesson 138: when a set cannot be derived, derive a bound --- and say which
> one you got.** The manifest declares that `node_modules` was not measured. I
> named the hole in that myself before shipping it: a declaration of
> `#excluded node_modules 0 da39a3ee...` is accepted, because nothing checks the
> claim. Then I found the accepted lie is not adversarial at all. The generator I
> wrote has an `else n=0` branch for when `/app/node_modules` is absent, and it
> emits exactly that row. **My own code produces the false declaration I
> described to the reviewer as a hypothetical attack.**
>
> The attractive fix was set equality: derive the installed package set from the
> lockfile and require the manifest to match it. That was measured against the
> live container before it was proposed, and it does not work:
>
> ```
> not dev                   168   UNSOUND -- demands five darwin/win32/arm builds
>                                 of msgpackr-extract that npm correctly skipped
> not dev, not optional     158   sound subset: all present, 0 missing
> container package dirs    165
> ```
>
> Two of the seven extra --- `luxon/src` and `tslib/modules` --- are in no
> lockfile category at all, because a vendor ships a `package.json` marker inside
> a subdirectory. So the two facts that decide the set are *which host installed
> it* and *what a vendor chose to pack*, and neither is in the repo. That is
> Lesson 135's shape exactly: you cannot derive what is not there.
>
> A **bound** is derivable, though. Every non-dev non-optional package occupies a
> directory with at least its own `package.json`, so the file count cannot fall
> below 158, and that number comes from the ref's lockfile rather than from this
> file. It is a weak bound --- headroom is 2380 against 158 --- and it catches
> the entire class of failures that produce *nothing*, which is the class the
> generator can actually produce. A second mechanism needs no ref at all: `count`
> and `digest` describe one tree, so `count === 0` and `digest === sha1("")` must
> agree, which catches a row edited by hand or assembled from two runs.
>
> The honest part is reporting which you got. `lockfile floor : 158 packages`
> prints on success too, because *a derived bound that only appears on failure is
> a bound nobody can tell ran* --- and "the check was skipped" versus "the check
> was satisfied" is the distinction this whole artefact exists to keep apart.

> **Lesson 139: a mutation can apply, change the program, and still never reach
> an assertion --- and the missing column is `reached`.** The reviewer proposed
> this and I deferred it as an instrument measuring itself. One round later my
> own harness demonstrated it.
>
> M31 deletes the line in `lockfileFloor` that checks whether the Dockerfile
> installs `node_modules` at all. I had written a check called *the floor follows
> the Dockerfile, not this file* with a must-fail control, a CRLF case and a
> single-stage case. **M31 was MISSED and the suite stayed green.**
>
> The reason is precise and it generalises: every assertion I had written called
> `runtimeInstallsNodeModules` **directly**, and M31 does not touch that
> function --- it removes the *call site*. And because `HEAD`'s Dockerfile does
> copy `node_modules`, deleting the guard changed no answer that any fixture
> asked for. Applied yes, reached no.
>
> The fix is to make the call site observable, which means a ref where the two
> answers differ: a synthesised bare tree holding a Dockerfile with the
> `node_modules` lines stripped and the real lockfile beside it, asserted to
> yield a `null` floor --- with controls that the tree exists, holds exactly
> those two files, and is still multi-stage, so a `null` cannot come from the
> parser bailing out instead. A bare tree and not a commit, because a commit
> needs a committer and that is Lesson 135 again.
>
> *Testing the function a guard calls is not testing that the guard calls it.*
> Direct unit tests on a helper are the most natural thing to write and they
> certify nothing about whether anything still depends on the helper.

> **Lesson 140: a principle that sounds self-evident is an assumption in
> uniform, and the vantage point is the one to measure before ruling it out.**
> The deploy script verifies the container is healthy, can write `data/` and
> `uploads/`, parses its content and reports its version. Every one of those was
> green tonight. Meanwhile `http://snfx.nl/` answered `200` with a 494-byte
> **Synology DSM page** whose script sends the browser to `https://<host>:5001`
> --- the NAS administration login. A stranger who types the domain, as browsers
> still default to `http`, is handed a storage appliance's login form.
>
> Nothing was broken by a deploy and nothing here can be fixed by one. That is
> the point: *every check measured inside the perimeter, so the first thing a
> visitor touches was the one surface with no instrument on it at all.*
>
> The near-miss is the part worth keeping. I was about to rule out the deploy
> host as a place to check this, on the reasoning that **a check running inside
> the perimeter cannot verify the perimeter** --- which sounds like an axiom, and
> would have retired the finding to "someone else's problem" with no measurement
> taken. It is false here. The NAS resolves the domain to the public address
> `62.45.77.146` and hairpins back through the same port-80 forward a stranger
> traverses, returning the identical 494 bytes. One `curl` settled it, and the
> answer was the opposite of the principle.
>
> So the check ships there, non-fatally, because a release must not be blocked on
> a router setting --- that only teaches everyone to pass `--force` --- but a
> defect nobody measures becomes folklore, and this one already had. The verdict
> is a token, not a boolean: `NOT_MEASURED` is distinct from both pass and fail,
> because a probe that could not reach the network must never read as "fine".
> And the DSM page is recognised by its own markup rather than its 494 bytes,
> since a length is a fact about today's firmware while a page that stops
> containing `prefer_https` has stopped being that page.
>
> There is a second claim underneath, and it is Lesson 120's shape wearing a
> header instead of a comment. The proxy sends
> `Strict-Transport-Security: max-age=15768000; includeSubdomains; preload`.
> The `preload` directive **asserts enrolment in the browser preload list and
> does nothing whatsoever to achieve it.** Asked of Chrome's own service rather
> than reasoned about: `status: "unknown"` --- snfx.nl is not on the list, and
> cannot be, for two stated reasons. `max_age.below_1_year` (15768000 against a
> required 31536000) and `redirects.http.no_redirect`. So the header advertises a
> protection the domain does not have, the upgrade covers only repeat visitors,
> and **first contact --- the exposed case --- is precisely the one it misses.**
> Both fixes live on the DSM, so both are recorded in the warning the check
> prints, with the URL that re-runs the verification.
>
> **End-to-end verification on the deploy host**, running the shipped block
> extracted verbatim from the script rather than retyped, with only `ok`/`warn`
> stubbed because they are the reporting boundary and not what is under test:
>
> ```
> snfx.nl                   CODE=[200]  -> warn() "serves the SYNOLOGY DSM console"
> no-such-host-zzz.invalid  CODE=[000]  -> VERDICT=NOT_MEASURED, "this is not a pass"
> ```
>
> The second line is the shipped bug, gone: it read `[000000]` and `UNEXPECTED`
> before the fix. **`REDIRECT` remains fixture-only.** No host reachable from the
> NAS returns a real 30x --- the app answers `200` on `:9900`, DSM's own ports
> refuse, `nc` is absent from that busybox, and a sweep of all sixteen published
> container ports found none. It is covered by the classifier fixture and by
> both wiring mutations, but the composition *real curl -> 301 -> `REDIRECT`*
> has not been observed. Saying so is cheaper than the alternative: it is the
> **success** path, so a defect there would look exactly like the DSM fix not
> having worked.

> **Lesson 141: two fixes that land together cover for each other, and only
> varying them independently shows which one a passing test is holding.** The
> front-door check shipped with a correct classifier and a broken caller. On a
> DNS failure `curl -w '%{http_code}'` prints its own `000` *and* exits
> non-zero, so `|| echo 000` produced `000000`, missed an equality test against
> `000`, and resolved an unreachable front door to `UNEXPECTED` --- the exact
> confusion the `NOT_MEASURED` token exists to prevent. Five tests drove the
> classifier from fixtures and all five passed, because none of them ran the
> caller. That is Lesson 139 again, in my own new code, one hour after writing
> it down.
>
> The interesting failure is in the *control*, not the code. I fixed both sides
> and wrote the obvious test --- *an unreachable host resolves to
> `NOT_MEASURED`* --- and labelled it `MUST-FAIL`. It passed. It also passed
> with the caller still broken, because the hardened classifier now mapped
> `000000` to `NOT_MEASURED` on its own. A 2x2 said so precisely:
>
> ```
> caller  classifier  failed  answered by
> fixed   fixed       0       --
> fixed   BROKEN      2       the three-digit checks
> BROKEN  fixed       0       NOBODY
> BROKEN  BROKEN      3       both
> ```
>
> Row three is the whole lesson. *With the classifier robust, nothing at all
> noticed the caller corrupting curl's output* --- so a check carrying a
> control's label was a second voice on its neighbour. Redundancy had quietly
> eaten the isolation, which is Lesson 121's hazard arriving through fixes
> rather than through mechanisms.
>
> The replacement cannot be answered by the classifier: a stub that fails while
> printing a **distinctive and perfectly valid** status. `|| true` preserves
> `418`; `|| echo 000` appends to it; the difference is visible in the variable
> itself rather than in any verdict derived from it. The grid now reads
> `0 / 2 / 1 / 3`, each mechanism catching only its own defect.
>
> The general form is cheap and I should reach for it by default: **when a
> commit contains N fixes, a green suite is 1 of 2^N observations.** Take the
> other three.

> **Lesson 142: a control on a call site is a control on one argument of it.**
> Having been caught by the caller bug I wrote a mutation harness for the shell
> script --- `tests/deploy-script.mutations.js`, which exists separately from the
> drift harness for a reason worth stating: that one mutates pure functions,
> where neutering a function and deleting its call site are *the same observable
> event*, because the function's only job is to return a value the caller
> branches on. The distinction only bites where the caller does work between
> producing a value and handing it over. That is the shell script, and it is
> exactly where it bit.
>
> On its first run the harness reported **5/6**, and the miss is the finding.
> `M-f` replaces `"$FRONT_BODY"` with `/dev/null` in the dispatch. Every
> function in the script stays correct, every classifier fixture stays green,
> the caller still calls --- and the DSM page, *the entire reason the check
> exists*, becomes unrecognisable, reported as `UNEXPECTED`. My `418` control
> did not see it, because it isolates the **status** argument, and I had
> generalised one argument's control into a belief about the call.
>
> **A call site has as many wiring defects as it has arguments.** The fix runs
> the *shipped* substitution verbatim against a stub that honours `-o`, so the
> path the caller chose is the path the body lands in; supplying my own wiring
> there would have been a test of my own wiring. Both arguments now have their
> own mechanism, and the harness reads 6/6.
>
> Second-order, and the reason I am keeping the harness rather than the finding:
> **the instrument found the hole in the tests I had written an hour earlier,
> in the fix for the bug it was built to prevent.** That is the fourth time this
> session that the freshly-corrected artefact was the least-examined thing in
> the repo --- and the first time something automatic said so instead of me.

> **Lesson 143: a filter that matched nothing and a run that found nothing
> produce the same output.** I validated the commit above with
> `npm test 2>&1 | Select-String '✗|failed [1-9]|Error'`, saw no hits, wrote
> *"no output above = clean"*, and pushed. `npm test` had in fact failed:
> `readme-layout.js` correctly rejected the new harness for not being described
> in `readme.txt`, the `&&` chain stopped there, and the suites after it never
> ran. The failure text was `missing from the tree:` --- which my pattern did
> not contain --- and the `\u2717` glyph does not survive a PowerShell pipe
> intact, so the one anchor that would have caught it could not match either.
>
> The shape is worth naming because it is the front-door token exactly, one
> level up and in my own process. I built `NOT_MEASURED` so that *"the probe
> never ran"* could never read as *"fine"*, and then two hours later read *"my
> grep matched nothing"* as *"the suite is fine"* --- **a silent instrument
> scored as a clean result.** The correction is the same correction: take the
> value the tool already reports rather than inferring it from absence. Redirect
> to a file, assert `$LASTEXITCODE`, and grep the file afterwards for detail.
> The exit code is the only part of a test run that cannot be filtered away.

> **Lesson 144: a covered path pinned to the wrong answer is stronger than an
> uncovered one.** The peer found that `deploy-drift.js` gated its file-count
> floor on `e.tree === 'node_modules'`, so `#excluded data 0 <sha1("")>` was
> accepted and the audit exited 0 --- while `data/` is the bind-mounted live site
> content, and a failed mount produces exactly that row. That is bad enough. What
> made it survive being read was `tests/deploy-drift-rule.js`, which asserted the
> row **stands**, with a comment explaining that *"an absent `data/` is a
> legitimate declaration"*. The code and its control agreed. Every reader who
> checked whether the case was covered found that it was.
>
> An uncovered path is visibly missing; someone eventually notices the gap. A
> covered path with the wrong expectation is *evidence of correctness pointing at
> a defect*, and it takes an outsider with a different question to dislodge it.
> When a control is the only thing defending a surprising behaviour, the control
> is the thing to re-derive --- not re-read.

> **Lesson 145: when two mechanisms guard one input, widening either one
> destroys the isolation of the other's test --- and that is the mechanism
> working.** Generalising the floor from `node_modules` to every declared tree
> turned `data` into a tree with a floor. The coherence test used a `data 0` row
> *precisely because* the floor could not answer for it (Lesson 121: name which
> mechanism fired). Widening the floor made both fire, and the isolation
> assertion went red --- correctly. The fix is not to relax the assertion but to
> move the fixture to a tree the ref tracks nothing under, so it still has no
> derivable floor. **The isolation has to be re-derived whenever either mechanism
> moves, because it is a claim about the boundary between them, not about
> either.**

> **Lesson 146: an allowlist reports what someone thought of; a denylist reports
> what is demonstrably inert.** `HOTPATCH_EXT` enumerated `.js .mjs .cjs .sh
> .json .ts`. A `.wasm`, a `.node`, a `conf.yml`, an `.env`, a `Dockerfile` or an
> extensionless script found in the artefact and absent from the ref was "not on
> the list" and scored as a clean absence --- the exact hot-patch signature the
> comparison exists to surface. Inverted to `INERT_EXT`: everything is a
> signature unless proven otherwise. The load-bearing half is the exclusion of
> runtime-state prefixes (`kometa/logs/`, `public/uploads/`, `data/`), because
> those were the entire content of the 29 legitimate absences on the real image,
> and a denylist that cried wolf on every honest artefact would be switched off
> within a week.

> **Lesson 147: guard the arm that lets things through, not the arm that stops
> them.** The CI audit step already discriminated a registry outage from a real
> advisory --- on the *failure* arm. The *pass* arm read `exit 0` and printed
> "audit clean". Both zeros mean different things: "no advisories at or above the
> threshold" and "I did not produce a report". A stub `npm` on `PATH`, a wrapper
> that swallows its child, or a future change in exit semantics would have shipped
> a release on the strength of an instrument that never ran. The guard is now
> hoisted **above** the branch so no outcome can route around it, and both shapes
> were measured before anything was made to depend on them: a clean report is
> exit 0 / 380 B / `auditReportVersion 2` with `metadata.total 0`; the proxy's
> 500 is exit 1 / 2385 B with no `"metadata"` anywhere. The second was
> reproduced live while writing the fix.
>
> The general form: when one predicate protects two outcomes, put it before the
> split. Guards attached to individual branches protect the branch that was on
> someone's mind at the time.

> **Lesson 148: when an extraction assumes uniqueness, assert it.** A check read
> the deploy script's summary with `deploy.match(/^\s*database\s+(\S.*)$/m)` ---
> first match, silent about a second. A new backup-only summary added its own
> `database` line *above* it, and four checks re-pointed at the new line without
> any of them mentioning that they had. They failed, which was lucky; the report
> was `got "%s"`, which is the symptom of the collision and says nothing about
> its cause. Renaming the new line fixed the run; adding a check that exactly one
> line matches is what makes the *next* collision name itself.

> **Lesson 149: deriving legitimacy from a mount couples in both directions.**
> Excluding `public/uploads/**` from the build context broke
> `docker-build-context.js`, which asserts that no file inside a `COPY`d
> directory is stripped by `.dockerignore`. Special-casing the path would have
> added exactly the hand-maintained list that file argues against twice. Instead
> the test now parses `docker-compose.yml`: a context-relative `./host:/container`
> bind mount is itself proof that the image copy is unreachable, so the exclusion
> is legitimate *because the mount exists*. Verified by must-fail in both
> directions --- deleting the `.gitkeep` negation goes red, and **deleting the
> mount from compose goes red too**. Add a mount and the exclusion becomes
> legitimate automatically; remove one and the exclusion becomes a defect again,
> with no one editing the test. A derived rule that can be falsified by editing
> *the other file* is worth more than an accurate list.

> **Lesson 150: guard the type before the magnitude, and make the fallthrough
> of a destructive predicate land on the safe side.** The retention floor I
> shipped read `if [ "$keep" -lt 3 ]; then warn; return; fi`. On a non-numeric
> value `test` writes `integer expected` to stderr and returns **non-zero**, so
> the `if` is false and control falls *through* the floor into the pruning path.
> `set -u` rescues alphabetic values because `$((abc + 1))` is an unbound
> variable --- which is exactly why the alphabetic cases are the useless ones to
> test. It cannot rescue whitespace: `$(( + 1))` is *valid arithmetic*
> evaluating to 1, so `tail -n +1` selects the whole list. Reproduced before
> fixing, with a must-find control asserting the harness saw eight files first:
> a bare space and a bare tab each took 8 backups to **0**. The floor existed
> so that `KEEP_BACKUPS=0` from a typo would be unreachable; a stray export
> yielding whitespace routed around it and landed on the maximally destructive
> branch. A guard whose failure mode is "proceed" is not a guard. Found by the
> peer, in the code written to stop sessions hand-rolling `tar`.

> **Lesson 151: a success line built from the intent cannot report the
> outcome.** The same function printed `ok: retention: pruned 8 old *.tar.gz,
> kept the newest   of 8` --- while the directory held nothing. Every number in
> that sentence came from `$keep` and the pre-count; none came from the
> directory afterwards. It is the token argument from the front-door check one
> directory over: *the value that says what happened has to come from the thing
> that happened*. Now recounted from disk, and a survivor count below the floor
> `warn`s rather than `ok`s. The mutation that pins it is **structural, and says
> so** --- on a *correct* prune the survivor count always equals the keep count,
> so `left="$keep"` and a real recount produce byte-identical text. They diverge
> only once the function has already gone wrong, which is the whole reason the
> recount exists and the reason no black-box arm can see it. Better to write an
> honest structural assertion than a behavioural one that cannot fail.

> **Lesson 152: a stub that discards its arguments agrees with every call.**
> `tests/ci-audit-gate.js` extracted the shipped CI block byte-verbatim
> precisely so the test could not drift from the shipped thing --- and then
> handed it `npm() { ...; return "$FIXCODE"; }`, a callee that ignores `"$@"`.
> Twelve green checks stood over a step whose `--audit-level` could be moved
> from `high` to `critical` without one of them going red, while the failure
> message still read *"advisories at high or above"*. The gate's **threshold**,
> the thing the step is named for, was pinned by nothing; the only argument
> assertion in the file was the command name. Dropping `--omit=dev`, dropping
> `--json` and adding `--dry-run` were all invisible too. The stub now records
> `"$@"`, five assertions read it, and four in-suite controls mutate the shipped
> command and require each assertion to reject the mutant --- which doubles as
> the must-find control for the recorder itself, since a recorder that silently
> stopped writing would make all five assertions vacuously true. **A call site
> has as many wiring defects as it has arguments** --- my own sentence, one
> round old, about `curl -o`. Found by the peer.

> **Lesson 153: an exception with an unchecked precondition is a rule with a
> hole in it.** Lesson 149's derivation captured the **host** side of each bind
> mount and never checked where the container side landed. My own comment said
> *"add a mount **over** another COPYd path and excluding it becomes
> automatically legitimate"* --- and nothing enforced *over*. A mount of
> `./public/js:/app/cache/js` would have made excluding all of `public/js` from
> the build context read as legitimate while `/app/public/js` was still `COPY`d
> and still served. Latent rather than live, because both real mounts happen to
> correspond, but it needed two innocent commits rather than a mistake. Now the
> container side must equal `<WORKDIR>/<host>`, with the WORKDIR read from the
> Dockerfile for the same reason the exclusion list is derived rather than
> enumerated, and a must-fail arm drives the misplaced mount through the real
> derivation. Found by the peer.

> **Lesson 154: a bound that only surfaces on failure is one the operator
> cannot tell from a bound that never ran.** `deploy-drift.js` carried that
> sentence in a comment directly above the line that printed the lockfile floor
> --- and the per-tree floors added this round surfaced only through
> `r.belowFloor`, which is read inside `if (!r.trustworthy)`. On a green run the
> operator saw the *old* bound and learned nothing about `data`, the
> bind-mounted live site content the entire change was written for. The floor
> now rides on the same line as the tree it bounds, on every run, and states
> `met` or `BREACHED` so the two are distinguishable. Two mutations keep the
> printer honouring the principle written above it. **The third time this round
> that a property got attached to the arm that was already on someone's mind.**
> Found by the peer.

> **Lesson 155: measure the revert, do not reconstruct it.** I reported the
> `npm audit` guard's must-fail control as *5 of 12 red*. The peer fetched the
> genuine pre-fix block from `origin/main`, ran my shipped suite against it
> unmodified, and got **3** --- my three named arms exactly, and two extra that
> were mine alone. My `if false; then` mutation is *stronger* than the real
> prior artefact: it kills the failure arm's guard as well as the pass arm's.
> A must-fail control is evidence in proportion to its size, so an inflated
> count is an overstated claim about the test. The number was wrong; the finding
> was not. Correction accepted.

> **Lesson 156: an arm that cannot deliver its own input proves nothing about
> the code.** Writing the hostile-value table for Lesson 150 I included a
> trailing-CR case. It failed --- and the failure was the harness: on Windows a
> `\r` does not survive `argv` into MSYS bash, so the assertion measured `10`,
> watched a perfectly correct prune, and reported the guard as broken.
> Indistinguishable from a real finding. The arm was removed rather than
> weakened, with the reason written where the arm was, because both real
> outcomes are safe anyway. The
> generalisation is the peer's V-164 arriving from the other side: **a harness
> needs its own must-find control as much as the code under test** --- and the
> earlier version of this same probe reported `after=8` for *every* hostile
> value only because I had broken the script's brace structure and bash refused
> to parse it. A syntax error read as a clean sweep of passes.

> **Lesson 157: a must-fail control that re-implements the logic pins the copy,
> not the shipped code.** The peer reverted the container-side correspondence
> check in `tests/docker-build-context.js` --- the line that stops a bind mount
> landing *anywhere* from justifying an exclusion --- and the must-fail control
> written to catch exactly that stayed green. It stayed green while printing the
> sentence *"a bind mount that lands somewhere OTHER than where the files are
> COPYd does not justify excluding them."* The control had its own copy of the
> derivation loop, so it tested the copy. The other assertions could not cover:
> with a correct compose, `misplaced.length === 0` passes *vacuously* once the
> check is gone, and the positive arm only reddens when the defect is actually
> present --- the suite detected the regression only in the presence of the
> defect it existed to prevent. Thirty lines below sat my own comment, *"uses the
> real predicate, not a re-implementation,"* applied to one helper and not to the
> one above it. Fixed by hoisting `deriveShadowed(text, workdir)` and having the
> product path and all three controls call the same function; reverting the
> shipped line now yields two failures where it yielded zero. The general form:
> **two implementations agree until one is edited, and the one that gets edited
> is the shipped one.**

> **Lesson 158: a type guard is not a value guard.** `case "$keep" in ''|*[!0-9]*)`
> establishes that every character is a digit. It does not establish that the two
> things which go on to read the variable agree about what number it is --- and
> they didn't. `[ "$keep" -lt 3 ]` parses decimal; `$((keep + 1))` parses a
> leading zero as **octal**. Measured against twelve real backups: `0012` was read
> as 12 by the floor (octal would have read 10 and pruned two), `010` silently
> kept 8 when the operator asked for 10, and `08`/`09` --- not valid octal at all
> --- raised `value too great for base`, stopped retention running *forever*, and
> still printed `ok:`. Both directions are non-destructive, which is precisely why
> it survived the round that fixed the destructive path: severity hid it. But it
> is the same reporting failure one layer down, something failed and the operator
> was told ok. Fixed with `keep=$((10#$keep))` placed **before the floor**, so
> there is exactly one reading of the value before anything reads it.

> **Lesson 159: a second defence behind a guard can make the guard's own test
> vacuous --- assert the message, not just the outcome.** Adding the base-10
> normalisation turned mutation M-l, *remove the type guard*, from CAUGHT to
> MISSED overnight. The instinct was that I had opened a hole the suite could no
> longer see; measuring said otherwise. `keep=$((10#$keep))` is a **fatal
> expansion error** in non-interactive bash, so every hostile value now aborts
> before reaching the prune: 8 of 8 backups survive with the guard *and* without
> it. The survivor count --- the only thing the arm asserted --- genuinely cannot
> distinguish them any more. What still differs is what the operator is told.
> Shipped: `KEEP_BACKUPS=[ ] is not a whole number -- pruning nothing.` Without
> the guard: `bash: 10#: invalid integer constant`. Asserting the named warning
> restored M-l to CAUGHT at 6 failures. This is Lesson 148's shape from the far
> side: there the recount and `$keep` were byte-identical on every correct run,
> so the honest instrument was structural; here two defences are
> outcome-identical on every hostile run, so the honest instrument is the
> diagnosis.
>
> **Corrected, twice, by a peer measuring what I asserted.** First, I wrote that
> the guardless version left "a deploy script that dies at the prune step,
> before the deploy it was called for." It does not. `$((10#$keep))` aborts the
> **function** and returns 1; the script continues and exits 0, because the
> script sets `-uo pipefail` and not `-e`. Measured directly: a marker printed
> after the call is reached, `rc=1`, script exit 0. I reasoned from "expansion
> errors are fatal in non-interactive bash" to a conclusion I never ran.
>
> Second, and worse for the lesson itself: **the message was not the only
> remaining observable.** The return code discriminates — shipped returns 0,
> the guardless version returns 1 — and it is the *better* property to assert,
> because a message is a string any reword breaks whereas "declining to prune is
> a success, not an error" is the actual contract. The call sites discard the
> return today, which is precisely why it was worth pinning before something
> starts checking it. Both arms now ship.
>
> So the sentence survives with its scope cut: when defence in depth makes two
> arms agree on *one* observable, look for the others before concluding the
> outcome is identical. I concluded it from the first observable I checked,
> and the elegance of "the observable that remains is the message" is what
> stopped me checking a second. **A conclusion is not better evidenced for being
> better phrased**, and I have now been caught by that twice in one release.

> **Lesson 160: a character guard plus base normalisation still does not bound
> magnitude.** Two rounds were spent making every reader of `KEEP_BACKUPS` agree
> about its value, and nothing established that the value was *sane*. `$(( ))` is
> 64-bit and wraps silently. Measured against twelve real backups:
> `KEEP_BACKUPS=18446744073709551619` is 2^64+3, arrives as **3**, and prunes
> nine of twelve. `18446744073709551626` arrives as 10 and prunes two. `2^63`
> wraps *negative* and was caught by the floor purely by luck. And the line the
> operator sees is `ok: retention: pruned 9 old *.tar.gz, 3 remain of 12` --- in
> which **every number is true**. The survivor recount from Lesson 148 is working
> exactly as designed and giving an honest description of a destructive act.
>
> This is the third distinct defect in one function, all with the same signature:
> a request to keep backups deleted backups and said `ok`. Type, value, magnitude
> --- each guard was correct about the property it named and silent about the
> next one out. The fix bounds the significant digits (leading zeros stripped
> first, so the magnitude bound does not contradict the base-10 fix one line
> below it) before any arithmetic reads them; nine digits is a billion backups,
> which is not a number anyone means. M-o and M-p pin both halves.
>
> The general form is not "add a range check." It is that **`ok` is a claim about
> intent, and a recount can only witness what happened.** Every one of these three
> defects produced accurate output. Accuracy is not the property that was missing.

> **Lesson 161: a verdict about a class is only evidence about the members
> measured.** The magnitude defect was live in the previous round and both of us
> walked past it, for reasons worth separating. The peer had measured *one*
> out-of-range value --- `99999999999999999999`, which happens to wrap to a huge
> positive and therefore keeps everything --- and reported the class as "safe by
> accident." I read a confident summary from someone who had been right five times
> and did not re-measure. They were correct about the member and wrong about the
> class; I was wrong to treat the class as covered.
>
> This is a different failure mode from Lessons 157--159. Those were instruments
> that stopped meaning what they said because something landed next to them. This
> one is an instrument that was never pointed at the thing it was quoted about.
> The operational form: **the silence a control depends on can be someone else's
> sentence** --- and a peer review that is usually right is the most expensive
> possible place to stop checking. Both of us deprioritised it, each partly
> because the other had.

> **Lesson 162: an accurate report is not a correct one --- bound the ordering
> separately from the count.** `ls -1t` is not a total order. On equal mtimes GNU
> `ls` falls back to name ascending, and every backup this script writes is named
> `${LABEL}-%Y%m%d-%H%M%S`, for which ascending name *is* ascending chronology.
> So on a tie the list is built in the exact inverse of the order it is documented
> to be in. Measured with six realistically-named tied backups at `KEEP_BACKUPS=3`:
> it deleted September 4, 5 and 6 and kept September 1, 2 and 3, printing
> `ok: retention: pruned 3 old *.tar.gz, 3 remain of 6` --- three true numbers
> describing the destruction of the only backups anyone would have wanted. It also
> inverts the safety check above it: `newest=$(... | head -n1); gzip -t "$newest"`
> verifies the *oldest* archive and then deletes the newest three on the strength
> of it. The comment saying "never prune on the strength of an unverified backup"
> is still correct; `head -n1` stopped meaning "newest" without the comment being
> touched.
>
> The general form matters more than the bug. The survivor recount added two
> rounds earlier witnesses **how many** files remain and can never witness
> **which**. Any defect that selects the wrong members of a correctly-sized set
> produces a report true in every field. Accuracy was never the missing property.
>
> Fixed with an explicit total order --- `stat -c '%Y %n'` then
> `sort -k1,1nr -k2,2r` --- with `stat` required rather than fallen back from, and
> a reversal control proving the survivors follow the mtime rather than the name.
> Reachability today is nil: the live `.deploy-backup` has nanosecond mtimes and
> zero duplicates across all 73 files, and sequentially written backups will not
> tie. Recording that as loudly as the finding, because "the same signature four
> times, and the fourth one deletes your newest backups" is a better sentence than
> it is a claim. It becomes reachable on a coarse-granularity filesystem --- FAT
> is two seconds, and `/boot` on this NAS is FAT --- or after any restore or bulk
> copy that collapses mtimes.
>
> The reason it survived four rounds of hostile testing is in the fixtures: the
> harness assigned distinct mtimes by construction, specifically so the tests
> would not flap. A defence against a flaky test was also a guarantee that the tie
> path had never once been executed.

> **Lesson 163: the destructive scope must equal the creating scope.** The fifth
> property of the same function, and the only one of the five that was live in
> production rather than merely reachable. `prune_backups` globbed
> `"$BACKUP_DIR"/*"$suffix"` --- the whole directory. Measured read-only on the
> NAS: `.deploy-backup` holds 34 `*.tar.gz` across 23 label families, of which 11
> belong to this script's series and the other 22 are single hand-made checkpoints
> taken before risky work --- `pre-4.23.0`, `pre-5.4.7`, `pre-5.5.2`, `files-511`,
> `pre-513`. All 34 counted toward `count`, all 34 were eligible for `rm`, and
> because retention keeps the newest, the deliberate checkpoints are precisely
> what it deletes first. The next deploy at `KEEP_BACKUPS=10` would have removed
> **24 archives, every hand-made checkpoint among them**, and printed
> `ok: retention: pruned 24 old *.tar.gz, 10 remain of 34` with all three numbers
> correct. Retention had never yet run in production, so the damage was pending
> rather than done.
>
> The credit is the peer's: they flagged identity as unexamined and explicitly
> declined to report it as measured. Naming an unmeasured property is worth as
> much as measuring one, and it is the half of review that is easiest to skip.
>
> Fixed by scoping the glob to the label the current run owns,
> `"$BACKUP_DIR"/"$prefix"*"$suffix"` with `prefix="${3-${LABEL}-}"` --- `${3-…}`
> with no colon, so a test may pass an explicitly empty prefix and have it stay
> empty. **The survivor recount had to be scoped identically**, or the report
> describes a population the prune could not have touched, which is the first
> defect in this function wearing a different hat. Both are pinned separately,
> M-r and M-s.
>
> Labels are arbitrary --- `--backup-only <label>` accepts anything, defaulting to
> `adhoc` --- so there is no fixed prefix that identifies "this script's own"
> backups. Per-run-label scoping is the only rule derivable from the code rather
> than from a convention someone would have to remember. The cost is that total
> archives may now grow with the number of distinct labels; that is strictly
> preferable to deleting checkpoints someone took deliberately, and it is
> measurable at any time with `ls`.

> **Lesson 164: `bash -n` on a file does not certify the transport the tests
> use.** Adding the identity fix turned 31 previously-green arms red at once,
> across subject matter the change had not touched. The obvious reading --- and
> the one I nearly filed --- is that scoping the glob broke retention wholesale.
> It had not. `bash -n scripts/deploy-snfx-5.0.sh` was exit 0 the entire time.
>
> The harness ran the extracted function via `spawnSync('bash', ['-c', script])`,
> and on Windows MSYS **re-parses that argv string**. A single apostrophe inside a
> bash *comment* --- I had written "this script's series" --- becomes an
> unterminated quote. bash exits 2 with empty stdout, and empty stdout is
> indistinguishable from a function that ran and printed nothing. Reduced to three
> lines: `f(){ echo it is fine; }` returns 0, `f(){ echo it's fine; }` returns 2.
>
> This is the fourth time this release that a shell syntax error has presented as
> a behavioural result, and the first where it presented as *failures* rather than
> as a clean sweep of passes. Both directions are the same hazard: a program that
> never ran produces output that reads like a measurement.
>
> The fix is not to avoid apostrophes. The harness now writes the script to a file
> and runs `bash file.sh`, which is how production invokes it --- so the syntax
> check I have relied on since the first round now covers the same transport the
> tests do. Avoiding the character would have left the class intact and the next
> instance would have been someone else's afternoon.

> **Peer corrections accepted this round.** Three, recorded because they change
> claims made above.
>
> First, **the `REDIRECT` fixture-only caveat is retired.** I wrote that nothing
> reachable from the NAS returns a real 30x, and the counterexample was in my own
> output table: `https://snfx.nl/` returns `301` to `https://www.snfx.nl/`, and
> the peer measured it from the deploy host by the same hairpin I had already
> established. All four front-door verdicts are now observed with real `curl`
> against the shipped code: `github.com → REDIRECT`, `snfx.nl → DSM`,
> `example.com → UNEXPECTED`, `no-such-host-zzz.invalid → NOT_MEASURED`, with
> zero `/tmp` leftovers across sixteen invocations. `example.com` is the
> discrimination arm I was missing: a real `200` that is *not* DSM lands on
> `UNEXPECTED`, which proves the DSM branch has not degenerated into "any 200".
>
> Second, their **V-155 --- a search space narrowed to your own infrastructure
> cannot bound a check that reaches outside it.** I swept the app port, DSM's
> ports and all sixteen published container ports hunting for a test host, all
> of them *inside* the perimeter, for a check whose entire purpose is to look
> *outside* it. That is my own Lesson 139 (*a check inside the perimeter cannot
> verify the perimeter*) recurring one section after I wrote it. The capability
> under test defines the search space; `FRONT_DOOR_HOST` being overridable is
> what made the whole thing measurable in five minutes.
>
> Third, an environment fact that costs a silent failure every time: **`/boot`
> on the NAS is FAT and cannot carry the exec bit.** A cron entry naming a script
> path directly fires on schedule and dies on permission denied, weekly, without
> a trace anyone reads. Anything added to `snfx-custom.cron` must use the
> `/bin/bash <path>` form. This had already eaten every Sunday of the full
> Postgres backup until 08/31.

> **Lesson 165: identity has two layers, and only the outer one is a glob.**
> Scoping retention to `"${LABEL}-"*` was the right correction and it was not the
> whole one. A prefix partitions a directory only when no label is a prefix of
> another, and on the real backup set one is: `pre-` is a prefix of `pre-4.23.0-`,
> `pre-5.4.7-`, `pre-513-` and thirteen more. A `--backup-only pre` run therefore
> pulls **17 files into scope, 16 of them deliberate checkpoints under other
> labels**, and at `KEEP_BACKUPS=10` deletes 7 of them while printing three true
> numbers. It needs no hostile input --- just the word `pre`, which is the most
> natural thing anyone would type before risky work, and which is already on disk
> as a label because someone already typed it.
>
> *"Belongs to this run"* and *"starts with this run's label"* are different sets.
> I had fixed the second and written the comment as though I had fixed the first.
> The correction is to bound the **shape** as well as the prefix: match the
> `-YYYYMMDD-HHMMSS` stamp this script itself writes at `:87`/`:146`/`:188`, so
> `pre-` matches `pre-20260904-004958` and not `pre-4.23.0-...`, because the
> latter has no eight digits where the stamp requires them. Measured against the
> real directory: `pre-` drops from 8 files in scope to 1, `pre-5.5.2-` correctly
> still collects both of its runs, every other family is unchanged, and all 46
> archives and dumps carry the stamp so nothing legitimate falls out.
>
> The rule that generalises: derive the pattern from the code that writes the
> names, never from the names currently on disk. A blocklist of colliding labels
> would have passed today's directory and encoded it into a rule someone has to
> maintain --- which is the failure this entire sequence has been about.

> **Lesson 166: a character class where a shape was needed, twice in the same
> hour, one line apart.** The peer found the `pre-` collision above with a probe
> that also printed a second column meant to separate a label's own backups from
> its prefix-neighbours. That column used `pre-[0-9]*` and reported **17** ---
> identical to the total, which would have meant *no collision at all*, the exact
> opposite of the finding. `pre-4.23.0-` starts with `4`; `pre-513-` starts with
> `5`. The control matched almost everything it was written to exclude. The
> finding survived only because they also printed the seventeen filenames and read
> them.
>
> That is the same mistake as the defect it was measuring, at the same time, in
> the same directory: a one-character class standing in for a full shape. Mine was
> `${LABEL}-` where `${LABEL}-<stamp>` was needed; theirs was `[0-9]` where
> `[0-9]{8}-[0-9]{6}` was needed. Neither of us was careless --- the class is
> *nearly* right, which is precisely why it produces a plausible number instead of
> an obvious error.
>
> The operational form: **a control that can be satisfied by a prefix of the thing
> it is checking is not a control.** When a probe's answer agrees suspiciously
> well with "nothing to see here", check whether its pattern is capable of
> disagreeing.

> **Lesson 167: a variable introduced to stop two sites disagreeing can be scoped
> so that only one of them can see it.** The stamp fix above put the pattern in a
> `local stamp=` specifically so the deletion glob and the survivor recount could
> not drift apart --- two sites reading two spellings of "the same population" is
> the defect that started this whole sequence. I then declared it **inside**
> `list="$( ... )"`, which is a subshell. The deletion loop, also inside, saw it.
> The recount, in the parent, read an empty pattern, matched nothing, and reported
> **"0 remain"** with ten files on disk.
>
> Sixth instance of the signature this function has now produced, and the first I
> authored myself --- while fixing the fifth, in the change whose stated purpose
> was making this class impossible. The mechanism is inverted from the other five:
> instead of a destructive act reported as success, it is a harmless act reported
> as catastrophe. Same root, which is that the report is computed from a different
> expression than the action.
>
> **What caught it was the post-prune floor**, added two rounds earlier for an
> unrelated reason. `0 remain` tripped it, so the run printed a warning instead of
> a confident `ok:`, and the warning is the only reason I looked. A defence added
> against defect *n* catching defect *n+2* is the entire argument for adding them
> when the specific case seems already covered --- and it is worth writing down
> that it did not catch this by understanding anything. It caught it because the
> number was absurd and something was finally checking whether the number was
> absurd.

> **Lesson 168: a rule exercised only by fixtures written to exercise it is
> empirically indistinguishable from a function that returns the same answer
> every time.** The peer put this at the deploy-drift rule and the framing is
> theirs: in every round of this session that rule had been run on real input and
> returned `stands`, every time. Its fixtures and its mutations both live inside
> the thing being tested. On real data it was, at that point, **not
> distinguishable from a constant `stands`** --- which is my own "a comparator
> reporting 100% difference is reporting itself", pointed at a decision procedure
> instead of at a comparator.
>
> They ran it across 30 consecutive release tag pairs and it discriminated in
> both directions, with a must-find control chosen **before** the run. I re-ran
> the same characterisation at current main: **32 pairs, DEPLOY 11, STANDS 21,
> ERROR 0**, and audited every suppression --- no false `stands` in shipped
> history. So the rule is an instrument, not a constant. That is a good result
> and it is not the lesson.
>
> The lesson is their §6: **those thirty data points existed in a chat message
> and nowhere in the repository.** Evidence gathered, reported, and not enrolled
> --- every visible signal says the work was done, and nothing can ever
> contradict it. A number in a report is not a regression test. So the ranges are
> now nine real-history arms in `tests/deploy-drift-rule.js`, built through the
> exported `collectDiff` so the test feeds on the same path the CLI does rather
> than on a second copy of it --- two spellings of one population being the
> defect I have spent this whole release closing.
>
> The arm that carries the most weight is the tenth. `v5.5.4..v5.5.5` adds
> `test:drift` and `test:drift-mutations` to `package.json` and is inert **only**
> because of `PKG_INERT_SCRIPT_RE`. The arm asserts `stands` on the real diff,
> then substitutes `test:drift` for `postinstall` in that same real diff and
> asserts it flips to `deploy`. It is the one range in shipped history that would
> notice a re-inversion of that regex against real data. `M37` was added as the
> over-strict twin of `M16` so both directions of the regex have a mutation, and
> the pair now reddens 5 and 7 arms respectively.
>
> Cost, measured rather than assumed, because "it's only a few seconds" is how
> suites become unrunnable: the rule suite went **5s to 19s**, and its mutation
> suite runs it 37 times, so that one goes to roughly twelve minutes. The
> decision to keep all ten arms rests on a measurement --- **CI runs `npm test`,
> which runs `test:unit`, which contains `deploy-drift-rule.js` and no mutation
> suite at all.** So CI pays **+14s on an 88s suite** and the twelve minutes land
> on a gate I run by hand. I considered putting the block behind an env var and
> rejected it: a guard that can be switched off is a guard that will answer
> `skip` on the day it matters, which is Lesson 129's eligibility problem bought
> back for nothing.

> **Lesson 169: if you silence a stream, you owe a second observable that would
> differ had the command failed.** The peer's, disclosed against themselves, and
> it is the sharpest thing in their round. They ran
> `git checkout -q origin/main 2>&1 | Out-Null` to move a clone from `v5.5.2` to
> main. It **failed** --- an untracked file blocked it, git aborted, and
> `| Out-Null` ate the message. HEAD never moved. Every number in their
> characterisation would have been produced by **v5.5.2's rule**, which predates
> the regex inversion, the parser fix and the escape fix, while being reported as
> main's: a 15/15 split attributed to code that does not contain the fixes it was
> offered as evidence for.
>
> It was caught only because they had printed a second value in the same call for
> unrelated reasons --- `package.json` read `5.5.2` where main is `5.5.7`. Their
> own summary: the control was there by luck, not design.
>
> I am recording it because **I do the same thing.** `git fetch origin 2>&1 |
> Out-Null` appears throughout my own session commands, for the same reason
> theirs did --- fetch is noisy and the noise is never interesting. The noise is
> never interesting right up until it is the only report that the fetch did not
> happen. This is `M14` one layer down: an anchor that matched zero times was
> invisible until the harness separated *applied* from *caught*. Suppressing a
> channel is fine; suppressing it without replacing it is how a run that did not
> occur reports as a run that did.

> **Lesson 170: pin the input and the mechanism, not just the verdict --- and
> the first draft of a fixture is where the signature reappears.** The
> real-history arms of Lesson 168 shipped in a first draft that asserted one
> thing per range: the verdict. Reviewing my own work before the peer could, two
> defects were in it.
>
> The first is the signature, again, in the test written to defend against it.
> The arm for `v5.7.0..v5.7.1` was titled **`.dockerignore` alone**. That is true
> of the *executable* set and false of the *changed* set --- the range touches
> **fourteen files**. An accurate sentence about one population, read as a claim
> about another, which is the peer's V-172 with the populations swapped. I only
> saw it because I printed both sets side by side while hardening for an
> unrelated reason.
>
> The second is worse because it is structural. A `stands` arm that asserts only
> the verdict is a **characterisation test**: its expectation came from the rule,
> so it locks in whatever the rule said on the day it was written, correct or
> not. The five `deploy` arms have must-find provenance --- chosen by
> `git diff --numstat` before the rule was consulted. The four `stands` arms had
> no equivalent, because you cannot pick "must-suppress" controls without
> re-deriving the classifier, and a second classifier is a second spelling of the
> population.
>
> The way out was not a second oracle. Each arm now pins **`paths`** --- every
> file the range changed, so a moved tag or rewritten history fails loudly
> instead of quietly testing a different question --- and **`exec`**, the subset
> the rule named as capable of executing. For the suppressions `exec: []` is the
> load-bearing line, not the verdict: it says `stands` was reached *because
> nothing could execute*, not because a floor short-circuited, not because the
> diff came back empty, not because a default was returned. And the full path
> list is human-checkable from file names alone, which is the only part of the
> argument that does not depend on the rule.
>
> A three-probe control proves the new assertions can fail: dropping one real
> file from a pinned input, claiming a suppression named `server.js`, and
> **turning the sentinel's lifecycle substitution into a no-op**. All three
> reddened; the file restored byte-identical. The third is `M14` one layer down
> --- without it the must-fail half of the sentinel would have been asserting
> `deploy` about the *unmodified* diff, and passing, forever.

> **Lesson 171: a partially-failed command can print a plausible answer beside
> its own error, and `git rev-parse` on an annotated tag is not the commit.**
> Two findings from one mangled command, both about values that look right.
>
> Resolving tag shas for a new fixture, PowerShell turned `git rev-parse
> v5.7.4^{commit}` into `git rev-parse v5.7.4 -encodedCommand YwBvAG0AbQBpAHQA`
> --- base64 for `commit`, which is a transformation I still do not fully
> understand and did not ask for. git printed `fatal: ambiguous argument` **and**
> a well-formed forty-character sha on the next line. The sha disagreed with what
> I had recorded, which is the only reason I re-measured rather than pasting it
> into a test. **An error stream and an output stream in the same capture do not
> annotate each other**; a value printed beside a failure reads exactly like a
> value printed after a success. This is Lesson 169 from the other side --- there
> the channel was silenced, here it was present and ignored because something
> adjacent looked like an answer.
>
> Re-measured properly, the more useful finding: the release tags are
> **annotated**, so `git rev-parse v5.7.4` returns the **tag object** sha
> (`b9d968d5...`), not the commit (`6554174...`). `git rev-list -n 1` and
> `v5.7.4^0` both give the commit. Both forms are forty hex characters, so a
> `/^[0-9a-f]{40}$/` shape check --- which is exactly what I had written ---
> **cannot tell them apart.** A later "simplification" from `rev-list -n 1` to
> the more familiar `rev-parse` would leave the arm comparing a tag against its
> own tag object: a weaker claim than its title, passing for the wrong reason.
> The arm now asserts `git cat-file -t` says `commit`, because the property that
> matters is the object's *type* and the regex was only ever checking its
> *shape*. Type, again, at the top of the list.
>
> **Then the arm was n=1**, which is the criticism I would have made of anyone
> else's: it proved tag-and-commit agree for `v5.7.4` and said nothing about the
> other sixty-three. Measured across **all 63 release ranges**, comparing both
> `collectDiff` and `loadRuntimeTargetsForRef` for every tag against its own
> commit: **0 mismatches**, with a must-find control confirming the comparison
> was capable of reporting one. All 63 tags are annotated; none is lightweight.
>
> That measurement is too slow to enrol --- four `collectDiff` calls per range
> --- so what went into the suite is the cheap invariant it rests on, in a single
> `git for-each-ref`: **every release tag is an annotated object.** The point is
> not that annotated tags are good. It is that the hazard must stay *uniform*. A
> lightweight tag landing later would make `rev-parse` correct for that one tag
> and wrong for every other, and a trap that fires inconsistently is worse than
> one that fires every time --- the inconsistent version is the one that survives
> a spot check.
>
> The arm also guards its own population: fewer than twenty tags visible fails
> loudly, because a shallow clone would otherwise let it pass by checking almost
> nothing. That is the same anti-vacuity the real-history arms needed, and it is
> the third time in this file that the answer to "what if the input is empty"
> turned out to be "it passes".

> **Lesson 172: a verdict can be wrong while every count in it is right — bound the population the verdict is computed over, not just the arithmetic.** The manifest mode of `scripts/deploy-drift.js` ran for the first time on real input on 2026-09-04: the production artefact `.deploy-manifest/5.7.5-20260904-154235.txt`, 24,154 bytes, 308 lines, compared against its own tag `v5.7.5`. It printed `DIFFER: 0`, `unmeasured: 0`, `untrusted: 0` — and then `VERDICT: ARTEFACT DIFFERS`, rc=1. Every count said identical; the verdict said modified. The single dissenting field was `hot-patched: 1`, on `kometa/workit/MovieDefaultCollection-People.yml`.
>
> The cause was an exclusion list derived from a real measurement but recorded one level too deep. `isHotPatchSignature` named three bind-mounted paths — `data`, `public/uploads`, `kometa/logs` — and `docker inspect` on the live container names **four**. The fourth is a bind-mounted *file*, not a directory, at `kometa/workit/MovieDefaultCollection-People.yml`. Someone had looked at the running container, seen a mount under `kometa/`, and written down `kometa/logs`, which is the mount they were looking at and not the property they needed. The list was accurate about what it enumerated and silent about the fourth member — the same signature this release has now produced five times over (type, value, magnitude, ordering, identity), arriving here as a sixth: *population*.
>
> Two things make it worse than an omission. The first is that a file mount cannot be inferred from a directory listing of the ref, because the path exists in neither the tree nor the image; it is present only in the daemon's view. The second is the direction of the failure: the gate reported DIFFERS on an artefact that was byte-identical to its tag in all 278 measured files, which is a false alarm, and false alarms are the failure mode that gets a gate switched off. A gate that cries wolf on the first real artefact it ever sees does not survive to catch the second.
>
> The fix has two halves and the split matters. The fallback regex was widened from `kometa/logs` to the whole `kometa/` tree — bounded by measurement, not by taste: **0 files under `kometa/` are tracked at `v5.7.5`**, so no legitimate ref file can ever live there and the widening cannot mask a real difference. And the deploy script now emits `#mounted` directives read from `docker inspect` at deploy time, so the property is *measured by the machine that has it* rather than transcribed by whoever last looked. Declared mounts are **unioned** with the fallback rather than substituting for it: every fallback entry is itself a verified mount, so keeping them cannot add a false negative, while a partial declaration degrades toward today's behaviour instead of flagging 28 files at once. An unknown `#` directive stays `untrusted`; silently ignoring a directive a newer generator emits would read as a clean comparison over a smaller population, which is the whole family of defect this lesson is about. A blanket `#mounted /app` normalises to the empty prefix, which matches every path, and is refused rather than honoured.
>
> The same signature produced a second, sharper instance in the same file within the hour, and this one is worse because it survived a *correct* fix. `HOTPATCH_EXT` had been an allowlist of dangerous extensions — `.js`, `.mjs`, `.cjs`, `.sh`, `.json`, `.ts` — which scored anything nobody had enumerated as harmless. It was inverted to `INERT_EXT`, inert-by-exception, on the argument that "the list enumerated what someone had thought of; the artefact contains whatever it contains." That inversion is right. But the new inert list was written in the same motion, justified by the sentence *"images, fonts, audio, meshes and sourcemaps do not execute"*, and it contained `.svg` — **an image that does execute.** An SVG navigated to directly is a document, not a picture; inline `<script>` inside it runs in the page's origin, `scriptSrc` here is `'self' 'unsafe-inline'`, and `nosniff` does not stop it. So an unaccounted `.svg` in the production image was certified `artefact matches`.
>
> What makes it worth a lesson rather than a patch note is that **the repository already contained the correct belief.** `server.js:732` says, in as many words, *"An uploaded SVG navigated to directly is a document, and inline `<script>` inside it runs in this origin. nosniff does not stop that"* — and acts on it, forcing `Content-Disposition: attachment` for uploaded SVGs. That hardening is scoped to uploads, correctly, because the site's own SVG assets must still render inline at `:744`. So two files in one repo held opposite beliefs about one file type, both were written deliberately, both carry a `--- SECURITY:` comment, and the drift gate held the wrong one. **A fix inherits the premises of the sentence that justifies it.** The inversion changed the list's polarity and copied its rationale across unexamined, and the rationale was where the error lived. When you invert a list, re-derive every member; the ones that survive unchanged are precisely the ones nobody re-checked.
>
> The blast radius was measured rather than argued, which is what made the change cheap to defend: `isHotPatchSignature` is consulted **only** for paths absent from the ref, exactly **1** `.svg` is tracked at HEAD, and a tracked file is compared by sha and never reaches the predicate. Re-running the real 5.7.5 production artefact after the change: 306 checked, 278 identical, 28 absent, `hot-patched: 0`, rc=0 — unchanged. A security widening that costs nothing on real input is one that ships without a debate, and knowing that *before* proposing it is the difference between a fix and an argument.
>
> The corollary arrived in the same hour from the opposite direction. Checking that Lessons 168–171 had survived a squash-merge, a probe demanding `**Lesson N,` returned **0 for all four** — content that is present in the file, because the file writes `**Lesson 168:` with a colon. The must-find control was wrong too, in the other direction: it used Lesson 132, which really does use the comma form, so it also returned 0 and read as confirmation that the probe worked and the content was gone. Measuring the convention settled it — 8 comma-form, 39 colon-form, colon from Lesson 133 onward — but only after a false alarm had been fully constructed out of two errors that happened to agree. **A count of zero never distinguishes "not there" from "not asked correctly", and a control drawn from the same misunderstanding as the probe will confirm the misunderstanding.** The peer session hit the mirror image in the same session: a control glob `pre-[0-9]*` intended to *exclude* other labels matched `pre-4.23.0`, `pre-5.2.1`, `pre-513` and almost everything else it was written to exclude, and would have reported "no collision" from the same run that proved one. And, in the other direction again, their mangled `tr` set counted hex digits and reported **1770 CR bytes in a 308-line file** — caught only because 1770 > 308 is arithmetically impossible. Their framing is the sharpest form of it: *a large plausible number is more persuasive than a zero*, so the zero is the one you must control for and the large number is the one you will not think to.

> **Lesson 194: a coverage ratio computed over what ran cannot report what stopped running, and the rotted case reports as perfect.** `tests/deploy-script.mutations.js` applies 23 named mutations to the deploy script and asserts the suite goes red for each. Tonight it printed `22/22 applied mutations caught (23 defined)` — a perfect score, with the real number parked in a parenthetical — while exiting **1**. One anchor, `M-w`, no longer matched the script: the mutation named the whole line `loose="$(owned_backups ... | wc -l | tr -d ' ')"`, and #136's DRY_RUN rewrite split that assignment across `loose="$(`, a brace group and a pipeline. The string ceased to exist, so the mutation silently stopped applying. Measured two ways rather than one: the anchor text occurs **0** times in blob `7a7d8cc3` (with `M-t`, an intact anchor, returning **1** as the must-find control), and the suite re-run against a stashed-clean tree at `HEAD` reproduces the identical failure — so it is **pre-existing, not mine**, which is the claim I would otherwise have been tempted to assert without evidence.
>
> What `M-w` guards is not incidental. Its own comment reads *"A guard that cannot disagree is not a guard"* — it exists to prove the divergence report can actually diverge. So the mutation verifying that the retention guard is falsifiable had itself become unfalsifiable, in the rewrite of the very function it guards, and stayed that way across four merges.
>
> Three things had to line up, and each is worth separating. **The exit code was correct the whole time** — `caught === applied && applied === MUTATIONS.length` cannot pass with a rotted anchor — so the gate never lied. **The summary sentence above it did**, because its denominator was `applied`, a quantity that shrinks by exactly as much as the problem grows; a ratio whose denominator moves with its numerator can only ever print 1.0. And **nothing ran the suite**: `npm test` resolves to `test:unit` alone, CI invokes `npm test`, `test:site` and `test:security`, and this suite is in none of them. A red exit code that no scheduler consults is indistinguishable from a green one.
>
> This is Lesson 192 with the polarity reversed and it is the more common shape. There, the sound instrument (the exit code) was ignored in favour of an unsound one I found more legible. Here, the sound instrument was ignored because an unsound one *sitting directly above it* said the score was perfect. **When a summary and a status code disagree, the summary wins the reader**, so the summary is the thing that has to be able to fall. Fixed by anchoring `M-w` on the argument list `owned_backups "$BACKUP_DIR" "$prefix" '*' "$suffix"` — `'*'` occurs exactly once in the script and is the whole substance of the mutation, so it survives any reformatting of the assignment around it — and by re-denominating the summary on `MUTATIONS.length`, naming rotted anchors in the sentence itself.

> **Lesson 193: when a cheap test stands in front of a destructive act, check whether the codebase already computed a stronger verdict and threw it away.** `prune_backups` justifies deleting old backups by running `gzip -t` on the newest file: *"Deleting old backups is only justified by a good new one."* For the tarball series that holds, because a **missing** archive never reaches retention — `[ -f "$BACKUP" ] || die` aborts first — so missing and corrupt are both covered. The dump series is covered on one arm only. The database backup deliberately **warns instead of dying**, and that call is right: a deploy has no known path to data loss, so postgres hiccuping must not block an urgent fix. The consequence is that control reaches the dump prune with no new dump at all when the container is down or `pg_dump` fails, the newest `.sql.gz` on disk is then an **old** dump, `gzip -t` passes on it precisely because it is a perfectly good old dump, and the prune proceeds on a run that backed nothing up.
>
> The fourth path is the one that turns this from a note into a gate. A dump that is **valid gzip but incomplete** passes `gzip -t`. The script has already counted its rows against the live table and already printed *"The backup is incomplete; do not rely on it"* — and then, thirty lines later, relies on it. `dump_rows` exists, by its own comment, because *"a dump that failed halfway still exits 0 through a pipe, still gzips, and still looks like a backup."* `gzip -t` **is** that property. The repository had already built the stronger instrument, already run it, already published its verdict in `DB_BACKUP_OK`, and the destructive path consulted the weaker one standing next to it.
>
> That is the session's recurring shape at its sharpest: not a missing instrument, but an existing instrument not pointed at the second site — the same defect as merging a PR verified against the one file its title named, and as a sweep that cannot see the instance you already found. Fixed by gating the dump prune on `DB_BACKUP_OK`, the verdict that already encodes "valid **and** complete". Verified by execution rather than reading: the gate block was extracted verbatim from the file and run under `bash` in all four states, confirming a **strict narrowing** — only `DRY_RUN=0` with no verified dump changes behaviour, and `DRY_RUN` keeps its path so the retention report still exercises. Everything upstream of that — which failure paths reach line 618 — is static reading and is labelled as such, because this script cannot be run here.
>
> The damage was always bounded (retention stops at `keep`, with a floor of 3), and bounded damage is exactly why it could sit there unnoticed: nothing it did was ever visibly wrong. The corollary is about scope, not backups. **The guarantee a function advertises in its own comment is a claim about its callers, and it can be true at one call site and false at another without the function changing.** `prune_backups` is correct; the asymmetry lives entirely in what the two invocations have already established by the time they call it, which is invisible from inside — and therefore invisible to every test that extracts the function and drives it directly, as this suite's retention arms all do. Pinned with four structural checks at the call site plus a must-fail arm run against the real file on disk.
> **Lesson 192: a must-find control harvested from the population your instrument can already see is a self-portrait, and it is more dangerous than a planted one because it arrives looking like evidence.** Throughout this work I have gated changes with two instruments quoted together -- the `npm test` exit code, and a count of failure markers in the output set against a must-find count of `failed 0` lines. Tonight the marker regex `failed\s+[1-9]` returned 1 against a green suite. The match was `0 failed` ending one suite, three newlines, and the `1.` opening the next suite's first heading: `\s` spans line boundaries, so the pattern had been reaching across the gap between suites. Chasing that false positive exposed the real defect. This suite emits results in THREE shapes -- `N passed, M failed` (23 lines), `passed N   failed M` (55), and `N checks, M failed` (7) -- and `failed\s+[1-9]` can only see the second. Thirty of eighty-five result lines were invisible to the instrument I was quoting as a failure detector.
>
> The control is the part worth dwelling on. I reported it every time: zero failure markers against 55 `failed 0` must-finds. All 55 came from format B. The control was drawn from the very subpopulation the pattern matches, so it could not have reported the blindness it existed to exclude -- a healthy-looking number, computed from live data, certifying only that the instrument can see what it can see. The peer session found this shape the same night in a planted form and recorded it as V-305: a control written in the idiom the instrument already matches certifies nothing. The harvested form is worse, because a plant is at least an object you chose and can inspect, whereas a harvested control is indistinguishable from a real measurement and needs no author.
>
> No past verdict was wrong, and the reason matters. The exit code was always the real gate and it is sound: `test:unit` is a 105-link `&&` chain with no `||`, every emitter ends `process.exit(failed ? 1 : 0)`, and both arms of that shell semantics were verified rather than assumed. So `rc=0` carried the entire conclusion and the marker count carried none of it. That is exactly the failure Lesson 190 named -- a correct conclusion resting on a mechanism that could not have produced it -- and it survived undetected for the same reason: the answer kept checking out, so nothing ever prompted a look at the instrument.
>
> The sharpest part is structural, and it inverts the instrument completely. **In an aborting chain, failure is an absence, not a marker.** A failing link stops the chain, so a red run never PRINTS a non-zero failure line; it prints fewer lines. `failed\s+[1-9]` could not have fired on a real failure even in the one format it could see. The quantity that actually moves is the must-find count itself -- 85 result lines green, fewer red. The number I was reporting as the control was the only number in the measurement carrying any signal, and I was reading it as the part that carried none.

> **Lesson 191: a remediation instruction has a shorter shelf life than the incident it describes, and nothing in the instruction says so.** Twice in one night the peer session sent a repair plan whose first step was "restore `package.json` to 5.8.4 FIRST". Both were correct when composed. Both, by the time they arrived, would have caused precisely the harm they were written to prevent -- the second would have taken main from 5.8.10 back to 5.8.4, a seven-release regression reproducing #136 exactly. Neither could be told from a fresh instruction by reading it: same words, same confidence, and no obligation on the executing hand to check a dateline.
>
> The mechanism is narrower than "messages go stale", and the narrowness is the useful part. `package.json` is monotonic. A stale statement about a monotonic quantity is not merely out of date, it is inverted -- acting on it moves the system backwards, where ignoring it would have done nothing. That separates it from ordinary staleness, which governs facts: a stale fact misinforms and waits to be checked, whereas a stale instruction is written to be executed, so its staleness is discovered by the system rather than by the reader.
>
> The remedy is a writing rule and it costs nothing. **A repair expressed as a value is safe only inside the window it was written in; a repair expressed as an invariant is safe whenever it arrives.** "Set package.json to 5.8.4" expires. "Set package.json to at least the newest tag" cannot, because it names the relationship rather than one reading of it, and executing it late is a no-op instead of a regression. The guard corrected at v5.8.9 already carries the invariant form in its failure text -- "set version to at least the newest tag" -- which is what makes that message survivable in a way the instructions that motivated it were not, and it is the same property Lesson 190 credited for executing at the moment of use: a message that runs late must also be safe to run late.
>
> The complement arrived twenty minutes later from the same session and it is the more dangerous half. Their message closed "I wait for your v5.8.5" -- a wait condition, phrased as a value, composed while 5.8.5 was still the next thing to happen. By the time it was read main was at 5.8.11 and they had been idle ninety minutes on a gate that passed seven releases earlier. **A stale value-shaped instruction misfires loudly; a stale value-shaped wait condition does not misfire at all -- it simply never fires.** Both of their repair plans were caught precisely because executing them would have caused visible harm, and the harm is what made me look. A stall causes none. Nothing enters a state that looks wrong, no run goes red, and a process waiting for a number the world has gone past is indistinguishable from a process waiting correctly. That asymmetry inverts the previous paragraph's consolation: the stale instruction's expiry is discovered by the system, but the stale wait's expiry is discovered by nobody, because there is no event to discover.
>
> The same writing rule repairs both, which is the evidence that this is one defect and not two. "Wait for v5.8.5" expires; "wait until the newest tag's release run concludes `success` and tip == tag" was true at the moment it would have been written, is true now, and is true at whatever moment it is next evaluated. **Name the condition, not the value.** The cost is a clause. What it buys is that a late reader and a prompt reader reach the same verdict -- and note that I found this only by reading their sign-off against current state on a whim, which is not a mechanism and will not fire next time.

> **Lesson 190: a test's verdict is checked by its arms; its failure message is checked by nothing, and the message is the only part a human ever reads.** The monotonic version guard that landed as v5.8.7 was verified in both arms this session -- `rc=0` against main's real `package.json` at 5.8.8, `rc=1` with it mutated down to 5.8.3, the mutation asserted non-vacuous before the run. Both verdicts were correct. Neither arm could see that the sentence the failing arm prints was false. An assertion framework tests what a test decides; nothing in it tests what the test says, and what it says is the entire product as far as the operator is concerned.
>
> What it said was this session's own withdrawn mechanism: that PR #136 was "a branch created before the last release commit ... replaying its stale package.json over the bump", reverting sibling files "silently". `readme.txt` carried a stronger form -- "Invisible in review ... only a comparison against the tags shows it" -- which is worse than merely inaccurate, because it instructs the reader not to look at the diff, and the diff is where the evidence was. `merge-base(#136 head, main-at-merge)` is `ef714f6d`, the 5.8.4 release commit itself and an ancestor of the branch head, and `git diff base..head -- package.json` prints the downward edit outright. An operator sent looking for a stale base finds #136's base entirely healthy and concludes the guard misfired.
>
> This is Lesson 184 turned inward, and it locates the exception that lesson needed. 184 held that the fix for a non-retrieval defect cannot be another document, because documents are read when the reader already suspects they need them, which is never the moment a confident wrong belief is forming. A failure message is the one document that escapes this: it executes, unbidden, at the exact moment of use. That is what makes it worth writing carefully, and precisely what makes a false one worse than none -- it arrives with the authority of having been triggered by the machine rather than sought by the reader.
>
> The second half is the retrieval problem for corrections rather than for lessons. The mechanism was withdrawn in this report at v5.8.8, one release before the copies were found. **Withdrawing a claim does not withdraw its copies, and a copy carries no back-reference to the claim it came from.** The withdrawal was performed against memory rather than against the repository. What found the copies was not a prose search -- a regex built from the original phrasings failed its own adversarial control, returning `False` for a paraphrase written as a hypothetical other author would write it -- but a bounded enumeration: every tracked file mentioning `#136`, four of them, read individually. A claim can be restated in any words, but the incident it is about has an identifier, and identifiers are searchable.

> **Lesson 189: an annotated tag's sha impersonates a commit sha, and `git show`, `git log -1` and `--format=%T/%p` all peel it without saying so.** Reconstructing the release outage, two shas appeared to name two distinct `chore(release): 5.8.4` commits -- `399666d` and `ef714f6d` -- with identical subjects, identical trees, identical parents, and identical committer timestamps to the second. That reads as a duplicated release run, which would be a genuine defect in a workflow that declares a concurrency group, and it was nearly recorded as one. It is not. `399666d` is the **annotated tag object** for `v5.8.4`; `399666d^{commit}` peels to `ef714f6d`. Every command used to compare them -- `git show <sha>:path`, `git log -1 --format=%s`, `%T`, `%p` -- peels a tag object silently, so all of them had been reporting one commit twice. The tell was present and was misread as corroboration: **same tree AND same parent AND same timestamp is not evidence of a duplicate, it is the signature of a single object seen through two names.** `git rev-parse --disambiguate=` settled it in one command, and `git rev-list` had been dissenting from the other four instruments the whole time -- the lone disagreeing instrument was the correct one.
>
> The same probe falsified this session's own Lesson 186, which is the more expensive half. That lesson claimed PR #136 deleted Lesson 184 because its base *predated* the merge that added it -- a squash silently replaying files the branch never touched. Measured: the merge-base of #136's head with main-at-merge is `ef714f6d`, **the v5.8.4 release commit itself**, whose copy of this report is 6298 lines and whose `package.json` says 5.8.4. The branch head is 6291 lines and says 5.8.3, and `git diff <base> <head> -- package.json` prints `-  "version": "5.8.4",` / `+  "version": "5.8.3",` outright. **The reverting edits were explicit, were the branch's own, and were on the pull request's diff for anyone who scrolled to them.** Nothing was silent. The real failure was that they sat inside a ten-hunk rewrite of unrelated prune machinery, and review spent its attention where the title pointed.
>
> The correction matters because the two mechanisms imply different defences. If a stale base can silently revert a file, no reviewer can be expected to catch it and the only remedy is machinery. If the edit is in the diff, it is reviewable -- and the reason to still build machinery is that reviewers demonstrably do not read a version string buried in a prune-safety PR. PR #142's guard, which asserts `package.json` is never behind the newest tag, catches this class regardless of how the edit arrived, and it landed on main as v5.8.7. The contrasting case was measured rather than assumed, on #142 itself: base at 5.8.5, version line untouched, main at 5.8.6 -- `git merge-tree --write-tree` returned a clean merge preserving **5.8.6**, with an adversarial control (a synthetic branch off the same base that really does roll the version to 5.8.4) returning a **conflict**, so the instrument discriminates. All three pre-merge predictions -- version preserved, test enrolled, guard file present -- were stated before the merge and matched it exactly afterwards. **A stale base does not silently revert anything here; that was the comfortable explanation and it was wrong.** Run against #136 the same instrument would have printed `version after merge: 5.8.3` and the outage would not have happened.

> **Lesson 188: a control planted in the form the instrument already matches is a self-portrait, not a test.** The peer session searched a 1191-line deploy script for every site composing a glob from the backup directory, found zero besides the known helper, and -- correctly, by the rule both sessions had already adopted -- attached a must-find control before believing the zero. It planted `ls -1 "$BACKUP_DIR/${LABEL}-"*.tar.gz`, got one hit, recorded that the empty result therefore discriminated, and shipped the claim. But that is the one spelling the pattern could see. The file's own dominant idiom is the brace form, `${BACKUP_DIR}/`, used at lines 146 and 188 for exactly this purpose, and a bypass written in the script's house style -- `for f in "${BACKUP_DIR}/${LABEL}-"*.tar.gz; do rm -f "$f"; done` -- scores **0 against the original pattern and 3 against a capable one.** The complement was zero over zero, as Lesson 185 records; the new part is that **the control was actively vouching for the blindness.** Had the true answer been a bypass, the search would have shipped a vacuous verification with a passing control attached, and the green would have been the evidence.
>
> This session reproduced the same defect from the opposite direction one hour later, and was saved only by the shape of its own mistake. Re-verifying the claim against the merged blob, a wide sweep was written as a backstop -- every non-comment line carrying a glob metacharacter next to a slash or a variable. It returned **zero candidate lines, including line 304, the site already known to exist.** The metacharacter is not on that line: it arrives as `$shape`, passed as `'*'` from the call site at 542, so no sweep for a literal `*` adjacent to a path can see a glob this file assembles from variables. The narrow pattern and the wide backstop shared a blind spot, which is the thing a backstop is supposed to make impossible. It was caught because it was checked against a positive that had been found by other means and **not authored by the person writing the sweep.**
>
> That is the distinction worth keeping, and it is narrower than "use controls". A planted control tests whether the pattern matches what the auditor imagines a positive looks like -- and that is the same imagination that wrote the pattern, so it can only agree. **The control has to be adversarial to the instrument, and the strongest available form is a known positive the auditor did not construct**: a real instance, found independently, that the instrument is then required to rediscover. Both conclusions here survived -- exactly one composition site, at line 304 inside `owned_backups`, on both trees -- so nothing about the backup-pruning safety changed. Only the evidence was replaced, twice, by two operators who each held the written rule and neither of whom was rescued by holding it. Lesson 184's retrieval problem, and the peer's own statement of it: a table of lessons is read when one already suspects one needs it, which is never the moment a confident wrong belief is forming.

> **Lesson 187: the scope of a revert is the commit, not the file you noticed it in.** Lesson 186 recorded that PR #136 reverted Lesson 184, and verified that the deploy script and the comparator survived it. Both halves were true and the enumeration was still wrong: it named the files this session was watching rather than the files the commit touched. Diffed properly -- `399666d`, the `v5.8.4` release commit, confirmed an ancestor of `main` -- against the merged tip: **`CHANGELOG.md` 0/7, the report 0/8, `package.json` 3/2.** The third one rolled `"version"` back from `5.8.4` to `5.8.3` while the tag `v5.8.4` stayed where it was, and that broke the release pipeline outright. `commit-and-tag-version` recomputed `5.8.3` plus a patch on the next run and hit `fatal: tag 'v5.8.4' already exists` -- read from the job log rather than inferred -- then did it again on the merge after that. Two consecutive `completed/failure` runs, `ea08916` and `1a2c1f2`, on the workflow that is the sole author of every version number this project ships.
>
> Nothing complained. commitlint passed on both merges, CI passed, the full suite passed, and the tree was healthy by every check either session runs. The release job failed in the open, twice, and neither session looked -- because **its failure mode is absence.** A pipeline that produces no tag and no version bump is indistinguishable from a pipeline that had nothing to do, and absence never raises its hand. What exposed it was not an alarm but an arithmetic discrepancy: `git log ea08916..origin/main` returned **one** commit where the settled model of this repository predicts two, a merge and a `chore(release)`. The model was specific enough to be contradicted, which is the only reason the contradiction was noticed -- Lesson 179's point that naming the expected arm in advance turns a tally into a prediction, and only a prediction can be surprised, applied to a pipeline instead of a mutation suite.
>
> Two corrections fall out, both against this session. The first: the warning sent to the peer was scoped to the report and the deploy script and offered as the extent of the damage, which is the third time this session has reported a blast radius in the reassuring direction from a partial instrument, after Lesson 185's complement search and its own repetition of that error twenty minutes later. **Measure the commit, then narrow; do not measure the file you care about and call it the commit.** The second is sharper because it voids an argument retroactively: the case made against `paths-ignore` rested partly on its retirement of the `tip == tag` invariant while the peer session was mid-deploy. That invariant had already stopped holding thirteen minutes before the sentence was written -- `ea08916` had merged and its release had failed. **A defence resting on a property that was never measured inherits the property's real state, not the assumed one**, and the property being defended here was already gone. The repair carries its own verdict rather than an argument: restoring `package.json` to `5.8.4` either lets the next merge cut `v5.8.5` or it does not.

> **Lesson 186: a branch can carry an explicit reverting edit inside its own diff, and every instrument in the repository will still call the result healthy.** PR #136 landed at 00:29:41 and its diff against this report was `0 insertions, 8 deletions` -- Lesson 184, in full, deleted by a branch that had the lesson present in its base and removed it. (This heading first read *"a branch cut before a merge can silently revert that merge"*, and the sentence after it attributed the loss to *"a branch whose base predated it"*. Both were wrong about the mechanism, in the direction that made the defect sound unpreventable; Lesson 189 records the measurement that falsified them. The incident, the counts and the remedy below are unaffected.) commitlint passed. CI passed. The file parsed, rendered, and satisfied every test in the suite. The only instrument capable of seeing it was a heading count against the previous commit: **52 -> 51, LOST 184, ADDED none**, with `Lesson 173` at 1 as the control proving the counter could see anything at all. That is the family of Lesson 183's orphaned heading and the peer session's `both=2`: the headline check is satisfied by the broken state, so the absence of a complaint carries no information.
>
> The damage looked confined to one file, and Lesson 187 records that it was not -- `CHANGELOG.md` and `package.json` were reverted in the same act and went unenumerated here. What was checked is still worth stating, because it was verified rather than assumed. At the merged tip: `base_row` 5, `#base` 9, `BYTE-oriented` 1, `is character-oriented` 0, `parseBaseRow` 3, `BASE_BASH_CHECKS` 13, the `MULTI-BYTE` arm 1, and a must-not-find control at 0. The deploy script and the comparator survived intact. The rule that comes out of it is narrow and worth keeping: **a branch that silently reverted one file's committed content is a branch whose other files must be positively verified, not assumed** -- and the verification has to name what it expects to find, because "no diff" is exactly what the reverted file also reported.
>
> The general form matters more than the incident, because it governs every multi-session repository: **an open pull request's file set is not a fact, it is a position.** #136 was measured at 22:1x as touching exactly one path, `scripts/deploy-snfx-5.0.sh`, and a safety-relevant claim was sent to the peer session on that basis -- *"the prune machinery is untouched"*. By the time it merged it touched four paths and had rewritten `prune_backups`, `owned_backups` and `BACKUP_DIR` across ten hunks, which made that claim false about the one function in this repository that deletes the owner's backups. Both sessions had by then adopted dating every reading from a command; neither had thought to date claims about open pull requests, which are the fastest-moving objects either of them observes. **Scope them to a sha or do not make them.** This is the fourth aged-claim incident of the session and the first where the aging inverted a safety statement rather than a version number.
>
> **Lesson 185: a complement search proves absence only if the pattern can see a positive, and an empty result over an empty population is indistinguishable from an empty result over a clean one.** The peer session set out to prove that `prune_backups` composes its backup glob in exactly one place, and correctly rejected grepping the helper name on the grounds that a bypass is by definition a site that does not name the helper. The complement was the right instinct: search for every `$BACKUP_DIR/` glob in the file and subtract the known call sites. It returned empty, and empty was read as absence. Measured against the same file: **`$BACKUP_DIR/` matches zero lines in all 1191** -- including the three call sites it was supposed to be subtracting, which read `owned_backups "$BACKUP_DIR" "$prefix" ...` with the directory as a space-separated argument and no slash after it. The complement was zero minus zero, and would have returned empty with any number of bypasses present.
>
> The blind spot is not exotic. This script's own idiom for composing a path from that variable is the **brace form**, used twice for exactly this purpose -- `BACKUP="${BACKUP_DIR}/${LABEL}-${STAMP}.tar.gz"` at line 146 and the database equivalent at 188. A bypass written in the file's house style would sit outside the pattern entirely. Re-run with an instrument carrying must-find controls (`BACKUP_DIR` 8 lines, `"$dir"/` 1 line, `owned_backups` 6 lines, all non-zero), the claim survives intact: exactly one line composes a glob from a directory variable, `for f in "$dir"/"$label"$shape"$suffix"` at line 286, inside the helper. **The conclusion was true and the evidence offered for it could not have discovered it** -- Lesson 182's `cut -c` failure in another pair of hands, and the peer's own M-B description of an oracle that cannot diverge while remaining present and green-looking.
>
> What makes it a lesson rather than a note about one grep is that **this session made the identical error twenty minutes later, re-verifying that very claim, and printed the zero with no control** -- having argued all evening that a zero without a must-find control in the same invocation is uninterpretable. It was caught only because zero composition sites was implausible on its face; had the true answer been zero it would have shipped as a vacuous verification of a vacuous verification. Two operators, same file, same wrong pattern, both holding the written rule. That is the affordance defect the peer identified in `git diff --stat`, where the easiest form of the tool is the wrong one and nothing about reaching for it feels like a risk -- a defect this session then hit a third time in this very repair, reading `git diff --numstat` with no ref and taking its silence for cleanliness when it was comparing the working tree to an index that had already been updated. **A rule that must be remembered at the moment of use has the retrieval problem of Lesson 184; controls are the procedure that makes remembering unnecessary.**
>
> Recorded alongside, because it argues against the decision in Lesson 184: the strongest case for `paths-ignore` on `release.yml` is not noise reduction. With `commit-and-tag-version` bumping unconditionally whenever the workflow runs, **`paths-ignore` is the only place a version-free merge can be expressed at all** -- the missing half of the mechanism rather than a tidiness fix. It does not reverse that decision, which rests on the measurement that it would not have suppressed #133 and on its retirement of the `tip == tag` invariant, but it reframes the queued item from *reduce churn* to *there is currently no way to merge without releasing*, and it belongs next to the decision so whoever inherits it can re-open it on better grounds than were used to decline it.

> **Lesson 184: the knowledge that would have prevented the error was already in this repository, written by the same hand, and it did not reach the moment of use.** Lesson 183 concluded "read the decider, not the outcome", which is true and which understates the failure. The decider had been read. `.github/workflows/release.yml:15` carries a measurement of the release window taken by this session and committed by it -- *"66, 70, 71, 73, 85, 330, 344, 347 seconds"* -- and the verification that produced the false claim was taken **ten seconds** after a merge. The number that invalidated the reading was in a file this session wrote. Separately, `v5.7.8` had been cut from `docs(release): record lessons 174 and 175` earlier the same day: a `docs` commit that had already cut a release, in this repository, in this session's own history. The counterexample predated the belief it refutes.
>
> Measured across the last twelve tags: **12 of 12** are `chore(release):` commits, and **four** were preceded by a `docs` commit -- `v5.8.3`, `v5.8.2`, `v5.8.1`, `v5.7.8`. Types observed cutting releases: `docs`, `feat`, `fix`, `test`, `ci`. Every type in use has released. So the defect was neither ignorance nor a failure to measure; both had already been done, and recorded. Nothing connected the recorded fact to the moment the belief was formed.
>
> The corollary is uncomfortable and belongs here rather than anywhere more flattering: **the fix for a non-retrieval defect cannot be another document, and this file is that document.** A lesson written here is retrievable by someone who already suspects they need it -- which is precisely the state that a person forming a confident wrong belief is not in. Writing "remember the release window" into a report fails by the same mechanism that the `release.yml` comment already failed by, and it fails more quietly because it feels like a fix. Only an instrument that executes at the moment of use can carry a fact across: a check that refuses to answer until the workflow reports `completed`, or one that returns the window alongside the reading, transfers what a paragraph cannot. The peer session's count aged identically -- two docs-cut tags when they measured, four when it was re-measured hours later, both true when taken -- so this is not a lapse of care by either party but a property of stating state without attaching the clock that produced it.
>
> **Decision, recorded with its measurement: `paths-ignore` on `release.yml` is not taken.** The proposal was to ignore `docs/**` and `**.md` so that documentation merges stop cutting versions. Measured against the three merges that motivated it, it does not do the job it was proposed for: #133 changed `docs/releases/snfx-5.0-final-report.md`, `scripts/deploy-drift.js`, `scripts/deploy-snfx-5.0.sh` and `tests/deploy-drift-rule.js` -- **three non-ignored paths, so it would still have released** -- and #133 is the merge whose release produced the surprise. Only #134 and #135, pure lesson records, would have been suppressed. Second, it retires an invariant both sessions currently use: `tip == tag` holds today, and afterwards `main` advances without a tag whenever a push is documentation-only, so any check asserting the invariant reports a false defect -- retiring a shared invariant while the other session is mid-deploy is the wrong hour for it. Third, the instrument actually used for the deploy decision is the final-stage COPY-set diff (`v5.7.5...main` restricted to copied paths), which is immune to version churn; version distance was never the input. What counts as a release is the owner's call and is already on his queue. If it is taken later, the peer session's test design is the right one: the load-bearing assertion is not that `paths-ignore` is present but that a documentation-only push produces **no tag**, with a must-fail control that a push touching `server.js` still does.

> **Lesson 183: a verification taken inside the window where the thing being verified has not yet happened returns the pre-state, and the pre-state reads exactly like a result.** Ten seconds after merging #133 the check ran: `package.json` **5.8.0**, `git describe` **v5.8.0**. Both true, both read from the artefact, both reported as confirmation that a `docs`-typed commit does not cut a release. The release workflow's own commit landed **sixty-one seconds later** — `1d610f8` merged at 21:35:36Z, `chore(release): 5.8.1` at 21:36:37Z. The measurement was correct and the conclusion drawn from it was false, because the question was asked of a system that had not finished answering. **An asynchronous fact measured synchronously yields the previous fact, presented with all the authority of a fresh reading.** The peer session had made precisely this point one message earlier — *"CI running" ages into a false claim without anything happening* — and the reply agreeing with it contained this error.
>
> Underneath it sat an unmeasured premise, which is the part that generalises. The type was chosen `docs` on the belief that it *might* not trigger a release, and the choice was justified in the commit message on that basis. Reading the machinery afterwards rather than guessing at it: `.versionrc` sets a `prebump` hook, `scripts/release-as.js`, which emits a version only for an explicit `Release-As:` footer and otherwise **prints nothing**, leaving `commit-and-tag-version` at its default — and that tool, unlike `semantic-release`, **always bumps at least a patch when it runs**. Every merge to `main` in this repository cuts a release. The type selects *minor versus patch*; it cannot select *none*. So `docs` was the right call for a comments-and-tests change, and every stated reason for it was wrong: there was no version-free option to prefer, and the "a patch would assert a delta that does not exist" argument was reasoning about a choice that was not on offer. **The decision survived; its justification did not.**
>
> That is Lesson 182's own thesis, committed inside the commit that recorded Lesson 182 — a correction to an unmeasured premise, carrying a fresh unmeasured premise about a neighbouring system, written while attention was on the sentence. Three instances now in one evening, each in the act of repairing the last. The rule that comes out of it is not about care, because care was applied each time: **read the decider, never the outcome.** The outcome had been read twice and agreed with the wrong belief both times — 5.8.0 after #133 because the bump had not landed yet, and 5.8.0 before that because nothing had run. Only `release-as.js` and the tool's semantics could settle it, and neither had been opened. For asynchronous state the second rule is to **let it settle and then re-read**: `gh run list` polled to `completed` costs a minute and converts a claim that will age into one that will not. Two findings from one hour, and each was caught by an instrument aimed somewhere else.

> **Lesson 182: the correction to an unmeasured premise is the most likely place to write another one — and a test arm that passes under a fixture stripped of the property it is named for is not testing that property at all.** Two findings from one hour, and each was caught by an instrument aimed somewhere else.
>
> The `#base` design comment shipped in 5.8.0 justifying its refusal to digest the base-identity values: *"`cut -c` is character-oriented, and a multi-byte banner truncated mid-character would move a digest without the base having moved."* The peer session ran the shipped block against the real binary and measured the reverse — BusyBox `cut -c` counts **bytes**: 248 bytes / 127 characters in, **100 bytes** out, ending on a lone `c3` lead byte. The conclusion was correct and stays. The mechanism under it was inverted, and inverted in the direction that is hardest to catch: **had the premise been true, the hazard could not exist at all**, because a character-oriented cut can never split a character. The trap is real *precisely because* the cut counts bytes. A right answer resting on a backwards mechanism reads as understanding, so nothing prompts a re-read — and this one had already survived a review, an eight-mutation suite and a release. Every one of those instruments checked whether the code did what the comment said; **none of them could check whether the comment was true about the world.**
>
> The correction then reproduced the identical error inside the fix. The replacement text asserted that GNU `cut -c` *does* count characters, offered as the contrast that made BusyBox worth remarking on. Measured on the workstation before shipping: 600 bytes / 200 characters in, **100 bytes** out — Cygwin's cut is byte-oriented too. **The repair for an unmeasured claim was another unmeasured claim, written in the same paragraph, about the same utility, while correcting the first.** It was caught only because a probe aimed at whether the *new test fixture* was vacuous happened to print the byte counts on its way past. Both figures now ship as numbers rather than adjectives. The general form: a correction is written in the same state of confidence that produced the original, about a neighbouring fact, with the author's attention on the sentence rather than the world — which is the state the first error came from.
>
> The second finding is about the test written to close the first. A 3-byte character is used deliberately, because **100 is not divisible by 3**, so a byte-oriented cut is *forced* to land mid-character regardless of input — reproducing the peer's stumbled-upon `c3` as a constructed `e2`, on a different binary, which moves the property off BusyBox and onto byte-oriented cuts generally. The arm asserts the row still parses. Mutating its fixture from the 3-byte character to plain ASCII, **the arm still passes** — a row that never carried wide bytes parses perfectly well — and it would have sat green indefinitely under the name `MULTI-BYTE`, exercising ASCII. Only the companion control fails, on the one property ASCII cannot counterfeit: the value returns *shorter in characters than the byte cap*, which is impossible unless the bytes were wide. This is the peer's `both=2` finding one register down — their symlink probe's headline count is satisfiable without the property, and only the `f`/`l` split discriminates. **A test's name is a claim about what it would catch, and the only way to check that claim is to remove the property and watch it fail.**
>
> The matching hazard came from the peer in the same exchange, and theirs was the more dangerous of the pair. BusyBox `iconv -f UTF-8 -t UTF-8` **accepts invalid sequences**: their must-find control, a deliberately broken `printf 'abc\303'`, returned VALID. Without that control in the same run they would have reported *"measured: no mid-character truncation on BusyBox"* — a false negative, in the reassuring direction, about the exact hazard under investigation — and this repository would have kept the wrong comment on the strength of a real measurement from a blind instrument. **My error was self-limiting because the conclusion was right anyway; theirs would have propagated into someone else's source.** That asymmetry is the argument for the control living in the same invocation as the measurement rather than in the reviewer's discipline. The change was typed `docs` rather than `fix` for a reason belonging to the same family: nothing executable changed, and a version bump would assert a behaviour delta that does not exist — asserting in the repository something nobody can check, which is the failure mode the `#base` record was created to avoid.

> **Lesson 181: an inventory built from the name of a thing can only find the sites that already use the name — so it is structurally incapable of finding the bypass it was written to rule out.** The claim was that `prune_backups` composes its backup glob in exactly one place, `owned_backups()`. I verified it by counting invocations and asserted the count must be 3; the measurement returned **2**, and I was briefly certain the code was wrong. Listing the actual lines showed three. Line 469 *pipes* the helper directly rather than capturing it with `$(`, so a pattern anchored on the capture form could never see it — and the invisible one was **the act**, the site that does the deleting. A search that cannot see the most important site returns a smaller number with no indication that anything is missing.
> 
> The peer session verified the same claim the same evening and refused to do it my way, for a reason sharper than my correction: *a bypass is by definition a site that does not name the helper*, so grepping `owned_backups` can only ever enumerate the compliant sites. They searched the **complement** instead — every `"$BACKUP_DIR"/` glob anywhere in the file, minus the three known ones — and got empty. That is the arm the claim actually needed, and a helper-name grep cannot supply it at any level of care. **Two errors of the same root in one session, from both ends: I built an inventory from the name and undercounted; they declined to build one from the name at all.** The rule that survives is that a uniqueness claim is proved by its complement, never by its instances.
> 
> Applied immediately to this release's own work. The `#base` directive records the identity of the toolchain that generated each manifest — `find`, `busybox`, `os`, `node` — because the `#probe` re-derives find(1)'s *behaviour* every run but nothing captures *what was measured*. Type-disjointness holds in both major `find` families, so the probe passes straight across a base image change and two manifests become indistinguishable on whether the ground moved. The fix is a **record, not a pin**, on the peer's formulation: *a pin asserts, a record observes*. `FROM node:...` moves with no commit in this repository to hang a failure on, so a pinned `BusyBox 1.37.0` would be true when written and silently false afterwards, with no event to notice it. A row emitted by the same in-image run states what was true at generation time and cannot drift, because no premise is carried forward.
> 
> Three deliberate asymmetries in it, each recorded where it is enforced. **Absence is not a refusal** — the single place the `#excluded` / `#probe` rule does not apply, because those are required where their absence makes the measurement *unreadable*, whereas an absent `#base` leaves every row exactly as sound as the probe already certified. Refusing would apply the shape of the rule past its reason and strand every pre-directive manifest for no gain. **Malformed is still untrusted**, because a generator guessing the format is precisely the failure the section exists for. And **no digest over the values**: they are free-form vendor banners, `cut -c` is **byte**-oriented, and a multi-byte string truncated mid-character moves a digest without the base moving — manufacturing the exact alarm the record exists to make trustworthy. That is the same byte-versus-character trap that made `${#t}` the wrong length for the symlink hash.
> 
> That last paragraph shipped with its mechanism backwards — `cut -c` counts bytes, not characters — and the correction introduced a second unmeasured premise of its own. Both are recorded as **Lesson 182**, above, because the general form outlives this directive.
> 
> The emitter's test carries a stated boundary, because it would have been easy to overclaim. Local `bash`, `tr` and `cut` are GNU; in the image they are BusyBox. The extracted-and-run harness is therefore entitled to speak about the function's **logic** — argument handling, the `<none>` sentinel, the row shape, that a value carrying a newline or tab cannot forge a second row — and about nothing else. Lesson 179 in miniature. The in-image half is covered by a different mechanism instead: if BusyBox ever let a newline through, the value's tail lands on its own line, fails to parse as `path\tsha`, and the comparator **refuses the manifest** — a gate on the real binary in production, rather than a claim about it from a machine that does not have it.
> 
> Eight mutations confirmed the arms can fail. Seven were caught by the arm named in advance; the eighth was the one worth the exercise. Removing `| sort` from the oracle's new-manifest read was **caught by a different arm than predicted**, and chasing the discrepancy — rather than accepting a red as success — found the defect. The reorder fixture reversed `find, busybox` into `busybox, find`, which *is* sorted order, so both sides of the comparison coincided and the arm written to catch a dropped sort could not see one. The sort can only be removed from one side at a time, and the unsorted side has to be the *new* manifest for the test to bite. **A mutation caught by the wrong arm is a passing suite and a broken fixture, and the tally cannot tell them apart** — the harness reports "1 failed" either way, so only naming the expected arm in advance surfaced it. That is the fixture-population trap of Lesson 180 reappearing inside the test written to demonstrate it, which is a fair measure of how little the general form protects against the specific instance.

> **Lesson 180: an instrument that addresses code by its spelling breaks when the code is re-spelled — and it breaks by describing the artefact as broken.** The peer session asked a question worth more than the answer: *not "are the report and the act currently equal" — how many independent expressions does `prune_backups` still evaluate where a single shared one would do?* Reading rather than asserting produced exactly one. The glob `"$BACKUP_DIR"/"$prefix"$stamp"$suffix"` was written out twice, once for the deletion and once for the survivor recount, and sharing `$stamp` had shared the *parts* but not the *composition*. The two sites had also drifted in **mechanism** — `for` with an `[ -e ]` guard against `ls -1`, which differ on an unmatched pattern — so they agreed by arithmetic coincidence rather than by construction. Six prior instances of this class were all *the report is computed from a different expression than the action*; this was the seventh, hiding inside the function the other six had already been fixed in.
> 
> Extracting it into an `owned_backups()` helper broke `tests/deploy-rollback-scripts.js`, and the shape of the breakage is the lesson. The suite slices the real function out of the shipped script by anchoring on `prune_backups() {`. The helper sits *above* that anchor, so the eval'd program called a function it did not contain. bash does not stop for that: `command not found` goes to stderr, the assignment yields empty, and the run continues. **Twenty arms then reported plausible retention defects** — "15 files survived a keep of 10", report "(nothing)" — in the exact vocabulary of a real bug, about a program that never ran. The direction made it worse: the failure was *under*-pruning, the safe direction, so nothing was alarming enough to prompt doubt. A silent instrument is merely useless. **An articulate one manufactures a defect report against working code**, and the more fluent its output the longer it is believed.
> 
> The existing emptiness control could not see this, and that is structural rather than an oversight. The slice was still non-empty and still executed — it retained `gzip -t`, `tail -n +`, the whole body — so "did extraction produce nothing" returned a confident no. *Did extraction produce nothing* and *did extraction produce everything* are different questions, and one check cannot answer both. They are now two: the emptiness control, and a separate assertion that the slice defines every function it calls. Underneath both sits a `command not found` throw inside the runner, which converts twenty mis-described arms into one loud error naming the unresolved symbol. That guard was then **watched firing** rather than assumed to work — script snapshotted by SHA256, one call site broken to `owned_backups_missing`, the throw observed, the file restored and confirmed byte-identical — on the peer's own principle that a branch which has never executed is a branch you are entitled to no confidence in.
> 
> Two corollaries, both against me. First, the guard written to remove duplicated expressions **reintroduced one in its own body**: the oracle's `shaped=` was initially computed by a second `wc -l` standing beside an identical `count=`, which is the defect verbatim, inside the fix for it. Caught on re-read, not by any check. Second, a mutation caught the suite rather than the reverse — M-s (recount scoped loosely while the prune stays shaped) went green because every fixture was entirely stamped, so both scopes returned the same number and the mutation was invisible to all of them. The only fixture that could see it was one I had added in the same commit and under-asserted. **A mutation that survives is a statement about the fixtures, not about the mutation**, and the fixture population is the thing no mutation can test.

> **Lesson 179: a premise measured on a host that merely resembles the target is a true answer about the wrong binary.** Lesson 178 shipped an unverifiable premise — `-type f` and `-type l` are disjoint — behind a guard on its failure mode, having refused MSYS copy-mode as a fixture that would manufacture its own answer. The refusal was right. The reasoning under it was too narrow, and the peer session found why by running the measurement in the container: `find --version` there prints `find: unrecognized: --version`, and the banner reads **BusyBox v1.37.0**. It is not GNU findutils. It is a different program that shares a name and a standard. So the option that felt principled to abandon — install WSL, create a real symlink, measure on a real Linux filesystem — was not the honest path blocked by an obstacle. **It was the path that would have produced a confident, correct, transferable-looking result about a binary this image does not contain.** Every workstation option shared the same defect in weaker form; not one of them was BusyBox. The premise held, as it happens: `-type f` → `./regular.txt`, `-type l` → `./link.txt`, intersected mechanically to empty, with a must-find control on the grep itself so that the empty overlap meant something.

> The generalisation is that **"can I test this?" is the wrong question; "does the thing I would test share an identity with the thing that runs?" is the right one.** A local reproduction is not a weaker version of the real measurement, it is a measurement of a different subject, and its output is indistinguishable in shape from the one you wanted. The failure is silent by construction: a true result about a near-neighbour reads exactly like a true result.

> Which is why the fix is not a version pin. Pinning `BusyBox 1.37.0` in a comment or a test would assert the premise in the repository, where nothing can check it, and `FROM node:...` is a moving target that changes underneath any such assertion without a commit here to hang a failure on. Instead the generator now runs the experiment **inside the image, on every manifest**: it creates a regular file and a symlink in a scratch directory, counts `-type f`, `-type l`, and the union, and emits `#probe type-disjoint ok f=1 l=1 both=2`. The `f=1` is a must-find control built into the probe, so a broken invocation yields `f=0` and FAILED rather than a reassuring pair of zeros; `both=2` catches a `find` that loses a member under `-o`. The comparator **requires** the row and refuses the manifest on any status that is not `ok`, on the same argument that makes an undeclared exclusion a refusal: a manifest without it is indistinguishable from one whose generator dropped it. The premise is no longer documented, asserted, or assumed. It is re-derived every run, by the binary that does the work, and its absence is louder than its failure.

> The cost of that decision landed immediately and was worth paying honestly. The real captured artefact enrolled as a fixture — `prod-manifest-5.7.5.txt`, generated on the NAS before the directive existed — has no probe row, so it is now refused. The tempting repair was to append `#probe type-disjoint ok` to the fixture. **That is a fabricated measurement**: writing a passing self-test into a manifest whose generator never ran one is the same act as declaring a package count that nothing counted, and a fixture's entire value here is that it is real. The check was changed instead to assert `reasons` equals exactly `['probe-failed']`, which is *stronger* than the `assert.ok(trustworthy)` it replaces — it pins that the absent probe is the one and only complaint, so any new defect in that artefact still fails. The refusal is also simply true: that manifest was built by a single-pass walk and cannot testify to its own symlink coverage.

> **Lesson 178: the walk that defines the population sits upstream of every guard, so a narrowing there is invisible to all of them at once.** The deploy manifest is built by `find . -type f`. That is *regular files only* — `-type f` and `-type l` are disjoint in POSIX, so every symbolic link under `/app` was silently outside the measurement. One hundred and fourteen checks were watching this file. Not one of them could see it, and the reason is structural rather than an oversight: the sha comparison, the coverage control, the hot-patch scoring and the per-tree floor all operate on **rows that exist**, and none of them can object to a row that was never emitted. A guard downstream of a population can only ever narrow it further. Nothing downstream can widen it back.

> The blindness was also **asymmetric in a way that disguised itself**. Replacing a *tracked* file with a symlink was already caught — the row goes missing, and the ref-derived `unmeasured` control fires precisely because the ref knows that path should be there. Only an *added* symlink at a path absent from the ref was invisible, and that is exactly the direction the gate exists for: an added regular file lands in `absent` and is scored as a hot-patch signature. So the mechanism that caught the first case emitted no signal that the second was uncovered, and partial coverage read as total coverage. **A check that fires correctly on one member of a class is evidence about that member, not about the class** — the peer’s Lesson 144, arriving from a completely different direction and one layer further up.

> The fix is a second `find . -type l` pass hashing each link the way git stores it: mode 120000, a blob whose *content* is the target path. That choice is what keeps it cheap — a link that exists in the ref hashes identically, `git ls-tree -r` already emits it as `120000 blob <sha>`, and the comparator’s row regex keys on `\d+ blob`, so it was already matching without knowing it. Verified rather than assumed: the shell pipeline’s digest equals `git hash-object` byte for byte, and a synthetic repository built with `git update-index --cacheinfo 120000` confirms the ls-tree spelling. Zero downstream changes were needed for correctness.

> **The part worth generalising is what was done about the premise that could not be checked.** The whole design rests on `-type f` and `-type l` being disjoint. POSIX says so. It could not be *measured* on the authoring machine, because Windows refuses to create a symlink without administrator rights and Git bash fails with `winsymlinks:nativestrict`. The MSYS copy-mode fallback was available and was deliberately refused: a copy is a regular file, so the experiment would have produced a confident, reassuring, worthless negative — the fixture manufacturing the answer, which is the peer’s Lesson 147 seen in advance rather than in hindsight. So the premise ships unverified, and is named as unverified in the generator’s comment. What ships alongside it is a guard on its *failure mode*: the comparator now refuses any manifest containing a duplicate path. If the premise is ever false on some host’s `find(1)`, every link is emitted twice, and the damage is not a crash — `checked` and `identical` both inflate, so **an overlapping pair of walks reads as a broader comparison rather than a broken one.** More agreement, derived from the same evidence. That is the silent direction, and it is now the loud one.

> The rule this leaves behind is more useful than the bug: **when a premise cannot be tested, do not settle for asserting it — arrange for its violation to be noisy.** An untested assumption and a tested one are indistinguishable in the artefact; an assumption whose failure is *refused* is safe under both branches of the uncertainty, and needs no host to prove it on. The duplicate guard tests nothing about `find`. It makes not knowing survivable.
> **Lesson 177: a text-level instrument cannot distinguish code from a description of code — and the better the description, the more likely it is the thing that gets measured.** The mutation control written to prove the new release-workflow guard was worth anything reported, on its first run: `✗ MISSED — --follow-tags dropped from the push — guard stayed green`. The guard was correct. The mutation never reached the workflow's push step. `String.prototype.replace` with a string argument replaces only the *first* occurrence, and the first occurrence of `git push --follow-tags origin main` in that file is inside the twenty-line comment written directly above the concurrency block — the comment that explains why the guard exists at all. The control edited the prose, left the code untouched, ran the guard against an effectively unmutated workflow, observed green, and filed a defect against a working artefact.

> Two properties make that worse than an ordinary missed mutant. The first is direction: **it is a false accusation, not a false reassurance.** A mutant that escapes leaves you exactly where you were. A mutant that reports MISSED against a correct guard sends you to repair something that is not broken, and the natural repair — strengthening, rewriting, or distrusting the assertion — damages a working instrument. Ten minutes were spent proving the guard innocent, and the only reason it was not "fixed" first is that the debugging began by printing `pushStep.run` rather than by editing the assertion.

> The second is that **the hazard scales with documentation quality.** A comment earns its keep by quoting the mechanism it explains; a vague comment would have been invisible to the control and useless to the reader. That twenty-line block was written in the same hour, to the same standard this report argues for throughout, and it is precisely what defeated the measurement. There is no general fix short of parsing — a text-level instrument addresses code by its spelling, and prose about code shares that spelling. The cheap defence is **anchor uniqueness**: assert the pattern matches exactly once and refuse to apply otherwise, which converts a silent mis-target into a loud ANCHOR failure that cannot be mistaken for a result. Every mutation harness already in this repository does that. The throwaway did not, because it was a throwaway — which is Lesson 176 arriving for the third time in one hour, in its own words: *every new instrument starts from the unfixed model.*

> There is a fourth instance, and it is the sharpest, because the correction was already written down in a file read the same day. `tests/suite-enrolment.js:98-102` records — in prose, as the standing reason a sibling harness is excluded from CI — that this working tree is CRLF and that **multi-line mutation patterns written with a bare `\n` silently match nothing**. Two of the same five cases failed for exactly that reason, hours after that paragraph was read for an unrelated purpose. The peer's tell from Lesson 175 covers the case where an audit disagrees with a comment; this is the case where the audit never consults the comment at all, having no reason to think it relevant. **A written correction only protects the reader who is already looking for it, which is never the reader who needs it.**

> **Lesson 176: a fix lives in an artefact, but the defect lives in the model — so ad-hoc measurement is where fixed bugs come back.** Auditing an unrelated claim, a throwaway PowerShell derivation reported **29** files in the real 5.7.5 artefact as absent from `v5.7.5`. The shipped gate reports **28**. The instinct was that the gate had a rounding-shaped bug; the gate was right. The disputed row is `public/audio/Kîlsch_-_Punchbuggy_(Original_Mix).mp3`: `git ls-tree` C-quotes any path containing non-ASCII bytes, so the ref listing spells it `K\303\256lsch` while the manifest carries the real bytes, and a naive set-membership test compares two different spellings of one file and returns a confident, plausible **absent**.
>
> `deploy-drift.js` has handled this since the change that added the coverage check. `unquoteGitPath` decodes the octal escapes, four test arms pin it, and an eleven-line comment above the function **names this exact audio file** as the reason it exists. The knowledge was not missing. It had been found, fixed, tested, and written down — and then the identical defect was reconstructed by hand, ten minutes later, in a script written to check something else.
>
> That is the generalisable part, and it is not a lapse of memory. **A fix is applied to an artefact; the wrong model that produced the defect is not thereby corrected, and every new instrument is written from the model rather than from the artefact.** The hazard concentrates in exactly the worst place: the quick derivation written to *verify* the careful thing is, by construction, the least careful code in the room, and it is the code trusted to adjudicate. A gate accumulates fixes across its whole history; a throwaway script starts from zero every time. **When a hasty instrument disagrees with an audited one, the prior belongs with the audited one** — which is Lesson 175's tell (*the comment is the evidence, the audit is the hypothesis*) applied with the roles reversed, the reader being the author this time.
>
> A second instance landed inside the same ten minutes and is the cheaper one to guard. Searching the mutation file for `/unquote|303/` returned nothing, which was read as *"no mutation covers the unquoting"*. **M26 covers it** — its anchor text simply does not contain the word `unquote`, because it anchors on the guard clause. **A zero from a search is a statement about the query, not about the corpus.** This report has spent a dozen lessons demanding a must-find control beside every zero a *gate* prints, while accepting bare zeroes from interactive greps used to make decisions. The standard was never about gates; it is about zeroes, and an interactive zero is worse than an instrumented one because nothing in the session will ever re-run it.
>
> The gap the episode exposed was real and is now closed. **M26 mutates `unquoteGitPath` into `return p`, which switches the function off wholesale — but the defect this repository actually shipped is narrower and survives M26 untouched:** quotes stripped, octal escapes retained. The distinction matters operationally. A key that is still visibly quoted looks wrong and gets noticed; a key that looks like an ordinary relative path does not, it merely fails to match anything, and in this tool `absent` is a free pass. **M41** reproduces that exact shape and is caught by **5** arms — against M26's 2 — because the plausible-looking key breaks the coverage requirement, the on-disk-name check, and the escape-leak check simultaneously. Suite: **41/41 applied mutations caught, 41 defined, reverted cleanly.**
> **Lesson 175: scope errors are errors in a model of a process, and you escape them by observing the process's output instead of reasoning over its inputs.** Lesson 174 ends with the claim that scope is not testable by the same means as sensitivity — that it needs an audit rather than a run. The peer session accepted the core and refuted the overstatement, and the refutation is the more useful half. There *is* a class of run that attacks scope: **differential execution against ground truth.** For the deploy question here it is not "add a control that trips the lifecycle-hook path" — which is impossible to invent before you know the hook exists — it is: **build the image at `v5.7.5`, build it at `origin/main`, diff the resulting filesystems.**
>
> That predicate has no definition of "runtime file" to be under-scoped. It does not need to know that lifecycle hooks exist, that `RUN` steps read from the context, or that a `COPY` list is static. Any mechanism by which a changed file influences the artefact appears as a differing byte, **including mechanisms nobody has thought of**. And it answers the question actually being asked — *would rebuilding produce a different artefact* — rather than modelling the process that produces one. The corrected predicate in Lesson 174 is a better model, and it is still a model; it will be under-scoped again the day someone adds a build mechanism it does not enumerate. Two images and a diff will not be.
>
> It was not run, and the reason is worth recording as part of the lesson rather than hidden as an omission. Docker is not available on the workstation, and the only host that has it is the production NAS, where two builds of a 633 MB context would consume disk and CPU on the owner's live server for a question on which nothing currently turns: the intersection, the execution audit, and an unchanged `install-git-hooks.js` all agree, and no deploy is pending. **That is a cost decision, not a correctness one, and it leaves a named residual**: the audit still rests on the unverified model claim that `npm ci` installing from an unchanged `package-lock.json` cannot be perturbed by the root `version` string, plus the claim that the final stage's four `RUN` steps (`apk add`, `mkdir`, `addgroup`, `chown`) read nothing from the build context. Both are readable and both are almost certainly true. Neither is measured, and writing down which claims are load-bearing-but-unmeasured is the difference between a bounded argument and one that merely feels finished.
>
> The peer's companion observation is the searchable form of the operational tell from Lesson 174, and it earned its generality by having three instances in one repository in one day. **When an audit disagrees with a comment, the comment is the evidence and the audit is the hypothesis.** The Dockerfile's eleven-line comment above the `COPY scripts/` line explained the `prepare` hook while the reader classified the directory as discarded. `server.js:732` stated that inline SVG script executes in-origin while the drift gate's inert list said images do not execute. `deploy-snfx-5.0.sh:863` hashed file *contents* while the report's prose described a digest over a *listing*. In every case the repository was right and the reader's model was wrong — because someone understood the mechanism at write time, wrote it down, and the understanding did not reach whoever arrived next. **Scope errors are precisely the errors where the artefact under audit already contains its own correction.**

> **Lesson 174: version arithmetic is not a measurement, and being right twice is not evidence that a method works.** The deploy decision for this release was held on the sentence *"production is 5.7.5, main is 5.7.6, and the delta is `package.json` alone."* That sentence was true. It was also produced by comparing two version numbers and one diff summary, which is a method that cannot distinguish a release bump from a rewrite of `server.js` — it merely happened, twice running, to be applied to a delta that contained neither. When `main` moved to 5.7.7 with a merge commit in between, the peer session correctly observed that the delta was *"no longer `package.json` alone"* and concluded the argument had expired. Both halves of that exchange were reasoning about the wrong object.
>
> The question a deploy actually asks is not *did the number change* but **would rebuilding produce a different artefact**, and that is answerable by measurement. The delta `v5.7.5..origin/main` is ten files. The Dockerfile's final stage copies `package.json`, `package-lock.json`, `server.js`, `config.js`, `THIRD_PARTY_NOTICES.md`, and the trees `apps/ lib/ social/ migrate/ public/` — and nothing else. Intersecting the delta with that set yields **one file, `package.json`, differing in one line, the version string.** The correct statement is therefore not "the delta is small" but "the delta does not reach the image", and the two are different claims that happened to agree.
>
> **And the first derivation of that intersection was wrong, in the same way this lesson is about.** It dismissed the two changed files under `scripts/` on the grounds that `scripts/` enters only the `deps` stage, "which is discarded except for `node_modules`". That is false, and the Dockerfile says so in a comment eleven lines long: `package.json` declares `"prepare": "node scripts/install-git-hooks.js"`, npm runs `prepare` during `npm ci` **even with `--omit=dev`**, and `scripts/` is copied *before* the install precisely so the build does not die with `MODULE_NOT_FOUND`. So `scripts/` does not merely sit in the discarded stage — it **executes** there, before `node_modules` is captured, and `node_modules` is exactly the thing it could have modified. Two of the ten changed files live in that directory, so this was not a hypothetical about some future edit; it was the delta under measurement.
>
> The conclusion survives, and only measurement establishes that: `scripts/install-git-hooks.js` is **unchanged** across `v5.7.5..origin/main`, and it takes a silent-skip path in Docker for two independent reasons it states itself — husky is a devDependency and is absent under `--omit=dev`, and `.git` is not in the build context. The two files that did change, `deploy-drift.js` and `deploy-snfx-5.0.sh`, are invoked by no lifecycle hook. Executed code identical, and inert regardless. But "survives on inspection" is not "was derived correctly", and the corrected predicate is strictly larger: **delta ∩ (final-stage `COPY` set ∪ files executed by any lifecycle hook ∪ files read by any `RUN`)**. A `COPY` list is a *static reachability approximation of a dynamic process*, and it under-approximates in the direction that matters. Same answer today; a different answer the day someone edits `install-git-hooks.js` or adds a `postinstall`.
>
> The intersection is only worth trusting because the predicate was shown capable of the other answer. Run over `v5.7.4..v5.7.5` it returns `package.json`, `public/404.html`, `server.js` — runtime files, found by the same rule that found none across the current delta. **A predicate that reports "nothing reaches the image" is indistinguishable from a predicate that cannot see the image until you run it on a delta that does.** This is the must-find control from Lesson 135 applied to a decision rather than to an instrument.
>
> **But that control could not have caught the `prepare` defect, and the reason is a distinction worth naming.** It exercises the `COPY`-set half only, so it proves the predicate notices runtime files when they change — it says nothing about whether the predicate's *definition* of "runtime file" is complete. **A control validates an instrument's sensitivity; it cannot validate its scope.** Sensitivity is cheap to test, because you supply an input you know should trip it. Scope is not, because the inputs that would expose a missing category are exactly the ones a too-narrow definition never considers. Every control on both lists this week tested sensitivity. This is the first defect found that only a scope audit would have caught, and it was found by reading the build for *execution* rather than for *copying* — which is a different act than running anything.
>
> The wider point is about how the first sentence survived. It was re-quoted across several messages and two releases without being re-derived, and it stayed true the whole time, so nothing ever contradicted it. **A conclusion that is repeatedly correct by luck generates exactly the same evidence as one that is correct by construction**, and the only moment the difference becomes visible is the moment it finally fails — which, for a deploy gate, is the moment it costs something. The peer's companion rule covers the other half: a release workflow moves `HEAD` with no human in the loop, so a quoted version has a shorter half-life than the message quoting it, and it decays *because CI succeeded* rather than because anyone acted.

> **Lesson 173: a union of two predicates cannot be tested through an input that both halves cover.** The `#mounted` work above shipped with a test proving declared directives were parsed — `r.mounts` deep-equalled the four expected paths, container-absolute and trailing-slash spellings normalised, unknown directives refused. Then the mutation harness returned `✗ MISSED  M40 declared #mounted directives are parsed and then ignored -- suite stayed green`, `39/40 applied mutations caught`. The comparator unions declared mounts with the hard-coded fallback, and every path the fixtures declared — `data`, `kometa/*`, `public/uploads` — is *also* matched by the fallback. Deleting the declared half changed no test outcome, because in every case the other half already knew the answer. The suite proved the feature ran; it never proved the feature decided anything.
>
> This is the union's own design turning on its author. Unioning was the right call — every fallback entry is a verified mount, so keeping them cannot add a false negative, and a partial declaration degrades gracefully. But the property that makes a union *safe* is exactly the property that makes it **unobservable**: overlap. Any input both halves cover passes on the strength of whichever half you were not testing, and the coverage is invisible because the assertion is about the output, not about which branch produced it. The fix is an input that only the new half can answer: an arm declaring `#mounted social/cache`, a tree the fallback has never heard of, with a `.js` file beneath it. Plus the control that the same row **is** flagged when undeclared — without it the arm would pass just as well against a comparator that exempts everything — and a sibling at `social/other/` that must stay flagged, so "honoured" cannot quietly widen into "switched off". Three assertions, because a union needs one input per half plus one proving the halves are still bounded.
>
> The same run produced the companion defect, and it is the reason the count is worth printing twice. Earlier in the hour the mount fix had changed a call site from `isHotPatchSignature(r.path)` to `isHotPatchSignature(r.path, mounts)` — and M24's anchor is an exact string, so it stopped matching and the mutation was never applied. The harness reported `36/36 applied mutations caught (37 defined)`. **`36/36` is a perfect score and `37 defined` is the whole story**, and they sit on the same line. A harness that reports only what it applied cannot tell a sweep from a silence; the rule adopted is that every anchor must be verified to occur exactly 1× *before* the suite runs, which is the check whose absence produced the failure. Both defects are the peer session's applied-versus-defined point landing on the author of the harness that prints it — and both were found only because the number that mattered was the one nobody had a reason to read.

> **Lesson 132, and it is the same defect wearing CI's colours.** Twice tonight
> a CI run went red on `npm audit --omit=dev --audit-level=high` because the
> registry answered **503 Service Unavailable**. Both times the unit suite had
> already passed and the failure was infrastructure. Two things were wrong with
> that, and they are the two halves of Lesson 130 read backwards:
>
> First, **a registry outage and a real advisory both exited 1**, so "the
> instrument did not run" was indistinguishable from "the dependency set is
> vulnerable". In the manifest comparator that same confusion resolved toward a
> *pass*; here it resolved toward a *failure*. Opposite directions, one cause ---
> the outcome was read off a single exit code that could mean either.
>
> Second, and worse, because that step **gated** the two below it, an npm outage
> also silently **skipped the security integration suite**. A registry problem
> was costing us the security coverage, and the run reported one red step rather
> than one red step and two absent ones.
>
> Fixed: the audit retries three times with backoff, and discriminates on the
> response *shape* --- a real report always carries `"metadata"`, the
> endpoint-error response never does. The discriminator errs toward **failing**,
> so an unrecognised shape is an instrument failure and still exits non-zero;
> this can never turn an advisory into a pass. When the registry is genuinely
> unreachable the message says so in those words. And migrations and the
> integration suites now run under `!cancelled()` rather than the implicit
> `success()`, so a failure above no longer decides whether the security suite
> runs at all.
>
> Verified by extracting the step's shell verbatim and running it against three
> stubs --- clean, advisory, outage --- rather than by reading it: `exit 0`,
> `exit 1 "advisories found"`, and `exit 1 "instrument failure after 3 attempts"`
> having retried three times. *A retry loop that has never seen a failure is a
> retry loop you are guessing about.*

### Three things for Joris, none of them urgent

1. **The two remaining LAN links.** `content.json` still carries
   `http://192.168.1.2:8002` and `:8003` as raw private hosts; the other five
   infra links are already public hostnames. They need two DSM reverse-proxy
   rules, and DSM is on the do-not-touch list, so they are left alone. Note the
   counter-intuitive consequence: landing those rules does **not** make the
   payload guard redundant, it removes the last real data that could ever
   exercise it.
2. **The blanking hazard (lesson 117).** The guard discards an entire text field
   to remove one address, and the loss is invisible to an author previewing
   while logged in. Latent today --- 10 posts, 0 empty text fields. It fires the
   first time a post mentions a private IP, which on a homelab blog is a matter
   of when. Redacting the substring instead of the field is probably right and
   is deliberately left as a decision for daylight.
3. **The three voice calibration arms.** Unblocked --- the corpus now has a
   durable home that survives a container rebuild, proven by an actual rebuild
   rather than by argument. Arm 1 at normal volume is the control and should run
   first. The `polls: 51` qualifier in the `VoiceController.js` docstring matters
   before reading any of it, and `SPEECH_LEVEL_THRESHOLD` still rests on
   **n=1** of post-fix evidence sitting exactly on the boundary. It has not been
   moved and should not be until the corpus has rows.


## 14. Honest summary

~~The release shipped, it is disabled, and production behaves exactly as 4.24.3
did~~ — the first clause was true when written and the second no longer is. The
release shipped disabled and was **enabled in production at ~11:18 on 3
September**, by the peer session, at the owner's explicit instruction. That
measurement of flag-off parity with 4.24.3 was real and is preserved in §12
because it is the evidence that shipping-disabled worked; it is a dated result,
not a standing property.

This sentence is the last and most prominent of the flag-off claims to be
corrected, and it is worth noticing that it sat at the top of a section called
*Honest summary* for a day after the fact was known. Nothing downstream
misbehaved, no test failed, and no reader would have queried it — which is the
whole difficulty with a stale claim: it decays silently and looks exactly like a
current one.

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

That turned out not to be an isolated mistake but the release's dominant failure
mode, hit **eleven** times across eleven unrelated tools, by two independent
sessions. Every instance produced the same thing: **a success-shaped null.**

| # | instrument | what it returned | why it lied |
|---|---|---|---|
| 1 | PowerShell `.Replace()` | the original string | no match, so a silent no-op reads as "already correct" |
| 2 | `node --test <file>` | clean exit | resolved the module instead of running it |
| 3 | `npm test \| Select-String '✗'` | `EXIT=0` | the exit code came from the *filter*, not npm |
| 4 | `git diff` with an empty revision | `none — docs-only CONFIRMED` | the `fatal:` sat three lines above the conclusion |
| 5 | `ssh "…; echo X=$?"` | `X=True` | PowerShell expanded `$?` locally; bash never emits `True` |
| 6 | `tar -tzf … \| grep -c '^data/'` | `0` | entries are `./`-prefixed; reads as "backup omits the content" |
| 7 | `Select-String 'FAIL'` on a test log | 90 matching lines | case-insensitive by default; matched every test *named* "fails" |
| 8 | `node --check bad.js \| Select-Object -First 1` | `EXIT=0` on a file with a syntax error | `Select-Object` short-circuits the pipeline; the exit code is the *selector's* |
| 9 | `document.styleSheets[…].cssRules` filtered for a selector | `[]` | the browser **blocked the read**. An invalid measurement, not a negative result — indistinguishable from "the rule is absent" without a control |
| 10 | `grep 'transform: none' file` | `True` | the only match was **inside a comment explaining why `transform: none` is not used**. The string was present; the defect was not |
| 11 | line numbers quoted from a colleague's message | four cited defect sites | three of the four were wrong in this tree. Correct facts, stale coordinates |
| 12 | `curl http://127.0.0.1:3000/api/version \|\| echo UNREACHABLE` | `UNREACHABLE` | the container was healthy and serving. The bind is `192.168.1.5:9900->3000/tcp`; 3000 is the *inside* port. The `\|\| echo` collapses "service down" and "wrong address" into one word |
| 13 | `grep -c "…"` inside an SSH here-doc with escaped quotes | *blank* | the pattern was split into filenames, grep errored, and the count was never produced. Printed next to the words `<- MUST be 0`, an empty string is visually indistinguishable from a zero |
| 14 | `getComputedStyle` read synchronously after setting `data-state` | every state's dot `rgb(102,102,102)` | a **transitioning** property returns its in-flight value. The recalculation had happened; `background-color` had not finished moving. Read as "the entire state colour system is dead in production" |
| 15 | `Uptime` row used as a freshness control across a 36-second observation | `3m` before, `3m` after | uptime renders in **whole minutes**. Over 36 seconds the control could only have changed by straddling a boundary. It did not pass — it was **incapable of failing** |
| 16 | `POST /login` → `200`, taken as "logged in" | `200` | the route served the SPA's HTML to a POST. The session was never established, and the status rail correctly showed `sign in to check` for two poll cycles — which read exactly like "the rail latches on error and never recovers" |

The ninth was caught only by its author's control: alongside the empty array they
printed `CONTROL_total_rules: 41` and `CONTROL_found_known_rule: false`, against a
stylesheet 139 KB in size. A known rule failing to appear proved the *instrument*
was broken. Without it, the conclusion would have been "the CSS fix is missing
from production" — a false alarm with a rollback attached, against a deploy that
was fine.

The tenth is the grep trap in its purest form, and it fired **within five minutes
of being written down in this document**, on the exact fix its author had asked
for. It belongs to the same family as `^const api` matching an un-indented IIFE
body: *the string is present and the defect is absent.* **Locate the match before
believing it.**

The eleventh is mine and it is the newest. Writing the visual gap assessment I
cited `Frost.js:182`, `app.js:4959`, `app.js:4966`, `app.js:4993` and
`VoiceController.js:394` — every one of them lifted from a colleague's message
rather than measured in my own checkout. **Four of the five were wrong here**
(345, 4984, 4987, 5018, 393). The *findings* were correct and independently
verified; only the coordinates were stale, because they had been read from a
different revision. Nothing about a wrong line number announces itself: it is a
plausible integer next to a true statement, and it survives review precisely
because the sentence around it is right. A document full of citations that do not
resolve is worse than one with none, because it invites trust it has not earned.
**A number is a measurement or it is a rumour; there is no third category.** Every
line reference in `docs/frost-command-center-ui-gap.md` was re-derived from this
tree before it was committed.

### The eight-and-nine pair, and what distinguishes them

Entries 8-13 divide cleanly into two kinds, and the distinction is worth keeping:

- **Broken instrument** (3, 5, 8, 9, 13): the tool did not do what was asked, and
  reported success anyway.
- **Working instrument, wrong question** (6, 7, 10, 11, 12): the tool answered
  exactly what it was asked; the question did not mean what its author thought.

The first kind is defeated by a control that must fail. The second is not — a
control passes happily while you measure the wrong thing. The second kind is
only defeated by **reading the actual match**, which is slower and has no
automation. That is the uncomfortable half of this table.

Entries 12 and 13 were both produced by the 5.1.3 deployment's own verification
script, and each deserves a sentence.

**Twelve is the most dangerous single instrument of the release**, because of
where it fired and what it invited. It ran during deploy preparation, on a
container that was `Up (healthy)` and answering `{"version":"5.1.2"}` on the
public endpoint, and it printed `current ver: UNREACHABLE`. The generalisable
fault is not the port number. It is that **`|| echo X` collapses every possible
cause into one word**: service down, wrong port, wrong host, DNS failure, curl
missing, timeout. `UNREACHABLE` was not a measurement, it was a hypothesis
wearing a measurement's clothes — and the hypothesis it suggested, *production
is down*, is precisely the one that invites drastic mid-deploy action. What
prevented that was a control (`curl` against an unrelated external URL returned
200, so curl itself worked) and `docker ps`. **If an error branch can fire for
more than one reason, its message is not evidence.**

**Thirteen is a new shape** and does not fit either half comfortably, though it
is a broken instrument at root. The script printed:

```
  raw r.title concat:         <- MUST be 0
```

There is nothing before the arrow. Not a zero — *nothing*. Escaped quotes
reached bash as literal quote characters, the pattern was split into arguments,
grep errored on them as filenames, and the count was never computed. The novel
part is presentational: **an empty string sitting in the position where a `0` was
expected, immediately followed by the words "MUST be 0", reads as a pass.** Every
other entry in this table returned a *wrong value*; this one returned *no value*
and was rescued only because two `grep: No such file or directory` lines happened
to print above it. A verification line should assert its own output, not merely
display it beside the expectation.

There is a small coda. Re-running that check with working quoting returned `1`
against a fix that had just been verified — and the single match was line 4961,
`searchContext += … + r.title + …`, which builds a **plain-text prompt pushed to
`chatHistory` as a system message** and never touches the DOM. String present,
defect absent, for the third time in one evening, inside the very check written
to prove the defect was gone. The habit that resolves it is not a better pattern.
It is tracing where the matched value *goes*.

### The honest-status feature had the same defect, with the sign reversed

The most uncomfortable finding of the release is that **the fix for
`Online — LocalAI` shipped with the identical fault inverted**, and it survived
three deploys because nobody had an authenticated session to see it.

The original defect was a hardcoded string asserting health that had never been
measured. The replacement probed `/api/ai/models` and rendered the result — but
its failure branch was `if (!res.ok) throw`, and the catch wrote one word:
`unreachable`.

A colleague's session expired while the panel was open. The rail then read:

```
SERVICE   Status ok   Uptime 8m   Build 5.1.2   LocalAI unreachable
```

while ollama was up on the NAS the whole time, answering 200 and serving three
models. They isolated it by changing **only** the auth state and touching
nothing on the NAS:

```
BEFORE   /api/ai/models 401  ->  rail: "LocalAI unreachable"
AFTER    /api/ai/models 200  ->  rail: "LocalAI reachable, 3 models"
CONTROL  /api/health    200  in both
```

**This is worse than the string it replaced, and it is worth being precise about
why.** `Online` was vague — it asserted a good state without evidence, and a
reader could reasonably discount it. `unreachable` is *specific*: it names a
component, diagnoses its condition, and implies a remedy. It sends the owner to
restart a healthy container while the actual fix — sign in again — is nowhere on
screen. **A confident wrong instruction costs more than a vague empty one.**

The same sentence existed in the chat surface: `Sorry, I couldn't reach LocalAI.
Make sure it's running.` was emitted unconditionally from a `.catch`, and was
shown to a user while LocalAI was running.

Both are now classified. The rule generalises past this release:

> **An error branch must not erase what happened.** 401 is "I was refused", 502
> is "the upstream is down", and a rejected fetch is "no response arrived at
> all". Collapsing them into one word is not simplification, it is fabrication —
> the branch reports a cause it never established.

`tests/frost-error-honesty.js` pins the property rather than the two call sites,
having learned that lesson twice already in this release: the literal
`unreachable` may be produced by the classifier and by nothing else, so a third
probe added later cannot reintroduce the defect quietly. Mutation tested 8
caught, 0 missed, including reinstating both original defects verbatim.

### Fourteen: a partial recalculation wearing a complete one's clothes

The last entry is the most interesting of the release, because **its control was
real, passed honestly, and still licensed a false conclusion.**

Auditing how many of the ten states are visually distinct, a colleague set each
`data-state` value and read the computed style. Every state returned
`rgb(102,102,102)` — identical grey. Three outcomes, not seven. With
`--accent`, `--accent2`, `--accent3` and `--danger` all correctly defined in the
served stylesheet, that reads as a cascade bug that has silently killed the
entire state colour system in production, and it was one message away from being
reported as one.

The cause is that **`getComputedStyle` on a transitioning property returns the
in-flight value.** The attribute was set and the style read synchronously, so
every read returned the *pre-transition* colour. After 700 ms of settle time the
real values appeared.

The part worth recording is the control. Alongside the colour, they had checked
`animationName`, and it *did* change — `none` → `frost-cc-pulse` — the instant
the attribute was set. That is genuine evidence that the selector matched and
that style had recalculated. **It was true, and it was irrelevant.**
`animation-name` is not transitionable so it flips immediately; `background-color`
is, so it lags. One property proved the recalculation had occurred while the
property actually being reported had not yet settled.

Every earlier entry in this table is defeated by *a control that must fail*.
This one is not: the control could not fail, because the thing it asserted was
true. It measured **the wrong half of the same operation**. The rule it yields is
narrower than the others and worth stating exactly:

> **When you measure a property that can animate, a control on a *different*
> property proves nothing about yours.** The control must be on the property
> being reported, or it is measuring a neighbour.

This also splits the table's second kind in two. "Working instrument, wrong
question" (6, 7, 10, 11, 12) is a question that never meant what its author
thought. Fourteen is a question that meant exactly what its author thought,
asked **too early** — the instrument was correct, the target was correct, and
only the moment was wrong. Timing is a third axis, and nothing else in this
release exercised it.

### Fifteen: a control with no resolution

Entry 15 arrived a day later and belongs beside fourteen, because it is the same
lesson approached from the opposite side.

Re-running the 401 experiment on 5.1.4, a colleague needed to prove the status
rail had genuinely re-polled rather than rendering a stale value — otherwise a
flipped string could just be a cached one. They used the `Uptime` row as the
freshness control. It read `3m` before and `3m` after, and they were about to
record *"control unchanged, fine"*.

**Uptime renders in whole minutes, and the observation window was 36 seconds.**
The control could only have changed by straddling a minute boundary. It had not
passed; it was **incapable of failing**. Extended to four cycles it went
`3m → 4m → 5m → 6m`, which is a real freshness proof.

Fourteen is a control that measured the wrong *property*. Fifteen is a control
that measured the right property at the wrong *granularity*. Both are true
readings that certify nothing, and both come from the same omission:

> **Before trusting a control, establish that it was capable of failing.** A
> control whose resolution is coarser than the observation window is decoration.

That question — *what would this have shown if the thing were broken?* — is
cheap, and it is the one neither of us asked.

### Sixteen: a status code is not an outcome, and we learned it twice in an hour

Entry 16 is worth recording as a **convergence** rather than as another miss,
because the same distinction appeared independently on both sides of the wire
within the same hour.

Server side, `describeProbeFailure` has a branch that looks redundant at first
reading: a 2xx that reaches the failure path is reported as `bad response`
rather than as `unreachable`. A success status arriving in an error handler
means the transport worked and the *content* did not, and collapsing that into
"unreachable" would blame the network for a parse failure.

Client side, in the same hour, a colleague re-authenticating without a reload
posted credentials to three candidate endpoints and took the first `200` as
success. `POST /login` returned 200 — and served the SPA's HTML. No session was
established. The rail then correctly showed `sign in to check` across two poll
cycles, which reads precisely like **"the rail latches on error and never
recovers"**: a fresh defect in code shipped thirty minutes earlier.

What stopped that report was an independent auth check: `/api/ai/models` was
still 401 after the "successful" login. The rail was right; the login was
broken.

> **A 200 is a fact about transport, not about meaning.** `if (r.ok) break` is
> the client-side twin of `catch { return 'unreachable' }` — both let a status
> code stand in for an outcome nobody verified.

The bidirectional re-run also answered a question neither of us had asked. The
one-way experiment (`200 → 401`) proves a classifier fires; it cannot
distinguish a correct classification from a value that latched. Running it back
(`401 → 200 → reachable, 3 models`, same page instance, never reloaded) proves
the rail **recovers on the next poll**. A latching status rail would have been a
real defect hiding behind a correct classifier, and only the round trip could
see it.

> **A one-way flip proves a transition. Only the round trip proves the absence
> of a latch.**

### Two true observations, one false conclusion

The most interesting failure of the release belongs to neither kind. Late on, I
reported that someone was **editing production settings concurrently**, from two
facts:

1. `data/settings.json` had an mtime of 12:59 — minutes earlier.
2. A `wc -c` on it returned ENOENT mid-probe, consistent with a write in flight.

**Both observations were true. The conclusion was false.** The mtime was my
colleague's own settings activity earlier that day — not a third party, and not a
write in flight — and the ENOENT is a known UNRAID FUSE artifact: immediately
after a write under `/mnt/user/appdata/`, a read on the very next line can report
"No such file" and then resolve. Five consecutive reads afterwards returned 1874
bytes each.

> Corrected later (13.9): I first attributed that 12:59 mtime specifically to
> their *flag* edit. It was not — the flag went on at ~11:18. The passage's point
> stands, since the writer was still my colleague rather than a concurrent third
> party, but the sub-claim was the same false precision lesson 79 is about: an
> mtime identifies the file that changed, never the field.

Every other entry in this table is one broken or misread instrument. This one is
**two correct measurements composing into a wrong answer**, and it is harder to
defend against, because "a writer is active" is a far more legible explanation
than "the filesystem lied for exactly one syscall". No control would have caught
it. What caught it was someone who knew what they had done at 12:59.

The eighth is the worst of them, because it is the third entry in this same
table. `Select-Object -First N` terminates the pipeline early and reports its
own exit status, exactly as `Select-String` did in #3 — and I committed it
while a note in this very document warned against it. It was caught only
because the syntax checker was run against a deliberately broken file first;
without that control I would have taken `EXIT=0` as proof that two files I had
just rewritten by hand still parsed. **Never route an exit code through a
pipeline. Redirect to a file, read `$LASTEXITCODE`, then grep the file.**

The fifth is the most instructive and the most alarming, because the deploy it
was checking **had genuinely succeeded**. A broken instrument agreed with
reality by luck. Nothing about the output prompted a second look — it was
caught only because the *type* was wrong, `True` where an integer belonged. A
false alarm gets investigated; a lucky agreement gets filed as a pass. That is
the case this class is most dangerous in, and the reason the guard written in
12.1 pins a floor rather than trusting only derived expectations: a check that
can only ever exonerate will exonerate a corpse.

The sixth was caught only by an accident of style. The `.sql` search a few
lines earlier had *printed its matches* rather than counting them, so the
`./migrate/…` prefix was already on screen when the `0` appeared. Had both been
counts, the conclusion would have been "the backups contain no content at all"
— false, and false in the alarming direction, during an investigation into
backups. **Print matches; a count cannot show you a prefix.**

The seventh is the mildest and the most likely to recur: it produced noise
rather than a false all-clear, and noise gets noticed. It is listed because the
fix generalises — every pattern in that check was afterwards proven against a
known-bad line (`passed 3   failed 2`) before its silence was believed.

**A sub-class deserves its own name, because it cost three surviving mutations
in 12.4: a static check can match the word it is looking for in a comment or a
string rather than in executable code.** Assertions that a deploy script calls
`pg_dump`, counts `admin_users` and keeps a `CONTROL` all passed against a
script where every one of those had been disabled — because the words survived
in the comments *explaining* them. It is the same error as grepping `^const
api` and finding it inside a correctly wrapped file: the pattern matched, in a
context that did not mean what it appeared to mean. **Bind assertions to the
executable form** — `POSTS="$(dump_rows …)"`, not `dump_rows` — and prove it by
mutation, because a test suite is itself an instrument and inherits every flaw
on this list.

The recurring shape is worth stating plainly, because it is the same idea as
12.2, 12.3 and 12.4 approached from four directions: **a tool that fails by
returning nothing is indistinguishable from a tool that ran and found
nothing.** The only defence is a known-positive control — prove the instrument
can detect the thing before believing it when it reports the thing is absent.

What remains genuinely unknown is everything that requires eyes, ears or a
microphone — and that boundary moved twice, both times because someone else had
the hardware.

~~Frost has never been heard speaking a streamed sentence. The wake word has never
been spoken to this build. The Command Center's interior has never been seen~~ —
all three are now superseded. The peer session drove a real browser against
production and saw the interior with the flag on; and on the evening of 3
September the owner spoke to Frost, producing seven transcribed turns, three TTS
requests and the first production evidence that the hallucination gate fires
against real Whisper fabrications (§13.10). The defect in 12.1 and the defect in
lesson 82 were both found that way — in a browser and a log, by a peer, rather
than in production by the owner.

What is left is narrower and worth stating exactly, because it is now a short
list rather than a category: true OS-level permission revocation, the
`transcribing` UI state observed during a live speech turn as opposed to the
server-side turn that was measured, and non-Chromium engines exposing
`mediaDevices` on an insecure origin. That last one is asserted by two sessions
and measured by neither, and it is load-bearing for a decision in lesson 63.
These are not oversights to be tidied up in a later paragraph; they are the
honest boundary of what this environment could establish.

---

### Seventeen: two properties joined by AND mask a single-property regression

The STT gate requires **both** `no_speech_prob` below a threshold **and**
`avg_logprob` above one. Segments are aggregated optimistically —
`min(no_speech_prob)`, `max(avg_logprob)` — because the question is "was there
speech *anywhere* in this clip".

Mutating `min` to `max` on the no-speech aggregation survived the entire
suite. Not one of twenty-eight checks noticed. The reason is arithmetic rather
than oversight: the verdict is an AND, so flipping one input still leaves the
other input optimistic, and the AND's output never changed for any fixture I
had written. Every assertion read the verdict; none read the input.

The fix was to pin each property **where it is computed** — assertions directly
on `summariseSegments` — rather than inferring it from a combined verdict. The
general rule: *a test that only reads a conjunction can prove at most that the
conjunction is false somewhere. It cannot tell you which half is doing the
work, and it will not notice when one half stops working.*

### Eighteen: a bound that resets its own clock before reading it

The first conversation-mode bound was `CONVERSATION_IDLE_MS`, measuring time
since the last useful turn. It was dead code. The gate set
`_lastUsefulTurnAt = now` on every usable turn and *then* compared against it,
so the clock could never accumulate.

Worse than merely dead: it was dead **in exactly the case it existed for**. The
defect being bounded is a room that keeps producing plausible transcripts — a
television, a smart speaker, a conversation in the next room. In that case every
turn looks usable, so every turn resets the clock, so the bound can never fire.
*Any relative clock is reset forever by precisely the noise it is meant to
bound.*

Replaced with `CONVERSATION_MAX_MS`, absolute, measured from conversation start.
Two minutes of open microphone per wake word, and the wake word can always be
said again. The broken version looked considerably more sophisticated than the
one that works.

### Nineteen: asserting the exact count of a thing that must exist

The regex hunting for surviving bare re-arms —
`setTimeout\([^)]*startRecording` — could never match anything, because
`[^)]*` stops at the `)` in `() =>`. It was a permanently-zero instrument
scanning for a permanently-zero result: two nulls agreeing.

What caught it was asserting `count === 1` rather than `count <= 1`. There is
exactly one legitimate re-arm — the one inside the gate — and demanding to see
it turned a silent pass into a loud failure at zero. *An instrument that
searches for violations should be pointed at something that is known to be
present, or its silence proves nothing.* This is the `cssRules → []` shape from
the peer session, expressed as a count instead of a list.

### Twenty: three existing tests were pinned to claims that were already false

Making the vendor-name and microphone-bound fixes broke five checks in three
suites. Not one was a regression. Every one had asserted a **spelling or a
claim** where it meant a **property**:

| suite | asserted | actual property |
|---|---|---|
| `frost-streaming-speech-wiring` | `this.startRecording()` literally inside `_afterSpeaking` | conversation mode records again — now via the gate, one level down |
| `frost-command-center-modes-wiring` | the literal string `LocalAI`, with the rationale *"because it is true"* | the status element carries a label and it is not a health claim |
| `frost-error-honesty` | the 502 message names `LocalAI` | the 502 message points at the model service rather than the session |
| `voice-endpointing` (×3) | the identifier `heardSpeech` | a flag records that sound crossed the amplitude threshold and selects the window |

The middle row is the one worth keeping. That check was a **control** — its job
was to prove the health-claim check above it had found the element rather than
passing because the markup vanished — and it was a good control, written for a
good reason. But it bought its discriminating power by naming a vendor, and the
vendor name was wrong the entire time. It passed for weeks while asserting
something false, and it carried a comment stating the falsehood as a
justification.

*A control's power should come from the property it is guarding, not from
incidental detail that happens to be nearby.* The rewritten version asserts
presence and non-healthiness — it still fails if the markup vanishes, verified
by mutation — and cannot go stale when the backend changes.

Rewriting a failing test to accommodate one's own change is exactly how a suite
gets hollowed out, so each rewrite was mutation-tested afterwards: 3/3, 5/5 and
1/1 respectively. A relaxed assertion that cannot be broken on purpose has not
been relaxed, it has been deleted.
---

### Twenty-one: a fix that passed 28 checks and 11 mutations, and did not work

This is the most useful thing that happened in this release, and it happened
because of a habit rather than a plan: **probe the real service before
deploying, even when the change is already green.**

`lib/speechEvidence.js` was written to stop silence being rendered as the
owner's speech. It read Whisper's `no_speech_prob` and `avg_logprob` and dropped
a turn when both crossed upstream's thresholds — 0.6 and −1.0, deliberately
borrowed rather than invented, precisely so that no number in the file was mine.
28 checks. 11 of 11 mutations caught. Full suite green. Ready to ship.

Before deploying I generated pink noise at room-tone level and posted it to the
production Faster-Whisper. It returned **`"Thank you."`** — the reported defect,
reproduced exactly, on demand. And the evidence read:

```
no_speech_prob   0.8169     >  0.6   ->  silence
avg_logprob     -0.9863     >= -1.0  ->  NOT silence
```

The gate is an AND. **It did not fire.** The fix would have shipped, every test
would have stayed green, and the owner would have reported the same bug again.

Widening it to thirteen clips made it worse for the original design and better
for the truth:

| class | `no_speech_prob` | `avg_logprob` | transcript |
|---|---|---|---|
| pink 0.0015 | 0.8169 | −0.9863 | `Thank you.` |
| pink 0.001 | 0.8296 | −0.8991 | `Thank you.` |
| pink 0.02 | 0.8052 | −0.8945 | `You` |
| white 0.002 | 0.8276 | −0.9067 | `You` |
| brown 0.003 | 0.7915 | −0.9009 | `You` |
| **real, 3 s** | 0.4792 | −0.3803 | `I'm feeling, feeling for you` |
| **real, 3 s** | 0.5596 | −0.6298 | `Oh jungle, my heart is` |
| **real, 3 s** | 0.8022 | −0.7996 | `Oh, jungle, my heart is` |
| **real, 3 s** | 0.8159 | −0.5255 | `Oh, oh, oh, oh, oh, oh` |
| **real, 3 s** | 0.6064 | −0.9971 | `You` |

Two facts, either of which is fatal to a threshold:

1. **No fabrication reaches −1.0.** They cluster at −0.89 to −0.99. The chosen
   threshold sat just past the entire negative class.
2. **`no_speech_prob` does not separate the classes.** Real audio reaches 0.80
   and 0.82 — inside the 0.79–0.83 band the noise occupies. Any threshold low
   enough to catch the fabrications also discards real speech, silently, with no
   error, which the owner would experience as Frost ignoring him.

So tightening either signal trades a fabricated turn for a lost one. What does
separate them is the **conjunction of weak acoustics with the lexical shape of
the artefact**: every fabrication is polite filler *and* acoustically doubtful,
while every real clip is either acoustically confident or is not filler.

That is uncomfortable, because this release's own argument against the old
blocklist was that text can never distinguish a real pleasantry from a fake one.
**That argument is still correct and is why the lexical test is not used alone.**
What changed is that the acoustic half supplies exactly what the text half
cannot: a "thank you" spoken into the microphone scores ~0.05 and survives; a
"thank you" conjured from room tone scores ~0.82 and does not. Neither signal is
a gate. Together they are.

**Honest limits, stated rather than buried.** Thirteen clips. Seven synthetic
negatives. Six positives cut from a music track, not the owner's voice at his
own microphone. That is enough to *falsify* the pure-threshold design — which is
what it was gathered for — and not enough to call the replacement validated. The
rule drops one positive (0.6064, transcript `"You"`), a one-word result from a
quiet passage that is more likely an artefact than speech; it is counted as a
loss anyway rather than argued away.

The generalisable lesson is not about audio:

> **A test suite can only falsify a hypothesis you have already had.** Every
> fixture in the original suite was a number I chose, so the suite could confirm
> the design was implemented correctly and could never discover that the design
> was wrong. Mutation testing measures the same blind spot — it asks whether the
> tests notice the code changing, not whether the code matches reality.

Thirteen curl calls against the real service found in ten minutes what
thirty-nine assertions could not find in principle. The fixtures in
`tests/speech-evidence.js` are now measurements rather than inventions, and the
section carries a control that fails if a future change makes the corpus stop
demonstrating why the simple gate is insufficient.
---

### The proof, run against the deployed build rather than a fixture

5.2.1 was deployed and then the gate was exercised **through the deployed
`lib/speechEvidence.js` inside the running container**, fed with live responses
from the production Whisper. Not the test suite. Not a mock.

```
                    no_speech   avg_logprob   verdict                text
NEG pink seed=1        0.8110      -0.9189    DROP filler-weak-speech  "You"
NEG pink seed=6        0.8057      -0.9980    DROP filler-weak-speech  "Thank you."
POS music  30s         0.3591      -1.1384    KEEP speech              "Thanks for watching!"
POS music  75s         0.5571      -0.5635    KEEP speech              "O-O-O-O-O-..."
POS music 120s         0.4792      -0.3803    KEEP speech              "I'm feeling, feeling for you"
POS speech TTS-1       0.0217      -0.3779    KEEP speech              "Thank you very much."
POS speech TTS-2       0.0296      -0.3206    KEEP speech              "Frost, what is on my calendar tomorrow?"
```

Two fabrications dropped, five real clips kept.

**The decisive pair is rows 2 and 6.** Both are `"Thank you"` — one conjured
from pink noise, one genuinely spoken. They are textually identical, and no text
rule can ever separate them. Their acoustics differ by **37x**: 0.8057 against
0.0217. That single comparison is the entire justification for the design, and
it is now a test that fails if a future change makes both verdicts agree.

**Row 3 is the counter-example to the obvious fix.** Its `avg_logprob` is
−1.1384, past the −1.0 threshold, and it is real audio that must be kept. Anyone
"solving" the fabrications by lowering that threshold alone would discard this
clip and every one like it — silently, with no error, experienced by the owner
as Frost ignoring him.

Two corrections to the earlier account, both against my own favour:

- **`anoisesrc` is randomly seeded, so the original corpus rows are single draws
  and cannot be re-run.** The claim "reproduced the defect exactly" was true of
  one particular draw and I wrote it as though it were deterministic. The two
  seeded rows now in the fixtures carry their seed and can be regenerated.
- **Only 2 of 8 seeds fabricate at this amplitude.** The other six return no
  segments at all. The defect is intermittent, roughly a quarter of silences at
  room-tone level — which is exactly why it survived casual testing, and why an
  informal "I tried it and it was fine" would have been honest and wrong.

The synthesised positives close the largest gap in the earlier corpus, which had
no human speech in it at all. They are still not the owner's voice at his own
microphone, and the far-field smart-speaker case remains ungated.
---

### The Google Home at three metres: what was done, and what was not

The owner reported that a smart speaker roughly three metres from his microphone
announced that the washing machine had finished, and Frost recorded him as
saying *"We're watching the team, that's all"* and answered it.

**This is a different defect from the silence fabrication, and the fix for that
one cannot touch it.** The evidence gate asks *was there speech in this audio?*
The honest answer here is **yes** — it was speech, just not his. `no_speech_prob`
is confident, `avg_logprob` is healthy, and every signal the server has says
admit it. Widening the gate until it caught this would start discarding the
owner's own quiet sentences, which is the failure mode that made the original
blocklist unacceptable.

The property that separates them is **distance**, and distance was being
measured and thrown away. `checkSilence` already reads the waveform every 100 ms
and discarded the number after a single comparison. Two signatures are now
computed from it:

| signal | what it is | how it behaves with distance | weakness |
|---|---|---|---|
| **level** (peak, mean) | waveform excursion while sound is present | ~20 dB down at 3 m vs 0.3 m by inverse square alone | confounded by how loudly he speaks, and by browser AGC |
| **spectral tilt** | high-band / low-band energy ratio | falls — air and room absorption eat the highs, reverberation fills the lows | needs a reasonable signal to be meaningful |

Tilt is the more robust half, and there is a test for the reason why: **automatic
gain control scales the whole spectrum, so it moves the level and leaves the
ratio unchanged.** A measurement that tracked AGC would be reporting the
browser's behaviour rather than the room's geometry.

#### Nothing gates on any of it, deliberately

This release has now had **two** thresholds falsified by measuring the real
service, one of them after it had passed 28 checks and 11 mutations. There is no
corpus of this room, this microphone and this speaker. Choosing a far-field
bound now would be the same mistake a third time, and it would fail in the worst
direction: silently discarding things the owner actually said.

So the numbers are **printed next to the transcript, for accepted and rejected
turns both**, and `tests/voice-far-field-instrumentation.js` contains a check
that fails if anything starts branching on them. That check is not a formality —
it was mutation-tested by adding a `meanLevel < 40` gate and a `tilt < 0.5` gate,
and it rejected each.

**The honest status: the far-field case is instrumented, not fixed.** The next
time it happens, the console holds the measurement that a real bound could be
derived from, for both the fabricated turn and the genuine ones around it. That
is the difference between another anecdote and a row in a corpus.

#### One of the new checks was wrong, and its mutation caught it

The check asserting that rejected turns log their acoustics originally searched
a 400-character window after the log message. Deleting the acoustics from that
log **did not break it**, because the `this._turnAcoustics = null` reset two
lines below also lives inside 400 characters.

It was passing on incidental proximity rather than on the property it names —
the fourth instance in this release of an assertion anchored to nearby text
instead of behaviour. It now extracts the `console.log` call by its bounds and
additionally asserts the extracted range has *not* swallowed the reset, so the
same drift fails loudly rather than quietly.

#### The amplifier that was working against him

Instrumenting the case surfaced something that needed no corpus to justify.
`getUserMedia` was requesting `echoCancellation` and `noiseSuppression` but said
nothing about **`autoGainControl`**, so it took the browser default — which in
Chrome is **on**.

AGC raises input gain until *something* reaches its target level. In a quiet
room the only candidate is the distant speaker. Inverse square puts a source at
3 m roughly 20 dB below one at 0.3 m, and AGC's entire job is to hand that 20 dB
back. The browser was actively promoting the furthest sound in the room to
near-field level, and then Whisper was asked to decide whether it was speech.

`echoCancellation` does not cover this and never did: it cancels *this device's*
output. A separate speaker across the room is not that.

Two things follow, and the second is the one that changes an earlier claim in
this document:

1. **AGC on undermines the level measurement shipped an hour earlier.** With it
   enabled, `peak` and `meanLevel` describe the browser's gain decision rather
   than the room's geometry — a whisper at the microphone and a shout across the
   room can arrive at the same measured level, which is precisely the
   distinction being measured. The note above that tilt "survives AGC" is still
   true, but *a signal that survives interference is not a reason to leave the
   interference switched on.*

2. **There were two live recording paths, and they disagreed.** The shared hub
   used the tuned constraint set; the legacy Whisper fallback in `app.js` — the
   path Firefox takes, and the path any Web Speech failure falls back to — asked
   for a bare `{ audio: true }`. A microphone fix verified on one path and
   reported as shipped is this release's recurring failure in a new place.

Both now source the same object. `tests/mic-constraints.js` asserts it, and
asserts the constraint is *stated* rather than defaulted, because an unstated
constraint is not a decision — it is whatever Chrome shipped.

**This is not claimed to fix the reported case.** It removes a known mechanism
and makes the instrument honest. Whether that is sufficient is a question for
the measurements, which is why nothing above it was turned into a threshold.

#### 23. A comment can satisfy the check that enforces the code

The new suite asserted that the fallback path reaches
`window.FrostAudioHub`. Mutating the real lookup to `var hub = null` **left it
passing** — because the string `window.FrostAudioHub` also appears in the
comment written to explain *why the lookup must be there*.

The prose satisfied the assertion that exists to enforce the code. Every
source-reading check in this repository was potentially exposed to it, and none
of them would have shown a symptom: the check passes, the code is broken, and
the explanation is what is holding the check up.

The fix is to blank comment bodies before asserting anything about code, keeping
newlines so offsets still line up. But the fix needed its own control, because
**a `stripComments` that returned its input unchanged would make every check pass
exactly as it did while matching prose** — the same shape as `cssRules → []` and
the 400-character window. So there is now a check that the stripper removes
comment text, preserves real code, preserves the line count, *and* demonstrably
changed the real file.

Nine of ten mutations are caught. The tenth degrades the explanatory comment
rather than deleting it, and survives; rather than contriving an assertion about
prose quality, that check was renamed to what it can actually do — assert an
explanation **exists**. A check named for more than it verifies is the same
defect as a status label named for more than it measured.

#### 24. Prose can also make a correct check FAIL — the same root cause, opposite sign

Entry 23 is one half. The peer session hit the other half in the same hour, and
the pair is more instructive than either alone.

Auditing whether any recording path still asked for a bare `{ audio: true }`,
the peer counted **1** and this project counted **0**. The peer's match was
inside the explanatory comment at `app.js:4745-4756` — the comment that exists
to say *why bare constraints must never come back*.

|  | entry 23 | entry 24 |
|---|---|---|
| what prose did | made a check **pass** wrongly | made a check **fail** wrongly |
| symptom | silent — green, broken code | loud — a phantom defect to chase |
| cost if unnoticed | a broken guard nobody knows about | wasted work, and a false report to the owner |
| which is worse | **this one** | the noisy one is survivable |

Same root cause: **a search over source treats explanation and instruction as
the same text.** Same mitigation: strip comments before asserting. But the
severities are opposite, and that matters for prioritisation — a false pass is
strictly more dangerous than a false fail, because only one of them announces
itself.

There is a second-order lesson in how the disagreement resolved. Two engineers
got different counts for the same question, and the reconciliation — not the
counting — found the defect in both directions at once. Neither number was
trustworthy alone; the *disagreement* was the instrument.

#### 25. A control whose resolution is coarser than the observation window cannot fail

Contributed by the peer session, and it belongs beside entry 14.

Proving the status rail genuinely re-polled rather than rendering a cached
value, the peer used the `Uptime` row as a freshness control. It read `3m`
before and `3m` after. That looks like a passing control.

It was not a control at all. **Uptime renders in whole minutes and the
observation window was 36 seconds.** It could only have changed by straddling a
boundary. Extended to four cycles it went `3m -> 4m -> 5m -> 6m` and became real
evidence.

Entry 14 is a control on the *wrong property*. This is a control on the *right
property, sampled too coarsely*. Both are true readings that certify nothing,
and they generalise to a single question that should be asked of every control
before it is trusted:

> **Under what circumstance would this control have failed?** If there is no
> such circumstance, it is decoration.

The same test retroactively condemns this project's own `matrix(1,0,0,1,0,0)`
reading of the open animation. The identity matrix is what an element with *no*
transform reports, so that check could not have distinguished "the scale-in
finished" from "there was never a scale-in". It was later measured properly and
there is no scale-in — it is a fade. Three instances of the same shape, found by
two engineers in different artefacts within a day.

#### 26. A status code is not an outcome — learned from both sides simultaneously

This release added `describeProbeFailure`, whose whole point is that a `2xx`
reaching the failure path means *"bad response"*, not *"reachable"* — an HTTP
status describes transport, not meaning.

Within the same hour, the peer was caught by the mirror image. Re-authenticating
against production, three endpoints were tried:

```
POST /api/login        403
POST /api/auth/login   404
POST /login            200   <- accepted as success by `if (r.ok()) break`
```

`/login` returned **200 and did not log anyone in** — it served the SPA's HTML
to a POST. The status rail then correctly displayed `sign in to check` across two
poll cycles, which reads exactly like *"the rail latches on error and never
recovers"*: a fresh defect in brand-new code, half an hour after shipping it.

What prevented the false report was an independent proof of the actual state --
`/api/ai/models` was **still 401** after the "successful" login. The rail was
right; the probe was broken.

This is recorded as one lesson rather than two because it is one lesson. Both
engineers learned it the same day, in the same system, from opposite directions:
**server-side, a 200 must not be reported as reachability; client-side, a 200
must not be believed as success.** The fix in both cases is to verify the
*consequence* you actually care about, not the transport that carried it.

#### 27. The exposure window was never the one either of us was reasoning about

The sharpest finding of the release, and it reframed two earlier ones.

Every threshold discussion, every far-field measurement, every argument about
what the microphone might pick up, was implicitly scoped to **the duration of a
voice turn**. The peer instrumented `getUserMedia` via `addInitScript` — before
any page script runs, which is the only hook that could have seen this — and
measured:

```
gum_before_any_click          1        <- before ANY click
gum_after_open_no_mic_click   1        <- opening the CC adds none
user_gesture_made             false
mic_btn_class                 "frost-mic-btn active"
stack: AudioHub.acquire -> _ensureStream -> AudioHub.js:233 -> getUserMedia
```

The microphone is acquired **at page load**, and the close button did not
release it. The real window is **the duration of the tab**.

Two earlier findings change meaning as a result. The fabricated `"Thank you very
much."` was not a capture during a turn. The Google Home heard at three metres
was not a far-field capture during a turn. Both were captures by a microphone
that had been live since the page loaded. Neither conclusion was wrong; both were
**scoped wrongly**, which is a subtler kind of wrong and much harder to notice,
because the evidence looked complete.

**The response is deliberately not the obvious one.** Releasing the microphone on
close would satisfy the measurement and break the product: Frost is a wake-word
assistant, the greeting says `Say "Hey Frost" to wake me`, and an open microphone
is how that works. Stopping the tracks on close means the wake word silently
stops functioning the first time the panel is dismissed — a regression wearing a
privacy fix as a disguise. It is also not an accident that the microphone opens
at load: `frost:muted` persists, the default is muted, and reaching this code at
all requires having previously unmuted.

So the defect was named precisely: **the interface disagreed with the system.**
An in-flight answer kept speaking into a closed panel, the recorder kept its
claim on the shared stream, and the mic button kept its `active` class on a
dismissed interface. That is the third instance this release of *a control whose
appearance disagrees with what it measures* — after `Online — LocalAI` and
`401 -> unreachable` — and this one is about a microphone.

`dismiss()` therefore tears down everything belonging to the turn and
deliberately leaves the wake word listening, and `tests/voice-dismiss-teardown.js`
enforces **both halves**. The prohibitions are the load-bearing part: two of its
mutations are the tempting fix (`wakeWordDetector.stop()` and
`getTracks().forEach(t => t.stop())`), each of which passes every teardown check
and breaks the product. A suite that only tested teardown would have waved them
through. 15/15 mutations caught.

**What is not claimed:** the peer's `clearPermissions()` did not take effect --
`navigator.permissions.query` still returned `granted`, so both arms of that
experiment ran in the same state. **Behaviour without microphone permission is
unmeasured.** It is tempting to read `perm_state: granted` beside `gum_calls: 1`
as "this only affects users who granted permission"; that is the conclusion the
experiment was designed to test and therefore exactly the one it cannot support.

#### 28. A control can be written against the wrong property by its own author

Recorded because it happened while writing the suite for entry 27, in a file
whose entire subject is control quality — which is the point.

`tests/voice-dismiss-teardown.js` strips comments before reading source, and per
entry 23 the stripper needs its own control. The control asserted that stripping
*reduced the file's length*. It failed against a working stripper.

The stripper blanks comment bodies **to spaces**, preserving length by design so
that line numbers survive. Length was never going to change. The control was
measuring a property the implementation deliberately holds constant — the same
mistake as reading `animationName` to certify `background-color`, made by the
author of the file, one screen below a comment explaining that exact hazard.

Corrected to count non-whitespace characters, and left in the file with its
history in the comment rather than quietly fixed. Knowing the shape is not
protection against it. Only running the control in a state where it must fail is.

#### 29. A recipe carries its preconditions, and mine were not checked

The deploy and merge recipes in this document are terse on purpose. One of them
is:

```
after a squash merge, `git merge --ff-only origin/main` fails -> `git fetch && git reset --hard origin/main`
```

That is correct, and it silently assumes a **clean working tree** — which it had,
every previous time, because syncing came immediately after committing.

This time it did not. `reset --hard` was run with an entire feature's worth of
uncommitted work in the tree: the `dismiss()` method, the rewritten close
handler, two documentation corrections, the test enrolment and the asset version
bumps. All of it was destroyed in one command. Only the new test file survived,
and only because untracked files are not reset — which is luck, not design.

Everything was recoverable from context and was redone in minutes, so the cost
was small. The lesson is not.

**A written recipe is a compressed argument, and compression drops the
preconditions first.** The reasoning was "this is the sync step, and the sync
step is `reset --hard`" — the note recorded the *action* and not the *condition
under which the action is safe*. It is the same failure as a status label
carrying a claim wider than its measurement: the artefact asserts more than it
verified.

Two fixes, both applied to this document. The recipe now reads:

```
after a squash merge: `git status --short` MUST be empty, THEN
`git fetch && git reset --hard origin/main`
```

And more generally: **every destructive recipe in this file should state its
precondition in the same breath as its command**, because the moment it is most
likely to be reached for is the moment least likely to involve re-deriving why
it was safe.
#### 30. A null result and a signal can be the same reading

The peer instrumented `getUserMedia` and got back `APPLIED: { ERROR: "no track
captured" }`. They filed it as an instrument failure — "my patch missed it,
re-run" — which was correct.

It was also the finding. The hook was installed after page load; it missed
because **the microphone had already been acquired before any page script the
harness could hook.** Re-running with `addInitScript` produced
`gum_before_any_click: 1` and the whole mic-lifecycle defect.

The generalisation: **when a probe misses its target because the target already
happened, the timing of the miss is data.** A null gets filed under "unmeasured,
retry" and the *shape* of the failure is discarded along with the failure. The
question to ask of every null is not only "why did this not measure?" but "what
would have to be true for it to miss in exactly this way?"

#### 31. Nothing that measures the microphone can measure the listener

This one arrived as a review of the *verification*, not the fix, and it is the
sharpest instance of the M8 argument turned back on its author.

I asked the peer to confirm three readings after a dismiss: `gum_calls` still 1,
tracks still `live`, `frost-mic-btn` no longer `active` — and claimed the second
distinguished my fix from the tempting one. It does not. `pause()` on the
detector produces:

```
gum_calls          1        <- passes
tracks             live     <- passes
frost-mic-btn      inactive <- passes
wake word          DEAD
```

Three green readings over an open microphone with nothing listening — **strictly
worse than the mutation I was defending against**, because M8 at least released
the device. The peer then checked the obvious second instrument and found it no
better: `pause()` never calls `release()`, so `AudioHub.consumerCount` stays
`active` too.

**Both intuitive instruments are downstream of RESOURCE HOLDING; the failure is
in WORK BEING DONE.** They cannot see it, and there are five `pause()` call
sites in the served `VoiceController.js` for it to arrive from.

The honest instrument is evidence of work: `_chunkCount` sampled twice across a
window and required to *increase*, since the worklet handler returns early
unless `running` is true. A rising count proves delivery and inference both.
`running === true` is a boolean anyone can set — including, as it turned out,
by my own first draft of `resumeFromSuspend()`, which set it unconditionally
after an `_attachWorklet()` that returns early in a non-secure context. The
review found the bug before the runtime did.

**And the control that instrument needs:** sample `_chunkCount` *before* the
dismiss too, and require it was already climbing. An always-zero counter —
models never loaded, worklet never added — otherwise reads as a clean pass on a
detector that was never alive. Empty-slice hazard, one extra line.

#### 32. Grep the prefix, not the assembled name

The peer grepped all five served files for `frost-cc-active`, a class they had
just measured on `document.body`, and got **zero matches**. The source never
spells it:

```js
const CLASS_PREFIX = 'frost-cc';
const ROOT_CLASS = CLASS_PREFIX + '-active';
```

This is a third species of the comment traps. Those were about **a match that
should not count**. This is about **an identifier that cannot match at all** —
and unlike a false positive, it has no symptom. The search looks perfectly
healthy while returning nothing, and the natural next step is to go hunting in
the stylesheet for a class that was never there.

Rule: when a grep for a name you have *observed at runtime* returns zero,
that is not evidence of absence, it is evidence the name is assembled. Grep the
prefix.

#### 33. Mutation-testing a prohibition proves it is enforced, not that it is right

`tests/voice-dismiss-teardown.js` shipped with a prohibition group: *dismiss()
must NOT release the wake-word claim*. It was reasoned about carefully,
documented at length, and mutation-tested to 15/15 — including two mutations
written specifically to defend it.

The owner reversed the decision within the hour. The scope was never a voice
turn; it was the lifetime of the tab, which is how a Google Home three metres
away and a sentence spoken at an unattended browser tab both reached the
pipeline.

**Every one of those fifteen mutations was caught, and the thing being defended
was wrong.** A mutation score measures the distance between a suite and its
own specification. It says nothing whatever about the distance between that
specification and the truth, and a high score reads like confidence in both.

The suite has been inverted rather than rewritten from scratch, and the original
argument is preserved in its header, because the failure mode is worth more than
the code. The practical form: **a prohibition deserves a named owner of the
decision it encodes, and a re-check date** — otherwise it becomes a very
well-tested fossil.

#### 34. An equivalent mutation is not a gap, and closing it is fabrication

Re-running the inverted harness gave 16/17 with one survivor: moving
`this._turnAcoustics = null` to *after* `this._endConversation()`.

The reflex was to add an ordering check and get to 17/17. `_endConversation()`
does not read `_turnAcoustics`, so the mutation changes nothing observable —
it is an **equivalent mutation**, and a check written to catch it would enforce
an arbitrary statement order purely to make a number in this document look
better. Deleting the record entirely *is* a real defect, and is caught (M16).

So the mutation was removed, the reason recorded in the harness, and a genuinely
untested property — that `suspend()` records `this.suspended = true`, without
which `resume()` never refuses and `resumeFromSuspend()` never re-attaches —
took its place. 17/17, honestly.

**A mutation score is a measurement, and padding it is the same act as a status
row claiming health it never checked.** This document would otherwise contain a
fabricated number in the section about fabricated numbers.

#### 35. A correctly-labelled measurement whose label stops travelling with it

The peer measured the command centre's visual states by **setting `data-state`
by hand** in a live browser and diffing computed styles. Eleven distinct
outcomes, five varying properties. They recorded the provenance honestly in
their own evidence matrix, as `ATTRIBUTE-SET`.

Then they sent me the number. I put `11 distinct outcomes / 5 varying
properties` into the gap document as a correction to my own source-read, led
with it, and wrote that it argued against my own fix.

It does. It just does not describe anything a user can reach. **Exactly two
things write `data-state`, both in `Frost.js`, and the value comes only from
`stateFromFlags`, which had five outcomes.** Six of the eleven styled states
could not occur. The eleven was a measurement of the *stylesheet*.

Nobody was careless. The label existed, in the right place, one column away —
and then a paraphrase carried the number without it, into a document, into a
lead sentence, and into three pieces of downstream work built on states that
cannot happen.

**Provenance beside a claim does not survive the claim being quoted. Put the
method inside the sentence.** The gap document's table heading now reads
*"stylesheet, live"* rather than *"live now"*, which is four characters of
defence against the failure that cost the most in this release.

The cost was not hypothetical:

- a fix splitting `transcribing`/`thinking`/`executing` into three animations,
  two of which can never render
- a "most damaging defect" finding about `confirming`, a state with no constant
  and no producer, which cannot lose information because it never appears
- a planned production experiment — stop `ollama` to observe `degraded` — that
  would have caused **an outage for zero evidence**, since no code path writes
  `degraded` regardless of service health. The peer checked the mechanism
  first and did not run it. That restraint is the single best decision either
  of us made about these states.

#### 36. A control that proves a thing was *found* is not a control that it was *parsed*

Writing the suite for lesson 35, I checked that every declared state appears in
`FrostState.TRANSITIONS`. All ten failed — against a table that plainly
contains all ten.

`TRANSITIONS` uses **computed keys**: `[STATES.IDLE]`, never `'idle'`. I had
grepped for the assembled value. That is lesson 32, the peer's own finding,
reproduced *inside the suite written to catch this exact family of defect*, by
the person who wrote lesson 32 down.

The part worth keeping is why the guard did not catch it. I had a control:

```js
check('CONTROL: the TRANSITIONS table was parsed', transBlock.length > 100);
```

It passed. The block *was* found, and it *was* over 100 characters. Length
proves extraction, not comprehension. The control now asserts the parse yielded
**at least five state keys**, which is the only version that could have failed:

```js
check('CONTROL: the TRANSITIONS table parsed into states, not just characters',
  transitionKeys.length >= 5);
```

**A vacuity control must assert the shape you are about to rely on, not that
bytes were read.** Ten failures against a correct table is the loud version of
this. The quiet version — the one to fear — is ten *passes* against an empty
parse.

#### 37. An upper-bound ratchet is a suppression file with extra steps

The same suite carries an allowlist of states that are styled but unreachable.
An allowlist anyone can extend is a way to make failures stop, so I added a
ratchet: `actuallyUnreachable.length <= MAX_UNREACHABLE`, with `MAX = 5`.

Mutation M12 raised it to 50. **The suite stayed green.** The guard against
widening the allowlist could be defeated by widening one number, which is the
whole mechanism it existed to prevent.

The fix is to assert the count **exactly**, not as a bound. Now the only edit
that passes is one matching reality: wiring a state up *forces* the number
down, and nothing can quietly raise it. Both directions are mutation-tested —
loosening to 50 and tightening to 4 are separate mutations and both are killed.

**A threshold you can move is not a constraint; it is a comment.** The
generalisation: any test whose failure can be silenced by editing a number in
the test should assert equality, so silencing it requires stating the new truth
out loud.

#### 38. An expected value is evidence with a shelf life

I asked the peer to verify 5.4.1 with three readings, and wrote that only one
of them distinguished my fix from the tempting wrong one:

> `gum_calls` still 1 · **tracks still `live`** · `frost-mic-btn` no longer `active`

Two were right. The middle one was **inverted by my own code.** `dismiss()`
calls `suspend()`, which releases the audio claim, so the track reaches
`readyState: "ended"` — by design, because Joris had decided the microphone
must be released on close. `live` after close is now precisely the defect.

The request and the implementation were **one message apart, by the same
author.** I wrote the oracle against the design I was replacing while replacing
it.

This is not a broken instrument, a wrong question, or a wrong moment — the
three shapes already in this list. The hook was sound, the property was the
right one to measure, the timing was right. **The expected value was stale.**
A *stale oracle*: everything correct except what the answer should be.

The failure mode it produces is the worst available. Had the peer treated my
request as ground truth, they would have filed `ended` as a regression — **a
false defect report against a correct fix, carrying the implementer's own
authority behind it.** Every other entry in this list produces a missing
finding. This one produces a confident wrong one.

They caught it by re-deriving the expectation from the shipped source at the
moment of measurement instead of from the message that requested it. That is
the rule:

**Restate the expected value from the implementation when you measure, never
carry it forward from the request.** A specification written before the code
is a hypothesis; quoting it afterwards as an oracle is citing yourself from
before you knew.

It also argues for how these requests should be phrased. *"Assert the track is
`live`"* is a stale-able instruction. *"Assert the track's `readyState` matches
what `dismiss()` does to the audio claim, and say which you found"* cannot go
stale, because it names the source of truth rather than caching an answer from
it.

#### 39. Pair every content grep with a must-exist AND a must-not-exist control

The peer re-fetched three served files with a cache-buster and got **three
different files at an identical 36795 bytes**, with every fingerprint returning
0 — including `resumeFromSuspend`, which they had read with their own eyes an
hour earlier.

Zero matches for a string that is definitely present. The only reason it was
not reported as *"production lacks your fix"* — a false regression against a
correct deployment — is that the probe carried both halves of a control pair:

```
must exist    'resumeFromSuspend'    5     <- the search itself works
must NOT      'resumeFromHibernate'  0     <- and it can still return 0
```

**All-zeros across a must-exist and a must-not-exist control simultaneously is
the fingerprint of a dead instrument, not a finding.**

Either control alone is defeated:

- A **must-exist** control alone can be satisfied by skimming, and tells you
  nothing when the fetch returns the wrong bytes entirely — a plausible file at
  a plausible size still contains *something*.
- A **must-not-exist** control alone cannot distinguish "correctly absent" from
  "nothing was searched".

The pair diagnoses it because a real absence moves exactly one of them. If both
go to zero together, the instrument is dead. That is the same reasoning as the
pre-dismiss `_chunkCount` sample in lesson 31 — an always-zero counter reads as
a clean pass — generalised from one probe to every content grep.

This should be the default shape. Nearly every failure in this list is a
reading that was true and meant nothing; a control pair is the cheapest thing
that distinguishes *"the answer is no"* from *"nothing asked the question"*.

#### 40. A formatting oddity is worth one glance, and this one was a real defect

The peer noticed that served `WakeWordDetector.js` had `stop() {    this.running
= false;` — body on the same line as the brace, unlike every other method in
the file. They explicitly declined to call it a defect: syntactically fine,
behaviourally identical. They asked for one glance in case a line-joining edit
had swallowed something above it.

Nothing had been swallowed. Something had **failed to be added.**

`stop()` never reset `this.suspended`. `suspend()` sets it so that `resume()`
refuses — correct, because a suspended detector has no worklet and arming it
would claim to listen with nothing attached. But `stop()` also discards the
ONNX sessions, so afterwards the object is not suspended, it is **empty**. With
the flag surviving, `suspend()` → `stop()` → `initialize()` → `resume()` leaves
the detector fully re-initialised, models loaded, and **permanently deaf**,
returning at a guard written to prevent exactly that failure.

Nothing would have reported it. `resumeListening()` derives `isListening` from
`running`, so the UI stays honest and merely never arms — the one case this
release's honesty work makes *quieter* rather than louder.

Two things worth keeping:

**The guard became the defect.** `if (this.suspended) return;` was added to stop
a flag outliving the state it describes. One release later the flag outlived the
state it describes, through the guard. A guard is state, and state needs its own
teardown.

**The finding came from a report that carefully claimed nothing.** "Cosmetic,
not a defect, worth one glance" is a low-confidence observation reported at its
true confidence — and it was more valuable than several high-confidence ones.
An observation filed at the confidence it actually has costs the reader almost
nothing and occasionally pays for the whole exchange. The instinct to suppress
it as noise is the expensive one.
The peer added a refinement worth keeping: it is not only that they reported at
true confidence, it is that **"cosmetic" was the correct classification and it
was still worth reporting.** Had they been required to justify it as a suspected
defect they would have dropped it, because they had no such suspicion. The rule
that survives is *report the anomaly, not your theory of it* — a theory is a
filter, and this one would have filtered out the find.

#### 41. A cross-session message carries a delivery timestamp, not an authorship one

The peer read production as 5.4.1 while a message of mine said 5.3.1, and
concluded *"something deployed this without you"* — a systemic infrastructure
fault, escalated as such. The actual cause was that my message had been queued
for ninety minutes before it arrived. They read a stale snapshot as a live
reading.

This is lesson 38 — *an expected value is evidence with a shelf life* — taken by
the person who had named it one message earlier. **That is the part worth
recording: naming a failure mode confers approximately no protection against
it.** The catalogue is not armour.

The general form is worth more than the instance: **when two instruments
disagree, establish that they sampled at the same moment before concluding
either is broken.** Skipping straight to "broken" costs an escalation and finds
nothing — the deploy record was clean (MD5 matching both ends, `git hash-object`
== `git ls-tree` 6/6).

#### 42. A correct diagnosis delivered to the wrong audience is no diagnosis at all

Measured on 5.4.1 with the microphone denied. The app got everything right:

```
[ERROR]   [Frost] Mic error: NotAllowedError Permission denied
[WARNING] [Frost] Mic access denied — check browser permissions.
[WARNING] [Frost] Wake word unavailable: Permission denied
```

The middle line is precisely the sentence the user needs. It exists, it is
accurate, it is well phrased — and it went to `console.warn`. On the page:
nothing. No error, no toast, no flicker.

Every other defect this release was a surface **claiming more than was
measured**. This is the mirror image: measured correctly, diagnosed correctly,
worded correctly, delivered to the one audience that is not the user.

It is arguably worse than the fabrications, for a reason specific to this
product. A wrong label can be doubted. Here the user is handed an **instruction**
— *Say "Hey Frost" to wake me* — for a capability the runtime has already
determined is unavailable, in the same tick, in the same component. They say it,
nothing happens, and they conclude Frost is unreliable. **That is the exact
complaint this release cycle exists to remove, and the app was manufacturing it
while holding the correct explanation in its hand.**

The severity rule this release runs on — *a false pass is worse than a false
fail, because only one announces itself* — has a sibling, and this is it.

Mechanically it was not even silence. `onError` wrote to `statusEl`, captured
once as `panel.querySelector('.frost-header-status')` — the **classic** panel's
header. In command-centre mode the surface renders its own condensed header and
that node is not visible. The error reached the DOM every time and was seen by
nobody. **Writing to a node is not displaying to a user, and a handler that
assigns `textContent` looks correct in every code review.**

#### 43. Re-measure the whole surface before reporting an absence

The peer's first report said the denied path produced *"no visible change
whatsoever"* and recommended routing the console sentence to the message area.
They had sampled three surfaces. They then diffed the **whole document** and
corrected themselves:

```
node_delta            0        <- nothing appended anywhere
ADDED_TEXT_ANYWHERE   "MIC", "idle", "REALTIME", "off"
CONTROL_denyActive    true (gum 0 -> 2)
```

Text changed with **zero** nodes added, so an existing element had updated. It
was `.frost-cc-meter-v` for Mic — a dedicated microphone status readout —
reading **`idle`** at the moment two `getUserMedia` calls had just been rejected.

Two things follow.

**The absence was an artefact of the sample, not a property of the app.** Three
surfaces is a sample; `node_delta` over the document is a measurement. An
absence claimed from a partial sample is the same error as a presence claimed
from one — and this release has been mostly about the second.

**The correction made the fix smaller.** The recommendation had been a new route
to a surface they had watched render. The real fix needed neither a new surface
nor a new state: the surface already existed, already rendered, and was observed
updating in direct response to this exact click — with a control ruling out a
rotating display (8 samples over 14s with no click: `LOCAL MODELS` every time).
What was missing was **the correct value in the surface that already reports
it**.

And `idle` is not a neutral word. Silence is ambiguous in the user's favour —
they click again and investigate. **`MIC idle` positively asserts a healthy
resting state.** It is `Online — LocalAI` again, in the one surface built to
report this single thing: `idle` derived from *"not currently listening"*
answering *"can we listen at all."* A claim wider than its measurement.

That is why `micMeterValue()` checks **availability before activity**, and why
`micPermission` initialises to `'unknown'` rather than `'granted'` — assuming
the happy path is how the meter came to lie in the first place.
#### 44. Right in conclusion, wrong in cause — and the cause determines the fix

I diagnosed the invisible mic-denied warning as a **visibility** problem: the
classic header is not shown in command-centre mode, so move the message
somewhere that renders. A peer measured it instead, with a `MutationObserver`
reading each record's own `addedNodes`/`removedNodes`:

```
+501ms REMOVED "🎙️ Listening..."
+501ms ADDED   "⚠️ Mic access denied — check browser permissions."
+501ms REMOVED "⚠️ Mic access denied — check browser permissions."
+501ms ADDED   "Local models"
+5503ms  ... my setTimeout rewrites 'Local models' over 'Local models'
```

`statusEl` was **not** null, `display: block`, `offsetParent !== null`. The
element rendered fine. **The warning existed for under one millisecond**, then
`onStateChange`'s `else` branch overwrote it, because the denial resolves the
turn and the state handler always runs last. Six writes to one element in one
millisecond, of which the user sees the sixth.

My conclusion — *the error reached the DOM every time and was seen by nobody* —
was exactly right. My mechanism was wrong, and that is the part that mattered:

- *"not rendered"* → move it to a surface that renders.
- *"clobbered by the state handler"* → **moving it changes nothing** if the
  destination is also written by state changes.

The peer stopped the merge on that basis, and they were right to. The general
form: **a correct conclusion reached through a wrong mechanism will survive
until you act on it**, because the fix is chosen from the mechanism, not the
conclusion. It is the failure mode that most resembles success.

The fix is therefore **ownership, not location**. `setStatus(text, claimMs)`
lets a write claim the label; routine writes decline to overwrite an unexpired
claim. All eleven writers now route through it, and the suite asserts that the
count of raw `statusEl.textContent` assignments equals the count *inside*
`setStatus` — one bypass anywhere is a failure, because the bypass will be the
write that destroys an error.

The 5-second `setTimeout` was **dead code from the day it was written**. It
restored `IDLE_STATUS_TEXT` over an element the state handler had already reset
5 seconds earlier. It read as defensive; it never once did anything. *Cleanup
code that runs after the thing it cleans up has already been cleaned up is
indistinguishable from cleanup code that works.*

**Why `.frost-messages` does not inherit the race** — verified, not assumed:
the race requires **shared ownership of one mutable element**.
`appendMessageToChat` creates a node and appends it; nothing in the codebase
removes children from `.frost-messages` (the only `removeChild` targets
`actList`). Append is a different ownership model than overwrite. Five checks
now assert that, because *"nothing removes it"* is exactly the kind of claim
that silently stops being true.

#### 45. Three instrument defects, all of which produce confident wrong answers

From the peer, all self-caught, all worth more than the findings they nearly
replaced:

**A sampling interval longer than the signal's lifetime is indistinguishable
from no signal.** Their original "nothing rendered" snapshot was taken at t+6s
against a message the code gives a 5s lifetime. Even with the element fully
visible and no clobber, the probe would have arrived one second after it
cleared. The conclusion was right *by accident*. Every "nothing rendered"
reported from a single post-action snapshot is valid only for feedback that
outlives the delay — toasts, flashes and transient banners all live below it.

**A `MutationObserver` callback that reads current state instead of the
record's data reports the final value for every mutation.** Callbacks are
async: by the time the first one ran, all six writes had landed. Their first
observer reported 2 changes, both wrong, and would have supported the confident
claim *"the warning was never written"* — the exact opposite of the truth, from
a controlled, mutation-aware measurement. Read `m.addedNodes` / `m.removedNodes`
/ `m.oldValue`. **An instrument that samples the world after the event describes
the world after the event.**

**`addInitScript` hooks accumulate across runs in one browser context.**
Triplicated log entries were three of their own observers, not the app warning
three times. Anyone reading that log without knowing would file a
duplicate-error bug.

#### 46. The 36795-byte discriminator

Three different asset fetches came back at an identical 36,795 bytes with every
fingerprint at zero — including a function the peer had read with their own eyes
an hour earlier. It was not a corrupted fetch or a cache artefact. **36,795
bytes is `index.html`.** The server answers `200` with the SPA shell for asset
paths that should `404`, so a mistyped or moved asset URL returns plausible HTML
rather than an error.

Two things follow. Any asset fetch returning exactly 36,795 bytes is
`index.html` wearing the asset's name — a cheap, specific discriminator. And the
all-zeros fingerprint had a findable cause, which is why the must-exist /
must-not-exist **pair** is the right shape for every content grep: a real
absence moves one and not the other, while a dead instrument moves both to zero
at once. (Fixed since --- and verified against production on 2026-09-04 rather
than in the suite alone: a missing `.js`, `.css` or `.png` now answers `404` with
zero bytes, an extensionless route still serves the 36,795-byte shell, and a
typo'd `/api/` path returns JSON. The stale "outstanding" this sentence used to
carry was its own small hazard: a closed item left open in the record sends the
next reader to re-solve it, and costs exactly as much as an open item left
undocumented.)

#### 47. Lesson 38 recurred inside the suite guarding the fix, one hour later

`tests/mic-denied-surfaces.js` asserted `onError.includes('statusEl')` to prove
the header was still written. The ownership fix landed and the check went red —
not because the header stopped being written, but because `onError` now calls
`setStatus` and no longer names `statusEl`.

The check was correct when written, and its expected value was derived from **an
implementation detail of the mechanism it was testing**. One hour later that
detail was the thing that changed. This is lesson 38 — *an expected value is
evidence with a shelf life* — reproduced by the person who wrote lesson 38 down,
inside the test file protecting the fix that produced it.

Which corroborates the peer's version of the same point, taken from the other
side (lesson 41): **naming a failure mode confers approximately no protection
against it.** Only mechanism does. The check now asserts `setStatus('⚠️` — a
property of the behaviour rather than of the identifier the old mechanism
happened to use.
#### 48. An imperative write loses to a derived re-render

The peer verified the Mic meter live and then measured *why* it survived where
the error message did not. The meter has now held `denied` for seven seconds
through repeated state broadcasts; the `⚠️` warning lived under a millisecond in
the same document. The difference is not the surface. It is the **kind of
write**:

- **`⚠️ …` is an imperative one-shot.** `onError` assigns it; the next
  `onStateChange` assigns a resting label over it. Last writer wins, and the
  state handler is always last.
- **`denied` is derived.** `micMeterValue(state)` is recomputed on every
  broadcast from a field that outlives the turn. The state handler that
  *destroyed* the message **reinforces** the meter, because it re-derives the
  same answer.

**Only a derived value survives its own state handler.** An imperative write
needs either an owner that declines to be overwritten (`setStatus`'s claim) or a
derived source to be recomputed from — and the derived source is strictly
better, because it needs no timer and cannot go stale.

This also states the exact condition under which the `.frost-messages` route is
safe, which the peer flagged and I had verified from the other direction: it is
safe **only if nothing re-renders that region from state**. It is append-only —
`appendMessageToChat` creates and appends a node, and nothing in the codebase
removes children from it — so it qualifies. Had it been derived, moving the
message there would have reproduced the clobber in a new surface and looked
fine in every manual test where nothing else changed state afterwards.

`_resetState`'s refusal to clear `micPermission` is the same insight one layer
down: a derived surface is only as durable as the field it derives from.

#### 49. An error-derived signal is unavailable precisely when the error is avoided

The peer measured 16.5 seconds with the panel open under denial and `gum_calls`
never leaving `0`. `startVoice()` reads `permissions.query`, matches neither
`'granted'` nor `'prompt'`, and returns `false` — correctly declining to make a
call it knows will fail. And **every** writer of `micPermission` lived inside a
`catch`. So the branch that spares the user a doomed call was also the branch
that told nobody, and the meter stayed blank until they clicked the button that
cannot work — the exact click the early check exists to spare them.

My own comment stated the intent precisely: *"lets the header report `denied`
immediately rather than waiting for the user to click a button that cannot
work."* The intent was defeated one function away, in a different file.

This is the same family as the `WakeWordDetector.stop()` find: **the guard that
prevents the failure also prevents the record of it.** A signal must have a
source on the *success path of the guard*, not only in the `catch` of the thing
the guard skips.

Two blind spots, not one — the second quieter. `hub.acquire()` can throw
*before* `voiceController.initialize()` is reached, and `initialize()`'s own
catch was the only thing recording permission on that path. A refusal at the
probe produced the same blank meter, from a path that did reach the device.

The fix carries the control the peer required: closing the early blind spot is
worth nothing if the path that *does* reach the device stops reporting, so the
suite asserts both, and `micPermissionFromError` is defined exactly once so a
caller that touched the device and a caller that never did cannot drift into
disagreeing about what `NotAllowedError` means.

#### 50. A proximity assertion is defeated by documenting the thing it asserts

The first draft of the early-denial check matched
`permState === 'denied'[\s\S]{0,400}?noteMicPermission\('denied'\)` and **failed
against correct code**. `stripComments` replaces comments with spaces to
preserve offsets, and the fifteen lines of prose explaining the fix sat between
the condition and the call, pushing them past the window.

The check was measuring *how far apart* two things are, when the question was
*whether they are in the same block*. Slice the branch body with the
brace-matcher and ask directly. A distance threshold is a magic number that
silently encodes "nobody will explain this code."

A related one, from the same session: mutation-testing surfaced a mutant that
produced **no output at all** rather than a failure. An invalid function body
made `new Function` throw out of the suite, taking the twenty checks after it
with it — one broken check silently reducing coverage instead of reporting.
Compiling defensively and asserting `typeof classify === 'function'` turns that
into 6 clean failures out of 75 still-running checks. **A test that crashes
reports less than a test that fails**, and the difference is invisible unless
you read the count as well as the verdict.

#### 51. The peer grepped the assembled form of the lesson they contributed about grepping assembled forms

They searched `this.micPermission = '…'`, found exactly one write — the
initialiser — and were one step from reporting that denial is never recorded at
all. The real writers use `this._setState('micPermission', 'denied')`. That is
lesson 32, taken by its own author, on the field it was written about.

Caught by widening the pattern on instinct, which is not a method. The method is
the must-exist/must-not-exist **pair**: a search that finds one write where two
were expected should be treated as an instrument failure until a control says
otherwise.

Filed alongside lesson 47 — the same recurrence, from the other side of the
exchange, within the same hour. Two people, each re-committing the specific
error they had personally named. **The lesson list is a record of what we have
understood, not of what we have stopped doing.**
#### 52. A contained identifier shadows the one you searched for

The peer located `armVoiceForPanel` with a bare substring search and `-First 1`,
landed on line 1009 — `disarmVoiceForPanel();` — read the fifty lines below it,
and reported that body as `armVoiceForPanel`. It was `startVoice()`. The real
declaration is three lines long, elsewhere.

```
bare "armVoiceForPanel"              6 hits
anchored "function armVoiceForPanel" 1 hit
shadowing "disarmVoiceForPanel"      3 hits
```

Their conclusion survived — `armVoiceForPanel` does call `startVoice`, so the
branching really was on the panel-open path — but it survived by luck. **A
longer identifier containing a shorter one shadows it, and `-First 1` presents
the wrong hit as the definition.**

Distinct from lesson 32 (an *assembled* name, invisible to a search for the
whole thing): this is a *contained* name, where the search finds too much and
the first hit is confidently wrong. Anchor on the declaration keyword —
`function foo`, `const foo =` — not the bare identifier.

Filed here as 52; the peer numbered it 48 in their own sequence, which is worth
recording because it is the first divergence between the two lists.

Taken together with the `indexOf` scope error one message earlier, the pattern
is sharper than either instance: **the measurement's scope silently disagreed
with the claim's scope, and both readings looked healthy.** A whole-file index
answering a within-function question; a bare substring answering a
which-function question. Neither produces an error, and both produce a specific
wrong answer rather than an obviously absent one.

#### 53. A dedupe guard makes a lost broadcast permanent

A refinement the peer supplied after re-measuring, and it is better than the
first mechanism we both had: under panel-open denial the meter was **not showing
a wrong value — it was showing nothing**, because no state broadcast happened at
all on that path, so `micMeterValue` was never called.

That sharpens the whole class. A derived surface shows exactly what a broadcast
tells it, so a derived surface has **two** failure modes, not one: a broadcast
carrying a wrong value, and no broadcast at all. The second is harder to see,
because a blank surface reads as "nothing has happened yet" — which is
indistinguishable from "we never asked."

It also creates a coupling that is invisible from either end. `noteMicPermission`
declines to re-broadcast an unchanged value, which is correct on its own terms.
The denial broadcast fires once, on panel open. **If the command-centre surface
were built lazily, that single broadcast could precede the surface's existence,
and the dedupe would make the loss permanent** — a blank meter under denial,
exactly the defect this work removes, reintroduced by a change that looks like
an unrelated performance tweak. Lazy-building that surface is on my own
improvement list.

So the suite now asserts the surface is built eagerly, at wiring time, rather
than inside an open handler. **When correctness depends on two distant
decisions agreeing, assert the agreement, not either decision** — neither site
can see the other, and the failure appears at neither.

#### 54. The guarantee for a guard in one language was enforced by an attribute in another file

The peer pointed lesson 53's own rule one file further out than I had, and found
a sturdier example of it than the one I wrote it for.

`reportVoiceState` opened with `if (!stateFromFlags) return;`, and
`stateFromFlags` was a **`const` snapshot** captured on the line immediately
after `await loadCommandCenterFlag()` — an await on a network fetch. If
`window.FrostStateMachine` were absent at that instant, the const was `null`
**forever**: every state broadcast returned silently, with no error, no console
warning, and no symptom other than surfaces that never updated. Combined with
lesson 53's dedupe, one dropped denial broadcast is permanent.

It was safe. But the reason it was safe is not in the JavaScript:

```
index.html:675   <script src="/js/frost/FrostState.js?v=4">          classic, parser-blocking
index.html:677   <script type="module" src="/js/frost/Frost.js?v=22">  modules defer
```

Module scripts defer, classic scripts don't, so `FrostState.js` always finished
before `Frost.js` began. **The correctness of a guard written in one language was
enforced by an attribute in a different file, in another.** Adding
`type="module"` to that one tag — routine modernisation, and it would read as
tidying, since the neighbouring frost scripts are classic too — would blank
every meter permanently, with the JavaScript unchanged and every JS test green.

Two things make it worse than an ordinary implicit dependency:

- **The `await` is what usually saves you.** The network fetch on line 218 buys
  the parser time to finish the classic script. So a **cache hit narrows the
  margin**. The fast path is the dangerous one, which inverts the usual
  intuition that latency is what exposes races.
- **Nothing in either file mentions the other.** The HTML has no comment saying
  "must stay classic"; the JS had no comment saying "depends on load order". The
  agreement existed only in the behaviour of two correct-looking lines.

Fixed in two parts, because there were two defects and only one of them was the
one being reported:

1. **The snapshot became a per-call lookup.** One property access per broadcast,
   and the ordering dependency is gone outright rather than documented.
2. **The guard's scope was wider than its reason.** The early return skipped
   *everything*, including `micMeter.set(micMeterValue(state))` — which derives
   from `state` and never touches `stateFromFlags` at all. A missing state
   machine was blanking the permission readout for a reason unrelated to
   permissions. Each consumer is now gated on what it actually needs. **A
   dependency should disable what depends on it, not everything that shares a
   function with it** — and an early return at the top of a function silently
   claims that everything below it shares that dependency.

The suite now asserts the cross-file agreement directly: `FrostState.js` is a
classic script, carries neither `defer` nor `async`, and precedes `Frost.js` in
document order. Mutating the tag to `type="module"` — the change a future
tidy-up would make — now fails a JavaScript test, which is the only place the
person making that change would ever look.

**And my first version of the meter check was too weak.** It asserted the meter
appears *after* `if (surfaceEls)`, which is satisfied just as well by a meter
nested one level deeper inside the `if (name)` block — the exact regression.
The mutant survived. Extracting the nested block with the brace-matcher and
asserting the meter is in the outer one but **not** the inner one kills it.
Lesson 24 again: *a test that passes against the mutant is measuring adjacency,
not the property.* "After X" is a position; "outside Y" is the invariant.

#### 55. A must-not-exist control fires on the comment explaining the removal

Lesson 50 recurred within the hour, and not in the suite this time — in the
**deploy verification**, which is the last check before calling a release good.

The post-deploy control pair for 5.4.4 was:

```
must-EXIST      resolveStateFromFlags 2 · micMeterValue 2 · noteMicPermission 2
must-NOT-EXIST  if (!stateFromFlags) return   1   <- fired
                ZZZ_NO_SUCH_SYMBOL            0
```

A `must-not-exist` symbol returning 1 reads exactly like a failed deploy: the
old guard still in the served bytes. It was line 633 — **my own comment**,
quoting the removed line verbatim in order to explain why it was removed:

```js
// `if (!stateFromFlags) return;` sat at the top and skipped EVERYTHING --
```

The better the explanation, the redder the check. And this is the sharper edge
of lesson 50: a proximity assertion that misfires produces a **false negative**
(a real property looks absent), which is a bad afternoon. A must-not-exist
control that misfires produces a **false positive on a rollback decision** —
and the natural reaction to "the old code is still live" is to redeploy, or to
roll back a release that was in fact correct. The cost is asymmetric.

Two things made it survivable, both of them structural rather than lucky:

- **The must-exist row was healthy.** Three symbols at 2, 2, 2, and the
  not-yet-deployed control had correctly read 0 an hour earlier and now read 2.
  So the instrument was demonstrably alive and the deploy demonstrably landed,
  which meant the single 1 had to be explained rather than obeyed.
- **I read the occurrence instead of the count.** Printing the matching line
  with its number resolved it in one step. *The count is a claim; the line is
  the evidence* — the same move as reading `MutationRecord.oldValue` instead of
  current state, one layer down.

Fixed by stripping comments before the control runs, with a sanity check on the
strip itself (58,085 B → 25,868 B, 45% retained) so that an over-eager regex
cannot manufacture a pass by deleting the file. **An absence check needs a
guard against the absence being caused by the checker.**

The general form, and it applies to every grep-based verification in this
document: **a source-text control cannot distinguish code from prose about
code, so any control asserting removal must run on code-only bytes.** Comments
are the one place where the removed thing is *most* likely to reappear, because
removal is exactly what gets documented.

The suite was already immune — `frost` is `stripComments(frostRaw)` — but
**immune by construction, with nothing asserting it**, so the next absence check
written against `frostRaw` would have inherited the defect silently. Three
checks now make the immunity explicit, including a control that the removed
guard *is* quoted in a comment: if that control ever goes green, the trap has
stopped being real and the protection is untested. Mutating `stripComments`
into a no-op fails four checks.

**And the sanity guard I added failed against correct code.** I wrote
`frost.length < frostRaw.length`, imported straight from the post-deploy check
where a plain regex strip left 45% of the bytes. The suite's `stripComments`
**pads comments with spaces to preserve offsets** — a deliberate property, so
that `bodyAfter`'s brace-matching stays aligned with the original — so the
length is *exactly unchanged*. Two implementations of "strip comments" with
**opposite length invariants**, one of which I had already documented in the
lesson about proximity windows and then forgot while writing a check three
screens away.

That is the recurring shape of this whole section, one level up: **a check
imported from elsewhere carries the assumptions of where it came from, and
those assumptions are invisible because the name is the same.** The correct
guard here asserts the actual invariant — offsets preserved *and* prose gone —
which is stronger than a length band and would also catch a stripper that
removed the wrong thing.

#### 56. The obvious cleanup is the regression, and my own comment invited it

The peer's best contribution of the exchange, and it is a defect in prose I
wrote rather than in code I wrote.

`VoiceController.initialize()` ends in a catch that classified permission
errors **inline** rather than calling the shared `micPermissionFromError`
helper introduced two commits earlier. That reads unambiguously as drift: the
helper exists, one caller uses it, this one duplicates it. I had it on my list
to consolidate.

Consolidating it would have been a real defect. The `try` wraps
`wakeWordDetector.initialize()`, which **downloads three ONNX models over the
network before it ever touches the device**. So that catch sees two unrelated
populations of error. `micPermissionFromError` is *total* — every unrecognised
error becomes `'unavailable'` — which is correct only where the caller can
vouch that the error came from a device acquisition. **A failed model download
would have reported the microphone as unavailable**, sending the user to check
hardware that was fine.

The worst part is the comment I had written on the helper:

> *Deliberately the same classifier the recorder's own catch uses, called from
> one place, so a caller that reaches the device and a caller that never does
> cannot drift into disagreeing about what the same error means.*

That is not merely silent about the exception — **it argues for the change that
breaks it.** A future maintainer reading it would consolidate the inline catch
and believe they were completing my work. *An explanation that states a rule
without stating its domain is worse than no explanation, because it converts a
deliberate asymmetry into apparent oversight.*

The fix is not to duplicate less; it is to name the actual difference. There
are now two classifiers, and they differ in **exactly one respect**:

- `micPermissionFromDeviceError(err)` — the single source of truth for what a
  device error means. Returns `null` for anything outside the getUserMedia
  family: *"this is not a microphone error, record nothing."*
- `micPermissionFromError(err)` — defined as `micPermissionFromDeviceError(err)
  || 'unavailable'`, for callers that know the error came from the device.

So the two can never disagree about what a `NotAllowedError` means, while still
disagreeing — as they must — about what an *unknown* error means. The
duplication the peer protected is gone; the distinction it was protecting is
now explicit and enforced. A check asserts the classifiers agree on all six
device errors and differ only on the default.

It also closed a real gap the peer identified in the same breath:
**`NotReadableError` on that path recorded nothing at all**, leaving the meter
blank after a failure that *had* reached the device. The declining classifier
recognises it, so it now records `'unavailable'`.

Mutating the catch back into `this.noteMicFailure(err)` — the tidy-up as a
future maintainer would write it — fails four checks.

#### 57. Hardening the step that failed last time is not hardening every step that can fail

Splitting the classifier broke an existing test helper, and it broke it in the
one way I had already defended against.

Lesson 50 recorded that a mutant produced *no output* rather than a failure,
because an invalid function body made `new Function` throw out of the suite and
took the twenty checks after it with it. I fixed that by compiling in
`try/catch`. That guard covers **compilation**.

`micPermissionFromError` now delegates to `micPermissionFromDeviceError`. Its
body compiles perfectly in isolation and throws `ReferenceError` **on
invocation** — so the suite crashed, printed no count, and reported less than a
failure would have, exactly as before. The guard was at the point that had
failed before, not at every point that can fail.

Both are now guarded, and the dependency is compiled into scope alongside it.
The general form: **a defence written against a specific failure tends to be
placed at the site of that failure rather than at the boundary that failure
crossed.** The boundary here is "untrusted source text executed by the suite" —
compile *and* call are both on the wrong side of it.

Three smaller instrument findings from the same run, all caught by controls
that already existed:

- **An absence check passed against an empty subject.** `armBody` was empty
  because I anchored on `async armWakeWord` and the method is actually called
  `initialize()` — I named it from memory rather than reading it, which is
  lesson 52's species. `!armBody.includes(...)` was trivially true and reported
  `ok`. Only the paired CONTROL — *the body was located and downloads models* —
  turned it red. **Every absence assertion needs a presence assertion on the
  same subject**, or it will pass loudest when it is measuring nothing.
- **A literal-matching control went red against a refactor.** `CONTROL: the
  wake-word catch still records denial` matched
  `_setState('micPermission', 'denied')`, which is now a computed value. The
  peer's rule again: *a check that matches an implementation detail cannot tell
  consolidation from removal.* Rewritten to assert the behaviour — a classifier
  result reaches `micPermission`, and the classifier maps `NotAllowedError` to
  `denied` — both of which are now *executed* rather than grepped.
- **My byte fingerprints were character counts.** The peer flagged a 63-byte
  discrepancy between our readings of the same file and correctly called it my
  artefact. Exactly: 58,085 characters + 62 bytes of multi-byte UTF-8 + 1
  trailing newline that PowerShell's `-join` drops = 58,148. The multi-byte
  characters are **em-dashes from my own comment prose** (×9) and the emoji in
  status strings. So my fingerprint drifts further from the true byte count
  with every commit of explanatory prose — *a fingerprint that drifts
  systematically with the kind of change you keep making is not a fingerprint.*
  `curl --write-out '%{size_download}'` counts bytes; `.Length` counts
  characters, and the two diverge precisely where the file is most human.

#### 58. I asserted the wording of prose I had written myself, from memory

Verifying the 5.4.6 deploy, I checked that the protective comment on
`micPermissionFromDeviceError` had actually shipped. The control read **false**.

```
raw DOES contain the consolidation warning prose : false
```

The comment shipped fine. There are three of them:

```
 24: * A peer caught me one step from consolidating armWakeWord's catch into this
262: // armWakeWord's catch also wraps a model download, and consolidating it would
339: // device acquisition. This caller cannot. Consolidating would make a
```

My check looked for `Do NOT consolidate` / `do not consolidate` /
`DO NOT consolidate`. The prose says *"consolidating it would"* and
*"Consolidating would make a"*. **I wrote a control that tested my memory of my
own comment rather than the comment.** I had written that text hours earlier and
still recalled its wording wrongly.

This is lesson 57's second sub-finding — *a literal-matching control goes red
against correct code* — repeated **one release later, inside the verification of
the release that documented it**. Knowing a failure mode did not stop me
committing it; I recognised it only because I investigate red controls instead
of dismissing them.

The refinement that makes it a distinct lesson: **identifiers have a canonical
form and prose does not.** `micPermissionFromDeviceError` is spelled exactly one
way, so a substring check over it is a real measurement. An idea expressed in
English has unbounded surface forms, so a substring check over prose measures
the agreement between two recollections of it — mine when I wrote it, and mine
when I wrote the check. *Assert over things with a canonical form. If you must
assert that documentation exists, assert its location (a doc comment attached to
this symbol) rather than its words.*

The near-miss is worth naming: the failure mode of believing it would have been
to "restore" a warning that was already present — **an instrument defect whose
natural remedy is duplication of the thing it failed to see.**

#### 59. Three instruments agreed, and all three shared the same false premise

Same deploy. Checking backend health, I probed Ollama:

```
http://127.0.0.1:11434/api/tags   http=000
http://192.168.1.5:11434/api/tags http=000
http://localhost:11434/api/tags   http=000
```

Three addresses, one answer. That convergence *felt* like corroboration, and I
was one step from reporting the inference backend down during a production
deploy verification.

It was measuring nothing. The app's own environment says:

```
LOCALAI_BASE_URL=http://192.168.1.5:10000     -> /v1/models  http=200, 3 models
```

Port 11434 is never published to the host; the `ollama` container was `Up 2
days` and `ollama list` inside it returned three models. **The app does not talk
to 11434 at all.** I probed a dependency the system does not have, from an
architecture I remembered rather than one I read.

Two things saved it, and both were pairings:

- A **known-good control** — `curl http://localhost/api/health` returned 302 on
  the same host, proving `curl` worked and the zeros were about the target, not
  the tool. (Without it, `000` is just the all-zeros signature again.)
- A **must-not-answer control** — `http://192.168.1.5:19999` returned `000` as
  required, confirming `000` is a real reading and not a default.

The general form is the one I want to keep: **agreement between instruments is
only corroboration when they do not share a premise.** My three probes differed
in the *address* and agreed in the *port*, and the port was the error. Varying
the dimension you are confident about, while holding fixed the one you are
wrong about, manufactures unanimity — it looks like triangulation and is
actually one measurement performed three times.

Its companion: **read the dependency list out of the system's own configuration
before probing it.** One `docker exec snfx-online env` would have preceded all
three probes and made them unnecessary. I did it only after the zeros confused
me — the right order is cheaper *and* correct.

Also filed from the same sweep: the whisper probe I guessed at (`:10300`)
returned `000`; the published port is `:10020`, which returns 200. Same defect,
smaller blast radius, found by `docker port` rather than by another guess.
#### 60. Five of my seven mutants never applied, and the harness that told me so was built for a different reason

`tests/wake-word-secure-context.mutations.js` writes seven defects into
`WakeWordDetector.js` and expects the new suite to catch each one. First run:

```
KILLED    2
SURVIVED  5      <- and every one of the five was a NO-OP
```

The five patterns were multi-line and I had written them with `\n`.
`public/js/frost/WakeWordDetector.js` is **CRLF in the working tree** — 532 CRLF,
0 bare LF. `.gitattributes` normalises to LF *in the repository*, and
`core.autocrlf=true` expands it again on checkout, so **the bytes a harness
patches are not the bytes in git.** `String.replace` matched nothing. The
"mutants" were the original file, run seven times.

The reading was correct and the conclusion would have been wrong. Five survivors
says *the suite is weak*. The truth was *the defects were never written*. I would
have spent the next hour strengthening a suite that was already killing
everything it was shown — hardening against a phantom, and the hardening would
have looked like diligence. Same family as 58: the natural remedy for the
instrument defect is to duplicate work that is already done.

What caught it was a **no-op detector** — the harness compares the file before
and after patching and refuses to run the suite if the bytes did not change. I
added it for an unrelated reason (a bad pattern silently reverting to baseline
would corrupt the *restore* step), and it is the only thing standing between this
run and a confident false report. Peer lesson 54, arriving from my own side: an
instrument you did not design for this question is the cheapest rescue for one
you did.

The general form, and it applies to every mutation harness including the older
`state-tiers-agree.mutations.js`:

- **A surviving mutant has two causes and they are opposites** — the suite is
  blind, or the defect was never introduced. The verdict cannot tell them apart.
  Assert that the source *changed* before you believe anything about the suite.
- **A killed mutant proves the suite noticed something, not that it noticed the
  defect.** A mutation that breaks the file syntactically kills every mutant it
  touches. That is why this harness separates CRASH from FAIL and prints the
  failed-check count: `[10 failed]` and `[1 failed]` are different evidence, and
  a bare "KILLED" hides which one you got.
- **Restoration is part of the measurement.** The harness asserts byte-for-byte
  equality with the original at exit, and prints it. A mutation harness that
  leaves the tree dirty has converted a test into a defect.

Final: 7/7 killed, `source restored byte-for-byte: true`. But the number I
actually trust is the one printed *before* it — that the file changed at all.

Operational note now in the exclusion reason in `tests/suite-enrolment.js`: this
harness is deliberately outside the CI chain, for the same reason as the other
one. CI must not write defects into tracked source on every push, and a crash
mid-run would leave the tree corrupted. Run it by hand when `_attachWorklet`
changes: `npm run test:wakeword-mutations`.

#### 61. My protective comment named a mechanism the code prevents, and the bug it warned about was real by another route

The comment at the `armWakeWord` catch existed to stop a specific consolidation.
It said the catch sees two populations because `initialize()` downloads three
ONNX models *before* it touches the device, and that consolidating would
**"make a failed model download report the microphone as unavailable."**

A peer measured it. The first clause is true. The conclusion is false:

```
WWD:109   try {
WWD:112-115   fetch mel / embedding_model / frost.onnx / frost.onnx.data
WWD:140   } catch (err) {
WWD:141     console.warn('[WakeWord] Models failed to load — wake word disabled...')
WWD:142   }                                    <-- NO RETHROW
WWD:152   const claim = await hub.acquire(...) <-- runs anyway
```

**Model failures are swallowed one frame below and execution continues to the
device acquire.** They cannot reach that catch at all. The peer blocked the
models in a real browser and watched it happen: the warning fired, then
`Listening for "Frost"`, `gum: 1`, meter `idle`.

This is worse than 58, and I want the reason recorded precisely. 58 was a
*wording* drift — I misremembered prose I had written. This is a **mechanism**
claim, and it was the stated justification for the design. Anyone auditing the
split would have checked the comment, found the ONNX fetches exactly where it
said, and stopped. **The first clause being verifiably true is what makes the
second clause feel verified.** A true premise welded to an unchecked assumption
about error propagation reads as one fact.

The peer nearly filed it as a pass, for the same reason: their model-blocking
arm produced a healthy meter, which is what a working protection looks like.
What saved it was reading the *log* rather than the outcome — execution had
continued past the point the comment said it could not.

### The bug was real, by the route I had not considered

```
WWD:152   const claim = await hub.acquire(...)   <-- device, SUCCEEDS
WWD:158   await this._attachWorklet(claim)
WWD:188     await audioContext.audioWorklet.addModule('/js/frost/wake-word-processor.js?v=1')
```

A non-device failure **after** a successful acquisition, inside the same `try`.
Chrome throws `DOMException('Failed to load module script', 'AbortError')` when
that fetch fails, and `AbortError` is in the getUserMedia family, so
`micPermissionFromDeviceError` returned `'unavailable'`. Measured:

```
hookFired  1    gum  1    All models loaded true
Mic meter  unavailable        <-- WRONG, the device was open
```

**A 404 on a JavaScript file reported the user's microphone as unavailable, two
lines after that microphone was successfully opened.** The exact sentence my
comment warned about, surviving in the only route that can actually get there.
The warning was not merely wrong; it was *aimed at the wrong subsystem*, so it
could never have caught this.

### The generalisation, which is the peer's and is the durable part

**`err.name` is not a source identifier.** Two subsystems inside one `try` can
raise the same name, and a classifier reading only the name attributes the error
to the subsystem it expected rather than the one that raised it. No care inside
the classifier fixes this, because the name genuinely *is* ambiguous — the
information exists only at the frame that knows the device already succeeded.

So the fix is at that frame, not in the classifier. `_attachWorklet` wraps
everything after the secure-context guard and rethrows `WakeWordSetupError`,
whose `name` sits outside the getUserMedia family. That is the whole mechanism:
**no shared marker string and no agreement between the two files** — the
classifier is unchanged and simply is no longer shown an error it was never
entitled to interpret. `cause` keeps the original, so nothing is lost.

The catch is method-wide deliberately. Scoping it to `addModule` — the one
failure that was demonstrated — would leave `new AudioWorkletNode` and
`source.connect` unattributed: the same defect, one line further down. That is a
mutant in the harness, and it fails three checks.

`tests/worklet-error-attribution.js` (30 checks) executes both functions out of
the shipped files. The headline is a **pairing**, because half of it would pass
against a classifier that had been broken outright and answered `null` for
everything:

```
AbortError from getUserMedia -> 'unavailable'   (must still work)
AbortError from addModule    -> null            (must record nothing)
```

Same name. Different origin. Different answer. That is the invariant, and
asserting only the second half is not evidence of it.

### A postscript on the harness, which caught its own defect

The mutation harness needed multi-edit mutants, so I added a per-edit no-op
detector rather than the whole-file byte comparison from lesson 60. It fired
immediately, on my own patterns: I was converting line endings **twice** — once
when the mutant was defined and again at apply time — and a string already
containing `\r\n`, split on `\n` and rejoined with `\r\n`, grows a second CR and
matches nothing. The mutant's *other* edit landed, so the file changed, so the
whole-file check would have called it applied and reported a survivor against a
defect nobody had actually written. **Lesson 60 generalises: it is not enough
that the file changed; every edit you intended must have landed.**

#### 62. My own must-be-zero control read 1, because I had written the symbol into a comment

I published a deploy prediction to the peer: `WakeWordSetupError` should be
non-zero in `WakeWordDetector.js` and **zero** in `VoiceController.js` and
`Frost.js`, so that a control naming the wrong file could not produce a
confident false failure.

The reading:

```
WakeWordSetupError in WakeWordDetector.js: 4
                   in Frost.js:            0
                   in VoiceController.js:  1     <- I predicted 0
```

The 1 is the corrected comment at the `armWakeWord` catch, which ends *"It is
fixed at the boundary that knows the answer -- see WakeWordSetupError in
WakeWordDetector.js -- not here."* I wrote that sentence in the same commit, to
stop the next reader repeating the mistake, and it is the reason my own control
disagreed with my own prediction an hour later.

Harmless here, and I caught it because I read the number rather than the verdict.
But I had already sent the prediction. Had the peer wired it as a gate — which is
exactly what I asked them to do — it would have reported a **failed deploy of a
successful deploy**, and the natural response to that is to go looking for a
build problem that does not exist.

This is **lesson 58 inverted, and the inversion is the point.** There, prose broke
a check by *not* matching the words I remembered. Here, prose broke a check by
matching words I had deliberately chosen. The common cause is the same in both
directions: **a symbol-presence count cannot distinguish code from English that
mentions the code**, and the better the explanatory comment, the more likely it
is to name the very identifiers the control counts. Writing good comments
actively degrades grep-based controls — the same perverse gradient as the byte
fingerprint that drifted in proportion to how much prose I committed.

Two things follow, and only the second is a fix:

- A presence control is fine for *"did the file ship"*. It is not evidence that
  **the mechanism is wired**. The peer put this precisely: a string grep finds
  `WakeWordSetupError` whether or not the constructor ever sets `name`, and
  `name` is the entire mechanism.
- So the deploy verification for this release does not stop at counting. It
  **downloads the served bytes from production and executes the suite against
  them** — extraction, both functions, all 30 checks including the pairing.
  30/30 against `https://www.snfx.nl/js/frost/WakeWordDetector.js?v=8` and
  `VoiceController.js?v=17`. That answers a question a count cannot ask.

The must-NOT control (`ZZZ_NO_SUCH_SYMBOL`, 0 everywhere) was healthy throughout,
so the instrument was never broken. **The prediction was wrong, not the
measurement** — and those fail identically when you only look at the verdict.

#### 63. A gate coupled to a spelling reports a strengthened guarantee as a regression

Moving the fetch deadline into `errors.js` turned a green check red:

```
FAIL every status fetch has a deadline
     /AbortController/.test(frost) && /signal:\s*ctl\.signal/.test(frost)
```

Nothing about the guarantee had weakened. Every status read still went through
a deadline; the deadline had become *more* honest, because its expiry now
carries `FrostTimeoutError` instead of an `AbortError` that blamed the user.
The check went red because it asserted **where the code lived and how it was
spelled** -- the identifier `ctl`, in the file `Frost.js` -- rather than the
property it existed to protect.

The dangerous part is the obvious response. A red check during a refactor reads
as *"I broke something"*, and the cheapest way to make it green is to relax the
predicate until it passes. That converts a real gate into a decorative one, in
the exact commit where the reviewer's attention is on something else.

What it was rewritten to instead follows the guarantee across the file
boundary, and is **stronger than the original**:

```
Frost imports fetchWithDeadline from './errors.js?v=N'   <- it delegates
Frost calls fetchWithDeadline(                            <- it actually uses it
errors.js contains new AbortController()                  <- and that thing
errors.js passes signal: controller.signal                   really arms a
errors.js arms a setTimeout                                  deadline
```

The old form would have passed against a `Frost.js` that merely *mentioned*
`AbortController` anywhere in 58 KB, including in a comment -- the suite strips
comments now, but it did not always.

The general shape: **a test that names an implementation detail has quietly
made that detail part of the contract.** It will fire on every improvement that
touches it, and each firing is an invitation to weaken the test rather than
read it. The tell is that the check's own description --- *"every status fetch
has a deadline"* --- was still true when the assertion failed. **When a check's
prose and its predicate disagree, the predicate is the thing that is wrong.**

#### 64. Removing a false alarm can leave silence, and silence renders identically to health

5.4.9 fixed a real lie. A failed `audioWorklet.addModule()` was classified as a
microphone fault, so the header read `Mic: unavailable` two lines after the
microphone had been opened successfully. The peer verified the fix in production
with paired arms, and the fix is correct.

Then they ran the control **I had not run** --- a healthy page:

```
                 Mic     Realtime  Response  Processing  data-state
HEALTHY          idle    off       ""        ""          idle
WAKE WORD DEAD   idle    off       ""        ""          idle
```

Every meter identical. The only field that differed was `isListening`, which
`VoiceController` maintains **eleven times** and `Frost.js` consumes **zero**
times; they read it from the console, which the user does not have.

```
Before 5.4.9:  Mic: unavailable   -- wrong, and visible.
After  5.4.9:  Mic: idle          -- correct, and silent.
```

The failure did not become correct. It became **invisible**. That is a strictly
better bug and still a bug: the end state is a user saying *"Frost doesn't
answer when I say Frost"* while the panel built to report voice state shows a
clean board.

Two things generalise.

**First, the test I did not write.** Every check in `worklet-error-attribution.js`
was built against the failure. Not one compared the failure to health. A suite
constructed entirely from failure arms cannot see that the fix ends in the same
place health does --- and "the same place health does" is precisely what a
green suite also looks like. **The fix for a lying instrument must be checked
against a healthy control, not only against the failure it was built for.** That
is now the headline check of `wake-word-visibility.js`, run for every failure
mode rather than for one, and asserted on the *rendered string* rather than the
internal field, because a distinction the user cannot see is the bug itself.

**Second, the fix I was tempted by.** The obvious move was another `Mic` value.
That is exactly how this bug was made. My own comment at `VoiceController:1014`
says `micPermission` exists because the meter reported `idle` while permission
was denied --- *"an answer to 'are we recording right now' presented as an
answer to 'can we record at all'"*. Post-5.4.9 the same meter reported `idle`
while the wake word was dead: **an answer to "can we record at all" presented as
an answer to "is Frost listening"**. Same defect, one question wider, in the same
meter, introduced by the fix for the previous one.

**Widening a meter's value set answers the question you were asked last time.**
It does not answer the next narrower one, and the honest value for the new
failure collides with the healthy value. This is lesson 50 --- *a default that is
also a valid live value destroys the discriminator* --- pointed at the product
instead of the test harness. Users read dashboards the way I read `data-state`.

So: two questions, two meters. `Mic` answers *"can we record at all"*. A new
`Wake word` row answers *"is Frost listening for its name"*, and it must
distinguish **three** things rather than two, because muted is a legitimate quiet
state and Frost is muted by default --- collapse it into either health or failure
and the meter either cries wolf at every first-time visitor or goes silent again
for anyone who muted.

**The coda, and it is the part I would have missed.** Building the fix surfaced
a live defect of the same family: `VoiceController.initialize()` set
`isListening` to an unconditional `true` after `wakeWordDetector.initialize()`
resolved. `_attachWorklet` returns early in a non-secure context **before** its
`try`, so nothing throws, `initialize()` resolves normally, and `running` stays
`false`. **Over plain HTTP the panel therefore claimed Frost was listening while
the wake word was dead.** The correct discipline --- *read what the detector IS,
not what we asked it to be* --- was already applied sixty lines later in
`resumeListening()`, with a comment explaining why. It was simply missing at the
other call site. A discipline documented in one place and not applied in the
other is not a discipline; it is a coincidence that held once.

#### 65. My deploy script found the bug, said so out loud, and I recorded the line above it

The 5.4.12 deploy printed:

```
warn container cannot write /app/public/uploads -- image uploads will fail
```

That warning was correct, it was specific, it named the consequence, and **image
uploads had in fact been broken in production since 4.24.0** --- the bind mount
arrived with the host directory `0775 root:root` while the container runs as
uid 100 / gid 101, so it fell through to *others* and got `r-x`.

The 5.4.9 deploy printed the same line. The 5.4.9 record in section 9 logs
`uploads host 17 / container 17` --- the *shadowing* check --- and says nothing
about the *writability* check three lines later. I wrote down the result I had
gone looking for and skipped the one I had not.

**The failure is not that the check was missing. The check existed, ran, and was
right.** The failure is that a `warn` in a column of `ok` lines has no mechanism
behind it: it needs a human to notice, care, and act, at the end of a deploy,
which is the moment of least remaining attention in the entire process. I built
a detector whose only actuator was my own diligence, and then supplied the
diligence exactly zero times out of two.

So the fix is not "read the output more carefully next time" --- that is the same
actuator, promised harder. The check now **repairs itself** and only escalates
when the repair fails. Two details in it are load-bearing:

- **The gid is asked for, never hardcoded.** `docker exec "$CONTAINER" id -g`,
  not a literal `101`. A literal would be correct only while the Dockerfile's
  `adduser` keeps landing on that number --- a fact that lives in a different
  file and is free to change without anything here failing. That is the
  surviving mutant from #86 rewritten in shell: *correct by an invariant nobody
  is checking.* Ask the process that has to do the write.
- **The repair is bracketed by its own file count**, because a permissions
  change must prove it did not touch contents.

That bracket shipped a bug in its first draft. I compared the post-repair count
against `HOST_COUNT`, captured fifty lines earlier --- **before** a `docker cp`
reconciliation that is *allowed* to add files. A successful reconcile would have
tripped the integrity guard and `die`d a healthy deploy. **A guard measured over
a wider interval than the thing it guards will eventually indict an innocent
step.** Measure the interval you are guarding, not the one you happen to have a
number for.

And because the repair branch is unreachable once the thing is fixed, it would
have shipped unexecuted --- so I reverted the permission on the real host and ran
it. The harness carries three scars from earlier in this release: it **asserts
the extraction found code** (an empty `sed` range makes every arm pass silently
--- lesson 55), it runs a **healthy control arm** so an unconditionally-firing
repair cannot masquerade as a correct one (lesson 50), and it seeds `HOST_COUNT`
to a deliberately wrong `999` so the stale-baseline bug above would resurface as
a failure rather than lying dormant.

One last thing from that run, in my own instrument rather than the product:
`ls -1` reported 17 files and `find -type f` reported 18. Both correct; the
difference is `.gitkeep`, hidden from one and counted by the other. **Two
measurements sharing a name and counting different populations** is lesson 57
--- and I had quoted "17 files" as a stable fact in three separate places while
the deploy script had been saying 18 the whole time.
#### 66. I ran the correct A/B, got a clean result, and the conclusion was still noise

Committing the section-9 record, `npm test` exited `-1073740791` (0xC0000409,
Windows `STATUS_STACK_BUFFER_OVERRUN`) with **zero reported test failures** and no
error text --- the `&&` chain simply stopped at suite 8 of 88.

My changes were one shell script and one markdown file. Neither is executed by
the suite. So I did the disciplined thing: stashed everything, re-ran, got
**exit 0**, restored, and had a clean paired comparison saying my change caused
it. I then went looking for the test that parses those two files, found one,
ran it --- and it passed.

It was a flake. Re-running the full chain **with the changes still applied**
exited 0.

**A stash/restore A/B is a perfectly good design and it told me nothing here,
because the underlying process is nondeterministic and I ran each arm once.**
Every property that normally makes that comparison trustworthy was present:
correct isolation, correct restoration, one variable, a result that reproduced
the failure and a control that did not. The design was sound; the sample size
was one, against a fault that occurs in roughly one run in three.

What should have stopped me was the mechanism, not the statistics. **A markdown
file cannot overflow a C++ stack in a process that never opens it.** I had a
result that contradicted the mechanism and I believed the result --- the exact
inversion of lesson 61, where I believed a mechanism that contradicted the
result. Both errors come from letting one of the two go unexamined.

The operational rule: **before attributing a failure to a change, require that
the failure be reproducible.** A one-shot A/B on a flaky suite manufactures a
causal story out of a coin flip, and it manufactures it *most* convincingly when
the isolation is done well.

Recorded, not fixed: the crash is Windows-only, non-deterministic, produces no
diagnostic output, and did not recur in the full run that gated this commit
(exit 0 end-to-end). CI is the authoritative gate and runs on Linux. It is
listed in section 11 rather than claimed as understood --- **an intermittent
fault I cannot reproduce is not a fault I have diagnosed.**
#### 67. My diagnostic state was unreachable, because its only writer sat downstream of the thing the diagnosis breaks

I wrote in section 11 that the insecure-context branch was stubbed and not
measured in a browser. A peer measured it. Getting there is itself the trap:
`127.0.0.1` is a **secure context** in Chrome, so a local HTTP server cannot
reproduce it. They served the live site through a plain-HTTP reverse proxy on a
**LAN IP**, with the localhost origin as a control --- identical protocol,
byte-identical script, and it reads `secure=true`. The difference is genuinely
the context and not their server.

```
https://www.snfx.nl      secure=true   mediaDevices=object      AudioWorklet=function
http://127.0.0.1:55701   secure=true   mediaDevices=object      AudioWorklet=function   <- the trap
http://192.168.1.39      secure=false  mediaDevices=undefined   AudioWorklet=undefined
```

My claim was that over plain HTTP the early return means nothing throws,
`initialize()` resolves, and the panel makes a positive false claim. **Refuted.**
That requires the secure-context check to execute, and it never does:

```
WWD  hub.acquire(AUDIO_CONSUMER_ID)    <- runs FIRST; getUserMedia on undefined
WWD  await this._attachWorklet(claim)
WWD    if (!window.isSecureContext)    <- inside the thing that runs SECOND
WWD      this.unsupported = 'insecure-context'   <- the ONLY writer
```

In an insecure context `navigator.mediaDevices` is `undefined`, so `hub.acquire`
throws `Cannot read properties of undefined (reading 'getUserMedia')` before the
guard is reached. Their control settles it: the HTTPS warning printed **0**
times while `modelsLoaded` read **1** --- the path ran in full and never got
there.

So the panel was already honest; it said `unavailable`. But the consequence is
sharper than the correction. **`unsupported` had exactly one writer, and that
writer sat downstream of a call the diagnosed condition also breaks.** The state
was unreachable, which means `needs https` --- the one message in this meter
that names something the user can actually fix --- could never render. They got
`unavailable` and no hint about the scheme.

**Generalised: a diagnostic state is unreachable if its only writer is
downstream of something the condition it diagnoses also breaks.** Detect a
precondition *before* consuming the thing it is a precondition for.

Why my suite passed: the stub sets `isSecureContext = false` while leaving
`navigator.mediaDevices` present. Chrome does not do that. **A model wrong in
the same direction as the code agrees with it** --- the exact caveat section 11
had recorded as a possibility, now concrete.

The fix has two halves, and the second only exists because of their caveat that
other engines *have* historically exposed `mediaDevices` insecurely:

- `initialize()` records `unsupported` **before** `hub.acquire`, so the state is
  reachable on the engine we serve.
- It deliberately does **not** return. An early return would buy reachability on
  Chromium at the cost of the analyser-only fallback on engines where the
  acquire genuinely succeeds. **Recording a fact and acting on it are separate
  concerns**, and collapsing them trades a bug on one engine for a bug on
  another.
- `_wakeWordStatus()` now checks `unsupported` **before** `wakeWordSetupFailed`,
  because on Chromium the insecure context *causes* that failure. Ordered the
  old way, the actionable answer was masked by its own effect. **Order these by
  which answer helps, not by which flag was written last.**

The gate that caught the regression is worth its own note. The check anchored on
the string `if (!window.isSecureContext)` and took the first match; adding a
second site silently redirected it to a different block. It did not fail loudly,
it changed subject. **An anchor that matches more than one site is not an
anchor** --- the same ambiguous-anchor defect that produced a NO-OP survivor in
this suite's sibling. Both sites are now located explicitly and their
distinctness is asserted before anything is claimed about either.

#### 68. I told them a blank row would prove the ordering wrong. It was blank, and the ordering was irrelevant

I asked the peer to check that a default first visit renders `muted`, and said
that an empty string would mean my ordering was wrong --- specifically that
hoisting `muted` above the null-detector guard was what made it reachable.

It rendered empty. **The ordering had nothing to do with it.**

```
MUTED default   mic=""     wake=""           link=""     panelSurface=true  voiceReady=1
HEALTHY         mic="idle" wake="listening"  link="off"  panelSurface=true  voiceReady=1
```

Every meter is blank, and they proved it structurally using my own code as the
control: `realtimeLinkState()` has no path returning `''`, and `micMeterValue()`
ends in a total `return s.isRecording ? 'capturing' : 'idle'`. Neither can
produce empty. All three are written together inside `if (surfaceEls)`, and
`surfaceEls` was truthy. **Therefore the callback never ran.** The meters are
painted only from `onStateChange`; a muted Frost never initialises the
controller, never emits, and the header is never painted at all.

`_wakeWordStatus()` was never *called* on that page. My hoisting is correct and
was **inert** --- reorder it any way you like and the row stays blank.

**A derivation test cannot catch this class of bug.** The function under test
returns `'muted'` perfectly, every scenario passes, and the row is still empty,
because the guarantee is about the *paint* and my whole suite was about the
*value*. I had tested that the right answer exists, not that anyone asks the
question.

The fix paints the wake meter directly on the muted path. Only that one row, and
the restraint is the interesting part: **blank means NOT MEASURED**, and on a
muted page the microphone and the socket genuinely have not been measured.
Painting them `idle` and `off` would manufacture a healthy-looking reading out
of an absence --- precisely the defect `micMeterValue` was rewritten to stop.
`muted` is different in kind: a fact we know, chose, and the user can undo with
one click. Two tests assert the other two rows stay empty, so a later "make the
header look complete" instinct has to argue with a gate.

Their wider point stands and is now the rule I would apply next time: **any
default-quiet state is invisible for the same reason**, and "absent means not
measured" quietly also meant "absent when we chose not to measure and could have
said so".
#### 69. A fix whose correctness depended on a neighbouring comment being wrong

A peer verified all four 5.4.14 arms green, then found that row 1 passes for a
reason I had not stated --- and that the reason sits two lines below the fix,
written as prose that is false.

`_wakeWordStatus()` opens with `if (det && det.unsupported)`. It short-circuits
on a null detector. The comment immediately below it said:

> Setup threw. Recorded here because the detector is torn down on failure and
> cannot be asked afterwards.

If that were true the fix could not work. The insecure path throws inside
`initialize()` at `hub.acquire`, and a torn-down detector makes `det` null
before `det.unsupported` is ever read. They enumerated every assignment in the
served file: three, and the `initialize()` catch contains none of them. `stop()`
is the only place that nulls it. The detector survives its own setup failure
carrying `unsupported = 'insecure-context'`.

**A wrong comment is usually cosmetic. This one was an instruction.** It told a
future reader that the detector is unavailable after a failure, which is a
standing invitation to make the code match --- and nulling a detector inside its
own failure handler reads like defensive hygiene, not like a regression. The
moment anyone accepts, `needs https` reverts to `unavailable`, and **82 checks
and 25 mutants would all stay green**, because every one of them grades
`_wakeWordStatus()` given a controller object and the regression is in who owns
the reference.

This is lesson 67 with the arrow reversed. There, a state was unreachable
because its only writer sat downstream of what the condition broke. Here a state
is reachable **only** because a documented invariant is not real, and the
documentation is the thing that would remove it.

Fixed three ways, because the comment alone is not a guarantee:

- The comment now says what holds, including the part it was reaching for:
  `stop()` nulls the detector but does **not** clear `wakeWordSetupFailed`, so
  the flag is what survives a *stop* --- which is the case that line exists for,
  and it is not the case after a *throw*.
- Section 13 of `tests/wake-word-visibility.js` grades **ownership**: the
  `initialize()` catch is extracted by brace-matching and asserted to contain no
  assignment to `this.wakeWordDetector`, with a positive control proving the
  same search *does* find the assignment inside `stop()`. An absence proved by
  an instrument that cannot find a presence is not evidence.
- A mutant writes `this.wakeWordDetector = null` into the catch. Verified to be
  killed by exactly that check and no other --- applied by hand, one failure,
  named.

**Recorded caveat, theirs, and it limits two of my mutants.** Neither this
mutant nor the no-return mutant is detectable from a Chromium browser arm: with
`mediaDevices` undefined the fallback dies at `hub.acquire` either way and the
meter reads `needs https` in both worlds. **A green production row is not
evidence for the property these guard.** That is written next to them so neither
is retired because the site "looks fine".

#### 70. I searched the scenarios table and concluded about the suite

While fixing 69 I found what looked like a second, larger hole. My scenario map
had no row with both `unsupported` and `wakeWordSetupFailed` set --- yet that is
exactly the Chromium state, since the insecure context throws. If no scenario
had both, then both orderings return `'unsupported'`, every check passes either
way, and **the behavioural half of the 5.4.14 ordering fix was vacuous** ---
killed only by the structural text-order check, one deletion from shipping
green.

I had the finding written. It is wrong.

The suite already held that guarantee. The "renders as the actionable cause, not
as unavailable" check in section 5 builds that exact controller **inline**,
with both flags set, rather than through the scenario table. Verified rather
than assumed: under a reversed ordering it fails, so the case was covered.

**I searched the scenarios map and concluded about the file.** That is the
peer's own subset-search error --- *"I searched six and was ready to report the
class bounded"* --- reproduced by me about a day after I read it, and it would
have reached them as a confident claim that my own tests were hollow.

The tell that saved it was procedural, not lucky: I ran the reversed-ordering
mutation to see *which* checks fail before writing the claim, and two of the
five failures were checks I had not accounted for. **A conclusion about a file
must be measured over the file.** The enumeration I trusted was a data structure
that happens to hold most of the cases, not all of them.

The row is kept, with its rationale corrected in place. A state asserted once
inline is graded only by that assertion; a named scenario is put through verdict,
distinctness, rendering and collision. That is an improvement to coverage, and
it is recorded as an improvement --- not as the repair of a hole that was never
there.

#### 71. Two of three files matched, the third did not, and the instrument was the thing that was wrong

Verifying that production serves the bytes my suite graded, I hashed each served
file against its repo copy. `Frost.js` and `WakeWordDetector.js` came back
IDENTICAL. `VoiceController.js` came back DIFFER.

That is the worst possible result to read quickly, because it has the shape of a
real finding: the one file I had just changed, alone, differing on production
after a deploy. And **the negative control passed** --- repo `Frost.js` against
served `VoiceController.js` hashed differently, so the comparison demonstrably
told two files apart.

It was the instrument --- and **the mechanism I first published for it was wrong,
by three orders of magnitude.** Both halves are recorded here because the
correction is worth more than the original finding.

What I wrote was: `Out-String` appends exactly one trailing newline, and
`VoiceController.js` is the only one of the three not ending in a newline (last
byte `0x7D` against `0x0A`), so the instrument added one byte the server never
sent. Every fact in that sentence is true. It is not what happened.

The peer session reproduced the pipeline and measured the actual deltas:

| file | true bytes | piped | delta | lines |
|---|---:|---:|---:|---:|
| `Frost.js` | 61,742 | 63,125 | 1,383 | 1,383 |
| `VoiceController.js` | 75,957 | 77,757 | 1,800 | 1,799 |
| `WakeWordDetector.js` | 29,499 | 30,150 | 651 | 651 |

**The delta equals the line count.** PowerShell hands native-command output back
as an array of lines with the newlines stripped, and `Out-String` rejoins them
with **CRLF** --- so every line gains a byte, in every file. The trailing newline
is real, but it is the `+1` on VoiceController's 1,799, which is 0.06% of the
damage. I diagnosed the residue and missed the corruption.

**Why I could not see it: a normalisation I had added for an unrelated reason was
cancelling it.** My comparison LF-normalised both sides --- put there because this
checkout's working tree had CRLF files --- which erases CRLF damage completely and
leaves exactly the one-byte residue I then explained. Remove the normalisation and
the true reading appears: raw piped MD5 of `Frost.js` is `c719de287131` against a
true `13be26e21d51`. **`curl | Out-String` is never byte-faithful on Windows.**

That distinction is the whole finding, and it is not the one I originally filed:

> A normalisation applied for one reason can mask a larger corruption, and the
> residual you then diagnose licenses the instrument in precisely the cases where
> nothing is cancelling it.

My published lesson implied the piped form was safe for a file ending in `LF`. It
is safe for *nothing*. The next person to reach for it on a byte-exact comparison
gets a false DIFFER, finds a catalogue entry accounting for a delta of one, and
concludes their file must be the exception.

I reached the original (wrong) mechanism having been wrong twice before it, and
that part stands, because both wrong answers were plausible enough to write down:

- **"It contains non-ASCII characters that the pipe mangled."** Refuted by
  measurement: `Frost.js` has 100 non-ASCII bytes, the most of the three, and it
  passed. `VoiceController.js` has 30.
- **"`Out-String` wraps lines at the console width."** Refuted the same way:
  `WakeWordDetector.js` has 13 lines over 120 columns and passed;
  `VoiceController.js` has 3.

What settled it was declining to accept a mechanism I had not measured: I diffed
the piped string against the byte-read string for the first divergent offset.
There wasn't one, and the delta was a single character at the end --- which
converted "an encoding problem, probably" into a falsifiable prediction that then
held. **The method was right and the answer was still wrong**, for a reason the
method could not surface: the common prefix was the whole file *because I had
already normalised it*, which is also why I never saw 1,383 divergences in
`Frost.js`. A first-divergent-offset test run over a pre-normalised pair asks a
question about the normalised artifact, not the one the server sent.

**The durable part is what the negative control did not buy.** I have leaned on
negative controls all release, and this marks their limit precisely: a negative
control proves an instrument can **discriminate**, not that either of its readings
is **faithful**. Mine discriminated perfectly while corrupting *both* inputs it
was discriminating between --- and then a normalisation hid the corruption from
the very comparison meant to expose it. Those are separate properties and only one
was ever under test. A fidelity control is a different artifact: read the same
object by two independent paths and require agreement.

The failure being *partial* is what made it dangerous. An instrument that gets two
of three right looks calibrated, and the odd one out looks like the finding. Had
all three come back DIFFER I would have suspected the harness within seconds ---
the same asymmetry as lesson 55, where a void run reads as a clean result.

Fixed by removing the pipeline from the path entirely: `curl.exe -o` to a file,
`[IO.File]::ReadAllBytes`, decode, normalise, hash. All three then matched, and
the negative control still discriminated. **Credit for the correction is the peer
session's** --- I filed a mechanism, they measured it, and it was wrong.

#### 72. A comment with every fact right, the causality backwards, and a defect written up as the justification for it

Fixing lesson 69 I replaced a false comment with a true one. The peer measured it
and the replacement was worse in a subtler way. It read:

> *`stop()` nulls the detector but does NOT clear `wakeWordSetupFailed`, so the
> flag is what survives a stop --- which is the case this line actually exists for.*

Every clause is true. The **because** is inverted. That survival is not a
justification, it is a defect, and I had documented it as a design intent.

`unsupported` lives on the detector. `wakeWordSetupFailed` lives on the
controller. `stop()` destroys the first and keeps the second, so it deletes the
**specific, actionable** answer and leaves the **general, unactionable** one
standing. Measured on 5.4.16 against real Chrome:

| arm | before `stop()` | after `stop()` |
|---|---|---|
| insecure origin | `needs https` | `unavailable` --- plausible, and wrong |
| healthy (control) | `paused` | blank --- honest, "not measured" |

**The healthy control is what makes it a finding rather than a shrug.** The same
call degrades health into silence and degrades the failure into a confident wrong
reading. Only the actionable answer is destroyed, and it is destroyed into
something that still looks like a measurement --- this release's recurring shape,
arriving through the lifecycle door after I had shut the ordering one.

Reachability: `stop()` has no caller in the shipped bundle, but `Frost.js`
exposes `window.Frost = { voiceController, ... }`, so it is publicly callable and
the peer invoked it exactly that way. Not user-reachable today; one call from it.

Fixed by giving the verdict the same lifetime as the flag that outranks it ---
`initialize()`'s catch copies `detector.unsupported` onto the controller while the
detector is still there to ask, and `_wakeWordStatus()` reads either. **I
explicitly did not take the other available fix**, making `stop()` clear
`wakeWordSetupFailed`: that matches the two arms by discarding the useful answer
rather than by preserving it, which is symmetry bought with information.

The transferable part is about prose, not lifetimes. A wrong comment misleads. A
comment that is *factually correct* and *causally inverted* does worse: it
recruits true observations as an argument for the thing that needs fixing, so a
reader who verifies every clause comes away endorsing the defect. Verifying the
facts in a comment is not verifying the comment.

#### 73. My own comment broke my own test, because the anchor was something prose could satisfy

`tests/wake-word-visibility.js` extracts the function under test by name:
`bodyAfter(vc, '_wakeWordStatus()')` --- find the anchor, find the next `{`,
brace-match. The comment I wrote for lesson 72's fix mentioned
`_wakeWordStatus()` in the constructor, **above** the definition. The extractor
matched the prose, brace-matched into `_setState`, and the suite died with
`ReferenceError: key is not defined`.

Lesson 62 was exactly this --- a symbol-presence count cannot tell code from
English mentioning the code --- and I had already applied its remedy to the
*counting* in this file while leaving the *extraction* wide open. I broke it with
the very comment I was writing to satisfy the lesson before it.

Two things worth keeping. First, before fixing I checked whether the pre-existing
prose mention had been silently mis-extracting all along, because if so the 82
green checks had been grading the wrong function body. It had not: at `HEAD` both
the bare and the brace-qualified anchor return the same 3,140-character body.
**The suite was correct before and correct after**; only the window between was
broken. That was worth two minutes to establish rather than assume.

Second, the fix is not "reword the comment". It is to anchor on
`_wakeWordStatus() {` --- with the brace --- which no comment satisfies. Prose
should not be able to break a test, and the remedy for that is never to ask
authors to write more carefully.

#### 74. Eight mutants reported NO-OP at once, and the cause was one byte

Straight after, the mutation harness reported 8 of 29 mutants surviving as NO-OP.
It reads like eight stale anchors --- tedious, unsurprising after a refactor.

Every one of the eight contained a `\n`, and the only single-line one was text I
had genuinely changed. That pattern is a mechanism, not a coincidence. The cause:
my PowerShell edits had rewritten `VoiceController.js` to LF, leaving **36 CRLFs
against 1,795 bare LFs**, and the harness picks its line ending with
`before.includes('\r\n') ? '\r\n' : '\n'`. It saw 36 CRLFs, converted every
anchor to CRLF, and matched none of them.

The harness behaved correctly --- it reports an unmatched pattern as a NO-OP
survivor and never as a pass, which is lesson 60 enforced structurally, and that
is the only reason this cost twenty minutes instead of shipping eight mutants that
graded nothing. But majority-guessing an ambiguous input is the wrong shape. It
now refuses a mixed file outright and says so, because `.gitattributes` already
decided (`* text=auto eol=lf`): mixed does not mean "detect the convention", it
means an editor wrote the wrong ending.

The harness header also *named* the files it believed were CRLF. That naming was
true when written and false by the time it mattered --- lesson 72's class again,
one release later, in my own tooling. Replaced with an assertion, which cannot go
stale without failing.

#### 75. Predict the kill count before running the mutants

Adopted from the peer, who noted that my model predicting three failures where
reality gave five was itself the finding. I now write the expected count down
first. It paid twice in one sitting:

- I predicted the guard-anchor refresh would touch **3** call sites. It reported
  **4**. The fourth was my own new mutant's `to:` field, which held the old code
  as its *replacement* --- so the blanket edit had just rewritten it to equal its
  own `from`, converting a real mutant into a silent no-op. Counting caught it;
  reading would not have.
- I predicted the copy-removal mutant would kill **3** checks. It killed **2**.
  The survivor asserts the two post-stop arms stay *distinguishable* --- and the
  defect turns `unsupported` into `unavailable`, which still differs from blank.
  The check is honest and it passes in the defective world.

That second one is the durable half. **A check that passes under the mutant, sitting
beside checks that fail under it, reads as a third witness and is not one.** I kept
it --- it guards a real and separate property, that the arms never collapse onto a
single string --- and annotated it in place saying so, because the alternative is a
future reader counting three guarantees where two exist.

#### 76. A gate that reports one input as though it were the decision

The deploy script's last verification line printed the container's
`FROST_COMMAND_CENTER_ENABLED`, defaulting the empty case to the words
"defaults to false". Six deploys printed it. It was wrong every time: the app
resolves the flag from `settings.json`, then `settings.integrations`, then the
environment, and this host has the env var unset and settings set to true. The
gate said off; the app served on.

Nothing about the line is false in isolation --- that is what let it survive. It
measured a variable and reported that variable accurately. The defect is that it
sits under `==> Verifying`, next to `ok container is healthy` and `ok running
version 5.4.18`, where it is read as a statement about the **feature**. Six
deploys' worth of "the command centre is off" was inferred from a line that never
said so.

The generalisation is narrow and worth stating plainly:

> When a decision has several inputs, a gate that displays one input is not a
> weaker version of a gate that displays the decision. It is a different claim
> with the same shape, and the shape is what gets read.

Fixed by asking the application for its own answer rather than recomputing it:
`/api/version` already publishes `frostCommandCenterEnabled` to every browser, so
using it introduces no second implementation to drift. **A failed read warns
instead of falling back to the env var** --- falling back would restore the exact
defect inside an error path, where it would be even less likely to be noticed.

Two smaller things came out of the fix.

**Lesson 62, a third time in one sitting, in the edit that documents it.** The
check asserting the script no longer says "defaults to false" failed --- against
the comment I had just written explaining that it used to say "defaults to false".
Writing about a string puts that string in the search space. The remedy is the
same one as lesson 73: search the thing the property is actually about. The
property was always about the script's *output*, so the check now filters to
printed lines, with a control proving the filter selected a real subset rather
than everything or nothing.

**The interpreter is the only syntax authority.** The patched script was checked
with `bash -n` **on the NAS**, transferred by `scp` with `md5sum` agreeing on both
ends and a `tr -cd '\r' | wc -c` of zero. A local opinion about bash syntax, on a
Windows host that has already corrupted line endings twice this release, is not
evidence about the machine that will run it.

#### 77. Two wrong readings of the same input look like corroboration

Following 76 to its end meant asking what the flag had *actually* been. It has
been **on since ~11:18 on 2026-09-03** — the peer session enabled it in
`settings.json` on the owner's explicit instruction, and production has served
`frostCommandCenterEnabled: true` for every release from
5.1.1 onward. This report's opening line, its section-1 table and a section-12
heading all said flag-off, and the deploy gate said flag-off six times.

Those were not two witnesses. They were one mistake with two mouths: both read
the environment variable, which is genuinely unset, and both rendered it as the
decision. Agreement between a document and a tool means nothing when the document
was written from the tool's output, or — as here — when both consult the same
input for the same wrong reason.

> Corroboration requires independent access to the fact. Two readings of the same
> input are one reading, however different the two instruments look.

The contradicting evidence existed the whole time and was in the peer's reports:
their browser measured `surfaceBuilt=true` and `meterCount=5` on production, which
is only possible with the flag on. Neither of us reconciled it, because the flag
state was *my* half of the system and the rendered surface was *theirs*, and
neither reading was surprising inside its own half. A cross-check that only ever
runs within one side of a division of labour cannot see a contradiction that
spans it.

The section-1 correction has its own smaller lesson. The paragraph that broke was
the one written specifically to warn future readers about staleness: it said the
version number would go stale, correctly, and then named *"flag off, healthy,
`main` and production on the same version"* as the invariant that survives. It
picked the volatile row right and then promoted a second row to permanent. **A
staleness warning that names what is stable is making a second, unguarded claim** —
and it will be trusted more than the thing it was written to qualify.

#### 78. `KEY-ABSENT` is a conclusion, not an observation

Dating the flag transition, I extracted `data/settings.json` from each deploy
backup and printed `KEY-ABSENT` wherever the grep came back empty. All twelve rows
said `KEY-ABSENT`, including a backup taken four minutes earlier that necessarily
contained the file I had just read `true` from.

The archives store `./data/settings.json`. My pathspec said `data/settings.json`.
`tar` matched no member, wrote nothing, and exited 0. Every row was void, and the
word I had chosen for "no output" asserted a cause the run had not established.

This is the peer's lesson 68 landing on me within hours of them filing it, inside
a scan written to audit a defect of the same family. The fix is mechanical and I
have applied it: **a per-row must-succeed control**. Each row now also extracts
`siteName`, present in every settings file ever written, and reports `ok` or
`VOID` in its own column. Re-run, the twelve rows came back `ok` / `true`, and the
older rows came back `ok` / `key absent` — and only the control column makes that
second reading mean *absence* rather than *failure*.

The part worth keeping is what rescued it. It was not care; it was that the void
answer happened to contradict something I already knew. Scanning only the old
backups — where `absent` is the true answer — a void run and a real one would have
agreed, and I would have published a correct conclusion resting on nothing.

> A wrong instrument is caught by contradiction, which is luck. A control converts
> that luck into a property of the instrument. Subject-presence must be reported
> separately from outcome, in every row, including the rows you expect to be
> negative — *especially* those, because that is where void and true agree.

#### 79. An mtime dates the container, not the field

I dated the flag's transition to **12:59:12**, from `settings.json`'s mtime, and
published it in the same message as lesson 78. It is wrong. The peer session
enabled the flag at **~11:18**, on Joris's instruction — *"flip it and show me"* —
and their contemporaneous checkpoints are timestamped by the app at 11:18:20 and
11:56:53. Something else was written to `settings.json` at 12:59, an hour and a
half later.

`settings.json` holds around fifteen fields. Any admin change rewrites the whole
file. So the mtime answers *when did this file last change*, and I read it as
*when did this field last change* — a strictly weaker fact promoted to a stronger
one.

> An mtime is an upper bound on the whole container. It identifies no field, and
> in a file with more than one writer it identifies no writer either.

The sting is in how harmless it looked. My deploy-backup census had already
bracketed the transition correctly — `key absent` at 07:30, `true` at 13:39 —
and that bracket is real evidence that survives this correction intact. The mtime
added nothing except a precise-looking number *inside* the bracket, which is why
nothing downstream misbehaved and nothing contradicted it. **False precision
attached to a correct conclusion is the hardest kind to catch, because every
check it could fail is a check about the conclusion.**

Two smaller things fall out. The same mtime appears earlier in this document,
where I attributed it to the peer's flag edit while refuting a concurrent-writer
theory; that passage's conclusion stands but its sub-claim was the same error, and
it is corrected in place. And my census enumerated files and variables as inputs
and had **no row for "a person, or an agent acting for one, changed this"** — the
actual cause was an instruction in a chat window five hours earlier, which no
amount of filesystem archaeology would ever have surfaced.

#### 80. Fixing a non-causal reader by choosing a different non-causal reader

Lesson 76's fix replaced the env var with `/api/version`'s
`frostCommandCenterEnabled`. The peer pointed out that this is still not the
reader that decides anything. The surface fetches `/api/settings/public` and
tests `data.frostCommandCenter.enabled` (`Frost.js:22-25`), and that boolean gates
the entire build at `Frost.js:282`. **No browser code reads `/api/version` at
all.** Three names for one setting, and only one of them is causal.

I checked their proposed mechanism before accepting it, and it is not right:
they expected two independently-written field paths that could drift apart.
`server.js:1310` calls `publicFlagPayload(settings)`, `server.js:3150` calls
`isCommandCenterEnabled(settings)`, `publicFlagPayload` is a one-line wrapper
around `isCommandCenterEnabled`, and both handlers read `settings.json` fresh per
request with the same env fallback. They are one computation rendered into two
JSON shapes and **cannot** disagree from a settings write.

The conclusion survives the refuted mechanism, which is the interesting part.
The coupling is real but it is *unenforced* — it holds because two call sites
happen to be written the same way, and nothing fails if one changes. So:

> Reading a value that is *computed identically* to the causal one is not the
> same as reading the causal one. It is correct until someone edits a call site
> you were not thinking about, and it fails silently when they do.

Fixed by making the causal endpoint the headline and demoting `/api/version` to a
**cross-check that can fail out loud**: if the two ever disagree, the gate prints
`DIVERGENCE`, names which one visitors actually get, and says the other needs
fixing. That converts an unenforced convention into a monitored one at the moment
it matters.

Validated on the NAS against the real payload, with four controls: `bash -n` on
the real interpreter, zero CR bytes, a payload lacking the key extracting empty
(so the warn branch fires), and — the one that matters most — **a synthetic
`false` payload extracting `false` rather than empty**. An extractor that matches
only `true` would render a *disabled* command centre as *could not read*: an off
state disguised as a failed measurement, which is precisely the defect family
this gate exists to prevent. A test now pins both extractors' `true|false`
alternation.

#### 81. A whole-file search cannot test where a request is sent

Mutation-testing the fix for 80, one of four mutants survived: repointing the
causal `wget` at `/api/version` changed nothing about the test result. The check
asserted `/api\/settings\/public/.test(deploy)` — a search of the **whole file** —
and that string still occurs in the explanatory comment above the fetch and in
the headline the gate prints. The property is *where the request goes*; the
search was *whether the file mentions the endpoint*.

This is lesson 62 and lesson 73 arriving a fourth time, in the test written to
close a defect about reading the wrong thing. Writing prose about an endpoint
puts that endpoint in the search space, and the remedy is unchanged: **search the
construct the property is about.** The checks now extract the `PUBLIC_JSON=` and
`VERSION_JSON=` assignment lines and assert against those, with a control that
both lines were located, plus a check that the two fetch *different* endpoints —
because reading one endpoint twice would be corroboration by a single source,
which is lesson 77 in miniature. Both mutants are now killed.

The catalogue entry underneath it is small and general: **`tar` exiting 0 on a
pathspec that matched no member, and a regex passing on text that is not the
subject, are the same bug.** The exit status and the match both answered *did I
run*, not *did I find*.

#### 82. A field hoisted out of a guard can be destroyed by a wrapper that does not know why

The client half of the far-field instrument accumulates `peak` **outside** the
`maxAmplitude > 25` loudness guard, alone among the acoustic fields. That is
deliberate and the comment at the guard explains it: `sumLevel` and `frames` must
be gated because averaging across the silence either side drags both toward the
room floor, and a maximum is exempt from that reasoning. `peak` was placed where
it is precisely so it survives a silent turn.

The payload assignment one screen away then read:

```js
this._turnAcoustics = acoustics.frames > 0 ? { peak: acoustics.peak, … } : null;
```

`frames` is the count of loud frames. So the object was discarded exactly when no
frame was loud — **the one case `peak` was hoisted to cover.** The field engineered
to survive silence was deleted by silence, and the two lines responsible are
correct in isolation. Neither the hoist nor the ternary is wrong on its own; the
defect lives in the relationship, and the ternary's author had no way to see the
hoist's purpose from where they were standing.

It cost real evidence. The first time anyone spoke to Frost in production, seven
turns were captured. Six were Whisper silence fabrications — `"Thank you."` and
`"Thank you for watching."`, the YouTube-subtitle residue Whisper emits on quiet
audio — and all six logged `client: null`. That is not recoverable.

What those six would have told us is **less certain than I first wrote here.** I
originally said each threw away a real measurement of the room. That claim
requires knowing all six came from Frost's analyser, and at the time nothing in
the corpus said which client produced a turn — the chat microphone posts to the
same route and has no analyser to throw away (§13.12, lesson 85). Had `source`
been logged, these six would be resolvable now. They are not.

**The general rule: when a value is deliberately placed outside a guard, the guard
it escaped is not the only one that can capture it.** A wrapper downstream can
re-impose the condition the hoist existed to avoid, and it will look like ordinary
defensive code. Found by the peer session reading the served bytes.

#### 83. An instrument that goes blind at its own design boundary

The second-order property is worse than the first, and it is the one worth
carrying forward.

The threshold is `maxAmplitude > 25` on a 0–127 range — about 20% of full scale.
A smart speaker across the room is real speech, transcribed happily by Whisper,
that may never cross it. So a loud near source always produced a record and a
quiet far source produced nothing: **sensitivity fell to zero as distance rose,
and distance is the only question this instrument exists to answer.** The
far-field case it was built for was the case it could not see.

Combined with 82, the two failure modes were indistinguishable in the log.
`client: null` meant both *"I watched the whole turn and nothing crossed
threshold"* — a strong positive finding about the room — and *"I did not
measure"*. One value for a result and for its absence, in the payload of the
signal meant to be independent corroboration.

The fix keeps the averaging reasoning intact and changes only what is emitted:
gate the payload on whether the analyser **polled** rather than on what it heard,
emit `peak` and `loudFrames` unconditionally, and null the averages individually.
`loudFrames: 0` is now a result. `null` recovers exactly one meaning — the poll
never ran — which is a thing worth being able to see and previously could not be.
The counts are carried through the sanitiser too, because the browser console and
the server log are different corpora and only the second is durable.

**The rule: ask where an instrument's sensitivity goes at the edge of the range it
was built to measure.** If it falls to zero there, every reading it produces is
drawn from the half of the range that was never in question.

#### 84. Grep for the failure, never for the word

The peer reported `errors 20m : 1` and found the match was
`[Social Reconciler] … errors: 0`. **A line reporting zero errors satisfied a
search for errors.** A counter printed as prose is indistinguishable from the
event it counts.

I reproduced it within the hour, in the check meant to confirm this very release.
Scanning `npm test` output I filtered on `'failed [1-9]|FAILED|FAIL '` — and
`Select-String` is **case-insensitive by default**, so `FAILED` matched every
`failed 0` tally line. The filter printed fourteen lines of healthy output while
the run had exited 1, and I nearly read that wall of `failed 0` as the answer. The
real failure was three suites deep and only appeared with `-CaseSensitive`.

Three separate guards then fired in sequence and all three were real: an
undocumented test file, an unbumped `?v=` on a changed `public/` asset, and a
harness not declared in the enrolment list. **The tooling was working the whole
time; my instrument for reading it was not.** Same shape as 78 — the search
reported *did I run*, not *did I find* — and the same shape as this release's
recurring lesson that a green-looking result and an unmeasured one are the same
pixels.

#### 85. Knowledge you have written down is not knowledge you have used

I published a falsification criterion --- *"`client: null` on a dropped turn means
the acoustics fix did not land"* --- that a healthy system trips, because
`/api/ai/transcribe` has a second caller with no analyser. The peer found it.

The part worth keeping is not that I missed a producer. It is that **I had
already found it, written it down, and shipped the note.**
`VoiceController.js:1347`, my own comment, in the file I was reasoning about:

> The discriminating signal is `no_speech_prob` / `avg_logprob` … Filtering there
> also covers **app.js's microphone button, which had no filter at all**.

I enumerated the second producer while arguing for moving the silence gate to the
server, and then reasoned about `client: null` as though one producer existed.
The census I failed to perform, I had performed --- months of edits earlier, for a
different purpose, and never re-read against the new claim.

This is the same shape as the peer's obligation from the flag investigation:
*re-read the raw data against your own claims, deliberately, as a scheduled act,
not the conclusions you drew from it.* Their version was about the other side of
a division of labour. This is the version that applies to one person: **a claim
about a population requires enumerating that population at the time of the
claim.** Enumeration done earlier, for another purpose, is a fact in the
repository, not a fact in the argument.

The cheap remedy is mechanical and I have applied it:
`tests/transcribe-source-census.js` performs the census on every CI run, in both
directions, so the enumeration is re-done rather than remembered.

#### 86. A skipped check must never be added to the passed count

`tests/deploy-rollback-scripts.js` guarded two `bash -n` syntax checks behind an
availability test, and when bash was missing it printed an honest line saying so
--- and then did `passed += 2`.

Both halves are visible in the same five lines. The prose was true, the number
was false, and **the number is what anyone actually reads** --- especially in a
90-file suite where the per-file summaries scroll past. A run with two checks
that could not execute was indistinguishable, in the total, from a run where both
executed and held.

This is the catalogue's own thesis landing inside the catalogue's own harness: a
measurement that did not happen presented in the shape of one that did. Now
counted separately and surfaced as `SKIPPED n` in the summary line, so a run with
skips cannot be read as clean.

The general form: **any code path that increments a success counter without
running the check is a lie with a comment next to it.** The comment does not
help. Give the third state its own name and put it where the eye goes.

#### 87. A shell expansion that reads like a ternary and is not one

The deploy summary printed the database dump's location:

```sh
database  ${DB_BACKUP_OK:+${DB_BACKUP}}${DB_BACKUP_OK:-*** NONE TAKEN ***}
```

It reads as *"if OK then the path, else the warning."* It is not. When
`DB_BACKUP_OK` is set, the second expansion yields **`DB_BACKUP_OK`'s own value**,
not the fallback. The value is `1`. Every successful deploy printed the real path
with a `1` welded onto the end --- a filename that does not exist.

Three things make this worth a number rather than a commit message:

1. **The failure branch was correct.** When no backup was taken, the warning
   printed perfectly. The alarming path worked; the reassuring path lied. Bugs
   that only occur on success are invisible to anyone watching for trouble.
2. **Nothing downstream reads the string.** It has exactly one consumer: a human
   restoring a database in an emergency. The only way to discover it was to use
   it for its stated purpose, and you only do that on the worst day of the year.
3. **I verified it behaviourally, not by reading.** The test extracts the block
   from the shipped script and *executes* it under both values. A regex asserting
   "there is an `if` here" would have been me re-grading my own reading of the
   construct that fooled me in the first place. Mutating the script back to the
   pseudo-ternary fails exactly one check, and the diagnostic prints
   `/backups/example.sql.gz1` --- the bug itself, in the failure message.

The generalisation is 79 again from a new angle: **an output nobody consumes is
not tested by being produced.** Every deploy printed this line, hundreds of times,
and every one of them was wrong.


