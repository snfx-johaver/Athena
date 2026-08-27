// Validation for the producer-supplied board synopsis.
//
// The synopsis is the one part of a board that is rendered as UI chrome rather
// than as body content: a status drives a colour, a headline sits in a fixed
// slot, items become a bullet list. That makes it a different trust problem to
// the body — the body is sanitised markdown, but this has to fit a layout, so
// an unexpected value has to become "absent" rather than something the page
// then has to cope with.
//
// Kept out of server.js so it can be exercised directly by tests/frost-synopsis.js.

// Status is a fixed vocabulary, not free text. The aliases exist because a
// producer will reasonably write "ok" or "critical", and silently dropping
// those would be a confusing contract to work against.
const STATUS_ALIASES = {
  green: 'green', ok: 'green', good: 'green', healthy: 'green', pass: 'green', done: 'green',
  amber: 'amber', warn: 'amber', warning: 'amber', degraded: 'amber', pending: 'amber', yellow: 'amber',
  red: 'red', critical: 'red', crit: 'red', fail: 'red', failed: 'red', down: 'red', error: 'red', p1: 'red',
  blue: 'blue', info: 'blue', active: 'blue',
  grey: 'grey', gray: 'grey', idle: 'grey', unknown: 'grey', none: 'grey',
};

const MAX_HEADLINE = 60;
const MAX_ITEM = 100;
const MAX_ITEMS = 5;

function normaliseSynopsis(raw) {
  // Arrays are objects in JS, and an array here means the producer sent the
  // items list where the object belongs — that is a mistake, not a synopsis.
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const status = STATUS_ALIASES[String(raw.status || '').trim().toLowerCase()] || '';
  const headline = String(raw.headline || raw.metric || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_HEADLINE);

  const items = (Array.isArray(raw.items) ? raw.items : [])
    // Non-strings are coerced rather than dropped: a producer sending a count
    // as a number means it, and losing the row silently would be worse.
    .map(i => (i == null ? '' : String(i)).replace(/\s+/g, ' ').trim().slice(0, MAX_ITEM))
    .filter(Boolean)
    .slice(0, MAX_ITEMS);

  // An object with nothing usable in it is not a synopsis.
  if (!status && !headline && !items.length) return null;

  return { status, headline, items, derived: false, truncated: false };
}

module.exports = { normaliseSynopsis, STATUS_ALIASES, MAX_HEADLINE, MAX_ITEM, MAX_ITEMS };
