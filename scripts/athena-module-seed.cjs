'use strict';

const fs = require('node:fs');
const { Client } = require('pg');
const { createInstanceSettingsRepository } = require('../lib/instanceSettingsRepository');
const { seedModuleSelection } = require('../lib/productModules');

async function seed(client = new Client({
  host: process.env.PG_HOST, port: Number(process.env.PG_PORT || 5432),
  database: process.env.PG_DATABASE, user: process.env.PG_USER, password: process.env.PG_PASSWORD,
  connectionTimeoutMillis: 10000,
})) {
  const selected = JSON.parse(fs.readFileSync('/app/persistent/config/module-selection.json', 'utf8'));
  await client.connect();
  try {
    await seedModuleSelection(createInstanceSettingsRepository(client), selected, 'installer');
  } finally { await client.end(); }
}

if (require.main === module) seed().then(() => console.log('Module selection seeded without replacing existing state'))
  .catch(() => { console.error('Module seed failed'); process.exitCode = 1; });

module.exports = { seed };
