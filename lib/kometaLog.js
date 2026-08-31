/**
 * kometaLog.js — classification and one-pass statistics for Kometa's run logs.
 *
 * The page this feeds replaces the dashboard in the old `kometa-web` container.
 * That dashboard fetched the ENTIRE log file (currently ~1.1 MB) every 15
 * seconds and recomputed its stat cards in the browser by scanning every line.
 * Wasteful but harmless on a LAN; over the internet it is 4 MB a minute per
 * open tab to render five numbers and a few hundred visible lines.
 *
 * So the pass moved here. `accumulate` walks the file once, keeps a bounded
 * ring buffer of the last N lines and folds the statistics as it goes, and the
 * route returns the tail plus the stats. Memory is bounded by the tail size,
 * not by the file size, so this stays honest when the log grows.
 *
 * The classification rules are ported from the original browser-side code so
 * the numbers stay comparable to what the old dashboard showed. They look
 * arbitrary because they are: Kometa's log lines are a table, and the '|'
 * column separator is what distinguishes a real log row from prose in a
 * traceback.
 */

// The real filenames are meta.log and the rotated meta-1.log .. meta-9.log.
// --- SECURITY: an allowlist, not a normalise-and-hope. The original joined the
// requested name onto a base directory and then checked the result still had
// the base as a prefix. That works, but it is a check on the OUTPUT of an
// operation that already has to be got right; this refuses the input outright,
// so '../', an absolute path, a UNC path, a NUL byte and a symlink-shaped name
// never reach path.join at all. ---
const LOG_NAME_RE = /^meta(-\d{1,3})?\.log$/;

const DEFAULT_TAIL_LINES = 800;
const MAX_TAIL_LINES = 2000;

// A line is an error if the level column says so, or if it says "error" as a
// word AND is a table row. The second clause catches Kometa's own phrasing
// ("| Error reading ... |") without matching every traceback line containing
// the substring "error".
const ERROR_LEVEL_RE = /\|\s*(critical|error)/i;
const ERROR_WORD_RE = /\berror\b/i;
const WARNING_LEVEL_RE = /\|\s*warning/i;
const OK_RE = /(finished|successful|connection successful|run time)/i;
// A banner rule: '|=====|', with or without the timestamp prefix.
const SECTION_RE = /^\s*\|?\s*=+/;
// A banner heading: '|   Some Title   |' between two rules.
const BANNER_TEXT_RE = /\|\s{2,}(\S.*?)\s{2,}\|/;
const TIMESTAMP_RE = /\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]/;
const RUN_FINISH_RE = /Finished\s+.*\bRun\b/i;
const RUN_START_RE = /Starting\s+.*\bRun\b/i;
// Kometa announces each collection it touches. Both phrasings are matched
// because the log uses "Running <name> Collection" going in and "Finished
// <name> Collection" coming out, and a run interrupted midway only has the
// first.
const COLLECTION_RE = /\b(?:Running|Finished)\s+(.+?)\s+Collection\b/i;

// Distinct collection names are held in a Set, which is unbounded by
// construction. Cap it: a corrupt or hostile log should cost a wrong number,
// not the process.
const MAX_COLLECTIONS_TRACKED = 2000;

/** Is this a filename the log routes will serve? */
function isValidLogName(name) {
  return typeof name === 'string' && LOG_NAME_RE.test(name);
}

/** Clamp a caller-supplied tail size into the range the route will honour. */
function clampTail(value) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TAIL_LINES;
  return Math.min(n, MAX_TAIL_LINES);
}

/**
 * Classify one line for colouring. Order matters: a section rule is checked
 * before the level rules because a banner containing the word "error" is still
 * a banner, and errors before warnings because a CRITICAL line may mention both.
 * @returns {'section'|'error'|'warning'|'ok'|'info'}
 */
function classifyLine(line) {
  const text = String(line);
  if (SECTION_RE.test(text)) return 'section';
  if (ERROR_LEVEL_RE.test(text) || (ERROR_WORD_RE.test(text) && text.includes('|'))) return 'error';
  if (WARNING_LEVEL_RE.test(text)) return 'warning';
  if (text.includes('|') && OK_RE.test(text)) return 'ok';
  return 'info';
}

// Wire codes for the classifications above. Short because there is one per line
// of the tail and they travel over the internet on every refresh.
const KIND_CODE = { section: 's', error: 'e', warning: 'w', ok: 'o', info: 'i' };

/** A fresh, empty accumulator. */
function createStats() {
  return {
    errors: 0,
    warnings: 0,
    collections: new Set(),
    started: false,
    finished: false,
    lastActivity: '',
    totalLines: 0,
  };
}

/**
 * Fold one line into an accumulator. Returns the line's classification so a
 * caller streaming the file can record it without classifying twice.
 */
function accumulateLine(acc, line) {
  const text = String(line);
  acc.totalLines++;

  const kind = classifyLine(text);
  if (kind === 'error') acc.errors++;
  else if (kind === 'warning') acc.warnings++;

  if (RUN_START_RE.test(text)) acc.started = true;
  if (RUN_FINISH_RE.test(text)) acc.finished = true;

  // Scanning forward and keeping the last hit is equivalent to the original's
  // scan backwards from the end, and costs one pass instead of two.
  const stamp = TIMESTAMP_RE.exec(text);
  if (stamp) acc.lastActivity = stamp[1];

  if (acc.collections.size < MAX_COLLECTIONS_TRACKED) {
    const explicit = COLLECTION_RE.exec(text);
    if (explicit) {
      acc.collections.add(explicit[1].trim());
    } else if (!SECTION_RE.test(text)) {
      // Kometa also opens each collection with a centred banner heading between
      // two '|=====|' rules. Rules themselves are excluded above so the '=' row
      // is not mistaken for a title.
      const banner = BANNER_TEXT_RE.exec(text);
      if (banner && /\p{L}/u.test(banner[1])) acc.collections.add(banner[1].trim());
    }
  }

  return kind;
}

/**
 * Resolve the accumulator into the shape the client renders.
 *
 * "Finished (errors)" is a deliberate third state. A run that completes with
 * errors reports success to anything that only looks at the exit condition,
 * which is precisely the case worth surfacing on a card.
 */
function finalizeStats(acc) {
  let status = 'Unknown';
  if (acc.finished) status = acc.errors > 0 ? 'Finished (errors)' : 'Finished';
  else if (acc.started) status = 'Running';

  return {
    status,
    lastActivity: acc.lastActivity,
    errors: acc.errors,
    warnings: acc.warnings,
    collections: acc.collections.size,
    totalLines: acc.totalLines,
  };
}

/**
 * Fixed-capacity ring buffer for the tail. Array#shift on every line would be
 * O(tail) per line and turn a 100k-line log into tens of millions of moves;
 * this is O(1) per line and allocates once.
 */
class TailBuffer {
  constructor(capacity) {
    this.capacity = Math.max(1, capacity);
    this.items = new Array(this.capacity);
    this.next = 0;
    this.filled = false;
  }

  push(value) {
    this.items[this.next] = value;
    this.next = (this.next + 1) % this.capacity;
    if (this.next === 0) this.filled = true;
  }

  toArray() {
    if (!this.filled) return this.items.slice(0, this.next);
    return this.items.slice(this.next).concat(this.items.slice(0, this.next));
  }
}

/**
 * Convenience wrapper for tests and small inputs: fold an array of lines and
 * return the finalised stats plus the tail. The route uses the accumulator
 * directly against a stream so it never holds the whole file.
 *
 * `kinds` is a parallel array of one-character codes. The browser needs each
 * line's classification to colour it, and shipping the code costs ~4 bytes a
 * line; the alternative is a second copy of these regexes in public/js/app.js,
 * where nothing would notice the two drifting apart.
 */
function analyze(lines, tailSize = DEFAULT_TAIL_LINES) {
  const acc = createStats();
  const limit = clampTail(tailSize);
  const tail = new TailBuffer(limit);
  const kinds = new TailBuffer(limit);
  for (const line of lines) {
    kinds.push(KIND_CODE[accumulateLine(acc, line)]);
    tail.push(line);
  }
  return { lines: tail.toArray(), kinds: kinds.toArray(), stats: finalizeStats(acc) };
}

module.exports = {
  LOG_NAME_RE,
  DEFAULT_TAIL_LINES,
  MAX_TAIL_LINES,
  MAX_COLLECTIONS_TRACKED,
  KIND_CODE,
  TailBuffer,
  isValidLogName,
  clampTail,
  classifyLine,
  createStats,
  accumulateLine,
  finalizeStats,
  analyze,
};
