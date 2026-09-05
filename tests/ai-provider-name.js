'use strict';

const assert = require('assert');
const { resolveAiProviderName } = require('../lib/aiProvider');

assert.strictEqual(resolveAiProviderName({ cloudProvider: 'openai' }), 'OpenAI');
assert.strictEqual(resolveAiProviderName({ cloudProvider: 'anthropic' }), 'Anthropic');
assert.strictEqual(
  resolveAiProviderName({ cloudProvider: 'local', aiProviderName: '  My Ollama  ' }),
  'My Ollama'
);
assert.strictEqual(
  resolveAiProviderName({ cloudProvider: 'local' }, { AI_PROVIDER: 'LocalAI' }),
  'LocalAI'
);
assert.strictEqual(resolveAiProviderName({ cloudProvider: 'local' }, {}), 'Ollama');
assert.strictEqual(resolveAiProviderName({ cloudProvider: 'local', aiProviderName: 'x'.repeat(100) }).length, 80);

console.log('AI provider name resolution: ok');
