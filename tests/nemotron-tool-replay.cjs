'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

async function main() {
  const [directory, fixturePath, runtimeDirectory] = process.argv.slice(2);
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
  const board = { boardId: 'synthetic-board', body_md: '# Synthetic board',
    persona: 'frost', summary: 'Synthetic summary', title: 'Synthetic title' };
  const wrapper = { id: identifier, args: board };
  const decodedBoard = decode({ name: 'tool_call', arguments: JSON.stringify(wrapper) });
  assert.deepEqual(decodedBoard, wrapper, 'Terminal decoding must preserve the exact board dispatcher wrapper');
  assert.equal(Object.hasOwn(decodedBoard, 'boardId'), false, 'Board fields must not replace the dispatcher envelope');
  assert.throws(() => assert.deepEqual(decodedBoard.args, { ...board, title: 'mutated' }),
    'Board-argument mutation must be detected');
  if (runtimeDirectory) {
    const names = fs.readdirSync(runtimeDirectory).filter(name => /^tool-search-[^.]+\.mjs$/.test(name)
      && fs.readFileSync(path.join(runtimeDirectory, name), 'utf8').includes('function createToolSearchTools('));
    assert.equal(names.length, 1, 'Require one actual installed Tool Search dispatcher');
    const native = await import(pathToFileURL(path.join(runtimeDirectory, names[0])).href);
    assert.equal(typeof native.n, 'function', 'Qualified createToolSearchTools export must exist');
    const call = native.n({ config: {} }).find(tool => tool.name === 'tool_call');
    assert.equal(typeof call?.prepareArguments, 'function');
    assert.strictEqual(call.prepareArguments(decodedBoard), decodedBoard,
      'A valid top-level native selector must bypass unwrapping, not discard id/args');
    assert.deepEqual(call.prepareArguments({ args: wrapper }), wrapper,
      'Native doubly-wrapped-selector recovery must retain the concrete tool args');
    const selectorless = { ...board };
    assert.strictEqual(call.prepareArguments(selectorless), selectorless,
      'The preparer must not invent an id for selectorless board arguments');
    assert.throws(() => assert.deepEqual(call.prepareArguments(decodedBoard), board),
      'A planted envelope-stripping regression must fail the same exact-wrapper assertion');
    console.log('Installed Tool Search preparer preserved the decoded board id/args wrapper; selectorless and stripping controls passed. No tool executed.');
  }
  console.log(directory
    ? 'Installed parser/native terminal-decoder replay passed: unknown direct name, declared wrapper, known object, malformed and mutation controls; no inference or execution.'
    : 'Synthetic wire-fixture controls passed; installed parser/native decoder qualification requires explicit runtime paths.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
