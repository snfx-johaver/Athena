// ---------------------------------------------------------------------------
// One failure-message renderer, shared by BOTH chat surfaces.
// ---------------------------------------------------------------------------
//
// This used to live inside app.js's IIFE, which meant the typed surface had an
// honest, status-aware message and the spoken surface had one sentence:
// "Chat failed. See the console for details." The server sends `provider` and
// `reason: 'not_configured'` on a 424 and a 401 on an expired session;
// VoiceController.js read the status, threw it away, and rendered the same
// string for all of them. An ordinary logout therefore looked like a voice
// fault, which cost real diagnostic time.
//
// Extracted rather than copied. A second renderer is exactly the divergence
// the voice/text merge exists to end, and duplicating it here would have meant
// shipping the divergence one file earlier.
//
// WHY A CLASSIC SCRIPT WITH A DUAL EXPORT, and not an ES module: app.js is
// loaded as a classic script and cannot `import`, while VoiceController.js is
// an ES module. A classic script that assigns to `window` is readable from
// both, and `module.exports` makes it testable from Node. This is the same
// shim FrostState.js already uses for the same reason -- it is the established
// bridge in this codebase, not a new pattern.
// ---------------------------------------------------------------------------
(function () {
  'use strict';

  // Display names for the chat providers. Shared because the failure message
  // needs them and the picker needs them, and two copies of a label map is how
  // the two surfaces start calling the same backend different things.
  var PROVIDER_LABELS = {
    local: '\u{1F3E0} Local',
    openai: '\u{1F7E2} OpenAI',
    anthropic: '\u{1F7E3} Anthropic',
    hermes: '\u{1FABD} Hermes',
    openclaw: '\u{1F9CA} OpenClaw',
    'openclaw-talk': '\u{1F399}\u{FE0F} OpenClaw Talk Agent',
  };

  // The emoji prefix is stripped for prose: "Sorry, OpenClaw isn't configured"
  // reads as a sentence, "Sorry, 🧊 OpenClaw isn't configured" does not.
  function providerProse(provider) {
    return (PROVIDER_LABELS[provider] || provider).replace(/^[^\s]+\s/, '');
  }

  // status  — HTTP status, or null/undefined when fetch itself rejected
  // reason  — the server's machine-readable reason, e.g. 'not_configured'
  // provider— which provider the server was talking about
  //
  // `spoken` selects wording for the voice surface. The FACTS are identical on
  // both surfaces -- same status, same reason, same provider, same distinctions
  // drawn in the same order. Only the instruction differs, because "Pick
  // another provider below" names a control that is not on screen during a
  // spoken turn, and telling someone to click something they cannot see is its
  // own small dishonesty. If that ever stops being true, delete the flag.
  function chatFailureMessage(status, reason, provider, spoken, detail, stage, language) {
    if (arguments.length >= 7 && language !== 'en' && language !== 'nl') return '⚠';
    if (language === 'nl') {
      if (status === 401 || status === 403) return 'Je sessie is verlopen. Meld je opnieuw aan.';
      if (stage === 'routing') {
        var classificationNl = reason === 'invalid_intent_classification'
          ? 'kon dit verzoek niet veilig classificeren'
          : reason === 'routing_timeout' ? 'duurde te lang' : 'is niet beschikbaar';
        return 'De routering ' + classificationNl + '. Er is geen antwoord aangevraagd en niets uitgevoerd.';
      }
      var serviceNl = provider ? providerProse(provider) : 'De geselecteerde modelservice';
      if (reason === 'empty_response') return serviceNl + ' gaf een leeg antwoord.';
      if (reason === 'incomplete_stream') return serviceNl + ' brak het antwoord voortijdig af.';
      if ('context_overflow' === reason) {
        return serviceNl + ' kon het verzoek en de vereiste instructies niet verwerken. Probeer een korter verzoek.';
      }
      if (reason === 'tool_timeout') return 'Het hulpmiddel heeft niet op tijd geantwoord.';
      if (reason === 'synthesis_timeout') return 'Het verwerken van de resultaten duurde te lang.';
      if (reason === 'synthesis_failed' || reason === 'synthesis_unavailable') {
        return 'Ik kon de opgehaalde resultaten niet verwerken tot een antwoord.';
      }
      if (['timeout', 'model_timeout', 'tool_timeout', 'synthesis_timeout'].indexOf(reason) !== -1) {
        return serviceNl + ' heeft niet op tijd geantwoord.';
      }
      if (reason === 'upstream_error' || reason === 'malformed_stream') {
        return serviceNl + ' gaf een antwoord dat niet kon worden voltooid.';
      }
      if (status === 424 && reason === 'not_configured' && provider) {
        return serviceNl + ' is niet ingesteld. Controleer de instellingen.';
      }
      if (status === 424 && reason === 'model_not_configured') {
        return 'Er is geen lokaal chatmodel ingesteld. Kies een beschikbaar model in de instellingen.';
      }
      if (status === 424 && reason === 'model_unavailable') {
        return 'Het ingestelde lokale chatmodel is niet beschikbaar. Controleer de instellingen.';
      }
      if (status === 424 && provider) return serviceNl + ' is momenteel niet bereikbaar (fout 424).';
      if (status === 502 || status === 503 || status === 504) {
        return serviceNl + ' kon het verzoek niet voltooien (fout ' + status + ').';
      }
      if (status) return 'Het chatverzoek is mislukt (fout ' + status + ').';
      if (typeof reason === 'string' && /^[a-z0-9_]{3,64}$/.test(reason)) {
        return serviceNl + ' kon het verzoek niet voltooien.';
      }
      return 'De server is niet bereikbaar. Controleer je verbinding.';
    }
    if (status === 401 || status === 403) {
      return spoken
        ? 'Your session expired. Sign in again to keep talking.'
        : 'Your session expired. Sign in again to keep chatting.';
    }
    if (stage === 'routing') {
      var classification = reason === 'invalid_intent_classification'
        ? 'could not classify that request safely'
        : reason === 'routing_timeout' ? 'timed out' : 'is unavailable';
      var routingReason = typeof reason === 'string' && /^[a-z0-9_]{3,64}$/.test(reason)
        ? ' (reason: ' + reason + ')' : status ? ' (error ' + status + ')' : '';
      return 'Sorry, request routing ' + classification + '. No answer was requested and nothing was executed.' + routingReason;
    }
    if (reason === 'empty_response' || reason === 'incomplete_stream') {
      const service = provider ? providerProse(provider) : 'The selected model service';
      return 'Sorry, ' + service + (reason === 'empty_response'
        ? ' returned an empty response.'
        : ' ended the response before it completed.') + ' Try again shortly.';
    }
    if (reason === 'context_overflow') {
      const service = provider ? providerProse(provider) : 'The selected model service';
      return 'Sorry, ' + service + ' could not fit the request and required runtime guidance '
        + 'within the selected model context window. Try a shorter request; if the problem '
        + 'persists, ask an administrator to review the runtime guidance.';
    }
    if (reason === 'tool_timeout') return 'The tool did not respond in time.';
    if (reason === 'synthesis_timeout') return 'Result synthesis did not respond in time.';
    if (reason === 'synthesis_failed' || reason === 'synthesis_unavailable') {
      return 'I could not synthesize the retrieved results into an answer.';
    }
    var timedOut = ['timeout', 'model_timeout'].indexOf(reason) !== -1;
    if (timedOut || reason === 'upstream_error' || reason === 'malformed_stream') {
      const service = provider ? providerProse(provider) : 'The selected model service';
      return 'Sorry, ' + service + (timedOut
        ? ' timed out before the response completed.'
        : ' returned a response that could not be completed.') + ' Try again shortly.';
    }
    if (status === 424 && reason === 'not_configured' && provider) {
      return spoken
        ? 'Sorry, ' + providerProse(provider) + ' isn\'t configured right now, '
          + 'so I can\'t answer. Check the voice chat backend in settings.'
        : 'Sorry, ' + providerProse(provider) + ' isn\'t configured right now. '
          + 'Pick another provider below.';
    }
    if (status === 424 && reason === 'model_not_configured') {
      return 'No local chat model is configured. Choose an installed chat model in Admin > Integrations.';
    }
    if (status === 424 && reason === 'model_unavailable') {
      return spoken
        ? 'Sorry, the configured local chat model is not installed right now. '
          + 'Check the voice chat model in settings.'
        : 'Sorry, the configured local chat model is not installed right now. '
          + 'Choose an available local model in settings.';
    }
    if (status === 424 && provider) {
      return spoken
        ? 'Sorry, ' + providerProse(provider) + ' is unreachable right now. '
          + 'Try again shortly.'
        : 'Sorry, ' + providerProse(provider) + ' is unreachable right now '
          + '(error 424). Pick another provider or try again shortly.';
    }
    if (status === 502 || status === 503 || status === 504) {
      const service = provider ? providerProse(provider) : 'The selected model service';
      return 'Sorry, ' + service + ' could not complete that request (error ' + status + '). Try again shortly.';
    }
    if (status) {
      return 'Sorry, the chat request failed (error ' + status + ').';
    }
    // A stream error event carries the server's own machine reason. Showing it
    // is more honest than claiming the server was unreachable when it answered.
    if (typeof reason === 'string' && /^[a-z0-9_]{3,64}$/.test(reason)) {
      const service = provider ? providerProse(provider) : 'The selected model service';
      const note = arguments.length < 7 && typeof detail === 'string' && detail.trim()
        ? ' ' + detail.trim().replace(/[.]*$/, '.') : '';
      return 'Sorry, ' + service + ' could not complete that request.' + note + ' (reason: ' + reason + ')';
    }
    // No status at all means fetch itself rejected, so no response ever
    // arrived. From here that is indistinguishable between a dead server and a
    // dead network, and saying so is more honest than picking one.
    return 'Sorry, I couldn\'t reach the server. Check your connection and try again.';
  }

  var api = {
    PROVIDER_LABELS: PROVIDER_LABELS,
    providerProse: providerProse,
    chatFailureMessage: chatFailureMessage,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.SNFXChatFailure = api;
  }
})();
