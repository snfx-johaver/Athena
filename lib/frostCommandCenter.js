'use strict';

// Frost Command Center feature flag.
//
// The whole 5.0 surface hangs off this one boolean. It exists so that 5.0 can
// be deployed to production with the new experience completely dormant, then
// enabled deliberately once it has been watched in place -- and disabled again
// in seconds, without a redeploy, if it misbehaves.
//
// Three rules this module exists to enforce:
//
//   1. DEFAULT OFF. Unlike lib/ttsProvider.js's resolveFrostEnabled -- which
//      defaults ON because Frost's voice already shipped and merging must not
//      silently mute it -- this defaults OFF. Nothing about 5.0 has been seen
//      by a real user yet, so the safe default is the old behaviour.
//
//   2. SERVER-SIDE ONLY. There is deliberately no query-parameter or header
//      override. A `?frostCommandCenter=1` escape hatch would be convenient for
//      me and a liability for the owner: it makes an unreviewed interface
//      reachable by anyone who guesses the parameter, and it means the flag no
//      longer answers the question "what are my visitors seeing?". If you want
//      it on, turn it on.
//
//   3. A STORED `false` MUST WIN. `settings.x || process.env.X || default` is
//      the obvious idiom and it is broken for booleans -- a stored `false` is
//      falsy, so it falls through to the env var and then to the default, and
//      switching the feature off in the admin UI does nothing whatsoever. The
//      resolver below takes the first DEFINED candidate, including `false`.
//
// Precedence is settings-first, on purpose. The env var is the deployment's
// baseline; the admin toggle is the live control. The owner is asleep more
// often than he is at a shell prompt, and the thing he can reach from a phone
// should be the thing that wins.

const { parseFlag } = require('./ttsProvider');

// The single source of truth for the flag's name. Referenced by the settings
// schema, the env parsing, the docs and the tests, so a rename cannot leave
// half the system reading a key nobody writes.
const FLAG_ENV = 'FROST_COMMAND_CENTER_ENABLED';
const FLAG_SETTING = 'frostCommandCenterEnabled';

// Defaults OFF. See rule 1 above. This is the one line most likely to be
// "helpfully" flipped during a later cleanup; it is load-bearing.
const DEFAULT_ENABLED = false;

function resolveCommandCenterEnabled(...candidates) {
  for (const candidate of candidates) {
    const parsed = parseFlag(candidate);
    if (parsed !== undefined) return parsed;
  }
  return DEFAULT_ENABLED;
}

// Reads the flag from a settings object and the environment.
//
// `settings` is whatever the caller has to hand -- the parsed settings.json,
// its integrations sub-object, or nothing at all. Callers should not have to
// know which, and must never crash the page because settings failed to load.
function isCommandCenterEnabled(settings, env) {
  const source = settings && typeof settings === 'object' ? settings : {};
  const environment = env && typeof env === 'object' ? env : process.env;
  return resolveCommandCenterEnabled(
    source[FLAG_SETTING],
    source.integrations ? source.integrations[FLAG_SETTING] : undefined,
    environment[FLAG_ENV],
  );
}

// The payload handed to the browser.
//
// Deliberately minimal. This is public, unauthenticated data on every page
// load, so it carries the flag and nothing else -- no URLs, no model names, no
// hints about what is behind the flag. The audit for this release already found
// one internal LAN address being handed to browsers through a sibling endpoint
// (`sttUrl` in /api/ai/config); the fix is not to repeat the pattern here.
function publicFlagPayload(settings, env) {
  return { enabled: isCommandCenterEnabled(settings, env) };
}

// Normalises a value on its way INTO settings.json from the admin UI.
//
// Returns `undefined` for anything that is not a recognisable boolean, and the
// caller is expected to delete the key rather than store the garbage. Storing
// an uninterpretable value would leave the flag permanently stuck on whatever
// the default is, with an admin toggle that appears to work and does nothing.
function normaliseFlagForStorage(value) {
  return parseFlag(value);
}

module.exports = {
  FLAG_ENV,
  FLAG_SETTING,
  DEFAULT_ENABLED,
  resolveCommandCenterEnabled,
  isCommandCenterEnabled,
  publicFlagPayload,
  normaliseFlagForStorage,
};
