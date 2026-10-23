'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

async function main() {
  const [directory, fixturePath] = process.argv.slice(2);
  if (Boolean(directory) !== Boolean(fixturePath)) {
    throw new Error('Pass both installed @openclaw/ai/dist directory and parser fixture JSON (path or object text), or neither');
  }
  const executive = { schema_version: 1, items: [] };
  const identifier = 'openclaw:snfx-board-publisher:presentation_publish_board';
  const fixtures = fixturePath ? JSON.parse(fixturePath.startsWith('{')
    ? fixturePath : fs.readFileSync(fixturePath, 'utf8')) : {
    direct: { name: 'presentation_publish_board', arguments: JSON.stringify({ executive: JSON.stringify(executive) }) },
    wrapped: { name: 'tool_call', arguments: JSON.stringify({ id: identifier, args: { executive } }) },
    known: { name: 'presentation_publish_board', arguments: JSON.stringify({ executive }) },
  };
  let decode;
  if (directory) {
    const shared = await import(pathToFileURL(path.join(directory, 'transport-stream-shared-Dr_GBa9K.mjs')).href);
    assert.equal(typeof shared.l, 'function', 'Qualified native terminal argument decoder must exist');
    const source = fs.readFileSync(path.join(directory, 'openai-completions-transport-BV-OXX85.mjs'), 'utf8');
    const start = source.indexOf('function finalizeOpenAICompletionsToolCalls(');
    const end = source.indexOf('//#endregion', start);
    assert.ok(start >= 0 && end > start, 'Qualified native completions finalizer must exist');
    const finalize = vm.compileFunction(`${source.slice(start, end)}\nreturn finalizeOpenAICompletionsToolCalls;`,
      ['finalizeTerminalToolCallArguments'])(shared.l);
    decode = call => {
      const output = { stopReason: 'toolUse', content: [{
        type: 'toolCall', name: call.name, partialArgs: call.arguments,
      }] };
      finalize(output);
      assert.equal(output.stopReason, 'toolUse', output.errorMessage);
      return output.content[0].arguments;
    };
  } else {
    decode = call => JSON.parse(call.arguments);
  }
  const direct = decode(fixtures.direct);
  const wrapped = decode(fixtures.wrapped);
  const known = decode(fixtures.known);
  const declared = new Set(['tool_call']);
  assert.equal(declared.has(fixtures.direct.name), false, 'Undeclared direct call must not be dispatched');
  assert.equal(typeof direct.executive, 'string', 'Decoder must not coerce unknown-tool values');
  assert.deepEqual(JSON.parse(direct.executive), executive);
  assert.equal(declared.has(fixtures.wrapped.name), true);
  assert.equal(wrapped.id, identifier);
  assert.deepEqual(wrapped.args.executive, executive, 'Declared wrapper must preserve nested objects');
  assert.deepEqual(known.executive, executive, 'Known object schema control must preserve objects');
  assert.throws(() => decode({ name: 'tool_call', arguments: '{"args":' }),
    'Incomplete wire JSON must fail, not look like an empty successful call');
  assert.throws(() => assert.deepEqual(decode(fixtures.direct).executive, executive),
    'String-for-object mutation must be detected');
  console.log(directory
    ? 'Installed parser/native terminal-decoder replay passed: unknown direct name, declared wrapper, known object, malformed and mutation controls; no inference or execution.'
    : 'Synthetic wire-fixture controls passed; installed parser/native decoder qualification requires explicit runtime paths.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
