import { createHash } from 'node:crypto';
import { mkdtemp, open, realpath } from 'node:fs/promises';
import path from 'node:path';

const REFERENCE = 'openclawResultReference';
const INLINE_BYTES = 4096;
const SCHEMA_BYTES = 2048;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = value => createHash('sha256').update(value).digest('hex');

export function discoverySchema(schema) {
  const json = JSON.stringify(schema);
  return json && Buffer.byteLength(json) <= SCHEMA_BYTES
    ? { parameters: schema, schemaCoverage: 'complete' }
    : { schemaCoverage: 'describe-required', schemaInstruction: 'Use tool_describe with this exact id before calling.' };
}

export function projectNativeDiscoveryResult(payload) {
  const single = Array.isArray(payload);
  const groups = single ? [{ candidates: payload }] : payload.results;
  const projected = groups.map(group => ({
    ...(single ? {} : { query: group.query }),
    tools: [], omitted: group.candidates.length,
    ...(group.truncated ? { sourceTruncated: true } : {}),
  }));
  const output = single ? projected[0] : { results: projected };
  if (payload.truncated) output.sourceTruncated = true;
  output.schemaInstruction = 'Use an exact returned id. Describe it with tool_describe when schemaCoverage is describe-required. Narrow the query if needed; omitted counts are not absence.';
  const fits = () => Buffer.byteLength(JSON.stringify(output, null, 2)) <= 3072;
  if (!fits()) throw new Error('Native discovery group metadata exceeds its inline budget');
  const selected = [];
  for (const [index, group] of groups.entries()) {
    for (const candidate of group.candidates) {
      if (typeof candidate.id !== 'string' || typeof candidate.name !== 'string') {
        throw new Error('Native discovery requires exact catalog identifiers');
      }
      let description = '', bytes = 0;
      for (const character of candidate.description || '') {
        const size = Buffer.byteLength(character);
        if (bytes + size > 128) break;
        description += character;
        bytes += size;
      }
      const entry = { id: candidate.id, name: candidate.name, source: candidate.source,
        description, schemaCoverage: 'describe-required',
        ...(description !== candidate.description ? { descriptionTruncated: true } : {}) };
      projected[index].tools.push(entry);
      projected[index].omitted--;
      if (!fits()) {
        projected[index].tools.pop();
        projected[index].omitted++;
      } else selected.push({ entry, candidate });
    }
  }
  for (const { entry, candidate } of selected) {
    if (candidate.schemaCoverage !== 'complete' || !Object.hasOwn(candidate, 'parameters')) continue;
    entry.parameters = candidate.parameters;
    entry.schemaCoverage = 'complete';
    if (!fits()) {
      delete entry.parameters;
      entry.schemaCoverage = 'describe-required';
    }
  }
  return output;
}

export function deduplicateModelResult(result) {
  if (!record(result) || !Object.hasOwn(result, 'structuredContent')
      || !Array.isArray(result.content) || result.content.length !== 1
      || result.content[0]?.type !== 'text' || typeof result.content[0].text !== 'string'
      || result.content[0].text !== JSON.stringify(result.structuredContent)) return result;
  const projected = { ...result };
  delete projected.structuredContent;
  return projected;
}

async function writeVerified(file, payload, assertCurrent) {
  const bytes = Buffer.byteLength(payload);
  const sha256 = digest(payload);
  const handle = await open(file, 'wx+', 0o600);
  try {
    assertCurrent();
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
    const stat = await handle.stat();
    const verified = Buffer.alloc(bytes);
    let offset = 0;
    while (offset < bytes) {
      const read = await handle.read(verified, offset, bytes - offset, offset);
      if (read.bytesRead === 0) break;
      offset += read.bytesRead;
    }
    if (stat.size !== bytes || offset !== bytes || digest(verified) !== sha256) {
      throw new Error('Native preserved result failed byte count or readback digest verification');
    }
  } finally { await handle.close(); }
  assertCurrent();
  return { bytes, sha256 };
}

async function preserveResult(value, options, coverage) {
  const { workspaceDir, assertCurrent } = options;
  if (typeof assertCurrent !== 'function' || typeof workspaceDir !== 'string' || !path.isAbsolute(workspaceDir)) {
    throw new Error('Native result preservation requires a current invocation and its resolved workspace; the tool may already have executed. Do not retry effects for output.');
  }
  assertCurrent();
  const root = await realpath(workspaceDir);
  assertCurrent();
  const directory = await mkdtemp(path.join(root, '.openclaw-tool-result-'));
  const file = path.join(directory, 'result.json');
  const payload = JSON.stringify({ version: 1, coverage, result: value }, null, 2) + '\n';
  const verified = await writeVerified(file, payload, assertCurrent);
  const chunks = [];
  let chunk = '';
  let characters = 0;
  for (const character of payload) {
    chunk += character;
    if (++characters === 512) {
      chunks.push(JSON.stringify({ text: chunk }));
      chunk = '';
      characters = 0;
    }
  }
  if (chunk) chunks.push(JSON.stringify({ text: chunk }));
  const readPath = path.join(directory, 'view.jsonl');
  const view = await writeVerified(readPath, chunks.join('\n') + '\n', assertCurrent);
  return { version: 1, path: file, ...verified, readPath, readBytes: view.bytes, readSha256: view.sha256, coverage };
}

function referenceText(reference, preview) {
  return JSON.stringify({
    [REFERENCE]: reference,
    outputIncluded: false,
    ...(preview === undefined ? {} : { preview: { coverage: 'incomplete-json-prefix', text: preview } }),
    operationOutcome: 'Read the preserved result before claiming an outcome not otherwise evidenced.',
    retrieval: 'Use the existing read tool on readPath, initially at most two lines. Each line has a contiguous canonical JSON fragment in text; concatenate text values to reconstruct path. Read more only for missing evidence. Do not repeat an effect to retrieve output.',
  });
}

export async function prepareNativeToolResult(result, options) {
  const projected = deduplicateModelResult(result);
  const json = JSON.stringify(projected);
  if (Buffer.byteLength(json) <= INLINE_BYTES) return projected;
  const reference = await preserveResult(result, options, 'complete-model-result');
  let preview = '';
  let previewBytes = 0;
  for (const character of json) {
    const bytes = Buffer.byteLength(character);
    if (previewBytes + bytes > 1024) break;
    preview += character;
    previewBytes += bytes;
  }
  return { content: [{ type: 'text', text: referenceText(reference, preview) }],
    ...(result.isError === undefined ? {} : { isError: result.isError }) };
}

export async function projectNativeToolContext(context, options) {
  const { estimate, assertCurrent } = options;
  if (typeof estimate !== 'function' || typeof assertCurrent !== 'function' || !Array.isArray(context.messages)) {
    throw new Error('Native context projection requires current request ownership and the native pressure estimator');
  }
  assertCurrent();
  let projected = context;
  const fits = () => {
    const pressure = estimate(projected);
    if (!Number.isFinite(pressure.estimatedPromptTokens) || !Number.isFinite(pressure.promptBudgetBeforeReserve)) {
      throw new Error('Native context projection received an invalid pressure measurement');
    }
    return pressure.estimatedPromptTokens <= pressure.promptBudgetBeforeReserve;
  };
  if (fits()) return context;
  const candidates = context.messages.flatMap((message, index) => {
    if (message.role !== 'toolResult' || !Array.isArray(message.content)) return [];
    if (message.toolName === 'tool_search' || message.toolName === 'tool_describe') return [];
    const blocks = message.content.filter(block => block?.type === 'text' && typeof block.text === 'string');
    const bytes = blocks.reduce((sum, block) => sum + Buffer.byteLength(block.text), 0);
    return bytes > 1024 ? [{ index, message, bytes }] : [];
  }).sort((left, right) => right.bytes - left.bytes || left.index - right.index);
  for (const { index, message } of candidates) {
    assertCurrent();
    const reference = await preserveResult(message.content.flatMap((block, index) =>
      block?.type === 'text' ? [{ index, block }] : []), options, 'model-context-text-snapshot');
    const text = referenceText(reference);
    if (Buffer.byteLength(text) >= message.content.reduce((sum, block) =>
      sum + (block?.type === 'text' ? Buffer.byteLength(block.text) : 0), 0)) continue;
    const content = [{ type: 'text', text },
      ...message.content.filter(block => block?.type !== 'text')];
    const messages = projected.messages.slice();
    messages[index] = { ...message, content };
    projected = { ...context, messages };
    if (fits()) break;
  }
  assertCurrent();
  return projected;
}
