'use strict';

const fs = require('node:fs');
const path = require('node:path');

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Release transport anchor missing or ambiguous');
  return source.replace(before, after);
}

function patchRelease(root) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version !== '2026.10.6') throw new Error('Only qualified OpenClaw 2026.10.6 is supported');
  const directory = path.join(root, 'node_modules', '@openclaw', 'ai', 'dist');
  const patches = [
    ['provider-transport-turn-state-O5JWdUL4.mjs',
      'fetch: getAiTransportHost().buildModelFetch(model)',
      'fetch: withNemotronExactBudget(model, getAiTransportHost().buildModelFetch(model))'],
    ['openai-completions-transport-BV-OXX85.mjs',
      'fetch: doneDetectingFetch,',
      'fetch: withNemotronExactBudget(model, doneDetectingFetch, baseFetch),'],
  ];
  const outputs = patches.map(([name, before, after]) => {
    const file = path.join(directory, name);
    const source = fs.readFileSync(file, 'utf8');
    if (source.includes('withNemotronExactBudget')) throw new Error('Release already patched');
    return [file, "import { withNemotronExactBudget } from './snfx-nemotron-exact-fetch.mjs';\n"
      + replaceOnce(source, before, after)];
  });
  fs.copyFileSync(path.join(__dirname, 'nemotron-exact-fetch.mjs'), path.join(directory, 'snfx-nemotron-exact-fetch.mjs'));
  for (const [file, content] of outputs) fs.writeFileSync(file, content);
}

if (require.main === module) patchRelease(process.argv[2] || '/app');
module.exports = { patchRelease };
