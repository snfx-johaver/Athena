// One-off backfill: derive a synopsis for boards ingested before the synopsis
// column existed.
//
// New pushes get a synopsis at ingest time (server.js -> normaliseFrostBoard),
// so this only matters for rows already in the table. It is safe to re-run: it
// only touches rows whose synopsis is empty, and it never overwrites one a
// producer actually supplied.
//
// Run: node migrate/backfill-synopsis.js [--force]
//
//   --force  also recompute rows that already carry a DERIVED synopsis, so a
//            change to the derivation rules can be rolled out. Producer-supplied
//            synopses are still left alone.

const { getPool } = require('./dal');
const { deriveSynopsis } = require('../lib/frostMarkdown');

const force = process.argv.includes('--force');

async function main() {
  const pool = getPool();

  const { rows } = await pool.query(
    `SELECT slug, body_md, synopsis FROM frost_boards ORDER BY slug`
  );

  let updated = 0, skipped = 0, empty = 0;

  for (const row of rows) {
    const existing = row.synopsis || {};
    const hasAny = !!(existing.status || existing.headline ||
      (Array.isArray(existing.items) && existing.items.length));

    // Never clobber an assertion the producer made.
    if (hasAny && !existing.derived) { skipped++; continue; }
    if (hasAny && existing.derived && !force) { skipped++; continue; }

    const derived = deriveSynopsis(row.body_md || '');
    if (!derived) { empty++; continue; }

    await pool.query(
      `UPDATE frost_boards SET synopsis = $2 WHERE slug = $1`,
      [row.slug, JSON.stringify(derived)]
    );
    updated++;
    console.log(`  ${row.slug} -> ${derived.headline} (${derived.items.length} shown)`);
  }

  console.log(`\n${rows.length} board(s): ${updated} updated, ${skipped} left alone, ${empty} with nothing to derive.`);
  await pool.end();
}

main().catch(err => {
  console.error('Backfill failed:', err.message);
  process.exit(1);
});
