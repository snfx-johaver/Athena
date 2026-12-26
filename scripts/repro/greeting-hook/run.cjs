'use strict';

if (require.main === module) {
  console.error('Retired: the greeting-hook runner no longer starts a Gateway or contacts model services.');
  process.exitCode = 1;
}
