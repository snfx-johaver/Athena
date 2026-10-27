'use strict';

const assert = require('node:assert/strict');
const { patchNemotronTemplate } = require('../integrations/openclaw/nemotron-template.cjs');

const source = `{%- set sys_content = system_message | string %}
{%- if message.role == "assistant" %}
        {#- Use LM assistant handling -#}
{%- set content = "<think>\\n" ~ message.reasoning_content ~ "\\n</think>\\n" ~ (message.content | default('', true)) %}
{%- set content = message.content | default('', true) %}
{{- message.content }}
UNTOUCHED_USER_MULTIMODAL_BRANCH
UNTOUCHED_TOOL_CALL_XML
UNTOUCHED_THINKING_TOGGLE
`;
const patched = patchNemotronTemplate(source);
assert.match(patched, /macro snfx_text_content\(content\)/);
assert.match(patched, /set sys_content = snfx_text_content\(system_message\)/);
assert.match(patched, /set message_content = snfx_text_content\(message.content \| default\('', true\)\)/);
assert.match(patched, /message.reasoning_content ~ "\\n<\/think>\\n" ~ message_content/);
assert.match(patched, /set content = message_content/);
assert.match(patched, /\{\{- snfx_text_content\(message.content\) \}\}/);
assert.match(patched, /part.type == 'text' and part.text is string/);
assert.match(patched, /raise_exception\('Expected text content/);
assert.ok(patched.endsWith('UNTOUCHED_USER_MULTIMODAL_BRANCH\nUNTOUCHED_TOOL_CALL_XML\nUNTOUCHED_THINKING_TOGGLE\n'));
assert.throws(() => patchNemotronTemplate(patched), /already present/);
assert.throws(() => patchNemotronTemplate(source + '{{- message.content }}'), /exactly one/);
for (const anchor of [
  '{%- set sys_content = system_message | string %}',
  '{#- Use LM assistant handling -#}',
  "~ (message.content | default('', true)) %}",
  "{%- set content = message.content | default('', true) %}",
  '{{- message.content }}',
]) {
  assert.ok(source.includes(anchor), `Mutation anchor must exist: ${anchor}`);
  assert.throws(() => patchNemotronTemplate(source.replace(anchor, 'CHANGED_UPSTREAM')), /exactly one/);
}
for (const input of [undefined, null, '', ' ', {}, 'unrelated template']) {
  assert.throws(() => patchNemotronTemplate(input));
}
console.log('nemotron-template: normalization, preserved branches, already-applied and upstream-drift controls passed');
