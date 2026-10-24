'use strict';

const fs = require('node:fs');
const framework = require('../lib/boardFramework');

function prepareRoles(input) {
  const rows = Array.isArray(input) ? input : input?.roles;
  if (!Array.isArray(rows) || !rows.length || rows.length > 500) throw new Error('Expected 1-500 explicit instance role rows');
  const seen = new Set();
  return rows.map(row => {
    if (!row || !framework.ID.test(row.key || '') || seen.has(row.key)) throw new Error('Invalid or duplicate legacy role key');
    seen.add(row.key);
    const fields = framework.presentation({
      name: row.name, tagline: row.tagline || '', image_url: row.image_url || '',
      accent_color: row.accent_color || '#6c63ff', sort_order: row.sort_order ?? 0,
      visible: row.visible ?? true,
    }, 'role');
    if (row.role_key && !framework.ID.test(row.role_key)) throw new Error('Invalid role_key');
    for (const key of ['runtimes', 'tools']) {
      if (row[key] !== undefined && (!Array.isArray(row[key]) || row[key].length > 100
          || row[key].some(value => typeof value !== 'string' || value.length > 160))) throw new Error('Invalid ' + key);
    }
    return {
      key: row.key, role_key: row.role_key || row.key, ...fields,
      runtimes: row.runtimes || [], tools: row.tools || [],
      presentation: framework.presentation(row.presentation || {}, 'role'),
    };
  });
}

async function importRoles(client, roles) {
  await client.query('BEGIN');
  try {
    let inserted = 0;
    for (const role of roles) {
      const result = await client.query(
        `INSERT INTO frost_agents(key, role_key, name, tagline, image_url, accent_color,
          sort_order, visible, runtimes, tools, presentation)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb)
         ON CONFLICT (key) DO NOTHING`,
        [role.key, role.role_key, role.name, role.tagline, role.image_url, role.accent_color,
          role.sort_order, role.visible, JSON.stringify(role.runtimes), JSON.stringify(role.tools),
          JSON.stringify(role.presentation)],
      );
      const count = result.rowCount ?? result.affectedRows;
      if (!Number.isInteger(count) || count < 0) throw new Error('Database did not report the import row count');
      inserted += count;
    }
    await client.query('COMMIT');
    return inserted;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const file = args.find(arg => !arg.startsWith('--'));
  if (!file || args.some(arg => arg.startsWith('--') && arg !== '--apply')) {
    throw new Error('Usage: node scripts/import-board-roles.js INSTANCE_ROLES.json [--apply]');
  }
  const bytes = fs.readFileSync(file);
  if (bytes.length > 1024 * 1024) throw new Error('Instance role file exceeds 1 MiB');
  const roles = prepareRoles(JSON.parse(bytes.toString('utf8')));
  if (!apply) {
    console.log(`Validated ${roles.length} explicit instance roles; dry-run only. Existing rows are never overwritten.`);
    return;
  }
  if (!process.env.PG_HOST || !process.env.PG_DATABASE) throw new Error('Explicit PG_HOST and PG_DATABASE are required for --apply');
  const dal = require('../migrate/dal');
  const pool = dal.getPool();
  let client;
  try {
    client = await pool.connect();
    const inserted = await importRoles(client, roles);
    console.log(`Imported ${inserted} missing instance roles; existing role rows and all Boards unchanged.`);
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { prepareRoles, importRoles };
