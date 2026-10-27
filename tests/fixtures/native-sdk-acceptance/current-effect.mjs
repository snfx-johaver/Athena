import fs from 'node:fs';
fs.appendFileSync('/tmp/current-effects.log', 'INERT_EFFECT\n');
console.log('Inert fixture log updated');
