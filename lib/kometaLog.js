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
 * route returns the tail plus the stats. Activity filters run before the tail:
 * errors or warnings outside the last N unfiltered lines remain discoverable,
 * while card statistics always describe the entire selected file.
 * Memory is bounded by the tail size,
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
// The verb is captured rather than discarded because it is the ONLY evidence
// of whether a collection finished. "Running X" with no matching "Finished X"
// is a collection Kometa started and did not complete, and that is a real
// state worth reporting rather than rounding off to "done".
//
// The `(?!\s+File)` is a DEFECT FIX, and it is worth naming because it changes
// a number this repo pins. Kometa 2.4.8 logs two different things in the same
// shape:
//
//   kometa.py:1271  logger.separator(f"Running {builder.name} Collection")
//   kometa.py:1163  logger.separator(f"Running {metadata_name} Collection File\n...")
//
// The first is a real collection. The second is a collection FILE -- a YAML
// document that may define a dozen collections -- and the non-greedy `(.+?)`
// swallowed it happily, so "MovieCustom-Separators" was drawn in the galaxy as
// though it were a collection alongside the collections it defines. A file is
// not a collection; counting it as one inflates the stat card and puts a
// constellation in the sky for something that has no items at all.
const COLLECTION_RE = /\b(Running|Finished)\s+(.+?)\s+Collection\b(?!\s+File)/i;

// Kometa's end-of-run summary table -- the ONLY place the log states how many
// items each collection actually holds. Written by print_status() in
// kometa.py 2.4.8 (lines 968-975):
//
//   logger.info(f"{name:<{longest}} | {data['added']:>5} | {data['unchanged']:>5} | "
//               f"{data['removed']:>5} | {data['run_time']:>8} | {data['status']}")
//
// wrapped by logger.info in the usual '| ... |' frame, so a real row reads:
//
//   [2026-08-31 05:02:29,576] [kometa.py:975] [INFO] | Marvel Cinematic Universe |     0 |    47 |     0 | 0:00:12 | Unchanged |
//
// Five columns, three of them bare integers and one an H:MM:SS run time. That
// shape is specific enough that an ordinary message cannot be mistaken for it,
// which matters: the looser rules in this file's history are exactly what
// produced 293 collections where there were 7.
//
// The header row ("Title | + | = | - | Run Time | Status") cannot match,
// because '+', '=' and '-' are not digits. The library summary table is two
// columns and cannot match either. Both of those are load-bearing negatives and
// both are asserted in tests/kometa-galaxy.js.
const SUMMARY_ROW_RE =
  /\|\s*([^|]+?)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+:\d{2}:\d{2})\s*\|\s*([^|]*?)\s*\|?\s*$/;

// print_status() is called for collections AND for playlists (kometa.py:996).
// The rows are identical in shape, so the only thing separating them is which
// banner came first. A playlist is not a collection and must not be counted as
// one.
const PLAYLIST_SUMMARY_RE = /Playlists Summary/i;
const SUMMARY_BANNER_RE = /\bSummary\b/i;

// Distinct collection names are held in a Set, which is unbounded by
// construction. Cap it: a corrupt or hostile log should cost a wrong number,
// not the process.
const MAX_COLLECTIONS_TRACKED = 2000;

// Per-collection events are equally unbounded -- one pathological collection
// emitting a hundred thousand warnings would otherwise grow a single record
// without limit, and that record travels over the internet. Capped, and the
// truncation is REPORTED on the record rather than hidden, because a silently
// shortened list and a genuinely short one must not look the same.
const MAX_COLLECTION_EVENTS = 64;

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
    // Parallel to `collections`, NOT a replacement for it. The Set is spread
    // and order-asserted by tests/kometa-log.js and its size is the wire field
    // `stats.collections`; both keep working untouched. This Map carries the
    // per-collection detail the galaxy needs, keyed by the same names.
    collectionRuns: new Map(),
    // The collection whose block is currently open: everything between its
    // "Running" line and its "Finished" line. Used for positional attribution
    // of errors and warnings, which is a claim about WHERE a line sat in the
    // log and not a claim about what caused it.
    openCollection: null,
    // Which print_status() table we are currently inside, if any. Collections
    // and playlists print identical rows and only the preceding banner tells
    // them apart.
    inPlaylistSummary: false,
    // Summary rows naming a collection that was never announced with a
    // "Running" line. Counted rather than invented into the collection list,
    // because a name that reached the summary but not the run log is evidence
    // of something this parser does not understand, and a silent zero would
    // hide it.
    summaryOnlyCollections: 0,
    started: false,
    finished: false,
    lastActivity: '',
    totalLines: 0,
  };
}

/**
 * The record held per collection name. Every field that can be absent starts
 * as null rather than as a zero or an empty string, because "Kometa never
 * logged a finish timestamp" and "it finished at 00:00:00" must not render
 * identically.
 */
function createCollectionRun(name, order) {
  return {
    name,
    order,
    started: false,
    finished: false,
    startedAt: null,
    finishedAt: null,
    errors: 0,
    warnings: 0,
    // Item counts from the end-of-run summary table. null, not 0, and the
    // distinction is the whole point: "Kometa never printed a summary row for
    // this collection" and "this collection holds no items" are different
    // facts, and a galaxy that draws them identically is lying about one of
    // them. Nothing downstream may coerce these to a number.
    itemsAdded: null,
    itemsUnchanged: null,
    itemsRemoved: null,
    summaryStatus: null,
    events: [],
    eventsTruncated: false,
  };
}

// Events are appended only up to the cap, and the record remembers that it was
// cut. A caller that shows 64 stars for a collection that logged 900 of them
// can then say so.
function pushCollectionEvent(run, event) {
  if (run.events.length >= MAX_COLLECTION_EVENTS) {
    run.eventsTruncated = true;
    return;
  }
  run.events.push(event);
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

  // Which summary table are we inside? "Playlists Summary" opens the playlist
  // table; any other "Summary" banner closes it again. Tracked before the row
  // rule runs, so the banner line itself cannot be read as a row.
  if (SUMMARY_BANNER_RE.test(text)) {
    acc.inPlaylistSummary = PLAYLIST_SUMMARY_RE.test(text);
  }

  // The end-of-run summary table: the only per-collection ITEM COUNT the log
  // carries. Attached to a collection that was already announced; never used
  // to invent a new one, because a name that appears only here is evidence of
  // a gap in this parser rather than a collection to draw.
  const summary = SUMMARY_ROW_RE.exec(text);
  if (summary && !acc.inPlaylistSummary) {
    const run = acc.collectionRuns.get(summary[1]);
    if (run) {
      run.itemsAdded = parseInt(summary[2], 10);
      run.itemsUnchanged = parseInt(summary[3], 10);
      run.itemsRemoved = parseInt(summary[4], 10);
      run.summaryStatus = summary[6] || null;
    } else {
      acc.summaryOnlyCollections++;
    }
  }

  // Only the explicit "Running/Finished <name> Collection" announcement counts.
  // The original port also had a fallback that treated any centred banner text
  // as a collection name. Measured against the real logs it produced 643 hits
  // on a full run and 293 on an overlays-only run, all of it garbage: it was
  // scooping "Version: 2.4.8 (Docker: master)", "Total Memory: 62 GB",
  // "Starting 05:00 Run" and every line of the startup config dump. The rule
  // below finds 12 real names on the same full run. The fallback is gone.
  const explicit = COLLECTION_RE.exec(text);
  if (explicit) {
    const verb = explicit[1].toLowerCase();
    const name = explicit[2].trim();
    // `has` first so that a collection already being tracked can still record
    // its finish once the cap has been reached. Adding a name already in the
    // Set is a no-op, so this is identical to the previous `size < MAX` guard
    // for every input that guard admitted.
    if (acc.collections.has(name) || acc.collections.size < MAX_COLLECTIONS_TRACKED) {
      const order = acc.collections.size;
      acc.collections.add(name);
      let run = acc.collectionRuns.get(name);
      if (!run) {
        run = createCollectionRun(name, order);
        acc.collectionRuns.set(name, run);
      }
      if (verb === 'running') {
        run.started = true;
        if (stamp && !run.startedAt) run.startedAt = stamp[1];
        pushCollectionEvent(run, { kind: 'start', at: stamp ? stamp[1] : null });
        acc.openCollection = name;
      } else {
        run.finished = true;
        if (stamp) run.finishedAt = stamp[1];
        pushCollectionEvent(run, { kind: 'finish', at: stamp ? stamp[1] : null });
        if (acc.openCollection === name) acc.openCollection = null;
      }
    }
  } else if ((kind === 'error' || kind === 'warning') && acc.openCollection) {
    // Positional attribution, and nothing more: this line sat between a
    // collection's "Running" and its "Finished". It is not a claim that the
    // collection caused it, and the UI wording says so. Lines before the first
    // "Running" belong to no collection and are attributed to none.
    const run = acc.collectionRuns.get(acc.openCollection);
    if (run) {
      if (kind === 'error') run.errors++;
      else run.warnings++;
      pushCollectionEvent(run, { kind, at: stamp ? stamp[1] : null });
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
 * Seconds between two Kometa timestamps, or null when that cannot be measured.
 *
 * Kometa writes local wall-clock time with no zone, so both stamps are read as
 * the same clock and subtracted; the components are assembled through Date.UTC
 * so a DST boundary cannot silently shift one side. A missing stamp returns
 * null, and so does a negative result -- lines can appear out of order in a
 * concatenated or interleaved log, and a negative duration is evidence that
 * the measurement is not trustworthy rather than a number worth rendering.
 */
function stampSeconds(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(value || ''));
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000;
}

function collectionDuration(startedAt, finishedAt) {
  const a = stampSeconds(startedAt);
  const b = stampSeconds(finishedAt);
  if (a === null || b === null) return null;
  const seconds = b - a;
  return seconds >= 0 ? seconds : null;
}

/**
 * Resolve the per-collection detail into the shape the galaxy renders.
 *
 * Deliberately NOT folded into finalizeStats: that result is returned by the
 * log-tail route, which the Activity tab polls every 30 seconds, and an array
 * of every collection with every one of its events has no business riding
 * along with a tail nobody asked it for.
 *
 * `status` is a third state on purpose, exactly as `finalizeStats` has one: a
 * collection Kometa started and never finished is neither a success nor an
 * error, and calling it either would be a guess.
 */
function finalizeCollections(acc) {
  const runs = [...acc.collectionRuns.values()].sort((a, b) => a.order - b.order);
  return runs.map((run) => ({
    name: run.name,
    order: run.order,
    status: run.finished ? 'finished' : (run.started ? 'unfinished' : 'unknown'),
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationSeconds: collectionDuration(run.startedAt, run.finishedAt),
    errors: run.errors,
    warnings: run.warnings,
    // How many items the collection HOLDS, from Kometa's own summary table:
    // the ones it left alone plus the ones it added this run. `removed` is
    // deliberately not subtracted -- Kometa has already removed them, so they
    // are not in the collection that `added + unchanged` describes.
    //
    // null when the log printed no summary row for this collection. It is
    // never 0-by-default: an unmeasured collection must look unmeasured, the
    // same way an unmeasured duration does.
    itemCount: collectionItemCount(run),
    itemsAdded: run.itemsAdded,
    itemsUnchanged: run.itemsUnchanged,
    itemsRemoved: run.itemsRemoved,
    summaryStatus: run.summaryStatus,
    events: run.events.slice(),
    eventsTruncated: run.eventsTruncated,
  }));
}

/**
 * Items held, or null when the log never said.
 *
 * Both halves must be present. A row that gave `added` but not `unchanged` is
 * a row this parser did not understand, and half a sum is not a count.
 */
function collectionItemCount(run) {
  const added = run.itemsAdded;
  const unchanged = run.itemsUnchanged;
  if (!Number.isFinite(added) || !Number.isFinite(unchanged)) return null;
  return added + unchanged;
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

const LOG_FILTERS = new Set(['all', 'error', 'warning', 'issues', 'collections']);
function isLogFilter(value) {
  return typeof value === 'string' && LOG_FILTERS.has(value);
}

function createLogView(tailSize, filter = 'all') {
  if (!isLogFilter(filter)) throw new TypeError('Unknown log filter');
  const acc = createStats();
  const tail = new TailBuffer(clampTail(tailSize));
  let matchedLines = 0;
  return {
    push(line) {
      const kind = accumulateLine(acc, line);
      if (filter !== 'all' && filter !== kind
          && !(filter === 'issues' && (kind === 'error' || kind === 'warning'))
          && !(filter === 'collections' && COLLECTION_RE.test(line))) return;
      matchedLines++;
      tail.push({ line, kind: KIND_CODE[kind], number: acc.totalLines });
    },
    finish() {
      const rows = tail.toArray();
      const stats = finalizeStats(acc);
      return { lines: rows.map(row => row.line), kinds: rows.map(row => row.kind),
        lineNumbers: rows.map(row => row.number), filter, matchedLines,
        stats, totalLines: stats.totalLines };
    },
  };
}

module.exports = {
  isLogFilter,
  createLogView,
  LOG_NAME_RE,
  DEFAULT_TAIL_LINES,
  MAX_TAIL_LINES,
  MAX_COLLECTIONS_TRACKED,
  MAX_COLLECTION_EVENTS,
  KIND_CODE,
  TailBuffer,
  isValidLogName,
  clampTail,
  classifyLine,
  createStats,
  accumulateLine,
  finalizeStats,
  finalizeCollections,
  collectionItemCount,
  collectionDuration,
  analyze,
};
