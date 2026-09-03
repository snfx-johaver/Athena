import { VoiceController } from './VoiceController.js?v=6';
import { VOICE_CONFIG, loadVoiceConfig } from './config.js?v=3';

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

(async function initFrostVoice() {
  const isAuthenticated = await checkAuth();

  if (isAuthenticated) {
    await loadVoiceConfig(); // Load model config from admin integrations
    await setupVoice();
  }

  // Also listen for login events dispatched by the site
  document.addEventListener('snfx-auth', async (e) => {
    if (e.detail && e.detail.authenticated && !window.Frost) {
      await loadVoiceConfig();
      await setupVoice();
    }
  });
})();

function checkAuth() {
  return fetch('/api/auth/check')
    .then(r => r.json())
    .then(data => !!data.authenticated)
    .catch(() => false);
}

// Helper: append a full message to the chat panel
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
function appendDeltaToChat(panel, delta) {
  const messagesEl = panel.querySelector('.frost-messages');
  if (!messagesEl) return;

  if (!_currentAssistantMsg || !messagesEl.contains(_currentAssistantMsg)) {
    _currentAssistantMsg = document.createElement('div');
    _currentAssistantMsg.className = 'frost-msg frost-msg-assistant';
    messagesEl.appendChild(_currentAssistantMsg);
  }
  _currentAssistantMsg.textContent += delta;
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

// Reset assistant message accumulator when a new response starts
function resetAssistantDelta() {
  _currentAssistantMsg = null;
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

  const statusEl = panel.querySelector('.frost-header-status');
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
  const ModesCtor = (typeof window !== 'undefined' && window.FrostModes) || null;
  const stateFromFlags = (typeof window !== 'undefined'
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
  function buildCommandCenterSurface() {
    if (!commandCenterEnabled || !document.body) return null;
    if (document.querySelector('.frost-cc-surface')) return null;

    const scrim = document.createElement('div');
    scrim.className = 'frost-cc-scrim';

    const surface = document.createElement('div');
    surface.className = 'frost-cc-surface';
    surface.setAttribute('role', 'region');
    surface.setAttribute('aria-label', 'Frost command centre');
    // Hidden from assistive tech until it is actually the active mode. The CSS
    // uses visibility, which already removes it from the accessibility tree,
    // but aria-hidden is what a screen reader honours if the stylesheet fails
    // to load -- and a stylesheet failing is exactly when you do not want a
    // full invisible interface announced over the real page.
    surface.setAttribute('aria-hidden', 'true');

    const main = document.createElement('div');
    main.className = 'frost-cc-main';

    const state = document.createElement('div');
    state.className = 'frost-cc-state';
    state.setAttribute('data-state', 'idle');
    // Polite, not assertive: this narrates Frost's own status. Assertive would
    // interrupt a screen reader mid-sentence every time the state changed,
    // several times per turn.
    state.setAttribute('aria-live', 'polite');
    state.textContent = 'Idle';

    main.appendChild(state);

    // The rail is created EMPTY and stays empty. `.frost-cc-rail:empty` hides
    // it and collapses the grid to a single column, so it costs nothing until
    // something real fills it.
    //
    // Nothing does yet, and that is deliberate rather than unfinished: there
    // is an openclaw container on the NAS but server.js has no integration
    // with it, so any "recent activity" shown here would be invented. An empty
    // panel with a heading reads as broken; an absent one reads as absent.
    const rail = document.createElement('div');
    rail.className = 'frost-cc-rail';

    surface.appendChild(main);
    surface.appendChild(rail);
    document.body.appendChild(scrim);
    document.body.appendChild(surface);

    return { surface, scrim, state };
  }

  const surfaceEls = buildCommandCenterSurface();

  function reportVoiceState(state) {
    if (!stateFromFlags) return;
    const name = stateFromFlags(state);
    modes.setVoiceState(name);
    if (surfaceEls) {
      surfaceEls.state.setAttribute('data-state', name);
      surfaceEls.state.textContent = name.charAt(0).toUpperCase() + name.slice(1);
    }
  }

  if (surfaceEls) {
    modes.onChange((mode) => {
      surfaceEls.surface.setAttribute(
        'aria-hidden', mode === 'command-center' ? 'false' : 'true'
      );
    });
  }

  const voiceController = new VoiceController(VOICE_CONFIG, {
    onStateChange: (state) => {
      // Mode first, and outside the statusEl guard. The status element is
      // optional; the mode is not, and hanging it off `if (!statusEl) return`
      // would mean a missing element silently disables the whole 5.0 surface.
      reportVoiceState(state);

      if (!statusEl) return;
      const mic = panel.querySelector('.frost-mic-btn');
      const micIcon = panel.querySelector('.frost-mic-icon');

      if (state.isSpeaking) {
        statusEl.textContent = '🔊 Speaking...';
        if (mic) mic.classList.add('active');
        if (window._frostSetSpeaking) window._frostSetSpeaking(true);
        if (window._frostSetListening) window._frostSetListening(false);
      } else if (state.isProcessing) {
        statusEl.textContent = '⚡ Processing...';
        if (mic) mic.classList.add('active');
        if (window._frostSetSpeaking) window._frostSetSpeaking(false);
        if (window._frostSetListening) window._frostSetListening(false);
      } else if (state.isRecording) {
        statusEl.textContent = '🎙️ Listening...';
        if (mic) mic.classList.add('active');
        if (micIcon) micIcon.textContent = '⏹️';
        if (window._frostSetListening) window._frostSetListening(true);
        if (window._frostSetSpeaking) window._frostSetSpeaking(false);
        resetAssistantDelta(); // New turn — next response gets fresh message
      } else if (state.conversationActive) {
        statusEl.textContent = '⏳ Waiting for Frost...';
        if (mic) mic.classList.add('active');
      } else {
        statusEl.textContent = 'Online — LocalAI';
        if (mic) mic.classList.remove('active');
        if (micIcon) micIcon.textContent = '🎙️';
        if (window._frostSetSpeaking) window._frostSetSpeaking(false);
        if (window._frostSetListening) window._frostSetListening(false);
        if (window._frostSetAudioLevel) window._frostSetAudioLevel(0);
      }
    },

    onWakeWord: () => {
      // Open the chat panel on wake word
      if (panel && orb) {
        panel.classList.add('open');
        orb.style.opacity = '0';
        orb.style.transform = 'scale(0.5)';
        orb.style.pointerEvents = 'none';
      }
      voiceController.conversationActive = true;
      if (window._frostSetSpeaking) window._frostSetSpeaking(true);
      if (statusEl) statusEl.textContent = '✨ Wake detected!';

      // Speak a greeting, then start listening for user input
      voiceController.speak('Hey! What can I help you with?');
    },

    onTranscript: (text) => {
      if (!text || text === '[BLANK_AUDIO]') {
        return; // Realtime pipeline handles silence via VAD
      }
      // Display user transcript in chat (for both realtime and HTTP fallback)
      appendMessageToChat(panel, 'user', text);
    },

    onResponse: (textDelta) => {
      // Realtime pipeline streams text — append to assistant message
      appendDeltaToChat(panel, textDelta);
    },

    onError: (msg) => {
      console.warn('[Frost]', msg);
      if (statusEl) {
        statusEl.textContent = '⚠️ ' + msg;
        setTimeout(() => { statusEl.textContent = 'Online — LocalAI'; }, 5000);
      }
      voiceController.conversationActive = false;
      const mic = panel.querySelector('.frost-mic-btn');
      const micIcon = panel.querySelector('.frost-mic-icon');
      if (mic) mic.classList.remove('active');
      if (micIcon) micIcon.textContent = '🎙️';
    },

    onAudioLevel: (level) => {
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

  // When panel mic is clicked, start continuous conversation mode
  if (micBtn) {
    micBtn.addEventListener('click', (e) => {
      e.stopImmediatePropagation(); // Prevent app.js mic handler from firing
      voiceTriggered = true;

      if (voiceController.conversationActive) {
        // Stop conversation
        voiceController.conversationActive = false;
        voiceController.stopRecording();
        voiceController.resumeListening();
        if (statusEl) statusEl.textContent = 'Online';
        const micIcon = micBtn.querySelector('.frost-mic-icon');
        if (micIcon) micIcon.textContent = '🎙️';
        micBtn.classList.remove('active');
      } else {
        // Start continuous conversation
        voiceController.conversationActive = true;
        // Pre-create AudioContext during user gesture to avoid autoplay blocks
        if (!voiceController.ttsAudioContext || voiceController.ttsAudioContext.state === 'closed') {
          voiceController.ttsAudioContext = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (voiceController.ttsAudioContext.state === 'suspended') {
          voiceController.ttsAudioContext.resume();
        }
        if (statusEl) statusEl.textContent = '🎙️ Listening...';
        micBtn.classList.add('active');
        const micIcon = micBtn.querySelector('.frost-mic-icon');
        if (micIcon) micIcon.textContent = '⏹️';
        voiceController.startRecording();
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
    const syncPanel = () => modes.setPanelOpen(panel.classList.contains('open'));
    new MutationObserver(syncPanel).observe(panel, {
      attributes: true,
      attributeFilter: ['class'],
    });
    syncPanel();
  }

  // When the chat panel closes, end conversation but keep wake word alive
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      voiceController.conversationActive = false;
      voiceController.endRealtimeSession();
      voiceController.stopRecording();
      voiceController.resumeListening();
      // Leaving the command centre is an explicit dismissal. Without this the
      // request flag survives the close and the next wake word reopens into a
      // full-screen view the user just dismissed.
      modes.setCommandCenterRequested(false);
    });
  }

  // Listen for completed chat responses (dispatched by app.js after streaming finishes)
  // Speak responses only when NOT in active voice conversation (voice mode handles its own TTS)
  document.addEventListener('frost-response', (e) => {
    if (voiceController.conversationActive) return; // Voice pipeline handles TTS + sync
    if (e.detail && e.detail.text) {
      voiceTriggered = false;
      const clean = e.detail.text
        .replace(/```[\s\S]*?```/g, '')
        .replace(/<[^>]+>/g, '')
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/#{1,6}\s*/g, '')
        .trim();
      if (clean) {
        voiceController.speak(clean);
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
    // Already initialised: just un-pause the detector.
    if (voiceController.wakeWordDetector) {
      voiceController.muted = false;
      voiceController.resumeListening();
      return true;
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
        return true;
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
          return true;
        } catch (e) {
          console.warn('[Frost] Mic permission denied:', e.message);
        }
      }
    } catch (e) {
      console.warn('[Frost] Voice initialization failed:', e.message);
    }
    return false;
  }

  // --- Frost is MUTED by default. Nothing opens the microphone until the listener
  // is explicitly enabled, so a first-time visitor gets no permission prompt and
  // no always-on mic. The preference persists once it is changed. ---
  const FROST_MUTE_KEY = 'frost:muted';
  let startMuted = true;
  try {
    startMuted = localStorage.getItem(FROST_MUTE_KEY) !== 'false';
  } catch {
    // storage unavailable (private mode) — stay muted, the safer default
  }

  voiceController.muted = startMuted;
  if (!startMuted) {
    await startVoice();
  } else {
    console.log('[Frost] Muted by default — microphone idle until enabled');
  }

  window.Frost = { voiceController, config: VOICE_CONFIG, startVoice };
  console.log('[Frost] Voice integration ready');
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
