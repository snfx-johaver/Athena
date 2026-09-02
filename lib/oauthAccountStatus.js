'use strict';

/**
 * OAuth account status — is this provider actually connected?
 *
 * The admin Database panel showed a live badge for PostgreSQL and Redis and
 * nothing at all for LinkedIn, so the one connection with an EXPIRY on it was
 * the one you could not see. A LinkedIn token lasts about 60 days; when it
 * lapses, posting fails at publish time with a provider error and nothing
 * before that moment says anything is wrong.
 *
 * Two rules this encodes:
 *
 *   CONNECTED MEANS A LIVE TOKEN. Not "credentials are filled in" — client id
 *   and secret being present says only that the app COULD be linked, and a
 *   badge built on that reads green forever, including the day after the token
 *   expires. The signal is a stored token row whose token_expires_at is still
 *   in the future.
 *
 *   NOTHING SECRET CROSSES THE WIRE. The summary is built field by field from
 *   exactly two columns — account_name and token_expires_at — rather than by
 *   spreading the row and deleting what should not be there. A denylist is one
 *   forgotten column away from shipping an access token to the browser; this
 *   shape cannot, whatever the caller hands it. The query in social/router.js
 *   also selects only those two columns, so it is belt and braces.
 *
 * An expiry inside EXPIRING_SOON_DAYS is reported as its own state so the UI
 * can warn while the token still works, which is the only useful moment.
 */

// Wide enough to survive a holiday. LinkedIn caps an access token at 60 days
// and issues refresh tokens only to approved Marketing Developer Platform
// partners, so this token cannot be renewed programmatically -- `refresh_token`
// is NULL in social_accounts and always will be. Reconnecting is a manual trip
// through the OAuth consent screen, which cannot happen while nobody is
// looking at the admin panel. Seven days' notice assumed someone would log in
// during that week; three weeks survives a fortnight away plus a slow week.
const EXPIRING_SOON_DAYS = 21;
const DAY_MS = 24 * 60 * 60 * 1000;

const STATES = {
  NOT_LINKED: 'not_linked',
  CONNECTED: 'connected',
  EXPIRING: 'expiring',
  EXPIRED: 'expired',
  UNKNOWN_EXPIRY: 'unknown_expiry',
};

function toDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Reduce a social_accounts row to a badge-shaped summary.
 *
 * @param {object|null} row  a row with account_name / token_expires_at, or null
 *                           when the provider has never been linked
 * @param {number|Date} now  reference time, injectable so expiry is testable
 */
function summariseOAuthAccount(row, now = Date.now()) {
  const at = toDate(now) || new Date();

  if (!row) {
    return {
      linked: false,
      connected: false,
      state: STATES.NOT_LINKED,
      accountName: '',
      expiresAt: null,
      expiresInDays: null,
    };
  }

  const accountName = typeof row.account_name === 'string' ? row.account_name : '';
  const expiresAt = toDate(row.token_expires_at);

  // A linked account with no recorded expiry: the token exists and there is
  // nothing that says it has lapsed, so it is not reported as broken — but it
  // is not reported as verified either, because nothing here verified it.
  if (!expiresAt) {
    return {
      linked: true,
      connected: true,
      state: STATES.UNKNOWN_EXPIRY,
      accountName,
      expiresAt: null,
      expiresInDays: null,
    };
  }

  const msLeft = expiresAt.getTime() - at.getTime();
  // Ceil so "expires later today" reads as 1 day rather than 0 — 0 belongs to
  // the expired case alone.
  const daysLeft = Math.ceil(msLeft / DAY_MS);
  const alive = msLeft > 0;

  return {
    linked: true,
    connected: alive,
    state: !alive
      ? STATES.EXPIRED
      : (daysLeft <= EXPIRING_SOON_DAYS ? STATES.EXPIRING : STATES.CONNECTED),
    accountName,
    expiresAt: expiresAt.toISOString(),
    expiresInDays: alive ? daysLeft : 0,
  };
}

module.exports = {
  EXPIRING_SOON_DAYS,
  STATES,
  summariseOAuthAccount,
};
