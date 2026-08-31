/**
 * kometaPeople.js — surgical editor for Kometa's People collection YAML.
 *
 * This replaces the standalone `kometa-web` container, which edited the same
 * file with a line-based Python routine. The line-based approach is kept
 * DELIBERATELY. Parsing the document with a YAML library and re-serialising it
 * would produce semantically identical YAML and destroy everything a human
 * needs from the file: the `# ---` separators, the block comments naming each
 * section, and the ordering of keys inside every collection. The file is edited
 * by hand more often than it is edited by this UI, so the edit must be a splice
 * of a known line range and nothing else.
 *
 * MIRRORING — the single behaviour most likely to be lost in a rewrite.
 * Each list is written to TWO places:
 *
 *   actors    -> `Favourite Actors`    : include
 *             -> `Top Actors`          : exclude
 *   directors -> `Favourite Directors` : include
 *             -> `Top Directors`       : exclude
 *
 * Every favourite gets its own smart collection, so the generic "Top
 * Actors/Directors" collections must exclude those same names or Plex ends up
 * with two collections for the same person. Nothing downstream detects that;
 * it just quietly looks wrong in the library. Drop the mirroring and the bug is
 * invisible here and visible only in Plex.
 *
 * VALIDATION — a real change from the original, not a port.
 * The original wrote `indent + "- " + name` with no escaping and no validation,
 * on an endpoint that accepted any string. A name containing a newline injected
 * arbitrary YAML: "foo\n    - bar" silently added an entry, and a deeper
 * payload could close the list and redefine collection keys. That was survivable
 * only because the service was LAN-only. This one is reachable from the
 * internet (authenticated, but reachable), so names are validated against a
 * strict allowlist and an invalid name is REJECTED rather than sanitised —
 * silently rewriting somebody's name would be a worse failure than refusing it.
 */

// A name is: letters (any script, so accents and non-Latin names pass), combining
// marks, digits, spaces, and the three punctuation marks that occur in real
// names -- full stop, apostrophe, hyphen. Everything else is refused.
//
// This is an allowlist rather than a denylist of YAML metacharacters on purpose:
// a denylist has to enumerate every character that could ever be structural, and
// it is the omission that bites. Note that it already excludes every character
// named in the threat model -- ':', '#', '?', '&', '*', '!', '|', '>', '%', '@',
// backtick, double quote, braces, brackets and commas -- without listing them.
const NAME_ALLOWED = /^[\p{L}\p{M}\p{N} .'\u2019-]+$/u;

// The first character must be a letter or a digit. This is what refuses a name
// beginning with '-', '.', or an apostrophe: leading '- ' would open a nested
// list item and a leading quote would open a quoted scalar. Digits are allowed
// because stage names like "50 Cent" are real.
const NAME_STARTS_OK = /^[\p{L}\p{N}]/u;

// Any C0 or C1 control character, which is where newline and carriage return
// live. Checked separately from the allowlist so the rejection reason can name
// the actual problem rather than "contains a disallowed character".
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/;

const MAX_NAME_LENGTH = 100;
const MAX_LIST_LENGTH = 200;

/**
 * The two YAML blocks each list is mirrored into. Order is irrelevant to the
 * result but the pairing is not: an `include` written into a `Top` collection
 * would exclude nothing and collect everybody.
 */
const PEOPLE_TARGETS = {
  actors: [
    { collection: 'Favourite Actors', key: 'include' },
    { collection: 'Top Actors', key: 'exclude' },
  ],
  directors: [
    { collection: 'Favourite Directors', key: 'include' },
    { collection: 'Top Directors', key: 'exclude' },
  ],
};

const LIST_KINDS = Object.keys(PEOPLE_TARGETS);

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function indentOf(line) {
  return line.length - line.replace(/^[ \t]*/, '').length;
}

/**
 * Validate a single name.
 * @returns {{ok: true, name: string} | {ok: false, reason: string}}
 */
function validateName(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'not a string' };
  if (CONTROL_CHARS.test(raw)) return { ok: false, reason: 'contains a control character or line break' };

  // Runs of spaces are collapsed; that is normalisation, not sanitisation, and
  // it cannot turn an invalid name into a valid one.
  const name = raw.trim().replace(/ {2,}/g, ' ');

  if (!name) return { ok: false, reason: 'empty' };
  if (name.length > MAX_NAME_LENGTH) return { ok: false, reason: `longer than ${MAX_NAME_LENGTH} characters` };
  if (!NAME_STARTS_OK.test(name)) return { ok: false, reason: 'must start with a letter or a digit' };
  if (!NAME_ALLOWED.test(name)) return { ok: false, reason: 'contains a disallowed character' };

  return { ok: true, name };
}

/**
 * Validate a whole list. All-or-nothing: one bad name fails the list, so a save
 * either lands intact or does not land at all. A partial write would leave the
 * user looking at a list they did not ask for.
 * @returns {{ok: true, names: string[]} | {ok: false, errors: Array<{index: number, value: string, reason: string}>}}
 */
function validateList(raw) {
  if (!Array.isArray(raw)) {
    return { ok: false, errors: [{ index: -1, value: '', reason: 'not an array' }] };
  }
  if (raw.length > MAX_LIST_LENGTH) {
    return { ok: false, errors: [{ index: -1, value: '', reason: `more than ${MAX_LIST_LENGTH} entries` }] };
  }
  const names = [];
  const errors = [];
  raw.forEach((entry, index) => {
    const result = validateName(entry);
    if (result.ok) names.push(result.name);
    // Never echo an unbounded attacker-supplied string back into a response.
    else errors.push({ index, value: String(entry).slice(0, 120), reason: result.reason });
  });
  return errors.length ? { ok: false, errors } : { ok: true, names };
}

/**
 * Find the item range of `collection: -> key:` in a line array.
 *
 * Returns null when either the collection or the key is absent. Callers treat
 * that as "leave this block alone" rather than "create it" — the original did
 * the same, and it is the right default: a file that has been restructured by
 * hand should not silently acquire a block from a UI that guessed.
 *
 * @returns {{itemStart: number, itemEnd: number, indent: number} | null}
 */
function locateList(lines, collection, key) {
  const collectionRe = new RegExp('^([ \\t]*)' + escapeRegExp(collection) + ':[ \\t]*$');
  let collectionIndent = null;
  let collectionLine = -1;

  for (let i = 0; i < lines.length; i++) {
    const match = collectionRe.exec(lines[i]);
    if (match) {
      collectionIndent = match[1].length;
      collectionLine = i;
      break;
    }
  }
  if (collectionLine === -1) return null;

  const keyRe = new RegExp('^([ \\t]*)' + escapeRegExp(key) + ':[ \\t]*$');
  let keyIndent = null;
  let keyLine = -1;

  for (let i = collectionLine + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const indent = indentOf(line);
    // Indentation back to or above the collection's own level means this
    // collection's block has ended and the key is not in it. Without this the
    // search would run on into the next collection and edit the wrong block.
    if (indent <= collectionIndent) break;
    const match = keyRe.exec(line);
    if (match) {
      keyIndent = match[1].length;
      keyLine = i;
      break;
    }
  }
  if (keyLine === -1) return null;

  // The items are the consecutive `- ` lines indented deeper than the key. A
  // comment, a blank line or a sibling key ends the range, which keeps the
  // splice to exactly the lines it is replacing.
  const itemStart = keyLine + 1;
  let itemEnd = keyLine + 1;
  let itemIndent = null;

  for (let i = itemStart; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) break;
    const indent = indentOf(line);
    if (indent <= keyIndent) break;
    if (!/^[ \t]*-[ \t]/.test(line)) break;
    if (itemIndent === null) itemIndent = indent;
    itemEnd = i + 1;
  }

  // An empty list still has a well-defined place to write into: two spaces in
  // from the key, which is what the rest of the file uses.
  return { itemStart, itemEnd, indent: itemIndent === null ? keyIndent + 2 : itemIndent };
}

/** Read the names out of one `collection: -> key:` list. Absent block -> []. */
function getList(lines, collection, key) {
  const loc = locateList(lines, collection, key);
  if (!loc) return [];
  return lines.slice(loc.itemStart, loc.itemEnd)
    .map((line) => {
      let text = line.trim().replace(/^-[ \t]*/, '').trim();
      if (text.length >= 2) {
        const first = text[0];
        const last = text[text.length - 1];
        if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
          text = text.slice(1, -1);
        }
      }
      return text;
    })
    .filter((name) => name.length > 0);
}

/**
 * Splice replacement items into one `collection: -> key:` list.
 * Returns a NEW array. An absent collection or key returns the input unchanged.
 *
 * Names are written raw because validateName has already restricted them to
 * characters that cannot be structural in a YAML block scalar. Callers that
 * skip validation reintroduce the injection this module exists to prevent, so
 * setPeople below never offers that option.
 */
function setList(lines, collection, key, names) {
  const loc = locateList(lines, collection, key);
  if (!loc) return lines;
  const pad = ' '.repeat(loc.indent);
  const block = names.map((name) => pad + '- ' + name);
  return [...lines.slice(0, loc.itemStart), ...block, ...lines.slice(loc.itemEnd)];
}

/** Detect the file's dominant line ending so a write does not flip it. */
function detectEol(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function splitLines(text) {
  return String(text).split(/\r?\n/);
}

/** Read both lists out of a document, from the two `Favourite` blocks. */
function readPeople(text) {
  const lines = splitLines(text);
  return {
    actors: getList(lines, 'Favourite Actors', 'include'),
    directors: getList(lines, 'Favourite Directors', 'include'),
  };
}

/**
 * Write both lists into a document, mirrored across all four blocks.
 *
 * @param {string} text  current file contents
 * @param {{actors?: string[], directors?: string[]}} people  already-validated names
 * @returns {{text: string, written: Record<string, string[]>, skipped: string[]}}
 *          `skipped` names the blocks that were absent and therefore untouched,
 *          so the route can report a partial application instead of implying a
 *          full one.
 */
function setPeople(text, people) {
  const eol = detectEol(text);
  let lines = splitLines(text);
  const written = {};
  const skipped = [];

  for (const kind of LIST_KINDS) {
    const names = people[kind];
    if (!Array.isArray(names)) continue;
    written[kind] = names;
    for (const target of PEOPLE_TARGETS[kind]) {
      if (!locateList(lines, target.collection, target.key)) {
        skipped.push(`${target.collection}.${target.key}`);
        continue;
      }
      lines = setList(lines, target.collection, target.key, names);
    }
  }

  return { text: lines.join(eol), written, skipped };
}

module.exports = {
  MAX_NAME_LENGTH,
  MAX_LIST_LENGTH,
  NAME_ALLOWED,
  PEOPLE_TARGETS,
  LIST_KINDS,
  validateName,
  validateList,
  locateList,
  getList,
  setList,
  readPeople,
  setPeople,
  detectEol,
  splitLines,
};
