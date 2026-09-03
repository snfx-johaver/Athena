# Frost Command Center — visual gap assessment

Addendum step 3 (line 404). Written against the UI addendum dated with the 5.1.1
production release. Every "current state" line below is a measurement taken from
the repository at `main`, not an estimate; where something could not be measured
that is said explicitly rather than inferred.

Status vocabulary: **complete** / **partial** / **missing** / **blocked**.

---

## 0. The one-line summary

The **state machine underneath every visual requirement already exists**; the
**visual differentiation does not**. `FrostState` emits all ten states the
addendum enumerates (lines 148-189) and every one of them reaches the DOM. What
each state does *visually* is set one 8 px dot's background colour — and the ten
states share **four** colours between them. That is the expensive half done and
the visible half not started, which is a fair description of 5.0 as a whole.

Measured:

| | count |
|---|---|
| states in `FrostState` | 10 |
| states reaching the DOM via `data-state` | 10 |
| states with any CSS treatment | 9 (`idle` is the unstyled default) |
| **distinct visual outcomes** | **4** (`--accent2`, `--accent`, `--accent3`, `--danger`) |
| properties varied per state | 1 (`background` of `.frost-cc-state::before`) |

So `transcribing`, `thinking` and `executing` are visually identical to each
other today, as are `listening` and `arming`, and as are `error` and `degraded`.
The addendum gives each of those a different behaviour.

---

## 1. Background world (addendum 111-129)

**Partial.** The Three.js scene exists, is loaded, and survives the 5.1.1 DOM
reparent by construction (the panel is moved, the canvas is not). Three.js
0.170.0 and GSAP 3.12.5 are both already dependencies — **no new library is
needed for any part of this addendum**, which materially reduces its risk.

Missing: the scene does not react to state. There is no depth-of-field, no
parallax, no state-driven lighting or colour shift. The background is currently
a constant.

## 2. Central Frost core (addendum 130-190)

**Partial — and one part of it is dishonest.**

Present and honest:

- Real TTS peak amplitude — `VoiceController.js:393`
- Real microphone analyser — `VoiceController.js:465`, `WakeWordDetector.js:156`

Present and **not** honest — two sites in the *text-chat* path:

```
app.js:4871  setInterval(() => _frostSetAudioLevel(0.2  + Math.random()*0.4), 100)
app.js:4984  setInterval(() => _frostSetAudioLevel(0.15 + Math.random()*0.35), 80)
```

Be precise about the charge. Addendum line 144 ("do not use random animation
when real audio data exists") does **not** catch these, because in the text path
no audio exists. What catches them is line 352 — *"no arbitrary looping UI
motion"* — together with the fact that the orb is Frost's state indicator, so
driving it from `Math.random()` makes it read as voice-reactive when nothing is
being spoken.

**Decision: replace both with real token-arrival rate**, read from the streaming
reader loop already at `app.js:4987`. It is measured, it is free, and it is
strictly better UX than what is there: `Math.random()` averages to a constant and
conveys nothing, whereas tokens/sec makes the orb pulse with generation speed and
visibly **stall when the model stalls** — information the user does not currently
have. This is the same shape as the LocalAI status finding: the honest version is
also the better product.

Missing: the core has no distinct geometry per state — no contraction on
`listening`, no orbital motion on `executing`, no fracture on `interrupted`, no
desaturation on `degraded`. See the 4-colours-for-10-states table above.

## 3. Left context rail (addendum 191-214)

**Complete for what exists; two of its listed items have no backing service.**

Shipped in 5.1.1: live LocalAI reachability polled from `/api/ai/models`
(200 = reachable, 502 = not), with an `AbortController` deadline so a *hung*
backend renders as unreachable rather than as a spinner, plus the real model
count from the same 200.

- **Home Assistant (line 202): no integration exists.** Zero matches in
  `server.js` and `lib/`. Line 209 says *"hide unavailable sections"*, so
  **omitting it is compliant, not a gap.** No probe will be built for something
  that is not wired.
- Trap recorded for whoever extends this: `GET /api/models` — without `/ai/` —
  returns the site's **3D `.glb` meshes** (`ST-defiant.glb`, `anubis.glb`, …).
  200, JSON, an array of model-looking names. A rail fed from it would
  confidently report ~19 healthy models while LocalAI was dead. The real endpoint
  is `/api/ai/models`. Pinned by a mutation-proven test asserting the bare
  endpoint is absent.

## 4. Right activity rail (addendum 215-242)

**Missing — and its data source is not the obvious one.**

Acceptance criterion 439 requires *"real tool activity appears in the activity
rail"*. The intuitive source is OpenClaw. **OpenClaw cannot supply it:** there is
a container on the NAS, but `server.js` has no integration — the only occurrence
of the string in the served tree is a comment at `Frost.js:345` saying exactly
that.

**Decision: the activity rail's data source is the existing AI pipeline, not
OpenClaw.** Every one of these is a real operation with a real measured duration:

| endpoint | line | what it is |
|---|---|---|
| `/api/ai/search` | 2576 | **SearXNG — a genuine external tool call**, real query, real result count |
| `/api/ai/transcribe` | 2773 | STT, real duration |
| `/api/ai/chat` | 2598 | model, real duration and token count |
| `/api/ai/tts` | 2835 | TTS, real duration |

`/api/ai/search` is the strongest: a web search is a tool call by any definition,
with a query in and results out. `Search — "x" — 4 results — 820 ms` satisfies
addendum 219-237 with nothing invented and no OpenClaw.

Recording the reasoning, because the same mistake was already made once this
release: on the left rail I let *one* absent source stand for *no* source and
concluded no honest health signal existed. It did. Checking whether a second
source exists before declaring a requirement unreachable is now the rule.

## 5. Conversation layer (addendum 243-264)

**Partial, and it contained a live security defect — now fixed in this branch.**

`app.js:4854` and `:5018` write `formatMarkdown(content)` into `innerHTML`, and
`formatMarkdown` **did not escape its input**. The exploitable chain:

> `/api/ai/search` proxies **SearXNG** → arbitrary third-party page text reaches
> the model → the model echoes it → unescaped `innerHTML` **in Joris's
> authenticated session**.

Escaping alone would have been insufficient: `javascript:` contains no escapable
character, so a scheme **allow-list** is required as well. Both are now in place
(`escapeChatHtml`, `safeChatUrl`), covered by `tests/frost-markdown-escaping.js`,
which **executes the real functions against real payloads** rather than grepping
for the fix, and includes a control asserting ordinary markdown still renders —
without which every assertion would also pass for a function returning `''`.
Mutation-tested 7/7, including the realistic regression of swapping the
allow-list for a deny-list.

Also measured, and separately a violation of addendum 395: `app.js:5018` rebuilds
the **entire** `innerHTML` on **every streamed token**. This is both a
performance defect and the reason the fix had to be in `formatMarkdown` itself.

Missing: streaming typography, message grouping, and any distinct treatment for
tool output versus prose.

## 6. Command bar (addendum 265-285)

**Missing.** There is an input in the panel; there is no command bar in the
addendum's sense — no affordances, no suggestions, no mode indication.

## 7. Ambient mode (addendum 286-300)

**Nearly complete — one measured violation.**

Satisfied already: normal navigation is preserved, the Frost scene is retained,
the activation affordance is restrained (the orb), and the transition into
conversation is seamless.

Violated: line 297 says command-center panels must not load until needed. The
surface is built **eagerly at init** — `Frost.js:380`. Feature-off is safe
because line 176 gates the build on the flag, but with the flag on it is built
whether or not the user ever opens it. This is a lazy-build change, not a
redesign.

## 8. Mobile experience (addendum 301-316)

**Partial.** Breakpoints exist at 900 px (rails move below) and 560 px (rails
removed). Missing: the addendum's sheet-based interaction model, and any
thumb-reachability work.

## Motion, boot, accessibility, performance

- **Motion (343-361):** GSAP present, unused by the command centre. The panel's
  0.5 s `scale(1.05) → scale(1)` open is CSS and is deliberately preserved — the
  5.1.1 neutralisation block excludes `transform` and `transition` precisely so
  that moving the panel does not delete an animation it has had for its whole
  existence.
- **Cinematic boot (362-382):** missing entirely.
- **Reduced motion (425):** honoured in `base.css:91`, `frost-command-center.css:480`
  and `scene.js:27`. Needs extending to whatever new motion this addendum adds.
- **Accessibility:** 7 `aria-*`/`role` bindings in `Frost.js`, including
  `aria-live="polite"` on the state readout and `aria-hidden` toggling on the
  surface. A real audit has not been done and is not claimed.
- **Performance budget (383-399):** not measured. Requires a running,
  authenticated session — see below.

---

## The blocker, stated plainly

Addendum 451-477 requires screenshots of **the running application** at six
resolutions across fourteen states, and line 477 forbids hand-made mockups as
final evidence.

The entire command centre is behind `checkAuth()` at `Frost.js:31`.
**Neither engineering session working on this release can authenticate.** One has
a browser and no credentials; the other has credentials for nothing and no
browser. As written, **the acceptance criteria cannot be met by either of us** —
not for want of effort, but because the evidence is defined as something only a
logged-in browser can produce.

A single test login unblocks all 84 captures, every future visual check, and
would have prevented the empty-shell defect that started this work — that defect
shipped and was signed off precisely because nobody could look at it.

Until that exists, this document commits to the following and will not drift from
it: **the logged-in experience is not claimed to work.** Everything above is
measured from source and from anonymous production responses. Nothing here is a
report of something seen.

## Honest scale

Shell, core, visualizer, conversation layer with safe markdown, command bar,
activity rail, cinematic boot, mobile sheets, reduced motion, performance budget,
two documents, and 84 screenshots at 6 resolutions × 14 states.

**This is days, not hours.** It will not be compressed into one night, and saying
otherwise would be the same species of comfortable answer this release has spent
its whole length removing from the interface.
