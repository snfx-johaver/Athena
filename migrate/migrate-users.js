/**
 * migrate-users.js — One-time migration: users.json → PostgreSQL admin_users table
 *
 * Usage:
 *   node migrate/migrate-users.js
 *
 * This script:
 *   1. Reads data/users.json (if it exists)
 *   2. Inserts the admin user into admin_users table (ON CONFLICT skip)
 *   3. Migrates allowedEmails into the JSONB column
 *   4. Reports success/failure
 *
 * Safe to run multiple times (idempotent).
 */
'use strict';

require('dotenv').config();
const { Pool } = require('pg');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, '..', 'data');

async function main() {
  const usersPath = path.join(DATA_DIR, 'users.json');

  if (!fs.existsSync(usersPath)) {
    console.log('[migrate-users] No users.json found — nothing to migrate.');
    process.exit(0);
  }

  const users = JSON.parse(fs.readFileSync(usersPath, 'utf8'));

  if (!users.username || !users.passwordHash) {
    console.error('[migrate-users] users.json is missing username or passwordHash.');
    process.exit(1);
  }

  const pool = new Pool({
    host: process.env.PG_HOST || '127.0.0.1',
    port: parseInt(process.env.PG_PORT || '5432', 10),
    database: process.env.PG_DATABASE || 'snfx',
    user: process.env.PG_USER || 'homeadmin',
    password: process.env.PG_PASSWORD || '',
  });

  try {
    // Ensure table exists (in case migration hasn't been run)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS admin_users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        username VARCHAR(50) UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role VARCHAR(50) NOT NULL DEFAULT 'admin',
        allowed_emails JSONB DEFAULT '[]',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const allowedEmails = users.allowedEmails || [];

    const { rowCount } = await pool.query(`
      INSERT INTO admin_users (username, password_hash, role, allowed_emails)
      VALUES ($1, $2, 'admin', $3)
      ON CONFLICT (username) DO UPDATE SET
        password_hash = EXCLUDED.password_hash,
        allowed_emails = EXCLUDED.allowed_emails,
        updated_at = NOW()
    `, [users.username, users.passwordHash, JSON.stringify(allowedEmails)]);

    console.log(`[migrate-users] ✓ Migrated user "${users.username}" (${rowCount} row affected)`);
    console.log(`[migrate-users] ✓ ${allowedEmails.length} allowed email(s) migrated`);
    console.log('[migrate-users] You can now safely delete data/users.json (it is already gitignored).');
  } catch (err) {
    console.error('[migrate-users] Migration failed:', err.message);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

main();
