'use strict';

/**
 * What the publish worker should do with a stored OAuth token — decided BEFORE
 * the network call, from data we already hold.
 *
 * --- WHY THIS EXISTS ---
 * lib/oauthAccountStatus.js already made the token's remaining life legible in
 * the admin badge, with degrees rather than a boolean. The badge is honest. The
 * WORKER was not, and the worker is the thing that actually fails at 02:00 when
 * a scheduled post fires.
 *
 * social/queue.js used to read:
 *
 *     if (account.token_expires_at && new Date(account.token_expires_at) < new Date()) {
 *       const refreshed = await provider.refreshToken(account.refresh_token || account.access_token);
 *
 * Three separate untruths in four lines, each of which this module exists to
 * remove:
 *
 *   1. IT ATTEMPTS A REFRESH THAT CANNOT WORK. `refresh_token` is NULL for this
 *      LinkedIn account and always will be: LinkedIn issues refresh tokens only
 *      to approved Marketing Developer Platform partners. The `|| account.access_token`
 *      fallback therefore posts the EXPIRED ACCESS TOKEN to the token endpoint
 *      as if it were a refresh token. LinkedIn rejects it, and the operator is
 *      told "Token refresh failed" — which names a mechanism this application
 *      does not have. That is worse than a generic error: a generic error sends
 *      you looking, this one sends you looking in the wrong place. Renewal is a
 *      manual trip through the consent screen, by a human, in a browser. The
 *      only correct machine behaviour is to say so.
 *
 *   2. A RETRY CANNOT HELP, BUT FIVE WERE SCHEDULED. The queue retries five
 *      times with exponential backoff from 30s. An expired token does not
 *      un-expire over eight minutes, so every one of those attempts is a
 *      guaranteed failure that delays the honest verdict and re-hammers a
 *      third-party endpoint. Refusal here is marked `permanent` so the caller
 *      can stop the cycle at attempt one.
 *
 *   3. AN UNPARSEABLE EXPIRY READ AS HEALTHY. `new Date('not-a-date') < new Date()`
 *      is `false`, because every comparison with NaN is false. So a corrupt
 *      token_expires_at took the SAME branch as a comfortably valid one and the
 *      post was attempted with no check at all. A NULL expiry did likewise, via
 *      the `account.token_expires_at &&` short-circuit. This is the exact shape
 *      tests/tts-provider-health.js and tests/frost-error-honesty.js exist to
 *      forbid — a probe that cannot tell, reporting that everything is fine.
 *
 * --- WHY "UNKNOWN" STILL PUBLISHES ---
 * Refusing to publish on an unknown expiry would be the naive reading of the
 * honesty rule, and it would be wrong. The token may well be live; blocking a
 * post on the absence of a date invents an outage. The honesty rule says a
 * probe must not CLAIM a verdict it does not have, not that it must assume the
 * worst. So the decision is `publish` with `verified: false`, and if the post
 * then fails on authentication, describePublishFailure below is what keeps the
 * resulting message honest. Attempt, but do not pretend the attempt was vetted.
 *
 * --- WHAT IS DELIBERATELY NOT DONE ---
 * No automatic renewal, anywhere. Not because it is hard but because it is not
 * available to this application. Code that appeared to renew would be the most
 * expensive lie in the file.
 *
 * @see lib/oauthAccountStatus.js — the states and the injectable clock reused here.
 * @see lib/oauthTokenError.js — the closed-set pattern describePublishFailure follows.
 */

const { summariseOAuthAccount, STATES } = require('./oauthAccountStatus');

const ACTIONS = Object.freeze({
  PUBLISH: 'publish',
  REFRESH: 'refresh',
  REFUSE: 'refuse',
});

// Stable machine-readable reasons. The UI and the tests key off these; the
// prose in `message` is for the human and may be reworded freely.
const REASONS = Object.freeze({
  OK: 'token_live',
  EXPIRING: 'token_expiring',
  UNKNOWN_EXPIRY: 'token_expiry_unknown',
  EXPIRED_NO_REFRESH: 'token_expired_no_refresh',
  EXPIRED_REFRESHABLE: 'token_expired_refreshable',
  NOT_LINKED: 'account_not_linked',
});

// The one code the scheduling warning ever carries. Stable because the admin
// UI keys off it; the prose in `message` is for the human and may be reworded.
const SCHEDULE_WARNING_CODE = 'schedule_after_token_expiry';

function providerLabel(provider) {
  if (provider === 'linkedin') return 'LinkedIn';
  if (provider === 'instagram') return 'Instagram';
  return typeof provider === 'string' && provider ? provider : 'the provider';
}

/**
 * True only for a refresh token we could actually send.
 *
 * The access token is NOT an acceptable substitute, which is the whole point:
 * the previous `account.refresh_token || account.access_token` is what turned
 * "we cannot renew this" into "renewal failed".
 */
function hasUsableRefreshToken(account) {
  return Boolean(account)
    && typeof account.refresh_token === 'string'
    && account.refresh_token.trim() !== '';
}

function formatDay(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

/**
 * Decide what to do with this account's token, now.
 *
 * @param {object|null} account  a social_accounts row (or null when unlinked)
 * @param {number|Date} now      reference time, injected so this is testable
 *                                without waiting for October
 * @param {string} provider      'linkedin' | 'instagram' | ...
 * @returns {{action:string, reason:string, state:string, permanent:boolean,
 *            verified:boolean, message:string, expiresAt:string|null,
 *            expiresInDays:number|null}}
 *
 * `verified` is the honesty flag, and it is deliberately NOT the same as
 * `action === 'publish'`: a comfortably valid token and an unrecorded expiry
 * both publish, and only one of them was checked.
 */
function decidePublishToken(account, now = Date.now(), provider = 'linkedin') {
  const name = providerLabel(provider);
  const summary = summariseOAuthAccount(account || null, now);

  const base = {
    state: summary.state,
    expiresAt: summary.expiresAt,
    expiresInDays: summary.expiresInDays,
  };

  if (summary.state === STATES.NOT_LINKED) {
    return {
      ...base,
      action: ACTIONS.REFUSE,
      reason: REASONS.NOT_LINKED,
      permanent: true,
      verified: true,
      message: `No connected ${name} account. Link ${name} in the admin panel, then retry this post.`,
    };
  }

  if (summary.state === STATES.EXPIRED) {
    // The only branch where a refresh is even considered, and it is considered
    // ONLY on a real refresh token. Kept alive because Instagram does issue
    // them and because a future MDP approval would give LinkedIn one too —
    // deleting the path would be a different kind of dishonesty.
    if (hasUsableRefreshToken(account)) {
      return {
        ...base,
        action: ACTIONS.REFRESH,
        reason: REASONS.EXPIRED_REFRESHABLE,
        permanent: false,
        verified: true,
        message: `${name} access token expired; a refresh token is stored, so renewal will be attempted.`,
      };
    }
    const on = formatDay(summary.expiresAt);
    return {
      ...base,
      action: ACTIONS.REFUSE,
      reason: REASONS.EXPIRED_NO_REFRESH,
      permanent: true,
      verified: true,
      message:
        `${name} access token expired${on ? ` on ${on}` : ''} and no refresh token is stored, `
        + `so it cannot be renewed automatically. Reconnect ${name} in the admin panel `
        + `(Database → ${name} OAuth → Link) and retry this post. Retrying before then cannot succeed.`,
    };
  }

  if (summary.state === STATES.UNKNOWN_EXPIRY) {
    return {
      ...base,
      action: ACTIONS.PUBLISH,
      reason: REASONS.UNKNOWN_EXPIRY,
      permanent: false,
      verified: false,
      message:
        `${name} token has no usable expiry recorded, so its remaining life is unknown. `
        + `Publishing anyway; if ${name} rejects it, reconnect in the admin panel.`,
    };
  }

  if (summary.state === STATES.EXPIRING) {
    const days = summary.expiresInDays === 1 ? '1 day' : `${summary.expiresInDays} days`;
    return {
      ...base,
      action: ACTIONS.PUBLISH,
      reason: REASONS.EXPIRING,
      permanent: false,
      verified: true,
      message: `${name} token is live but expires in ${days}. Reconnect soon.`,
    };
  }

  return {
    ...base,
    action: ACTIONS.PUBLISH,
    reason: REASONS.OK,
    permanent: false,
    verified: true,
    message: `${name} token is live.`,
  };
}

/**
 * Will this token still be alive when a post scheduled for `scheduledAt` fires?
 *
 * --- WHY THIS IS THE INTERESTING CASE ---
 * A post enqueued today for a date after the token dies is a failure that is
 * already certain and entirely invisible. Nothing in the product says a word
 * about it: the scheduling succeeds, the badge is green because the token is
 * live TODAY, and the first symptom is a publish error weeks later. The
 * arithmetic is trivial and we hold both numbers at the moment of scheduling,
 * which makes the silence the defect rather than the difficulty.
 *
 * Returns a tri-state, not a boolean, for the reason the rest of this file
 * exists: 'unknown' is not 'safe'. An account with no recorded expiry cannot be
 * cleared, and saying so is the whole job.
 *
 * @returns {'safe'|'expires_first'|'unknown'}
 */
function assessScheduleRisk(expiresAt, scheduledAt) {
  const exp = expiresAt ? new Date(expiresAt) : null;
  const due = scheduledAt ? new Date(scheduledAt) : null;
  if (!exp || Number.isNaN(exp.getTime())) return 'unknown';
  if (!due || Number.isNaN(due.getTime())) return 'unknown';
  // `>=` rather than `>`: a post due at the exact instant the token expires is
  // not a coin toss we should describe as safe. summariseOAuthAccount treats
  // that same instant as already expired, and the two must not disagree.
  return due.getTime() >= exp.getTime() ? 'expires_first' : 'safe';
}

/**
 * How many of these scheduled posts are due after the token dies?
 *
 * Lives here rather than in the status route because a route that talks to
 * Postgres cannot be exercised by a unit suite, and the interesting behaviour
 * is entirely in the arithmetic. What the route keeps is the query; what it
 * delegates is every decision.
 *
 * RETURNS null FOR "CANNOT TELL", AND THAT IS THE POINT. Two ways to get there:
 * an expiry we cannot read, and a scheduled time we cannot read. Either way the
 * honest answer is "no count", because 0 is not an absence of information — it
 * is the positive claim that nothing is at risk, and a failed comparison has
 * not earned that claim. The badge renders null as silence.
 *
 * One unreadable row spoils the whole count deliberately. A total that quietly
 * omitted the rows it could not judge would be a number that looks complete and
 * is not, which is a worse artefact than no number at all.
 *
 * @param {string|Date|null} expiresAt
 * @param {Array<string|Date|null>} scheduledTimes
 * @returns {number|null}
 */
function countAtRiskSchedules(expiresAt, scheduledTimes) {
  if (!Array.isArray(scheduledTimes)) return null;
  let atRisk = 0;
  for (const due of scheduledTimes) {
    const risk = assessScheduleRisk(expiresAt, due);
    if (risk === 'unknown') return null;
    if (risk === 'expires_first') atRisk += 1;
  }
  return atRisk;
}

/**
 * The warning a human should see AT THE MOMENT THEY SCHEDULE, or null.
 *
 * --- WHY THE ROUTE NEEDS THIS AND THE BADGE IS NOT ENOUGH ---
 * countAtRiskSchedules above already feeds the admin badge, and the badge is
 * honest. It is also PASSIVE: it requires someone to open the admin panel and
 * look. The moment that actually matters is the one where the post is being
 * scheduled, because that is the only moment when the person, the dates and
 * the ability to choose a different date are all in the same place. Before
 * this, that moment was silent: the write succeeded, the badge was green
 * because the token is live TODAY, and the first symptom was a publish failure
 * weeks later with nothing left to do about it.
 *
 * --- WARN, DO NOT BLOCK ---
 * This returns a warning, never a refusal, and the callers attach it to a
 * SUCCESSFUL response. Scheduling a November post today and re-authorising
 * before then is a legitimate plan, and rejecting it would invent an outage in
 * order to prevent a hypothetical one. decidePublishToken refuses; this one
 * only speaks.
 *
 * --- SILENCE IS NOT A CLEAN BILL OF HEALTH ---
 * null is returned for BOTH 'safe' and 'unknown', which looks like the tri-state
 * being thrown away and is deliberate. The two are not being conflated: they
 * are being given the same TREATMENT, because there is no honest sentence to
 * write about an expiry we cannot read. "Your token may or may not outlive this
 * post" is noise at the exact moment the reader is deciding whether to care,
 * and noise is how a warning that matters gets ignored. The unknown case is
 * still visible, in the place built for it — the badge renders it as silence
 * too, from countAtRiskSchedules returning null. What must never happen is the
 * inverse, warning on an unreadable date as though it were an expired one, and
 * assessScheduleRisk is what prevents that here.
 *
 * Cannot throw. Its callers run AFTER the row has already been written, so an
 * exception here would turn a successful save into a 500 — the worst possible
 * trade for a message that is, by construction, advisory.
 *
 * @param {string|Date|null} expiresAt   token_expires_at as stored
 * @param {string|Date|null} scheduledAt when the post is due to fire
 * @param {string} provider              'linkedin' | 'instagram' | ...
 * @returns {{code:string, provider:string, expiresAt:string|null,
 *            scheduledAt:string|null, message:string}|null}
 */
function describeScheduleWarning(expiresAt, scheduledAt, provider = 'linkedin') {
  try {
    if (assessScheduleRisk(expiresAt, scheduledAt) !== 'expires_first') return null;
    const name = providerLabel(provider);
    const expiresIso = new Date(expiresAt).toISOString();
    const scheduledIso = new Date(scheduledAt).toISOString();
    return {
      code: SCHEDULE_WARNING_CODE,
      provider,
      expiresAt: expiresIso,
      scheduledAt: scheduledIso,
      // No mention of a refresh, anywhere. `refresh_token` is NULL for this
      // account and always will be, so a message that implied renewal might
      // happen on its own would send the reader somewhere specific and wrong —
      // the same failure lib/socialTokenPreflight's REFUSE branch exists to
      // stop the worker making.
      message:
        `Saved, but the ${name} access token expires on ${formatDay(expiresIso)} and this post `
        + `is scheduled for ${formatDay(scheduledIso)} — after it. It cannot be renewed `
        + `automatically, so unless you reconnect ${name} in the admin panel `
        + `(Database → ${name} OAuth → Link) before then, this post will fail to publish.`,
    };
  } catch {
    // An input we cannot even construct a Date from is CANNOT TELL, which is
    // exactly the case that must not warn.
    return null;
  }
}

// RFC 6750 s3.1. A token endpoint's 401 means the credential itself was
// refused; 403 means it was understood and lacks permission. Those are the only
// two we are willing to describe, and — as in lib/oauthTokenError.js — what
// reaches a human is a string from this frozen table rather than anything the
// provider chose to send us.
const PUBLISH_FAILURE_DESCRIPTIONS = Object.freeze({
  401:
    'The stored access token was rejected as invalid or expired (HTTP 401). '
    + 'This is an authorisation problem, not a problem with the post: reconnect '
    + 'the account in the admin panel and retry.',
  403:
    'The access token was accepted but is not permitted to post (HTTP 403). '
    + 'Check the permissions granted to the app, then reconnect the account.',
});

/**
 * Turn a FAILED publish call into a sentence that points at the right thing.
 *
 * The gap this closes: when the stored expiry is absent or wrong, a dead token
 * is indistinguishable from a live one until the API says so, and the API said
 * so in a message the operator never saw — `LinkedIn post failed: <raw body>`
 * buried whatever `401` there was inside provider prose.
 *
 * Gated on a marker property the provider attaches only on a real HTTP
 * response, for exactly the reason lib/oauthTokenError.js is: a DNS failure, a
 * proxy 502 and one of our own TypeErrors all arrive at the same catch block,
 * and none of them is a verdict about our credentials. No string-matching on
 * `err.message` anywhere — prose is not evidence.
 *
 * NOT marked permanent by the caller, deliberately. Our stored expiry said the
 * token was alive; a 401 against that means one of the two is wrong and we
 * cannot tell which from here. Retrying a genuinely dead token wastes five
 * attempts, which is cheap. Refusing to retry a transient provider fault loses
 * a post, which is not. The preflight refusal above is permanent precisely
 * because there we DO know, from our own data, before any call is made.
 *
 * @returns {string} one of the two authored descriptions, or '' for "nothing
 *                   trustworthy to add" — which the caller must treat as
 *                   "behave exactly as before".
 */
function describePublishFailure(err) {
  try {
    if (err === null || typeof err !== 'object') return '';
    const status = err.httpStatus;
    if (!Number.isInteger(status)) return '';
    if (!Object.hasOwn(PUBLISH_FAILURE_DESCRIPTIONS, status)) return '';
    return PUBLISH_FAILURE_DESCRIPTIONS[status];
  } catch {
    return '';
  }
}

module.exports = {
  ACTIONS,
  REASONS,
  SCHEDULE_WARNING_CODE,
  PUBLISH_FAILURE_DESCRIPTIONS,
  decidePublishToken,
  assessScheduleRisk,
  countAtRiskSchedules,
  describeScheduleWarning,
  describePublishFailure,
  hasUsableRefreshToken,
};
