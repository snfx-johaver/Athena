'use strict';

function patchNemotronBudget(source) {
  const ceiling = /requestedOutput > Math\.min\((?:1024|1_024), model\.maxTokens\)/g;
  const message = '"Exact Nemotron budgeting requires an explicit output budget of 1-1024 tokens."';
  if (typeof source !== 'string'
      || [...source.matchAll(ceiling)].length !== 1
      || source.split(message).length !== 2
      || !source.includes('measured.count + requestedOutput > context')
      || !source.includes('Math.min(model.contextWindow, measured.max_model_len)')) {
    throw new Error('Expected unmodified exact Nemotron budget guard with context enforcement');
  }
  return source.replace(ceiling,
    '!Number.isSafeInteger(model.maxTokens) || model.maxTokens < 1 || requestedOutput > model.maxTokens')
    .replace(message,
      '"Exact Nemotron budgeting requires a positive integer output budget within the configured model limit."');
}

if (require.main === module) {
  const fs = require('node:fs');
  const path = require('node:path');
  const [input, output, ...extra] = process.argv.slice(2);
  if (!input || !output || extra.length || path.resolve(input) === path.resolve(output)) {
    throw new Error('Usage: node nemotron-budget.cjs <original-module> <new-patched-module>');
  }
  fs.writeFileSync(output, patchNemotronBudget(fs.readFileSync(input, 'utf8')), { flag: 'wx' });
}

module.exports = { patchNemotronBudget };
