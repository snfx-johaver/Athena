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

  const usable = (Array.isArray(raw.items) ? raw.items : [])
    // Non-strings are coerced rather than dropped: a producer sending a count
    // as a number means it, and losing the row silently would be worse.
    .map(i => (i == null ? '' : String(i)).replace(/\s+/g, ' ').trim().slice(0, MAX_ITEM))
    .filter(Boolean);
  const items = usable.slice(0, MAX_ITEMS);

  // An object with nothing usable in it is not a synopsis.
  if (!status && !headline && !items.length) return null;

  // MEASURED, not assumed. This used to be a hardcoded `false` while the line
  // above was already discarding items past the cap, so a producer sending
  // eight items got five rendered and no sign the other three existed.
  //
  // The index card never noticed because it recomputes the flag locally
  // (shown.length < items.length in public/js/app.js) against the list it was
  // handed. The DETAIL view is the one that was lying: it renders every item it
  // receives, so `shown.length < items.length` is false there by construction
  // and `truncated` was the only channel that could have said anything.
  //
  // Empty items dropped by .filter(Boolean) deliberately do NOT count as
  // truncation -- nothing was lost, so claiming "...more" would be the same
  // fault pointed the other way.
  return { status, headline, items, derived: false, truncated: usable.length > items.length };
}

module.exports = { normaliseSynopsis, STATUS_ALIASES, MAX_HEADLINE, MAX_ITEM, MAX_ITEMS };
