'use strict';

const TEXT_CONTENT = `{%- macro snfx_text_content(content) -%}
    {%- if content is string -%}
        {{- content -}}
    {%- elif content is none or content is undefined -%}
        {{- '' -}}
    {%- else -%}
        {%- for part in content -%}
            {%- if part.type == 'text' and part.text is string -%}
                {{- part.text -}}
            {%- else -%}
                {{- raise_exception('Expected text content in a system, assistant or tool message') -}}
            {%- endif -%}
        {%- endfor -%}
    {%- endif -%}
{%- endmacro -%}
`;

const REPLACEMENTS = [
  [
    '{%- set sys_content = system_message | string %}',
    '{%- set sys_content = snfx_text_content(system_message) %}',
  ],
  [
    `{%- if message.role == "assistant" %}
        {#- Use LM assistant handling -#}`,
    `{%- if message.role == "assistant" %}
        {%- set message_content = snfx_text_content(message.content | default('', true)) %}
        {#- Use LM assistant handling -#}`,
  ],
  [
    '~ (message.content | default(\'\', true)) %}',
    '~ message_content %}',
  ],
  [
    "{%- set content = message.content | default('', true) %}",
    '{%- set content = message_content %}',
  ],
  [
    '{{- message.content }}',
    '{{- snfx_text_content(message.content) }}',
  ],
];

function patchNemotronTemplate(source) {
  if (typeof source !== 'string' || !source.trim()) {
    throw new Error('A non-empty Nemotron chat template is required');
  }
  if (source.includes('snfx_text_content')) {
    throw new Error('Nemotron text-content normalization is already present; do not reapply');
  }
  let patched = source;
  for (const [before, after] of REPLACEMENTS) {
    if (patched.split(before).length !== 2) {
      throw new Error(`Expected exactly one Nemotron template anchor: ${before}`);
    }
    patched = patched.replace(before, after);
  }
  return TEXT_CONTENT + patched;
}

if (require.main === module) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { createHash } = require('node:crypto');
  const [input, output, ...extra] = process.argv.slice(2);
  if (!input || !output || extra.length || path.resolve(input) === path.resolve(output)) {
    throw new Error('Usage: node nemotron-template.cjs <original.jinja> <new-patched.jinja>');
  }
  const source = fs.readFileSync(input, 'utf8');
  const patched = patchNemotronTemplate(source);
  fs.writeFileSync(output, patched, { flag: 'wx' });
  const sha256 = text => createHash('sha256').update(text).digest('hex');
  console.log(JSON.stringify({ input, output, sourceSha256: sha256(source), patchedSha256: sha256(patched) }));
}

module.exports = { patchNemotronTemplate };
