'use strict';

const assert = require('node:assert/strict');
const { patchNemotronBudget } = require('../integrations/openclaw/nemotron-budget.cjs');

for (const number of ['1024', '1_024']) {
  const source = `requestedOutput > Math.min(${number}, model.maxTokens)
"Exact Nemotron budgeting requires an explicit output budget of 1-1024 tokens."
const context = Math.min(model.contextWindow, measured.max_model_len);
if (measured.count + requestedOutput > context) return budgetError();
`;
  const patched = patchNemotronBudget(source);
  assert.match(patched, /!Number.isSafeInteger\(model.maxTokens\)/);
  assert.match(patched, /model.maxTokens < 1 \|\| requestedOutput > model.maxTokens/);
  assert.match(patched, /within the configured model limit/);
  assert.ok(patched.endsWith('const context = Math.min(model.contextWindow, measured.max_model_len);\n'
    + 'if (measured.count + requestedOutput > context) return budgetError();\n'));
  assert.throws(() => patchNemotronBudget(patched), /Expected unmodified/);
  assert.throws(() => patchNemotronBudget(source + source), /Expected unmodified/);
  assert.throws(() => patchNemotronBudget(source.replace('measured.count + requestedOutput > context', 'true')),
    /Expected unmodified/);
}
for (const value of ['', null, {}, 'unrelated module']) {
  assert.throws(() => patchNemotronBudget(value));
}
console.log('nemotron-budget: JS/TS budget correction, unchanged exact-context guards, drift and repeat controls passed');
