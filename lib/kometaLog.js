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
 * The classification rules were originally ported from the old dashboard's
 * browser-side code, on the assumption that matching its numbers was the goal.
 * Measuring both against a real 6,117-line meta.log showed the original was
 * simply wrong -- it reported 18 errors where there were 2, and 0 warnings
 * where there were 60 -- so parity was abandoned deliberately. These cards
 * exist to say whether a run went badly; "0 warnings" against 60 real ones is
 * worse than no card at all.
 *
 * Kometa writes a fixed five-column line and the level is its own bracketed
 * column, BEFORE the '|' that opens the message:
 *
 *   [2026-08-31 05:00:33,809] [kometa.py:462]    [INFO]     |=========|
 *   [2026-08-31 05:00:56,929] [overlays.py:531]  [ERROR]    | Plex Error: ... |
 *   [2026-08-31 05:00:34,078] [util.py:567]      [WARNING]  | This file not ... |
 *
 * Every rule below keys off that column. The rules that read the level from
 * *inside* the pipes are kept only as a fallback for lines that have no level
 * column at all (traceback continuations), because that is the shape the
 * original was written against and it costs nothing to keep working on it.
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

// The authoritative signal: Kometa's own level column, bracketed and sitting
// before the message pipe.
const LEVEL_RE = /\[(CRITICAL|ERROR|WARNING|INFO|DEBUG|TRACE)\]/i;

// Fallbacks, used ONLY on lines with no level column. These are the original's
// rules. Note what is deliberately absent: the original also counted a line as
// an error if it merely contained "error" as a word and had a '|' anywhere.
// Against the real log that clause matched every WARNING line reading
// "| Plex Error: No Items found in Plex", which is exactly how 2 real errors
// were reported as 18. It is not reproduced.
const ERROR_LEVEL_RE = /\|\s*(critical|error)/i;
const WARNING_LEVEL_RE = /\|\s*warning/i;
const OK_RE = /(finished|successful|connection successful|run time)/i;

// A banner rule: '|=====|'. The original anchored this at start-of-line
// (/^\s*\|?\s*=+/), which matches nothing real -- every line begins with the
// timestamp prefix, so the '|' is never at the start. Matched anywhere in the
// line instead, and tightened to three or more '=' so that an ordinary message
// containing "| a = b |" is not mistaken for a banner.
const SECTION_RE = /\|\s*={3,}/;

// The original tried '[YYYY-MM-DD HH:MM:SS]' first and fell back to the bare
// form. Only the fallback can ever fire: Kometa writes
// '[2026-08-31 05:00:33,809]', so the milliseconds sit between the seconds and
// the ']' and the bracketed pattern matches zero lines out of 6,117. The port
// kept only the dead branch, which is why the card rendered empty. This is the
// branch that was actually doing the work.
const TIMESTAMP_RE = /(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/;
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
 * Classify one line for colouring.
 *
 * The level column decides, and it decides alone. A line whose level is
 * WARNING is a warning even though its message reads "Plex Error: ..." -- that
 * single case is the whole difference between the real 2 errors and the
 * original's 18.
 * @returns {'section'|'error'|'warning'|'ok'|'info'}
 */
function classifyLine(line) {
  const text = String(line);

  const level = LEVEL_RE.exec(text);
  if (level) {
    const name = level[1].toUpperCase();
    if (name === 'ERROR' || name === 'CRITICAL') return 'error';
    if (name === 'WARNING') return 'warning';
    // INFO/DEBUG/TRACE fall through: a banner and a "Finished" row are both INFO.
  } else {
    // No level column at all. Only the strict in-pipe form counts here.
    if (ERROR_LEVEL_RE.test(text)) return 'error';
    if (WARNING_LEVEL_RE.test(text)) return 'warning';
  }

  if (SECTION_RE.test(text)) return 'section';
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

  // Only the explicit "Running/Finished <name> Collection" announcement counts.
  // The original port also had a fallback that treated any centred banner text
  // as a collection name. Measured against the real logs it produced 643 hits
  // on a full run and 293 on an overlays-only run, all of it garbage: it was
  // scooping "Version: 2.4.8 (Docker: master)", "Total Memory: 62 GB",
  // "Starting 05:00 Run" and every line of the startup config dump. The rule
  // below finds 12 real names on the same full run. The fallback is gone.
  if (acc.collections.size < MAX_COLLECTIONS_TRACKED) {
    const explicit = COLLECTION_RE.exec(text);
    if (explicit) acc.collections.add(explicit[1].trim());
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
