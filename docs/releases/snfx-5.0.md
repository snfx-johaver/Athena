# snfx 5.0.0 — Frost Command Center

Retired model identities are redacted. Historical measurements below describe
the original deployment, not a replacement model.

**Shipped with `FROST_COMMAND_CENTER_ENABLED=false`.**

The headline feature is off. That is intentional: it lets the release be
verified in production against the one thing that matters most — that the site
still behaves exactly as 4.24.0 did — before anything new is switched on. See
[the feature doc](../frost-command-center.md) for how the off state is
enforced, and [the rollback runbook](snfx-5.0-rollback.md) for turning it on or
going back.

Most of the value in this release is *not* the flagged feature. It is a set of
voice defects that were reported, reproduced and fixed along the way.

## What actually got faster

Two measured changes and one reasoned one.

### ~1.9 seconds of unheard reasoning per turn — measured

The retired lightweight local model was a reasoning model. Ollama returns its chain of thought in a
separate field, so Frost never *spoke* its thinking — but the tokens were still
generated on the GPU, counted against `max_tokens`, and then discarded unread.

Time to first token, measured on the NAS:

| | run 1 | run 2 | run 3 |
| --- | --- | --- | --- |
| reasoning on | 2086 ms | 2003 ms | 1729 ms |
| reasoning off | 23 ms | 29 ms | 29 ms |

The owner offered to change models. **No model was changed.** The measurement
showed the model was never the problem — the reasoning *mode* was. Swapping it
out would have cost a download, a re-tune and a regression in answer quality to
fix something a single request parameter fixes.

Worth recording: `/no_think` in the system prompt does not work through
Ollama's OpenAI-compatible layer. `reasoning_effort: "none"` on `/v1` does, as
does `think: false` on `/api/chat`.

Cold start after the model is evicted (~60 min idle) measured 2307 ms against
45 ms warm, so `lib/modelWarmer.js` keeps it resident.

### 1.1 seconds of dead air per turn — reasoned

The recorder ended an utterance after a flat 2000 ms of silence, applied
identically whether or not the user had said anything yet. Those are different
situations. Before speech, a pause means the user is still assembling a
sentence, and cutting them off produces an empty recording — that now gets
*more* patience (2500 ms). After real speech, a pause is a strong end signal,
and 900 ms clears normal speech rhythm with margin.

Reasoned from conversational timing, **not measured** — there is no microphone
in the build environment. `SILENCE_AFTER_SPEECH_MS` is a named constant
precisely because it is the number most likely to need tuning against a real
voice.

### Speaking before the answer is finished

The pipeline generated the whole response, then synthesised it, then played it.
Now the first sentence is spoken while the rest is still being generated.

## Voice defects fixed

**The wake word was unreliable — and the pipeline that measured it was
broken.** Three defects, in the order they mattered:

- *Data leakage.* Windows from the same recording landed on both sides of the
  train/test split, so the reported accuracy was measuring memorisation. Fixed
  with `GroupShuffleSplit`.
- *Label noise.* Windows overlapping the edge of a wake word were labelled
  positive despite containing almost none of it.
- *An inert class weight.* The positive class weight was computed and then never
  passed to the loss function, so the 371/56 imbalance went uncorrected.

**No accuracy figure is quoted here.** The pipeline that would produce one was
itself the defect; a number measured before the fix would be meaningless, and
one measured after needs a retraining run on the real corpus. `evaluate.py` and
`test_pipeline.py` (32 checks) are in place to produce an honest one.

**The models existed only on the NAS.** `.gitignore` excluded
`public/models/wakeword/*.onnx`. They reached the container because the build
context on the NAS still had them from an old `tar -x`, which never deletes.
A fresh clone would build an image with an empty models directory: the page
loads, the fox renders, typed chat works, and only the wake word is silently
dead. Now tracked, verified byte-for-byte against the NAS copies, with
openWakeWord attribution added.

**The detection threshold was 0.5**, not the 0.85 the model was tuned for.

**Four microphones.** Four code paths each called `getUserMedia`
independently. `AudioHub` reference-counts one stream and a small context pool
instead.

## The fox loading pop

The loader hid on a fixed timer, so it could finish before the fox and its
texture had loaded. It now waits for the assets themselves, raced against an
8-second ceiling so a slow network cannot trap anyone behind it, with a 400 ms
floor so a fast load does not flash. The `prefers-reduced-motion` branch was
also rendering before the fox existed.

`public/models-alternative/` (127 MB) was investigated as suspected dead weight.
It is **not** removed: `/models-alternative/home/jellyfish.json` is genuinely
referenced by `scene.js`. Excluding the rest would require relaxing a build
guard that deliberately fails when a `COPY`d directory has excluded files, and
image size affects deploy time rather than page load. Deferred, with the
reasoning recorded in the plan doc.

## Release plumbing

**The CRLF deployment trap is fixed at the root.** `git archive` honours
`core.autocrlf`, which is `true` on the Windows checkout, so archives silently
arrived on the Linux host with CRLF on every text file — shell scripts then
failed with errors that read like corruption. Every deploy depended on
remembering `-c core.autocrlf=false`. A `.gitattributes` with `* text=auto
eol=lf` makes it a property of the repository instead. Verified: an archive
built *without* the flag now contains zero CR bytes.

**`Release-As:` now reaches the version bump.** The bundled changelog writer
already understood the footer; the bump did not, so it would have produced a
CHANGELOG and a `package.json` that disagreed. This mattered here because
Conventional Commits can only reach a major version through `BREAKING CHANGE:`
— a claim about compatibility that would have been false. This release breaks
nothing, which is the whole point of shipping it behind a flag.

**Deploy and rollback are scripts now**, with the traps encoded as refusals
rather than as documentation: a payload containing `data/` is rejected outright,
CRLF payloads are rejected, the running image is preserved *before* the build,
and the container is proved able to write its bind mounts — the `EACCES`
crash-loop this host suffered was invisible to a health check.

## Upgrading

No steps. No schema changes, no new services, ports or dependencies, no config
required. `FROST_COMMAND_CENTER_ENABLED` defaults to false when unset.

## Not verified

Stated plainly, because the build environment has real limits:

- **Nothing has been seen to render.** There is no browser harness. The mode
  logic is unit-tested and the wiring is asserted structurally, but no
  screenshot exists.
- **No audio was heard.** No microphone and no way to play TTS. The streaming
  speech pipeline and the shared audio hub are the highest-risk changes in this
  release for exactly that reason: both touch working audio that could not be
  listened to.
- **No wake word accuracy figure.** See above.
- **The 900 ms endpointing window** is reasoned, not measured.
- **CSS `:has()`** is used in one rail rule. Browsers without it keep the
  two-column layout; the degradation is cosmetic and unobserved.
