require('dotenv').config();
const { Pool } = require('pg');
const p = new Pool({
  host: process.env.PG_HOST,
  port: +process.env.PG_PORT,
  database: process.env.PG_DATABASE,
  user: process.env.PG_USER,
  password: process.env.PG_PASSWORD,
});

async function main() {
  const { rows: tables } = await p.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name"
  );
  console.log('Existing tables:', tables.map(t => t.table_name));

  // Check blog_posts columns
  const { rows: cols } = await p.query(
    "SELECT column_name, data_type FROM information_schema.columns WHERE table_name='blog_posts' ORDER BY ordinal_position"
  );
  if (cols.length) console.log('\nblog_posts columns:', cols.map(c => `${c.column_name} (${c.data_type})`));

  // Check if 'users' table or 'social_users' exists
  const { rows: userCols } = await p.query(
    "SELECT column_name, data_type FROM information_schema.columns WHERE table_name='social_users' ORDER BY ordinal_position"
  );
  if (userCols.length) console.log('\nsocial_users columns:', userCols.map(c => `${c.column_name} (${c.data_type})`));

  await p.end();
}
main().catch(e => { console.error(e.message); p.end(); });
