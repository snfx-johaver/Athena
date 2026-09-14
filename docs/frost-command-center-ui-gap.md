# Frost Command Center — visual gap assessment

Addendum step 3 (line 404). Written against the UI addendum dated with the 5.1.1
production release. Every "current state" line below is a measurement taken from
the repository at `main`, not an estimate; where something could not be measured
that is said explicitly rather than inferred.

Status vocabulary: **complete** / **partial** / **missing** / **blocked**.

---

## 0. The one-line summary

The **state machine underneath every visual requirement already exists**; the
**visual differentiation does not**. `FrostState` declares all ten states the
addendum enumerates (lines 148-189).

> **Correction, added later and the most important line in this document:**
> *"and every one of them reaches the DOM"* — which is what this paragraph said
> for the whole of 5.0 through 5.4.1 — **was false.** Six of the eleven styled
> states could not be produced by any code path. The table below is a
> measurement of the stylesheet and of `FrostState`'s declarations; it is
> **not** a measurement of what a user can reach. See *"The correction that
> matters most"* below before citing anything here.

What each state does *visually* is set one 8 px dot's background colour — and the ten
states share **four** colours between them. That is the expensive half done and
the visible half not started, which is a fair description of 5.0 as a whole.

Measured:

| | count |
|---|---|
| states declared in `FrostState` | 10 |
| states reaching the DOM via `data-state` | ~~10~~ **6** (5 before 5.4.2) |
| states with any CSS treatment | 9 (`idle` is the unstyled default) |
| **distinct visual outcomes** | **7** (measured at runtime, see below) |
| properties varied per state | 3 (`::before` background, opacity, animation) |

Those last two rows were **wrong in the first version of this document, and
wrong in the direction that flattered the argument.** I read them out of the
stylesheet and counted colour declarations: four colours, one property. A
colleague then set each of the eleven `data-state` values in a live browser and
diffed the computed styles of the element *and* its `::before`, which is the
only reading that counts:

```
idle = confirming                    #666     grey, static
arming                               #00d4aa  static
listening                            #00d4aa  + frost-cc-pulse
transcribing = thinking = executing  #6c63ff  static
speaking                             #ff6b9d  static
interrupted                          #ff6b9d  @ opacity 0.45
degraded = error                     #ff4757  static
```

A source read cannot see that `arming` and `listening` differ *only* by
animation, or that `interrupted` differs *only* by opacity, because neither is a
colour difference. **Counting declarations is not the same as counting
outcomes**, and the corrected numbers are worse for this document's own case —
which is the reason to prefer them.

So `transcribing`, `thinking` and `executing` are byte-identical today; so are
`error` and `degraded`; and so, most damagingly, are **`idle` and `confirming`**.
That pair was in neither engineer's original list. A state whose entire purpose
is *"I am waiting for you to approve something"* renders pixel-identically to
*"nothing is happening"*. The triptych conflates three kinds of busy, which is
untidy. This one conflates **a prompt with silence**, which loses information the
user needs in order to act, and it should lead any summary of section 2.
The addendum gives each of those a different behaviour.

### Update — this section is now a record of a fixed defect, not a live one

**Everything above describes 5.1.x and is stale.** It is kept because the
reasoning is worth keeping, but anyone citing the 7/3 figures as the current
state of the product is arguing against a version that no longer exists — and
arguing *against this project's own fix*, which is worse than merely being out
of date.

Re-measured live at 5.2.1 and after, **by setting each `data-state` value by
hand in a browser** and diffing computed styles of the element and its
`::before`, with settle time:

| | 5.1.x, as documented above | stylesheet, live |
|---|---|---|
| distinct visual outcomes | 7 | **11** |
| properties that vary | 3 | **5** |

Every collision listed above is gone. `frost-cc-tick`, `frost-cc-breathe` and
`frost-cc-ring` split the `transcribing` / `thinking` / `executing` triptych into
three distinguishable behaviours, and `confirming` — the pair this document
called the most damaging, because it rendered a request for approval identically
to silence — is now amber, `rgb(255, 176, 32)`.

> **Read the column heading.** It says *stylesheet*, and that qualifier is
> load-bearing. See the section immediately below, which is the reason it is
> there.

### The correction that matters most: eleven is a property of the CSS, not of the product

The table above was carried into this document, and into a release report, as
a measurement of **the application**. It is not. It was produced by setting
`data-state` by hand — so it describes what the stylesheet *would* paint if
something set those values.

The peer who produced it labelled it `ATTRIBUTE-SET` in their own evidence
matrix, then handed over the number without the qualifier; it was accepted and
led with. **A correctly-labelled measurement whose label stopped travelling
with it** — recorded as lesson 35, and the reason the heading above now carries
the method inside the claim rather than beside it.

What can actually happen was then measured, and independently re-verified here
rather than accepted:

```
writers of data-state across every served frontend file
  Frost.js:214   -> 'idle'              (construction)
  Frost.js:543   -> stateFromFlags(...)
  app.js, AudioHub, VoiceController, WakeWordDetector, FrostModes, FrostState: 0
```

`stateFromFlags` is therefore the **only** producer, and before 5.4.2 it had
five outcomes. So the three tiers disagreed:

| tier | count | |
|---|---|---|
| styled in CSS | **11** | 10 explicit selectors + `idle`, the unstyled default |
| declared in `STATES` | **10** | `confirming` is styled but is *not a constant* |
| producible by `stateFromFlags` | **5** | before 5.4.2 |

**Six styled states could not occur.** The consequences are not cosmetic:

- The 5.2.x triptych fix this document praises above is **unreachable in
  production**. `frost-cc-tick` and `frost-cc-ring` are genuinely distinct and
  nobody will ever see either, because `transcribing` and `executing` never
  render. The work is not wrong; it is dead.
- The `idle == confirming` finding — argued above as the one that *should lead
  any summary of section 2*, on the grounds that it loses information the user
  needs in order to act — **cannot lose anything, because `confirming` never
  renders.** It has no constant and no producer. It was the most emphatic claim
  in this document and it was empty.
- A planned experiment to stop `ollama` on production to reach `degraded` would
  have caused **an outage for zero evidence**: no code path writes `degraded`
  or `error` regardless of service health, so it would have produced `idle`,
  and the result would have been filed under the wrong cause. The peer checked
  the mechanism before running it and did not run it.

`FrostState.js` also exports a complete `TRANSITIONS` table, described in its
own header as *"the specification of the voice loop… the only place that knows
the shape of a turn"*. **Nothing walks it.** `Frost.js` calls `stateFromFlags`
directly and never instantiates `FrostState`. The state machine is written,
tested, exported and bypassed.

### What was done about it in 5.4.2

Neither "wire all six" nor "delete all six".

**`transcribing` is now reachable**, and it was the only one that could be
wired without inventing behaviour. The two phases were *already distinct in the
code* — `_transcribeAudio` and the response path each set `isProcessing` — and
only the flag was shared, collapsing STT and generation into one `thinking`.
The change is one flag, one branch ordered before `isProcessing`, and a
`finally` so no exit path can leave it stuck. It makes shipped-but-dead CSS
reachable and tells the user *which* wait they are in.

**The other five are recorded as unreachable, by name, with a reason each**, in
`tests/state-tiers-agree.js`:

| state | why it cannot occur |
|---|---|
| `executing` | no tool-execution phase exists; wiring it means inventing product behaviour |
| `interrupted` | barge-in cuts playback but sets no flag; a transient state needs a timer |
| `degraded` | provider health is computed for the rail (`describeProbeFailure`) but never reaches the voice state |
| `error` | errors call `onError()` and fall back to idle; no flag survives to render |
| `confirming` | CSS-only — not a constant, and no confirmation flow exists |

`interrupted` and `degraded` are the two worth doing next: both have a real
signal already computed elsewhere, and `interrupted` currently renders as
`idle`, which is a genuine misreport rather than an absence.

**The point of that file is not the list.** It reads all three tiers from
source — CSS selectors, the `STATES` block, and the branches inside
`stateFromFlags` — and requires them to reconcile against that allowlist
exactly. A new styled state nothing can produce fails. A constant absent from
`TRANSITIONS` fails. A second module writing `data-state` fails. The count is
asserted **exact, not as an upper bound**, so the allowlist can only ever be
edited in the direction of fewer exceptions — a mutation that loosened it from
5 to 50 survived the first version of the check, which is precisely how an
allowlist becomes a suppression file. 22 checks, 13/13 mutations killed.

This gap existed for the entire release. What made it expensive was not that it
existed — it was that **nothing in the repository said so**, so three separate
pieces of work were built on top of states that cannot happen.

Two things are worth extracting from that:

**The correction came from outside.** This document's figures were wrong three
times: first too generous to itself (4 and 1, read out of the stylesheet), then
too harsh (7 and 3, correct at the time, left to rot), then wrong about *what
was being measured at all* (11 and 5, true of the CSS, presented as true of the
app). Every one of those was found by someone else. A living
system needs re-measurement as a maintenance task, not a one-time act.

**Staleness is the same failure this whole release is about.** A gap document
claiming eleven states collapse into seven, when they no longer do, is a status
report describing something it has not looked at recently — exactly like a rail
reading `Online` from a variable nobody refreshed. The mechanism is identical;
only the artefact differs. And a document claiming eleven reachable states when
five are is the *same* failure one level up: not stale, but **measuring the
wrong layer and not saying which one.**
someone else measuring rather than reading. A document that reports on a moving
system needs re-measurement as a maintenance task, not a one-time act.

**Staleness is the same failure this whole release is about.** A gap document
claiming eleven states collapse into seven, when they no longer do, is a status
report describing something it has not looked at recently — exactly like a rail
reading `Online` from a variable nobody refreshed. The mechanism is identical;
only the artefact differs.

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

**Implemented — and its data source is not the obvious one.**

> **Correction: this section previously said "Missing."** It shipped. The rail
> is built in `Frost.js` (`railRight = document.createElement('aside')` at
> line 588, populated by the same `buildCommandCenterSurface()` covered in
> §7 below), it listens for the event described below
> (`window.addEventListener('frost:activity', …)` at `Frost.js:661`), and it is
> fed by **7** `recordActivity(...)` call sites in `app.js` (the function itself
> is defined at `app.js:5166`; the call sites are the transcribe
> success/failure pair at `4950`/`4958`, the search success/result-count/
> failure triple at `5217`/`5218`/`5240`, and the chat/model completion
> success/failure pair at `5313`/`5362` — no TTS call site exists) —
> mirroring §3's left rail, which was already marked complete. Verified by
> reading the current file, not by re-running the earlier reasoning below with
> fresher labels.

Acceptance criterion 439 requires *"real tool activity appears in the activity
rail"*. The intuitive source is OpenClaw. At the time this section was first
written, OpenClaw could not supply it: there was a container on the NAS, but
`server.js` had no integration — the only occurrence of the string in the served
tree was a comment saying exactly that.

**That has partially changed and is worth recording precisely.** `server.js`
now exposes `GET /api/frost/gateway/status` (`server.js:1156`, added in
`5b83d02` / #147, "add fail-safe OpenClaw gateway and Hermes status surface")
backed by `lib/openclawGateway.js`. But this endpoint is session-authenticated
status telemetry for an admin/ops surface, not tool-activity data, and it is
**not consumed by the rail**: the string `openclaw` (case-insensitive) appears
twice in `Frost.js` (lines 571-572, both inside the same explanatory comment
quoted above) and once in `app.js` (line 5149, likewise a comment) — never in a
fetch call or an event handler wired to `railRight`. So the
decision recorded below — that the rail's real source is the AI pipeline, not
OpenClaw — is unchanged and still correct; what changed is that "OpenClaw has
zero integration anywhere in the codebase" is no longer true, only "OpenClaw is
not integrated into this rail" is.

**Decision: the activity rail's data source is the existing AI pipeline, not
OpenClaw.** Every one of these is a real operation with a real measured duration:

| endpoint | line | what it is |
|---|---|---|
| `/api/ai/search` | 2822 | **SearXNG — a genuine external tool call**, real query, real result count |
| `/api/ai/chat` | 2844 | model, real duration and token count |
| `/api/ai/transcribe` | 3076 | STT, real duration |
| `/api/ai/tts` | 3302 | TTS, real duration |

> Line numbers corrected from an earlier pass of this table, which had drifted
> as `server.js` grew; re-measured directly against the current file
> (`grep -n "app\.(get\|post)\('/api/ai/(search\|transcribe\|chat\|tts)'"`).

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

**A third injection site was found here after 5.1.2 shipped.** The search-result
renderer wrote SearXNG's `r.title` and `r.url` **raw** into `innerHTML` — a
*shorter* path than the assistant bubble, because no model has to echo anything.
Fixed in 5.1.3, extracted into `renderSearchResults()` so a test can execute it,
and pinned by a property-level assertion that no unreviewed `innerHTML` sink may
exist in the chat region at all. Full account in the final report, §12.7.

## 6. Command bar (addendum 265-285)

**Missing.** There is an input in the panel; there is no command bar in the
addendum's sense — no affordances, no suggestions, no mode indication.

## 7. Ambient mode (addendum 286-300)

**Nearly complete — one measured violation.**

Satisfied already: normal navigation is preserved, the Frost scene is retained,
the activation affordance is restrained (the orb), and the transition into
conversation is seamless.

Violated: line 297 says command-center panels must not load until needed. The
surface is built **eagerly at init** — `buildCommandCenterSurface()` is called
unconditionally at `Frost.js:692`, inside the same `initFrostVoice` IIFE that
reads the feature flag, regardless of whether the user ever opens the panel.
Feature-off is safe because the function itself checks `commandCenterEnabled`
at `Frost.js:290` and returns `null` before building anything — but with the
flag on, the surface is built whether or not the panel is ever opened. This is
a lazy-build change, not a redesign.

> Line numbers corrected from an earlier pass (`Frost.js:380`, `:176`), which
> had drifted as the file grew; re-measured directly against the current file.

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

## The blocker, stated plainly — **resolved, and the verdict is in**

Addendum 451-477 requires screenshots of **the running application** at six
resolutions across fourteen states, and line 477 forbids hand-made mockups as
final evidence. For the whole of 5.0 and 5.1 this was unmeetable: the command
centre is behind `checkAuth()` at `Frost.js:31`, and neither engineering session
could authenticate.

**Joris supplied credentials during 5.1.2.** The command centre has now been
observed running, by a colleague, in an authenticated browser against production.
This is the first time anyone has seen it. What follows is *their* measurement,
not my inference:

```
body class      frost-cc-active frost-cc-mode-command-center
panel parent    frost-cc-main                    <- the reparent works
panel position  relative, z-index auto           <- neutralisation applied
panel transform matrix(1,0,0,1,0,0)              <- scale(1), NOT none
orb canvas      .frost-panel-orb 600x600, rendering  <- survived the DOM move
left rail       LocalAI reachable, 3 models / Build 5.1.1 / Uptime 14m
right rail      display: none
grid            320px 1518px
anonymous DOM   0 frost elements                 <- blast radius still zero
CONTROL         nav links 9
```

Streaming was **exercised, not inferred**: a real message produced a real LocalAI
reply, `Idle → Speaking → Idle`, three messages in `.frost-messages`. The move
preserved listeners, the composer, the SSE path and the state machine.

Two honest limits on that evidence, both stated by the person who gathered it:
`matrix(1,0,0,1,0,0)` is the animation's **end state**, so it proves `transform`
was not neutralised but does **not** prove the 0.5 s curve visibly plays. And
**mic arming, the close button and the animated scale-in were not exercised** —
no microphone in that browser. Not failures; untested, and recorded as untested
rather than covered by a green tick.

**Update — all three have since been exercised, and one of them was not what
this document called it.**

`mic arming` and the close button were driven in a real browser with a real
permission grant; both are now captured rather than assumed. The third is a
correction:

> **There is no animated scale-in.** Sampling the open transition gives opacity
> `0.41 → 0.75 → 0.91 → 0.98 → 1` over ~300 ms with **`transform: none` at every
> single sample**. It is a fade.

This document named it a "scale-in" three times on the strength of
`matrix(1,0,0,1,0,0)` being present at rest — which is the identity matrix, i.e.
exactly what an element with no transform reports. **The end state of a scale-in
and the resting state of an element that never scaled are the same reading**, and
this document could not tell them apart because it only ever sampled the end.

That is the shape the peer session hit reading `animationName` to certify a
`background-color` transition, and it is the shape this project's own test suite
hit when a comment satisfied the check meant to enforce the code: *a true
reading that certifies nothing, because the thing it distinguishes is not the
thing in question.* Here the flaw was temporal rather than positional — one
sample cannot describe a curve. The fix is the same in all three cases: sample
the property you are actually claiming, across the interval you are actually
claiming it over.

So if the addendum's motion section intends a scale-in, it is **unimplemented**,
not subtle — and this document previously reported it as present.

### The design verdict

**It works and it does not look finished.** Measured at 1920×1080, not described:

- `grid-template-columns: 320px 1518px`; the messages region is 496 px inside a
  1032 px main. **Roughly half the viewport height is empty** between the last
  message and the composer.
- The left rail is one card at the top of a 320 px column with ~850 px of nothing
  beneath it.
- The centre column is 1518 px wide and the bubbles use a fraction of it, so
  addendum 442 (*"effective use of a widescreen display"*) is **not met — not
  close**.
- The emptiness is *correct* — an empty conversation is empty — but it is an
  **undesigned** empty state, which addendum 441 names directly.

At 3840×2160 the same layout was measured again, and the result is stronger than
"not met":

```
grid-template-columns   320px 3438px    rail fixed, centre absorbs ALL extra width
messages box            672 x 1576
centre_used_ratio       0.195           messages occupy 19.5% of the centre column
messages_fill_ratio     0.027           content is 43px of a 1576px region
widest_bubble           372px           9.7% of display width
```

Nothing reflows, nothing redistributes, no second column appears. **The greeting
bubble is 372 px wide on a 3840 px screen.** So 442 does not fail by tuning, it
fails **by construction**: the grid has one flexible track and gives it every
additional pixel. That is a layout change, not a spacing change, and it is the
reason section 3 of the addendum cannot be satisfied by adjusting max-widths.

That is the gap this document exists to size, now with numbers instead of
adjectives. It is not a defect in what shipped: 5.1.x deliberately built the
shell the addendum needs and deliberately did not claim section C complete.

**What is still unclaimed:** the animated open, mic arming, the close button, and
every one of the 84 required captures. Those are now *obtainable* — the same
colleague can drive a real browser at six resolutions and reach states through
real interactions rather than mocking them. They were impossible yesterday.


## Honest scale

Shell, core, visualizer, conversation layer with safe markdown, command bar,
activity rail, cinematic boot, mobile sheets, reduced motion, performance budget,
two documents, and 84 screenshots at 6 resolutions × 14 states.

**This is days, not hours.** It will not be compressed into one night, and saying
otherwise would be the same species of comfortable answer this release has spent
its whole length removing from the interface.

## Microphone lifecycle — resolved in 5.4.1

The fourth instance of "a control whose appearance disagrees with what it
measures", after `Online — LocalAI`, `401 → unreachable`, and the mic button's
`active` class. This one is the device itself.

**Measured on production 5.3.1** with a `getUserMedia` hook installed via
`addInitScript`, before any page script:

```
gum_before_any_click             1        <- no user gesture whatsoever
user_gesture_made                false
mic_btn_class                    "frost-mic-btn active"
tracks_before_close              ["live"]
tracks_after_close               ["live"]
tracks_3s_later                  ["live"]
CONTROL_gum_calls                1        <- acquired once, held for the tab
```

Stack: `AudioHub.acquire → AudioHub._ensureStream → AudioHub.js:233`.

**This reframes two earlier findings rather than adding a third.** The Google
Home heard at three metres, and the sentence spoken at a browser tab nobody was
looking at, were not far-field captures *during a voice turn*. They were
captures by a microphone that had been open since the page loaded. Every
threshold discussion in this document assumed the smaller window.

**Owner's decision:** the microphone's life is the command centre's life.
Opening the panel arms it; closing releases it; the wake word stays available
while the panel is open. Chosen explicitly *over* gating on an extra user
gesture, so opening the panel is the gesture.

**Shipped:**

| change | file |
|---|---|
| acquisition moved from page load to the panel `open` transition | `Frost.js` |
| `dismiss()` releases the wake-word claim via `suspend()` | `VoiceController.js` |
| `suspend()` / `resumeFromSuspend()` — release the claim, keep the ONNX models | `WakeWordDetector.js` |
| `resume()` refuses while suspended | `WakeWordDetector.js` |
| `isListening` derived from `detector.running`, not from having called `resume()` | `VoiceController.js` |

**The proof is `MediaStreamTrack.readyState === "ended"` on the same track
object that was handed out, with a control that it was `live` immediately
before** — a `stop()` called on the wrong stream object leaves `live` behind
while the source reads correct, and a test that never acquired anything passes
for the wrong reason.

**And a second assertion is required, which no microphone measurement can
supply.** A `dismiss()` that reached `wakeWordDetector.pause()` would show
`gum_calls: 1`, tracks `live`, mic button inactive — three green readings over a
dead listener holding an open microphone. Track state and hub refcount are both
downstream of resource holding; that failure is in work being done. After a
re-open, assert **`_chunkCount` is climbing**, with a pre-dismiss sample proving
it was already climbing. See lesson 31.

### Still unmeasured

**Behaviour without microphone permission.** The peer's `clearPermissions()`
did not take — `navigator.permissions.query` still returned `granted` and both
arms of the experiment ran in the same state. Nobody should infer "this only
affects users who granted permission" from that run. It is a null, and per
lesson 30 the shape of the null is worth checking before it is dismissed.