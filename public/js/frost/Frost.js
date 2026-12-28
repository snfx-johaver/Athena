import { assistantText } from './identity.js?v=4';
import { createHomeAssistantWidget } from './homeAssistantWidget.js?v=6';
import { attachHomeAutomationEditor } from './homeAutomationEditor.js?v=5';
import { isFrostDialogBackdropClick } from './dialogWindow.js?v=4';
import { createHomeAutomationSource, createHomeAutomationDomainWidget, createHomeSecurityWidget } from './homeAutomationRuntime.js?v=19';
import { createMarkdownWorkspaceWidget } from './markdownWorkspaceWidget.js?v=3';
import { createWidgetLayoutStore, pulseWidgetLayout } from './widgetLayoutStore.js?v=24';
import { createMediaWidget } from './mediaWidgets.js?v=10';
import { createMicrosoftTodoWidget } from './microsoftTodoWidget.js?v=12';
import { createCalendarWidget, calendarPresentationIntent } from './calendarWidget.js?v=20';
import { createNavigatorWidget, draftNavigatorRequest, navigatorPresentationIntent } from './navigatorWidget.js?v=35';
import { createCallsWidget } from './callsWidget.js?v=13';
import { widgetIcon } from './widgetIcons.js?v=7';
import { solarPhase } from './solarPhase.js?v=1';
import { resizeIcon } from './resizeIcon.js?v=2';
import { createDockedResize } from './dockedResize.js?v=1';
import { createThemeSelectorWidget } from './themeSelectorWidget.js?v=8';
import { initializeVisualMode } from './visualMode.js?v=1';
import { createInfrastructureRenderer } from './infrastructureWidget.js?v=8';
import { createUnifiCameraWidget, defaultCameraFloatingGeometry } from './unifiCameraWidget.js?v=12';
import { createFloatingWidgets, validFloatingWidget } from './floatingWidgets.js?v=9';
import { createVisualWidgets } from './visualWidgets.js?v=32';
import { activityPresentationIntent, agentCardPresentationIntent, agentTasksPresentationIntent, browserTasksPresentationIntent, clockPresentationIntent, contextualWidgetIds, curatorGalaxyPresentationIntent, explicitWidgetCommandLabel, githubPresentationIntent, homeAssistantPresentationIntent, infrastructurePresentationIntent, isExplicitWidgetCommand, isExplicitWidgetRequest, parseWidgetCommand, pulsePresentationIntent, requestFlowPresentationIntent, routingFlowPresentationIntent, sectionMetricsPresentationIntent, servicePresentationIntent, sitePresentationIntent, systemSecurityPresentationIntent, weatherPresentationIntent } from './widgetContext.js?v=55';
import './widgetCoordinator.js?v=36';
import { createWidgetGrid } from './widgetGrid.js?v=3';
import { createAgentWidgets, statusDot, statusTone } from './agentWidgets.js?v=412';
import { agentTaskFlows, createAgentTaskFlow } from './agentTaskFlow.js?v=4';
import { activityWidgetId, activityWidgetLayout, nativeApprovalPending, nativeTaskPresentation } from './nativeActivity.js?v=2';
import { createApprovalReceiptView } from './approvalReceiptView.js?v=3';
import { mountFrostRequestFlowWidget } from './requestFlowWidget.js?v=14';
import { VoiceController } from './VoiceController.js?v=415';
import { createEchoMonitor } from './echoMonitor.js?v=410';
import { VOICE_CONFIG, loadVoiceConfig } from './config.js?v=23';
import { fetchWithDeadline as sharedFetchWithDeadline } from './errors.js?v=3';
import { createVisualAudioMeter } from './visualAudio.js?v=1';
import { mountFrostHologram } from './hologram.js?v=28';

initializeVisualMode();
const echoMonitor = createEchoMonitor();
if (typeof window !== 'undefined') {
  window.addEventListener('frost:voice-timing', event => echoMonitor.observe(event.detail), { passive: true });
}

function setMicIcon(icon, recording) {
  if (!icon) return;
  const path = icon.querySelector('svg path');
  if (path) {
    if (!path.dataset.microphonePath) path.dataset.microphonePath = path.getAttribute('d');
    path.setAttribute('d', recording ? 'M6 6h12v12H6z' : path.dataset.microphonePath);
  } else {
    icon.textContent = recording ? '⏹️' : '🎙️';
  }
}

// ---- FROST VOICE INTEGRATION ----
// Connects the modular VoiceController (wake word, STT, TTS) to the existing
// Frost chat panel built by app.js.

// ---- 5.0 Command Center ----
//
// Read once, at setup, from the same public settings endpoint everything else
// uses. Not per-interaction: the flag is a deployment decision, and re-reading
// it mid-turn would let the interface change shape underneath someone who is
// mid-sentence.
//
// Any failure resolves to false. A settings endpoint that 500s, a network
// blip, a JSON parse error -- all of them mean "old behaviour", because the
// only safe interpretation of "I could not find out" is the one the owner has
// already been running for months.
async function loadCommandCenterFlag() {
  try {
    const res = await fetch('/api/settings/public');
    if (!res.ok) return false;
    const data = await res.json();
    return !!(data && data.frostCommandCenter && data.frostCommandCenter.enabled);
  } catch (_) {
    return false;
  }
}

(function initFrostVoice() {
  let pending = null;
  let restartRequested = false;
  function start() {
    if (window.Frost || window.SNFXAuthenticated !== true) return;
    if (pending) { restartRequested = true; return; }
    pending = (async () => {
      await loadVoiceConfig();
      if (window.SNFXAuthenticated === true) await setupVoice();
    })().catch(error => {
      console.error('[Frost] Voice setup failed:', error);
    }).finally(() => {
      pending = null;
      if (restartRequested) { restartRequested = false; start(); }
    });
  }
  document.addEventListener('snfx-auth', () => {
    if (window.SNFXAuthenticated === true) start();
  });
  start();
})();

// Helper: append a full message to the chat panel
// Helper: remove the greeting's wake-word instruction.
//
// Targeted by attribute (`data-frost-wake-promise`), not by matching the
// sentence. A text match would be a false negative with no symptom the moment
// anyone rewords the greeting -- the search looks healthy and returns nothing.
// The attribute is authored in the same markup as the sentence, so the two move
// together or the miss is visible in a diff.
//
// Idempotent: the mic can be denied several times per session, and this must
// not depend on being called once.
function retractWakeWordPromise(panel) {
  const promise = panel.querySelector('[data-frost-wake-promise]');
  if (promise) promise.remove();
}

function appendMessageToChat(panel, role, text) {
  const messagesEl = panel.querySelector('.frost-messages');
  if (!messagesEl) return;
  const div = document.createElement('div');
  div.className = `frost-msg frost-msg-${role}`;
  div.textContent = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

// Helper: append streaming text delta to the last assistant message (or create one)
let _currentAssistantMsg = null;
let _currentExecutionMetadata = null;
function appendDeltaToChat(panel, delta) {
  const messagesEl = panel.querySelector('.frost-messages');
  if (!messagesEl) return;

  if (!_currentAssistantMsg || !messagesEl.contains(_currentAssistantMsg)) {
    _currentAssistantMsg = document.createElement('div');
    _currentAssistantMsg.className = 'frost-msg frost-msg-assistant';
    messagesEl.appendChild(_currentAssistantMsg);
  }
  let content = _currentAssistantMsg.querySelector('.frost-msg-content');
  if (!content) {
    content = document.createElement('span');
    content.className = 'frost-msg-content';
    _currentAssistantMsg.appendChild(content);
  }
  content.textContent += delta;
  if (window._frostAppendExecutionVisibility) {
    window._frostAppendExecutionVisibility(_currentAssistantMsg, _currentExecutionMetadata);
  }
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

// Reset assistant message accumulator when a new response starts
function resetAssistantDelta() {
  _currentAssistantMsg = null;
  _currentExecutionMetadata = null;
}

function setupTalkTextInput(panel, controller) {
  const input = panel.querySelector('.frost-input');
  const box = panel.querySelector('.frost-input-box');
  if (!input || !box) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'frost-send-btn';
  button.textContent = 'Talk';
  button.setAttribute('aria-label', 'Talk');
  button.addEventListener('click', async () => {
    const text = input.value.trim();
    if (button.disabled) return;
    button.disabled = true;
    try {
      if (await controller.recoverRealtimeText()) return;
      if (!text) return;
      await controller.sendRealtimeText(text);
      if (input.value.trim() === text) input.value = '';
    } catch (error) {
      console.error('[Frost] Talk text could not be sent:', error);
      controller.onError('⚠');
    } finally {
      button.disabled = false;
    }
  });
  box.appendChild(button);
}

async function setupVoice() {
  // Wait for the Frost panel to exist (built by app.js after auth)
  let panel, orb;
  try {
    panel = await waitForElement('.frost-panel');
    orb = document.querySelector('.frost-orb');
  } catch {
    console.warn('[Frost] Chat panel not found — voice integration skipped');
    return;
  }
  if (!panel.isConnected || window.SNFXAuthenticated !== true) return;

  const statusEl = panel.querySelector('.frost-header-status');
  const holograms = [];
  const wakeHandoffKey = 'frost:wake-handoff';
  let micEnabledByDefault = false;
  try {
    const defaults = await (window.SNFXFeatureDefaultsReady || Promise.resolve({}));
    micEnabledByDefault = defaults && defaults.frostMicEnabled === true;
  } catch {
    // Missing public settings keeps the privacy-preserving muted default.
  }
  if (!panel.isConnected || window.SNFXAuthenticated !== true) return;

  // The resting label for the panel's status line.
  //
  // It read "Online — LocalAI", asserted from this file in two places and
  // baked into app.js's markup as a third. It was never derived from
  // anything: the backend could be stopped, the container down, the whole
  // service unreachable, and this still said Online. A string shaped like
  // telemetry that is not connected to an instrument.
  //
  // Spec 279 forbids fabricating system health and 309 names fake telemetry
  // outright, so the health claim went first. This comment then said "the
  // provider name stays because it is a real configuration fact" -- and that
  // was wrong in the same way, one layer down. It is not a configuration fact;
  // it is a hardcoded literal that happens to be shaped like one. It was also
  // simply false: LOCALAI_BASE_URL points at an Llama container, proven by
  // the configured provider connection; catalogue is not a residency measurement.
  //
  // The name is not replaced with "Llama". getCloudProvider() shows the
  // backend is configurable and there is a live OpenAI path, so a second
  // hardcoded vendor is the identical defect in a new colour -- correct today,
  // false the next time it is switched, with nothing to detect the drift.
  //
  // It is described by what it IS rather than who makes it. Same reasoning as
  // describeProbeFailure: a name that cannot be wrong beats a name that
  // happens to be right.
  let providerName = window.frostProviderName || 'Llama';
  const IDLE_STATUS_TEXT = 'Llama models';
  const idleStatusText = () => providerName === 'Llama'
    ? IDLE_STATUS_TEXT
    : `${providerName} models`;

  // The status label has ELEVEN writers and no owner.
  //
  // A peer measured the denied-microphone click with a MutationObserver reading
  // each record's own addedNodes/removedNodes, and caught six writes to this one
  // element inside a single millisecond:
  //
  //   +501ms  Local models -> "Listening..." -> "Waiting for Frost..."
  //           -> "Listening..." -> "Mic access denied..." -> Local models
  //
  // The error existed for under one millisecond. `onError` writes it, the
  // denial resolves the turn, `onStateChange` runs immediately after and its
  // `else` branch writes the resting label over it. The state handler always
  // wins because it always runs last.
  //
  // The 5-second setTimeout that was supposed to restore the label was dead
  // code: it fired at +5503ms and rewrote 'Local models' over 'Local models'.
  //
  // MY STATED CAUSE FOR THIS WAS WRONG, AND THE CAUSE DETERMINES THE FIX.
  // I diagnosed it as "the classic header is not shown in command-centre mode"
  // -- a visibility problem, whose fix is to move the message somewhere
  // visible. The peer measured `offsetParent !== null` and `display: block`,
  // and the text vanishing in under a millisecond regardless. It is a LIFETIME
  // problem. Moving a message that gets overwritten does not stop it being
  // overwritten; it only changes which element does the overwriting.
  //
  // So the fix is ownership, not location: a write may CLAIM the label for a
  // period, and routine state writes decline to overwrite an unexpired claim.
  // Errors claim; status updates do not.
  let statusClaimUntil = 0;
  let statusReleaseTimer = null;
  let statusIsIdle = true;

  function setStatus(text, claimMs) {
    if (!statusEl) return;

    if (claimMs) {
      statusIsIdle = false;
      statusClaimUntil = Date.now() + claimMs;
      statusEl.textContent = text;
      // Release explicitly rather than trusting a later state change to arrive.
      // A denial that resolves the turn may be the last event for minutes, and
      // an error that never clears is its own kind of stale claim.
      if (statusReleaseTimer) clearTimeout(statusReleaseTimer);
      statusReleaseTimer = setTimeout(() => {
        statusReleaseTimer = null;
        if (Date.now() >= statusClaimUntil) {
          statusClaimUntil = 0;
          statusIsIdle = true;
          statusEl.textContent = idleStatusText();
        }
      }, claimMs);
      return;
    }

    if (Date.now() < statusClaimUntil) return;
    statusIsIdle = text === idleStatusText();
    statusEl.textContent = text;
  }
  const micBtn = panel.querySelector('.frost-mic-btn');
  const inputEl = panel.querySelector('.frost-input');
  const sendBtn = panel.querySelector('.frost-send-btn');
  const closeBtn = panel.querySelector('.frost-close-btn');

  // Create mic level indicator on the orb
  let micLevelRing = null;
  if (orb) {
    const orbCloud = orb.querySelector('.frost-orb-cloud');
    if (orbCloud) {
      micLevelRing = document.createElement('div');
      micLevelRing.className = 'frost-mic-level-ring';
      orbCloud.appendChild(micLevelRing);
    }
  }

  // Track whether the current response was triggered by voice (so we know to speak it)
  let voiceTriggered = false;

  // ---- 5.0 mode controller ----
  //
  // Constructed regardless of the flag, and disabled by default. A controller
  // that exists but derives ambient for every input is far easier to reason
  // about than a `modes && modes.setVoiceState(...)` guard at each of the four
  // call sites below -- one of which would eventually be forgotten.
  const commandCenterEnabled = await loadCommandCenterFlag();
  if (!panel.isConnected || window.SNFXAuthenticated !== true) return;
  const ModesCtor = (typeof window !== 'undefined' && window.FrostModes) || null;

  // Resolved per call, deliberately NOT captured in a const here.
  //
  // A peer traced the blank-meter class one file further out than I had. This
  // was a `const` snapshot taken on the line after `await loadCommandCenterFlag()`
  // -- an await on a network fetch. If `window.FrostStateMachine` were not
  // present at that instant it would be null FOREVER, and every state broadcast
  // would return silently, with no error and no symptom. Combined with
  // noteMicPermission's dedupe, a single dropped denial broadcast is permanent.
  //
  // It was safe only because index.html loads FrostState.js as a CLASSIC,
  // parser-blocking script and Frost.js as a module (deferred), so the former
  // always runs first. THE GUARANTEE FOR A GUARD IN THIS FILE WAS ENFORCED BY AN
  // ATTRIBUTE IN A DIFFERENT FILE. Adding `type="module"` to that one tag --
  // routine modernisation, and the neighbouring frost scripts are classic too,
  // so it would read as tidying -- would blank every meter permanently with this
  // file unchanged and every test still green.
  //
  // The counterintuitive part: the `await` above is what usually saves us, so a
  // FASTER flag fetch narrows the margin. The fast path was the dangerous one.
  //
  // A per-call lookup costs one property access per broadcast and removes the
  // ordering dependency outright, which is worth more than the snapshot ever was.
  const resolveStateFromFlags = () => (typeof window !== 'undefined'
    && window.FrostStateMachine
    && window.FrostStateMachine.stateFromFlags) || null;

  const modes = ModesCtor
    ? new ModesCtor({ enabled: commandCenterEnabled, root: document.body })
    : { setVoiceState() {}, setPanelOpen() {}, setCommandCenterRequested() {}, apply() {} };

  // Write the initial classes. Without this the body carries no mode class
  // until the first state change, so the very first transition animates from
  // an unstyled baseline.
  modes.apply();

  // The command centre's DOM is built only when the flag is on.
  //
  // The stylesheet loads unconditionally because CSS that matches nothing is
  // free and avoids a flash of unstyled interface at enable time. DOM is not
  // free: it is nodes in the tree, it is queryable, and it is one more thing
  // that could interact with app.js. So with the flag off this function does
  // not run and the page has exactly the node count 4.24.0 had -- which is the
  // property the flag-off gate actually tests.
  // A monotonic clock for the latency readouts. `performance.now()` is immune
  // to the wall clock being stepped mid-turn, which `Date.now()` is not -- and
  // a clock adjustment during an NTP sync would otherwise produce a negative
  // or absurd "response time" that looks exactly like a measurement.
  const nowMs = () => (
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now()
  );

  // Assigned after the controller is constructed below. A plain `let` rather
  // than reaching for the `const` directly, because the readouts are wired up
  // here but read later, and touching a `const` before its initialiser throws
  // rather than returning undefined.
  let voiceControllerRef = null;

  function buildCommandCenterSurface() {
    if (!commandCenterEnabled || document.body?.dataset.frostStandalone !== 'true') return null;
    if (document.querySelector('.frost-cc-surface')) return null;

    const scrim = document.createElement('div');
    scrim.className = 'frost-cc-scrim';

    const surface = document.createElement('div');
    surface.className = 'frost-cc-surface';
    surface.setAttribute('role', 'region');
    surface.setAttribute('aria-label', assistantText('Frost command centre'));
    // Hidden from assistive tech until it is actually the active mode. The CSS
    // uses visibility, which already removes it from the accessibility tree,
    // but aria-hidden is what a screen reader honours if the stylesheet fails
    // to load -- and a stylesheet failing is exactly when you do not want a
    // full invisible interface announced over the real page.
    surface.setAttribute('aria-hidden', 'true');

    const main = document.createElement('div');
    main.className = 'frost-cc-main';
    const usesChatFirstMobileLayout = () => window.matchMedia('(max-width: 1120px)').matches;
    const restoreMobileChatPosition = () => {
      if (!usesChatFirstMobileLayout()) return;
      surface.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    };

    const syncMobileViewport = () => {
      const viewport = window.visualViewport;
      const viewportTop = Math.round(viewport ? viewport.offsetTop : 0);
      const nav = document.getElementById('nav');
      const navBottom = nav ? Math.round(nav.getBoundingClientRect().bottom) : viewportTop;
      const messages = surface.querySelector('.frost-messages');
      const keepLatestVisible = !messages
        || messages.scrollHeight - messages.scrollTop - messages.clientHeight < 48;
      surface.style.setProperty(
        '--frost-cc-viewport-height',
        `${Math.round(viewport ? viewport.height : window.innerHeight)}px`
      );
      surface.style.setProperty(
        '--frost-cc-viewport-top',
        `${viewportTop}px`
      );
      surface.style.setProperty('--frost-cc-nav-offset', `${Math.max(0, navBottom - viewportTop)}px`);
      if (messages && keepLatestVisible) {
        requestAnimationFrame(() => {
          messages.scrollTop = messages.scrollHeight;
        });
      }
    };
    syncMobileViewport();
    window.addEventListener('resize', syncMobileViewport, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', syncMobileViewport, { passive: true });
      window.visualViewport.addEventListener('scroll', syncMobileViewport, { passive: true });
    }
    const navigation = document.getElementById('nav');
    if (navigation && typeof ResizeObserver === 'function') {
      new ResizeObserver(syncMobileViewport).observe(navigation);
    }

    // ---- Header: what Frost is doing, and how fast ----------------------
    const header = document.createElement('header');
    header.className = 'frost-cc-header';

    const state = document.createElement('div');
    state.className = 'frost-cc-state';
    state.setAttribute('data-state', 'idle');
    // Polite, not assertive: this narrates Frost's own status. Assertive would
    // interrupt a screen reader mid-sentence every time the state changed,
    // several times per turn.
    state.setAttribute('aria-live', 'polite');
    state.textContent = 'Idle';

    const meters = document.createElement('div');
    meters.className = 'frost-cc-meters';

    const catalogButton = document.createElement('button');
    catalogButton.type = 'button';
    catalogButton.className = 'frost-cc-catalog-button';
    catalogButton.setAttribute('aria-haspopup', 'dialog');
    catalogButton.setAttribute('aria-expanded', 'false');
    const catalogIcon = document.createElement('span');
    catalogIcon.className = 'frost-cc-catalog-button-icon';
    catalogIcon.setAttribute('aria-hidden', 'true');
    catalogIcon.textContent = '\u25a6';
    const catalogLabel = document.createElement('span');
    catalogLabel.className = 'frost-cc-catalog-button-label';
    catalogLabel.textContent = 'Widgets';
    catalogButton.append(catalogIcon, catalogLabel);

    const layoutPicker = document.createElement('div');
    layoutPicker.className = 'frost-cc-layout-picker';
    const layoutButton = document.createElement('button');
    layoutButton.type = 'button';
    layoutButton.className = 'frost-cc-catalog-button frost-cc-layout-button';
    layoutButton.textContent = 'Layouts';
    layoutButton.setAttribute('aria-haspopup', 'true');
    layoutButton.setAttribute('aria-expanded', 'false');
    layoutButton.disabled = true;
    const layoutMenu = document.createElement('div');
    layoutMenu.className = 'frost-cc-layout-menu';
    layoutMenu.hidden = true;
    layoutPicker.appendChild(layoutButton);
    surface.appendChild(layoutMenu);

    // Every meter starts hidden and is revealed by its first real value.
    //
    // This is the whole discipline of this header. A field that renders "--"
    // or "0 ms" before anything has been measured is indistinguishable from a
    // field reporting a real zero, and the reader cannot tell which they are
    // looking at. Absent means not measured; present means measured.
    function meter(key, label) {
      const el = document.createElement('div');
      el.className = 'frost-cc-meter';
      el.setAttribute('data-meter', key);
      el.hidden = true;

      const k = document.createElement('span');
      k.className = 'frost-cc-meter-k';
      k.textContent = label;

      const v = document.createElement('span');
      v.className = 'frost-cc-meter-v';

      el.appendChild(k);
      el.appendChild(v);
      meters.appendChild(el);

      return {
        set(text) {
          if (text === null || text === undefined || text === '') {
            el.hidden = true;
            v.textContent = '';
            return;
          }
          v.textContent = String(text);
          el.hidden = false;
        },
      };
    }

    // Spec 269 and 272 list voice state and assistant state as separate
    // fields, and they are genuinely two different facts even though both
    // come from one flags object: the microphone is either capturing or it is
    // not, independently of what Frost is doing with what it already heard.
    // The pill carries the assistant state; this carries the microphone.
    const micMeter = meter('mic', 'Mic');
    // "Is Frost listening for its name" -- a NARROWER question than the Mic
    // meter's "can we record at all", and the reason it gets its own row.
    //
    // A peer measured the alternative in production: after 5.4.9 stopped the
    // Mic meter reporting `unavailable` for a failed AudioWorklet, a page with
    // a dead wake word rendered IDENTICALLY to a healthy one in every meter
    // here. Correct, and silent. Widening Mic's value set again would answer
    // this question at the cost of the next one, which is how that bug was
    // made; the honest value for a dead wake word is `idle`, and `idle` is
    // already what health looks like.
    const wakeMeter = meter('wake', 'Wake word');
    // Spec 270. Read straight off the WebSocket's own readyState -- the
    // socket is the authority on whether it is connected, and anything we
    // cached alongside it would be a second, staler answer to the same
    // question.
    const linkMeter = meter('link', 'Realtime');
    // Spec 271: measured, and only ever measured. See recordLatency below.
    const replyMeter = meter('reply', 'Response');
    const thinkMeter = meter('think', 'Processing');

    const headerActions = document.createElement('div');
    headerActions.className = 'frost-cc-header-actions';
    headerActions.appendChild(meters);
    header.appendChild(state);
    header.appendChild(headerActions);
    main.appendChild(header);

    // The chat panel becomes the command centre's content.
    //
    // It is not a new interface. Everything the owner uses -- streaming,
    // TTS, wake word, model selection, the orb canvas -- already works in
    // `.frost-panel`, and a second implementation would regress all of it to
    // gain a layout. So the surface hosts the real panel instead of imitating
    // it. That is spec line 276 read literally: reuse the same components.
    //
    // Moving a node preserves its listeners and its canvas contexts, so the
    // handlers app.js bound before this runs survive the move. Nothing depends
    // on where the panel sits: every rule in style.css is `.frost-panel ...`
    // with no ancestor requirement, and app.js appends it to body exactly once.
    //
    // This is also why the panel was invisible rather than replaced: it is
    // already `position: fixed; inset: 0; z-index: 9001`, so it was covering
    // this surface at z-index 100 rather than losing to it. Two full-screen
    // overlays, the wrong one on top. The CSS takes the panel out of fixed
    // positioning once it lives here, and the grid does the layout.
    if (panel && panel.parentNode !== main) {
      main.appendChild(panel);
    }
    const toolbarStart = panel?.querySelector('.frost-chat-toolbar-start');
    if (toolbarStart) {
      toolbarStart.classList.add('frost-secondary-controls');
      toolbarStart.appendChild(catalogButton);
    } else {
      headerActions.appendChild(catalogButton);
    }
    catalogButton.parentElement.appendChild(layoutPicker);

    // ---- Left rail: service status (spec 260-262) ------------------------
    //
    // "Only using data already available through existing health mechanisms."
    // Every row below is read from something that already existed before this
    // release: /api/health, /api/version, the browser's own network flag, and
    // the real model <select> the owner picks from. Nothing here is computed,
    // inferred or assumed, and a failed fetch renders "unreachable" -- which
    // is a fact about the service, not a placeholder standing in for one.
    const railLeft = document.createElement('aside');
    railLeft.className = 'frost-cc-rail frost-cc-rail-left';
    railLeft.setAttribute('aria-label', 'Service status');
    let widgetManager = null;

    const svcPanel = document.createElement('section');
    svcPanel.className = 'frost-cc-pulse-section';
    svcPanel.dataset.pulseFeed = 'services';
    svcPanel.dataset.reading = 'absent';

    const svcTitle = document.createElement('h3');
    svcTitle.className = 'frost-text-heading frost-cc-pulse-section-title';
    svcTitle.textContent = 'Services';
    svcPanel.appendChild(svcTitle);

    const kv = document.createElement('dl');
    kv.className = 'frost-cc-kv';
    svcPanel.appendChild(kv);

    function row(label) {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = 'Awaiting reading';
      kv.appendChild(dt);
      kv.appendChild(dd);
      return {
        label(text) {
          dt.textContent = text === null || text === undefined ? '' : String(text);
        },
        set(text, bad) {
          dd.textContent = text === null || text === undefined ? '' : String(text);
          if (['Status', 'Network'].includes(label) && text) {
            const tone = bad ? 'issue' : /^(ok|online)$/i.test(text) ? 'ok' : 'unknown';
            dd.prepend(statusDot(tone, `${label}: ${text}`));
          }
          if (bad) dd.setAttribute('data-bad', 'true');
          else dd.removeAttribute('data-bad');
        },
      };
    }

    const rows = {
      status: row('Status'),
      uptime: row('Uptime'),
      build: row('Build'),
      // Labelled by function, not by vendor. See IDLE_STATUS_TEXT above: this
      // row said "LocalAI" while the endpoint was an Llama container, so the
      // rail was reporting a true status under a false component name.
      provider: row(`${providerName} models`),
      network: row('Network'),
      model: row('Model'),
      // Which engine actually SPOKE, and why it was not the one asked for.
      //
      // Blank until Frost has said something, for the same reason every other
      // row here is blank before its probe resolves: no utterance has happened
      // yet, so there is no measurement, and a row reading "XTTS" before a
      // single request has been made would be an assumption wearing a fact.
      //
      // This is the SELF-CLEARING half of the degradation report. The activity
      // rail on the right keeps the history; this row always shows the current
      // truth, so a turn that recovers onto XTTS overwrites the warning and
      // drops the bad flag without anyone dismissing anything.
      voice: row('Voice'),
    };

    // ---- Clock widget --------------------------------------------------
    //
    // Uses the current instant and saved site timezone, without a live probe.
    // Placed first in the left rail so the
    // surface never opens to an empty column while the service probes above
    // are still in flight.
    const clockPanel = document.createElement('section');
    clockPanel.className = 'frost-cc-panel frost-cc-clock-panel';

    const clockTitle = document.createElement('h2');
    clockTitle.className = 'frost-cc-title';
    clockTitle.textContent = 'Clock';
    clockPanel.appendChild(clockTitle);

    const clockLayout = document.createElement('div');
    clockLayout.className = 'frost-cc-clock-layout';
    clockPanel.appendChild(clockLayout);

    const clockPhase = document.createElement('div');
    clockPhase.className = 'frost-cc-clock-phase';
    clockPhase.setAttribute('aria-live', 'polite');
    clockLayout.before(clockPhase);
    let clockMode = 'digital';
    const clockFace = document.createElement('button');
    clockFace.type = 'button';
    clockFace.className = 'frost-cc-clock-face is-digital';
    clockFace.setAttribute('aria-label', 'Switch to analogue clock');
    clockFace.title = 'Switch between analogue and digital clock';
    const analogClock = document.createElement('div');
    analogClock.className = 'frost-cc-analog-clock';
    analogClock.setAttribute('aria-hidden', 'true');
    for (let mark = 0; mark < 12; mark++) {
      const tick = document.createElement('span');
      tick.className = mark % 3 === 0
        ? 'frost-cc-clock-mark frost-cc-clock-mark-major'
        : 'frost-cc-clock-mark';
      tick.style.setProperty('--clock-mark-angle', `${mark * 30}deg`);
      analogClock.appendChild(tick);
    }
    const hourHand = document.createElement('span');
    hourHand.className = 'frost-cc-clock-hand frost-cc-clock-hour';
    const minuteHand = document.createElement('span');
    minuteHand.className = 'frost-cc-clock-hand frost-cc-clock-minute';
    const secondHand = document.createElement('span');
    secondHand.className = 'frost-cc-clock-hand frost-cc-clock-second';
    const clockPin = document.createElement('span');
    clockPin.className = 'frost-cc-clock-pin';
    analogClock.append(hourHand, minuteHand, secondHand, clockPin);
    const digitalClock = document.createElement('span');
    digitalClock.className = 'frost-cc-clock-digital';
    digitalClock.setAttribute('aria-hidden', 'true');
    clockFace.append(analogClock, digitalClock);
    clockLayout.appendChild(clockFace);
    clockFace.addEventListener('click', () => {
      clockMode = clockMode === 'analog' ? 'digital' : 'analog';
      clockFace.classList.toggle('is-digital', clockMode === 'digital');
      clockFace.setAttribute('aria-label', `${digitalClock.textContent}. Switch to ${clockMode === 'digital' ? 'analogue' : 'digital'} clock`);
    });

    const clockKv = document.createElement('dl');
    clockKv.className = 'frost-cc-kv';
    clockLayout.appendChild(clockKv);

    function clockRow(label) {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = '';
      clockKv.appendChild(dt);
      clockKv.appendChild(dd);
      return { set(text) { dd.textContent = text; } };
    }

    const clockRows = {
      greeting: clockRow('Welcome'),
      date: clockRow('Date'),
    };
    const clockProgress = document.createElement('div');
    clockProgress.className = 'frost-cc-clock-progress';
    clockProgress.setAttribute('aria-hidden', 'true');
    const clockProgressFill = document.createElement('span');
    clockProgress.appendChild(clockProgressFill);
    clockPanel.appendChild(clockProgress);
    let solarLocation = null;
    function renderSolarTime(data) {
      solarLocation = data && Number.isFinite(data.latitude) && Number.isFinite(data.longitude)
        ? { latitude: data.latitude, longitude: data.longitude } : null;
    }

    function renderClock() {
      const now = new Date();
      clockRows.greeting.set(window.FrostPersona.greeting(Math.floor(now.getTime() / 60000)));
      const parts = window.SNFXTime.parts(now);
      const seconds = Number(parts.second);
      const minutes = Number(parts.minute) + seconds / 60;
      const hours = (Number(parts.hour) % 12) + minutes / 60;
      hourHand.style.transform = `rotate(${hours * 30}deg)`;
      minuteHand.style.transform = `rotate(${minutes * 6}deg)`;
      secondHand.style.transform = `rotate(${seconds * 6}deg)`;
      const time = window.SNFXTime.time(now);
      // Keep the separators mounted so their pulse survives each clock tick.
      time.split(/(:)/).flatMap((part, index) => index === 4
        ? [part.slice(0, 2), part.slice(2)] : [part]).forEach((part, index) => {
        let segment = digitalClock.children[index];
        if (!segment) {
          segment = document.createElement('span');
          if (part === ':') segment.className = 'frost-cc-clock-colon';
          else if (index === 4) segment.className = 'frost-cc-clock-seconds';
          digitalClock.appendChild(segment);
        }
        if (segment.textContent !== part) segment.textContent = part;
      });
      clockFace.setAttribute('aria-label', `${time}. Switch to ${clockMode === 'digital' ? 'analogue' : 'digital'} clock`);
      const phase = solarLocation && solarPhase(now, solarLocation.latitude, solarLocation.longitude);
      const phaseText = phase ? `${phase === 'Night' ? '☾' : '☀'}  ${phase}` : 'Solar phase unavailable';
      if (clockPhase.textContent !== phaseText) clockPhase.textContent = phaseText;
      clockProgressFill.style.transform = `scaleX(${(seconds + 1) / 60})`;
      clockRows.date.set(window.SNFXTime.date(now, {
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
      }));
    }
    window.addEventListener('snfx:time-settings', renderClock);
    window.addEventListener('snfx:instance-identity', renderClock);
    renderSolarTime(null);

    railLeft.appendChild(clockPanel);

    // ---- Weather widget ------------------------------------------------
    //
    // Built now, attached only after the authenticated weather endpoint
    // returns. That keeps a disabled widget out of the rail entirely and
    // avoids a permanent loading card when the command centre is never opened.
    // The endpoint itself caches Open-Meteo responses; this surface only asks
    // while it is visible.
    const weatherPanel = document.createElement('section');
    weatherPanel.className = 'frost-cc-panel frost-cc-weather';

    const weatherHead = document.createElement('div');
    weatherHead.className = 'frost-cc-weather-head';
    const weatherTitle = document.createElement('h2');
    weatherTitle.className = 'frost-cc-title';
    weatherTitle.textContent = 'Weather';
    const weatherFreshness = document.createElement('span');
    weatherFreshness.className = 'frost-cc-weather-freshness';
    weatherHead.append(weatherTitle, weatherFreshness);

    const weatherLocation = document.createElement('div');
    weatherLocation.className = 'frost-cc-weather-location';

    const weatherCurrent = document.createElement('div');
    weatherCurrent.className = 'frost-cc-weather-current';
    const weatherIcon = document.createElement('div');
    weatherIcon.className = 'frost-cc-weather-icon';
    weatherIcon.setAttribute('aria-hidden', 'true');
    const weatherNow = document.createElement('div');
    weatherNow.className = 'frost-cc-weather-now';
    const weatherTemp = document.createElement('div');
    weatherTemp.className = 'frost-cc-weather-temp';
    const weatherCondition = document.createElement('div');
    weatherCondition.className = 'frost-cc-weather-condition';
    const weatherFeels = document.createElement('div');
    weatherFeels.className = 'frost-cc-weather-feels';
    weatherNow.append(weatherTemp, weatherCondition, weatherFeels);
    weatherCurrent.append(weatherIcon, weatherNow);

    const weatherMetrics = document.createElement('div');
    weatherMetrics.className = 'frost-cc-weather-metrics';
    const weatherHumidity = document.createElement('span');
    const weatherWind = document.createElement('span');
    weatherMetrics.append(weatherHumidity, weatherWind);

    const weatherForecast = document.createElement('div');
    weatherForecast.className = 'frost-cc-weather-forecast';
    weatherForecast.setAttribute('aria-live', 'polite');
    const weatherView = document.createElement('div');
    weatherView.className = 'frost-cc-weather-view';
    weatherView.setAttribute('role', 'group');
    weatherView.setAttribute('aria-label', 'Forecast view');
    let weatherViewMode = 'daily';
    let weatherForecastData = null;
    const weatherViewButtons = new Map();
    for (const [mode, label] of [['daily', 'Daily'], ['hourly', 'Hourly']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('aria-pressed', String(mode === weatherViewMode));
      button.addEventListener('click', () => {
        weatherViewMode = mode;
        for (const [value, control] of weatherViewButtons) control.setAttribute('aria-pressed', String(value === mode));
        renderWeatherForecast();
      });
      weatherViewButtons.set(mode, button);
      weatherView.appendChild(button);
    }

    weatherMetrics.appendChild(weatherView);
    weatherPanel.append(
      weatherHead,
      weatherLocation,
      weatherCurrent,
      weatherMetrics,
      weatherForecast,
    );

    function attachWeather() {
      if (weatherPanel.isConnected) return;
      if (widgetManager) widgetManager.attach(weatherPanel, 'left');
      else railLeft.appendChild(weatherPanel);
    }

    function renderWeather(data) {
      if (!data || data.enabled === false) {
        renderSolarTime(null);
        if (weatherPanel.isConnected) weatherPanel.remove();
        return false;
      }
      const current = data.current || {};
      renderSolarTime(data);
      weatherPanel.setAttribute('data-weather', String(current.condition || 'unknown').toLowerCase());
      weatherLocation.textContent = String(data.location || '');
      weatherIcon.textContent = String(current.icon || '◌');
      weatherTemp.textContent = Number.isFinite(current.temperatureC)
        ? `${current.temperatureC}°`
        : '—';
      weatherCondition.textContent = String(current.condition || 'Weather unavailable');
      weatherFeels.textContent = Number.isFinite(current.apparentC)
        ? `Feels like ${current.apparentC}°C`
        : '';
      weatherHumidity.textContent = Number.isFinite(current.humidityPercent)
        ? `💧 ${current.humidityPercent}%`
        : '💧 —';
      weatherWind.textContent = Number.isFinite(current.windKmh)
        ? `↝ ${current.windKmh} km/h`
        : '↝ —';
      weatherFreshness.textContent = data.stale ? 'cached' : 'live';
      weatherFreshness.setAttribute('data-stale', data.stale ? 'true' : 'false');

      weatherForecastData = data;
      renderWeatherForecast();
      attachWeather();
      return true;
    }

    function renderWeatherForecast() {
      weatherForecast.replaceChildren();
      const hourly = weatherViewMode === 'hourly';
      const data = weatherForecastData;
      const entries = data && (hourly ? data.hours : data.days);
      weatherForecast.setAttribute('aria-label', hourly
        ? `Next five hours (${data?.timezone || 'location time'})` : 'Five-day forecast');
      if (!Array.isArray(entries) || !entries.length) {
        const unavailable = document.createElement('span');
        unavailable.className = 'frost-cc-weather-unavailable';
        unavailable.textContent = hourly ? 'Hourly forecast unavailable' : 'Daily forecast unavailable';
        weatherForecast.appendChild(unavailable);
        return;
      }
      for (const day of entries.slice(0, 5)) {
        const item = document.createElement('div');
        item.className = 'frost-cc-weather-day';
        item.title = String(day.condition || '');

        const name = document.createElement('span');
        name.className = 'frost-cc-weather-day-name';
        if (hourly) {
          try {
            const time = window.SNFXTime.fromWallTime(day.time.slice(0, 10), day.time.slice(11), data.timezone);
            name.textContent = window.SNFXTime.time(time, { hour: '2-digit', minute: '2-digit' });
            item.title = `${window.SNFXTime.dateTime(time)} (${window.SNFXTime.preferences.siteTimeZone}): ${day.condition || ''}`;
          } catch (error) {
            name.textContent = 'Unavailable';
            item.title = error.message;
          }
        } else {
          const date = new Date(`${day.date}T12:00:00`);
          name.textContent = Number.isNaN(date.getTime())
            ? ''
            : window.SNFXTime.date(day.date, { weekday: 'short' }).slice(0, 2);
        }

        const icon = document.createElement('span');
        icon.className = 'frost-cc-weather-day-icon';
        icon.textContent = String(day.icon || '◌');

        const temps = document.createElement('span');
        temps.className = 'frost-cc-weather-day-temps';
        temps.textContent = hourly ? `${day.temperatureC}°` : `${day.maxC}° ${day.minC}°`;

        const rain = document.createElement('span');
        rain.className = 'frost-cc-weather-day-rain';
        rain.textContent = `💧${day.precipitationPercent}%`;

        item.append(name, icon, temps, rain);
        weatherForecast.appendChild(item);
      }
    }

    function renderWeatherError() {
      renderSolarTime(null);
      weatherPanel.setAttribute('data-weather', 'unavailable');
      weatherLocation.textContent = 'Forecast unavailable';
      weatherIcon.textContent = '◌';
      weatherTemp.textContent = '—';
      weatherCondition.textContent = 'Could not refresh';
      weatherFeels.textContent = '';
      weatherHumidity.textContent = '💧 —';
      weatherWind.textContent = '↝ —';
      weatherFreshness.textContent = 'offline';
      weatherFreshness.setAttribute('data-stale', 'true');
      weatherForecastData = null;
      renderWeatherForecast();
      attachWeather();
    }

    // ---- Site telemetry panel -------------------------------------------
    //
    // Same honesty rule as the Service panel above: every field comes from
    // /api/telemetry, which reports only what server.js already knows about
    // its own process (see the route's comment in server.js). No request
    // counts, no host metrics, nothing shelled out -- if a candidate metric
    // is not already tracked in-process it is simply not a row here.
    const sitePanel = document.createElement('section');
    sitePanel.className = 'frost-cc-pulse-section';
    sitePanel.dataset.pulseFeed = 'site';
    sitePanel.dataset.reading = 'absent';

    const siteTitle = document.createElement('h3');
    siteTitle.className = 'frost-text-heading frost-cc-pulse-section-title';
    siteTitle.textContent = 'Site';
    sitePanel.appendChild(siteTitle);

    const siteKv = document.createElement('dl');
    siteKv.className = 'frost-cc-kv';
    sitePanel.appendChild(siteKv);

    function siteRow(label) {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = 'Awaiting reading';
      siteKv.appendChild(dt);
      siteKv.appendChild(dd);
      return {
        set(text, bad) {
          dd.textContent = text === null || text === undefined ? '' : String(text);
          if (bad) dd.setAttribute('data-bad', 'true');
          else dd.removeAttribute('data-bad');
        },
      };
    }

    const siteRows = {
      version: siteRow('Version'),
      node: siteRow('Node'),
      uptime: siteRow('Uptime'),
      db: siteRow('Database'),
    };

    // ---- Stack Pulse: live vitals -----------------------------------------
    //
    // Fed by /api/frost/pulse. Three things about this panel are load-bearing
    // and none of them are aesthetic choices.
    //
    // 1. NOTHING HERE IS PROPORTIONAL. A load average is an unbounded
    //    run-queue length and the host core count could not be established
    //    from inside the container (see the route comment in server.js), so
    //    there is no maximum to draw against. A bar, a dial, a gauge or a
    //    percentage would all invent a SCALE on top of a real number, which is
    //    the same failure as inventing the number. Magnitudes are therefore
    //    rendered as TEXT, and the only geometry in the SVG is one mark per
    //    one real thing -- a node per agent, a tick per queued item -- which
    //    needs no denominator to be true.
    //
    // 2. A MEASURED ZERO IS NOT AN ABSENCE. `queue.depth === 0` is a real
    //    reading: the queue genuinely reports nothing in flight. That renders
    //    as zero. An unmeasured value renders as "no data" and is visibly
    //    dead. The two must never look alike, which is why absence is styled
    //    (desaturated, motionless) and not merely worded.
    //
    // 3. NO GPU ROW. Not obtainable from this container at all, so it is
    //    absent rather than permanently blank -- a slot that is never once
    //    populated stops reading as information and teaches the eye to skip
    //    the blanks that do mean something.
    //
    // Site and Services remain visible even when authenticated vitals are absent.
    const pulsePanel = document.createElement('section');
    pulsePanel.className = 'frost-cc-panel frost-cc-pulse';

    const pulseTitle = document.createElement('h2');
    pulseTitle.className = 'frost-cc-title frost-text-heading';
    pulseTitle.textContent = 'Stack Pulse';
    pulsePanel.appendChild(pulseTitle);

    const pulseBody = document.createElement('div');
    pulseBody.className = 'frost-cc-pulse-body';
    const vitalsPanel = document.createElement('section');
    vitalsPanel.className = 'frost-cc-pulse-section';
    vitalsPanel.dataset.pulseFeed = 'vitals';
    vitalsPanel.dataset.reading = 'absent';
    const vitalsTitle = document.createElement('h3');
    vitalsTitle.className = 'frost-text-heading frost-cc-pulse-section-title';
    vitalsTitle.textContent = 'Live vitals';
    vitalsPanel.appendChild(vitalsTitle);

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const pulseSvg = document.createElementNS(SVG_NS, 'svg');
    pulseSvg.setAttribute('viewBox', '0 0 120 54');
    pulseSvg.setAttribute('class', 'frost-cc-pulse-svg');
    pulseSvg.setAttribute('aria-hidden', 'true');
    pulseSvg.setAttribute('focusable', 'false');

    // Static neon chrome. Drawn once; it encodes no data, so it cannot
    // misrepresent any.
    const pulseFrame = document.createElementNS(SVG_NS, 'path');
    pulseFrame.setAttribute('class', 'frost-cc-pulse-frame');
    pulseFrame.setAttribute('d', 'M20 10 H100 M20 10 V18 M60 10 V18 M100 10 V18 M6 19 H114 M6 37 H114 M6 53 H114');
    pulseSvg.appendChild(pulseFrame);
    const feedNodes = {};
    for (const [id, x] of [['site', 20], ['services', 60], ['vitals', 100]]) {
      const node = document.createElementNS(SVG_NS, 'circle');
      node.setAttribute('cx', String(x));
      node.setAttribute('cy', '10');
      node.setAttribute('r', '5');
      node.setAttribute('class', 'frost-cc-pulse-node');
      node.setAttribute('data-reading', 'absent');
      feedNodes[id] = node;
      pulseSvg.appendChild(node);
    }

    // One group per vital. Contents are rebuilt per sample.
    const agentMarks = document.createElementNS(SVG_NS, 'g');
    agentMarks.setAttribute('class', 'frost-cc-pulse-marks');
    agentMarks.setAttribute('data-vital', 'agents');
    const queueMarks = document.createElementNS(SVG_NS, 'g');
    queueMarks.setAttribute('class', 'frost-cc-pulse-marks');
    queueMarks.setAttribute('data-vital', 'queue');
    pulseSvg.appendChild(agentMarks);
    pulseSvg.appendChild(queueMarks);
    pulsePanel.appendChild(pulseSvg);

    const pulseLegend = document.createElement('div');
    pulseLegend.className = 'frost-cc-pulse-legend';
    pulseLegend.setAttribute('aria-hidden', 'true');
    const feedIndicators = {};
    for (const [id, label] of [['site', 'Site'], ['services', 'Services'], ['vitals', 'Vitals']]) {
      const indicator = document.createElement('span');
      indicator.className = 'frost-text-secondary';
      indicator.dataset.reading = 'absent';
      indicator.textContent = label;
      feedIndicators[id] = indicator;
      pulseLegend.appendChild(indicator);
    }
    pulsePanel.appendChild(pulseLegend);
    pulseBody.append(sitePanel, svcPanel, vitalsPanel);
    pulsePanel.appendChild(pulseBody);
    const feedPanels = { site: sitePanel, services: svcPanel, vitals: vitalsPanel };
    const feedTitles = { site: siteTitle, services: svcTitle, vitals: vitalsTitle };
    const feedChecked = {};
    for (const [id, panel] of Object.entries(feedPanels)) {
      const header = document.createElement('div');
      header.className = 'frost-cc-pulse-section-header';
      const checked = document.createElement('p');
      checked.className = 'frost-cc-data-checked frost-text-secondary';
      checked.textContent = 'Awaiting reading';
      feedChecked[id] = checked;
      panel.insertBefore(header, feedTitles[id]);
      header.append(feedTitles[id], checked);
    }
    function recordPulseSample(feed, measured) {
      const panel = feedPanels[feed];
      panel.dataset.reading = measured ? 'measured' : 'absent';
      feedIndicators[feed].dataset.reading = panel.dataset.reading;
      feedIndicators[feed].dataset.health = panel.querySelector('[data-bad="true"]') ? 'issue' : 'ok';
      feedNodes[feed].setAttribute('data-reading', panel.dataset.reading);
      feedChecked[feed].textContent = `${measured ? 'Checked' : 'No data'} · ${window.SNFXTime.time(new Date(), {
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      })}`;
      if (measured && feed !== 'vitals') pulseGlitch();
    }

    const pulseKv = document.createElement('dl');
    pulseKv.className = 'frost-cc-kv';
    vitalsPanel.appendChild(pulseKv);

    function pulseRow(label) {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = 'Awaiting reading';
      pulseKv.appendChild(dt);
      pulseKv.appendChild(dd);
      return {
        set(text, bad) {
          dd.textContent = text === null || text === undefined ? '' : String(text);
          if (bad) dd.setAttribute('data-bad', 'true');
          else dd.removeAttribute('data-bad');
        },
      };
    }

    // Labels say exactly what the number is. "Host load avg" rather than
    // "CPU", because it is the UNRAID host's run queue and not this app's CPU;
    // "Voice synthesis queue" rather than "Queue", because naming it generically
    // is what would let it be read as something it is not.
    const pulseRows = {
      load: pulseRow('⌁ Host load'),
      queue: pulseRow('◌ Voice queue'),
      agents: pulseRow('◇ Agents'),
      gateway: pulseRow('↔ Gateway'),
    };

    // Replace a group's marks with exactly `count` of them, capped so a
    // runaway upstream cannot append thousands of nodes to the document. The
    // cap is reported in the text row rather than silently swallowed.
    //
    // `measured` is the load-bearing argument. A measured zero and an absent
    // reading would BOTH draw zero marks, which would make a dead feed and an
    // idle one pixel-identical -- the exact failure this panel exists to avoid.
    // So absence draws a dashed strike instead of an empty band, and the state
    // is published as a data attribute for the stylesheet to key off.
    //
    // The attribute is `data-reading`, deliberately NOT `data-state`: that name
    // belongs to Frost's own state machine, whose writers are enumerated and
    // capped by tests/state-tiers-agree.js. Borrowing it here would have added
    // a third writer to a set asserted to hold exactly two, and the honest fix
    // is a different attribute rather than a widened control.
    const PULSE_MARK_MAX = 12;
    function renderMarks(group, count, y, measured) {
      while (group.firstChild) group.removeChild(group.firstChild);
      group.setAttribute('data-reading', measured ? 'measured' : 'absent');
      if (!measured) {
        const strike = document.createElementNS(SVG_NS, 'line');
        strike.setAttribute('x1', '6');
        strike.setAttribute('x2', '114');
        strike.setAttribute('y1', String(y + 4));
        strike.setAttribute('y2', String(y + 4));
        strike.setAttribute('class', 'frost-cc-pulse-absent');
        group.appendChild(strike);
        return;
      }
      const n = Math.min(Math.max(0, count), PULSE_MARK_MAX);
      for (let i = 0; i < n; i++) {
        const mark = document.createElementNS(SVG_NS, 'rect');
        mark.setAttribute('x', String(6 + i * 9));
        mark.setAttribute('y', String(y));
        mark.setAttribute('width', '5');
        mark.setAttribute('height', '8');
        mark.setAttribute('class', 'frost-cc-pulse-mark');
        mark.style.setProperty('--pulse-mark-index', String(i));
        group.appendChild(mark);
      }
    }

    // Bounded sample-arrival animation, never a fabricated heartbeat.
    let pulseGlitchTimer = null;
    function pulseGlitch() {
      pulsePanel.classList.remove('is-glitching');
      if (pulseGlitchTimer !== null) clearTimeout(pulseGlitchTimer);
      // Force a reflow so removing and re-adding the class restarts the
      // animation rather than being coalesced into no change at all.
      void pulsePanel.offsetWidth;
      pulsePanel.classList.add('is-glitching');
      pulseGlitchTimer = setTimeout(function () {
        pulsePanel.classList.remove('is-glitching');
        pulseGlitchTimer = null;
      }, 900);
    }

    function attachPulse() {
      if (pulsePanel.isConnected) return;
      if (widgetManager) widgetManager.attach(pulsePanel, 'left');
      else railLeft.appendChild(pulsePanel);
    }

    let nativeActivityEnabled = false;
    const activityConfig = fetch('/api/ai/config')
      .then((res) => res.ok ? res.json() : null)
      .then((config) => {
        nativeActivityEnabled = config?.nativeAgentModeEnabled === true;
        if (!config || !config.providerName) return;
        providerName = String(config.providerName).trim() || providerName;
        rows.provider.label(`${providerName} models`);
        if (statusIsIdle) {
          setStatus(idleStatusText());
        }
      })
      .catch(() => {});

    // ---- Right rail: real tool activity (spec 264-266, addendum 439) -----
    //
    // Created EMPTY, and it stays empty until something real happens.
    // `.frost-cc-rail:empty` hides it, so it costs nothing until then.
    //
    // Request timing comes from app.js; native progress comes from the shared
    // lifecycle projection. Neither is a locally predicted execution timeline.
    //
    // So the rail is real, and it is honest about its own emptiness: before the
    // first tool call there is nothing to report, and it renders nothing rather
    // than a heading over a blank box. An empty panel with a title reads as
    // broken; an absent one reads as absent.
    const railRight = document.createElement('aside');
    railRight.className = 'frost-cc-rail frost-cc-rail-right';
    railRight.setAttribute('aria-label', 'Recent activity');

    // Built once but not attached; the first real event attaches it. Keeping
    // the nodes out of the document until then means the empty case is
    // genuinely empty rather than empty-looking.
    const actPanel = document.createElement('section');
    actPanel.className = 'frost-cc-panel';
    const actTitle = document.createElement('h2');
    actTitle.className = 'frost-cc-title';
    actTitle.textContent = 'Activity';
    const actList = document.createElement('ol');
    actList.className = 'frost-cc-activity';
    actList.setAttribute('aria-live', 'polite');
    actPanel.appendChild(actTitle);
    actPanel.appendChild(actList);

    const ACTIVITY_MAX = 8;

    function addActivity(entry) {
      if (!entry || !entry.label) return;

      if (!nativeActivityEnabled && !actPanel.isConnected) {
        if (widgetManager) widgetManager.attach(actPanel, 'right');
        else {
          railRight.appendChild(actPanel);
          surface.classList.add('frost-cc-with-right');
        }
      }

      const li = document.createElement('li');
      li.className = 'frost-cc-act';
      li.setAttribute('data-kind', String(entry.kind || 'event'));
      if (entry.ok === false) li.setAttribute('data-failed', 'true');

      const head = document.createElement('div');
      head.className = 'frost-cc-act-head';

      const label = document.createElement('span');
      label.className = 'frost-cc-act-label';
      // textContent throughout. A search query is attacker-influenced only via
      // the owner's own typing, but the result COUNT and the model name pass
      // through the same renderer, and this release has already found three
      // innerHTML sinks in the chat region. The rail does not add a fourth.
      label.textContent = (nativeActivityEnabled
        ? (entry.channel || 'Input / speech') + ' · ' : '') + String(entry.label);
      head.appendChild(label);

      if (typeof entry.ms === 'number') {
        const ms = document.createElement('span');
        ms.className = 'frost-cc-act-ms';
        // Rendered only when measured. `null` means no duration was observed --
        // a result count has no duration of its own -- and an unmeasured field
        // is absent rather than zero, which is the same rule the header meters
        // follow.
        ms.textContent = entry.ms >= 1000
          ? (entry.ms / 1000).toFixed(1) + ' s'
          : entry.ms + ' ms';
        head.appendChild(ms);
      }

      li.appendChild(head);

      if (entry.detail) {
        const det = document.createElement('div');
        det.className = 'frost-cc-act-detail';
        det.textContent = String(entry.detail);
        li.appendChild(det);
      }

      actList.insertBefore(li, actList.firstChild);
      while (actList.childElementCount > ACTIVITY_MAX) {
        actList.removeChild(actList.lastElementChild);
      }
    }

    window.addEventListener('frost:activity', function(ev) {
      addActivity(ev && ev.detail);
    });
    window.addEventListener('frost:lifecycle', function(ev) {
      const lifecycle = ev && ev.detail;
      if (!lifecycle || lifecycle.type !== 'frost.lifecycle' || lifecycle.version !== 1) return;
      if (lifecycle.projection?.activity === true) {
        addActivity({
          kind: lifecycle.source,
          label: lifecycle.summary,
          detail: lifecycle.entity?.kind?.replace(/-/g, ' '),
          ms: lifecycle.durationMs,
          ok: !['failed', 'cancelled', 'interrupted', 'rejected'].includes(lifecycle.state),
          channel: lifecycle.source === 'agent-fabric' ? 'Task / tool'
            : lifecycle.source === 'browser-worker' ? 'Browser task' : 'Home Assistant',
        });
      }
      if (lifecycle.projection?.refreshAgentTasks === true) void refreshAgentTasks();
    });

    const agentTasksPanel = document.createElement('section');
    agentTasksPanel.className = 'frost-cc-panel frost-cc-agent-tasks';
    const agentTasksTitle = document.createElement('h2');
    agentTasksTitle.className = 'frost-cc-title';
    agentTasksTitle.textContent = 'Agent tasks';
    const agentTasksSummary = document.createElement('p');
    agentTasksSummary.className = 'frost-cc-widget-note';
    agentTasksSummary.tabIndex = -1;
    agentTasksSummary.textContent = 'Task state has not been loaded.';
    const agentTasksList = document.createElement('ol');
    agentTasksList.className = 'frost-cc-activity';
    agentTasksList.setAttribute('aria-live', 'polite');
    const agentTaskFlow = createAgentTaskFlow();
    const approvalReceiptHost = document.createElement('div');
    const approvalReceiptView = createApprovalReceiptView(approvalReceiptHost, {
      accountScope: () => layoutStore.accountScope,
      fetch: (url, options) => sharedFetchWithDeadline(fetch, url, options, 10000),
    });
    agentTasksPanel.append(agentTasksTitle, approvalReceiptHost, agentTaskFlow.element, agentTasksSummary, agentTasksList);
    let nativeRequestView = null;
    function configureActivityView() {
      if (!nativeActivityEnabled || nativeRequestView) return;
      agentTasksTitle.textContent = 'Activity';
      agentTasksPanel.setAttribute('aria-label', 'Activity');
      agentTasksPanel.dataset.nativeActivity = 'true';
      setWidgetMinimized(agentTasksPanel, savedWidgetLayout['agent-tasks']?.minimized === true);
      agentTaskFlow.element.hidden = true;
      const requestHost = document.createElement('div');
      const eventsTitle = document.createElement('h3');
      eventsTitle.className = 'frost-cc-title frost-cc-activity-live';
      eventsTitle.textContent = 'Live updates · input, speech and native work';
      agentTasksPanel.insertBefore(requestHost, agentTasksSummary);
      agentTasksPanel.append(eventsTitle, actList);
      actPanel.remove();
      nativeRequestView = mountFrostRequestFlowWidget(requestHost, undefined, {
        native: true,
        onSelect(id) {
          agentTasksList.dataset.selectedTaskId = id || '';
          for (const row of agentTasksList.children) {
            if (!row.dataset.taskId) continue;
            const selected = row.dataset.taskId === id;
            row.dataset.selected = String(selected);
            row.children[0].children[1].setAttribute('aria-pressed', String(selected));
          }
        },
      });
      const filters = document.createElement('div');
      filters.className = 'frost-cc-activity-filters';
      filters.setAttribute('role', 'group');
      filters.setAttribute('aria-label', 'Filter observed activity');
      for (const [value, text] of [
        ['all', 'All'], ['active', 'In progress'], ['attention', 'Needs attention'], ['recent', 'Recent'],
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = text;
        button.setAttribute('aria-pressed', String(value === activityFilter));
        button.addEventListener('click', () => {
          activityFilter = value;
          for (const control of filters.children) {
            control.setAttribute('aria-pressed', String(control === button));
          }
          renderAgentTasks(agentTasksSnapshot, layoutStore.accountScope);
        });
        filters.append(button);
      }
      agentTasksPanel.insertBefore(filters, agentTasksSummary);
    }
    const AGENT_TASK_ENTRY_LIMIT = 12;
    let activityFilter = 'all';
    let agentTasksGeneration = 0;
    let agentTasksSnapshot = [];
    let agentTasksAccountScope = null;
    let clearAgentTasksButton = null;
    let agentTaskHistoryClearing = false;

    function taskAttentionGroup(task) {
      if (Number(task.pending_approval_count) > 0
          || task.status === 'waiting_for_approval' || task.status === 'failed') return 'attention';
      if (!['completed', 'failed', 'cancelled'].includes(task.status)) return 'active';
      return 'recent';
    }

    function taskStatusTone(task) {
      if (taskAttentionGroup(task) === 'attention') {
        return task.status === 'failed' ? 'critical' : 'issue';
      }
      if (task.status === 'completed') return 'ok';
      if (task.status === 'cancelled') return 'unknown';
      return 'neutral';
    }

    function limitAgentTaskGroups(groups) {
      let remaining = AGENT_TASK_ENTRY_LIMIT;
      const visible = { attention: [], active: [], recent: [] };
      ['attention', 'active', 'recent'].forEach((group) => {
        visible[group] = groups[group].slice(0, remaining);
        remaining -= visible[group].length;
      });
      return visible;
    }

    function terminalTaskSignature(task) {
      if (!['completed', 'failed', 'cancelled'].includes(task.status)
          || task.pending_approval_id || Number(task.pending_approval_count) > 0
          || nativeApprovalPending(task)
          || !task.id || !(task.updated_at || task.completed_at)) return null;
      return JSON.stringify([task.id, task.status, task.updated_at || task.completed_at]);
    }

    function hiddenAgentTaskSignatures(scope, tasks = []) {
      if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)) return new Set();
      const stored = JSON.parse(localStorage.getItem('frost-task-history-v1:' + scope) || '[]');
      if (!Array.isArray(stored) || stored.some(value => typeof value !== 'string')) {
        throw new Error('Saved task-widget history is invalid');
      }
      const hidden = new Set(stored);
      for (const task of tasks) {
        for (const entry of [task, ...(Array.isArray(task.children)
          ? task.children.filter(child => child.parent_task_id === task.id) : [])]) {
          const signature = terminalTaskSignature(entry);
          if (entry.activity_hidden_at && signature) hidden.add(signature);
        }
      }
      return hidden;
    }

    async function clearAgentTaskGroupHistory(group) {
      if (agentTaskHistoryClearing) return;
      const scope = layoutStore.accountScope;
      agentTaskHistoryClearing = true;
      agentTasksList.setAttribute('aria-busy', 'true');
      try {
        if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)
            || scope !== agentTasksAccountScope) {
          throw new Error('Load the current account task state before clearing history');
        }
        const csrfFetch = window.snfxCsrfFetch || fetch;
        const response = await csrfFetch('/api/frost/tasks/history/clear', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': window.snfxCsrfToken ? window.snfxCsrfToken() : '',
          },
          body: JSON.stringify({ group, expectedAccountScope: scope }),
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || `task history HTTP ${response.status}`);
        if (scope !== layoutStore.accountScope || scope !== agentTasksAccountScope) return;
        if (payload.accountScope !== scope || !Array.isArray(payload.tasks)) {
          throw new Error('Invalid cleared task history response');
        }
        agentTasksGeneration++;
        renderAgentTasks(payload.tasks, scope);
      } catch (error) {
        if (scope !== layoutStore.accountScope) return;
        console.warn('[Frost] Activity history clear could not be confirmed:', error);
        agentTasksSummary.textContent = 'History clear could not be confirmed: ' + error.message;
      } finally {
        agentTaskHistoryClearing = false;
        agentTasksList.setAttribute('aria-busy', 'false');
      }
    }

    async function clearAgentTaskHistory() {
      try {
        const scope = layoutStore.accountScope;
        if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)
            || scope !== agentTasksAccountScope) {
          throw new Error('Load the current account task state before clearing history');
        }
        const hidden = hiddenAgentTaskSignatures(scope);
        agentTasksSnapshot.forEach(task => {
          for (const entry of [task, ...(Array.isArray(task.children)
            ? task.children.filter(child => child.parent_task_id === task.id) : [])]) {
            const signature = terminalTaskSignature(entry);
            if (signature) hidden.add(signature);
          }
        });
        localStorage.setItem('frost-task-history-v1:' + scope, JSON.stringify([...hidden]));
        renderAgentTasks(agentTasksSnapshot, scope);
        await refreshAgentTasks();
      } catch (error) {
        console.warn('[Frost] Task-widget history could not be hidden:', error);
        agentTasksSummary.textContent = 'Task history could not be hidden: ' + error.message;
      }
    }

    function approvalEnvelopeFromTask(task) {
      if (!task.pending_approval_id) return null;
      const metadata = task.pending_approval_metadata || {};
      return {
        approvalId: task.pending_approval_id,
        actionId: task.pending_approval_id,
        revision: Number(task.pending_approval_revision) || 1,
        fingerprint: task.pending_approval_fingerprint || '',
        summary: metadata.summary || task.pending_approval_summary
          || 'This task is waiting for approval.',
        preview: metadata.preview || {},
        owner: metadata.owner || {},
        effectClass: metadata.effectClass || 'external_effect',
        riskClass: metadata.riskClass || 'medium',
        scope: metadata.scope || task.pending_approval_summary || '',
        expiresAt: task.pending_approval_expires_at || null,
        actions: Array.isArray(metadata.actions) ? metadata.actions : ['approve', 'deny'],
      };
    }

    function appendApprovalPreview(container, envelope) {
      const preview = envelope.preview || {};
      const fields = [
        ['Owner', [envelope.owner.agent, envelope.owner.server, envelope.owner.tool].filter(Boolean).join(' · ')],
        ['Effect', [envelope.effectClass, envelope.riskClass].filter(Boolean).join(' · ')],
        ['Scope', envelope.scope],
        ['Channel', [preview.channel, preview.accountLabel].filter(Boolean).join(' · ')],
        ['Recipients', Array.isArray(preview.recipients) ? preview.recipients.join(', ') : ''],
        ['Subject', preview.subject],
        ['Body', preview.body],
        ['Reply/thread', preview.thread ? JSON.stringify(preview.thread) : ''],
        ['Scheduling', preview.scheduling ? JSON.stringify(preview.scheduling) : ''],
        ['Expires', envelope.expiresAt ? window.SNFXTime.dateTime(envelope.expiresAt) : ''],
      ];
      fields.forEach(([label, value]) => {
        if (!value) return;
        const row = document.createElement('div');
        row.className = 'frost-cc-task-approval-field';
        const term = document.createElement('strong');
        term.textContent = label;
        const detail = document.createElement('span');
        detail.textContent = value;
        row.append(term, detail);
        container.appendChild(row);
      });
      if (Array.isArray(preview.attachments) && preview.attachments.length) {
        const row = document.createElement('div');
        row.className = 'frost-cc-task-approval-field';
        const term = document.createElement('strong');
        term.textContent = 'Attachments';
        const detail = document.createElement('span');
        detail.textContent = preview.attachments.map((attachment) =>
          [attachment.name, attachment.type, Number.isFinite(attachment.size)
            ? `${attachment.size} bytes` : ''].filter(Boolean).join(' · ')).join('; ');
        row.append(term, detail);
        container.appendChild(row);
      }
    }

    async function decideAgentApproval(taskId, envelope, decision, item) {
      const buttons = item.querySelectorAll('button');
      buttons.forEach(button => { button.disabled = true; });
      try {
        const csrfFetch = window.snfxCsrfFetch || fetch;
        const response = await csrfFetch(`/api/frost/tasks/${encodeURIComponent(taskId)}/${decision}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': window.snfxCsrfToken ? window.snfxCsrfToken() : '',
          },
          body: JSON.stringify({
            approvalId: envelope.approvalId,
            actionId: envelope.actionId,
            revision: envelope.revision,
            fingerprint: envelope.fingerprint,
          }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || `approval HTTP ${response.status}`);
        await refreshAgentTasks();
        return true;
      } catch (_) {
        buttons.forEach(button => { button.disabled = false; });
        const detail = item.querySelector('.frost-cc-act-detail');
        if (detail) detail.textContent = 'Approval decision failed. Try again.';
        return false;
      }
    }

    function renderAgentTasks(allTasks, scope) {
      if (scope === layoutStore.accountScope) {
        const focusedGroup = document.activeElement?.dataset?.taskHistoryGroup;
        let focusedControl = null;
        const hidden = hiddenAgentTaskSignatures(scope, allTasks);
        nativeRequestView?.updateTasks(allTasks, hidden);
        agentTaskFlow.element.hidden = nativeActivityEnabled && !agentTaskFlows(allTasks, hidden).length;
        agentTaskFlow.update(allTasks, hidden);
        const tasks = allTasks.filter(task => !hidden.has(terminalTaskSignature(task)));
        agentTasksSnapshot = allTasks;
        agentTasksAccountScope = scope;
        if (clearAgentTasksButton) {
          clearAgentTasksButton.disabled = !scope || !tasks.some(task => terminalTaskSignature(task));
          if (scope && allTasks.some(task => Array.isArray(task.children)
              && task.children.some(child => child.parent_task_id === task.id
                && terminalTaskSignature(child) && !hidden.has(terminalTaskSignature(child))))) {
            clearAgentTasksButton.disabled = false;
          }
        }
        agentTasksList.replaceChildren();
        const groups = { attention: [], active: [], recent: [] };
        tasks.forEach((task) => groups[taskAttentionGroup(task)].push(task));
        const attention = groups.attention.length;
        const active = groups.active.length;
        const filteredGroups = nativeActivityEnabled && activityFilter !== 'all'
          ? Object.fromEntries(Object.entries(groups).map(([key, entries]) =>
            [key, key === activityFilter ? entries : []])) : groups;
        const visibleGroups = limitAgentTaskGroups(filteredGroups);
        const visibleCount = Object.values(visibleGroups).reduce((total, group) => total + group.length, 0);
        agentTasksSummary.textContent = tasks.length
          ? `${attention} need attention · ${active} active · ${groups.recent.length} recent`
            + (tasks.length > visibleCount ? ` · ${visibleCount} shown` : '')
          : allTasks.length ? 'Finished tasks hidden from this widget. Audit records retained.'
            : 'No agent tasks to show.';
        const ordered = [
          ['attention', 'Needs attention'],
          ['active', 'In progress'],
          ['recent', 'Recent outcomes'],
        ];
        ordered.forEach(([group, heading]) => {
          if (!visibleGroups[group].length) return;
          const groupLabel = document.createElement('li');
          groupLabel.className = 'frost-cc-task-group';
          const groupTitle = document.createElement('span');
          groupTitle.textContent = heading;
          groupLabel.appendChild(groupTitle);
          if (group !== 'active') {
            const clear = document.createElement('button');
            clear.type = 'button';
            clear.className = 'frost-cc-task-group-clear';
            clear.dataset.taskHistoryGroup = group;
            clear.setAttribute('aria-label', `Clear ${heading} history`);
            clear.title = `Permanently clear ${heading} history from your account's activity views. Keep active tasks and approvals.`;
            clear.disabled = !scope || !groups[group].some(task => terminalTaskSignature(task));
            if (group === focusedGroup && !clear.disabled) focusedControl = clear;
            const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            icon.setAttribute('viewBox', '0 0 24 24');
            icon.setAttribute('aria-hidden', 'true');
            icon.setAttribute('focusable', 'false');
            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7');
            icon.appendChild(path);
            clear.appendChild(icon);
            clear.addEventListener('click', () => clearAgentTaskGroupHistory(group));
            groupLabel.appendChild(clear);
          }
          agentTasksList.appendChild(groupLabel);
          visibleGroups[group].forEach((task) => {
          const item = document.createElement('li');
          item.className = 'frost-cc-act';
          item.dataset.group = group;
          item.dataset.taskId = task.id;
          item.dataset.selected = String(task.id === agentTasksList.dataset.selectedTaskId);
          if (task.status === 'failed') item.setAttribute('data-failed', 'true');
          const head = document.createElement('div');
          head.className = 'frost-cc-act-head';
          const presentation = nativeTaskPresentation(task);
          const indicator = statusDot(
            taskStatusTone(task),
            `${task.title || task.agent_id || 'Agent task'}: ${presentation.label}`
          );
          const selectable = nativeActivityEnabled
            && task.repository_context?.nativeAgent?.origin === 'openclaw-native-v1';
          const label = document.createElement(selectable ? 'button' : 'span');
          label.className = 'frost-cc-act-label';
          label.textContent = task.title || task.agent_id || 'Agent task';
          if (selectable) {
            label.type = 'button';
            label.setAttribute('aria-label', 'Show observed journey: ' + label.textContent);
            label.setAttribute('aria-pressed', item.dataset.selected);
            label.addEventListener('click', () => nativeRequestView?.selectTask(task.id));
          }
          const status = document.createElement('span');
          status.className = 'frost-cc-agent-status';
          status.dataset.status = task.status;
          status.textContent = presentation.label;
          head.append(indicator, label, status);
          const detail = document.createElement('div');
          detail.className = 'frost-cc-act-detail';
          const detailParts = [task.current_activity || task.runtime_id];
          if (Number(task.artifact_count) > 0) {
            detailParts.push(`${task.artifact_count} artifact${Number(task.artifact_count) === 1 ? '' : 's'}`);
          }
          detail.textContent = detailParts.filter(Boolean).join(' · ');
          if (task.result_summary && ['completed', 'failed', 'cancelled'].includes(task.status)) {
            detail.textContent += (detail.textContent ? ' · ' : '') + task.result_summary;
          }
          if (presentation.note) {
            detail.textContent += (detail.textContent ? ' · ' : '') + presentation.note;
          }
          item.append(head, detail);
          if (!['completed', 'failed', 'cancelled'].includes(task.status)) {
            item.appendChild(window._frostCreateAgentTaskCancelControl(task, refreshAgentTasks));
          }
          if (nativeApprovalPending(task)) {
            const approval = document.createElement('p');
            approval.className = 'frost-cc-task-approval';
            approval.textContent = (task.pending_approval_summary || 'Native approval pending')
              + ' · Review and respond in the conversation. Native execution owns this decision.';
            item.appendChild(approval);
          } else if (task.pending_approval_id) {
            const envelope = approvalEnvelopeFromTask(task);
            const approval = document.createElement('div');
            approval.className = 'frost-cc-task-approval';
            approval.textContent = envelope.summary;
            appendApprovalPreview(approval, envelope);
            const actions = document.createElement('div');
            actions.className = 'frost-cc-task-actions';
            if (envelope.actions.includes('edit')) {
              const edit = document.createElement('button');
              edit.type = 'button';
              edit.textContent = 'Edit';
              edit.addEventListener('click', async () => {
                if (await decideAgentApproval(task.id, envelope, 'cancel', item)) {
                  window.dispatchEvent(new CustomEvent('frost:approval-edit', {
                    detail: { taskId: task.id, envelope },
                  }));
                }
              });
              actions.appendChild(edit);
            }
            const approve = document.createElement('button');
            approve.type = 'button';
            approve.textContent = envelope.actions.includes('approve_send')
              ? 'Approve & Send' : 'Approve';
            approve.addEventListener('click', () => {
              decideAgentApproval(task.id, envelope, 'approve', item);
            });
            const reject = document.createElement('button');
            reject.type = 'button';
            reject.textContent = envelope.actions.includes('cancel') ? 'Cancel' : 'Deny';
            reject.addEventListener('click', () => {
              decideAgentApproval(
                task.id,
                envelope,
                envelope.actions.includes('cancel') ? 'cancel' : 'reject',
                item,
              );
            });
            actions.append(approve, reject);
            item.append(approval, actions);
          }
          agentTasksList.appendChild(item);
          });
        });
        if (focusedGroup) (focusedControl || agentTasksSummary).focus({ preventScroll: true });
      }
    }

    async function refreshAgentTasks() {
      void approvalReceiptView.refresh();
      const generation = ++agentTasksGeneration;
      const scope = layoutStore.accountScope;
      try {
        const response = await fetch('/api/frost/tasks?limit=20&activity=true', { cache: 'no-store' });
        if (!response.ok) throw new Error(`agent tasks HTTP ${response.status}`);
        const payload = await response.json();
        if (!Array.isArray(payload.tasks)) throw new Error('Invalid agent task state response');
        if (generation !== agentTasksGeneration || scope !== layoutStore.accountScope) return;
        renderAgentTasks(payload.tasks, scope);
      } catch (error) {
        if (generation !== agentTasksGeneration || scope !== layoutStore.accountScope) return;
        agentTaskFlow.unavailable();
        nativeRequestView?.unavailable('Task refresh failed; request journey is last known evidence: ' + error.message);
        agentTasksSummary.textContent = agentTasksList.childElementCount
          ? 'Refresh failed. Showing the last known agent task state: ' + error.message
          : 'Agent task state is unavailable: ' + error.message;
      }
    }

    // The current speech engine, from VoiceController._noteTtsEngine, which
    // reads the X-TTS-Provider / X-TTS-Fallback headers the TTS route has been
    // setting all along. Dispatched on EVERY successful utterance, not only on
    // degraded ones -- that is precisely what lets a recovered turn clear the
    // warning instead of leaving it to rot.
    //
    // The engine name is shown even when nothing is wrong, because "which
    // voice am I actually hearing" is the question the owner could not answer
    // from the interface at all, and answering it only in the failure case
    // means the healthy case stays unverifiable.
    window.addEventListener('frost:voice-engine', function(ev) {
      const d = (ev && ev.detail) || {};
      // Formatted by the shared module rather than here, so the rail and the
      // rule cannot word the same degradation differently. textContent, like
      // every other value in these rails.
      const api = window.FrostTtsEngineReport;
      const text = api && typeof api.formatEngineStatus === 'function'
        ? api.formatEngineStatus(d)
        : String(d.engine || 'unknown');
      rows.voice.set(text, Boolean(d.degraded));
    });

    // ---- Catalogue-backed widgets --------------------------------------
    const infrastructurePanel = document.createElement('section');
    infrastructurePanel.className = 'frost-cc-panel frost-cc-infrastructure';
    const infrastructureTitle = document.createElement('h2');
    infrastructureTitle.className = 'frost-cc-title';
    infrastructureTitle.textContent = 'Infrastructure';
    const infrastructureHeader = document.createElement('div');
    infrastructureHeader.className = 'frost-cc-widget-heading';
    const infrastructureBody = document.createElement('div');
    infrastructureBody.className = 'frost-cc-infrastructure-grid';
    const widgetDataChecked = document.createElement('div');
    widgetDataChecked.className = 'frost-cc-data-checked';
    widgetDataChecked.textContent = 'Checked: unavailable';
    infrastructureHeader.append(infrastructureTitle, widgetDataChecked);
    infrastructurePanel.append(infrastructureHeader, infrastructureBody);

    const githubPanel = document.createElement('section');
    githubPanel.className = 'frost-cc-panel';
    const githubTitle = document.createElement('h2');
    githubTitle.className = 'frost-cc-title';
    githubTitle.textContent = 'GitHub';
    const githubBody = document.createElement('div');
    githubBody.className = 'frost-cc-summary';
    githubPanel.append(githubTitle, githubBody);

    const homeAutomationSource = createHomeAutomationSource();
    function openHomeAutomationWidget(id) {
      const result = applyTargetedWidgetCommand({ action: 'open', ids: [id] }, `Open ${id}`);
      if (result?.message) contextNotice.textContent = result.message;
    }
    const homeAssistantWidget = createHomeAssistantWidget({ onNavigate: openHomeAutomationWidget });
    const homeAssistantPanel = homeAssistantWidget.element;
    const homeSecurityWidget = createHomeSecurityWidget({ source: homeAutomationSource });
    const securityPanel = homeSecurityWidget.element;
    const homeAutomationDomains = ['lights', 'energy', 'car'].map(kind =>
      createHomeAutomationDomainWidget(kind, { source: homeAutomationSource, onNavigate: openHomeAutomationWidget }));
    const markdownWorkspaceWidget = createMarkdownWorkspaceWidget();
    const mediaWidgets = [createMediaWidget('spotify')];
    const pendingCommunicationPreferences = new Set();
    const pendingHomeAutomationPreferences = new Set();
    const microsoftTodoWidget = createMicrosoftTodoWidget({ onConfig: config => {
      if (!widgetPreferencesReady) return;
      savedWidgetLayout['microsoft-todo'] = { ...savedWidgetLayout['microsoft-todo'], todo: config };
      pendingCommunicationPreferences.add('microsoft-todo');
      persistWidgetLayout();
    } });
    const calendarWidget = createCalendarWidget({
      conversation: () => window._frostNavigatorConversation?.()?.id || '',
      conversationContext: () => window._frostNavigatorConversation?.() || null,
      propose: text => draftNavigatorRequest(panel.querySelector('.frost-input'), text),
      onConfig: config => {
        if (!widgetPreferencesReady) return;
        savedWidgetLayout.calendar = { ...savedWidgetLayout.calendar, calendar: config };
        pendingCommunicationPreferences.add('calendar');
        persistWidgetLayout();
      },
    });
    window._frostCalendarContext = text => /\b(?:calendar|agenda|appointments?|meetings?|events?|afspraken|afspraak)\b/i.test(text)
      || /\b(?:move|reschedule|cancel|delete|change|edit)\b.*\b(?:it|this|that)\b/i.test(text)
      ? calendarWidget.context() : null;
    const unifiCameraWidget = createUnifiCameraWidget({ onConfig: config => {
      if (!widgetPreferencesReady) return;
      savedWidgetLayout['unifi-cameras'] = { ...savedWidgetLayout['unifi-cameras'], homeAutomation: config };
      pendingHomeAutomationPreferences.add('unifi-cameras');
      persistWidgetLayout();
    } });
    const themeSelectorWidget = createThemeSelectorWidget();
    const navigatorWidget = createNavigatorWidget({
      conversation: () => window._frostNavigatorConversation?.() || { id: '' },
      ensureConversation: isCurrent => window._frostEnsureNavigatorConversation?.(isCurrent),
      calendarAvailable: () => catalog.some(item => item.id === 'calendar'),
      openWidget: id => {
        const result = applyTargetedWidgetCommand({ action: 'open', ids: [id] }, `Open ${id} widget`);
        if (result?.message) contextNotice.textContent = result.message;
      },
      propose: text => draftNavigatorRequest(panel.querySelector('.frost-input'), text),
      onFocusExit: () => panel.querySelector('.frost-input')?.focus(),
      onDisplayChange: () => {
        refreshWidgetColumns();
        if (widgetPreferencesReady) persistWidgetLayout();
      },
    });
    window._frostNavigatorContext = id => navigatorWidget.context(id);
    window._frostNavigatorVoiceState = value => navigatorWidget.voiceState(value);
    const callsWidget = createCallsWidget({
      conversation: () => window._frostNavigatorConversation?.() || { id: '' },
      propose: text => draftNavigatorRequest(panel.querySelector('.frost-input'), text),
    });
    window._frostNavigatorConversationChanged = () => {
      navigatorWidget.conversationChanged();
      callsWidget.conversationChanged();
      window.dispatchEvent(new CustomEvent('snfx:native-conversation-changed'));
    };
    const nativeDataWidgets = [...mediaWidgets, microsoftTodoWidget, calendarWidget, unifiCameraWidget, navigatorWidget, callsWidget,
      homeSecurityWidget, ...homeAutomationDomains];

    const browserTasksPanel = document.createElement('section');
    browserTasksPanel.className = 'frost-cc-panel';
    const browserTasksTitle = document.createElement('h2');
    browserTasksTitle.className = 'frost-cc-title';
    browserTasksTitle.textContent = 'Browser Tasks';
    const browserTasksBody = document.createElement('div');
    browserTasksBody.className = 'frost-cc-empty-state';
    browserTasksBody.textContent = 'No browser task reported';
    browserTasksBody.setAttribute('aria-live', 'polite');
    const browserTaskLaunch = document.createElement('button');
    browserTaskLaunch.type = 'button';
    browserTaskLaunch.className = 'frost-cc-browser-launch';
    browserTaskLaunch.title = 'Launch browser task';
    browserTaskLaunch.setAttribute('aria-label', 'Launch browser task');
    browserTaskLaunch.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
      '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18M7 6.5h.01M10 6.5h.01"/>' +
      '<path class="frost-cc-browser-launch-play" d="m10 12 5 3-5 3z" fill="currentColor" stroke="none"/></svg>';
    browserTaskLaunch.addEventListener('click', function() {
      const detail = { error: 'Browser surface is unavailable' };
      window.dispatchEvent(new CustomEvent('frost:browser-task-launch', { detail }));
      browserTasksBody.textContent = detail.error || (detail.operation ? 'Connecting to OpenClaw Browser…' : 'Browser ready — enter an address');
      browserTasksBody.dataset.state = detail.error ? 'failed' : detail.operation ? 'connecting' : 'ready';
    });
    const browserTasksHeading = document.createElement('div');
    browserTasksHeading.className = 'frost-cc-browser-heading';
    browserTasksHeading.append(browserTasksTitle);
    browserTasksPanel.append(browserTasksHeading, browserTasksBody, browserTaskLaunch);

    const sectionMetricsPanel = document.createElement('section');
    sectionMetricsPanel.className = 'frost-cc-panel';
    const sectionMetricsTitle = document.createElement('h2');
    sectionMetricsTitle.className = 'frost-cc-title';
    sectionMetricsTitle.textContent = 'Social';
    const sectionMetricsBody = document.createElement('div');
    sectionMetricsBody.className = 'frost-cc-section-metrics';
    sectionMetricsPanel.append(sectionMetricsTitle, sectionMetricsBody);

    const agentWidgets = createAgentWidgets({
      register: registerWidget,
      visible: panel => widgetConnected(panel) && !panel.classList.contains('is-minimized'),
      leave: () => closeBtn?.click(),
    });
    const visualWidgets = createVisualWidgets({
      register: registerWidget,
      visible: panel => widgetConnected(panel) && !panel.classList.contains('is-minimized'),
    });

    function valueOrUnavailable(value, suffix) {
      return typeof value === 'number' && Number.isFinite(value)
        ? `${Math.round(value)}${suffix || ''}`
        : 'Unavailable';
    }

    function sectionMetricValue(value) {
      if (value === null || value === undefined || value === '') return 'Unavailable';
      if (typeof value === 'number' && !Number.isFinite(value)) return 'Unavailable';
      return String(value);
    }

    function createMetricRing(label, value, progress, suffix) {
      const item = document.createElement('div');
      item.className = 'frost-cc-metric';
      const ring = document.createElement('div');
      ring.className = 'frost-cc-metric-ring';
      const measured = typeof progress === 'number' && Number.isFinite(progress);
      if (measured) {
        ring.style.setProperty('--metric-progress', `${Math.max(0, Math.min(100, progress))}%`);
      } else {
        ring.dataset.unavailable = 'true';
      }
      const reading = document.createElement('span');
      reading.className = 'frost-cc-metric-value';
      reading.textContent = measured ? `${sectionMetricValue(value)}${suffix || ''}` : '—';
      ring.appendChild(reading);
      const name = document.createElement('span');
      name.className = 'frost-cc-metric-label';
      name.textContent = measured ? label : `${label} unavailable`;
      item.setAttribute('aria-label', measured
        ? `${label}: ${sectionMetricValue(value)}${suffix || ''}`
        : `${label}: unavailable`);
      item.append(ring, name);
      return item;
    }

    function summaryRows(container, entries) {
      container.replaceChildren();
      for (const [label, value] of entries) {
        const rowEl = document.createElement('div');
        rowEl.className = 'frost-cc-summary-row';
        const labelEl = document.createElement('span');
        labelEl.className = 'frost-cc-summary-label';
        labelEl.textContent = label;
        const valueEl = document.createElement('span');
        valueEl.className = 'frost-cc-summary-value';
        if (value === null || value === undefined || value === '') {
          valueEl.textContent = 'Unavailable';
        } else if (Array.isArray(value)) {
          valueEl.textContent = value.length ? value.map(String).join(', ') : 'None reported';
        } else if (typeof value === 'object') {
          valueEl.textContent = JSON.stringify(value);
        } else {
          valueEl.textContent = String(value);
        }
        if (['Status', 'Workflow', 'Connection'].includes(label)) {
          valueEl.prepend(statusDot(statusTone(value), `${label}: ${valueEl.textContent}`));
        }
        rowEl.append(labelEl, valueEl);
        container.appendChild(rowEl);
      }
    }

    function safeGithubUrl(value) {
      try {
        const parsed = new URL(String(value || ''));
        return parsed.protocol === 'https:' && parsed.hostname === 'github.com'
          ? parsed.href.replace(/\/$/, '')
          : '';
      } catch (_) {
        return '';
      }
    }

    function githubLink(href, label, className) {
      const link = document.createElement('a');
      link.className = className;
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = label;
      return link;
    }

    function githubMetric(repoUrl, section, icon, count, label) {
      const metric = githubLink(`${repoUrl}/${section}`, '', 'frost-cc-github-metric');
      metric.setAttribute('aria-label', `${count} ${label}`);
      metric.title = `${count} ${label}`;
      const glyph = document.createElement('span');
      glyph.className = 'frost-cc-github-metric-icon';
      glyph.setAttribute('aria-hidden', 'true');
      glyph.textContent = icon;
      const value = document.createElement('span');
      value.textContent = String(count);
      metric.append(glyph, value);
      return metric;
    }

    function renderGithub(github) {
      const data = github || {};
      const profile = data.profile || {};
      const profileUrl = safeGithubUrl(profile.url);
      const repositories = Array.isArray(data.repositories) ? data.repositories : null;
      if (!profileUrl || !repositories) {
        githubBody.className = 'frost-cc-summary';
        summaryRows(githubBody, [
          ['Status', data.status],
          ['Repository', data.repository],
          ['Pull requests', valueOrUnavailable(data.openPullRequests)],
          ['Issues', valueOrUnavailable(data.openIssues)],
          ['Workflow', data.workflowStatus],
        ]);
        return;
      }

      githubBody.replaceChildren();
      githubBody.className = 'frost-cc-github';

      const profileRow = document.createElement('div');
      profileRow.className = 'frost-cc-github-profile';
      const profileLink = githubLink(
        profileUrl,
        profile.login ? `@${profile.login}` : 'GitHub profile',
        'frost-cc-github-profile-link'
      );
      const social = document.createElement('div');
      social.className = 'frost-cc-github-social';
      social.append(
        githubLink(
          `${profileUrl}?tab=followers`,
          `${valueOrUnavailable(profile.followers)} followers`,
          'frost-cc-github-social-link'
        ),
        githubLink(
          `${profileUrl}?tab=following`,
          `${valueOrUnavailable(profile.following)} following`,
          'frost-cc-github-social-link'
        )
      );
      profileRow.append(profileLink, social);

      const status = document.createElement('div');
      status.className = 'frost-cc-github-status';
      status.append(statusDot(statusTone(data.status), `GitHub status: ${data.status || 'Unavailable'}`));
      const statusText = document.createElement('span');
      statusText.textContent = data.status || 'Status unavailable';
      status.append(statusText);

      const list = document.createElement('ul');
      list.className = 'frost-cc-github-repos';
      if (!repositories.length) {
        const empty = document.createElement('li');
        empty.className = 'frost-cc-github-empty';
        empty.textContent = 'No repositories are available to this token.';
        list.appendChild(empty);
      }
      repositories.forEach((repo) => {
        const repoUrl = safeGithubUrl(repo.url);
        if (!repoUrl) return;
        const item = document.createElement('li');
        item.className = 'frost-cc-github-repo';
        const repoLink = githubLink(
          repoUrl,
          repo.name || repo.fullName || 'Repository',
          'frost-cc-github-repo-link'
        );
        repoLink.title = repo.fullName || repo.name || 'Repository';
        const metrics = document.createElement('div');
        metrics.className = 'frost-cc-github-metrics';
        metrics.append(
          githubMetric(repoUrl, 'issues', '◉', valueOrUnavailable(repo.openIssues), 'open issues'),
          githubMetric(repoUrl, 'pulls', '⑂', valueOrUnavailable(repo.openPullRequests), 'open pull requests'),
          githubMetric(repoUrl, 'stargazers', '★', valueOrUnavailable(repo.stars), 'stars')
        );
        item.append(repoLink, metrics);
        list.appendChild(item);
      });

      githubBody.append(profileRow, status, list);
    }

    const renderInfrastructure = createInfrastructureRenderer(infrastructureBody, formatUptime);

    function renderSectionMetrics(sections) {
      sectionMetricsBody.replaceChildren();
      const list = Array.isArray(sections) ? sections : [];
      if (!list.length) {
        const empty = document.createElement('div');
        empty.className = 'frost-cc-empty-state';
        empty.textContent = 'Section data unavailable';
        sectionMetricsBody.appendChild(empty);
        return;
      }
      for (const section of list) {
        if (!section || typeof section !== 'object') continue;
        const href = section.id === 'social' ? '/#social' : section.href;
        const linked = typeof href === 'string' && /^\/(?!\/)/.test(href);
        const card = document.createElement(linked ? 'a' : 'div');
        card.className = 'frost-cc-section-card';
        if (linked) card.href = href;
        const title = document.createElement('strong');
        title.textContent = section.title || section.id || 'Section';
        const metrics = document.createElement('div');
        metrics.className = 'frost-cc-section-rings frost-cc-metric-grid';
        const rows = Array.isArray(section.metrics) ? section.metrics : [];
        const values = section.unavailable ? [] : rows
          .map(item => typeof item.value === 'number' && Number.isFinite(item.value)
            ? Math.max(0, item.value) : null);
        const total = values.reduce((sum, value) => sum + (value === null ? 0 : value), 0);
        if (!rows.length) {
          metrics.appendChild(createMetricRing('Data', null, null));
        } else {
          rows.forEach((item, index) => {
            const value = values[index];
            const progress = value === null ? null : total > 0 ? value / total * 100 : 0;
            metrics.appendChild(createMetricRing(
              item && item.label ? String(item.label) : 'Metric',
              value,
              progress
            ));
          });
        }
        card.append(title, metrics);
        sectionMetricsBody.appendChild(card);
      }
    }

    function renderWidgetData(payload) {
      const data = payload || {};
      renderInfrastructure(data.infrastructure);
      renderSectionMetrics(data.sections);
      const checkedAt = typeof data.checkedAt === 'string' ? new Date(data.checkedAt) : null;
      widgetDataChecked.textContent = checkedAt && !Number.isNaN(checkedAt.getTime())
        ? `Checked ${window.SNFXTime.time(checkedAt, { hour: '2-digit', minute: '2-digit' })}`
        : 'Checked: unavailable';
      const github = data.github || {};
      agentWidgets.setGithub(github);
      renderGithub(github);
    }

    renderWidgetData({});

    window.addEventListener('frost:browser-task', function(event) {
      const detail = event && event.detail || {};
      const status = detail.status || detail.state;
      const label = detail.label || detail.title || 'Browser task';
      browserTasksBody.textContent = detail.error || (status ? `${label}: ${status}` : String(label));
      browserTasksBody.dataset.state = status ? String(status) : 'reported';
    });

    // ---- Movable widget chrome -----------------------------------------
    //
    // Every command-centre card uses the same controls and one persisted
    // layout. The chat is deliberately not a widget: it remains the fixed
    // centre and, on mobile, the first full viewport.
    const WIDGET_LAYOUT_KEY = 'frost-command-center-widgets-v1';
    const WIDGET_COLUMNS_KEY = 'frost-command-center-columns-v1';
    let widgetPreferencesReady = false;
    let savedWidgetLayout = {};
    let savedLayouts = [];
    let contactsPreferences;
    let activeLayoutId = 'preset:balanced';
    let applyingSavedLayout = false;
    try {
      const stored = JSON.parse(localStorage.getItem(WIDGET_LAYOUT_KEY) || '{}');
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
        for (const [id, entry] of Object.entries(stored)) {
          if (!entry || typeof entry !== 'object') continue;
          savedWidgetLayout[id] = {
            ...(['left', 'right'].includes(entry.rail) ? { rail: entry.rail } : {}),
            ...(Number.isInteger(entry.column) && entry.column >= 0 && entry.column < 6 ? { column: entry.column } : {}),
            ...(Number.isInteger(entry.order) && entry.order >= 0 && entry.order <= 1000 ? { order: entry.order } : {}),
            ...([1, 2, 3, 4, 5, 6, 'full'].includes(entry.span) ? { span: entry.span } : {}),
            ...(Number.isInteger(entry.height) && entry.height >= 120 && entry.height <= 1200 ? { height: entry.height } : {}),
            minimized: entry.minimized === true, removed: entry.removed === true,
            ...(validFloatingWidget(entry.floating) ? { floating: entry.floating } : {}),
            ...(entry.homeAutomation ? { homeAutomation: entry.homeAutomation } : {}),
          };
        }
      }
    } catch (e) {
      savedWidgetLayout = {};
    }
    if (!savedWidgetLayout.navigator) savedWidgetLayout.navigator = { removed: true };

    const widgetRegistry = new Map();
    let musicRequested = false;
    const floatingWidgets = createFloatingWidgets({
      onChange(panel) {
        if (!widgetPreferencesReady || !floatingWidgets.contains(panel)) return;
        const id = panel.dataset.widgetId;
        savedWidgetLayout[id] = { ...savedWidgetLayout[id], floating: floatingWidgets.geometry(panel) };
        persistWidgetLayout();
      },
    });
    function syncMusic() {
      floatingWidgets.sync(musicRequested && widgetPreferencesReady && !document.hidden);
      for (const widget of nativeDataWidgets) {
        if (musicRequested && widgetPreferencesReady && !document.hidden && navigator.onLine !== false
            && widgetConnected(widget.element) && !widget.element.classList.contains('is-minimized')) widget.start();
        else widget.stop();
      }
    }
    const widgetGrid = createWidgetGrid();
    let homeAssistantRequested = false;
    function syncHomeAssistant() {
      const visible = [homeAssistantPanel].some(panel =>
        widgetConnected(panel)
        && !panel.classList.contains('is-minimized'));
      if (homeAssistantRequested && visible && !document.hidden && navigator.onLine !== false) homeAssistantWidget.start();
      else homeAssistantWidget.stop();
    }
    let catalog = [];
    // Start closed rather than briefly exposing every locally constructed
    // widget before the administrator-owned catalogue has loaded.
    let enabledWidgetIds = new Set();
    let clockCoordinatorEnabled = false;
    let weatherCoordinatorEnabled = false;
    let homeAssistantCoordinatorEnabled = false;
    let browserTasksCoordinatorEnabled = false;
    let aiRequestFlowCoordinatorEnabled = false;
    let systemSecurityCoordinatorEnabled = false;
    let routingFlowCoordinatorEnabled = false;
    let agentTasksCoordinatorEnabled = false;
    let curatorGalaxyCoordinatorEnabled = false;
    let infrastructureCoordinatorEnabled = false;
    let serviceCoordinatorEnabled = false;
    let siteCoordinatorEnabled = false;
    let pulseCoordinatorEnabled = false;
    let activityCoordinatorEnabled = false;
    let sectionMetricsCoordinatorEnabled = false;
    let githubCoordinatorEnabled = false;
    let agentNexusCoordinatorEnabled = false;
    let agentHubCoordinatorEnabled = false;
    let agentAtlasCoordinatorEnabled = false;
    let agentSentinelCoordinatorEnabled = false;
    let agentForgeCoordinatorEnabled = false;
    let agentKeeperCoordinatorEnabled = false;
    let agentCuratorCoordinatorEnabled = false;
    let agentGridCoordinatorEnabled = false;
    let agentHearthCoordinatorEnabled = false;
    let agentAureusCoordinatorEnabled = false;
    let agentPulseCoordinatorEnabled = false;
    let agentEnvoyCoordinatorEnabled = false;
    const presentationCoordinator = globalThis.FrostWidgetPresentation.createWidgetCoordinator();
    const presentationRequestId = () => {
      if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
        return globalThis.crypto.randomUUID();
      }
      return `local-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    };
    function shadowPresentation(text, parsedCommand = null) {
      const command = parsedCommand || parseWidgetCommand(text);
      if (command && !['open', 'expand'].includes(command.action)) return;
      const ids = (command ? command.ids : contextualWidgetIds(text))
        .filter(widgetId => (!clockCoordinatorEnabled || widgetId !== 'clock')
          && (!weatherCoordinatorEnabled || widgetId !== 'weather')
          && (!homeAssistantCoordinatorEnabled || widgetId !== 'home-assistant')
          && (!browserTasksCoordinatorEnabled || widgetId !== 'browser-tasks')
          && (!aiRequestFlowCoordinatorEnabled || widgetId !== 'request-flow')
          && (!systemSecurityCoordinatorEnabled || widgetId !== 'system-security')
          && (!routingFlowCoordinatorEnabled || widgetId !== 'routing-flow')
          && (!agentTasksCoordinatorEnabled || widgetId !== 'agent-tasks')
          && (!curatorGalaxyCoordinatorEnabled || widgetId !== 'curator-galaxy')
          && (!infrastructureCoordinatorEnabled || widgetId !== 'infrastructure')
          && (!serviceCoordinatorEnabled || widgetId !== 'service')
          && (!siteCoordinatorEnabled || widgetId !== 'site')
          && (!pulseCoordinatorEnabled || widgetId !== 'pulse')
          && (!activityCoordinatorEnabled || widgetId !== 'activity')
          && (!sectionMetricsCoordinatorEnabled || widgetId !== 'section-metrics')
          && (!githubCoordinatorEnabled || widgetId !== 'github')
          && (!agentNexusCoordinatorEnabled || widgetId !== 'agent-nexus')
          && (!agentHubCoordinatorEnabled || widgetId !== 'agent-hub')
          && (!agentAtlasCoordinatorEnabled || widgetId !== 'agent-atlas')
          && (!agentSentinelCoordinatorEnabled || widgetId !== 'agent-sentinel')
          && (!agentForgeCoordinatorEnabled || widgetId !== 'agent-forge')
          && (!agentKeeperCoordinatorEnabled || widgetId !== 'agent-keeper')
          && (!agentCuratorCoordinatorEnabled || widgetId !== 'agent-curator')
          && (!agentGridCoordinatorEnabled || widgetId !== 'agent-grid')
          && (!agentHearthCoordinatorEnabled || widgetId !== 'agent-hearth')
          && (!agentAureusCoordinatorEnabled || widgetId !== 'agent-aureus')
          && (!agentPulseCoordinatorEnabled || widgetId !== 'agent-pulse')
          && (!agentEnvoyCoordinatorEnabled || widgetId !== 'agent-envoy'));
      for (const widgetId of ids) {
        presentationCoordinator.present({
          type: 'widget.present',
          version: 1,
          requestId: presentationRequestId(),
          widgetId,
          behavior: command && command.action === 'expand'
            ? ['expand', 'focus', 'highlight']
            : ['open', 'expand', 'focus', 'highlight'],
          reason: command ? 'explicit_widget_request' : 'contextual_widget_match',
          source: 'local-intent',
          ttlMs: 4000,
        });
      }
    }
    const defaultOrder = {
      clock: 0,
      weather: 1,
      site: 2,
      service: 3,
      pulse: 4,
      infrastructure: 5,
      github: 6,
      'home-assistant': 7,
      lights: 8,
      energy: 9,
      audi: 10,
      'section-metrics': 0,
      'browser-tasks': 1,
      'agent-tasks': 2,
      'system-security': 3,
      activity: 0,
    };

    function widgetRail(panel) {
      if (floatingWidgets.contains(panel)) return savedWidgetLayout[panel.dataset.widgetId]?.rail || panel.dataset.defaultRail;
      return railRight.contains(panel) ? 'right' : 'left';
    }

    function widgetConnected(panel) {
      return railLeft.contains(panel) || railRight.contains(panel) || floatingWidgets.contains(panel);
    }

    function visibleWidgetColumnCount(side) {
      if (window.innerWidth < 1280) return 1;
      // Reserve chat, surface gutters and rail insets before adding columns.
      // Match the 280px card minimum and 12px gap in the widget stylesheet.
      const slots = Math.max(2, Math.floor((window.innerWidth - 720 - 96 - 50 + 24) / 292));
      const counts = { left: 1, right: 1 };
      for (let used = 2; used < slots; used++) {
        const eligible = ['left', 'right'].filter(name => counts[name] < columnPreferences[name]);
        if (!eligible.length) break;
        const next = eligible.reduce((a, b) => counts[a] <= counts[b] ? a : b);
        counts[next]++;
      }
      return counts[side];
    }

    function widgetColumns(rail) {
      let columns = Array.from(rail.children).filter(child => child.classList.contains('frost-cc-widget-column'));
      if (!columns.length) {
        columns = [0, 1, 2, 3, 4, 5].map(index => {
          const column = document.createElement('div');
          column.className = 'frost-cc-widget-column';
          column.dataset.columnIndex = String(index);
          column.setAttribute('role', 'group');
          column.setAttribute('aria-label', `${rail === railLeft ? 'Left' : 'Right'} widget column ${index + 1}`);
          rail.appendChild(column);
          return column;
        });
      }
      const count = visibleWidgetColumnCount(rail === railLeft ? 'left' : 'right');
      columns.forEach((column, index) => { column.hidden = index >= count; });
      return columns;
    }

    function widgetColumn(panel, side) {
      const saved = savedWidgetLayout[panel.dataset.widgetId] || {};
      const column = panel.dataset.widgetColumn === undefined ? saved.column : Number(panel.dataset.widgetColumn);
      const visibleColumns = visibleWidgetColumnCount(side);
      const hasSecondaryPlacement = Object.entries(savedWidgetLayout).some(([id, entry]) => {
        const registered = widgetRegistry.get(id);
        const entrySide = entry.rail || registered?.dataset.defaultRail;
        return entrySide === side && Number.isInteger(entry.column) && entry.column > 0;
      });
      const needsColumnRebalance = visibleColumns > 1 && !hasSecondaryPlacement;
      if (!needsColumnRebalance
        && Number.isInteger(column) && column >= 0 && column < 6) return column;
      const order = Number.isInteger(saved.order) ? saved.order : defaultOrder[panel.dataset.widgetId];
      return Math.max(0, order ?? 0) % visibleColumns;
    }

    function widgetColumnTarget(side, column) {
      const rail = side === 'right' ? railRight : railLeft;
      return widgetColumns(rail)[Math.min(column, visibleWidgetColumnCount(side) - 1)];
    }

    function reflowWidgetColumns() {
      const focused = document.activeElement;
      for (const [side, rail] of [['left', railLeft], ['right', railRight]]) {
        const panels = Array.from(rail.querySelectorAll('.frost-cc-widget'));
        panels.sort((a, b) =>
          (savedWidgetLayout[a.dataset.widgetId]?.order ?? defaultOrder[a.dataset.widgetId])
          - (savedWidgetLayout[b.dataset.widgetId]?.order ?? defaultOrder[b.dataset.widgetId]));
        widgetColumns(rail);
        const visibleColumns = visibleWidgetColumnCount(side);
        const needsAttachedRebalance = visibleColumns > 1 && panels.length > 1
          && !panels.some(panel => Number(panel.dataset.widgetColumn) > 0);
        panels.forEach((panel, index) => {
          const column = needsAttachedRebalance ? index % visibleColumns : widgetColumn(panel, side);
          panel.dataset.widgetColumn = String(column);
          widgetColumnTarget(side, column).appendChild(panel);
        });
      }
      refreshWidgetColumns();
      if (focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
    }

    function refreshWidgetColumns() {
      for (const [side, rail] of [['left', railLeft], ['right', railRight]]) {
        const count = visibleWidgetColumnCount(side);
        surface.style.setProperty(`--frost-cc-${side}-columns`, String(count));
        const placements = [];
        for (const panel of Array.from(rail.querySelectorAll('.frost-cc-widget'))) {
          const savedSpan = savedWidgetLayout[panel.dataset.widgetId]?.span;
          const span = panel.dataset.widgetResizable === 'true' && savedSpan === 'full'
            ? count : Number.isInteger(savedSpan) ? Math.min(savedSpan, count) : 1;
          const savedHeight = savedWidgetLayout[panel.dataset.widgetId]?.height;
          panel.style.height = !panel.classList.contains('is-minimized') && savedHeight ? `${savedHeight}px` : '';
          panel.classList.toggle('is-docked-sized', Boolean(savedHeight));
          const button = panel.querySelector('[data-widget-action="resize"]');
          if (button) {
            button.setAttribute('aria-label', 'Resize docked widget. Drag or use arrow keys.');
            button.title = 'Drag to resize. Use arrow keys to resize.';
            button.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown ArrowLeft ArrowRight');
          }
          placements.push({ panel, column: Number(panel.parentNode.dataset.columnIndex),
            span: panel.classList.contains('is-minimized') ? 1 : span });
        }
        widgetGrid.layout(rail, count, placements);
        const hasWidgets = rail.querySelectorAll('.frost-cc-widget').length > 0;
        surface.classList.toggle(`frost-cc-with-${side}`, hasWidgets);
        rail.classList.toggle('is-empty', !hasWidgets);
      }
      syncHomeAssistant();
      syncMusic();
      visualWidgets.sync();
    }

    function persistWidgetLayout() {
      const next = { ...savedWidgetLayout };
      for (const [id, panel] of widgetRegistry.entries()) {
        if (activityWidgetId(id, nativeActivityEnabled) !== id) continue;
        const connected = widgetConnected(panel);
        const persisted = savedWidgetLayout[id] || {};
        const side = connected ? widgetRail(panel) : (persisted.rail || panel.dataset.defaultRail);
        next[id] = {
          rail: side,
          column: widgetColumn(panel, side),
          order: persisted.order ?? defaultOrder[id],
          minimized: connected ? panel.classList.contains('is-minimized') : persisted.minimized === true,
          removed: !connected && persisted.removed === true,
          ...(panel.dataset.widgetResizable === 'true'
            ? { span: persisted.span === 'full' ? 'full' : persisted.span || 1,
              ...(persisted.height ? { height: persisted.height } : {}) } : {}),
          ...(panel.dataset.widgetDetachable === 'true' && persisted.floating
            ? { floating: floatingWidgets.contains(panel) ? floatingWidgets.geometry(panel) : persisted.floating } : {}),
          ...(id === 'calendar' ? { calendar: calendarWidget.config() } : {}),
          ...(id === 'microsoft-todo' ? { todo: microsoftTodoWidget.getConfig() } : {}),
          ...(persisted.homeAutomation ? { homeAutomation: persisted.homeAutomation } : {}),
        };
      }
      // Keep slots for detached cards so removal cannot give two cards the
      // same order. Re-adding then restores position even across reloads.
      for (const [railName, rail] of [['left', railLeft], ['right', railRight]]) {
        const ordered = Array.from(rail.querySelectorAll('.frost-cc-widget'))
          .map(panel => panel.dataset.widgetId);
        const detached = Object.keys(next)
          .filter(id => next[id].rail === railName && !ordered.includes(id))
          .sort((a, b) => next[a].order - next[b].order);
        for (const id of detached) ordered.splice(Math.max(0, next[id].order), 0, id);
        ordered.forEach((id, order) => { next[id].order = order; });
      }
      savedWidgetLayout = next;
      if (!applyingSavedLayout) {
        const selected = savedLayouts.find(layout => layout.id === activeLayoutId);
        if (selected) {
          savedLayouts = savedLayouts.map(layout => layout.id === activeLayoutId
            ? { ...layout, columns: { left: 6, right: 6 }, widgets: JSON.parse(JSON.stringify(next)) }
            : layout);
        } else {
          activeLayoutId = 'custom';
        }
      }
      queueWidgetPreferences();
    }

    function placeWidget(panel, requestedRail) {
      const id = panel.dataset.widgetId;
      if (activityWidgetId(id, nativeActivityEnabled) !== id) return;
      if (enabledWidgetIds && !enabledWidgetIds.has(id)) return;
      if (savedWidgetLayout[id]?.removed === true) return;
      if (panel.dataset.widgetReady === 'false') return;
      const saved = savedWidgetLayout[id] || {};
      if (panel.dataset.widgetDetachable === 'true' && saved.floating) {
        if (!floatingWidgets.contains(panel)) floatingWidgets.attach(panel, saved.floating);
        refreshWidgetColumns();
        return;
      }
      if (panel.classList.contains('frost-media-float')) floatingWidgets.release(panel);
      const railName = (requestedRail || saved.rail || panel.dataset.defaultRail) === 'right' ? 'right' : 'left';
      const column = widgetColumn(panel, railName);
      panel.dataset.widgetColumn = String(column);
      const target = widgetColumnTarget(railName, column);
      const wantedOrder = Number.isInteger(saved.order) ? saved.order : defaultOrder[id];
      const before = Array.from(target.children).find(child => {
        if (child === panel) return false;
        const childId = child.dataset.widgetId;
        const childSaved = savedWidgetLayout[childId] || {};
        const childOrder = Number.isInteger(childSaved.order)
          ? childSaved.order
          : defaultOrder[childId];
        return childOrder > wantedOrder;
      });
      target.insertBefore(panel, before || null);
      refreshWidgetColumns();
    }

    function moveWidget(panel, target, before = null, column = Number(target.dataset.columnIndex)) {
      if (Number.isInteger(column)) panel.dataset.widgetColumn = String(column);
      target.insertBefore(panel, before);
      persistWidgetLayout();
      refreshWidgetColumns();
    }

    function setWidgetMinimized(panel, minimized) {
      panel.classList.toggle('is-minimized', minimized);
      if (panel.dataset.widgetId === 'navigator') navigatorWidget.setDisplay(minimized ? 'minimized' : 'expanded');
      const button = panel.querySelector('[data-widget-action="toggle"]');
      if (!button) return;
      button.textContent = minimized ? '+' : '−';
      button.setAttribute('aria-label', minimized ? 'Expand widget' : 'Minimize widget');
      button.title = minimized ? 'Expand widget' : 'Minimize widget';
      button.setAttribute('aria-expanded', minimized ? 'false' : 'true');
      refreshWidgetColumns();
    }

    function removeWidget(panel, persist = true) {
      const id = panel.dataset.widgetId;
      if (floatingWidgets.contains(panel)) floatingWidgets.release(panel);
      panel.remove();
      savedWidgetLayout[id] = { ...(savedWidgetLayout[id] || {}), removed: true };
      if (persist) persistWidgetLayout();
      refreshWidgetColumns();
    }

    function registerWidget(panel, id, rail) {
      if (!Number.isInteger(defaultOrder[id])) defaultOrder[id] = widgetRegistry.size;
      panel.classList.add('frost-cc-widget');
      panel.dataset.widgetId = id;
      panel.dataset.defaultRail = rail;
      panel.dataset.widgetDetachable = 'true';
      panel.dataset.widgetResizable = 'true';
      const title = panel.querySelector('.frost-cc-title');
      panel.setAttribute('aria-label', title ? title.textContent : id);
      if (title) {
        const heading = title.parentElement?.matches('.frost-cc-weather-head, .frost-cc-ha-header, .frost-cc-browser-heading, .frost-navigator-heading')
          ? title.parentElement
          : title;
        heading.classList.add('frost-cc-widget-heading');
        if (!heading.querySelector('.frost-cc-widget-grip')) {
          const grip = widgetIcon('grip');
          grip.classList.add('frost-cc-widget-grip');
          heading.prepend(grip);
        }
        heading.draggable = false;
        heading.tabIndex = 0;
        heading.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight');
        if (panel.dataset.widgetDetachable === 'true') {
          heading.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowUp Alt+Shift+ArrowDown Alt+Shift+ArrowLeft Alt+Shift+ArrowRight');
          heading.setAttribute('aria-label', `${title.textContent}. Drag to move; when detached use Alt+arrows to move or Alt+Shift+arrows to resize.`);
        }
        heading.title = 'Drag widget. Use Alt+arrow keys to move it without a mouse.';
        heading.addEventListener('keydown', (event) => {
          if (!event.altKey || !widgetPreferencesReady || floatingWidgets.contains(panel)) return;
          let target = null;
          let before;
          if (event.key === 'ArrowUp') {
            target = panel.parentNode;
            before = panel.previousElementSibling;
          } else if (event.key === 'ArrowDown') {
            target = panel.parentNode;
            before = panel.nextElementSibling?.nextElementSibling || null;
          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            const currentRail = widgetRail(panel) === 'right' ? railRight : railLeft;
            const columns = widgetColumns(currentRail).filter(column => !column.hidden);
            const direction = event.key === 'ArrowLeft' ? -1 : 1;
            target = columns[columns.indexOf(panel.parentNode) + direction] || null;
          } else return;
          if (!target || (event.key === 'ArrowUp' && !before)) return;
          event.preventDefault();
          moveWidget(panel, target, before);
          heading.focus({ preventScroll: true });
        });
      }

      const controls = document.createElement('div');
      controls.className = 'frost-cc-widget-controls';
      controls.setAttribute('role', 'group');
      controls.setAttribute('aria-label', `${title ? title.textContent : id} controls`);
      if (id === 'agent-tasks') {
        clearAgentTasksButton = document.createElement('button');
        clearAgentTasksButton.type = 'button';
        clearAgentTasksButton.className = 'frost-cc-widget-control';
        clearAgentTasksButton.dataset.widgetAction = 'clear-history';
        clearAgentTasksButton.textContent = '\u232b';
        clearAgentTasksButton.disabled = true;
        clearAgentTasksButton.setAttribute('aria-label', 'Clear finished task history from this widget');
        clearAgentTasksButton.title = 'Hide finished tasks; keep audit records and active tasks';
        clearAgentTasksButton.addEventListener('click', clearAgentTaskHistory);
        controls.appendChild(clearAgentTasksButton);
      }
      for (const [action, text, label] of [
        ['toggle', '−', 'Minimize widget'],
        ...(panel.dataset.widgetDetachable === 'true' ? [['detach', '\u2197', 'Detach widget']] : []),
        ...(panel.dataset.widgetResizable === 'true' ? [['resize', '', 'Resize docked widget. Drag or use arrow keys.']] : []),
        ['remove', '×', 'Remove widget'],
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.disabled = !widgetPreferencesReady;
        button.className = 'frost-cc-widget-control';
        button.dataset.widgetAction = action;
        if (action === 'resize') button.appendChild(resizeIcon(widgetIcon));
        else button.textContent = text;
        button.setAttribute('aria-label', label);
        button.title = label;
        if (action === 'resize') panel.appendChild(button);
        else controls.appendChild(button);
      }
      panel.appendChild(controls);
      widgetRegistry.set(id, panel);
      setWidgetMinimized(panel, savedWidgetLayout[id]?.minimized === true);
      if (widgetConnected(panel)) placeWidget(panel);
    }

    widgetManager = {
      attach(panel, fallbackRail) {
        panel.dataset.widgetReady = 'true';
        placeWidget(panel, savedWidgetLayout[panel.dataset.widgetId]?.rail || panel.dataset.defaultRail || fallbackRail);
      },
      reconcile() {
        for (const [id, panel] of widgetRegistry.entries()) {
          if (activityWidgetId(id, nativeActivityEnabled) !== id
              || !enabledWidgetIds || !enabledWidgetIds.has(id) || savedWidgetLayout[id]?.removed === true) {
            if (floatingWidgets.contains(panel)) floatingWidgets.release(panel);
            if (widgetConnected(panel)) panel.remove();
            continue;
          }
          if (panel.dataset.widgetReady === 'false') continue;
          if (!panel.isConnected) placeWidget(panel);
        }
        refreshWidgetColumns();
      },
    };

    const registerCodeWorkspace = element => {
      const id = 'code-project';
      if (widgetRegistry.has(id)) throw new Error('The Code project widget is already registered.');
      element.dataset.widgetReady = 'false';
      registerWidget(element, id, 'right');
      return {
        show: () => {
          element.dataset.widgetReady = 'true';
          if (!enabledWidgetIds.has(id)) return false;
          savedWidgetLayout[id] = { ...(savedWidgetLayout[id] || {}), removed: false };
          setWidgetMinimized(element, false);
          placeWidget(element);
          return true;
        },
        hide: () => {
          element.dataset.widgetReady = 'false';
          if (floatingWidgets.contains(element)) floatingWidgets.release(element);
          element.remove();
          refreshWidgetColumns();
        },
      };
    };
    const registerCameraWidget = element => {
      const id = 'camera-preview';
      if (widgetRegistry.has(id)) throw new Error('The camera widget is already registered.');
      element.dataset.widgetReady = 'false';
      registerWidget(element, id, 'right');
      return {
        show: () => {
          if (!widgetPreferencesReady || !catalogLoaded || catalogError) return false;
          element.dataset.widgetReady = 'true';
          enabledWidgetIds.add(id);
          savedWidgetLayout[id] = { ...(savedWidgetLayout[id] || {}), removed: false };
          setWidgetMinimized(element, false);
          placeWidget(element);
          persistWidgetLayout();
          queueWidgetPreferences();
          return true;
        },
      };
    };

    const contextNotice = document.createElement('span');
    contextNotice.className = 'frost-cc-context-notice';
    contextNotice.setAttribute('role', 'status');
    surface.appendChild(contextNotice);
    const contextTimers = new Map();
    const activePresentations = new Map();
    function cancelWidgetPresentation(id) {
      const state = activePresentations.get(id);
      if (!state) return;
      clearTimeout(state.timer);
      const panel = widgetRegistry.get(id);
      if (panel) panel.classList.remove('is-context-widget');
      activePresentations.delete(id);
    }
    function presentWidgetAction(action) {
      action = { ...action, widgetId: activityWidgetId(action.widgetId, nativeActivityEnabled) };
      const panel = widgetRegistry.get(action.widgetId);
      if (!panel || panel.dataset.widgetReady === 'false') {
        throw new Error(`Widget is unavailable: ${action.widgetId}`);
      }
      let state = activePresentations.get(action.widgetId);
      if (!state) {
        state = { timer: null };
        activePresentations.set(action.widgetId, state);
      }
      clearTimeout(state.timer);
      savedWidgetLayout[action.widgetId] = {
        ...(savedWidgetLayout[action.widgetId] || {}),
        removed: false,
      };
      placeWidget(panel, savedWidgetLayout[action.widgetId]?.rail || panel.dataset.defaultRail);
      if (action.behavior.includes('expand')) setWidgetMinimized(panel, false);
      persistWidgetLayout();
      if (action.behavior.includes('highlight')) panel.classList.add('is-context-widget');
      const label = panel.getAttribute('aria-label') || action.widgetId;
      contextNotice.textContent = `Showing ${label} alongside the chat.`;
      const heading = panel.querySelector('.frost-cc-widget-heading');
      if (action.behavior.includes('focus') && heading) heading.focus({ preventScroll: true });
      if (!usesChatFirstMobileLayout()) {
        panel.scrollIntoView({
          block: 'nearest',
          inline: 'nearest',
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        });
      }
      state.timer = setTimeout(() => {
        panel.classList.remove('is-context-widget');
        activePresentations.delete(action.widgetId);
      }, action.ttlMs);
      return { label, temporary: false };
    }
    async function applyNativeWidgetAction(action, isCurrent) {
      if (action.type === 'widget.present') {
        const result = presentWidgetAction(action);
        if (action.calendar) {
          if (typeof isCurrent !== 'function' || !isCurrent()) throw new Error('Calendar conversation is no longer current');
          setWidgetMinimized(calendarWidget.element, false);
          calendarWidget.start();
          if (!calendarWidget.command(action.calendar)?.handled) throw new Error('Calendar display command is unavailable');
        }
        return result;
      }
      if (typeof isCurrent !== 'function' || !isCurrent()) throw new Error('Widget conversation is no longer current');
      const id = activityWidgetId(action.widgetId, nativeActivityEnabled);
      const panel = widgetRegistry.get(id);
      if (!panel || panel.dataset.widgetReady === 'false') throw new Error(`Widget is unavailable: ${id}`);
      if (action.type === 'widget.clear') {
        cancelWidgetPresentation(id);
        removeWidget(panel, false);
        queueWidgetPreferences();
        return { status: 'dismissed', mode: 'dismiss' };
      }
      if (action.type !== 'widget.update') throw new Error('Unsupported widget operation');
      if (!widgetConnected(panel)) throw new Error('Open the widget before refreshing its source');
      const token = restoreGeneration;
      const refreshCurrent = () => token === restoreGeneration && isCurrent()
        && widgetPreferencesReady && enabledWidgetIds.has(id) && widgetConnected(panel);
      if (id.startsWith('agent-')) return agentWidgets.refreshWidget(id, refreshCurrent);
      if (id === 'clock') {
        renderClock();
        return { status: 'rendered', mode: 'source-refresh' };
      }
      const response = await fetch('/api/frost/widgets/data', {
        cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) throw new Error(`Widget source HTTP ${response.status}`);
      const data = await response.json();
      if (!refreshCurrent()) throw new Error('Widget source refresh was retired');
      if (id === 'section-metrics' && Array.isArray(data?.sections)) renderSectionMetrics(data.sections);
      else if (id === 'infrastructure' && data?.infrastructure && typeof data.infrastructure === 'object'
          && !Array.isArray(data.infrastructure)) renderInfrastructure(data.infrastructure);
      else if (id === 'github' && data?.github && typeof data.github === 'object'
          && !Array.isArray(data.github)) renderGithub(data.github);
      else throw new Error('Widget source snapshot is unavailable');
      return { status: 'rendered', mode: 'source-refresh' };
    }
    async function presentNativeWidget(action, isCurrent) {
      let result;
      if (modes.mode !== 'command-center' || !widgetPreferencesReady || !catalogLoaded || catalogError) {
        result = { ok: false, error: { message: 'Open the command centre with loaded widget settings to display this request.' } };
      } else if (action?.source !== 'openclaw' || !action.taskId || !action.runId) {
        result = { ok: false, error: { message: 'Native widget presentation is missing its runtime binding.' } };
      } else {
        const coordinator = globalThis.FrostWidgetPresentation.createWidgetCoordinator({
          activeWidgetIds: enabledWidgetIds,
          presenter: request => applyNativeWidgetAction(request, isCurrent),
          policy: {
            knownWidgetIds: new Set(catalog.map(item => item.id)),
            enabledWidgetIds,
            authorizedWidgetIds: enabledWidgetIds,
          },
        });
        result = await coordinator.apply(action);
      }
      if (typeof isCurrent === 'function' && !isCurrent()) return result;
      if (!result.ok) {
        const message = 'Widget was not displayed or updated: ' + result.error.message;
        contextNotice.textContent = message;
        setStatus(message, 5000);
      } else if (action.type !== 'widget.present') {
        contextNotice.textContent = action.type === 'widget.clear'
          ? 'Widget dismissed. Source data and history are unchanged.'
          : 'Widget source snapshot rendered.';
      }
      return result;
    }
    window.addEventListener('frost:native-presentation', event => {
      const detail = event.detail;
      presentNativeWidget(detail?.presentation || detail, detail?.isCurrent);
    });
    function presentClock(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'clock',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentWeather(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'weather',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentHomeAssistant(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'home-assistant',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentBrowserTasks(reason, coordinator = presentationCoordinator) {
      return coordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'browser-tasks',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    window.addEventListener('frost:native-browser-host', event => {
      if (!event.detail || window.SNFXNativeAgentModeEnabled !== true) return;
      if (modes.mode !== 'command-center') {
        event.detail.error = assistantText('Open Frost before opening its Browser widget.');
        return;
      }
      if (!widgetPreferencesReady || !catalogLoaded || catalogError) {
        event.detail.error = 'Load the current account widget settings before opening its Browser widget.';
        return;
      }
      const coordinator = globalThis.FrostWidgetPresentation.createWidgetCoordinator({
        activeWidgetIds: new Set(['browser-tasks']),
        presenter: presentWidgetAction,
        policy: {
          knownWidgetIds: new Set(catalog.map(item => item.id)),
          enabledWidgetIds,
          authorizedWidgetIds: enabledWidgetIds,
        },
      });
      const result = presentBrowserTasks('native_browser_requested', coordinator);
      if (!result.ok || result.mode !== 'active') {
        event.detail.error = result.error?.message || 'The Browser widget could not be displayed.';
        return;
      }
      event.detail.available = true;
      delete event.detail.error;
    });
    function presentRequestFlow(reason, source = 'local-intent') {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'request-flow',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source,
        ttlMs: 4000,
      });
    }
    function presentSystemSecurity(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'system-security',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentRoutingFlow(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'routing-flow',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentAgentTasks(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'agent-tasks',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentCuratorGalaxy(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'curator-galaxy',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentInfrastructure(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'infrastructure',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentService(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'pulse',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentSite(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'pulse',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentPulse(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'pulse',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentActivity(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'activity',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentSectionMetrics(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'section-metrics',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentGithub(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'github',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentAgentNexus(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'agent-nexus',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentAgentHub(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'agent-hub',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentAgentAtlas(reason) {
      return presentationCoordinator.present({
        type: 'widget.present',
        version: 1,
        requestId: presentationRequestId(),
        widgetId: 'agent-atlas',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason,
        source: 'local-intent',
        ttlMs: 4000,
      });
    }
    function presentAgentSentinel(reason) {
      return presentationCoordinator.present({
        type: 'widget.present', version: 1, requestId: presentationRequestId(),
        widgetId: 'agent-sentinel',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason, source: 'local-intent', ttlMs: 4000,
      });
    }
    function presentAgentForge(reason) {
      return presentationCoordinator.present({
        type: 'widget.present', version: 1, requestId: presentationRequestId(),
        widgetId: 'agent-forge',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason, source: 'local-intent', ttlMs: 4000,
      });
    }
    function presentAgentKeeper(reason) {
      return presentationCoordinator.present({
        type: 'widget.present', version: 1, requestId: presentationRequestId(),
        widgetId: 'agent-keeper',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason, source: 'local-intent', ttlMs: 4000,
      });
    }
    function presentAgentCurator(reason) {
      return presentationCoordinator.present({
        type: 'widget.present', version: 1, requestId: presentationRequestId(),
        widgetId: 'agent-curator',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason, source: 'local-intent', ttlMs: 4000,
      });
    }
    function presentAgentGrid(reason) {
      return presentationCoordinator.present({
        type: 'widget.present', version: 1, requestId: presentationRequestId(),
        widgetId: 'agent-grid',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason, source: 'local-intent', ttlMs: 4000,
      });
    }
    function presentAgentHearth(reason) {
      return presentationCoordinator.present({
        type: 'widget.present', version: 1, requestId: presentationRequestId(),
        widgetId: 'agent-hearth',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason, source: 'local-intent', ttlMs: 4000,
      });
    }
    function presentAgentAureus(reason) {
      return presentationCoordinator.present({
        type: 'widget.present', version: 1, requestId: presentationRequestId(),
        widgetId: 'agent-aureus',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason, source: 'local-intent', ttlMs: 4000,
      });
    }
    function presentAgentPulse(reason) {
      return presentationCoordinator.present({
        type: 'widget.present', version: 1, requestId: presentationRequestId(),
        widgetId: 'agent-pulse',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason, source: 'local-intent', ttlMs: 4000,
      });
    }
    function presentAgentEnvoy(reason) {
      return presentationCoordinator.present({
        type: 'widget.present', version: 1, requestId: presentationRequestId(),
        widgetId: 'agent-envoy',
        behavior: ['open', 'expand', 'focus', 'highlight'],
        reason, source: 'local-intent', ttlMs: 4000,
      });
    }
    function revealContextWidgets(ids) {
      const revealed = [];
      for (const id of new Set(ids.map(id => activityWidgetId(id, nativeActivityEnabled)))) {
        const panel = widgetRegistry.get(id);
        if (!panel || !enabledWidgetIds.has(id) || panel.dataset.widgetReady === 'false') continue;
        savedWidgetLayout[id] = { ...(savedWidgetLayout[id] || {}), removed: false };
        setWidgetMinimized(panel, false);
        placeWidget(panel);
        clearTimeout(contextTimers.get(id));
        panel.classList.add('is-context-widget');
        contextTimers.set(id, setTimeout(() => panel.classList.remove('is-context-widget'), 4000));
        revealed.push(panel);
      }
      return revealed;
    }
    function applyWidgetCommandToAll(action) {
      const affected = [];
      for (const [id, panel] of widgetRegistry.entries()) {
        if (activityWidgetId(id, nativeActivityEnabled) !== id) continue;
        if (action === 'minimize' && savedWidgetLayout[id]?.removed === true) continue;
        cancelWidgetPresentation(id);
        if (action === 'close') {
          removeWidget(panel, false);
        } else {
          savedWidgetLayout[id] = {
            ...(savedWidgetLayout[id] || {}),
            minimized: true,
          };
          if (widgetConnected(panel)) setWidgetMinimized(panel, true);
        }
        affected.push(panel.getAttribute('aria-label') || id);
      }
      if (affected.length) persistWidgetLayout();
      return affected;
    }
    function applyTargetedWidgetCommand(command, text) {
      command = { ...command, ids: [...new Set(command.ids.map(id => activityWidgetId(id, nativeActivityEnabled)))] };
      const affected = [];
      const unavailable = [];
      for (const id of command.ids) {
        const panel = widgetRegistry.get(id);
        const item = catalog.find(entry => entry.id === id);
        const label = explicitWidgetCommandLabel(text, id)
          || panel?.getAttribute('aria-label') || item?.title || id;
        if (!enabledWidgetIds.has(id)) {
          unavailable.push(`${label} is disabled by the site configuration`);
          continue;
        }
        if (!panel || panel.dataset.widgetReady === 'false') {
          unavailable.push(`${label} is unavailable`);
          continue;
        }
        if (command.action === 'minimize' && savedWidgetLayout[id]?.removed === true) {
          unavailable.push(`${label} is not open`);
          continue;
        }
        cancelWidgetPresentation(id);
        if (command.action === 'close') {
          affected.push(label);
          removeWidget(panel, false);
        } else {
          savedWidgetLayout[id] = { ...(savedWidgetLayout[id] || {}), removed: false };
          setWidgetMinimized(panel, command.action === 'minimize');
          placeWidget(panel);
          affected.push(label);
          if (['open', 'expand'].includes(command.action)) {
            const heading = panel.querySelector('.frost-cc-widget-heading');
            if (heading) heading.focus({ preventScroll: true });
          }
        }
      }
      if (!affected.length) {
        return unavailable.length
          ? { handled: true, status: 'unavailable', message: unavailable.join('. ') + '.' }
          : null;
      }
      persistWidgetLayout();
      const verb = {
        open: 'Opened',
        close: 'Closed',
        minimize: 'Minimized',
        expand: 'Expanded',
      }[command.action];
      if (command.action === 'open' || command.action === 'expand') {
        const panel = widgetRegistry.get(command.ids[0]);
        if (panel && panel.isConnected) {
          panel.scrollIntoView({ block: 'nearest', inline: 'nearest',
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
        }
      }
      return {
        handled: true,
        status: 'handled',
        message: verb + ' ' + affected.join(', ') + '.'
          + (unavailable.length ? ' ' + unavailable.join('. ') + '.' : ''),
      };
    }
    const handleWidgetCommand = text => {
      const command = parseWidgetCommand(text);
      if (modes.mode !== 'command-center' || !command) {
        return { handled: false, status: 'not_applicable' };
      }
      if (!widgetPreferencesReady) {
        return {
          handled: true,
          status: 'unavailable',
          message: 'Widget settings are unavailable.',
        };
      }
      shadowPresentation(text, command);
      if (command.all) {
        const affected = applyWidgetCommandToAll(command.action);
        return {
          handled: true,
          status: 'handled',
          message: command.action === 'close'
            ? 'Closed all widgets.'
            : affected.length ? 'Minimized all open widgets.' : 'No open widgets to minimize.',
        };
      }
      if (isExplicitWidgetCommand(text)) {
        return applyTargetedWidgetCommand(command, text);
      }
      if (clockCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('clock')) {
        const remainingIds = command.ids.filter(id => id !== 'clock');
        if (clockPresentationIntent(text)) {
          const result = presentClock('explicit_clock_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Clock.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Clock is disabled by the site configuration.'
              : 'Clock is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) {
          return null;
        }
        command.ids = remainingIds;
      }
      if (weatherCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('weather')) {
        const remainingIds = command.ids.filter(id => id !== 'weather');
        if (weatherPresentationIntent(text)) {
          const result = presentWeather('explicit_weather_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Weather.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Weather is disabled by the site configuration.'
              : 'Weather is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) {
          return null;
        }
        command.ids = remainingIds;
      }
      if (homeAssistantCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('home-assistant')) {
        const remainingIds = command.ids.filter(id => id !== 'home-assistant');
        if (homeAssistantPresentationIntent(text)) {
          const result = presentHomeAssistant('explicit_home_assistant_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Home Assistant.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Home Assistant is disabled by the site configuration.'
              : 'Home Assistant is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) {
          return null;
        }
        command.ids = remainingIds;
      }
      if (browserTasksCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('browser-tasks')) {
        const remainingIds = command.ids.filter(id => id !== 'browser-tasks');
        if (browserTasksPresentationIntent(text)) {
          const result = presentBrowserTasks('explicit_browser_tasks_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Browser Tasks.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Browser Tasks is disabled by the site configuration.'
              : 'Browser Tasks is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) {
          return null;
        }
        command.ids = remainingIds;
      }
      if (aiRequestFlowCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('request-flow')) {
        const remainingIds = command.ids.filter(id => id !== 'request-flow');
        if (requestFlowPresentationIntent(text)) {
          const result = presentRequestFlow('explicit_request_flow_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened AI Request Flow.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'AI Request Flow is disabled by the site configuration.'
              : 'AI Request Flow is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) {
          return null;
        }
        command.ids = remainingIds;
      }
      if (systemSecurityCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('system-security')) {
        const remainingIds = command.ids.filter(id => id !== 'system-security');
        if (systemSecurityPresentationIntent(text)) {
          const result = presentSystemSecurity('explicit_system_security_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened System Security.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'System Security is disabled by the site configuration.'
              : 'System Security is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) {
          return null;
        }
        command.ids = remainingIds;
      }
      if (routingFlowCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('routing-flow')) {
        const remainingIds = command.ids.filter(id => id !== 'routing-flow');
        if (routingFlowPresentationIntent(text)) {
          const result = presentRoutingFlow('explicit_routing_flow_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened System Routing Map.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'System Routing Map is disabled by the site configuration.'
              : 'System Routing Map is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) {
          return null;
        }
        command.ids = remainingIds;
      }
      if (agentTasksCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('agent-tasks')) {
        const remainingIds = command.ids.filter(id => id !== 'agent-tasks');
        if (agentTasksPresentationIntent(text)) {
          const result = presentAgentTasks('explicit_agent_tasks_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Agent Tasks.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Agent Tasks is disabled by the site configuration.'
              : 'Agent Tasks is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) {
          return null;
        }
        command.ids = remainingIds;
      }
      if (curatorGalaxyCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('curator-galaxy')) {
        const remainingIds = command.ids.filter(id => id !== 'curator-galaxy');
        if (curatorGalaxyPresentationIntent(text)) {
          const result = presentCuratorGalaxy('explicit_curator_galaxy_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Curator Galaxy.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Curator Galaxy is disabled by the site configuration.'
              : 'Curator Galaxy is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) {
          return null;
        }
        command.ids = remainingIds;
      }
      if (infrastructureCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('infrastructure')) {
        const remainingIds = command.ids.filter(id => id !== 'infrastructure');
        if (infrastructurePresentationIntent(text)) {
          const result = presentInfrastructure('explicit_infrastructure_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Infrastructure.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Infrastructure is disabled by the site configuration.'
              : 'Infrastructure is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) {
          return null;
        }
        command.ids = remainingIds;
      }
      if (pulseCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('pulse')) {
        const remainingIds = command.ids.filter(id => id !== 'pulse');
        if (pulsePresentationIntent(text) || sitePresentationIntent(text) || servicePresentationIntent(text)
            || isExplicitWidgetCommand(text)) {
          const result = presentPulse('explicit_stack_pulse_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Stack Pulse.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Stack Pulse is disabled by the site configuration.'
              : 'Stack Pulse is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) {
          return null;
        }
        command.ids = remainingIds;
      }
      if (activityCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('activity')) {
        const remainingIds = command.ids.filter(id => id !== 'activity');
        if (activityPresentationIntent(text)) {
          const result = presentActivity('explicit_activity_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: assistantText('Opened Frost Activity.') };
            const message = result.error?.code === 'disabled_widget'
              ? assistantText('Frost Activity is disabled by the site configuration.')
              : assistantText('Frost Activity is unavailable.');
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (sectionMetricsCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('section-metrics')) {
        const remainingIds = command.ids.filter(id => id !== 'section-metrics');
        if (sectionMetricsPresentationIntent(text)) {
          const result = presentSectionMetrics('explicit_section_metrics_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Social.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'The Social widget is disabled by the site configuration.'
              : 'The Social widget is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (githubCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('github')) {
        const remainingIds = command.ids.filter(id => id !== 'github');
        if (githubPresentationIntent(text)) {
          const result = presentGithub('explicit_github_status_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened GitHub.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'GitHub is disabled by the site configuration.'
              : 'GitHub is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (agentNexusCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('agent-nexus')) {
        const remainingIds = command.ids.filter(id => id !== 'agent-nexus');
        if (agentCardPresentationIntent(text, 'nexus')) {
          const result = presentAgentNexus('explicit_agent_nexus_status_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Nexus Agent.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Nexus Agent is disabled by the site configuration.'
              : 'Nexus Agent is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (agentHubCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('agent-hub')) {
        const remainingIds = command.ids.filter(id => id !== 'agent-hub');
        if (agentCardPresentationIntent(text, 'hub')) {
          const result = presentAgentHub('explicit_agent_hub_status_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Hub Agent.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Hub Agent is disabled by the site configuration.'
              : 'Hub Agent is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (agentAtlasCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('agent-atlas')) {
        const remainingIds = command.ids.filter(id => id !== 'agent-atlas');
        if (agentCardPresentationIntent(text, 'atlas')) {
          const result = presentAgentAtlas('explicit_agent_atlas_status_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Atlas Agent.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Atlas Agent is disabled by the site configuration.'
              : 'Atlas Agent is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (agentSentinelCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('agent-sentinel')) {
        const remainingIds = command.ids.filter(id => id !== 'agent-sentinel');
        if (agentCardPresentationIntent(text, 'sentinel')) {
          const result = presentAgentSentinel('explicit_agent_sentinel_status_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Sentinel Agent.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Sentinel Agent is disabled by the site configuration.'
              : 'Sentinel Agent is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (agentForgeCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('agent-forge')) {
        const remainingIds = command.ids.filter(id => id !== 'agent-forge');
        if (agentCardPresentationIntent(text, 'forge')) {
          const result = presentAgentForge('explicit_agent_forge_status_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Forge Agent.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Forge Agent is disabled by the site configuration.'
              : 'Forge Agent is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (agentKeeperCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('agent-keeper')) {
        const remainingIds = command.ids.filter(id => id !== 'agent-keeper');
        if (agentCardPresentationIntent(text, 'keeper')) {
          const result = presentAgentKeeper('explicit_agent_keeper_status_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Keeper Agent.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Keeper Agent is disabled by the site configuration.'
              : 'Keeper Agent is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (agentCuratorCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('agent-curator')) {
        const remainingIds = command.ids.filter(id => id !== 'agent-curator');
        if (agentCardPresentationIntent(text, 'curator')) {
          const result = presentAgentCurator('explicit_agent_curator_status_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Curator Agent.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Curator Agent is disabled by the site configuration.'
              : 'Curator Agent is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (agentGridCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('agent-grid')) {
        const remainingIds = command.ids.filter(id => id !== 'agent-grid');
        if (agentCardPresentationIntent(text, 'grid')) {
          const result = presentAgentGrid('explicit_agent_grid_status_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Grid Agent.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Grid Agent is disabled by the site configuration.'
              : 'Grid Agent is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (agentHearthCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('agent-hearth')) {
        const remainingIds = command.ids.filter(id => id !== 'agent-hearth');
        if (agentCardPresentationIntent(text, 'hearth')) {
          const result = presentAgentHearth('explicit_agent_hearth_status_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Hearth Agent.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Hearth Agent is disabled by the site configuration.'
              : 'Hearth Agent is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (agentAureusCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('agent-aureus')) {
        const remainingIds = command.ids.filter(id => id !== 'agent-aureus');
        if (agentCardPresentationIntent(text, 'aureus')) {
          const result = presentAgentAureus('explicit_agent_aureus_status_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Aureus Agent.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Aureus Agent is disabled by the site configuration.'
              : 'Aureus Agent is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (agentPulseCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('agent-pulse')) {
        const remainingIds = command.ids.filter(id => id !== 'agent-pulse');
        if (agentCardPresentationIntent(text, 'pulse')) {
          const result = presentAgentPulse('explicit_agent_pulse_status_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Pulse Agent.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Pulse Agent is disabled by the site configuration.'
              : 'Pulse Agent is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      if (agentEnvoyCoordinatorEnabled
          && ['open', 'expand'].includes(command.action)
          && command.ids.includes('agent-envoy')) {
        const remainingIds = command.ids.filter(id => id !== 'agent-envoy');
        if (agentCardPresentationIntent(text, 'envoy')) {
          const result = presentAgentEnvoy('explicit_agent_envoy_status_request');
          if (!remainingIds.length) {
            if (result.ok) return { handled: true, message: 'Opened Envoy Agent.' };
            const message = result.error?.code === 'disabled_widget'
              ? 'Envoy Agent is disabled by the site configuration.'
              : 'Envoy Agent is unavailable.';
            return { handled: true, message };
          }
        } else if (!remainingIds.length) return null;
        command.ids = remainingIds;
      }
      return applyTargetedWidgetCommand(command, text);
    };
    window.SNFXHandleWidgetCommand = handleWidgetCommand;
    window.addEventListener('frost:widget-context', event => {
      if (modes.mode !== 'command-center' || event.detail?.presentationOnly) return;
      if (calendarPresentationIntent(event.detail?.text)) {
        applyTargetedWidgetCommand({ action: 'open', ids: ['calendar'] }, event.detail.text);
      }
      const calendarCommand = calendarWidget.voice(event.detail?.text);
      if (calendarCommand?.handled) {
        event.detail.result = calendarCommand;
        if (event.cancelable) event.preventDefault();
        return;
      }
      if (navigatorPresentationIntent(event.detail?.text)) {
        applyTargetedWidgetCommand({ action: 'open', ids: ['navigator'] }, event.detail.text);
        navigatorWidget.setDisplay('expanded');
      }
      const commandResult = handleWidgetCommand(event.detail?.text);
      if (commandResult?.handled) {
        if (event.detail && typeof event.detail === 'object') event.detail.result = commandResult;
        if (event.cancelable) event.preventDefault();
        return;
      }
      const clockIntent = clockCoordinatorEnabled && clockPresentationIntent(event.detail?.text);
      if (clockIntent) presentClock('current_time_requested');
      const weatherIntent = weatherCoordinatorEnabled && weatherPresentationIntent(event.detail?.text);
      if (weatherIntent) presentWeather('current_weather_requested');
      const homeAssistantIntent = homeAssistantCoordinatorEnabled
        && homeAssistantPresentationIntent(event.detail?.text);
      if (homeAssistantIntent) presentHomeAssistant('home_request');
      const browserTasksIntent = browserTasksCoordinatorEnabled
        && browserTasksPresentationIntent(event.detail?.text);
      if (browserTasksIntent) presentBrowserTasks('browser_tasks_status_request');
      const requestFlowIntent = aiRequestFlowCoordinatorEnabled
        && requestFlowPresentationIntent(event.detail?.text);
      if (requestFlowIntent) presentRequestFlow('request_flow_status_request');
      const systemSecurityIntent = systemSecurityCoordinatorEnabled
        && systemSecurityPresentationIntent(event.detail?.text);
      if (systemSecurityIntent) presentSystemSecurity('system_security_status_request');
      const routingFlowIntent = routingFlowCoordinatorEnabled
        && routingFlowPresentationIntent(event.detail?.text);
      if (routingFlowIntent) presentRoutingFlow('routing_flow_status_request');
      const agentTasksIntent = agentTasksCoordinatorEnabled
        && agentTasksPresentationIntent(event.detail?.text);
      if (agentTasksIntent) presentAgentTasks('agent_tasks_status_request');
      const curatorGalaxyIntent = curatorGalaxyCoordinatorEnabled
        && curatorGalaxyPresentationIntent(event.detail?.text);
      if (curatorGalaxyIntent) presentCuratorGalaxy('curator_galaxy_view_request');
      const infrastructureIntent = infrastructureCoordinatorEnabled
        && infrastructurePresentationIntent(event.detail?.text);
      if (infrastructureIntent) presentInfrastructure('infrastructure_status_request');
      const serviceIntent = serviceCoordinatorEnabled
        && servicePresentationIntent(event.detail?.text);
      if (serviceIntent) presentService('service_status_request');
      const siteIntent = siteCoordinatorEnabled
        && sitePresentationIntent(event.detail?.text);
      if (siteIntent) presentSite('site_status_request');
      const pulseIntent = pulseCoordinatorEnabled
        && pulsePresentationIntent(event.detail?.text);
      if (pulseIntent) presentPulse('stack_pulse_status_request');
      const activityIntent = activityCoordinatorEnabled
        && activityPresentationIntent(event.detail?.text);
      if (activityIntent) presentActivity('activity_history_request');
      const sectionMetricsIntent = sectionMetricsCoordinatorEnabled
        && sectionMetricsPresentationIntent(event.detail?.text);
      if (sectionMetricsIntent) presentSectionMetrics('section_metrics_status_request');
      const githubIntent = githubCoordinatorEnabled
        && githubPresentationIntent(event.detail?.text);
      if (githubIntent) presentGithub('github_status_request');
      const agentNexusIntent = agentNexusCoordinatorEnabled
        && agentCardPresentationIntent(event.detail?.text, 'nexus');
      if (agentNexusIntent) presentAgentNexus('agent_nexus_status_request');
      const agentHubIntent = agentHubCoordinatorEnabled
        && agentCardPresentationIntent(event.detail?.text, 'hub');
      if (agentHubIntent) presentAgentHub('agent_hub_status_request');
      const agentAtlasIntent = agentAtlasCoordinatorEnabled
        && agentCardPresentationIntent(event.detail?.text, 'atlas');
      if (agentAtlasIntent) presentAgentAtlas('agent_atlas_status_request');
      const agentSentinelIntent = agentSentinelCoordinatorEnabled
        && agentCardPresentationIntent(event.detail?.text, 'sentinel');
      if (agentSentinelIntent) presentAgentSentinel('agent_sentinel_status_request');
      const agentForgeIntent = agentForgeCoordinatorEnabled
        && agentCardPresentationIntent(event.detail?.text, 'forge');
      if (agentForgeIntent) presentAgentForge('agent_forge_status_request');
      const agentKeeperIntent = agentKeeperCoordinatorEnabled
        && agentCardPresentationIntent(event.detail?.text, 'keeper');
      if (agentKeeperIntent) presentAgentKeeper('agent_keeper_status_request');
      const agentCuratorIntent = agentCuratorCoordinatorEnabled
        && agentCardPresentationIntent(event.detail?.text, 'curator');
      if (agentCuratorIntent) presentAgentCurator('agent_curator_status_request');
      const agentGridIntent = agentGridCoordinatorEnabled
        && agentCardPresentationIntent(event.detail?.text, 'grid');
      if (agentGridIntent) presentAgentGrid('agent_grid_status_request');
      const agentHearthIntent = agentHearthCoordinatorEnabled
        && agentCardPresentationIntent(event.detail?.text, 'hearth');
      if (agentHearthIntent) presentAgentHearth('agent_hearth_status_request');
      const agentAureusIntent = agentAureusCoordinatorEnabled
        && agentCardPresentationIntent(event.detail?.text, 'aureus');
      if (agentAureusIntent) presentAgentAureus('agent_aureus_status_request');
      const agentPulseIntent = agentPulseCoordinatorEnabled
        && agentCardPresentationIntent(event.detail?.text, 'pulse');
      if (agentPulseIntent) presentAgentPulse('agent_pulse_status_request');
      const agentEnvoyIntent = agentEnvoyCoordinatorEnabled
        && agentCardPresentationIntent(event.detail?.text, 'envoy');
      if (agentEnvoyIntent) presentAgentEnvoy('agent_envoy_status_request');
      shadowPresentation(event.detail?.text);
      const revealed = revealContextWidgets(
        contextualWidgetIds(event.detail?.text)
          .filter(id => (!clockCoordinatorEnabled || id !== 'clock')
            && (!weatherCoordinatorEnabled || id !== 'weather')
            && (!homeAssistantCoordinatorEnabled || id !== 'home-assistant')
            && (!browserTasksCoordinatorEnabled || id !== 'browser-tasks')
            && (!aiRequestFlowCoordinatorEnabled || id !== 'request-flow')
            && (!systemSecurityCoordinatorEnabled || id !== 'system-security')
            && (!routingFlowCoordinatorEnabled || id !== 'routing-flow')
            && (!agentTasksCoordinatorEnabled || id !== 'agent-tasks')
            && (!curatorGalaxyCoordinatorEnabled || id !== 'curator-galaxy')
            && (!infrastructureCoordinatorEnabled || id !== 'infrastructure')
            && (!serviceCoordinatorEnabled || id !== 'service')
            && (!siteCoordinatorEnabled || id !== 'site')
            && (!pulseCoordinatorEnabled || id !== 'pulse')
            && (!activityCoordinatorEnabled || id !== 'activity')
            && (!sectionMetricsCoordinatorEnabled || id !== 'section-metrics')
            && (!githubCoordinatorEnabled || id !== 'github')
            && (!agentNexusCoordinatorEnabled || id !== 'agent-nexus')
            && (!agentHubCoordinatorEnabled || id !== 'agent-hub')
            && (!agentAtlasCoordinatorEnabled || id !== 'agent-atlas')
            && (!agentSentinelCoordinatorEnabled || id !== 'agent-sentinel')
            && (!agentForgeCoordinatorEnabled || id !== 'agent-forge')
            && (!agentKeeperCoordinatorEnabled || id !== 'agent-keeper')
            && (!agentCuratorCoordinatorEnabled || id !== 'agent-curator')
            && (!agentGridCoordinatorEnabled || id !== 'agent-grid')
            && (!agentHearthCoordinatorEnabled || id !== 'agent-hearth')
            && (!agentAureusCoordinatorEnabled || id !== 'agent-aureus')
            && (!agentPulseCoordinatorEnabled || id !== 'agent-pulse')
            && (!agentEnvoyCoordinatorEnabled || id !== 'agent-envoy'))
      );
      if (!revealed.length) return;
      persistWidgetLayout();
      contextNotice.textContent = 'Showing ' + revealed.map(panel => panel.getAttribute('aria-label')).join(', ') + ' alongside the chat.';
      if (!usesChatFirstMobileLayout()) {
        revealed[0].scrollIntoView({ block: 'nearest', inline: 'nearest',
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      }
      if (event.cancelable && isExplicitWidgetRequest(event.detail?.text)) event.preventDefault();
    });
    window.addEventListener('frost:request-path', () => {
      if (nativeActivityEnabled) return;
      if (!widgetPreferencesReady || modes.mode !== 'command-center') return;
      if (aiRequestFlowCoordinatorEnabled) {
        presentRequestFlow('request_path_updated', 'request-path');
        return;
      }
      const panel = widgetRegistry.get('request-flow');
      if (!panel || !enabledWidgetIds.has('request-flow') || panel.dataset.widgetReady === 'false') return;
      savedWidgetLayout['request-flow'] = {
        ...(savedWidgetLayout['request-flow'] || {}),
        removed: false,
      };
      setWidgetMinimized(panel, false);
      placeWidget(panel);
      clearTimeout(contextTimers.get('request-flow'));
      panel.classList.add('is-context-widget');
      contextTimers.set('request-flow',
        setTimeout(() => panel.classList.remove('is-context-widget'), 4000));
      persistWidgetLayout();
      if (!usesChatFirstMobileLayout()) {
        panel.scrollIntoView({
          block: 'nearest',
          inline: 'nearest',
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        });
      }
    });

    const catalogBackdrop = document.createElement('div');
    catalogBackdrop.className = 'frost-cc-catalog-backdrop';
    catalogBackdrop.hidden = true;
    const catalogDialog = document.createElement('dialog');
    catalogDialog.className = 'frost-cc-catalog frost-dialog';
    catalogDialog.setAttribute('role', 'dialog');
    catalogDialog.setAttribute('aria-modal', 'true');
    catalogDialog.setAttribute('aria-labelledby', 'frost-widget-catalog-title');
    const catalogHead = document.createElement('div');
    catalogHead.className = 'frost-cc-catalog-head frost-dialog-heading';
    const catalogTitle = document.createElement('h2');
    catalogTitle.id = 'frost-widget-catalog-title';
    catalogTitle.textContent = 'Widget catalogue';
    const catalogClose = document.createElement('button');
    catalogClose.type = 'button';
    catalogClose.className = 'frost-cc-catalog-close';
    catalogClose.setAttribute('aria-label', 'Close widget catalogue');
    catalogClose.textContent = '×';
    const catalogList = document.createElement('div');
    catalogList.className = 'frost-cc-catalog-list';
    catalogList.id = 'frost-widget-catalog-list';
    const catalogSearchLabel = document.createElement('label');
    catalogSearchLabel.className = 'frost-cc-catalog-search';
    catalogSearchLabel.textContent = 'Search widgets';
    const catalogSearch = document.createElement('input');
    catalogSearch.type = 'search';
    catalogSearch.placeholder = 'Name, description or category';
    catalogSearch.setAttribute('aria-controls', catalogList.id);
    catalogSearchLabel.appendChild(catalogSearch);
    const catalogStatus = document.createElement('p');
    catalogStatus.className = 'frost-cc-empty-state';
    catalogStatus.setAttribute('role', 'status');
    const catalogHelp = document.createElement('p');
    catalogHelp.className = 'frost-cc-empty-state';
    catalogHelp.textContent = 'Add a widget, then drag its six-dot heading grip or use the arrow keys to move it. Expand docked widgets across the available rail width; floating widgets remain freely resizable.';
    const columnStatus = document.createElement('p');
    columnStatus.className = 'frost-cc-empty-state';
    columnStatus.setAttribute('role', 'status');
    const columnPreferences = { left: 6, right: 6 };
    for (const side of ['left', 'right']) surface.style.setProperty(`--frost-cc-${side}-max`, '6');
    weatherPanel.dataset.widgetReady = 'false';
    actPanel.dataset.widgetReady = 'false';
    registerWidget(clockPanel, 'clock', 'left');
    registerWidget(themeSelectorWidget.element, 'theme-selector', 'right');
    registerWidget(weatherPanel, 'weather', 'left');
    registerWidget(pulsePanel, 'pulse', 'left');
    registerWidget(actPanel, 'activity', 'right');
    registerWidget(infrastructurePanel, 'infrastructure', 'left');
    registerWidget(githubPanel, 'github', 'left');
    registerWidget(homeAssistantPanel, 'home-assistant', 'left');
    homeAutomationDomains.forEach(widget => registerWidget(widget.element, widget.kind === 'car' ? 'audi' : widget.kind, 'left'));
    registerWidget(sectionMetricsPanel, 'section-metrics', 'right');
    registerWidget(browserTasksPanel, 'browser-tasks', 'right');
    registerWidget(markdownWorkspaceWidget.element, 'markdown-workspace', 'right');
    registerWidget(mediaWidgets[0].element, 'spotify', 'right');
    registerWidget(microsoftTodoWidget.element, 'microsoft-todo', 'right');
    registerWidget(calendarWidget.element, 'calendar', 'right');
    registerWidget(unifiCameraWidget.element, 'unifi-cameras', 'right');
    registerWidget(navigatorWidget.element, 'navigator', 'right');
    registerWidget(callsWidget.element, 'calls', 'right');
    registerWidget(agentTasksPanel, 'agent-tasks', 'right');
    registerWidget(securityPanel, 'system-security', 'right');
    widgetManager.reconcile();
    const homeAutomationWidgets = [
      { id: 'home-assistant', kind: 'home', widget: homeAssistantWidget, sections: () => homeAssistantWidget.sections() },
      { id: 'system-security', kind: 'security', widget: homeSecurityWidget },
      { id: 'unifi-cameras', kind: 'cameras', widget: unifiCameraWidget, fields: () => [
        { key: 'cameraItems', label: 'Selected cameras and order', type: 'items', options: unifiCameraWidget.cameraChoices() },
        { key: 'privacyPresentation', label: 'Viewing privacy explanation', type: 'select', options: [
          { value: 'full', label: 'Full explanation' }, { value: 'compact', label: 'Compact explanation' },
        ] },
      ] },
      ...homeAutomationDomains.map(widget => ({
        id: widget.kind === 'car' ? 'audi' : widget.kind, kind: widget.kind, widget,
        sections: widget.sections, fields: widget.fields,
      })),
    ];
    for (const entry of homeAutomationWidgets) {
      attachHomeAutomationEditor({
        element: entry.widget.element, kind: entry.kind, sections: entry.sections, fields: entry.fields,
        getConfig: () => ({ ...entry.widget.config?.(), ...savedWidgetLayout[entry.id]?.homeAutomation,
          visible: savedWidgetLayout[entry.id]?.removed !== true }),
        onSave: config => {
          if (!widgetPreferencesReady || !enabledWidgetIds.has(entry.id)) throw new Error('Load your account settings and enable this widget before editing.');
          config = entry.widget.normalize?.(config) || config;
          savedWidgetLayout[entry.id] = { ...savedWidgetLayout[entry.id], homeAutomation: config, removed: !config.visible };
          pendingHomeAutomationPreferences.add(entry.id);
          entry.widget.configure(config);
          if (!config.visible) entry.widget.element.remove();
          persistWidgetLayout();
          widgetManager.reconcile();
        },
        onPreview: entry.widget.preview,
      });
    }
    let catalogLoaded = false;
    let catalogError = '';
    let catalogInertElements = [];
    const catalogSettings = document.createElement('a');
    catalogSettings.className = 'frost-cc-widget-link frost-cc-catalog-settings';
    catalogSettings.href = '/admin#widgets';
    catalogSettings.title = 'Open Admin widget settings';
    catalogSettings.append(widgetIcon('edit'), document.createTextNode('Widget settings'));
    catalogHead.append(catalogTitle, catalogClose, catalogSettings, catalogSearchLabel);
    const catalogBody = document.createElement('div');
    catalogBody.className = 'frost-dialog-body';
    catalogBody.append(catalogHelp, columnStatus, catalogStatus, catalogList);
    catalogDialog.append(catalogHead, catalogBody);
    catalogBackdrop.appendChild(catalogDialog);
    surface.appendChild(catalogBackdrop);

    function widgetPreview(panel) {
      const preview = document.createElement('div');
      preview.className = 'frost-cc-catalog-preview';
      preview.setAttribute('aria-hidden', 'true');
      preview.inert = true;
      const content = panel.cloneNode(true);
      content.classList.remove('frost-cc-widget', 'is-minimized', 'is-dragging', 'is-context-widget');
      content.classList.add('frost-cc-preview-content');
      content.removeAttribute('style');
      content.removeAttribute('data-widget-id');
      content.querySelectorAll('.frost-cc-widget-controls, [data-widget-action="resize"], iframe, video, audio, script').forEach(node => node.remove());
      for (const node of [content, ...content.querySelectorAll('*')]) {
        node.removeAttribute('id');
        node.removeAttribute('for');
        node.removeAttribute('autofocus');
        node.removeAttribute('aria-labelledby');
        node.removeAttribute('aria-describedby');
        node.removeAttribute('aria-controls');
        node.removeAttribute('name');
        node.removeAttribute('draggable');
      }
      content.querySelectorAll('button, input, select, textarea').forEach(node => { node.disabled = true; });
      content.querySelectorAll('canvas, img').forEach(node => {
        const illustration = document.createElement('div');
        illustration.className = 'frost-cc-preview-scene';
        node.replaceWith(illustration);
      });
      const label = document.createElement('span');
      label.className = 'frost-cc-preview-label';
      label.textContent = 'Layout preview';
      preview.append(content, label);
      return preview;
    }

    function renderCatalog() {
      const focusedId = document.activeElement?.dataset.catalogWidget;
      catalogList.replaceChildren();
      catalogStatus.textContent = catalogError || (!catalogLoaded ? 'Loading widget catalogue…' : '');
      const available = catalog.filter(item => enabledWidgetIds && (enabledWidgetIds.has(item.id) || item.id === 'theme-selector')
        && activityWidgetId(item.id, nativeActivityEnabled) === item.id)
        .filter(item => widgetRegistry.has(item.id));
      const terms = catalogSearch.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const matches = available.filter(item => {
        const text = [item.title, item.id, item.description, item.category].filter(Boolean).join(' ').toLowerCase();
        return terms.every(term => text.includes(term));
      });
      if (catalogLoaded && !catalogError && terms.length) {
        catalogStatus.textContent = `${matches.length} of ${available.length} widgets match.`;
      }
      if (!matches.length) {
        const empty = document.createElement('p');
        empty.className = 'frost-cc-empty-state';
        empty.textContent = !available.length
          ? catalogLoaded && !catalogError ? 'No widgets are available in this view.' : ''
          : 'No widgets match your search. Clear the search to show all widgets.';
        catalogList.appendChild(empty);
        if (focusedId) catalogClose.focus();
        return;
      }
      const categories = new Map();
      for (const item of matches) {
        const category = item.category || 'Other';
        if (!categories.has(category)) categories.set(category, []);
        categories.get(category).push(item);
      }
      for (const [category, items] of categories.entries()) {
        const group = document.createElement('section');
        group.className = 'frost-cc-catalog-group';
        const heading = document.createElement('h3');
        heading.textContent = category;
        group.appendChild(heading);
        for (const item of items) {
          const panel = widgetRegistry.get(item.id);
          if (!panel) continue;
          const card = document.createElement('div');
          card.className = 'frost-cc-catalog-item';
          const copy = document.createElement('div');
          const title = document.createElement('strong');
          title.textContent = item.title || item.id;
          const description = document.createElement('p');
          description.textContent = item.description || '';
          copy.append(title, description);
          if (!enabledWidgetIds.has(item.id)) {
            description.textContent = 'Disabled in site settings. Enable Theme & Visuals in Widget settings.';
            const settings = document.createElement('a');
            settings.href = '/admin#widgets';
            settings.textContent = 'Widget settings';
            card.append(widgetPreview(panel), copy, settings);
            group.appendChild(card);
            continue;
          }
          const button = document.createElement('button');
          button.type = 'button';
          const attached = widgetConnected(panel);
          button.dataset.catalogWidget = item.id;
          button.dataset.catalogAction = 'add';
          button.textContent = attached ? 'Added' : 'Add';
          if (!attached && panel.dataset.widgetReady === 'false') button.textContent = 'Awaiting data';
          button.setAttribute('aria-label', `${button.textContent} ${item.title || item.id}`);
          button.disabled = !widgetPreferencesReady || attached
            || (!attached && panel.dataset.widgetReady === 'false');
          card.append(widgetPreview(panel), copy, button);
          group.appendChild(card);
        }
        catalogList.appendChild(group);
      }
      if (focusedId) {
        const replacement = Array.from(catalogList.querySelectorAll('[data-catalog-widget]'))
          .find(button => button.dataset.catalogWidget === focusedId && !button.disabled);
        (replacement || catalogClose).focus();
      }
    }

    function closeCatalog(restoreFocus = true) {
      if (catalogDialog.open) catalogDialog.close();
      catalogBackdrop.hidden = true;
      for (const element of catalogInertElements) element.inert = false;
      catalogInertElements = [];
      catalogButton.setAttribute('aria-expanded', 'false');
      if (restoreFocus) catalogButton.focus();
    }

    function openCatalog() {
      renderCatalog();
      catalogBackdrop.hidden = false;
      if (!catalogDialog.open) catalogDialog.showModal();
      catalogInertElements = [...surface.children, ...document.body.children]
        .filter(element => element !== surface && element !== catalogBackdrop && !element.inert);
      for (const element of catalogInertElements) element.inert = true;
      catalogButton.setAttribute('aria-expanded', 'true');
      catalogSearch.focus();
      catalogSearch.select();
      refreshWidgetCatalog();
    }

    catalogSearch.addEventListener('input', () => {
      renderCatalog();
      catalogBody.scrollTop = 0;
    });
    catalogButton.addEventListener('click', openCatalog);
    catalogClose.addEventListener('click', closeCatalog);
    catalogDialog.addEventListener('cancel', event => { event.preventDefault(); closeCatalog(); });
    catalogDialog.addEventListener('click', (event) => {
      if (isFrostDialogBackdropClick(catalogDialog, event)) closeCatalog();
    });
    catalogDialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeCatalog();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(catalogDialog.querySelectorAll(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])'
      )).filter(element => !element.hidden && !element.closest('[hidden]'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
    catalogList.addEventListener('click', (event) => {
      if (!widgetPreferencesReady) return;
      const button = event.target.closest('[data-catalog-widget]');
      if (!button) return;
      const id = button.dataset.catalogWidget;
      const panel = widgetRegistry.get(id);
      if (!panel || button.disabled || widgetConnected(panel)) return;
      savedWidgetLayout[id] = { ...(savedWidgetLayout[id] || {}), removed: false };
      placeWidget(panel);
      persistWidgetLayout();
      refreshWidgetColumns();
      renderCatalog();
    });

    async function refreshWidgetCatalog() {
      try {
        await activityConfig;
        const response = await fetch('/api/frost/widgets', { cache: 'no-store' });
        if (!response.ok) throw new Error(`widget catalog HTTP ${response.status}`);
        const data = await response.json();
        if (!Array.isArray(data.catalog) || !Array.isArray(data.enabled)) {
          throw new Error('Invalid widget catalogue response');
        }
        catalog = Array.isArray(data.catalog) ? data.catalog : [];
        enabledWidgetIds = new Set(Array.isArray(data.enabled) ? data.enabled : []);
        if (data.modules) window.dispatchEvent(new CustomEvent('snfx:product-modules', { detail: data.modules }));
        if (nativeActivityEnabled) {
          if (data.enabled.some(id => activityWidgetId(id, true) === 'agent-tasks')) {
            enabledWidgetIds.add('agent-tasks');
          }
          catalog = catalog.map(item => item.id === 'agent-tasks'
            ? { ...item, title: 'Activity',
              description: 'Native work, pending approvals and outcomes, with input and speech updates.' }
            : item);
          savedWidgetLayout = activityWidgetLayout(savedWidgetLayout, true);
          configureActivityView();
        }
        presentationCoordinator.configure({
          shadowEnabled: data.presentation?.shadowEnabled === true,
          activeWidgetIds: new Set([
            ...(data.presentation?.clockEnabled === true ? ['clock'] : []),
            ...(data.presentation?.weatherEnabled === true ? ['weather'] : []),
            ...(data.presentation?.homeAssistantEnabled === true ? ['home-assistant'] : []),
            ...(data.presentation?.browserTasksEnabled === true ? ['browser-tasks'] : []),
            ...(data.presentation?.aiRequestFlowEnabled === true ? ['request-flow'] : []),
            ...(data.presentation?.systemSecurityEnabled === true ? ['system-security'] : []),
            ...(data.presentation?.routingFlowEnabled === true ? ['routing-flow'] : []),
            ...(data.presentation?.agentTasksEnabled === true ? ['agent-tasks'] : []),
            ...(nativeActivityEnabled && (data.presentation?.activityEnabled === true
              || data.presentation?.aiRequestFlowEnabled === true) ? ['agent-tasks'] : []),
            ...(data.presentation?.curatorGalaxyEnabled === true ? ['curator-galaxy'] : []),
            ...(data.presentation?.infrastructureEnabled === true ? ['infrastructure'] : []),
            ...([data.presentation?.serviceEnabled, data.presentation?.siteEnabled,
              data.presentation?.pulseEnabled].includes(true) ? ['pulse'] : []),
            ...(data.presentation?.activityEnabled === true ? ['activity'] : []),
            ...(data.presentation?.sectionMetricsEnabled === true ? ['section-metrics'] : []),
            ...(data.presentation?.githubEnabled === true ? ['github'] : []),
            ...(data.presentation?.agentNexusEnabled === true ? ['agent-nexus'] : []),
            ...(data.presentation?.agentHubEnabled === true ? ['agent-hub'] : []),
            ...(data.presentation?.agentAtlasEnabled === true ? ['agent-atlas'] : []),
            ...(data.presentation?.agentSentinelEnabled === true ? ['agent-sentinel'] : []),
            ...(data.presentation?.agentForgeEnabled === true ? ['agent-forge'] : []),
            ...(data.presentation?.agentKeeperEnabled === true ? ['agent-keeper'] : []),
            ...(data.presentation?.agentCuratorEnabled === true ? ['agent-curator'] : []),
            ...(data.presentation?.agentGridEnabled === true ? ['agent-grid'] : []),
            ...(data.presentation?.agentHearthEnabled === true ? ['agent-hearth'] : []),
            ...(data.presentation?.agentAureusEnabled === true ? ['agent-aureus'] : []),
            ...(data.presentation?.agentPulseEnabled === true ? ['agent-pulse'] : []),
            ...(data.presentation?.agentEnvoyEnabled === true ? ['agent-envoy'] : []),
          ]),
          presenter: presentWidgetAction,
          policy: {
            knownWidgetIds: new Set(catalog.map(item => item.id)),
            enabledWidgetIds,
            authorizedWidgetIds: enabledWidgetIds,
          },
        });
        window.dispatchEvent(new CustomEvent('frost:lifecycle-config', {
          detail: {
            agentFabric: data.lifecycleProjection?.agentFabricEnabled === true,
            browserWorker: data.lifecycleProjection?.browserWorkerEnabled === true,
            homeAssistant: data.lifecycleProjection?.homeAssistantEnabled === true,
          },
        }));
        clockCoordinatorEnabled = data.presentation?.clockEnabled === true;
        weatherCoordinatorEnabled = data.presentation?.weatherEnabled === true;
        homeAssistantCoordinatorEnabled = data.presentation?.homeAssistantEnabled === true;
        browserTasksCoordinatorEnabled = data.presentation?.browserTasksEnabled === true;
        aiRequestFlowCoordinatorEnabled = data.presentation?.aiRequestFlowEnabled === true;
        systemSecurityCoordinatorEnabled = data.presentation?.systemSecurityEnabled === true;
        routingFlowCoordinatorEnabled = data.presentation?.routingFlowEnabled === true;
        agentTasksCoordinatorEnabled = data.presentation?.agentTasksEnabled === true;
        curatorGalaxyCoordinatorEnabled = data.presentation?.curatorGalaxyEnabled === true;
        infrastructureCoordinatorEnabled = data.presentation?.infrastructureEnabled === true;
        serviceCoordinatorEnabled = data.presentation?.serviceEnabled === true;
        siteCoordinatorEnabled = data.presentation?.siteEnabled === true;
        pulseCoordinatorEnabled = data.presentation?.pulseEnabled === true
          || serviceCoordinatorEnabled || siteCoordinatorEnabled;
        activityCoordinatorEnabled = data.presentation?.activityEnabled === true;
        sectionMetricsCoordinatorEnabled = data.presentation?.sectionMetricsEnabled === true;
        githubCoordinatorEnabled = data.presentation?.githubEnabled === true;
        agentNexusCoordinatorEnabled = data.presentation?.agentNexusEnabled === true;
        agentHubCoordinatorEnabled = data.presentation?.agentHubEnabled === true;
        agentAtlasCoordinatorEnabled = data.presentation?.agentAtlasEnabled === true;
        agentSentinelCoordinatorEnabled = data.presentation?.agentSentinelEnabled === true;
        agentForgeCoordinatorEnabled = data.presentation?.agentForgeEnabled === true;
        agentKeeperCoordinatorEnabled = data.presentation?.agentKeeperEnabled === true;
        agentCuratorCoordinatorEnabled = data.presentation?.agentCuratorEnabled === true;
        agentGridCoordinatorEnabled = data.presentation?.agentGridEnabled === true;
        agentHearthCoordinatorEnabled = data.presentation?.agentHearthEnabled === true;
        agentAureusCoordinatorEnabled = data.presentation?.agentAureusEnabled === true;
        agentPulseCoordinatorEnabled = data.presentation?.agentPulseEnabled === true;
        agentEnvoyCoordinatorEnabled = data.presentation?.agentEnvoyEnabled === true;
        catalogLoaded = true;
        catalogError = '';
        for (const item of catalog) {
          agentWidgets.add(item);
          if (item.id !== 'audi') visualWidgets.add(item);
          const panel = widgetRegistry.get(item.id);
          if (!panel) continue;
          if (item.defaultRail === 'left' || item.defaultRail === 'right') {
            panel.dataset.defaultRail = item.defaultRail;
            if (!savedWidgetLayout[item.id] && enabledWidgetIds.has(item.id)) {
              placeWidget(panel, item.defaultRail);
            }
          }
        }
        widgetManager.reconcile();
        agentWidgets.refresh();
      } catch (error) {
        // Keep the last known catalogue/layout. A failed policy read must not
        // reinterpret every locally arranged widget as disabled.
        catalogError = 'Unable to refresh the widget catalogue. Close and reopen it to retry.';
      }
      if (!catalogBackdrop.hidden) renderCatalog();
    }

    async function refreshWidgetData() {
      const token = restoreGeneration;
      try {
        await refreshWidgetCatalog();
        const response = await fetch('/api/frost/widgets/data', { cache: 'no-store' });
        if (!response.ok) throw new Error(`widget data HTTP ${response.status}`);
        const data = await response.json();
        if (token !== restoreGeneration) return;
        renderWidgetData(data);
      } catch (error) {
        if (token === restoreGeneration) renderWidgetData({});
      }
      if (!catalogBackdrop.hidden) renderCatalog();
    }

    function handleWidgetControl(event) {
      if (!widgetPreferencesReady) return;
      const button = event.target.closest('.frost-cc-widget-control');
      if (!button) return;
      const panel = button.closest('.frost-cc-widget');
      if (!panel) return;
      if (button.dataset.widgetAction === 'detach') {
        const id = panel.dataset.widgetId;
        const saved = { ...savedWidgetLayout[id], rail: widgetRail(panel),
          column: Number(panel.dataset.widgetColumn ?? 0) };
        if (floatingWidgets.contains(panel)) {
          delete saved.floating;
          floatingWidgets.release(panel);
        } else {
          floatingWidgets.attach(panel);
          saved.floating = floatingWidgets.geometry(panel);
        }
        savedWidgetLayout[id] = saved;
        placeWidget(panel);
        persistWidgetLayout();
        button.focus({ preventScroll: true });
        return;
      }
      if (button.dataset.widgetAction === 'remove') {
        removeWidget(panel);
        contextNotice.textContent = `${panel.getAttribute('aria-label')} removed. Add it again from Widgets.`;
        catalogButton.focus({ preventScroll: true });
        return;
      }
      if (button.dataset.widgetAction === 'resize') return;
      if (button.dataset.widgetAction === 'clear-history') return;
      setWidgetMinimized(panel, !panel.classList.contains('is-minimized'));
      persistWidgetLayout();
    }
    surface.addEventListener('click', handleWidgetControl);
    floatingWidgets.host.addEventListener('click', handleWidgetControl);
    createDockedResize({
      surface, enabled: () => widgetPreferencesReady, persist: persistWidgetLayout,
      geometry(panel) {
        const rail = panel.closest('.frost-cc-rail');
        const columns = visibleWidgetColumnCount(rail === railLeft ? 'left' : 'right');
        const scale = panel.getBoundingClientRect().width / panel.offsetWidth;
        const style = getComputedStyle(rail);
        const gap = parseFloat(style.columnGap);
        const width = rail.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const saved = { ...savedWidgetLayout[panel.dataset.widgetId] };
        return { columns, scale, gap, columnWidth: (width + gap) / columns,
          width: panel.offsetWidth, height: panel.offsetHeight,
          span: saved.span === 'full' ? columns : saved.span || 1, saved };
      },
      resize(panel, size) {
        savedWidgetLayout[panel.dataset.widgetId] = { ...savedWidgetLayout[panel.dataset.widgetId], ...size };
        if (size.height === undefined) delete savedWidgetLayout[panel.dataset.widgetId].height;
        if (size.span === undefined) delete savedWidgetLayout[panel.dataset.widgetId].span;
        refreshWidgetColumns();
      },
    });

    let draggedWidget = null;
    let pointerDrag = null;

    function clearWidgetDrop() {
      for (const element of surface.querySelectorAll('.is-drop-target, .is-drop-before, .is-drop-after')) {
        element.classList.remove('is-drop-target', 'is-drop-before', 'is-drop-after');
      }
    }

    function widgetDropTarget(event) {
      let rail = event.target.closest('.frost-cc-rail');
      if (!rail && surface.contains(event.target)) {
        const bounds = surface.getBoundingClientRect();
        rail = event.clientX < bounds.left + bounds.width / 2 ? railLeft : railRight;
      }
      if (!rail) return null;
      const columns = widgetColumns(rail).filter(column => !column.hidden);
      let column;
      if (rail.classList.contains('is-spanning')) {
        const bounds = rail.getBoundingClientRect();
        const style = getComputedStyle(rail);
        const left = parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
        const width = rail.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const gap = parseFloat(style.columnGap);
        const index = Math.floor((event.clientX - bounds.left - left) / ((width + gap) / columns.length));
        const savedSpan = draggedWidget && savedWidgetLayout[draggedWidget.dataset.widgetId]?.span;
        const span = draggedWidget && !draggedWidget.classList.contains('is-minimized')
          ? savedSpan === 'full' ? columns.length : Math.min(savedSpan || 1, columns.length) : 1;
        column = columns[Math.max(0, Math.min(columns.length - span, index))];
      } else column = event.target.closest('.frost-cc-widget-column') || columns.reduce((nearest, candidate) => {
        const distance = element => {
          const bounds = element.getBoundingClientRect();
          return Math.abs(event.clientX - bounds.left - bounds.width / 2);
        };
        return distance(candidate) < distance(nearest) ? candidate : nearest;
      });
      const before = Array.from(column.children).find(panel => {
        if (panel === draggedWidget) return false;
        const bounds = panel.getBoundingClientRect();
        return event.clientY < bounds.top + bounds.height / 2;
      }) || null;
      return { column, before };
    }

    function showWidgetDrop(event) {
      clearWidgetDrop();
      const target = widgetDropTarget(event);
      if (!target) return null;
      target.column.classList.add('is-drop-target');
      if (target.before) target.before.classList.add('is-drop-before');
      else {
        const last = Array.from(target.column.children).filter(panel => panel !== draggedWidget).at(-1);
        if (last) last.classList.add('is-drop-after');
      }
      return target;
    }

    function finishWidgetDrag() {
      if (draggedWidget) draggedWidget.classList.remove('is-dragging');
      surface.classList.remove('is-widget-dragging');
      clearWidgetDrop();
      refreshWidgetColumns();
      draggedWidget = null;
      pointerDrag = null;
    }

    surface.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !widgetPreferencesReady
        || event.target.closest('button, a, input, select, textarea')) return;
      const heading = event.target.closest('.frost-cc-widget-heading');
      const panel = heading && heading.closest('.frost-cc-widget');
      if (!panel) return;
      pointerDrag = { id: event.pointerId, heading, panel, x: event.clientX, y: event.clientY, active: false };
      heading.setPointerCapture(event.pointerId);
      event.preventDefault();
    });

    surface.addEventListener('pointermove', (event) => {
      if (!pointerDrag || pointerDrag.id !== event.pointerId) return;
      if (!pointerDrag.active
        && Math.abs(event.clientX - pointerDrag.x) + Math.abs(event.clientY - pointerDrag.y) < 5) return;
      if (!pointerDrag.active) {
        pointerDrag.active = true;
        draggedWidget = pointerDrag.panel;
        surface.classList.add('is-widget-dragging');
        draggedWidget.classList.add('is-dragging');
      }
      const target = document.elementFromPoint(event.clientX, event.clientY);
      if (target) showWidgetDrop({ target, clientX: event.clientX, clientY: event.clientY });
      event.preventDefault();
    });

    const releasePointerDrag = (event) => {
      if (!pointerDrag || pointerDrag.id !== event.pointerId) return;
      const current = pointerDrag;
      if (current.heading.hasPointerCapture(event.pointerId)) current.heading.releasePointerCapture(event.pointerId);
      if (current.active && event.type === 'pointerup') {
        const element = document.elementFromPoint(event.clientX, event.clientY);
        const target = element && widgetDropTarget({ target: element, clientX: event.clientX, clientY: event.clientY });
        if (target) moveWidget(current.panel, target.column, target.before);
      }
      finishWidgetDrag();
    };
    surface.addEventListener('pointerup', releasePointerDrag);
    surface.addEventListener('pointercancel', releasePointerDrag);
    surface.addEventListener('lostpointercapture', releasePointerDrag);
    window.addEventListener('blur', finishWidgetDrag);

    surface.appendChild(railLeft);
    surface.appendChild(main);
    surface.appendChild(railRight);
    reflowWidgetColumns();
    window.addEventListener('resize', reflowWidgetColumns);

    const layoutRetry = document.createElement('button');
    const setCatalogButtonLabel = (text) => {
      catalogLabel.textContent = text;
    };
    layoutRetry.type = 'button';
    layoutRetry.className = 'frost-cc-layout-action';
    layoutRetry.textContent = 'Retry account save';
    layoutRetry.hidden = true;
    const layoutReload = document.createElement('button');
    layoutReload.type = 'button';
    layoutReload.className = 'frost-cc-layout-action';
    layoutReload.textContent = 'Reload saved layout';
    layoutReload.hidden = true;
    catalogBody.insertBefore(layoutRetry, catalogStatus);
    catalogBody.insertBefore(layoutReload, catalogStatus);
    let layoutState = 'loading';
    let restoreTask = null;
    let restoreGeneration = 0;
    const layoutStore = createWidgetLayoutStore({
      storage: {
        getItem: key => localStorage.getItem(key),
        setItem: (key, value) => localStorage.setItem(key, value),
      },
      csrfToken: async () => {
        if (typeof window.snfxRefreshCsrfToken === 'function') {
          const refreshed = await window.snfxRefreshCsrfToken();
          if (refreshed) return refreshed;
        }
        const current = window.snfxCsrfToken?.() || '';
        if (current) return current;
        const response = await fetch('/api/csrf', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!response.ok) return '';
        const body = await response.json();
        return typeof body.token === 'string' ? body.token : '';
      },
      onStatus({ state, message }) {
        layoutState = state;
        columnStatus.textContent = message;
        layoutRetry.hidden = !['error', 'signed-out'].includes(state);
        layoutReload.hidden = state !== 'conflict';
        const layoutConflict = state === 'conflict';
        const catalogExplanation = layoutConflict
          ? 'Widget changes are kept locally because a newer account layout exists. Open Widgets to review your saved layout.'
          : 'Open widget catalogue';
        catalogButton.title = catalogExplanation;
        setCatalogButtonLabel(layoutConflict ? 'Widgets: layout conflict' : 'Widgets');
        catalogButton.setAttribute('aria-label', layoutConflict ? catalogExplanation : 'Widget catalogue');
        if (state === 'signed-out' || state === 'account-changed') clearAccountWidgets();
        renderLayoutMenu();
      },
    });

    function setWidgetEditing(enabled) {
      widgetPreferencesReady = enabled;
      layoutButton.disabled = !enabled;
      for (const panel of widgetRegistry.values()) {
        const heading = panel.querySelector('.frost-cc-widget-heading');
        if (heading) heading.draggable = false;
        for (const button of panel.querySelectorAll('.frost-cc-widget-control')) {
          button.disabled = !enabled;
        }
      }
      if (!catalogBackdrop.hidden) renderCatalog();
      renderLayoutMenu();
      syncMusic();
    }

    function applyWidgetPreferences(layout) {
      const focused = document.activeElement;
      columnPreferences.left = layout.columns.left;
      columnPreferences.right = layout.columns.right;
      savedWidgetLayout = activityWidgetLayout(pulseWidgetLayout(layout.widgets), nativeActivityEnabled);
      for (const entry of homeAutomationWidgets) entry.widget.configure(savedWidgetLayout[entry.id]?.homeAutomation || {});
      calendarWidget.configure(savedWidgetLayout.calendar?.calendar);
      if (!microsoftTodoWidget.configure(savedWidgetLayout['microsoft-todo']?.todo || { accountId: '' })) {
        columnStatus.textContent = 'To Do account restoration was declined or a change is still running. Your current draft was retained.';
      }
      savedLayouts = Array.isArray(layout.savedLayouts) ? layout.savedLayouts : [];
      contactsPreferences = layout.contacts;
      activeLayoutId = layout.activeLayoutId || 'preset:balanced';
      if (!Object.hasOwn(savedWidgetLayout, 'unifi-cameras')) {
        savedWidgetLayout['unifi-cameras'] = { rail: 'right', column: 0, order: 0, minimized: false, removed: false,
          floating: defaultCameraFloatingGeometry(window.innerWidth, window.innerHeight) };
      }
      for (const [id, panel] of widgetRegistry) {
        if (floatingWidgets.contains(panel)) floatingWidgets.release(panel);
        panel.remove();
        delete panel.dataset.widgetColumn;
        setWidgetMinimized(panel, savedWidgetLayout[id]?.minimized === true);
      }
      widgetManager.reconcile();
      reflowWidgetColumns();
      renderLayoutMenu();
      if (focused?.isConnected) focused.focus({ preventScroll: true });
    }

    function clearAccountWidgets() {
      approvalReceiptView.clear();
      for (const widget of nativeDataWidgets) widget.clear();
      homeAssistantWidget.clear();
      agentTasksGeneration += 1;
      agentTasksSnapshot = [];
      agentTasksAccountScope = null;
      agentTasksList.replaceChildren();
      actList.replaceChildren();
      nativeRequestView?.reset();
      agentTaskFlow.reset('Sign in to load agent handoff state.');
      agentTasksSummary.textContent = 'Sign in to load agent task state.';
      if (clearAgentTasksButton) clearAgentTasksButton.disabled = true;
      agentWidgets.stop();
      visualWidgets.stop();
      setWidgetEditing(false);
      applyWidgetPreferences({ columns: { left: 6, right: 6 }, widgets: {}, savedLayouts: [],
        activeLayoutId: 'preset:balanced' });
    }

    function queueWidgetPreferences() {
      if (!widgetPreferencesReady) return;
      const notifications = [...pendingCommunicationPreferences];
      const homeNotifications = [...pendingHomeAutomationPreferences];
      return layoutStore.save({ columns: { ...columnPreferences }, widgets: savedWidgetLayout,
        savedLayouts, activeLayoutId, ...(contactsPreferences ? { contacts: contactsPreferences } : {}) }).then(saved => {
        if (!saved) return;
        for (const widgetId of notifications) {
          pendingCommunicationPreferences.delete(widgetId);
          window.dispatchEvent(new CustomEvent('snfx:communication-config', { detail: { widgetId, source: 'frost' } }));
        }
        for (const widgetId of homeNotifications) pendingHomeAutomationPreferences.delete(widgetId);
        if (homeNotifications.length) window.dispatchEvent(new CustomEvent('snfx:home-automation-config', { detail: { source: 'frost' } }));
        try {
          localStorage.removeItem(WIDGET_LAYOUT_KEY);
          localStorage.removeItem(WIDGET_COLUMNS_KEY);
        } catch (error) {
          console.warn('[Frost] Migrated legacy widget preferences could not be removed:', error);
        }
      });
    }

    const layoutPresets = [
      { id: 'preset:balanced', name: 'Balanced', subtitle: 'A responsive spread across both widget rails.' },
      { id: 'preset:focus', name: 'Focus', subtitle: 'Keep the clock and weather open; collapse supporting cards.' },
      { id: 'preset:wide', name: 'Wide cards', subtitle: 'Expand docked widgets across their available rail width.' },
    ];
    const layoutList = document.createElement('div');
    layoutList.className = 'frost-cc-layout-list';
    layoutList.setAttribute('role', 'group');
    layoutList.setAttribute('aria-label', 'Available layouts');
    const layoutMenuStatus = document.createElement('p');
    layoutMenuStatus.className = 'frost-cc-layout-status';
    layoutMenuStatus.setAttribute('role', 'status');
    const saveLayoutToggle = document.createElement('button');
    saveLayoutToggle.type = 'button';
    saveLayoutToggle.className = 'frost-cc-layout-action frost-cc-save-layout';
    saveLayoutToggle.textContent = 'Save current layout';
    const saveLayoutForm = document.createElement('form');
    saveLayoutForm.className = 'frost-cc-layout-form';
    saveLayoutForm.hidden = true;
    const layoutNameLabel = document.createElement('label');
    layoutNameLabel.textContent = 'Layout name';
    const layoutNameInput = document.createElement('input');
    layoutNameInput.type = 'text';
    layoutNameInput.required = true;
    layoutNameInput.maxLength = 48;
    layoutNameInput.autocomplete = 'off';
    layoutNameLabel.appendChild(layoutNameInput);
    const layoutSubtitleLabel = document.createElement('label');
    layoutSubtitleLabel.textContent = 'Subtitle';
    const layoutSubtitleInput = document.createElement('input');
    layoutSubtitleInput.type = 'text';
    layoutSubtitleInput.required = true;
    layoutSubtitleInput.maxLength = 120;
    layoutSubtitleInput.autocomplete = 'off';
    layoutSubtitleLabel.appendChild(layoutSubtitleInput);
    const saveLayoutSubmit = document.createElement('button');
    saveLayoutSubmit.type = 'submit';
    saveLayoutSubmit.className = 'frost-cc-layout-action';
    saveLayoutSubmit.textContent = 'Save layout';
    saveLayoutForm.append(layoutNameLabel, layoutSubtitleLabel, saveLayoutSubmit);
    layoutMenu.append(layoutList, layoutMenuStatus, saveLayoutToggle, saveLayoutForm);

    function renderLayoutMenu() {
      if (!layoutList) return;
      layoutList.replaceChildren();
      const options = [...layoutPresets, ...savedLayouts.map(layout => ({
        id: layout.id, name: layout.name, subtitle: layout.subtitle, removable: true,
      }))];
      for (const option of options) {
        const row = document.createElement('div');
        row.className = 'frost-cc-layout-row';
        const select = document.createElement('button');
        select.type = 'button';
        select.className = 'frost-cc-layout-choice';
        select.setAttribute('role', 'radio');
        select.setAttribute('aria-checked', String(option.id === activeLayoutId));
        select.disabled = !widgetPreferencesReady;
        const name = document.createElement('strong');
        name.textContent = option.name;
        const subtitle = document.createElement('span');
        subtitle.textContent = option.subtitle;
        select.append(name, subtitle);
        select.addEventListener('click', () => {
          activateLayout(option.id);
          layoutMenu.hidden = true;
          layoutButton.setAttribute('aria-expanded', 'false');
        });
        row.appendChild(select);
        if (option.removable) {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'frost-cc-layout-delete';
          remove.textContent = 'Delete';
          remove.setAttribute('aria-label', `Delete ${option.name} layout`);
          remove.disabled = !widgetPreferencesReady;
          remove.addEventListener('click', () => {
            if (!window.confirm(`Delete the "${option.name}" layout?`)) return;
            savedLayouts = savedLayouts.filter(layout => layout.id !== option.id);
            if (activeLayoutId === option.id) activateLayout('preset:balanced');
            else queueWidgetPreferences();
            layoutMenuStatus.textContent = `${option.name} layout deleted.`;
            renderLayoutMenu();
          });
          row.appendChild(remove);
        }
        layoutList.appendChild(row);
      }
      saveLayoutToggle.disabled = !widgetPreferencesReady || savedLayouts.length >= 20;
      saveLayoutSubmit.disabled = !widgetPreferencesReady || savedLayouts.length >= 20;
      for (const input of [layoutNameInput, layoutSubtitleInput]) input.disabled = !widgetPreferencesReady;
    }

    function presetWidgetLayout(presetId) {
      const widgets = {};
      const orders = { left: 0, right: 0 };
      for (const [id, panel] of widgetRegistry) {
        if (activityWidgetId(id, nativeActivityEnabled) !== id) continue;
        const rail = panel.dataset.defaultRail === 'right' ? 'right' : 'left';
        const order = orders[rail]++;
        const previous = savedWidgetLayout[id] || {};
        widgets[id] = {
          rail,
          column: order % 6,
          order,
          minimized: presetId === 'preset:focus'
            && !['clock', 'weather', 'theme-selector', 'navigator'].includes(id),
          removed: false,
          span: presetId === 'preset:wide' ? 'full' : 1,
          ...(previous.floating ? { floating: { ...previous.floating } } : {}),
        };
      }
      return widgets;
    }

    function activateLayout(id) {
      const preset = layoutPresets.find(layout => layout.id === id);
      const custom = savedLayouts.find(layout => layout.id === id);
      if (!preset && !custom) return;
      const widgets = custom
        ? JSON.parse(JSON.stringify(custom.widgets))
        : presetWidgetLayout(id);
      applyingSavedLayout = true;
      activeLayoutId = id;
      try {
        applyWidgetPreferences({ columns: { left: 6, right: 6 }, widgets, savedLayouts, activeLayoutId,
          ...(contactsPreferences ? { contacts: contactsPreferences } : {}) });
        persistWidgetLayout();
      } finally {
        applyingSavedLayout = false;
      }
      layoutMenuStatus.textContent = `${preset?.name || custom.name} layout applied.`;
      renderLayoutMenu();
    }

    layoutButton.addEventListener('click', () => {
      if (!widgetPreferencesReady) return;
      const open = layoutMenu.hidden;
      layoutMenu.hidden = !open;
      layoutButton.setAttribute('aria-expanded', String(open));
      if (open) {
        renderLayoutMenu();
        const bounds = layoutButton.getBoundingClientRect();
        const parent = surface.getBoundingClientRect();
        const width = Math.max(0, Math.min(360, parent.width - 24));
        const availableBelow = parent.bottom - bounds.bottom - 20;
        const top = availableBelow >= 150
          ? bounds.bottom - parent.top + 8 : 12;
        layoutMenu.style.width = `${width}px`;
        layoutMenu.style.left = `${Math.max(12, Math.min(bounds.left - parent.left, parent.width - width - 12))}px`;
        layoutMenu.style.top = `${top}px`;
        layoutMenu.style.maxHeight = `${Math.max(0, parent.height - top - 12)}px`;
      }
    });
    document.addEventListener('pointerdown', event => {
      if (!layoutPicker.contains(event.target) && !layoutMenu.contains(event.target) && !layoutMenu.hidden) {
        layoutMenu.hidden = true;
        layoutButton.setAttribute('aria-expanded', 'false');
      }
    });
    function handleLayoutKeydown(event) {
      if (event.key === 'Escape' && !layoutMenu.hidden) {
        layoutMenu.hidden = true;
        layoutButton.setAttribute('aria-expanded', 'false');
        layoutButton.focus();
      }
    }
    layoutMenu.addEventListener('keydown', handleLayoutKeydown);
    layoutPicker.addEventListener('keydown', handleLayoutKeydown);
    window.addEventListener('resize', () => {
      if (!layoutMenu.hidden) {
        layoutMenu.hidden = true;
        layoutButton.setAttribute('aria-expanded', 'false');
      }
    });
    saveLayoutToggle.addEventListener('click', () => {
      saveLayoutForm.hidden = !saveLayoutForm.hidden;
      if (!saveLayoutForm.hidden) layoutNameInput.focus();
    });
    saveLayoutForm.addEventListener('submit', event => {
      event.preventDefault();
      const name = layoutNameInput.value.trim();
      const subtitle = layoutSubtitleInput.value.trim();
      if (!name || name.length > 48 || !subtitle || subtitle.length > 120) {
        layoutMenuStatus.textContent = 'Enter a layout name and subtitle within the displayed limits.';
        return;
      }
      if (savedLayouts.length >= 20) {
        layoutMenuStatus.textContent = 'You can save up to 20 custom layouts.';
        return;
      }
      const id = `saved-${window.crypto.randomUUID()}`;
      savedLayouts = [...savedLayouts, {
        id, name, subtitle, columns: { left: 6, right: 6 },
        widgets: JSON.parse(JSON.stringify(savedWidgetLayout)),
      }];
      activeLayoutId = id;
      layoutNameInput.value = '';
      layoutSubtitleInput.value = '';
      saveLayoutForm.hidden = true;
      layoutMenuStatus.textContent = `${name} layout saved to your account.`;
      queueWidgetPreferences();
      renderLayoutMenu();
    });

    function restoreWidgetPreferences(discardRecovery = false) {
      if (!panel.isConnected) return Promise.resolve({ cancelled: true });
      if (restoreTask) return restoreTask;
      const token = restoreGeneration;
      setWidgetEditing(false);
      const task = layoutStore.load({ discardRecovery }).then(async result => {
        if (token !== restoreGeneration || result.cancelled || result.signedOut || result.unavailable) return;
        if (!result.layout) {
          await refreshWidgetCatalog();
          if (token !== restoreGeneration) return;
          if (!catalogLoaded) {
            columnStatus.textContent = 'Widget defaults could not be loaded. Retry before saving your layout.';
            layoutRetry.hidden = false;
            return;
          }
        }
        if (result.layout) applyWidgetPreferences(result.layout);
        setWidgetEditing(true);
        void refreshAgentTasks();
        if (modes.mode === 'command-center') agentWidgets.start();
        if (!result.layout || result.needsSave) persistWidgetLayout();
      });
      restoreTask = task;
      task.finally(() => { if (restoreTask === task) restoreTask = null; });
      return task;
    }

    layoutRetry.addEventListener('click', () => restoreWidgetPreferences());
    window.addEventListener('snfx:home-automation-config', event => {
      if (event.detail?.source === 'frost') return;
      if (layoutStore.dirty) {
        columnStatus.textContent = 'Home Automation presentation changed. Finish saving this layout, then reload to reconcile.';
        layoutRetry.hidden = false;
        return;
      }
      void restoreWidgetPreferences();
    });
    window.addEventListener('snfx:communication-config', event => {
      if (event.detail?.source === 'frost') return;
      if (layoutStore.dirty) {
        columnStatus.textContent = 'Communication preferences changed. Finish saving this widget layout, then reload to reconcile.';
        layoutRetry.hidden = false;
        return;
      }
      void restoreWidgetPreferences();
    });
    layoutReload.addEventListener('click', () => restoreWidgetPreferences(true));
    document.addEventListener('snfx-auth', event => {
      const detail = event.detail || {};
      if (detail.authenticated && !panel.isConnected) return;
      if (!detail.authenticated || (detail.accountScope
          && detail.accountScope !== layoutStore.accountScope)) {
        restoreGeneration += 1;
        restoreTask = null;
        layoutStore.reset();
        clearAccountWidgets();
        layoutState = 'signed-out';
        columnStatus.textContent = 'Sign in to load and save widget settings.';
        setCatalogButtonLabel('Widgets');
        catalogButton.title = 'Open widget catalogue';
        catalogButton.setAttribute('aria-label', 'Widget catalogue');
        layoutRetry.hidden = false;
        layoutReload.hidden = true;
      }
      if (detail.authenticated && layoutState === 'signed-out') restoreWidgetPreferences();
    });
    window.addEventListener('beforeunload', event => {
      if (layoutStore.dirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
    setWidgetEditing(false);

    document.body.appendChild(scrim);
    document.body.appendChild(surface);
    restoreWidgetPreferences();

    return {
      surface, scrim, state, floatingHost: floatingWidgets.host,
      micMeter, wakeMeter, linkMeter, replyMeter, thinkMeter,
      rows, siteRows, renderClock,
      renderWeather, renderWeatherError,
      pulseRows, renderMarks, pulseGlitch, attachPulse, agentMarks, queueMarks, recordPulseSample,
      refreshWidgetCatalog, refreshWidgetData, refreshAgentTasks, closeCatalog, registerCodeWorkspace, registerCameraWidget,
      restoreMobileChatPosition,
      agentWidgets,
      visualWidgets,
      musicWidgets: {
        start() { musicRequested = true; syncMusic(); },
        stop() { musicRequested = false; syncMusic(); },
        sync: syncMusic,
      },
      homeAssistantWidget: {
        start() { homeAssistantRequested = true; syncHomeAssistant(); },
        stop() { homeAssistantRequested = false; homeAssistantWidget.stop(); },
      },
    };
  }

  const focusedBeforeSurface = panel.contains(document.activeElement) ? document.activeElement : null;
  const surfaceEls = buildCommandCenterSurface();

  // -------------------------------------------------------------------------
  // Measured latency (spec 271)
  // -------------------------------------------------------------------------
  //
  // Measured means measured: two observed events and the wall-clock gap
  // between them. Nothing here is modelled, sampled from a typical value or
  // carried over from a previous session, and when no turn has completed the
  // fields do not render at all.
  //
  // What is measurable is constrained by the seam. `stateFromFlags` collapses
  // VoiceController's flags, and those flags can produce listening /
  // transcribing / speaking / thinking / arming / idle. A separate STT latency
  // figure is not observable from the current timing seam, so it is not
  // reported. Splitting `thinking` into model and TTS would require timing
  // instrumentation inside VoiceController, and a guessed split presented next
  // to two real numbers would be the worst of both worlds.
  //
  // So two honest figures:
  //   Response   -- microphone closed to first audible word. The number the
  //                 owner actually feels when he says Frost is slow.
  //   Processing -- how long the `thinking` flag was up inside that.
  let lastStateName = null;
  let lastStateAt = nowMs();
  let listeningEndedAt = null;

  function recordLatency(name) {
    if (name === lastStateName) return;
    const at = nowMs();

    if (lastStateName === 'listening') listeningEndedAt = at;

    if (lastStateName === 'thinking' && surfaceEls) {
      surfaceEls.thinkMeter.set(`${Math.round(at - lastStateAt)} ms`);
    }

    if (name === 'speaking' && listeningEndedAt !== null) {
      if (surfaceEls) {
        surfaceEls.replyMeter.set(`${Math.round(at - listeningEndedAt)} ms`);
      }
      listeningEndedAt = null;
    }

    // A turn that ends without Frost speaking -- an empty transcript, a
    // cancelled turn, an error -- has no response time. Dropping the pending
    // mark here stops the NEXT turn's first word being measured from THIS
    // turn's microphone, which would silently report a number several times
    // too large and look like a performance regression.
    if (name === 'idle') listeningEndedAt = null;

    lastStateName = name;
    lastStateAt = at;
  }

  function reportVoiceState(state) {
    // The guard's scope used to be wider than its reason.
    //
    // `if (!stateFromFlags) return;` sat at the top and skipped EVERYTHING --
    // including the Mic meter, which is derived from `state` and does not use
    // stateFromFlags at all. So a missing state machine blanked a surface for a
    // reason unrelated to that surface, and the permission readout would be the
    // casualty of an unrelated module failing to load.
    //
    // Now each consumer is gated on what it actually needs. A dependency should
    // disable what depends on it, not everything that shares a function with it.
    const stateFromFlags = resolveStateFromFlags();
    const name = stateFromFlags ? stateFromFlags(state) : null;

    if (name) {
      modes.setVoiceState(name);
      recordLatency(name);
      // The orb is a third consumer of the SAME derived name, so the avatar
      // cannot disagree with the mode classes or the surface readout -- they
      // are one broadcast, not three parallel derivations that could drift.
      //
      // Guarded because the orb only exists on the classic layout; a missing
      // avatar must not break mode switching or latency recording, which is
      // the scoping lesson recorded immediately above.
      if (typeof window !== 'undefined' && window._frostSetVisualState) {
        window._frostSetVisualState(name);
      }
    }
    if (surfaceEls) {
      if (name) {
        surfaceEls.state.setAttribute('data-state', name);
        surfaceEls.state.textContent = name.charAt(0).toUpperCase() + name.slice(1);
      }
      // Deliberately outside the `name` check: whether the microphone is denied
      // is knowable without the state machine, and it is the one reading the
      // user most needs when things are already going wrong.
      surfaceEls.micMeter.set(micMeterValue(state));
      // Same rationale, and same placement: whether Frost is listening for its
      // name does not depend on the state machine either, and it is precisely
      // the reading the user needs when Frost has stopped answering.
      surfaceEls.wakeMeter.set(wakeMeterValue(state));
      surfaceEls.linkMeter.set(realtimeLinkState());
    }
  }

  /**
   * What the Mic meter should say.
   *
   * This used to be `state.isRecording ? 'capturing' : 'idle'`. A peer session
   * measured the denied-permission path in production and found the meter
   * reading `idle` at the moment two getUserMedia calls had just been rejected.
   *
   * `idle` is not a neutral word here. Silence would have been ambiguous in the
   * user's favour -- they would click again and investigate. `idle` POSITIVELY
   * ASSERTS a healthy resting state, in the one surface built to report exactly
   * this. It is the same defect as `Online - LocalAI` over an unprobed service:
   * an answer to a narrow question ("are we recording right now") presented as
   * an answer to a wider one ("can we record at all").
   *
   * Availability is therefore checked BEFORE activity. A denied microphone is
   * not idle; it is denied, and it cannot become capturing.
   */
  function micMeterValue(state) {
    const s = state || {};
    if (s.micPermission === 'denied') return 'denied';
    if (s.micPermission === 'unavailable') return 'unavailable';
    if (s.preListenerState === 'unavailable') return 'unavailable';
    return s.isRecording || s.preListenerState === 'capturing' ? 'capturing' : 'idle';
  }

  /**
   * What the Wake word meter should say.
   *
   * Passes VoiceController's own verdict through, unchanged, with one
   * translation: 'unsupported' becomes 'needs https', because "unsupported"
   * describes the browser and the actual cause is the URL scheme -- the one
   * part of this the user can do something about.
   *
   * Returns '' for a null verdict. That is not a failure to report; it is the
   * absence of a measurement, and the meter is constructed empty for exactly
   * this reason. An empty row and a row saying `idle` are very different
   * claims, and conflating them is what made the Mic meter lie twice.
   *
   * NOT defaulted to any live value. A default that is also a valid reading
   * destroys the discriminator -- the lesson that runs through this whole
   * release, applied here to the product rather than to a test harness.
   */
  function wakeMeterValue(state) {
    const v = (state || {}).wakeWord;
    if (!v) return '';
    if (v === 'unsupported') return 'needs https';
    return v;
  }

  // The socket's own readyState, mapped to words. Returns 'off' when no socket
  // exists, which is a real answer -- realtime is optional and not being
  // connected is different from being disconnected.
  function realtimeLinkState() {
    const ws = voiceControllerRef && voiceControllerRef.realtimeWs;
    if (!ws) return 'off';
    if (typeof WebSocket === 'undefined') return 'off';
    if (ws.readyState === WebSocket.CONNECTING) return 'connecting';
    if (ws.readyState === WebSocket.OPEN) return 'open';
    if (ws.readyState === WebSocket.CLOSING) return 'closing';
    return 'closed';
  }

  // -------------------------------------------------------------------------
  // Service status (spec 260-262)
  // -------------------------------------------------------------------------

  function formatUptime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    const s = Math.floor(seconds);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m`;
    return `${s}s`;
  }

  // A failed probe must say what failed.
  //
  // The first version of this rail did `if (!res.ok) throw` and rendered every
  // non-2xx as "unreachable". A colleague then expired their session against a
  // running backend and the rail reported `LocalAI unreachable` while llama
  // was up the whole time, serving three models. They proved it by changing
  // only the auth state: 401 -> "unreachable", 200 -> "reachable, 3 models",
  // with `/api/health` returning 200 throughout and nothing touched on the NAS.
  //
  // That is the `Online — LocalAI` bug with its sign reversed. The old string
  // claimed health it had never measured; this one claimed a *specific
  // infrastructure diagnosis* it had never made, which is worse, because
  // "Online" is merely vague while "unreachable" sends the owner to restart a
  // container that is healthy. A wrong instruction costs more than a vague one.
  //
  // So: an error branch must not erase what actually happened. 401 is "I was
  // refused", 502 is "the upstream is down", and they are not the same fact.
  //
  // The name says `Failure` because this must never be called on a success
  // path -- a function that cannot describe a healthy service cannot be
  // misread as endorsing one. Reaching it with a 2xx means the response
  // arrived and the body would not parse, which is its own distinct outcome
  // and not reachability at all.
  function describeProbeFailure(status) {
    if (!status) return { text: 'unreachable', warn: true };
    if (status === 401 || status === 403) return { text: 'auth required (HTTP ' + status + ')', warn: true };
    if (status === 502 || status === 503 || status === 504) return { text: 'unreachable', warn: true };
    if (status >= 200 && status < 300) return { text: 'bad response', warn: true };
    return { text: 'service error ' + status, warn: true };
  }

  // Every network read in this rail goes through one deadline.
  //
  // `/api/ai/models` proxies LocalAI's own `/v1/models` and that server-side
  // fetch has no timeout of its own, so a LocalAI that hangs rather than
  // refuses will hold the request open indefinitely. Without a client-side
  // deadline the rail would sit on its previous value with a request in
  // flight -- a stalled instrument that still looks like a working one, which
  // is the exact failure this rail exists to make visible. A hung backend
  // must arrive here as "unreachable", not as silence.
  //
  // The deadline itself moved to errors.js in 5.4.10 so that its expiry is
  // named `FrostTimeoutError` rather than `AbortError`. This rail never fed a
  // permission classifier, so that is not a bug fix here -- it is the same
  // deadline reporting the truth about who aborted the request. The shared
  // helper keeps the `typeof AbortController === 'undefined'` fallback this
  // function already had.
  async function fetchWithDeadline(url, ms) {
    return sharedFetchWithDeadline(fetch, url, { cache: 'no-store' }, ms);
  }

  async function refreshServiceStatus() {
    if (!surfaceEls) return;
    const rows = surfaceEls.rows;
    let measured = false;

    // The browser's own opinion first, because it needs no network and it
    // explains a failed fetch below instead of leaving it unexplained.
    rows.network.set(navigator.onLine ? 'online' : 'offline', !navigator.onLine);

    // The live value of the real <select>, not a copy of it. If the owner
    // changes model in the panel this row is right on the next poll without
    // anything having to tell it.
    const modelSelect = document.querySelector('.frost-model-select');
    rows.model.set(modelSelect && modelSelect.value ? modelSelect.value : null);

    let healthStatus = 0;
    try {
      const res = await fetchWithDeadline('/api/health', 5000);
      healthStatus = res.status;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const health = await res.json();
      rows.status.set(health.status || 'unknown', health.status !== 'ok');
      rows.uptime.set(formatUptime(health.uptime));
      measured = typeof health.status === 'string' || typeof health.uptime === 'number';
    } catch (err) {
      // Reporting the absence of a response rather than standing in for one --
      // and now reporting *which* absence, because "refused" and "down" are
      // different facts and only one of them is about the service.
      const d = describeProbeFailure(healthStatus);
      rows.status.set(d.text, d.warn);
      rows.uptime.set(null);
    }

    try {
      const res = await fetchWithDeadline('/api/version', 5000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const info = await res.json();
      rows.build.set(info.version || null);
      measured = measured || typeof info.version === 'string' && info.version.length > 0;
    } catch (err) {
      rows.build.set(null);
    }

    // Provider reachability, and the only honest source for it.
    //
    // NOTE THE PATH. `/api/ai/models` proxies LocalAI and answers 502 when it
    // cannot be reached. `/api/models` -- same shape, one segment shorter --
    // returns the site's 3D meshes, and would have this rail cheerfully
    // reporting nineteen healthy "models" while LocalAI was stone dead. Both
    // return 200 and a JSON array of names; only the contents differ.
    //
    // The count is free and real: a 200 carries the actual list, so the number
    // is read rather than asserted.
    let providerStatus = 0;
    try {
      const res = await fetchWithDeadline('/api/ai/models', 4000);
      providerStatus = res.status;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json();
      const list = payload && Array.isArray(payload.data) ? payload.data : null;
      rows.provider.set(list ? `reachable, ${list.length} models` : 'reachable');
      measured = true;
    } catch (err) {
      const d = describeProbeFailure(providerStatus);
      rows.provider.set(d.text, d.warn);
    }
    surfaceEls.recordPulseSample?.('services', measured);
  }

  // Site telemetry: same honesty rule and same polling discipline as
  // refreshServiceStatus above. /api/telemetry is public and unauthenticated,
  // like /api/health, so this needs no session handling of its own.
  async function refreshSiteTelemetry() {
    if (!surfaceEls) return;
    const rows = surfaceEls.siteRows;
    try {
      const res = await fetchWithDeadline('/api/telemetry', 5000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const info = await res.json();
      rows.version.set(info.version || null);
      rows.node.set(info.node || null);
      rows.uptime.set(formatUptime(info.uptime));
      rows.db.set(
        info.db && info.db.connected ? 'connected' : 'disconnected',
        !(info.db && info.db.connected),
      );
      surfaceEls.recordPulseSample?.('site', Boolean(info.version || info.node
        || typeof info.uptime === 'number' || typeof info.db?.connected === 'boolean'));
    } catch (err) {
      rows.version.set(null);
      rows.node.set(null);
      rows.uptime.set(null);
      rows.db.set('no data', true);
      surfaceEls.recordPulseSample?.('site', false);
    }
  }

  // Stack Pulse: same honesty rule, same polling discipline, same failure
  // shape as refreshSiteTelemetry above.
  //
  // Two differences from that function, both deliberate. First, this route is
  // behind requireAuth (host load is not public information), so a 401 is an
  // expected answer rather than a fault -- it renders "no data" like any other
  // absence, because being logged out is not a stack failure. Second, the
  // missing vital never hides the public Site and Services readings.
  async function refreshStackPulse() {
    if (!surfaceEls) return;
    const rows = surfaceEls.pulseRows;
    // Set by each branch that renders a genuinely measured value. It gates
    // both attaching the panel and firing the glitch, so an all-absent sample
    // produces no panel and no motion rather than an animated empty frame.
    let measured = false;
    try {
      const res = await fetchWithDeadline('/api/frost/pulse', 5000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const info = await res.json();

      // Rendered as three raw figures with no ratio, no percentage and no bar.
      // The host core count could not be established from inside the container,
      // so there is no denominator to divide by -- see the route comment in
      // server.js. All three are checked: a partially-numeric triple is not a
      // reading.
      const load = info && info.load;
      const loadOk = load
        && typeof load.avg1 === 'number' && isFinite(load.avg1)
        && typeof load.avg5 === 'number' && isFinite(load.avg5)
        && typeof load.avg15 === 'number' && isFinite(load.avg15);
      if (loadOk) {
        rows.load.set(`${load.avg1.toFixed(2)} · ${load.avg5.toFixed(2)} · ${load.avg15.toFixed(2)}`);
        measured = true;
      } else {
        rows.load.set('no data', true);
      }

      // depth === 0 is a REAL reading and renders as 0. Only an absent or
      // non-numeric payload renders as "no data". `maxDepth` is labelled "peak
      // since restart" rather than bare "peak": it is a high-water mark that
      // never decays, so "peak" alone would imply a recency it does not have.
      // Stated plainly, it is what carries the contention a 30s poll would
      // otherwise miss entirely.
      const q = info && info.queue && info.queue.xtts;
      const qOk = q
        && typeof q.depth === 'number' && isFinite(q.depth)
        && typeof q.maxDepth === 'number' && isFinite(q.maxDepth);
      if (qOk) {
        rows.queue.set(`${q.depth} now · ${q.maxDepth} peak since restart`);
        surfaceEls.renderMarks(surfaceEls.queueMarks, q.depth, 39, true);
        measured = true;
      } else {
        rows.queue.set('no data', true);
        surfaceEls.renderMarks(surfaceEls.queueMarks, 0, 39, false);
      }

      // One node per agent the gateway actually reported. An unreachable
      // gateway carries a reason code and nothing else, and that reason is a
      // fact worth showing -- but it is flagged, because it is a statement
      // about a broken upstream rather than a healthy reading.
      const a = info && info.agents;
      if (a && a.reachable) {
        const list = Array.isArray(a.agents) ? a.agents : [];
        const withSessions = list.filter(function (x) {
          return x && typeof x.sessionCount === 'number' && x.sessionCount > 0;
        }).length;
        rows.agents.set(list.length
          ? `${list.length} known · ${withSessions} with sessions`
          : 'none reported');
        surfaceEls.renderMarks(surfaceEls.agentMarks, list.length, 21, true);
        rows.gateway.set(typeof a.latencyMs === 'number' && isFinite(a.latencyMs)
          ? `reachable · ${a.latencyMs} ms`
          : 'reachable');
        measured = true;
      } else {
        rows.agents.set('no data', true);
        surfaceEls.renderMarks(surfaceEls.agentMarks, 0, 21, false);
        rows.gateway.set(a && a.reason ? String(a.reason) : 'no data', true);
      }

      if (measured) {
        surfaceEls.attachPulse();
        surfaceEls.pulseGlitch();
      }
      surfaceEls.recordPulseSample?.('vitals', measured);
    } catch (err) {
      rows.load.set('no data', true);
      rows.queue.set('no data', true);
      rows.agents.set('no data', true);
      rows.gateway.set('no data', true);
      surfaceEls.renderMarks(surfaceEls.agentMarks, 0, 21, false);
      surfaceEls.renderMarks(surfaceEls.queueMarks, 0, 39, false);
      surfaceEls.recordPulseSample?.('vitals', false);
    }
  }

  async function refreshWeather() {
    if (!surfaceEls) return null;
    try {
      const response = await fetch('/api/frost/weather', { cache: 'no-store' });
      if (!response.ok) throw new Error(`weather HTTP ${response.status}`);
      const data = await response.json();
      const visible = surfaceEls.renderWeather(data);
      if (!visible) return null;
      const minutes = Number(data.refreshMinutes);
      return Number.isFinite(minutes) ? Math.min(180, Math.max(5, minutes)) : 30;
    } catch (err) {
      surfaceEls.renderWeatherError();
      return 5;
    }
  }

  if (surfaceEls) {
    // Polling runs only while the command centre is actually on screen.
    //
    // A timer that outlives the surface is a background request every 30s for
    // the lifetime of the tab, to update rows nobody is looking at. Starting
    // and stopping it with the mode keeps the cost proportional to the use.
    let statusTimer = null;
    // The clock needs no network, so it runs on its own, much shorter
    // interval -- once a second is enough to look alive without busy-looping
    // -- and is torn down the same way: started when the surface becomes the
    // active mode, cleared when it stops being.
    let clockTimer = null;
    let weatherTimer = null;
    let widgetDataTimer = null;
    let weatherActive = false;
    let homeAssistantActive = false;
    let weatherGeneration = 0;

    const startStatus = () => {
      if (statusTimer !== null) return;
      refreshServiceStatus();
      refreshSiteTelemetry();
      refreshStackPulse();
      surfaceEls.refreshAgentTasks();
      statusTimer = setInterval(() => {
        refreshServiceStatus();
        refreshSiteTelemetry();
        refreshStackPulse();
        surfaceEls.refreshAgentTasks();
      }, 30000);
    };
    const stopStatus = () => {
      if (statusTimer === null) return;
      clearInterval(statusTimer);
      statusTimer = null;
    };

    const startClock = () => {
      if (clockTimer !== null) return;
      surfaceEls.renderClock();
      clockTimer = setInterval(surfaceEls.renderClock, 1000);
    };
    const stopClock = () => {
      if (clockTimer === null) return;
      clearInterval(clockTimer);
      clockTimer = null;
    };

    const runWeather = async (generation) => {
      if (!weatherActive || generation !== weatherGeneration) return;
      const minutes = await refreshWeather();
      if (!weatherActive || generation !== weatherGeneration || minutes === null) return;
      weatherTimer = setTimeout(() => runWeather(generation), minutes * 60 * 1000);
    };
    const startWeather = () => {
      if (weatherActive) return;
      weatherActive = true;
      weatherGeneration += 1;
      runWeather(weatherGeneration);
    };
    const stopWeather = () => {
      weatherActive = false;
      weatherGeneration += 1;
      if (weatherTimer !== null) clearTimeout(weatherTimer);
      weatherTimer = null;
    };
    const startWidgetData = () => {
      if (widgetDataTimer !== null) return;
      surfaceEls.refreshWidgetCatalog();
      surfaceEls.refreshWidgetData();
      surfaceEls.agentWidgets.start();
      surfaceEls.visualWidgets.start();
      surfaceEls.musicWidgets.start();
      widgetDataTimer = setInterval(surfaceEls.refreshWidgetData, 45000);
    };
    const stopWidgetData = () => {
      surfaceEls.agentWidgets.stop();
      surfaceEls.visualWidgets.stop();
      surfaceEls.musicWidgets.stop();
      if (widgetDataTimer === null) return;
      clearInterval(widgetDataTimer);
      widgetDataTimer = null;
    };

    document.addEventListener('snfx-auth', event => {
      if (event.detail?.authenticated) return;
      homeAssistantActive = false;
      stopStatus();
      stopClock();
      stopWeather();
      stopWidgetData();
      surfaceEls.homeAssistantWidget.stop();
    });

    modes.onChange((mode) => {
      const active = mode === 'command-center';
      homeAssistantActive = active;
      surfaceEls.surface.setAttribute('aria-hidden', active ? 'false' : 'true');
      if (active) {
        surfaceEls.restoreMobileChatPosition();
        requestAnimationFrame(surfaceEls.restoreMobileChatPosition);
        startStatus();
        startClock();
        startWeather();
        startWidgetData();
        surfaceEls.homeAssistantWidget.start();
      } else {
        surfaceEls.closeCatalog(false);
        stopStatus();
        stopClock();
        stopWeather();
        stopWidgetData();
        surfaceEls.homeAssistantWidget.stop();
      }
    });
    document.addEventListener('visibilitychange', () => {
      surfaceEls.visualWidgets.sync();
      surfaceEls.musicWidgets.sync();
      if (homeAssistantActive && !document.hidden) surfaceEls.homeAssistantWidget.start();
      else surfaceEls.homeAssistantWidget.stop();
    });
    window.addEventListener('offline', () => {
      surfaceEls.homeAssistantWidget.stop();
      surfaceEls.musicWidgets.sync();
    });
    window.addEventListener('online', () => {
      if (homeAssistantActive) surfaceEls.homeAssistantWidget.start();
      surfaceEls.musicWidgets.sync();
    });

    // Reflect a connection change immediately rather than up to 30s later.
    // These are the two events where a stale reading is most misleading.
    window.addEventListener('online', refreshServiceStatus);
    window.addEventListener('offline', refreshServiceStatus);
  }

  // ---- "What it heard": the pre-listener's readout ----
  //
  // The owner's words: "I think it would be good to have an indicator next to
  // it, I mean display what it hears. I now do not know if the panel is just
  // slow or it doesnt hear me."
  //
  // That is an ATTRIBUTION instrument, not decoration. The panel opening with
  // nothing shown here means the opening was not the pre-listener, which is
  // the third answer to "was it me or static" that neither reading of the
  // symptom had allowed for.
  //
  // It is also the only thing that will ever tell us how Whisper actually
  // renders his pronunciation of the name, from his room, on his hardware.
  // The accept list in frostNameMatch.js is a bounded guess until this has
  // run for a day; then it can be tightened from evidence.
  //
  // Styled inline rather than in style.css on purpose. It is one element with
  // no states a stylesheet could express better, and a second concurrent
  // session is editing shared files in this release -- adding another
  // versioned asset would buy a collision for no benefit.
  let heardEl = null;

  function ensureHeardEl() {
    if (heardEl) return heardEl;
    if (typeof document === 'undefined' || !document.body) return null;
    heardEl = document.createElement('div');
    heardEl.className = 'frost-heard';
    heardEl.setAttribute('aria-live', 'polite');
    heardEl.style.cssText = [
      'position:fixed', 'bottom:220px', 'left:28px', 'z-index:9001',
      'max-width:min(420px, calc(100vw - 56px))', 'box-sizing:border-box',
      'padding:6px 10px', 'border-radius:10px',
      'font-size:var(--site-min-font-size)', 'line-height:1.35', 'letter-spacing:0.3px',
      'white-space:nowrap', 'overflow:hidden', 'text-overflow:ellipsis',
      'background:var(--surface-raised)', 'backdrop-filter:blur(16px)',
      '-webkit-backdrop-filter:blur(16px)',
      'border:1px solid var(--border)',
      'color:var(--text)', 'pointer-events:none',
      'transition:opacity 0.3s ease', 'display:none',
    ].join(';');
    document.body.appendChild(heardEl);
    return heardEl;
  }

  /**
   * Render one pre-listener outcome.
   *
   * BLANK MEANS NOT MEASURED. The element is hidden, not emptied to a
   * plausible-looking zero, whenever nothing was actually observed. Every
   * other outcome gets its own wording, because the whole value of this
   * surface is that a dropped hallucination, a heard-but-unmatched sentence,
   * a dead backend and a missing script are four different facts and were
   * previously all "the panel did not open".
   */
  function renderHeard(result) {
    const el = ensureHeardEl();
    if (!el) return;

    if (!result) { el.style.display = 'none'; el.textContent = ''; return; }

    if (result.pending) {
      // A measurement IN FLIGHT. Deliberately not rendered as an empty
      // transcript: "transcribing" and "transcribed to nothing" are different
      // facts and conflating them is how a working listener gets reported as
      // deaf.
      el.textContent = '· transcribing…';
      el.style.color = 'var(--text)';
      el.style.display = 'block';
      return;
    }

    let label;
    let tone = 'var(--text)';

    if (result.ok === false) {
      // Instrument failure, not a non-match. Never silently downgraded to
      // "heard nothing", which would hide a broken deploy behind a quiet room.
      if (result.reason === 'matcher-missing') label = '⚠ name matcher did not load';
      else if (result.reason === 'transcribe-failed') label = `⚠ transcribe failed (${result.status})`;
      else label = `⚠ ${result.message || 'listener error'}`;
      tone = 'var(--warning)';
    } else if (result.filtered) {
      // The server's hallucination verdict. Distinct from an empty transcript
      // and distinct from a non-match -- see lib/speechEvidence.js.
      label = `· discarded (${result.filtered})`;
    } else if (result.verdict && result.verdict.reason === 'not-measured') {
      // Nothing came back to score. Not the same fact as "scored, no match".
      label = '· nothing transcribed';
    } else if (result.verdict && result.verdict.matched) {
      label = `✨ “${result.text}”`;
      tone = 'var(--success)';
    } else {
      label = `· “${result.text}”`;
    }

    el.textContent = label;
    el.style.color = tone;
    el.style.display = 'block';
  }

  // The last pre-listener state this surface has already reacted to.
  //
  // EDGE, NOT LEVEL, and that distinction is the bug. Rendering the pending
  // pill on every snapshot that SAYS `transcribing` means any repeat of that
  // value repaints "· transcribing…" over a result that has already been
  // shown -- and nothing downstream ever clears it, because `idle` has no
  // branch here. That is exactly what happened in production: see
  // VoiceController._setStates for the measured event sequence.
  //
  // _setStates fixes the specific repeat that was observed. This guard is the
  // independent half: ANY future second writer of a controller field during a
  // transcribe would emit another truthful `transcribing` snapshot, and a
  // level-triggered render would clobber the result again. Reacting to the
  // TRANSITION cannot.
  let lastPreListenerState = null;

  function openWakePanel(profileId) {
    const wakeGeneration = voiceController._wakeOpenGeneration = (voiceController._wakeOpenGeneration || 0) + 1;
    if (panel && orb) {
      panel.classList.add('open');
      orb.style.opacity = '0';
      orb.style.transform = 'scale(0.5)';
      orb.style.pointerEvents = 'none';
    }
    if (window._frostSetSpeaking) window._frostSetSpeaking(true);
    setStatus('✨ Wake detected!');
    const wakeTrace = { runId: typeof window.crypto?.randomUUID === 'function'
      ? window.crypto.randomUUID() : null, mode: 'briefing' };
    const resolveWakeGreeting = async () => {
      let sessionCurrent = () => true;
      const current = () => voiceController._wakeOpenGeneration === wakeGeneration
        && (!panel || panel.classList.contains('open')) && sessionCurrent();
      if (typeof window._frostStartWakeConversation !== 'function') {
        throw new Error('Wake conversation creation is unavailable');
      }
      const session = await window._frostStartWakeConversation(current);
      if (!session) throw new Error('A new wake conversation could not be opened');
      if (typeof session === 'function') sessionCurrent = session;
      if (wakeTrace.runId) {
        console.info('[WAKE] open', JSON.stringify(wakeTrace));
      }
      const fetchJson = (url, timeout = 4500) => sharedFetchWithDeadline(async (requestUrl, options) => {
        const response = await fetch(requestUrl, options);
        return { ok: response.ok, data: response.ok ? await response.json() : null };
      }, url, { cache: 'no-store', credentials: 'same-origin' }, timeout);
      const params = new URLSearchParams({ profile: profileId || '', hour: String(new Date().getHours()), mode: 'briefing' });
      if (wakeTrace.runId) params.set('wakeRunId', wakeTrace.runId);
      const greeting = await fetchJson('/api/instance/voice/greeting?' + params, 25000);
      if (!greeting.ok || typeof greeting.data?.greeting !== 'string'
        || !Array.isArray(greeting.data.items) || !greeting.data.items.every(item => typeof item === 'string')) {
        throw new Error('Configured wake reply could not be loaded');
      }
      if (!current() || !greeting.data.greeting) return '';
      let items = [];
      try {
        const response = await fetchJson('/api/instance/voice/communication-briefing', 25000);
        if (!response.ok || response.data?.source !== 'athena-wake-communication'
            || !Array.isArray(response.data.items) || !response.data.items.every(item => typeof item === 'string')) {
          throw new Error('Live communication brief could not be loaded');
        }
        items = response.data.items;
      } catch (error) {
        console.warn('[Frost] Communication wake brief unavailable:', error.message);
      }
      const intro = [greeting.data.greeting, greeting.data.warning].filter(Boolean).join(' ');
      const result = window.FrostWakeProfiles.assembleWakeBrief(intro, greeting.data.items, items);
      result.text = window.FrostWakeProfiles.normalizeWakeSpeech(result.text);
      if (wakeTrace.runId) console.info('[WAKE] assembled', JSON.stringify({ ...wakeTrace, itemCount: result.itemCount }));
      if (!current()) return '';
      if (result.text && panel) appendMessageToChat(panel, 'assistant', result.text);
      return result.text;
    };
    resolveWakeGreeting.wakeTrace = wakeTrace;
    voiceController.stopNativeSpeech?.();
    void voiceController.greet(resolveWakeGreeting).catch(error => {
      console.error('[Frost] Wake greeting failed:', error.message);
      setStatus('Wake greeting unavailable');
    });
  }

  let voiceHistoryClearGeneration = 0;
  const voiceController = new VoiceController(VOICE_CONFIG, {
    isMcpEnabled: () => {
      const toggle = panel.querySelector('.frost-mcp-toggle');
      return !!toggle
        && toggle.style.display !== 'none'
        && toggle.getAttribute('aria-checked') === 'true';
    },
    onStateChange: (state) => {
      if (window._frostSetVoiceResponseState) window._frostSetVoiceResponseState(state);
      // Mode first, and outside the statusEl guard. The status element is
      // optional; the mode is not, and hanging it off `if (!statusEl) return`
      // would mean a missing element silently disables the whole 5.0 surface.
      reportVoiceState(state);

      // A pending transcription is visible immediately, so a two-second wait
      // reads as "working" rather than "did not hear me" -- the exact
      // ambiguity this surface was asked for. Fired on the TRANSITION into
      // transcribing only; see lastPreListenerState above for why repeating it
      // on every matching snapshot is what left the pill stuck permanently.
      if (state.preListenerState !== lastPreListenerState) {
        lastPreListenerState = state.preListenerState;
        if (state.preListenerState === 'transcribing') renderHeard({ pending: true });
      }

      if (!statusEl) return;
      const mic = panel.querySelector('.frost-mic-btn');
      const micIcon = panel.querySelector('.frost-mic-icon');
      if (mic) {
        mic.setAttribute('aria-pressed', String(state.conversationActive === true));
        mic.setAttribute('aria-label', state.conversationActive ? 'Stop voice chat' : 'Start voice chat');
        mic.title = state.conversationActive ? 'Stop voice chat' : 'Start voice chat';
      }
      const stateFromFlags = resolveStateFromFlags();
      const visualState = stateFromFlags ? stateFromFlags(state) : null;
      window._frostNavigatorVoiceState?.(visualState || 'idle');

      if (visualState === 'speaking') {
        setStatus('🔊 Speaking...');
        if (mic) mic.classList.add('active');
        if (window._frostSetSpeaking) window._frostSetSpeaking(true);
        if (window._frostSetListening) window._frostSetListening(false);
      } else if (visualState === 'synthesizing') {
        setStatus('🧪 Synthesizing...');
        if (mic) mic.classList.add('active');
        if (window._frostSetSpeaking) window._frostSetSpeaking(false);
        if (window._frostSetListening) window._frostSetListening(false);
      } else if (visualState === 'streaming') {
        setStatus('✨ Streaming...');
        if (mic) mic.classList.add('active');
        if (window._frostSetSpeaking) window._frostSetSpeaking(false);
        if (window._frostSetListening) window._frostSetListening(false);
      } else if (visualState === 'thinking') {
        setStatus('⚡ Thinking...');
        if (mic) mic.classList.add('active');
        if (window._frostSetSpeaking) window._frostSetSpeaking(false);
        if (window._frostSetListening) window._frostSetListening(false);
      } else if (visualState === 'transcribing') {
        setStatus('📝 Transcribing...');
        if (mic) mic.classList.add('active');
        if (window._frostSetSpeaking) window._frostSetSpeaking(false);
        if (window._frostSetListening) window._frostSetListening(false);
      } else if (visualState === 'confirming') {
        setStatus('⚠️ Confirmation needed...');
        if (mic) mic.classList.add('active');
        if (window._frostSetSpeaking) window._frostSetSpeaking(false);
        if (window._frostSetListening) window._frostSetListening(false);
      } else if (visualState === 'listening') {
        setStatus(state.preListenerState === 'capturing' ? '🎙️ Capturing speech...' : '🎙️ Listening...');
        if (mic) mic.classList.add('active');
        setMicIcon(micIcon, true);
        if (window._frostSetListening) window._frostSetListening(true);
        if (window._frostSetSpeaking) window._frostSetSpeaking(false);
        resetAssistantDelta(); // New turn — next response gets fresh message
      } else if (visualState === 'arming') {
        setStatus(assistantText('⏳ Waiting for Frost...'));
        if (mic) mic.classList.add('active');
      } else if (visualState === 'degraded') {
        setStatus('Microphone unavailable');
        if (mic) mic.classList.remove('active');
        setMicIcon(micIcon, false);
        if (window._frostSetSpeaking) window._frostSetSpeaking(false);
        if (window._frostSetListening) window._frostSetListening(false);
      } else {
        setStatus(providerName === 'Llama' ? IDLE_STATUS_TEXT : idleStatusText());
        if (mic) mic.classList.remove('active');
        setMicIcon(micIcon, false);
        if (window._frostSetSpeaking) window._frostSetSpeaking(false);
        if (window._frostSetListening) window._frostSetListening(false);
        if (window._frostSetAudioLevel) window._frostSetAudioLevel(0);
      }
    },

    onWakeWord: (verdict) => {
      const profileId = typeof verdict?.profileId === 'string'
        ? verdict.profileId : VOICE_CONFIG.WAKE_PROFILES?.modelProfileId || '';
      if (
        typeof document !== 'undefined'
        && document.body?.dataset.frostStandalone !== 'true'
        && commandCenterEnabled
      ) {
        try {
          window.sessionStorage.setItem(wakeHandoffKey + ':profile', profileId);
          window.sessionStorage.setItem(wakeHandoffKey, 'pending');
        } catch {
          console.warn('[Frost] Could not preserve wake greeting across navigation');
        }
        window.location.assign('/frost');
        return;
      }
      openWakePanel(profileId);
    },

    onHeard: (result) => {
      renderHeard(result);
    },

    tryBrowserTask: (text) => window._frostTryBrowserTask ? window._frostTryBrowserTask(text) : null,
    tryAgentTask: (text, options) => window._frostTryAgentTask ? window._frostTryAgentTask(text, options) : null,
    resolveTurnRoute: (text) => window._frostResolveTurnRoute
      ? window._frostResolveTurnRoute(text)
      : Promise.resolve(null),
    tryWidgetTask: (text) => {
      const result = window.SNFXHandleWidgetCommand ? window.SNFXHandleWidgetCommand(text) : null;
      if (!result?.handled) return null;
      appendMessageToChat(panel, 'assistant', result.message);
      return Promise.resolve(result);
    },
    onRequestPath: (route, text) => {
      if (window.SNFXPublishRequestPath) window.SNFXPublishRequestPath(route, text, 'voice');
    },

    onTranscript: (text, options) => {
      if (!text || text === '[BLANK_AUDIO]') {
        return; // Realtime pipeline handles silence via VAD
      }
      voiceHistoryClearGeneration = window._frostHistoryClearGeneration
        ? window._frostHistoryClearGeneration() : 0;
      // Display user transcript in chat (for both realtime and HTTP fallback)
      appendMessageToChat(panel, 'user', text);
      const nativeTurn = window.SNFXNativeAgentModeEnabled === true
        && window.SNFXFrostChatRouteSelection?.mode === 'agent'
        && window.SNFXFrostChatRouteSelection?.provider === 'openclaw';
      if (!nativeTurn && !parseWidgetCommand(text)) {
        window.dispatchEvent(new CustomEvent('frost:widget-context', {
          detail: { text },
        }));
      }
      if (!options?.durableTalk && window._frostPersistChatMessage) {
        window._frostPersistChatMessage('user', text, {
          surface: 'talk',
          provider: VOICE_CONFIG.OPENCLAW_BROWSER_TALK ? 'openclaw' : 'voice',
        });
      }
    },

    onResponseStart: (response) => {
      if (window._frostHistoryClearGeneration
          && voiceHistoryClearGeneration !== window._frostHistoryClearGeneration()) return;
      if (response?.talkRecovery?.turnId) {
        const pending = panel.querySelector(`[data-talk-pending-turn="${response.talkRecovery.turnId}"]`);
        if (pending) pending.remove();
      }
      resetAssistantDelta();
      _currentExecutionMetadata = window._frostReadExecutionVisibility
        ? window._frostReadExecutionVisibility(response) : null;
      appendDeltaToChat(panel, '');
    },

    onResponse: (textDelta, options) => {
      if (window._frostHistoryClearGeneration
          && voiceHistoryClearGeneration !== window._frostHistoryClearGeneration()) return;
      if (options?.replace) {
        const content = _currentAssistantMsg?.querySelector('.frost-msg-content');
        if (content) content.textContent = '';
      }
      // Realtime pipeline streams text — append to assistant message
      appendDeltaToChat(panel, textDelta);
    },

    onResponseComplete: (text, options) => {
      if (window._frostHistoryClearGeneration
          && voiceHistoryClearGeneration !== window._frostHistoryClearGeneration()) return;
      if (options?.durableTalk) {
        const messages = panel.querySelector('.frost-messages');
        const content = _currentAssistantMsg?.querySelector('.frost-msg-content');
        if (!messages || !content || !messages.contains(_currentAssistantMsg) || content.textContent !== text) {
          return false;
        }
      }
      if (window.SNFXUpdateRequestPath) window.SNFXUpdateRequestPath('completed');
      if (!options?.durableTalk && window._frostPersistChatMessage) {
        window._frostPersistChatMessage('assistant', text, {
          historyClearGeneration: voiceHistoryClearGeneration,
          surface: 'talk',
          provider: VOICE_CONFIG.OPENCLAW_BROWSER_TALK ? 'openclaw' : 'voice',
          ...(_currentExecutionMetadata || {}),
        });
      }
      return true;
    },

    onInterrupted: (event) => {
      if (window._frostHistoryClearGeneration
          && voiceHistoryClearGeneration !== window._frostHistoryClearGeneration()) return;
      const message = event?.manual ? 'Response interrupted.' : 'Interrupted — listening to you.';
      appendMessageToChat(panel, 'assistant', message);
      if (window._frostPersistChatMessage) {
        window._frostPersistChatMessage('assistant', message, {
          historyClearGeneration: voiceHistoryClearGeneration,
          surface: 'talk',
          provider: VOICE_CONFIG.OPENCLAW_BROWSER_TALK ? 'openclaw' : 'voice',
          interrupted: true,
        });
      }
      if (window._frostSetVisualState) window._frostSetVisualState('interrupted');
      if (window.SNFXUpdateRequestPath) window.SNFXUpdateRequestPath('interrupted');
    },

    onError: (msg) => {
      console.warn('[Frost]', msg);
      for (const hologram of holograms) hologram.error();

      // The message area, not just the header.
      //
      // `statusEl` is the CLASSIC panel's header line. In command-centre mode
      // the surface renders its own condensed header and that node is not
      // visible, so every error written here reached the DOM and was seen by
      // nobody. Measured on 5.4.1 with the microphone denied: three correct
      // console lines, including the exact sentence the user needs -- "Mic
      // access denied - check browser permissions." -- and no visible change
      // anywhere in the interface.
      //
      // That is the inverse of this release's other defects. They claimed more
      // than was measured; this one measured correctly, diagnosed correctly,
      // worded it correctly, and delivered it to the one audience that is not
      // the user. A correct diagnosis routed to the wrong audience is
      // indistinguishable from no diagnosis at all.
      //
      // `.frost-messages` is the surface with the most evidence of actually
      // rendering -- it has been observed under three separate conditions by a
      // peer driving a real browser. No new `data-state` was invented for this:
      // five styled states are already unreachable, and a sixth would make the
      // stylesheet less honest rather than more.
      appendMessageToChat(panel, 'assistant', msg);

      // Claim the label for 5s. Without the claim this write is destroyed by
      // the onStateChange that the denial itself triggers, within the same
      // millisecond -- measured, not assumed.
      setStatus('⚠️ ' + msg, 5000);

      // Stop instructing an action the runtime has already determined is
      // impossible.
      //
      // The greeting says 'Say "Hey Frost" to wake me'. When the microphone is
      // denied, the wake word cannot arm -- the app knows this in the same tick,
      // in the same component. Leaving the promise up means the user says it,
      // nothing happens, and they conclude Frost is unreliable. That is the
      // complaint this whole release exists to remove, manufactured by the app
      // while it holds the correct explanation in its hand.
      if (/mic|microphone|permission/i.test(msg)) retractWakeWordPromise(panel);

      voiceController.conversationActive = false;
      const mic = panel.querySelector('.frost-mic-btn');
      const micIcon = panel.querySelector('.frost-mic-icon');
      if (mic) mic.classList.remove('active');
      setMicIcon(micIcon, false);
    },

    onAudioLevel: (level) => {
      for (const hologram of holograms) hologram.audio(level);
      // Visualize mic input level on the orb ring
      if (micLevelRing) {
        const scale = 1 + level * 0.4;
        const opacity = 0.2 + level * 0.8;
        micLevelRing.style.transform = `translate(-50%, -50%) scale(${scale})`;
        micLevelRing.style.opacity = opacity;
        micLevelRing.style.borderColor = level > 0.5
          ? 'rgba(108, 255, 160, 0.8)'
          : 'rgba(108, 140, 255, 0.6)';
      }
      if (window._frostSetAudioLevel) window._frostSetAudioLevel(level);
    },
  });

  const visualAudio = createVisualAudioMeter({
    readSources: () => voiceController.getVisualAudioSources(),
  });
  const readVisualAudio = () => visualAudio.read();
  window._frostReadVisualAudio = readVisualAudio;
  const visualAudioObserver = new MutationObserver(() => {
    if (!panel.isConnected) disposeVisualAudio();
  });
  function disposeVisualAudio() {
    for (const hologram of holograms) hologram.dispose();
    visualAudio.dispose();
    visualAudioObserver.disconnect();
    if (window._frostReadVisualAudio === readVisualAudio) delete window._frostReadVisualAudio;
    window.removeEventListener('pagehide', onVisualPageHide);
  }
  function onVisualPageHide(event) {
    if (!event.persisted) disposeVisualAudio();
  }
  visualAudioObserver.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('pagehide', onVisualPageHide);

  const visualResponseControl = panel.querySelector('.frost-stop-response');
  const readHologramState = () => ({
    wakeName: VOICE_CONFIG.VOICE_TRIGGER_MODE === 'wake-word-model'
      ? VOICE_CONFIG.WAKE_PROFILES?.modelPhrase || 'Frost' : assistantText('Frost'),
    wakePhrase: VOICE_CONFIG.WAKE_PROFILES && window.FrostWakeProfiles
      ? window.FrostWakeProfiles.invitation(VOICE_CONFIG.WAKE_PROFILES, VOICE_CONFIG.VOICE_TRIGGER_MODE, assistantText('Frost')) : '',
    name: window._frostGetVisualState ? window._frostGetVisualState() : 'idle',
    muted: voiceController.muted,
    listening: voiceController.isListening || voiceController.isRecording,
    speaking: voiceController.isSpeaking,
    processing: voiceController.isProcessing || voiceController.isTranscribing
      || voiceController.preListenerState === 'transcribing'
      || voiceController.isSynthesizing || voiceController.isStreaming
      || visualResponseControl?.hidden === false,
    inviting: voiceController.isListening && !voiceController.isRecording
      && !voiceController.isSpeaking && voiceController.preListenerState !== 'capturing'
      && voiceController.preListenerState !== 'transcribing' && Date.now() >= statusClaimUntil
      && visualResponseControl?.hidden !== false,
  });
  for (const [surface, placement] of [[panel, 'chat'], [orb, 'corner']]) {
    if (!surface) continue;
    const hologram = mountFrostHologram({
      panel: surface, placement, readState: readHologramState,
      readAudio: readVisualAudio, isIdleStatus: () => statusIsIdle,
    });
    if (hologram) holograms.push(hologram);
  }

  // Hand the controller to the readouts declared above. They were defined
  // before this point because they are wired into `reportVoiceState`, which
  // the controller's own callbacks invoke -- so the reference has to be a
  // mutable binding filled in here rather than the `const` read directly.
  voiceControllerRef = voiceController;
  if (VOICE_CONFIG.OPENCLAW_BROWSER_TALK) setupTalkTextInput(panel, voiceController);

  function stopLegacyTalkForNativeRoute(event) {
    if (window.SNFXNativeAgentModeEnabled === true
        && event.detail?.mode === 'agent' && event.detail?.provider === 'openclaw'
        && voiceController.realtimeWs) {
      voiceController.endRealtimeSession();
    }
  }
  window.addEventListener('snfx-frost-route', stopLegacyTalkForNativeRoute);

  // When panel mic is clicked, start continuous conversation mode
  if (micBtn) {
    let voiceChatStarting = false;
    micBtn.addEventListener('click', async (e) => {
      e.stopImmediatePropagation(); // Prevent app.js mic handler from firing
      if (voiceController.muted) {
        setStatus('Microphone is off. Enable it before recording.');
        return;
      }
      voiceTriggered = true;

      if (voiceController.conversationActive) {
        // Stop conversation
        voiceController.stopResponse();
        // Not 'Online': stopping a conversation says nothing about whether the
        // backend is up. The provider label is the honest resting state, and
        // the command-center left rail carries the actual reachability.
        setStatus(providerName === 'Llama' ? IDLE_STATUS_TEXT : idleStatusText());
        const micIcon = micBtn.querySelector('.frost-mic-icon');
        setMicIcon(micIcon, false);
        micBtn.classList.remove('active');
      } else {
        if (voiceChatStarting) return;
        voiceChatStarting = true;
        try {
          if (!voiceController.ttsAudioContext || voiceController.ttsAudioContext.state === 'closed') {
            voiceController.ttsAudioContext = new (window.AudioContext || window.webkitAudioContext)();
          }
          if (voiceController.ttsAudioContext.state === 'suspended') {
            await voiceController.ttsAudioContext.resume();
          }
          if (window._frostStartVoiceConversation) await window._frostStartVoiceConversation();
          if (voiceController.muted) throw new Error('Microphone was turned off. Voice chat was not started.');
        } catch (error) {
          appendMessageToChat(panel, 'assistant', error.message);
          void voiceController.resumeListening();
          return;
        } finally {
          voiceChatStarting = false;
        }
        // Start continuous conversation
        voiceController.beginConversation();
        setStatus('🎙️ Listening...');
        micBtn.classList.add('active');
        const micIcon = micBtn.querySelector('.frost-mic-icon');
        setMicIcon(micIcon, true);
        if (VOICE_CONFIG.OPENCLAW_BROWSER_TALK) {
          voiceController.startRealtimeSession();
        } else {
          voiceController.startRecording();
        }
      }
    }, true); // useCapture to fire before app.js handler
  }

  // Keep the mode in step with the panel, whoever opens it.
  //
  // The `open` class is toggled from at least two places -- onWakeWord below,
  // and the orb click handler inside app.js, which is 4,700 lines of legacy
  // that this release has no business rewriting. Threading a callback through
  // it would mean finding every toggle and trusting that no future one is
  // added without the callback. Observing the class instead makes the mode a
  // consequence of the panel's actual state rather than of remembering to
  // report it, which is the same reason deriveMode() is a pure function.
  //
  // The observer is cheap: one node, one attribute, and the handler exits
  // immediately when the derived mode has not changed.
  if (typeof MutationObserver === 'function') {
    const syncPanel = () => {
      const open = panel.classList.contains('open');
      modes.setPanelOpen(open);
      // Opening Frost IS opening the command centre, once the flag is on.
      //
      // Until 5.0.10 nothing ever passed `true` here: the surface was built,
      // the modes derived, the CSS written, and the only call site was the
      // dismissal below. The feature was unreachable except from a console.
      // The dismissal was written against an opener that did not exist.
      //
      // Deriving it from the panel rather than adding a separate button is the
      // same argument as the observer itself -- the owner has one Frost, and
      // asking him to open it twice, once for chat and once for the command
      // centre, would be an interface describing its own implementation.
      if (open) modes.setCommandCenterRequested(true);
    };
    new MutationObserver(syncPanel).observe(panel, {
      attributes: true,
      attributeFilter: ['class'],
    });
    syncPanel();
    // Reparenting lost focus; restore only after the surface is mounted and visible.
    if (modes.mode === 'command-center' && focusedBeforeSurface?.isConnected
      && document.activeElement === document.body) {
      focusedBeforeSurface.focus({ preventScroll: true });
    }
  }

  // Closing Frost must end the turn AND release the microphone.
  //
  // app.js's own close handler removes the `open` class, restores the orb, and
  // returns. Until 5.4.1 this handler was the only teardown, and a peer
  // measured what it actually left behind on production: tracks `live` before
  // close, `live` after, still `live` three seconds later, an in-flight answer
  // still speaking into the closed panel, and `frost-mic-btn active` on a
  // dismissed interface.
  //
  // Capture phase, matching the mic button above, so this runs before the
  // legacy handler and does not require editing 4,700 lines of app.js. The
  // teardown is wrapped because a failure in here must never leave the user
  // unable to dismiss the panel: the visual close still has to happen.
  //
  // The microphone release itself lives in VoiceController.dismiss(), which
  // documents why it suspends the wake word rather than stopping it. Note that
  // no check here can prove the device closed -- the hub only stops it when
  // the last claim goes, so the proof is `MediaStreamTrack.readyState`, not
  // any call made below.
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      voiceController._wakeOpenGeneration = (voiceController._wakeOpenGeneration || 0) + 1;
      try {
        voiceController.dismiss();
      } catch (e) {
        console.warn('[Frost] Dismiss failed:', e && e.message);
      }
      // Re-read what the detector actually is now. A muted dismiss suspends
      // and must leave the flag false so the next open re-acquires; an unmuted
      // dismiss releases nothing, and clearing the flag there would make a
      // re-open try to arm a detector that never stopped.
      syncVoiceArmed();
      // The button's own appearance is part of the claim. Leaving `active` on
      // a mic button inside a closed panel is a control disagreeing with what
      // it measures, which is the defect this release keeps finding.
      if (micBtn) {
        micBtn.classList.remove('active');
        const micIcon = micBtn.querySelector('.frost-mic-icon');
        setMicIcon(micIcon, false);
      }
      setStatus(providerName === 'Llama' ? IDLE_STATUS_TEXT : idleStatusText());
      // Leaving the command centre is an explicit dismissal. Without this the
      // request flag survives the close and the next wake word reopens into a
      // full-screen view the user just dismissed.
      modes.setCommandCenterRequested(false);
    }, true);
  }

  // Listen for completed chat responses (dispatched by app.js after streaming finishes)
  // Only text completions emit this event; voice turns own their playback.
  document.addEventListener('frost-response', (e) => {
    if (e.detail && e.detail.text) {
      voiceTriggered = false;
      const clean = voiceController._cleanForSpeech(e.detail.text);
      if (clean) {
        if (e.detail.backgroundTask === true) {
          if (voiceController.queueBackgroundSpeech) {
            voiceController.queueBackgroundSpeech(clean, {
              isCurrent: e.detail.isCurrent,
              onComplete: e.detail.onComplete,
            });
          }
        } else {
          voiceController.speak(clean, { voiceInput: false });
        }
      }
    } else {
      voiceTriggered = false;
    }
  });

  // Listen for wake word event dispatched by WakeWordDetector (for WebGL/frontend hooks)
  window.addEventListener('wakeword', (e) => {
    console.log(`[Frost] Wake word "${e.detail}" detected via browser event`);
  });

  // Initialize wake word detection — request mic permission if needed
  async function startVoice() {
    // Already initialised: just un-pause whichever trigger is armed.
    //
    // activeTrigger() rather than `.wakeWordDetector`: that field is null in
    // speech-then-confirm mode, and testing it directly would fall through to
    // the initialise path and build a SECOND trigger against a microphone the
    // pre-listener already holds.
    const armedTrigger = voiceController.activeTrigger();
    if (armedTrigger) {
      voiceController.muted = false;
      // A SUSPENDED trigger cannot come back this way, and saying otherwise
      // is the defect this branch used to ship.
      //
      // resumeListening() -> resume() refuses on a suspended trigger by
      // design, and correctly leaves `isListening` false. But this function
      // returned `true` regardless, and `app.js` treats that return as "the
      // microphone is live" -- it keeps the unmuted button on a true and
      // reverts to muted on a false. So the mute control would have claimed a
      // live microphone over a released device.
      //
      // That was latent until now: nothing suspended outside dismiss(). Mute
      // now calls suspend(), which makes mute -> unmute the ordinary path
      // straight through here. resumeFromSuspend() is the only way back, and
      // rearm() is the only caller that knows it.
      if (armedTrigger.suspended || armedTrigger.state === 'unavailable') {
        return await voiceController.rearm();
      }
      await voiceController.resumeListening();
      return voiceController.activeTrigger()?.running === true;
    }
    try {
      let permState = 'prompt';
      if (navigator.permissions) {
        try {
          const perm = await navigator.permissions.query({ name: 'microphone' });
          permState = perm.state;
        } catch {
          // permissions API not available — try anyway
        }
      }

      if (permState === 'granted') {
        await voiceController.initialize();
        return voiceController.activeTrigger()?.running === true;
      }
      if (permState === 'denied') {
        // Record the refusal we just learned about cheaply.
        //
        // This branch is the one that spares the user a doomed getUserMedia
        // call -- and until now it was also the one that told nobody. Every
        // writer of micPermission lived inside a catch, so successfully
        // AVOIDING the failure also avoided recording it, and the Mic meter
        // stayed blank for as long as the panel was open. A peer measured 16.5
        // seconds of that with gum_calls pinned at 0.
        //
        // Note this returns false exactly as before: the fix is the record, not
        // a change of control flow. Arming cannot succeed here.
        voiceController.noteMicPermission('denied');
        return false;
      }
      if (permState === 'prompt') {
        // Trigger the permission prompt by claiming the microphone, and hold
        // the claim until the voice controller has taken its own. Releasing
        // first would stop the device and immediately reopen it, which on some
        // machines produces an audible click and a second indicator flash.
        const hub = window.FrostAudioHub ? window.FrostAudioHub.sharedAudioHub : null;
        try {
          if (hub) {
            await hub.acquire('permission-probe');
            try {
              await voiceController.initialize();
            } finally {
              hub.release('permission-probe');
            }
          } else {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            stream.getTracks().forEach(t => t.stop());
            await voiceController.initialize();
          }
          return voiceController.activeTrigger()?.running === true;
        } catch (e) {
          console.warn('[Frost] Mic permission denied:', e.message);
          // The second blind spot on the same function, and a quieter one.
          //
          // hub.acquire() can throw BEFORE voiceController.initialize() is ever
          // called -- and initialize()'s own catch was the only thing recording
          // permission on this path. A refusal at the probe therefore produced
          // the same blank meter as the denied fall-through, from a path that
          // did reach the device.
          voiceController.noteMicFailure(e);
        }
      }
    } catch (e) {
      console.warn('[Frost] Voice initialization failed:', e.message);
    }
    return false;
  }

  // An explicit browser choice wins. Otherwise the Admin default decides
  // whether a first visit starts unmuted; arming still requires permission.
  const FROST_MUTE_KEY = 'frost:muted';
  let startMuted = true;
  try {
    startMuted = window.SNFXFrostMutePreference.resolve(
      localStorage.getItem(FROST_MUTE_KEY),
      micEnabledByDefault
    );
  } catch {
    // storage unavailable (private mode) — stay muted, the safer default
  }

  voiceController.muted = startMuted;

  // The microphone follows the MUTE PREFERENCE -- not the panel, not a click.
  //
  // This has now been decided twice, in opposite directions, and both
  // decisions were correct on the evidence in front of them. The whole history
  // is kept because the next reader will otherwise re-run the argument.
  //
  // Until 5.4.1 an unmuted preference meant `await startVoice()` ran here, on
  // every page load, with no user gesture. A peer instrumented getUserMedia
  // before any page script and measured `gum_before_any_click: 1`. The
  // microphone was live for the lifetime of the TAB, and the close button did
  // not release it.
  //
  // That reframed two earlier findings rather than adding a third: the Google
  // Home heard at three metres, and a sentence spoken at a browser tab nobody
  // was looking at, were not captures during a voice turn. They were captures
  // by a microphone that had been open since the page loaded.
  //
  // 5.4.1 therefore tied the microphone's life to the command centre's life,
  // and #75 completed it by making dismiss() release the device.
  //
  // THE OWNER REVERSED THAT ON 2026-09-15. The measurements above are exactly
  // why the reversal had to be his and not ours -- they still stand, and this
  // change brings back the tab-lifetime microphone they describe.
  //
  // What he weighed them against is that the wake word had never once worked.
  // He reported "wake word doesnt work" and "the frontpage widget still
  // requires me to press the microphone twice", which are one bug seen twice:
  // with no arming at page load, nothing holds the microphone while the panel
  // is closed, so "Hey Frost" has no audio to be heard in and the level meter
  // has no level to draw. Blocking and unblocking the mic was not his
  // preference, it was the only arming path that existed.
  //
  // There is no arrangement in which a wake word is available and the
  // microphone is closed. He was told that plainly, told it means an open
  // device for the life of the tab while unmuted, and chose it.
  //
  // What replaces the panel as the protection:
  //
  //   1. `frost:muted` is now a real master switch. Muting calls suspend(),
  //      which releases the hub claim so the track can actually end -- see
  //      app.js. It previously called pause(), which silenced the worklet and
  //      kept the device: a control that claimed to turn the microphone off
  //      and did not. That is the one teardown path left, so it is load
  //      bearing rather than tidy.
  //   2. The load-time arm below runs ONLY when permission is ALREADY
  //      granted. A stored unmute is consent to use an already-granted
  //      device; it is not consent to be asked. A first-time visitor, or
  //      anyone who has revoked, gets no prompt out of a page load.
  //   3. The Admin default applies only without a saved browser preference.
  //      An explicit mute remains authoritative even when the default is on.
  //
  // `gum_before_any_click` will measure 1 again for an unmuted returning user.
  // That is the intended state, not a regression. The measurement was never
  // wrong, only the conclusion drawn from it, and what answers it now is
  // consent rather than timing.
  if (startMuted) {
    console.log('[Frost] Muted by default — microphone idle until enabled');
    // Say so on the surface, not just in the console.
    //
    // A peer measured a default first visit and found EVERY meter blank --
    // mic, wake and link all `''`. The cause was not the ordering inside
    // `_wakeWordStatus()`: it was that the meters are painted only from
    // `onStateChange`, and when Frost is muted the controller never
    // initialises, never emits, and the surface is never painted at all. So
    // reordering that function would have changed nothing, which is exactly
    // what they predicted and I had assumed otherwise.
    //
    // Only the wake row is written here, and that is deliberate. Blank means
    // NOT MEASURED, and mic and link genuinely are not measured on this path --
    // nothing has touched the device or opened a socket. Painting them `idle`
    // and `off` would manufacture a healthy-looking reading out of an absence,
    // which is the precise defect `micMeterValue` was rewritten to stop.
    //
    // `muted` is different in kind: it is a fact we KNOW, chose, and can act
    // on. A default-quiet state that renders identically to a broken one is the
    // whole problem this meter exists to solve, so the one state the user can
    // fix by clicking the button says so.
    if (surfaceEls) surfaceEls.wakeMeter.set('muted');
  }

  let voiceArmed = false;

  /**
   * The single arming path. Page load, panel open and unmute all come here.
   *
   * Converged deliberately. There used to be two routes with different
   * behaviour: the panel observer went through rearm() first, while app.js's
   * unmute called startVoice() directly and so never reached
   * resumeFromSuspend(). Two routes that have to agree is the shape that let
   * the suspended-detector bug in startVoice() stay invisible -- it was
   * unreachable from the route anyone tested.
   */
  async function armVoice() {
    if (voiceController.muted || voiceArmed) return voiceArmed;
    voiceArmed = true;
    // Cheap path first: a detector that was suspended by dismiss() or by mute
    // still has its three ONNX sessions loaded, so re-arming is a stream
    // acquire and a worklet attach rather than a model compile.
    if (await voiceController.rearm()) return true;
    if (!await startVoice()) {
      voiceArmed = false;
      return false;
    }
    return true;
  }

  /**
   * Arm at page load -- but only when permission is ALREADY granted.
   *
   * This must never reach getUserMedia. `startVoice()` has a `'prompt'` branch
   * that deliberately claims the device in order to raise the dialog, which is
   * right when a user has just clicked something and wrong when nobody touched
   * anything. Resolving the permission here keeps that branch unreachable from
   * a page load.
   *
   * `'prompt'` and `'denied'` both stay unarmed, and so does a browser with no
   * Permissions API: `permState` starts at `'prompt'` and only a successful
   * query can move it, so an unavailable or unsupported API fails closed.
   */
  async function armVoiceAtLoad() {
    if (voiceController.muted) return false;
    let permState = 'prompt';
    if (navigator.permissions) {
      try {
        const perm = await navigator.permissions.query({ name: 'microphone' });
        permState = perm.state;
      } catch {
        // Permissions API missing, or the microphone descriptor unsupported.
        // Stay at 'prompt' and do not arm.
      }
    }
    if (permState !== 'granted') {
      console.log(`[Frost] Not arming at load — microphone permission "${permState}"`);
      // Deliberately paints NOTHING onto the meters. Blank means NOT MEASURED,
      // and on this path nothing has touched the device or opened a socket.
      // Painting `idle` here would manufacture a healthy-looking reading out
      // of an absence, which is the defect `micMeterValue` exists to stop.
      return false;
    }
    return await armVoice();
  }

  /**
   * Re-read `voiceArmed` from the detector rather than assuming it.
   *
   * This was `disarmVoiceForPanel()`: an unconditional `voiceArmed = false`,
   * which is an intention rather than an observation and is now wrong in both
   * directions. Closing the panel no longer releases anything for an unmuted
   * user, so clearing the flag would leave the next open "re-arming" a
   * detector that never stopped; and a muted dismiss really does suspend, so
   * never clearing it would be wrong too.
   *
   * `suspended` is the detector's own account of itself -- the same reason
   * resumeListening() reads `running` instead of trusting the call it just
   * made.
   */
  function syncVoiceArmed() {
    // activeTrigger(), not `.wakeWordDetector`: in speech-then-confirm mode
    // that field is null, so reading it directly would report the microphone
    // as disarmed while the pre-listener is holding it open -- a mic button
    // contradicting the device, which is the exact class of defect the
    // `suspended` read below exists to prevent.
    const d = voiceController.activeTrigger();
    voiceArmed = !!(d && !d.suspended);
  }

  /**
   * Mute -- the ONLY path that closes the device, now that the panel does not.
   *
   * Lives here rather than in app.js's button handler for two reasons. It has
   * to clear `voiceArmed`, which is scoped to this function and unreachable
   * from there; without that, unmute would hit armVoice()'s
   * already-armed guard, return true over a suspended detector, and light the
   * mic button on a microphone that is off. And keeping arm and disarm in one
   * place is what stops them drifting apart again.
   *
   * suspend(), not pause(). pause() sets `running = false` and stops the
   * worklet but never disconnects it and never releases AUDIO_CONSUMER_ID, so
   * the hub keeps its claim and the device stays open. As the last remaining
   * teardown path in the whole controller, a mute that only silences the
   * worklet would mean the microphone is open from page load until the tab
   * closes, with a button claiming otherwise.
   */
  function muteVoice() {
    voiceController.muted = true;
    voiceController.stopCapture();
    // Suspends WHICHEVER trigger is armed. Mute is the master switch and the
    // only remaining teardown path, so a mute that reached one trigger and
    // not the other would leave the microphone open for the life of the tab
    // with the button claiming it was off.
    voiceController._suspendTriggerSources();
    voiceController._setState('isListening', false);
    syncVoiceArmed();
  }

  // Its own observer, deliberately not folded into the modes observer above.
  //
  // Two reasons. The modes observer runs `syncPanel()` immediately at wiring
  // time, before `voiceArmed` is initialised -- reaching it from there would
  // be a temporal dead zone throw on every page load. And the concerns are
  // genuinely separate: one derives a visual mode, the other owns a hardware
  // device. Coupling them would mean a future change to mode derivation could
  // silently change when the microphone opens.
  if (typeof MutationObserver === 'function') {
    let wasOpen = panel.classList.contains('open');
    new MutationObserver(() => {
      const open = panel.classList.contains('open');
      if (open === wasOpen) return;
      wasOpen = open;
      if (open) armVoice();
      else syncVoiceArmed();
    }).observe(panel, { attributes: true, attributeFilter: ['class'] });

    // If the panel is somehow already open at wiring time, arm to match it
    // rather than waiting for a transition that has already happened.
    if (wasOpen) armVoice();
  }

  // Arm at page load when the stored preference allows it.
  //
  // Placed after the arming functions and the observer rather than beside the
  // `startMuted` branch above, and that is not cosmetic: `voiceArmed` is a
  // `let` in the same scope, so calling into armVoice() from higher up would
  // be a temporal dead zone throw on every page load. The observer's own
  // comment records the same hazard.
  //
  // This is the line that makes the wake word reachable without a click, and
  // therefore the line that turns the energy corpus on: v5.20.0 ships the
  // collection path but nothing has ever armed to feed it.
  try {
    voiceController.setOutputMuted(localStorage.getItem('frost:audio-muted') === 'true');
  } catch (_) {
    voiceController.setOutputMuted(false);
  }
  if (!startMuted) armVoiceAtLoad();

  window.Frost = { voiceController, config: VOICE_CONFIG, startVoice, armVoice, muteVoice,
    registerCodeWorkspace: surfaceEls?.registerCodeWorkspace,
    registerCameraWidget: surfaceEls?.registerCameraWidget };
  if (VOICE_CONFIG.OPENCLAW_BROWSER_TALK) {
    const history = window._frostTalkHistorySnapshot?.();
    if (history) voiceController.reconcileTalkHistory(history.id, history.messages).catch(error => {
      console.error('[Frost] Talk recovery failed:', error);
      voiceController.onError('⚠');
    });
  }
  const clearSignedOutSurface = event => {
    if (event.detail?.authenticated) return;
    document.removeEventListener('snfx-auth', clearSignedOutSurface);
    resetAssistantDelta();
    modes.setEnabled?.(false);
    surfaceEls?.surface.remove();
    surfaceEls?.scrim.remove();
    surfaceEls?.floatingHost.remove();
    heardEl?.remove();
    disposeVisualAudio();
  };
  document.addEventListener('snfx-auth', clearSignedOutSurface);
  console.log('[Frost] Voice integration ready');

  // The main page navigates to the command centre on wake. Consume that wake
  // only after this page has built the panel and voice controller, then clear
  // it before speaking so refreshes and duplicate startup work cannot greet
  // twice.
  let wakeHandoffPending = false;
  let wakeHandoffProfile = '';
  if (document.body?.dataset.frostStandalone === 'true') {
    try {
      wakeHandoffPending = window.sessionStorage.getItem(wakeHandoffKey) === 'pending';
      if (wakeHandoffPending) {
        wakeHandoffProfile = window.sessionStorage.getItem(wakeHandoffKey + ':profile') || '';
        window.sessionStorage.removeItem(wakeHandoffKey);
        window.sessionStorage.removeItem(wakeHandoffKey + ':profile');
      }
    } catch {
      wakeHandoffPending = false;
    }
  }
  if (wakeHandoffPending) {
    openWakePanel(wakeHandoffProfile);
  }
}

function waitForElement(selector, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const el = document.querySelector(selector);
    if (el) return resolve(el);

    const observer = new MutationObserver(() => {
      const el = document.querySelector(selector);
      if (el) {
        observer.disconnect();
        resolve(el);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    setTimeout(() => {
      observer.disconnect();
      reject(new Error('Element not found: ' + selector));
    }, timeout);
  });
}
