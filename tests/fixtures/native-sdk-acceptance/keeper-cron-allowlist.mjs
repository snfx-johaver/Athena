import assert from 'node:assert/strict';
import { t as filter } from '/app/dist/attempt-tool-construction-plan-v7bIshUv.mjs';
import { a as resolveCronRunToolsAllow } from '/app/dist/tools-allow-D19RmesZ.mjs';
import { n as createToolSearchTools, t as applyToolSearchCatalog } from '/app/dist/tool-search-BoIHkj79.mjs';
const allow = ['memory_search', 'memory_get', 'keeper_memory_review_propose', 'tool_search', 'dispatch_action'];
let writes = 0;
const makeTool = name => ({
  name, label: name, description: `Synthetic ${name}`, parameters: { type: 'object', properties: {} },
  async execute() {
    if (name === 'keeper_observation_write') writes += 1;
    return { content: [{ type: 'text', text: name }] };
  },
});

async function scenario(caps, shouldAllowWrite) {
  const catalogRef = {};
  const config = { tools: { toolSearch: { enabled: true, mode: 'tools' } } };
  const controls = createToolSearchTools({ catalogRef, config });
  const input = [...controls, ...allow.slice(0, 3).map(makeTool), makeTool('keeper_observation_write')];
  const resolved = resolveCronRunToolsAllow({ payload: { kind: 'agentTurn', toolsAllow: caps } });
  const filtered = filter(input, resolved);
  const result = applyToolSearchCatalog({ tools: filtered, catalogRef, config });
  assert(result.catalogRegistered, 'native catalog was not registered');
  const dispatcher = result.tools.find(tool => tool.name === 'dispatch_action');
  assert(dispatcher, 'native deferred dispatcher missing');
  const before = writes;
  const request = () => dispatcher.execute('synthetic-call', { id: 'keeper_observation_write', args: {} });
  if (shouldAllowWrite) {
    await request();
    assert.equal(writes, before + 1, 'positive control did not execute the synthetic writer');
  } else {
    await assert.rejects(request, /not found|unknown|unavailable/i);
    assert.equal(writes, before, 'excluded writer executed');
  }
}

await scenario(['*'], true);
await scenario(allow, false);
console.log('PASS: native deferred synthetic writer admitted by wildcard and rejected by finite allow-list');
