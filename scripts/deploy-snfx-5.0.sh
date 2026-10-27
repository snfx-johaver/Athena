#!/usr/bin/env bash
#
# Deploy snfx-online to the NAS.
#
# Run this ON THE NAS after the payload has been copied across:
#
#     bash /mnt/user/appdata/snfx-online/scripts/deploy-snfx-5.0.sh /tmp/snfx-payload.tar
#
# The default app scope preserves independently deployed workers. First install
# or an intentional full-stack update requires DEPLOY_SCOPE=stack.
#
# Before a real deploy, validate retention without deleting anything:
#
#     DRY_RUN=1 KEEP_BACKUPS=10 bash /mnt/user/appdata/snfx-online/scripts/deploy-snfx-5.0.sh --backup-only snfx-5.0
#
# The archive is built on the workstation. That command is not incidental --
# every part of it is load-bearing, and three of the parts cost real time to
# learn:
#
#   git -c core.autocrlf=false -c core.eol=lf archive HEAD \
#       ':(exclude)public/models/*.glb' \
#       ':(exclude)public/audio' \
#       ':(exclude)public/models-alternative' \
#       ':(exclude)data' \
#       ':(exclude)public/uploads' \
#       '.' -o snfx-payload.tar
#
#   core.autocrlf=false     git archive HONOURS core.autocrlf, which is true on
#                           the Windows checkout. Without this every file lands
#                           on the Linux host with CRLF endings. It is silent.
#                           Shell scripts break in ways that read as corruption.
#                           A repo-level .gitattributes now pins eol=lf, so this
#                           flag is belt-and-braces rather than the only guard.
#
#   exclude data            data/ is tracked in git AND bind-mounted as the live
#   exclude public/uploads  site content. The repo copies are stale -- production
#                           content.json has been 4383 bytes against the repo's
#                           2931. Extracting them over the deploy dir destroys
#                           the owner's content. .dockerignore does NOT protect
#                           against this: it scopes the build context, not the
#                           host. Extraction below excludes them again anyway.
#
#   *.glb, not public/models
#                           public/audio and public/models-alternative are whole
#                           directories of unchanged binaries, so excluding them
#                           is safe: tar does not delete what is not in the
#                           archive, and the host copies survive.
#
#                           public/models is NOT such a directory. The 306MB is
#                           entirely .glb scene meshes; public/models/wakeword/
#                           is 3MB of ONNX graphs that 5.0 newly tracked in git.
#                           Excluding the parent would have shipped a release
#                           whose wake-word models reached the host only by
#                           accident of having been copied there by hand
#                           earlier. Excluding *.glb keeps the saving and ships
#                           the models. +3MB on a ~27MB payload.
#
#                           Whole-directory excludes are ONLY safe while those
#                           directories are unchanged. Check before every
#                           deploy:  git diff --name-status <lasttag> HEAD -- \
#                                      public/audio public/models-alternative
#
set -uo pipefail

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
ok()   { printf '    \033[32mok\033[0m   %s\n' "$*"; }
warn() { printf '    \033[33mwarn\033[0m %s\n' "$*"; }
die()  { printf '\n\033[31mSTOPPED: %s\033[0m\n' "$*" >&2; exit 1; }

PAYLOAD="${1:-}"

# BACKUP-ONLY MODE. `deploy-snfx-5.0.sh --backup-only [label]` runs the Backing
# up section and stops: no extraction, no rebuild, no container restart.
#
# It exists because of what the .deploy-backup directory actually contained. Of
# 73 tarballs, 21 followed this script's naming and averaged ~2.6 MB; the rest
# were hand-rolled `tar -czf` calls made by other sessions, and three of those
# were 437 MB each -- 8x larger, because a bespoke tar has none of the excludes
# below and swallows public/models, public/audio and public/models-alternative.
# Those three trees are ~585 MB of ONNX graphs and mesh data that are identical
# in every backup and recoverable from git in any case.
#
# So the fix is not another warning in a comment nobody reads: it is making the
# correct thing the easy thing. Anyone who needs a safety copy before touching
# the deploy dir now has one command that already knows the excludes, the naming
# convention, the pruning policy, and -- unlike every hand-rolled tar taken so
# far -- also captures the DATABASE, which none of the 73 contained.
BACKUP_ONLY=""
if [ "$PAYLOAD" = "--backup-only" ]; then
  BACKUP_ONLY=1
  PAYLOAD=""
  DEPLOY_LABEL="${2:-${DEPLOY_LABEL:-adhoc}}"
fi

DEPLOY_DIR="/mnt/user/appdata/snfx-online"
export COMPOSE_FILE="${DEPLOY_DIR}/docker-compose.legacy.yml"
export COMPOSE_PROJECT_NAME="snfx-online"
CONTAINER="snfx-online"
KOMETA_RUNNER_SERVICE="kometa-runner"
BROWSER_SERVICE="browser-worker"
UNRAID_METRICS_SERVICE="unraid-metrics"
BACKUP_DIR="${DEPLOY_DIR}/.deploy-backup"
LABEL="${DEPLOY_LABEL:-snfx-5.0}"
STAMP="$(date +%Y%m%d-%H%M%S)"
# Set DRY_RUN=1 to print every retention target without creating backups or deleting anything.
DRY_RUN="${DRY_RUN:-0}"
DEPLOY_SCOPE="${DEPLOY_SCOPE:-app}"
case "$DEPLOY_SCOPE" in
  app|stack) ;;
  *) die "DEPLOY_SCOPE must be app or stack" ;;
esac
case "$DRY_RUN" in
  0|1) ;;
  *) die "DRY_RUN must be 0 or 1" ;;
esac
[ "$DRY_RUN" = 0 ] || [ -n "$BACKUP_ONLY" ] ||
  die "DRY_RUN=1 requires --backup-only"

# ---------------------------------------------------------------------------
say "Preflight"
# ---------------------------------------------------------------------------

[ -d "$DEPLOY_DIR" ] || die "deploy dir $DEPLOY_DIR is missing"
cd "$DEPLOY_DIR" || die "cannot enter $DEPLOY_DIR"
# Explicit COMPOSE_FILE disables default-file discovery, including the generic installer stack.
# An initial migration payload may introduce the legacy file during extraction below.

if [ -n "$BACKUP_ONLY" ]; then
  ok "backup-only: no payload, nothing will be extracted, rebuilt or restarted"
else

[ -n "$PAYLOAD" ] || die "usage: $0 /path/to/snfx-payload.tar
       or: $0 --backup-only [label]"
[ -f "$PAYLOAD" ] || die "payload $PAYLOAD not found"
ok "payload $(du -h "$PAYLOAD" | cut -f1) at $PAYLOAD"

# Refuse a payload that would overwrite live content. This is the single most
# destructive mistake available here, it is completely silent when it happens,
# and it is trivial to detect beforehand -- so detect it.
if tar -tf "$PAYLOAD" | grep -qE '^(\./)?data/'; then
  die "this payload CONTAINS data/. Extracting it would overwrite the live site
    content with the stale copy from git. Rebuild the archive with
    ':(exclude)data'."
fi
ok "payload excludes data/"

# Same check for uploads, which became a bind mount in 4.24.0.
if tar -tf "$PAYLOAD" | grep -qE '^(\./)?public/uploads/'; then
  warn "payload contains public/uploads/ -- that path is bind-mounted and the
       host copy is authoritative. Extraction may clobber uploaded images."
fi

# CRLF detection. A payload built without core.autocrlf=false looks completely
# normal until something tries to execute it.
FIRST_SH="$(tar -tf "$PAYLOAD" | grep -m1 -E '\.sh$' || true)"
if [ -n "$FIRST_SH" ]; then
  if tar -xOf "$PAYLOAD" "$FIRST_SH" 2>/dev/null | head -c 4000 | grep -q $'\r'; then
    die "payload has CRLF line endings ($FIRST_SH).
    It was built without: git -c core.autocrlf=false -c core.eol=lf archive ..."
  fi
  ok "line endings are LF"
fi

fi   # end of the payload-only preflight (see BACKUP_ONLY above)

command -v docker >/dev/null 2>&1 || die "docker is not on PATH"

# ---------------------------------------------------------------------------
say "Backing up"
# ---------------------------------------------------------------------------

mkdir -p "$BACKUP_DIR"
BACKUP="${BACKUP_DIR}/${LABEL}-${STAMP}.tar.gz"

# THE EXCLUDED TREES, NAMED ONCE. These were previously spelled out only as
# `--exclude` flags on the tar below, which is fine while tar is the only
# reader -- but the audit added underneath is a second reader, and a list
# written twice is a list that drifts. An audit that checks for a tree the tar
# no longer excludes reports a stowaway that is not one; an audit that misses a
# tree the tar does exclude is the silent half, and silence is the failure mode
# this whole section exists to remove. So the tar flags are GENERATED from this
# array, and the audit reads the same array. They cannot disagree.
BACKUP_EXCLUDED_TREES=(.deploy-backup public/models public/audio public/models-alternative node_modules)

# Report which of the excluded trees an archive actually carries, and how many
# entries were read to decide. The entry count is not decoration: `tar -tzf` on
# an unreadable or truncated archive prints nothing and exits non-zero, and an
# empty listing contains no stowaways -- which is indistinguishable from a
# clean archive unless the caller can see that nothing was read. The count is
# what lets "no stowaways" mean "looked and found none" rather than "did not
# look", which is the exact vacuous pass that put `#excluded data 0` past the
# drift comparator.
#
# Output: "<entries>|<space separated trees>". Dots in the tree names are
# escaped before they reach grep -E, because `.deploy-backup` unescaped is a
# pattern matching `Xdeploy-backup` too.
archive_excluded_trees() {
  local archive="$1" listing entries pattern t found
  listing="$(tar -tzf "$archive" 2>/dev/null | sed 's#^\./##')"
  entries="$(printf '%s' "$listing" | grep -c . || true)"
  pattern=""
  for t in "${BACKUP_EXCLUDED_TREES[@]}"; do
    pattern="${pattern}${pattern:+|}$(printf '%s' "$t" | sed 's/[].[^$*\\]/\\&/g')"
  done
  found="$(printf '%s\n' "$listing" \
    | grep -oE "^(${pattern})/" | sed 's#/$##' | sort -u | tr '\n' ' ')"
  printf '%s|%s' "$entries" "${found% }"
}

# Back up the deploy dir WITHOUT the giant binary trees and without the backup
# directory itself, which would otherwise grow geometrically.
if [ "$DRY_RUN" = 1 ]; then
  ok "would create backup at $BACKUP"
else
  TAR_EXCLUDES=()
  for t in "${BACKUP_EXCLUDED_TREES[@]}"; do TAR_EXCLUDES+=(--exclude="./$t"); done
  tar -czf "$BACKUP" \
    "${TAR_EXCLUDES[@]}" \
    -C "$DEPLOY_DIR" . 2>/dev/null \
    || warn "backup reported errors -- check $BACKUP before continuing"
  [ -f "$BACKUP" ] || die "backup was not created; refusing to deploy without one"
  ok "backup $(du -h "$BACKUP" | cut -f1) at $BACKUP"

  # THE STOWAWAY AUDIT. Measured in .deploy-backup: of 73 tarballs only 21 came
  # from this script; the rest were hand-rolled `tar -czf` calls from coding
  # sessions, and three of those were 437 MB against this script's ~54 MB. The
  # cause is not carelessness about size, it is that a bespoke tar has none of
  # the excludes above and silently swallows public/models, public/audio and
  # public/models-alternative -- ~585 MB of binaries identical in every backup.
  #
  # This audits the archive THIS script just wrote, so it is a self-check on the
  # generated flags rather than a lecture aimed at other people's scripts. It
  # warns rather than dies: an oversized backup is still a backup, and refusing
  # to deploy because a safety copy was too thorough would trade a real benefit
  # for a hygiene complaint. Nothing here deletes anything.
  AUDIT="$(archive_excluded_trees "$BACKUP")"
  AUDIT_ENTRIES="${AUDIT%%|*}"
  AUDIT_TREES="${AUDIT#*|}"
  if [ "${AUDIT_ENTRIES:-0}" -eq 0 ] 2>/dev/null; then
    warn "could not read $BACKUP back to audit it -- the exclude audit did NOT run.
       This is an instrument failure, not a clean result."
  elif [ -n "$AUDIT_TREES" ]; then
    warn "this backup carries excluded tree(s): ${AUDIT_TREES}
       That is the 437 MB shape. The archive is kept -- nothing is deleted --
       but the excludes above did not take effect and it is 8x larger than it
       needs to be."
  else
    ok "backup carries no excluded tree (${AUDIT_ENTRIES} entries audited)"
  fi
fi

# The database. This is NOT in the tarball above, and its absence was a real
# gap rather than a theoretical one.
#
# The site's posts do not live in data/. data/posts.json is there, parses
# cleanly, and has been stale since May: it yields five posts against a live
# site with ten and reports no galleries at all. That is the most dangerous
# shape a wrong answer can take, because it is plausible -- "0 posts" makes a
# careful reader suspicious, "5 posts, 0 galleries" reads like a partial data
# regression and gets acted on. The ten real posts are rows in blog_posts in
# the snfx-postgres container, one directory over, and nothing here held a
# copy of them.
#
# It matters on a deploy specifically, because server.js applies DDL to this
# database every time it boots -- the auth/audit migration and the Frost
# Command Center block are both executed on start-up. Both are idempotent
# today, and "today" is the whole point: the safety of a migration is a
# property of the SQL currently in the image, not a property of the backup. A
# deploy ships a new image and then runs its DDL against the owner's only copy
# of the content.
#
# This warns rather than stops. A deploy has no known path to data loss, so
# refusing to ship an urgent fix because postgres hiccuped would trade a
# certain cost against a hypothetical one. The warning is repeated in the
# closing summary so it cannot scroll past.
PG_CONTAINER="${PG_CONTAINER:-snfx-postgres}"
PG_USER="${PG_USER:-homeadmin}"
PG_DB="${PG_DB:-snfx}"
DB_BACKUP="${BACKUP_DIR}/${LABEL}-${STAMP}.sql.gz"
DB_BACKUP_OK=""

# Count the data rows pg_dump wrote for one table, by reading its COPY block
# rather than believing an exit code. A dump that failed halfway still exits 0
# through a pipe, still gzips, and still looks like a backup.
dump_rows() {
  zcat "$1" 2>/dev/null | awk -v t="$2" '
    $0 ~ "^COPY public\\." t " " { inblock = 1; next }
    inblock && $0 == "\\."       { inblock = 0 }
    inblock                      { n++ }
    END                          { print n + 0 }'
}

if [ "$DRY_RUN" = 1 ]; then
  ok "would create database backup at $DB_BACKUP"
elif ! docker ps --format '{{.Names}}' | grep -qx "$PG_CONTAINER"; then
  warn "$PG_CONTAINER is not running -- NO DATABASE BACKUP TAKEN"
elif ! docker exec "$PG_CONTAINER" pg_dump -U "$PG_USER" -d "$PG_DB" 2>/dev/null | gzip -c > "$DB_BACKUP"; then
  rm -f "$DB_BACKUP"
  warn "pg_dump failed -- NO DATABASE BACKUP TAKEN"
elif ! gzip -t "$DB_BACKUP" 2>/dev/null; then
  warn "the database dump is not a valid gzip stream -- NOT A USABLE BACKUP"
else
  # blog_posts is the payload; admin_users is a known-non-empty positive
  # control. Without it, a zero from a broken counter is indistinguishable
  # from a zero from an empty table, and both read as "backup fine, site
  # empty" -- which is the wrong half to believe.
  POSTS="$(dump_rows "$DB_BACKUP" blog_posts)"
  CONTROL="$(dump_rows "$DB_BACKUP" admin_users)"
  if [ "$CONTROL" -lt 1 ] 2>/dev/null; then
    warn "dump verification is unreliable: the admin_users control found 0 rows.
    Treat the blog_posts count below as unverified."
  fi
  LIVE="$(docker exec "$PG_CONTAINER" psql -U "$PG_USER" -d "$PG_DB" -tAc 'select count(1) from blog_posts' 2>/dev/null | tr -d '[:space:]')"
  if [ -n "$LIVE" ] && [ "$POSTS" != "$LIVE" ]; then
    warn "the dump holds $POSTS blog_posts rows but the database has $LIVE.
    The backup is incomplete; do not rely on it."
  else
    DB_BACKUP_OK=1
    ok "database $(du -h "$DB_BACKUP" | cut -f1) at $DB_BACKUP ($POSTS blog_posts rows counted inside it)"
  fi
fi

# ---------------------------------------------------------------------------
# Retention. Measured before this existed: 73 tarballs, 2.7 GB, spanning six
# days, growing 33 -> 73 in about 26 hours. No rm, no `find -mtime`, no
# `tail -n +N` anywhere in either script -- the directory had no upper bound at
# all and never had.
#
# Severity, stated accurately because it would be easy to overstate: this is
# NOT a disk-fill risk. The pool has 1.7 TB free. It is hygiene, and the reason
# to fix it anyway is that an unbounded directory of near-identical archives
# makes the one you actually want harder to find at the moment you are least
# able to look carefully.
#
# Two safety properties, both deliberate:
#
#   1. NEVER PRUNE ON THE STRENGTH OF AN UNVERIFIED BACKUP. The whole argument
#      for deleting the old ones is that a newer one exists, so if the newest
#      is not a readable archive that argument is simply false. `gzip -t` is
#      cheap and turns "we have 10 backups" into "we have 10 backups and the
#      one we would reach for first opens".
#   2. A FLOOR UNDER THE POLICY ITSELF. KEEP_BACKUPS=0 from a typo or a stray
#      export would otherwise mean "delete everything, including the one taken
#      four seconds ago, immediately before an extraction". The floor of 3
#      makes the destructive setting unreachable rather than merely unlikely.
# ---------------------------------------------------------------------------

KEEP_BACKUPS="${KEEP_BACKUPS:-10}"

# ONE COMPOSITION, TWO READERS. The set of backups a run owns was spelled out at
# both the deletion site and the survivor recount, and only the $stamp COMPONENT
# was shared between them. Sharing the parts is not sharing the composition: the
# separator, the label, the shape and the suffix were still assembled twice, so
# an edit to one site gives the recount a different population than the deletion
# had, and the `ok:` line then describes a set the prune never touched.
#
# That is not hypothetical here. It has already happened once in this function,
# when the first version declared $stamp inside `list="$(`, which is a subshell,
# so the recount in the parent read an EMPTY pattern and reported "0 remain"
# while ten files sat on disk. A variable introduced to stop two sites
# disagreeing can still be scoped so that only one of them can see it -- and the
# fix for that was to move the declaration, which left the two compositions
# standing. This removes them.
#
# The two readers had also drifted in MECHANISM, not just in text: the deletion
# globbed with `for` and skipped non-existent matches with `[ -e ]`, while the
# recount piped the same glob through `ls -1`. On an unmatched pattern those
# differ -- `for` iterates the literal unexpanded pattern and the guard drops it,
# `ls` errors to /dev/null -- so the two sites agreed by arithmetic coincidence
# rather than by construction. Now there is one traversal and one guard.
#
# Parameters rather than the caller's locals. Bash would let this read $prefix
# and $stamp straight out of prune_backups' scope, but then the helper silently
# picks up whatever happens to be in scope, and the day prune_backups stops
# declaring one it reads a global instead. Passed explicitly, a caller that
# forgets an argument trips `set -u` at the assignment, loudly, on the first run.
owned_backups() {
  local dir="$1" label="$2" shape="$3" suffix="$4" f
  for f in "$dir"/"$label"$shape"$suffix"; do
    [ -e "$f" ] || continue
    printf '%s\n' "$f"
  done
}

backup_families() {
  local dir="$1" suffix="$2" suffix_re f base
  case "$suffix" in
    .tar.gz) suffix_re='\.tar\.gz' ;;
    .sql.gz) suffix_re='\.sql\.gz' ;;
    *)
      warn "retention: unsupported backup suffix '$suffix' -- pruning nothing."
      return 0
      ;;
  esac
  for f in "$dir"/*"$suffix"; do
    [ -e "$f" ] || continue
    base="${f##*/}"
    if [[ "$base" =~ ^(.+)-[0-9]{8}-[0-9]{6}${suffix_re}$ ]]; then
      printf '%s-\n' "${BASH_REMATCH[1]}"
    fi
  done | sort -u
}

prune_all_backups() {
  local suffix="$1" keep="$2" families prefix
  families="$(
    {
      backup_families "$BACKUP_DIR" "$suffix"
      # A dry run has no new file on disk, but its would-be family must still
      # be exercised exactly as a real backup made by this invocation would be.
      if [ "$DRY_RUN" = 1 ]; then printf '%s-\n' "$LABEL"; fi
    } | sort -u
  )"
  [ -n "$families" ] || return 0
  while IFS= read -r prefix; do
    [ -n "$prefix" ] || continue
    prune_backups "$suffix" "$keep" "$prefix"
  done <<BACKUP_FAMILIES
$families
BACKUP_FAMILIES
}

prune_backups() {
  local suffix="$1" keep="$2" list count newest doomed n f left sig
  # IDENTITY. The population a retention policy may delete has to be the
  # population the policy created. `.deploy-backup` on the NAS holds 34 archives
  # across 23 label families, and only 11 belong to this script's series; the
  # rest are 23 files across 22 families, checkpoints taken by hand before
  # risky work -- pre-4.23.0, pre-5.4.7, files-511, pre-5.5.2, which has two
  # runs 16 seconds apart. Globbing `*.tar.gz` counts all 34 toward
  # `count`, and since retention keeps the NEWEST, the deliberate checkpoints
  # are precisely the ones it deletes first. At KEEP_BACKUPS=10 the next deploy
  # would remove 24 archives, every hand-made checkpoint among them, and print
  # `ok: retention: pruned 24 old *.tar.gz, 10 remain of 34` -- with all three
  # numbers correct.
  #
  # Scope this operation to exactly one label family. prune_all_backups()
  # discovers every timestamp-shaped family and invokes this function once per
  # family, so a label rename does not orphan the old series and no family can
  # consume another family's keep budget. Singleton and two-file checkpoints
  # remain below the threshold and are left untouched.
  #
  # The dumps have the same shape: 12 *.sql.gz across 3 families, 10 of them
  # this script's and the other two hand-made -- db-511, db-pre512 -- and being
  # the oldest they are the first two an unscoped prune would take.
  #
  # The trailing hyphen is load-bearing. It makes the prefix a token boundary:
  # measured, `snfx-5.0*` also matches `snfx-5.0.8-...` and `pre-513*` also
  # matches `pre-5130-...`, while `snfx-5.0-*` and `pre-513-*` match neither.
  # Both of those pairs exist in the live directory, so without the hyphen the
  # shorter label prunes the longer one and the fix is only half applied.
  local prefix="${3-${LABEL}-}"

  # TYPE before magnitude. `[ "$keep" -lt 3 ]` on a non-numeric value writes
  # "integer expected" to stderr and returns NON-ZERO, so the floor's `if` is
  # false and execution falls THROUGH it -- into the pruning path, not away
  # from it. For a whitespace value that is not even a loud failure:
  # `$(( + 1))` is valid arithmetic evaluating to 1, so `tail -n +1` selects
  # the ENTIRE list and every backup is deleted, under an `ok:` line reading
  # "pruned 8 old, kept the newest   of 8".
  #
  # Measured, not theorised: KEEP_BACKUPS=' ' and a bare tab both took 8 files
  # to 0 and reported success. `set -u` rescues the alphabetic cases, because
  # `$((abc + 1))` is an unbound variable; it cannot rescue whitespace.
  #
  # The general form is worth more than the fix: the fallthrough of a
  # destructive predicate must land on the SAFE side. A guard whose failure
  # mode is "proceed" is not a guard.
  case "$keep" in
    ''|*[!0-9]*)
      warn "KEEP_BACKUPS=[$keep] is not a whole number -- pruning nothing."
      return 0
      ;;
  esac

  # A type guard is not a value guard. The `case` above establishes that every
  # character is a digit; it does NOT establish that the two things which go on
  # to read this variable agree about what number it is. They don't:
  # `[ "$keep" -lt 3 ]` parses decimal, and `$((keep + 1))` parses a leading
  # zero as OCTAL. Measured against 12 real backups:
  #
  #   KEEP_BACKUPS=0012  ->  `[ ]` read 12 and skipped the prune. Octal would
  #                          have read 10 and pruned two. So the two readers
  #                          genuinely disagree, in the same function.
  #   KEEP_BACKUPS=010   ->  kept 8 when the operator asked for 10, and said so
  #                          in an `ok:` line with honest-looking numbers.
  #   KEEP_BACKUPS=08    ->  "value too great for base" on stderr, retention
  #                          silently stops running FOREVER, still prints `ok:`.
  #
  # Neither direction destroys anything -- 08/09 make backups accumulate rather
  # than vanish -- but the reporting failure is the same one fixed below, one
  # layer down: something failed and the operator was told ok. Force base 10 so
  # there is exactly one reading of the value, before anything reads it.
  # A character guard plus base normalisation still does not bound MAGNITUDE.
  # `$(( ))` is 64-bit and wraps SILENTLY, so a value above 2^64 arrives as a
  # small number and prunes with it. Measured against 12 real backups:
  #
  #   KEEP_BACKUPS=18446744073709551619   (2^64+3)   pruned 9, "3 remain of 12"
  #   KEEP_BACKUPS=18446744073709551626   (2^64+10)  pruned 2, "10 remain of 12"
  #   KEEP_BACKUPS=9223372036854775808    (2^63)     wrapped NEGATIVE; the floor
  #                                                  caught this one by luck
  #
  # A request to keep eighteen quintillion backups deletes nine of twelve, and
  # every number on the resulting `ok:` line is TRUE -- the survivor recount
  # below is working perfectly and reporting an honest description of a
  # destructive act. That is the failure mode this whole function was rewritten
  # to remove, arriving through the one property nobody had bounded.
  #
  # This predates the base-10 normalisation and is not caused by it: the same
  # three values prune identically without it. What the normalisation did change
  # is that it swallowed the `integer expected` noise these values used to emit,
  # so the path went from wrong-and-loud to wrong-and-silent.
  #
  # Bound the significant digits before any arithmetic reads them. Leading zeros
  # are stripped first so that a padded-but-sane value is not refused: nine
  # digits is a billion backups, which is not a number anyone means.
  sig="$keep"
  while [ "${#sig}" -gt 1 ] && [ "${sig#0}" != "$sig" ]; do sig="${sig#0}"; done
  if [ "${#sig}" -gt 9 ]; then
    warn "KEEP_BACKUPS=[$keep] is too large to be a backup count -- pruning nothing."
    return 0
  fi

  keep=$((10#$keep))

  if [ "$keep" -lt 3 ]; then
    warn "KEEP_BACKUPS=$keep is below the floor of 3 -- pruning nothing"
    return 0
  fi

  # Newest-first BY MTIME. The names carry timestamps, but only the 21 taken by
  # this script share its prefix; the rest are hand-named (pre-5.4.7-,
  # crlf-normalize-, gallery-, ...), so a lexical sort would interleave several
  # unrelated naming schemes and call the result chronological. mtime is the
  # only ordering here that actually means "newest".
  #
  # `ls -1t` is NOT a total order: on equal mtimes GNU ls falls back to name
  # ASCENDING, and the fallback runs in the wrong direction for these names.
  # Measured on six backups sharing one mtime, keep=3:
  #
  #   survivors: predeploy-20260901, -20260902, -20260903
  #   i.e. the three OLDEST kept and the three NEWEST deleted, under
  #   `ok: retention: pruned 3 old *.tar.gz, 3 remain of 6` -- every number true.
  #
  # A tie is not exotic here: two labels taken in the same second tie, coarse
  # filesystem timestamp granularity ties, and anything that copies a backup
  # set without preserving mtimes ties the whole directory at once. The one
  # backup you want after a bad deploy is the newest, and that is precisely the
  # one this deletes.
  #
  # So make the order total: mtime descending, then name descending, which for
  # timestamp-bearing names puts the later one first and for the hand-named
  # strays is at least deterministic. `stat` is required rather than fallen back
  # from -- a fallback that silently orders differently is how this defect got
  # here.
  if ! command -v stat >/dev/null 2>&1; then
    warn "stat is unavailable, so backups cannot be ordered by mtime -- pruning nothing."
    return 0
  fi
  # The trailing hyphen is not enough on its own, and the peer's counterexample
  # is better than mine: `pre-` IS a prefix of `pre-4.23.0-`, so a
  # `--backup-only pre` run pulls 17 files into scope, 16 of them deliberate
  # checkpoints under other labels, and prunes 7 of them at KEEP_BACKUPS=10.
  # That needs no hostile input -- just the word `pre`, which is the most
  # natural thing to type before risky work and is already on disk as a label.
  #
  # So bound the SHAPE as well as the prefix: match the `-YYYYMMDD-HHMMSS`
  # stamp this script itself writes at :87/:146/:188. Then `pre-` matches
  # `pre-20260904-004958` and not `pre-4.23.0-...` or `pre-513-...`, because
  # neither has eight digits where the stamp requires them. Derived from the
  # naming code rather than from a list of today's labels -- a blocklist of
  # colliding names would encode the current directory into a rule someone has
  # to maintain, which is the failure this whole sequence has been about.
  #
  # Verified against the real set: every archive and dump present carried the
  # stamp, none was an exception, so the partition is clean and stays clean for
  # anything this script creates tomorrow.
  #
  # That count is deliberately not written here as a number. Two of us measured
  # this directory hours apart and got 46 and 48; neither was stale, because a
  # deploy ran between the readings and wrote exactly one archive and one dump.
  # A bare total in a comment is a claim about an INSTANT, recorded without the
  # instant, in a place nothing re-derives it -- a cache with no invalidation,
  # which later reads as a contradiction between two correct measurements. The
  # standing property is what belongs in prose; the count belongs to whoever
  # runs `ls` and says when.
  #
  # Held in a variable, unquoted where the glob is composed, so the shape cannot
  # drift between the deletion and the recount. Declared HERE, outside the
  # command substitution below: the first version of this declared it inside
  # `list="$(`, which is a subshell, so the recount in the parent read an empty
  # pattern and reported "0 remain" while ten files sat on disk. The floor added
  # two rounds ago is what caught it -- it printed a warning instead of a
  # confident `ok`, which is the whole point of it. A variable introduced to stop
  # two sites disagreeing can still be scoped so that only one of them can see
  # it. Both sites now reach the pattern through owned_backups(), so the
  # composition itself is single-sourced and not merely its parts.
  local stamp='[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]'
  list="$(
    {
      owned_backups "$BACKUP_DIR" "$prefix" "$stamp" "$suffix"
      if [ "$DRY_RUN" = 1 ] && [ "$prefix" = "${LABEL-}-" ]; then
        case "$suffix" in
          .tar.gz) printf '%s\n' "$BACKUP" ;;
          .sql.gz) printf '%s\n' "$DB_BACKUP" ;;
        esac
      fi
    } |
      while IFS= read -r f; do
        if [ "$DRY_RUN" = 1 ] &&
           { [ "$f" = "$BACKUP" ] || [ "$f" = "$DB_BACKUP" ]; }; then
          printf '9999999999\t%s\n' "$f"
        else
          printf '%s\t%s\n' "$(stat -c %Y "$f" 2>/dev/null || printf 0)" "$f"
        fi
      done | sort -k1,1nr -k2,2r | cut -f2-
  )"
  [ -n "$list" ] || return 0

  count="$(printf '%s\n' "$list" | wc -l | tr -d ' ')"

  # A PRODUCTION ORACLE FOR THE SHAPE FILTER. Measured on the live directory,
  # every real archive and dump already carries the stamp -- so the REJECTING
  # branch of this filter is never taken by a real file, and on today's data the
  # filter is a no-op. That leaves it tested exclusively by fixtures, with no
  # production oracle at all, and BOTH of its failure directions are symptomless:
  # a pattern bug that wrongly ACCEPTS is invisible, because nothing is present
  # for it to wrongly accept; a pattern bug that wrongly REJECTS shows up only as
  # under-pruning, which is silent, non-destructive, and indistinguishable from
  # "the threshold has not been reached yet". Neither direction produces a
  # symptom, so neither direction produces a report.
  #
  # The collision this filter exists for is a property of the LABEL SET, and the
  # label set is a handful of hand-chosen strings that grow whenever someone
  # types `--backup-only <something>`. The next collision arrives exactly the way
  # the last one did, and no test written today anticipates the string.
  #
  # So compare the two readers on every run: files this label owns by SHAPE
  # against files it owns by NAME alone. They are equal on today's data, cost one
  # glob, and the first time they differ is the first time a file exists that the
  # two readers disagree about -- which is the whole class, caught by the run
  # rather than by a test written in advance of imagining it.
  #
  # Never fatal. It reports and the prune proceeds on the SHAPED set, which is
  # the smaller and therefore conservative one. A divergence means files are out
  # of scope, never that extra files came into it.
  # $count IS the shaped count -- the same value the deletion slices against and
  # the `ok:` line reports, not a second reading of the same set. A `wc -l` on
  # $list written out again here would have reintroduced, inside the very guard
  # added to catch the split, the exact split this function has now been bitten
  # by seven times. I wrote it that way first and caught it on re-read.
  local loose
  loose="$(
    {
      owned_backups "$BACKUP_DIR" "$prefix" '*' "$suffix"
      if [ "$DRY_RUN" = 1 ] && [ "$prefix" = "${LABEL-}-" ]; then
        case "$suffix" in
          .tar.gz) printf '%s\n' "$BACKUP" ;;
          .sql.gz) printf '%s\n' "$DB_BACKUP" ;;
        esac
      fi
    } | wc -l | tr -d ' '
  )"
  if [ "${loose:-0}" -ne "${count:-0}" ]; then
    warn "retention: $loose *$suffix carry the label '$prefix' but only $count
         carry the timestamp this script writes. Pruning those $count only --
         the rest are out of scope by shape. If they are this script's, the
         shape filter is wrong; if they are not, the label collides."
  fi

  if [ "$count" -le "$keep" ]; then
    ok "retention: $count *$suffix, at or under the $keep kept"
    return 0
  fi

  newest="$(printf '%s\n' "$list" | head -n1)"
  if [ "$DRY_RUN" = 1 ] &&
     { [ "$newest" = "$BACKUP" ] || [ "$newest" = "$DB_BACKUP" ]; }; then
    :
  elif ! gzip -t "$newest" 2>/dev/null; then
    warn "the newest *$suffix ($newest) is not a valid gzip stream -- pruning
         NOTHING. Deleting old backups is only justified by a good new one."
    return 0
  fi

  doomed="$(printf '%s\n' "$list" | tail -n +"$((keep + 1))")"
  n=0
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    if [ "$DRY_RUN" = 1 ]; then
      printf '    would delete %s\n' "$f"
      n=$((n + 1))
    else
      rm -f "$f" && n=$((n + 1))
    fi
  done <<PRUNE_LIST
$doomed
PRUNE_LIST
  if [ "$DRY_RUN" = 1 ]; then
    ok "retention dry-run: would prune $n old *$suffix, $((count - n)) remain of $count"
    return 0
  fi
  # Report what SURVIVED, counted from the directory, rather than what $keep
  # claimed would survive. The line this replaces printed "kept the newest
  # $keep of $count" -- so on the whitespace path it announced "kept the
  # newest   of 8" while the directory held nothing. A success line derived
  # from the intent instead of the outcome cannot report the outcome.
  #
  # This is the same token argument as the front door: the value that says
  # what happened has to come from the thing that happened.
  #
  # So this stays a SECOND, INDEPENDENT read of the directory -- deliberately
  # not `count - n`, which would be arithmetic about the deletion rather than
  # evidence of it, and would agree with itself no matter what `rm` did. What it
  # must NOT be independent about is WHICH FILES it looks at: scoped differently
  # from the deletion, it reports on a population the prune never touched and the
  # floor below fires on files this run had no say over. Same composition via
  # owned_backups(), same traversal, same existence guard -- one reader, run
  # twice, which is the only kind of independence worth having here.
  left="$(owned_backups "$BACKUP_DIR" "$prefix" "$stamp" "$suffix" | wc -l | tr -d ' ')"
  if [ "${left:-0}" -lt 3 ]; then
    warn "retention: pruned $n *$suffix and only ${left:-0} remain -- expected at
         least 3. Something routed around the floor; investigate before the
         next deploy relies on a backup being there."
    return 0
  fi
  ok "retention: pruned $n old *$suffix, $left remain of $count"
}

prune_all_backups '.tar.gz' "$KEEP_BACKUPS"

# GATE THE DUMP PRUNE ON THE VERDICT THIS SCRIPT ALREADY REACHED, rather than
# on the weaker one prune_backups can reach by itself.
#
# The two series are not symmetric, and the asymmetry is invisible from inside
# prune_backups, which sees only a directory and a suffix.
#
# The TARBALL series is covered on both arms. Missing: the `[ -f "$BACKUP" ]
# || die` above returns before retention is ever reached. Corrupt: the
# `gzip -t "$newest"` inside prune_backups refuses to delete anything. So
# "deleting old backups is only justified by a good new one" is genuinely
# enforced for *.tar.gz.
#
# The DUMP series is covered on one arm. The database backup deliberately
# warns instead of dying -- a deploy has no known path to data loss, so
# refusing to ship an urgent fix because postgres hiccuped trades a certain
# cost against a hypothetical one. That call is right, and its consequence is
# that control reaches retention with NO new dump in two of the failure paths:
# the container not running, and pg_dump failing, which removes the partial
# file. In both, the newest *.sql.gz on disk is an OLD dump, `gzip -t` passes
# because it is a perfectly good old dump, and the prune proceeds -- deleting
# dump history on a run that took no dump.
#
# The remaining path is the reason this is a gate and not a comment. When the
# dump is VALID GZIP BUT INCOMPLETE, the file exists, it sorts newest, and
# `gzip -t` passes. This script has already counted its rows against the live
# table and already printed "The backup is incomplete; do not rely on it" --
# and then, thirty lines later, relies on it. dump_rows exists precisely
# because "a dump that failed halfway still exits 0 through a pipe, still
# gzips, and still looks like a backup". `gzip -t` IS that property. The
# stronger verdict was sitting in a variable the whole time; the instrument
# existed and was never pointed at the second site.
#
# DRY_RUN has no dump to verify and must still exercise the retention report,
# so it keeps the path it always had.
if [ "$DRY_RUN" = 1 ] || [ -n "$DB_BACKUP_OK" ]; then
  prune_all_backups '.sql.gz' "$KEEP_BACKUPS"
else
  warn "retention: NOT pruning *.sql.gz -- no verified new dump this run. Old
       dumps are kept precisely because this run failed to replace them."
fi
ok "backup dir is now $(du -sh "$BACKUP_DIR" 2>/dev/null | cut -f1)"

if [ -n "$BACKUP_ONLY" ]; then
  say "Backup complete -- backup-only mode, nothing was deployed"
  printf '
  files     %s
  db dump   %s

  Nothing was extracted, rebuilt or restarted. The container is untouched.
' "$BACKUP" "$(if [ -n "$DB_BACKUP_OK" ]; then printf '%s' "$DB_BACKUP"; else printf '*** NONE TAKEN ***'; fi)"
  exit 0
fi

# Preserve the currently-running image before we replace it. This is what makes
# a fast rollback possible at all; rebuilding from source takes minutes and
# needs a working build.
#
# The tag carries the version it holds. An earlier draft used a fixed
# `snfx-rollback:pre-${LABEL}`, and deploying 5.0.0 silently moved that tag off
# the 4.24.0 image it had been pointing at onto the 4.24.3 one -- leaving the
# older image dangling and one `docker image prune` away from deletion. A tag
# whose name does not say what it holds is a tag that will eventually be
# reused. This one does, so preserving a second baseline adds a tag rather than
# overwriting one.
CURRENT_IMAGE="$(docker inspect -f '{{.Image}}' "$CONTAINER" 2>/dev/null || echo '')"
if [ -n "$CURRENT_IMAGE" ]; then
  PREV_VERSION="$(docker exec "$CONTAINER" node -p "require('/app/package.json').version" 2>/dev/null || echo unknown)"
  PRESERVE_TAG="snfx-rollback:pre-${LABEL}-${PREV_VERSION}"

  # Refuse to move an existing tag onto a different image. If it already points
  # here the deploy is being re-run, which is fine.
  EXISTING="$(docker images --no-trunc --format '{{.ID}}' "$PRESERVE_TAG" 2>/dev/null | head -1)"
  if [ -n "$EXISTING" ] && [ "$EXISTING" != "$CURRENT_IMAGE" ]; then
    die "$PRESERVE_TAG already exists and points at a different image.
    Moving it would orphan the image it currently holds, which is somebody's
    rollback. Retag or remove it deliberately, then re-run."
  fi

  docker tag "$CURRENT_IMAGE" "$PRESERVE_TAG" 2>/dev/null \
    && ok "preserved running image (${PREV_VERSION}) as ${PRESERVE_TAG}" \
    || warn "could not preserve the running image"

  # Prove it survived, rather than assuming the tag took. This image is the
  # entire Level 2 rollback; discovering it is missing during an incident is
  # discovering it too late.
  docker image inspect "$PRESERVE_TAG" >/dev/null 2>&1 \
    || die "the preserved image $PRESERVE_TAG is not retrievable; refusing to deploy"
fi

# ---------------------------------------------------------------------------
say "Extracting"
# ---------------------------------------------------------------------------

# --no-overwrite-dir keeps existing directory permissions, which matters because
# the container runs as a non-root user and a permissions change on data/ has
# already caused an EACCES crash-loop on this host once.
#
# data/ and public/uploads/ are bind-mounted live state: the host copy is the
# only copy and it is newer than anything in git. The payload is checked above
# for data/, but checking is not the same as preventing -- so extraction also
# refuses these paths outright. A payload built with the wrong pathspec then
# costs a warning instead of the owner's site content.
tar -xf "$PAYLOAD" -C "$DEPLOY_DIR" --no-overwrite-dir \
  --exclude='./data' --exclude='data' \
  --exclude='./public/uploads' --exclude='public/uploads' \
  || die "extraction failed; restore from $BACKUP"
ok "extracted (data/ and public/uploads/ left untouched)"

# ---------------------------------------------------------------------------
# The wake-word ONNX graphs survived the deploy: PRESENCE *AND* IDENTITY.
#
# PR #184 retired this detector by SETTING rather than by deletion --
# `voiceTriggerMode: 'wake-word-model'` is still selectable in the admin panel,
# because the model is the evidence of how that approach failed. So a deploy
# that drops these files does not remove a dead feature; it turns a retained
# option into a lie on the box. The option still appears, and fails only when
# chosen, and whoever chooses it is precisely the person trying to A/B the old
# detector against the new trigger.
#
# Until now this whole section existed only as the commentary at the top of
# this file. The models reached the host by an earlier manual copy and have
# survived every deploy since purely because `tar -x` does not delete what it
# was not given. That is works-by-accident, and the accident is one pathspec
# away from ending -- README's archive line excluded `public/models` WHOLE
# until this commit, and a payload built from it carries none of these files.
#
# WHY HASHES AND NOT NAMES OR SIZES. `frost.onnx` is a 15,926-byte graph whose
# weights live in the sidecar `frost.onnx.data` at 610,176 bytes. A transfer
# that lands every name but truncates or empties the sidecar leaves ALL FOUR
# FILES PRESENT and the model unloadable, so a presence check passes on a stub.
# Size is closer but still not identity: it cannot see a corrupted interior.
#
# WHY THE PAYLOAD IS THE EXPECTED VALUE, not a table of constants. Hard-coding
# today's digests would assert "the model has not changed", which is a claim
# about a model version and would fire -- correctly, but uselessly -- the first
# time the detector is legitimately retrained. What is worth asserting is that
# THE DEPLOY PRESERVED WHAT IT WAS GIVEN, so the payload is hashed as the
# source of truth and compared against what landed on disk. The expected value
# travels with the release.
#
# TWO SURFACES, AND THEY ARE NOT THE SAME QUESTION. "Is the model on the box?"
# is a fact about the FILESYSTEM after extraction. "Did the deploy preserve
# what it was given?" is a fact about the PAYLOAD. The check below answers both,
# separately, and only the first one is allowed to stop a deploy -- see the
# table over the floor for why conflating them produces a false abort.
# ---------------------------------------------------------------------------
WAKEWORD_RE='^(\./)?public/models/wakeword/[^/]+$'

# Original member names, NOT normalised: `tar -xO` must be asked for the file
# by the name the archive actually stores. Only the on-disk path is normalised.
WW_MEMBERS="$(tar -tf "$PAYLOAD" | grep -E "$WAKEWORD_RE" || true)"
WW_COUNT="$(printf '%s' "$WW_MEMBERS" | grep -c . || true)"

# ---------------------------------------------------------------------------
# THE FLOOR IS A PROPERTY OF THE DISK, NOT OF THE PAYLOAD.
#
# `tar -x` does not delete what it was not given. That is the whole reason the
# graphs have survived every deploy so far, and it cuts both ways:
#
#   payload has them | disk had them    | production | correct verdict
#   -----------------+------------------+------------+-----------------
#   yes              | --               | fine       | pass
#   no               | yes              | fine       | WARN, do not stop
#   no               | names, 0 bytes   | broken     | die
#   no               | no               | broken     | die
#
# An earlier version of this check read `WW_COUNT` -- the PAYLOAD's member
# count -- and died on row 2. That is a false abort: an archive built with the
# superseded README recipe, extracted onto a box that already has the models,
# leaves the site perfectly functional. Stopping it helps nobody, and a guard
# that stops good deploys gets commented out within a week.
#
# So the fatal floor below counts what is ON DISK after extraction. It is the
# assertion that must never be vacuous, because it holds regardless of what the
# payload contained -- and it catches a case the payload-count version could
# not see at all: a box that never had the models, being deployed to with an
# archive that happens to carry them is fine, but one that does not is not.
#
# ROW 3 IS AN AMENDMENT, and it is the same mistake this file has now made
# twice in a row. `-type f` counts NAMES. The commentary above this block
# already argues, about the identity check, that
#
#   "a transfer that lands every name but truncates or empties the sidecar
#    leaves ALL FOUR FILES PRESENT and the model unloadable, so a presence
#    check passes on a stub"
#
# and that reasoning was applied to identity and then not applied here. The
# floor asked "are there four things called .onnx?" when the question it exists
# to answer is "are there four GRAPHS?". A directory of four zero-byte files is
# COHERENT with row 2 -- the payload carries nothing to compare, so the identity
# loop below is legitimately empty and cannot fire -- and the deploy printed a
# green presence line over an unloadable model. Reachable by an interrupted
# copy of the models onto the host, then any deploy built with the superseded
# README recipe.
#
# So the floor counts files of NON-ZERO SIZE. The name count is kept, because
# "nothing is there" and "four stubs are there" need different instructions:
# an operator told "there are NO wake-word graphs" who then runs `ls` and sees
# four files concludes the guard is broken, and a guard believed to be broken
# is a guard about to be commented out.
#
# It stays a FLOOR. It does not assert the four expected names, because the
# host has no ref to derive that set from -- the same discipline `treeFloor`
# and `lockfileFloor` keep in deploy-drift.js: derive what is derivable, and do
# not claim an equality that is not.
# ---------------------------------------------------------------------------
WW_DIR="${DEPLOY_DIR}/public/models/wakeword"

# The instrument is checked before its result is trusted. `find` returns 0 for
# "looked, found nothing" and non-zero for "could not look"; collapsing those
# two into a bare count would turn an unreadable directory into a clean zero,
# which is the exact vacuous-pass shape this whole block exists to refuse.
if [ -d "$WW_DIR" ]; then
  if ! WW_DISK="$(find "$WW_DIR" -maxdepth 1 -type f -print 2>/dev/null)"; then
    die "could not enumerate ${WW_DIR} -- the wake-word models were NOT checked.
    This is an instrument failure, not a clean result: treat the state of the
    models as unknown. Restore from $BACKUP if the site misbehaves."
  fi
  WW_DISK_COUNT="$(printf '%s' "$WW_DISK" | grep -c . || true)"

  # The same instrument discipline a second time, for the same reason. This is
  # the listing the FLOOR reads, so swallowing its failure would put the
  # vacuous pass back exactly where it was taken out.
  if ! WW_REAL="$(find "$WW_DIR" -maxdepth 1 -type f -size +0c -print 2>/dev/null)"; then
    die "could not size the files in ${WW_DIR} -- the wake-word models were NOT
    checked. ${WW_DISK_COUNT} name(s) are there, but a name is not a graph and
    this is an instrument failure, not a clean result. Restore from $BACKUP if
    the site misbehaves."
  fi
  WW_REAL_COUNT="$(printf '%s' "$WW_REAL" | grep -c . || true)"

  if ! WW_STUBS="$(find "$WW_DIR" -maxdepth 1 -type f -size 0c -print 2>/dev/null)"; then
    WW_STUBS=''
  fi
else
  WW_DISK_COUNT=0
  WW_REAL_COUNT=0
  WW_STUBS=''
fi

if [ "$WW_REAL_COUNT" -eq 0 ] && [ "$WW_DISK_COUNT" -gt 0 ]; then
  die "every wake-word file on disk is ZERO BYTES after extraction.

    Looked in: ${WW_DIR}

$(printf '%s' "$WW_STUBS" | sed 's/^/      /')

    All ${WW_DISK_COUNT} name(s) are present, so an \`ls\` here looks correct and a
    presence check passes. None of them contains a graph: frost.onnx cannot
    load without its weights, and this box offers 'wake-word-model' in the
    admin panel as an option that fails only when somebody chooses it.

    The payload carried ${WW_COUNT} wake-word member(s). If that is zero it could
    not have repaired them and the stubs predate this deploy -- rebuild the
    next archive with the line below. If it is not zero then the extraction
    itself wrote them empty, and the identity comparison further down would
    have refused them too; it simply never got the chance.

    The tree has already been extracted. Restore from $BACKUP.

      git -c core.autocrlf=false -c core.eol=lf archive HEAD \\
        ':(exclude)public/models/*.glb' ':(exclude)public/audio' \\
        ':(exclude)public/models-alternative' ':(exclude)data' \\
        ':(exclude)public/uploads' '.' -o snfx-payload.tar"
fi

if [ "$WW_REAL_COUNT" -eq 0 ]; then
  die "there are NO wake-word graphs on disk after extraction.

    Looked in: ${WW_DIR}

    The wake-word ONNX graphs are tracked in git and 'wake-word-model' is still
    a selectable voiceTriggerMode, so a box without them offers an option in the
    admin panel that fails only when somebody chooses it -- and that somebody is
    whoever is trying to A/B the old detector against the new trigger.

    The tree has already been extracted. Restore from $BACKUP.

    If the payload was built with ':(exclude)public/models' it excluded the
    whole tree. The archive must exclude ONLY the scene meshes:

      git -c core.autocrlf=false -c core.eol=lf archive HEAD \\
        ':(exclude)public/models/*.glb' ':(exclude)public/audio' \\
        ':(exclude)public/models-alternative' ':(exclude)data' \\
        ':(exclude)public/uploads' '.' -o snfx-payload.tar"
fi
ok "wake-word graphs present on disk (${WW_REAL_COUNT} non-empty files)"

# The floor is met, but a stub sitting beside real graphs still makes the model
# unloadable -- and if the payload carries nothing, the identity loop below will
# never look at it. Say so, by name.
#
# WARN AND NOT DIE, deliberately. This deploy did not create the stub: `tar -x`
# does not empty what it was not given, so a zero-byte file that survives here
# was already zero before the archive landed. Killing a deploy over a
# pre-existing condition it cannot repair is the false-abort shape that made
# the payload-count floor useless, and the operator's remedy -- ship an archive
# that actually carries public/models/wakeword -- is a deploy, not a rollback.
if [ "$WW_REAL_COUNT" -gt 0 ] && [ -n "$WW_STUBS" ]; then
  warn "$(printf '%s' "$WW_STUBS" | grep -c . || true) wake-word file(s) on disk are ZERO BYTES:

$(printf '%s' "$WW_STUBS" | sed 's/^/         /')

       The model is incomplete and will fail to load, even though the other
       ${WW_REAL_COUNT} file(s) are intact. The deploy is not stopped HERE: if the
       payload carried these members the identity check below refuses them,
       and if it carried none then nothing this deploy did could have emptied
       a file it was never given. Ship an archive that carries
       public/models/wakeword to repair it."
fi

# ---------------------------------------------------------------------------
# Identity, for whatever the payload actually carried.
#
# If the payload carries no wake-word members this loop is LEGITIMATELY empty,
# and that is now safe to allow: the floor above has already established that
# the models are on disk. What is not safe is letting an empty loop print the
# green identity line, so the zero case takes the warn branch and never reaches
# the `ok`. A measurement that did not happen must not wear the colour of one
# that agreed.
# ---------------------------------------------------------------------------
if [ "$WW_COUNT" -eq 0 ]; then
  warn "this payload carries no wake-word members, so identity was NOT verified.
       The ${WW_REAL_COUNT} non-empty file(s) on disk are left over from an earlier
       deploy, which is why this is a warning and not a stop.
       This archive could not have restored them: it was built with a pathspec
       that excludes public/models whole. Rebuild the next one with

         git -c core.autocrlf=false -c core.eol=lf archive HEAD \\
           ':(exclude)public/models/*.glb' ':(exclude)public/audio' \\
           ':(exclude)public/models-alternative' ':(exclude)data' \\
           ':(exclude)public/uploads' '.' -o snfx-payload.tar"
elif ! command -v sha256sum >/dev/null 2>&1; then
  warn "sha256sum is unavailable -- the ${WW_COUNT} wake-word file(s) were NOT
       verified for identity. Presence alone passes on a truncated sidecar."
else
  WW_VERIFIED=0
  while IFS= read -r m; do
    [ -n "$m" ] || continue
    rel="${m#./}"
    landed="${DEPLOY_DIR}/${rel}"

    [ -f "$landed" ] || die "the payload carries ${rel} but it is not on disk after
    extraction. The wake-word model is incomplete and will fail to load.
    The tree has already been extracted -- restore from $BACKUP."

    want="$(tar -xOf "$PAYLOAD" "$m" 2>/dev/null | sha256sum | cut -d' ' -f1)"
    got="$(sha256sum < "$landed" | cut -d' ' -f1)"

    # An unreadable member yields the digest of an empty stream on both sides
    # only if the landed file is also empty; otherwise it mismatches and dies
    # below. But a payload member that cannot be read at all is an instrument
    # failure, so say so rather than letting it score as agreement.
    [ -n "$want" ] || die "could not read ${m} out of the payload to hash it.
    This is an instrument failure, not agreement: identity is unverified.
    The tree has already been extracted -- restore from $BACKUP."

    if [ "$want" != "$got" ]; then
      die "${rel} does not match the payload after extraction.

    payload  ${want}
    on disk  ${got}

    The graph landed but its bytes differ -- a truncated or partially written
    file. $(basename "$rel") is unloadable in this state. Restore from $BACKUP."
    fi
    WW_VERIFIED=$((WW_VERIFIED + 1))
  done <<EOF
$WW_MEMBERS
EOF

  # The post-condition is read back from the loop, not from the intent. If the
  # `while` ran zero times despite a non-zero member count -- a subshell, a
  # here-doc that did not expand -- the two numbers disagree and that is a
  # measurement failure, not a pass.
  [ "$WW_VERIFIED" -eq "$WW_COUNT" ] || die "the wake-word check compared ${WW_VERIFIED} file(s)
    but the payload declared ${WW_COUNT}. The verification loop did not run over
    the set it reported on; treat this as unverified."

  ok "wake-word models byte-identical to the payload (${WW_VERIFIED} files, sha256)"
fi

# ---------------------------------------------------------------------------
say "Reconciling the uploads bind mount"
# ---------------------------------------------------------------------------

# public/uploads is bind-mounted, so the host directory SHADOWS whatever the
# image contains -- anything baked in at that path becomes invisible. If a new
# image ships images the host does not have, they vanish on start with no error.
HOST_UPLOADS="${DEPLOY_DIR}/public/uploads"
mkdir -p "$HOST_UPLOADS"
HOST_COUNT="$(find "$HOST_UPLOADS" -type f 2>/dev/null | wc -l | tr -d ' ')"
ok "host uploads dir holds ${HOST_COUNT} files"

if docker ps --format '{{.Names}}' | grep -qx "$CONTAINER"; then
  MISSING=0
  FAILED=0
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    if [ ! -e "${HOST_UPLOADS}/${f}" ]; then
      if docker cp "${CONTAINER}:/app/public/uploads/${f}" "${HOST_UPLOADS}/${f}" 2>/dev/null; then
        warn "copied missing upload from image: ${f}"; MISSING=$((MISSING+1))
      else
        # This branch is the 2 September loss. On that deploy the same recovery
        # ran, six files were only inside the container, and ONE was copied
        # across -- the survivor carries mtime 23:51:54 against ctime 01:12:25,
        # the signature of `cp -p`, while files written directly show the two
        # equal. The other five were never on the host and are in none of the
        # 36 backups. A copy that fails here must not be a line of scrollback.
        warn "FAILED to rescue ${f} from the container"; FAILED=$((FAILED+1))
      fi
    fi
  done < <(docker exec "$CONTAINER" sh -c 'ls -1 /app/public/uploads 2>/dev/null' || true)
  [ "$MISSING" -eq 0 ] && ok "no uploads were only present inside the image"
  [ "$FAILED" -eq 0 ] || die "${FAILED} upload(s) exist ONLY inside the container and could not be
    copied to the host. Continuing would destroy them when the container is
    replaced -- this is exactly how five images were lost on 2 September.
    Recover them by hand before re-running:
      docker exec ${CONTAINER} ls -1 /app/public/uploads
      docker cp ${CONTAINER}:/app/public/uploads/<name> ${HOST_UPLOADS}/"
fi

# ---------------------------------------------------------------------------
# Plant the durability sentinel.
#
# The application cannot ask the Docker daemon what is mounted -- inside /app a
# bind-mounted path is an ordinary path, which is the same blindness PR #121
# fixed in the drift comparator by emitting `#mounted` from `docker inspect`.
# So the deploy, which CAN ask, leaves a token in the HOST directory, and the
# app's test becomes "can I read that token" rather than any inference about
# devices or mount tables.
#
# A directory conjured by the app's old mkdirSync could never contain this file.
# That is the whole mechanism: it turns an unanswerable question into a
# filesystem read that cannot be wrong.
#
# Written BEFORE `up` so the very first request the new container serves already
# sees it. Written unconditionally so a mount that was re-pointed at an empty
# host directory is re-blessed rather than silently refusing every upload.
# ---------------------------------------------------------------------------
UPLOADS_SENTINEL="${HOST_UPLOADS}/.mount-ok"
printf 'planted by deploy-snfx-5.0.sh at %s for %s\n' "$(date -Is)" "$LABEL" > "$UPLOADS_SENTINEL" \
  || die "cannot write ${UPLOADS_SENTINEL}. The host uploads directory is not
    writable, so every upload would be refused. Fix ownership first."
ok "planted uploads durability sentinel"

# Ownership, and why the uid is READ rather than written down. The Dockerfile
# uses `adduser -S snfx`, which lets Alpine choose; it is currently 100, and a
# base-image bump can change it without any change here. A hard-coded 100 would
# be correct until the day it silently was not, and the symptom would be every
# upload failing with EACCES.
if docker ps --format '{{.Names}}' | grep -qx "$CONTAINER"; then
  APP_UID="$(docker exec "$CONTAINER" id -u 2>/dev/null || echo '')"
  APP_GID="$(docker exec "$CONTAINER" id -g 2>/dev/null || echo '')"
  if [ -n "$APP_UID" ] && [ -n "$APP_GID" ]; then
    chown -R "${APP_UID}:${APP_GID}" "$HOST_UPLOADS" 2>/dev/null \
      && ok "uploads owned by container user ${APP_UID}:${APP_GID}" \
      || warn "could not chown ${HOST_UPLOADS} to ${APP_UID}:${APP_GID}"
  else
    warn "could not read the container's uid; skipping the uploads chown"
  fi
fi

# ---------------------------------------------------------------------------
say "Building and starting"
# ---------------------------------------------------------------------------

if ! grep -qE '^BROWSER_WORKER_TOKEN=.{32,}$' .env 2>/dev/null; then
  [ "$DEPLOY_SCOPE" = stack ] ||
    die "app-only deployment requires the existing BROWSER_WORKER_TOKEN.
    Bootstrap dependencies explicitly with DEPLOY_SCOPE=stack; do not rotate a live worker token."
  BROWSER_WORKER_TOKEN="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
  [ "${#BROWSER_WORKER_TOKEN}" -eq 64 ] ||
    die "could not generate BROWSER_WORKER_TOKEN"
  printf '\nBROWSER_WORKER_TOKEN=%s\n' "$BROWSER_WORKER_TOKEN" >> .env
  chmod 600 .env 2>/dev/null || true
  ok "generated dedicated browser-worker token"
fi

compose_container_id() {
  local service="$1" ids count
  if ! ids="$(docker compose ps -q "$service" 2>/dev/null)"; then
    die "could not query Compose for service ${service}.
    docker compose ps ${service}
    docker compose logs --tail 100 ${service}"
  fi
  ids="$(printf '%s\n' "$ids" | tr -d '\r' | sed '/^[[:space:]]*$/d')"
  if [ -z "$ids" ]; then
    count=0
  else
    count="$(printf '%s\n' "$ids" | wc -l | tr -d ' ')"
  fi
  case "$count" in
    1) COMPOSE_CONTAINER_ID="$ids" ;;
    0) die "Compose did not report a container for service ${service}.
         docker compose ps ${service}
         docker compose logs --tail 100 ${service}" ;;
    *) die "Compose reported ${count} containers for service ${service}; expected exactly one.
         container IDs:
$(printf '%s\n' "$ids" | sed 's/^/           /')
         docker compose ps ${service}" ;;
  esac
}

worker_is_healthy() {
  local container="$1" worker="$2" unavailable="$3" status healthy=""
  for _ in $(seq 1 45); do
    sleep 2
    status="$(docker inspect -f '{{.State.Health.Status}}' "$container" 2>/dev/null || echo unknown)"
    if [ "$status" = "healthy" ]; then
      healthy="yes"; break
    fi
    if [ "$status" = "unhealthy" ]; then break; fi
  done
  [ -n "$healthy" ] || die "${worker} did not become healthy.
    docker logs --tail 100 ${container}
    ${unavailable}"
  ok "${worker} is healthy and private"
}

start_deploy_services() {
  [ -f "$COMPOSE_FILE" ] || die "explicit legacy Compose file is missing; refusing generic stack fallback"
  local service dependency_id running
  if [ "$DEPLOY_SCOPE" = app ]; then
    for service in redis "$BROWSER_SERVICE" "$UNRAID_METRICS_SERVICE" "$KOMETA_RUNNER_SERVICE"; do
      compose_container_id "$service"
      dependency_id="$COMPOSE_CONTAINER_ID"
      running="$(docker inspect -f '{{.State.Running}}' "$dependency_id" 2>/dev/null)" ||
        die "cannot inspect existing ${service}; no app cutover performed"
      [ "$running" = true ] || die "${service} is not running; no app cutover performed"
      if [ "$service" != "$KOMETA_RUNNER_SERVICE" ]; then
        worker_is_healthy "$dependency_id" "$service" \
          "app-only deployment requires existing healthy dependencies; use DEPLOY_SCOPE=stack for explicit bootstrap"
      fi
    done
    docker compose up -d --build --no-deps "$CONTAINER" ||
      die "app build or start failed; see scripts/rollback-snfx-5.0.sh"
  else
    docker compose up -d --build "$CONTAINER" "$KOMETA_RUNNER_SERVICE" "$BROWSER_SERVICE" "$UNRAID_METRICS_SERVICE" ||
      die "stack build or start failed; see scripts/rollback-snfx-5.0.sh"
  fi
}

start_deploy_services

# `container_name` is the requested final name, not a reliable runtime handle.
# Compose can leave a healthy replacement under a generated name after a prior
# recreate. Resolve the actual container IDs from the service model, including
# independently deployed workers preserved by the default app-only cutover.
compose_container_id "$BROWSER_SERVICE"
BROWSER_CONTAINER="$COMPOSE_CONTAINER_ID"
compose_container_id "$UNRAID_METRICS_SERVICE"
UNRAID_METRICS_CONTAINER="$COMPOSE_CONTAINER_ID"
compose_container_id "$KOMETA_RUNNER_SERVICE"
KOMETA_RUNNER_CONTAINER="$COMPOSE_CONTAINER_ID"

# ---------------------------------------------------------------------------
say "Verifying"
# ---------------------------------------------------------------------------

HEALTHY=""
for _ in $(seq 1 45); do
  sleep 2
  STATUS="$(docker inspect -f '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || echo unknown)"
  RUNNING="$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)"
  if [ "$STATUS" = "healthy" ] || { [ "$STATUS" = "unknown" ] && [ "$RUNNING" = "true" ]; }; then
    HEALTHY="yes"; break
  fi
  if [ "$STATUS" = "unhealthy" ]; then break; fi
done
[ -n "$HEALTHY" ] || die "container did not become healthy.
    docker logs --tail 100 ${CONTAINER}
    rollback: bash ${DEPLOY_DIR}/scripts/rollback-snfx-5.0.sh"
ok "container is healthy"

worker_is_healthy "$BROWSER_CONTAINER" "browser worker" \
  "the main site may still be healthy, but browser tasks are unavailable"
worker_is_healthy "$UNRAID_METRICS_CONTAINER" "Unraid metrics worker" \
  "the main site may still be healthy, but GPU and disk metrics are unavailable"

KOMETA_RUNNER_RUNNING=""
for _ in $(seq 1 45); do
  sleep 2
  KOMETA_RUNNER_STATE="$(docker inspect -f '{{.State.Running}}' "$KOMETA_RUNNER_CONTAINER" 2>/dev/null || echo false)"
  if [ "$KOMETA_RUNNER_STATE" = "true" ]; then
    KOMETA_RUNNER_RUNNING="yes"; break
  fi
done
[ -n "$KOMETA_RUNNER_RUNNING" ] || die "Kometa runner did not remain running.
    docker logs --tail 100 ${KOMETA_RUNNER_CONTAINER}
    Curator run jobs are unavailable"
ok "Kometa runner is running and isolated"

VERSION="$(docker exec "$CONTAINER" node -p "require('/app/package.json').version" 2>/dev/null || echo unknown)"
ok "running version ${VERSION}"

# The crash-loop this host suffered was a write permission failure on the
# bind-mounted content file, and it only appeared once the app tried to write.
# Prove writability explicitly rather than inferring it from a healthy check.
if docker exec "$CONTAINER" sh -c 'touch /app/data/.writecheck && rm -f /app/data/.writecheck' 2>/dev/null; then
  ok "container can write /app/data"
else
  die "container CANNOT write /app/data -- this is the EACCES crash-loop.
    Fix ownership on ${DEPLOY_DIR}/data before continuing."
fi
# Same probe for uploads. This one is NOT fatal -- a broken upload path degrades
# the admin panel, it does not crash the app -- but it must self-repair, because
# a warning that recurs on every deploy and needs a human is a warning that gets
# skimmed. It was skimmed: the bind mount arrived in 4.24.0 with the host dir
# 0775 root:root, so the container (uid 100 / gid 101) fell through to "others",
# got r-x, and image uploads were silently broken from that release until 5.4.12.
#
# The container's gid is READ FROM THE CONTAINER, never hardcoded. A literal 101
# here would be correct only for as long as the Dockerfile's adduser happens to
# land on the same number -- a fact that lives in another file and is free to
# change without anything here failing. Ask the process that has to do the write.
uploads_writable() {
  docker exec "$CONTAINER" sh -c \
    'touch /app/public/uploads/.writecheck && rm -f /app/public/uploads/.writecheck' 2>/dev/null
}
if uploads_writable; then
  ok "container can write /app/public/uploads"
else
  # Bracket the repair with its OWN baseline. HOST_COUNT was captured before the
  # docker-cp reconciliation above, which is allowed to add files -- comparing
  # against it would make a successful reconcile look like corruption. Measure
  # immediately before the thing being guarded, or the guard reports on the wrong
  # interval.
  PRE_COUNT="$(find "$HOST_UPLOADS" -type f 2>/dev/null | wc -l | tr -d ' ')"
  APP_GID="$(docker exec "$CONTAINER" id -g 2>/dev/null | tr -d '\r\n ')"
  if [ -n "$APP_GID" ]; then
    warn "container cannot write /app/public/uploads -- repairing to gid ${APP_GID}"
    # chgrp + g+w only. Never chown the contents and never touch the files: the
    # host directory is the sole source of truth for uploads and the owner's
    # media lives here.
    chgrp "$APP_GID" "$HOST_UPLOADS" 2>/dev/null || true
    chmod g+w "$HOST_UPLOADS" 2>/dev/null || true
    if uploads_writable; then
      ok "container can write /app/public/uploads (repaired)"
    else
      warn "container STILL cannot write /app/public/uploads -- image uploads will fail.
    Inspect: ls -ld ${HOST_UPLOADS} (needs write for gid ${APP_GID})"
    fi
  else
    warn "container cannot write /app/public/uploads -- image uploads will fail"
  fi
  # The repair changes permissions, never contents. Prove that, rather than
  # asserting it: the file count must survive.
  POST_COUNT="$(find "$HOST_UPLOADS" -type f 2>/dev/null | wc -l | tr -d ' ')"
  if [ "$POST_COUNT" = "$PRE_COUNT" ]; then
    ok "uploads intact after repair (${POST_COUNT} files)"
  else
    die "uploads file count changed during permission repair: ${PRE_COUNT} -> ${POST_COUNT}.
    Nothing in this step should touch contents. Restore from the backup taken above."
  fi
fi

if docker exec "$CONTAINER" node -e "JSON.parse(require('fs').readFileSync('/app/data/content.json','utf8'))" 2>/dev/null; then
  ok "data/content.json parses"
else
  die "data/content.json does not parse. Restore it, then investigate."
fi

# THE PUBLIC FRONT DOOR -- NOT THIS SCRIPT'S TO FIX, AND NOTHING ELSE LOOKS AT IT.
#
# Measured 2026-09-04: http://snfx.nl/ answers 200 with a 494-byte Synology DSM
# page whose script sends the browser to https://<host>:5001. A visitor who types
# "snfx.nl" gets that, because browsers still default to http. HTTPS is correct
# and unaffected, so every check above stays green while the first thing a
# stranger touches is a storage appliance's landing page.
#
# SEVERITY CORRECTED 2026-09-05 -- DOWNWARDS, WHICH IS THE HARDER DIRECTION.
# This block used to say the DSM console was "advertised to the public internet"
# and that the page "sends visitors to the NAS admin login". Both overstated it.
# Re-measured against the public IP from this host's hairpinning vantage point,
# with :443 as a known-positive control and a junk port plus :2201 as
# known-negatives, so the probe could be shown capable of saying both words:
# 5000 and 5001 are BOTH FILTERED from outside. The redirect therefore dead-ends
# in a connection timeout. The login form is not reachable and never was; what
# leaks is the appliance's identity and its port numbers. That is information
# disclosure, not an exposed admin console.
#
# The distinction is not pedantry, because it changes what a reader does next.
# "Admin console on the internet" reads as drop-everything, and the fastest fix
# to hand -- closing :80 at the gateway -- is the one that quietly breaks the
# Let's Encrypt renewal that issues the certificate this site serves on :443.
# An overstated severity is not a safe error: it buys urgency with a worse fix.
#
# What survives the correction is still worth knowing. First contact lands on a
# dead page, and the domain cannot be HSTS-preloaded: hstspreload.org rejects it
# with `redirects.http.no_redirect` AND `max_age.below_1_year` (the proxy sends
# 15768000, the list needs 31536000). Both still true, re-measured 2026-09-16.
#
# CORRECTED 2026-09-16 -- THE SENTENCE THAT USED TO END THAT PARAGRAPH WAS WRONG.
# It read: "Until preload lands, the upgrade only protects repeat visitors, so
# first contact is the exposed case." Measured against a genuinely clean Chrome
# profile -- fresh --user-data-dir, never having loaded the site, so holding no
# HSTS entry at all -- first contact is ALSO upgraded: 307 to https, then the
# 301 to www, then 200. The exposed case is not first contact; it is clients
# with no upgrade behaviour of their own.
#
# The mechanism is the point, and it is NOT HSTS: a first-ever visit has no HSTS
# entry to act on. The positive control isolates it -- rerunning that same clean
# profile with --disable-features=HttpsUpgrades,HttpsFirstBalancedMode,... makes
# the 307 vanish and lands on this very page, whose JS then dead-ends on
# https://snfx.nl:5001 with ERR_CONNECTION_REFUSED. So the rescue is the
# browser's own HTTPS-Upgrades default, which this domain does not own and
# cannot rely on staying put.
#
# NONE OF WHICH CHANGES WHAT THIS CHECK SHOULD DO. It probes with raw curl, and
# curl is exactly the population that still dead-ends. The DSM verdict below is
# correct and stays. What changed is only the severity story told to the reader:
# browsers are fine, non-browser clients are not.
#
# Full measurements, populations and controls: docs/snfx-front-door.md
#
# AND THE OBVIOUS REMEDIATION HAS A TRAP. The natural DSM action is a reverse
# proxy rule for :80, and for the bare apex it happens to work: the app's own
# lib/canonicalHost.js answers `snfx.nl` with a 301 to https://www.snfx.nl. But
# that module deliberately excludes the www host to avoid a redirect loop, so
# the same rule applied to www.snfx.nl proxies cleartext straight through and
# answers 200 over http. HSTS is ignored when it arrives over http, so that
# outcome serves the whole site unencrypted -- strictly worse than the dead page
# it replaced, and it would look like a fix. It has to be a real 301 on BOTH
# names, with /.well-known/acme-challenge left reachable.
#
# Checked HERE because this host's vantage point was verified to be the public
# one: it resolves snfx.nl to 62.45.77.146 and hairpins back through the same
# port-80 forward a stranger traverses, returning the identical 494 bytes. That
# was measured, not assumed -- the opposite was assumed first and was wrong.
#
# NEVER FATAL. The deploy neither caused this nor can repair it, and blocking
# releases on a router setting would just teach everyone to pass --force. It
# warns on every run, with the exact remediation, so it cannot rot into folklore.
#
# Classification is a FUNCTION so a test can drive it from fixtures. A check that
# needs the live internet to run is a check that gets skipped on the first
# offline day, and a skipped check counted as a pass is what this whole
# catalogue is about. It reports NOT_MEASURED as its own verdict, distinct from
# both pass and fail, because "the probe never ran" must never read as "fine".
front_door_verdict() {
  # $1 = HTTP status as curl reported it, $2 = file holding the response body
  #
  # ANYTHING THAT IS NOT A THREE-DIGIT STATUS MEANS THE PROBE DID NOT COMPLETE.
  # Not a literal "000" test, because that was too narrow and shipped broken:
  # `curl -w '%{http_code}' ... || echo 000` prints curl's OWN "000" on a DNS
  # failure AND exits non-zero, so the substitution captured "000000", missed the
  # equality, and fell through to UNEXPECTED. An unreachable front door reported
  # as an unexpected one is exactly the confusion the token exists to prevent.
  # This form also covers the empty string, which is what a host with no curl
  # at all produces. Measured on the NAS, not reasoned about.
  case "$1" in
    [1-5][0-9][0-9]) ;;
    *) echo NOT_MEASURED; return ;;
  esac
  # The DSM page is identified by its own markup, not by its byte length: 494 is
  # today's size and would drift silently on any Synology update, whereas a page
  # that stops containing prefer_https has stopped being that page.
  if grep -q 'prefer_https' "$2" 2>/dev/null; then echo DSM; return; fi
  case "$1" in
    301|308) echo REDIRECT ;;
    *)       echo UNEXPECTED ;;
  esac
}

FRONT_HOST="${FRONT_DOOR_HOST:-snfx.nl}"
FRONT_BODY="/tmp/.snfx-frontdoor.$$"
# One request, not two: fetching the body and the status separately would let the
# verdict describe two different responses.
#
# `|| true` and never `|| echo <something>`: curl already reports its own failure
# status through -w, so appending to it corrupts the value rather than defaulting
# it. The guard is here only so a future `set -e` cannot abort the deploy on an
# unreachable front door, which is the one outcome this check must survive.
FRONT_CODE="$(curl -s -o "$FRONT_BODY" -w '%{http_code}' --max-time 15 \
  "http://${FRONT_HOST}/" 2>/dev/null || true)"
case "$(front_door_verdict "$FRONT_CODE" "$FRONT_BODY")" in
  REDIRECT)
    ok "public front door redirects http -> https (${FRONT_CODE})" ;;
  DSM)
    warn "public front door serves the SYNOLOGY DSM landing page (HTTP ${FRONT_CODE}).
    http://${FRONT_HOST}/ bounces to :5001, which is FILTERED from outside, so
    visitors hit a dead end. This is NOT a reachable admin login (measured).
    HTTPS is unaffected; this is the port-80 forward, not the container.
    Fix on the DSM (192.168.1.2, behind the UniFi gateway): a real 301 covering
    BOTH ${FRONT_HOST} AND www.${FRONT_HOST}. A plain reverse-proxy rule is not
    enough and makes it worse for www -- read the block comment above this check
    before changing anything, and keep /.well-known/acme-challenge reachable or
    the Let's Encrypt renewal for this site's certificate breaks.
    Then raise the proxy's HSTS max-age to 31536000 and submit to
    https://hstspreload.org/?domain=${FRONT_HOST}
    Verify: curl -sI http://${FRONT_HOST}/ | head -1    (want 301, not 200)" ;;
  NOT_MEASURED)
    warn "public front door NOT MEASURED -- http://${FRONT_HOST}/ did not answer
    from this host. This is not a pass. Re-run with outbound DNS and HTTP." ;;
  *)
    warn "public front door answered HTTP ${FRONT_CODE} and is neither a redirect
    nor the known DSM page. Expected 301 -> https://${FRONT_HOST}/. Inspect it." ;;
esac
rm -f "$FRONT_BODY"

# REPORT THE STATE THE SURFACE ACTUALLY CONSULTS, AND CROSS-CHECK IT.
#
# Two corrections live here, in order.
#
# 1. This used to print the container's env var alone, labelled
#    "<unset, defaults to false>". True about the ENV VAR, false about the
#    FEATURE: isCommandCenterEnabled() resolves settings.json's key, then its
#    integrations sub-object, and only then the environment. On this host the
#    env var is unset and settings say true, so the gate reported "defaults to
#    false" about a command centre serving enabled=true.
#
# 2. The first fix then read /api/version's flat `frostCommandCenterEnabled`.
#    Better, but still not the reader that decides. The surface calls
#    /api/settings/public and tests `data.frostCommandCenter.enabled`
#    (public/js/frost/Frost.js:22-25), and that boolean gates the whole build at
#    Frost.js:282. /api/version is consulted by no browser code at all.
#
# Today the two cannot disagree: server.js:1310 calls publicFlagPayload(settings)
# and server.js:3150 calls isCommandCenterEnabled(settings), publicFlagPayload
# is a one-line wrapper around isCommandCenterEnabled, and both handlers read
# settings.json fresh per request with the same env fallback. That is a shared
# implementation, not a coincidence -- but it is unenforced, and a gate should
# not rely on two call sites staying in step by convention.
#
# So: the CAUSAL endpoint is the headline, and /api/version becomes a
# corroboration check that can actually fail. If they ever diverge, this gate
# says so at deploy time instead of quietly reporting the wrong one.
FLAG_ENV_RAW="$(docker exec "$CONTAINER" sh -c 'echo "$FROST_COMMAND_CENTER_ENABLED"' 2>/dev/null || echo '')"

PUBLIC_JSON="$(docker exec "$CONTAINER" wget -q -O - http://localhost:3000/api/settings/public 2>/dev/null || echo '')"
FLAG_CAUSAL="$(printf '%s' "$PUBLIC_JSON" \
  | sed -n 's/.*"frostCommandCenter":[[:space:]]*{[[:space:]]*"enabled":[[:space:]]*\(true\|false\).*/\1/p')"

VERSION_JSON="$(docker exec "$CONTAINER" wget -q -O - http://localhost:3000/api/version 2>/dev/null || echo '')"
FLAG_REPORTED="$(printf '%s' "$VERSION_JSON" \
  | sed -n 's/.*"frostCommandCenterEnabled":[[:space:]]*\(true\|false\).*/\1/p')"

if [ -z "$FLAG_CAUSAL" ]; then
  warn "could not read the command centre's state from /api/settings/public, which
    is the endpoint the surface actually consults. Env var reads
    '${FLAG_ENV_RAW:-<unset>}', but that is only one of three inputs -- do NOT
    read it as the feature being off."
else
  ok "command centre is ${FLAG_CAUSAL} (from /api/settings/public, the endpoint the surface reads)"
  ok "  from env FROST_COMMAND_CENTER_ENABLED=${FLAG_ENV_RAW:-<unset>}, plus data/settings.json"
  if [ -z "$FLAG_REPORTED" ]; then
    warn "  /api/version did not report a flag, so the cross-check did not run."
  elif [ "$FLAG_REPORTED" != "$FLAG_CAUSAL" ]; then
    warn "  DIVERGENCE: /api/version says ${FLAG_REPORTED}, the surface reads ${FLAG_CAUSAL}.
    These are computed by one resolver, so disagreement means a call site changed.
    Trust ${FLAG_CAUSAL} -- that is what visitors get -- and fix the other."
  else
    ok "  /api/version agrees (${FLAG_REPORTED}), so the two call sites are still in step"
  fi
fi

say "Deployed ${VERSION}"

# ---------------------------------------------------------------------------
# Record what actually shipped
# ---------------------------------------------------------------------------
#
# The reason this lives in the repo rather than in someone's shell history: the
# manifest format was undocumented, so it got reinvented during each incident,
# and `sha1sum`, `shasum` and `git hash-object` all emit `<sha>  <path>` while
# the comparator was written for `<path>\t<sha>`. Guessed one way, every row
# read as "not in the ref", every counter said zero disagreement, and the tool
# exited 0 reporting a match on a measurement that had not happened. The
# comparator now detects the order either way -- but the durable fix is to stop
# the format being a question, which means the producer has to live next to the
# consumer.
#
# The sha is computed the way git computes a blob sha, `sha1("blob <len>\0" +
# bytes)`, so a row can be compared against `git ls-tree <tag>` with no
# conversion step in between. Two exclusions, and both are here because they are
# NOT build outputs: node_modules is produced by `npm ci` in the deps stage and
# has no ref to compare against, and data/ is the bind-mounted live content.
# Everything else in /app came from a COPY and must be answerable for.
#
# This never fails the deploy. The container is already healthy and serving by
# the time we get here; refusing to finish because a record could not be written
# would trade a working site for a bookkeeping error. It warns instead, and an
# implausibly small manifest warns specifically -- a truncated record is the one
# failure that would otherwise read as a clean comparison later.
#
# The trailing `#excluded` rows are not decoration. node_modules is 2380 files,
# 952 of them .js, and `require.resolve('express')` lands inside it -- so those
# are live, reachable code that this manifest does not compare. Stating a count
# and a digest keeps "not measured" from reading as "nothing wrong": the
# comparator refuses a manifest with no declaration at all, because an
# undeclared exclusion and a generator that silently dropped a tree produce
# byte-identical files. Nothing here is compared to a ref -- there is none -- but
# two manifests of the same image ARE comparable to each other, so a hand patch
# in node_modules moves the digest even though no tag can say what it should be.
MANIFEST_DIR="${DEPLOY_DIR}/.deploy-manifest"
MANIFEST="${MANIFEST_DIR}/${VERSION}-$(date +%Y%m%d-%H%M%S).txt"
mkdir -p "$MANIFEST_DIR" 2>/dev/null || true

if docker exec -i "$CONTAINER" sh <<'MANIFEST_GEN' > "$MANIFEST" 2>/dev/null
cd /app || exit 1
# State what is being hashed, because the rows alone do not say. A path and a
# 40-hex is equally consistent with a hash of the working tree, the git index,
# the tarball payload or this container, and those are four different claims
# about what a later match PROVES. This line is emitted from inside the same
# `docker exec ... cd /app` that produces the rows, so its first field cannot
# drift from the object actually walked -- the two are the same shell.
#
# Second field names the ROW construction below, and it is `git-blob-sha1`
# because of what that construction is, not because of what this comment says.
# `{ printf "blob %d\000" size; cat f; } | sha1sum` is the definition of a git
# blob sha, which is why these rows compare to `git ls-tree` with no conversion.
# Verified against the live container rather than asserted: /app/package.json
# hashes to 303cbb55e83af68a658b576f6d7decbdf33dd64a this way, matches the
# manifest row, and matches `git rev-parse v5.7.5:package.json` -- while plain
# `sha1sum` gives 74b4e5dc..., a different answer, so the check discriminates.
#
# If the loop below is ever changed to plain sha1sum, THIS LINE MUST CHANGE TO
# raw-sha1. The comparator knows both names and refuses the mismatch rather than
# reporting every row as drift.
printf '#source container-fs git-blob-sha1\n'
find . -type f ! -path './node_modules/*' ! -path './data/*' -exec sh -c '
  for f do
    p=${f#./}
    size=$(wc -c < "$f")
    printf "%s\t" "$p"
    { printf "blob %d\000" "$size"; cat "$f"; } | sha1sum | cut -d" " -f1
  done
' _ {} +
# Symlinks, which the walk above cannot see: `-type f` is REGULAR FILES ONLY, so
# every symbolic link under /app was silently outside the manifest. That left an
# asymmetry in exactly the detection this gate exists for -- an ADDED regular
# file lands in `absent` and is scored as a hot-patch signature, while an added
# SYMLINK was not measured at all and nothing anywhere noticed. (Replacing a
# TRACKED file with a symlink was already caught, by a different mechanism: the
# row goes missing and the ref-derived `unmeasured` control fires. It is only the
# added-path direction that was blind.)
#
# Hashed the way git stores a symlink -- mode 120000, a blob whose CONTENT is the
# target path -- so a link that is in the ref hashes identically and needs no
# special case anywhere downstream. Verified against `git hash-object`, and
# `git ls-tree -r` already emits these as `120000 blob <sha>`, which the
# comparator's row regex matches on `\d+` without change.
#
# `wc -c` rather than ${#t} deliberately, and this is measured rather than
# assumed: for the target `Kîlsch.mp3`, `wc -c` says 11 and `${#t}` says 10.
# Parameter-length counts CHARACTERS; the blob header takes BYTES. A symlink
# pointing at any non-ASCII path would hash wrong under ${#t} and would then be
# reported as DIFFERING from a ref it actually matches. That is the same
# non-ASCII failure family that already produced one false `absent` in this
# repository via git's C-quoting, arriving here through a different door. The
# file pass above uses wc -c for the same reason.
#
# PREMISE NAMED BECAUSE IT IS UNVERIFIED HERE: this assumes `-type f` and
# `-type l` are disjoint, which POSIX says but which could not be measured on the
# authoring machine -- Windows refused to create a symlink to test it. If that
# premise is ever false, every link is emitted twice, and the comparator now
# REFUSES a manifest containing a duplicate path rather than quietly counting it
# twice. The uncertainty is therefore loud in both directions instead of silent
# in one.
find . -type l ! -path './node_modules/*' ! -path './data/*' -exec sh -c '
  for f do
    p=${f#./}
    t=$(readlink "$f") || continue
    n=$(printf %s "$t" | wc -c | tr -d " ")
    printf "%s\t" "$p"
    { printf "blob %d\000" "$n"; printf %s "$t"; } | sha1sum | cut -d" " -f1
  done
' _ {} +
# Declare the trees this manifest did not measure. `sort` before the digest
# because find(1) order is not guaranteed stable across runs and an unstable
# digest is a digest nobody can compare. A missing tree declares 0 and a digest
# over nothing, which is still a declaration -- absence of the directive means
# "the generator did not say", not "there was nothing to say".
for t in node_modules data; do
  if [ -d "/app/$t" ]; then
    n=$(find "/app/$t" -type f | wc -l)
    d=$(find "/app/$t" -type f -exec sha1sum {} + | sort | sha1sum | cut -d" " -f1)
  else
    n=0
    d=$(printf '' | sha1sum | cut -d" " -f1)
  fi
  printf '#excluded %s %s %s\n' "$t" "$n" "$d"
done
# Self-test the premise the two walks above rest on, IN THE IMAGE, on every run.
#
# The walks assume `-type f` and `-type l` are disjoint. POSIX says so, but the
# find(1) here is BusyBox, not GNU findutils -- a different program sharing a
# name and a standard. That distinction is not academic: a measurement taken on
# a workstation would have been a true result about the WRONG BINARY. The only
# measurement that transfers is the one taken in the image, so this takes it in
# the image, and takes it again every time a manifest is written.
#
# A base-image bump is the specific hazard. `FROM node:...` is a moving target;
# nothing else here would notice BusyBox changing behaviour underneath it, and
# the failure would be silent in the dangerous direction -- non-disjoint types
# emit every link TWICE, inflating both `checked` and `identical`, so the
# comparison reads as BROADER rather than broken.
#
# `f=1` is the MUST-FIND control, built into the probe rather than left to the
# reader: if find cannot see an ordinary file it just created, then `l=...` is a
# statement about the invocation and not about symlinks, and the probe says so
# by failing rather than by reporting a reassuring zero. `both=2` is the third
# arm -- it catches a find that sees each type alone but loses one under `-o`.
#
# Never fatal. This runs after the container is healthy and serving; refusing to
# finish a working deploy over a bookkeeping probe would trade the site for a
# record. It states the result and lets the COMPARATOR refuse, which is the same
# division of labour as `#excluded`: the generator declares, the gate adjudicates.
# Scratch lives in /tmp, never under /app: creating files inside the artefact at
# the moment we are certifying it unmodified would show up as `A /app/...` rows
# in `docker diff`, corrupting an instrument that is deliberately independent of
# this manifest. /tmp is tmpfs while the walk runs on the image layer, and that
# difference is immaterial here on purpose -- `-type` reads st_mode from lstat(),
# so S_IFREG and S_IFLNK being distinct is a kernel/VFS invariant, not a
# filesystem property. What is being re-measured is find(1)'s BEHAVIOUR, which is
# what a base-image bump changes.
probe=/tmp/.manifest-typeprobe.$$
rm -rf "$probe" 2>/dev/null
if mkdir -p "$probe" 2>/dev/null && : > "$probe/regular" 2>/dev/null \
   && ln -s regular "$probe/link" 2>/dev/null; then
  pf=$(find "$probe" -type f 2>/dev/null | wc -l | tr -d ' ')
  pl=$(find "$probe" -type l 2>/dev/null | wc -l | tr -d ' ')
  pb=$(find "$probe" \( -type f -o -type l \) 2>/dev/null | wc -l | tr -d ' ')
  if [ "$pf" = 1 ] && [ "$pl" = 1 ] && [ "$pb" = 2 ]; then
    printf '#probe type-disjoint ok f=%s l=%s both=%s\n' "$pf" "$pl" "$pb"
  else
    printf '#probe type-disjoint FAILED f=%s l=%s both=%s\n' "$pf" "$pl" "$pb"
  fi
else
  printf '#probe type-disjoint UNAVAILABLE f=- l=- both=-\n'
fi
rm -rf "$probe" 2>/dev/null
# What TOOK the measurements above.
#
# The probe re-measures find(1)'s BEHAVIOUR every run and the comparator refuses
# any manifest whose answer is not `ok`, so a base bump that BREAKS disjointness
# is already loud. What nothing captured is the IDENTITY of the binary that
# answered. When the probe passes -- which is the common case, since disjointness
# holds in both major find(1) families -- two manifests are indistinguishable
# whether or not the base moved underneath them. So a base change is invisible
# in exactly the runs that look fine, and stays invisible until some LATER
# defect needs to be correlated against it, at which point the evidence is gone.
#
# RECORDED, NOT PINNED, and that distinction is the whole design. A pin asserts
# a premise in the repository, where nothing can check it: `FROM node:...` moves
# underneath the assertion with no commit here to hang a failure on, so the pin
# is true when written and silently false afterwards. A record states what was
# true at generation time and CANNOT drift, because no premise is carried
# forward -- only a fact is reported. That is the same argument that made the
# probe re-measure rather than document, applied one level up: the probe answers
# "does find behave correctly HERE", this answers "what is HERE".
#
# `find --version` is first because it IS the discriminator, not merely a
# version: BusyBox answers `find: unrecognized: --version` on stderr, GNU
# findutils prints `find (GNU findutils) 4.x`. Two different programs sharing a
# name and a standard, and the symlink walk above was designed against one of
# them. Stderr is captured deliberately -- on BusyBox the refusal IS the answer,
# and dropping it would record `<none>` for the most informative case.
#
# No digest over these values, and that is deliberate rather than lazy. They are
# free-form vendor strings, and the 100-char cap below is applied by `cut -c`,
# which is BYTE-oriented on every implementation measured so far:
#   BusyBox, in the running container: 248 bytes / 127 chars in -> 100 BYTES out
#   Cygwin, on the build workstation:  600 bytes / 200 chars in -> 100 BYTES out
# So the cap is a BYTE cap, and a value can end mid-character. Forced with a
# 3-byte character (100 is not divisible by 3) the tail byte comes back as a
# lone UTF-8 lead byte -- `c3` in the container, `e2` here -- which a decoder
# turns into U+FFFD.
#
# That is the whole argument, and note it runs the OPPOSITE way to the one first
# written here. An earlier version of this comment claimed `cut -c` was
# character-oriented; had that been true the trap could not exist, because a
# character-oriented cut can never split a character. The hazard is real
# PRECISELY BECAUSE the cut counts bytes. A digest over these values would
# therefore move whenever a boundary shifted, with no base change behind it --
# manufacturing exactly the alarm this record exists to make trustworthy. Same
# byte-versus-character family as `${#t}` versus `wc -c` for the symlink hash,
# third instance, and this one landed in the reasoning ABOUT the trap rather
# than in the code.
#
# CONTRACT FOR CONSUMERS: a `#base` value is a byte string, capped at 100 bytes,
# and is NOT guaranteed to be well-formed UTF-8. Do not digest it, and do not
# assume a decoder will round-trip it. Comparison is still sound -- byte equality
# in the shell, and a deterministic decode in Node -- which is all the oracle
# needs. Four short rows are readable directly; a digest would buy convenience
# at the cost of false positives.
#
# `<none>` rather than an empty value, because a blank field reads as "nothing
# to report" while the state being distinguished is "the read did not happen".
# Never fatal, and the comparator does not refuse on absence: an absent `#base`
# leaves the ROWS sound, since the probe has already testified to the walk. That
# is the difference from `#excluded` and `#probe`, both of which are refused
# when missing because their absence makes the measurement itself unreadable.
base_row() {
  k=$1
  shift
  v=$(printf '%s' "$*" | tr -d '\n\r\t' | cut -c1-100)
  [ -n "$v" ] || v='<none>'
  printf '#base %s %s\n' "$k" "$v"
}
base_row find "$(find --version 2>&1 | head -n 1)"
base_row busybox "$(busybox 2>&1 | head -n 1)"
base_row os "$(. /etc/os-release 2>/dev/null && printf '%s' "${PRETTY_NAME:-${ID:-}}")"
base_row node "$(node --version 2>&1 | head -n 1)"
MANIFEST_GEN
then
  # Bind mounts are declared from the HOST, because the container cannot see
  # them: inside /app a bind-mounted file is an ordinary file. The comparator
  # otherwise has to recognise them by name, and a hand-kept list of names is
  # what went wrong -- it read `kometa/logs`, `public/uploads` and `data`, while
  # `docker inspect` reports a fourth mount, the single FILE
  # /app/kometa/workit/MovieDefaultCollection-People.yml. That one file made the
  # first real manifest ever compared report `hot-patched: 1` beside `DIFFER: 0`:
  # an artefact byte-identical to its own tag, called modified.
  #
  # `^/app/` is required rather than stripped optimistically, so a mount at /app
  # itself is DROPPED instead of becoming an empty prefix that exempts the whole
  # image. `|| true` because a docker-inspect failure must not fail a deploy that
  # has already succeeded; the manifest simply falls back to being name-matched.
  docker inspect -f '{{range .Mounts}}{{.Destination}}{{"\n"}}{{end}}' "$CONTAINER" 2>/dev/null \
    | sed -n 's|^/app/||p' | sed 's|/*$||' | grep -v '^$' | sort -u \
    | while IFS= read -r mp; do printf '#mounted %s\n' "$mp"; done >> "$MANIFEST" || true
  # `grep -c` exits 1 when the count is zero, so the obvious
  # `$(grep -c ... || echo 0)` yields the two-line string "0\n0" -- and then
  # `[ "$x" -lt 200 ]` is not false, it is an ERROR, which takes the else branch
  # and reports a truncated manifest as recorded. The guard inverts on precisely
  # the input it exists to catch. Assign, then correct on failure, so the value
  # is always a single integer.
  MANIFEST_ROWS=$(grep -vc '^#' "$MANIFEST" 2>/dev/null) || MANIFEST_ROWS=0
  # 200 is a floor, not a target. The image carried 305 files at 5.5.2, and the
  # smallest plausible build is still in the high hundreds; anything under this
  # means find(1) or the container walk stopped early, which is exactly the
  # shape that later reads as "checked: 12, DIFFER: 0, artefact matches".
  if [ "$MANIFEST_ROWS" -lt 200 ]; then
    warn "manifest has only ${MANIFEST_ROWS} rows, which is too few to be a whole
    image. Treat it as a failed measurement, not as a small deploy."
  else
    ok "recorded ${MANIFEST_ROWS} files to ${MANIFEST}"
  fi
  # The declaration is the one part a later reader cannot reconstruct, so its
  # absence is called out here rather than only at comparison time.
  MANIFEST_DECL=$(grep -c '^#excluded ' "$MANIFEST" 2>/dev/null) || MANIFEST_DECL=0
  if [ "$MANIFEST_DECL" -lt 1 ]; then
    warn "manifest declares no exclusions; deploy-drift.js will refuse it, and it
    should -- an undeclared exclusion cannot be told apart from a dropped tree."
  else
    ok "  declared ${MANIFEST_DECL} unmeasured tree(s): $(grep '^#excluded ' "$MANIFEST" | awk '{print $2" ("$3" files)"}' | tr '\n' ' ')"
  fi
  MANIFEST_MNT=$(grep -c '^#mounted ' "$MANIFEST" 2>/dev/null) || MANIFEST_MNT=0
  if [ "$MANIFEST_MNT" -lt 1 ]; then
    warn "manifest declares no bind mounts. The comparator will fall back to
    matching them by name, which is the thing that missed a mount before."
  else
    ok "  declared ${MANIFEST_MNT} bind mount(s): $(grep '^#mounted ' "$MANIFEST" | awk '{print $2}' | tr '\n' ' ')"
  fi
  # The base-identity ORACLE. Recording `#base` rows is worth little on its own:
  # nothing can say what BusyBox version is CORRECT, so there is no ref to
  # compare a single manifest against. The oracle is manifest-to-manifest, and
  # this is the only place both manifests exist -- the comparator reads one file
  # against a git ref and structurally cannot see a second.
  #
  # This is the same shape as the retention oracle in prune_backups(): two
  # readers of the same fact, a warning on divergence, never fatal. It is SILENT
  # on every deploy where the base did not move, and speaks exactly once, on the
  # deploy where it did -- which is the run where the information is worth
  # something and the only run on which it is still recoverable.
  #
  # Sorted by MTIME, not by name. Manifest names begin with the version, and
  # lexical order puts `5.7.13` before `5.7.9`, so a name sort would compare
  # against the wrong predecessor precisely as the version count grew past 9.
  # `grep -vxF --` because the file just written is itself the newest entry, and
  # `--` because a filename beginning with a dash would otherwise be read as
  # options -- the exact defect that made a peer's control return empty.
  PREV_MANIFEST=$(ls -1t "$MANIFEST_DIR"/*.txt 2>/dev/null | grep -vxF -- "$MANIFEST" | head -n 1) || PREV_MANIFEST=''
  BASE_NOW=$(grep '^#base ' "$MANIFEST" 2>/dev/null | sort) || BASE_NOW=''
  if [ -z "$BASE_NOW" ]; then
    warn "  manifest records no base identity, so a later base-image change will
    not be attributable. Not fatal: the probe already certified the walk."
  elif [ -z "$PREV_MANIFEST" ]; then
    ok "  base identity recorded, no earlier manifest to compare against yet:"
    printf '%s\n' "$BASE_NOW" | sed 's/^#base /         /'
  else
    BASE_PREV=$(grep '^#base ' "$PREV_MANIFEST" 2>/dev/null | sort) || BASE_PREV=''
    if [ -z "$BASE_PREV" ]; then
      ok "  base identity recorded; $(basename "$PREV_MANIFEST") predates the directive,
    so this is the first comparable record rather than an unchanged one."
    elif [ "$BASE_NOW" = "$BASE_PREV" ]; then
      ok "  base image unchanged since $(basename "$PREV_MANIFEST")"
    else
      warn "BASE IMAGE CHANGED since $(basename "$PREV_MANIFEST"). Nothing is
    necessarily wrong -- but find(1), and every other tool the manifest walk
    depends on, may not be the program the design was validated against. The
    type-disjoint probe still passed, so the walk itself is sound."
      printf '%s\n' "$BASE_PREV" | sed 's/^#base /         was  /'
      printf '%s\n' "$BASE_NOW"  | sed 's/^#base /         now  /'
    fi
  fi
  ok "  verify from the workstation, against the tag this was built from:"
  ok "    scp -P 2201 root@192.168.1.5:${MANIFEST} ."
  ok "    node scripts/deploy-drift.js --manifest \$(basename ${MANIFEST}) --head v${VERSION}"
else
  warn "could not record a file manifest for this deploy. The site is up; this
    only means there is no artefact record to compare against v${VERSION} later."
fi

# This line is read in an emergency, by someone restoring the database, so it has
# to be a path they can paste. It used to be built as ${DB_BACKUP_OK:+${DB_BACKUP}}
# followed by ${DB_BACKUP_OK:-...}, which reads like a ternary and is not one:
# when DB_BACKUP_OK is set, the second expansion yields DB_BACKUP_OK's own VALUE
# rather than the fallback. DB_BACKUP_OK is 1, so every successful deploy printed
# the real path with a "1" welded onto the end -- a filename that does not exist.
#
# The failure branch was correct, which is why this survived: the loud case worked
# and the quiet case was wrong. Nothing downstream reads this string, so the only
# thing that could have caught it is someone using it for its stated purpose, and
# you only do that on the worst day. Written out longhand; a conditional that is
# actually a conditional is worth five lines here.
if [ -n "${DB_BACKUP_OK}" ]; then
  DB_BACKUP_LINE="${DB_BACKUP}"
else
  DB_BACKUP_LINE="*** NONE TAKEN -- the posts are NOT backed up ***"
fi

cat <<EOF

    backup    ${BACKUP}
    database  ${DB_BACKUP_LINE}
    rollback  bash ${DEPLOY_DIR}/scripts/rollback-snfx-5.0.sh

EOF
