'use strict';

// Is the uploads bind mount actually there?
//
// THE INCIDENT. Five images uploaded on 2 September between 23:22 and 23:31
// were recorded in blog_posts.metadata->>'image', served 200 to the admin UI,
// logged `[ADMIN] File uploaded`, and then ceased to exist. They were not in
// public/uploads, not in any of 36 backup archives, not anywhere on /mnt/user.
// They were never on the host at all: `public/uploads` was not yet a bind mount
// on that container, so server.js's
//
//     if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
//
// had conjured an ordinary directory inside the container's writable layer, and
// every write into it succeeded exactly as a real write does. The bytes died
// with the container. A sixth upload 20 minutes later survived only because a
// human copied it across by hand during the next deploy -- measured, not
// assumed: it carries mtime 23:51:54 against ctime 01:12:25, and `cp -p`
// preserves mtime while resetting ctime, whereas the eight astro-*.webp written
// directly show mtime == ctime. That copy recovered one file of six.
//
// So the defect is not ordering. The upload handler already writes the file
// before any database row exists. The defect is that an absent mount is
// INDISTINGUISHABLE FROM A PRESENT ONE at the moment of writing, and every
// signal the system produces -- HTTP status, log line, admin preview, the URL
// stored in the post -- reports a success that is real and not durable.
//
// WHY THIS IS A SENTINEL AND NOT A FILESYSTEM TEST.
// The obvious check is "is this path a different device from its parent". It is
// wrong. /tmp is a different device from /app/public and is not a bind mount;
// the predicate answers "mounted" for it. A fail-closed gate resting on a
// predicate that misclassifies is worse than the bug it prevents, because it
// refuses correct work for a reason nobody can reproduce.
//
// The exact answer lives in the Docker daemon, which the running app cannot ask
// -- inside /app a bind-mounted file is an ordinary file, which is precisely the
// mistake PR #121 fixed in the drift comparator by emitting `#mounted` from
// `docker inspect` at deploy time. This module reuses that division of labour
// rather than inventing a second mechanism. The deploy script, which CAN ask the
// daemon, writes a sentinel file into the HOST directory. The app only has to
// answer a question with no inference in it: is that file here?
//
// A directory conjured by mkdirSync cannot contain a file written to the host.
// If the sentinel is readable, the app is looking at the host directory. There
// is no device arithmetic, no /proc parsing in the decision, and nothing to
// misclassify.
//
// /proc/self/mountinfo IS read here -- but only to describe the failure in the
// error message, never to decide it. Diagnostics may be approximate; the gate
// may not.

const fs = require('fs');
const path = require('path');

const SENTINEL_NAME = '.mount-ok';

// Deliberately not an env var with a default that turns the gate off. The
// escape hatch is explicit opt-out (dev, CI, a laptop with no Docker at all),
// and it has to be spelled exactly; a typo leaves the gate ARMED rather than
// silently disarming it, which is the direction a mistake should fail in.
function mountRequired(env) {
  return String((env || {}).UPLOADS_REQUIRE_MOUNT ?? '1') !== '0';
}

// Read the kernel's view purely for the operator. Never consulted by check().
function describeMounts(mountinfoPath) {
  try {
    const raw = fs.readFileSync(mountinfoPath || '/proc/self/mountinfo', 'utf8');
    const points = raw
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(' ')[4])
      .filter((p) => p && p.startsWith('/app'));
    return points.length ? points.sort() : [];
  } catch {
    return [];
  }
}

// The whole decision. `status` is one of:
//   ok            sentinel read; this is the host directory
//   missing-dir   uploads directory does not exist (mkdirSync no longer hides this)
//   no-sentinel   directory exists but is not the mount, or the deploy never planted one
//   unreadable    sentinel exists and could not be read (EACCES on a mount we cannot use)
//   not-required  gate explicitly disabled
function check(uploadsDir, options) {
  const opts = options || {};
  if (!mountRequired(opts.env || process.env)) {
    return { ok: true, status: 'not-required', sentinel: null };
  }

  const sentinel = path.join(uploadsDir, SENTINEL_NAME);

  let dirOk = false;
  try {
    dirOk = fs.statSync(uploadsDir).isDirectory();
  } catch {
    dirOk = false;
  }
  if (!dirOk) {
    return { ok: false, status: 'missing-dir', sentinel };
  }

  // accessSync before readFileSync so an unreadable sentinel is reported as
  // unreadable rather than collapsing into "absent". Those are different
  // operator actions: one is a missing mount, the other is the EACCES
  // ownership fault this host has already hit once.
  let present = false;
  try {
    fs.statSync(sentinel);
    present = true;
  } catch {
    present = false;
  }
  if (!present) {
    return { ok: false, status: 'no-sentinel', sentinel };
  }

  try {
    fs.readFileSync(sentinel, 'utf8');
  } catch (err) {
    return { ok: false, status: 'unreadable', sentinel, error: err.code || String(err) };
  }

  return { ok: true, status: 'ok', sentinel };
}

function explain(result, uploadsDir, mountinfoPath) {
  if (result.ok) return '';
  const seen = describeMounts(mountinfoPath);
  const seenLine = seen.length
    ? `mounts visible under /app: ${seen.join(', ')}`
    : 'no mounts under /app are visible (or /proc/self/mountinfo is unreadable)';

  const why = {
    'missing-dir': `${uploadsDir} does not exist.`,
    'no-sentinel': `${result.sentinel} is absent, so ${uploadsDir} is NOT the host bind mount.`,
    unreadable: `${result.sentinel} exists but could not be read (${result.error}).`,
  }[result.status] || `uploads mount unusable (${result.status}).`;

  // Says what to do, because the operator reading this at 01:00 is the same
  // person who lost five files to the silent version of it.
  return [
    why,
    'Uploads are REFUSED rather than written, because a write here would report',
    'success and then be destroyed by the next container replacement. That is the',
    '2 September failure, in which five files were lost and one was recovered by hand.',
    seenLine,
    'Fix: bring the container up with ./public/uploads:/app/public/uploads mounted and',
    'run scripts/deploy-snfx-5.0.sh, which plants the sentinel. To run without a mount',
    'on purpose (dev, CI), set UPLOADS_REQUIRE_MOUNT=0.',
  ].join('\n  ');
}

module.exports = { check, explain, describeMounts, mountRequired, SENTINEL_NAME };
