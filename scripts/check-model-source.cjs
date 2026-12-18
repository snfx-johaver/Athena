'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { assertGlobalModelMode, assertModelSources } = require('../integrations/openclaw/frost-core/model-sources.cjs');
const { configureV4 } = require('../integrations/openclaw/frost-core/v4.cjs');

const forbidden = /ollama|:\s*11434\b|\b[\w-]*port["']?\s*[:=]\s*["']?11434\b/i;
const self = 'scripts/check-model-source.cjs';

function excluded(file) {
  return file === self || file === 'CHANGELOG.md' || file.startsWith('docs/');
}

function inspect(records) {
  return records.filter(({ file, content }) => !excluded(file)
    && (forbidden.test(file) || forbidden.test(content))).map(row => row.file);
}

function assertControls() {
  const assert = require('node:assert/strict');
  for (const content of ['provider: ollama', '/api/ollama/chat', 'OLLAMA_HOST=x',
    'http://localhost:11434/v1', 'MODEL_PORT=11434', '{"port": 11434}']) {
    assert.deepEqual(inspect([{ file: 'lib/control.js', content }]), ['lib/control.js']);
    assert.deepEqual(inspect([{ file: 'tests/control.js', content }]), ['tests/control.js']);
  }
  assert.deepEqual(inspect([{ file: 'lib/control.js', content: 'http://localhost:8080/v1' },
    { file: 'mesh.json', content: '[11434,0.11434,1]' },
    { file: 'integrity.lock', content: 'abcdef11434fedcba' }]), []);
  const nativeReferences = JSON.stringify({
    mcp: { servers: { ollama: { url: 'http://proxy:8080' } } },
    tools: { alsoAllow: ['ollama'] },
    plugins: { allow: ['ollama'] },
  });
  assert.throws(() => assertNoRetiredReferences([nativeReferences]), /Retired backend reference/);
  assert.throws(() => assertNoRetiredReferences(
    retirementInputContents('{"servers":{"name":"\\u006fllama"}}', 'servers.json')
  ), /Retired backend reference/, 'JSON inputs must be checked after parsing escaped values');
  const endpointSource = 'OLLAMA_HOST=http://host.example:36117\n'
    + 'OLLAMA_ENDPOINT_ALIAS=http://127.0.0.1:36117\n';
  const retiredAuthorities = endpointAuthoritiesFromPrivateSource(endpointSource, 'proxy.env');
  assert.deepEqual([...endpointAuthoritiesFromPrivateSource(JSON.stringify({
    OLLAMA_HOST: 'http://host.example:36117',
    OLLAMA_ENDPOINT_ALIASES: ['http://127.0.0.1:36117'],
  }), 'proxy.json')], [...retiredAuthorities]);
  assert.throws(() => assertNoRetiredReferences(
    ['LOCALAI_BASE_URL=http://host.example:36117',
      'BROWSER_LLM_BASE_URL=http://host.example:36117/v1'], retiredAuthorities
  ), /Retired backend endpoint/, 'published endpoint matches must not depend on Ollama port defaults');
  assert.throws(() => assertNoRetiredReferences(
    ['curl http://127.0.0.1:36117/api/tags'], retiredAuthorities
  ), /Retired backend endpoint/, 'explicit loopback aliases must match the published Ollama port');
  assert.doesNotThrow(() => assertNoRetiredReferences(
    ['BROWSER_LLM_BASE_URL=http://llama-server:8080/v1'], retiredAuthorities
  ), 'redirected stock inference endpoints must remain admissible');
  assert.doesNotThrow(() => assertNoRetiredReferences(
    ['BROWSER_LLM_BASE_URL=http://host.example:36118/v1'], retiredAuthorities
  ), 'a different service port on the same host must not be rejected');
  assert.deepEqual(parseArgs([
    '--retirement', '--config', 'native.json', '--compose', 'rendered.yml',
    '--env', 'app.env', '--input', 'mcp-proxy/servers.json',
    '--retired-endpoint-source', 'checkpoint/proxy.env',
  ]), {
    config: 'native.json', options: null, retirement: true,
    compose: ['rendered.yml'], env: ['app.env'], inputs: ['mcp-proxy/servers.json'],
    retiredEndpointSource: 'checkpoint/proxy.env',
  });

  const ref = 'github-copilot/coding-fixture';
  const generated = configureV4({ agents: { defaults: {}, entries: { main: {}, grid: {} } },
    models: { providers: {} } }, {
    mindUrl: 'http://127.0.0.1:8081/v1', voiceUrl: 'http://127.0.0.1:8082/v1',
    embeddingUrl: 'http://127.0.0.1:8083/v1', frontierModel: ref,
    modelCatalogs: { forge: { models: [{ key: ref, available: true }] } },
  });
  assertModelSources(generated);
  const bad = structuredClone(generated);
  bad.agents.entries.grid.model = { primary: ref };
  bad.agents.entries.grid.modelPolicy = { allow: [ref] };
  assert.throws(() => assertModelSources(bad), /requires an explicit manual/);
  assertModelSources(bad, { grid: 'frontier' });
  bad.agents.entries.forge.utilityModel = { primary: 'frontier/placeholder' };
  assert.throws(() => assertModelSources(bad, { grid: 'frontier' }), /Invalid model reference/);
}

function readPrivateJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error('Invalid private config JSON');
    throw error;
  }
}

function readRetirementJson(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    return { text, value: JSON.parse(text) };
  } catch {
    throw new Error('Cannot read private retirement configuration');
  }
}

function retirementInputContents(text, file) {
  const contents = [text];
  if (path.extname(file).toLowerCase() === '.json') {
    try { contents.push(JSON.stringify(JSON.parse(text))); }
    catch { throw new Error('Invalid private retirement JSON input'); }
  }
  return contents;
}

function endpointAuthority(value, { allowCredentials = false } = {}) {
  let url;
  const raw = typeof value === 'string' ? value.trim() : '';
  try { url = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`); }
  catch { throw new Error('Invalid private retirement endpoint source'); }
  if (!['http:', 'https:'].includes(url.protocol)
      || (!allowCredentials && (url.username || url.password))) {
    throw new Error('Invalid private retirement endpoint source');
  }
  return `${url.hostname.toLowerCase()}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`;
}

function endpointAuthoritiesFromPrivateSource(text, file) {
  const values = [];
  const ollamaHosts = [];
  function visit(value) {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        const normalizedKey = key.toUpperCase();
        if (normalizedKey === 'OLLAMA_HOST' && typeof item === 'string') {
          ollamaHosts.push(item);
          values.push(item);
        }
        if (normalizedKey === 'OLLAMA_ENDPOINT_ALIAS' && typeof item === 'string') values.push(item);
        if (normalizedKey === 'OLLAMA_ENDPOINT_ALIASES' && Array.isArray(item)) {
          values.push(...item.filter(value => typeof value === 'string'));
        }
        visit(item);
      }
    } else if (typeof value === 'string') {
      const match = /^\s*(?:export\s+)?(OLLAMA_HOST|OLLAMA_ENDPOINT_ALIAS)\s*=\s*(.*?)\s*$/i.exec(value);
      if (match) {
        const raw = match[2].trim();
        const quoted = /^(['"])(.*)\1$/.exec(raw);
        const endpoint = (quoted ? quoted[2] : raw).replace(/\s+#.*$/, '').trim();
        if (match[1].toUpperCase() === 'OLLAMA_HOST') ollamaHosts.push(endpoint);
        values.push(endpoint);
      }
    }
  }
  if (path.extname(file).toLowerCase() === '.json') {
    let parsed;
    try { parsed = JSON.parse(text); }
    catch { throw new Error('Invalid private retirement endpoint source'); }
    visit(parsed);
  } else {
    for (const line of text.split(/\r?\n/)) visit(line);
  }
  if (!ollamaHosts.some(value => value.trim())) {
    throw new Error('Private retirement endpoint source has no OLLAMA_HOST');
  }
  const authorities = new Set(values.filter(Boolean).map(endpointAuthority));
  if (!authorities.size) throw new Error('Private retirement endpoint source has no endpoints');
  return authorities;
}

function assertNoRetiredReferences(contents, retiredAuthorities = new Set()) {
  if (contents.some(content => forbidden.test(content))) {
    throw new Error('Retired backend reference found in private retirement inputs');
  }
  const endpointPattern = /https?:\/\/[^\s"'`<>]+/gi;
  for (const content of contents) {
    for (const match of content.matchAll(endpointPattern)) {
      const candidate = match[0].replace(/[),.;]+$/, '');
      let authority;
      try { authority = endpointAuthority(candidate, { allowCredentials: true }); }
      catch { continue; }
      if (retiredAuthorities.has(authority)) {
        throw new Error('Retired backend endpoint reference found in private retirement inputs');
      }
    }
  }
}

function assertRetirementInputs(config, options, composePaths, envPaths, inputPaths, retiredEndpointSource) {
  const contents = [config.text, JSON.stringify(config.value)];
  if (options) contents.push(options.text, JSON.stringify(options.value));
  const yaml = require('yaml');
  for (const file of composePaths) {
    let content;
    try { content = fs.readFileSync(file, 'utf8'); }
    catch { throw new Error('Cannot read a private retirement input'); }
    if (!content.trim()) throw new Error('A private retirement input is empty');
    contents.push(content);
    try {
      const document = yaml.parseDocument(content, { logLevel: 'silent' });
      if (document.errors.length || document.warnings.length) throw new Error('Invalid Compose document');
      const parsed = document.toJS();
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
          || !parsed.services || typeof parsed.services !== 'object' || Array.isArray(parsed.services)
          || !Object.keys(parsed.services).length) throw new Error('Invalid Compose services');
      contents.push(JSON.stringify(parsed));
    } catch {
      throw new Error('Invalid private retirement Compose input');
    }
  }
  for (const file of envPaths) {
    let content;
    try { content = fs.readFileSync(file, 'utf8'); }
    catch { throw new Error('Cannot read a private retirement input'); }
    if (!content.trim()) throw new Error('A private retirement input is empty');
    contents.push(content);
  }
  for (const file of inputPaths) {
    let content;
    try { content = fs.readFileSync(file, 'utf8'); }
    catch { throw new Error('Cannot read a private retirement input'); }
    if (!content.trim()) throw new Error('A private retirement input is empty');
    contents.push(...retirementInputContents(content, file));
  }
  let endpointText;
  try { endpointText = fs.readFileSync(retiredEndpointSource, 'utf8'); }
  catch { throw new Error('Cannot read private retirement endpoint source'); }
  if (!endpointText.trim()) throw new Error('A private retirement input is empty');
  assertNoRetiredReferences(contents, endpointAuthoritiesFromPrivateSource(endpointText, retiredEndpointSource));
}

function check(root = path.resolve(__dirname, '..'), configPath, optionsPath, retirement) {
  assertControls();
  const checkConfig = (config, options = {}) => {
    if (options.mode !== undefined) {
      if (options.modelSources && Object.keys(options.modelSources).length) {
        throw new Error('Select global mode without per-agent model source settings');
      }
      assertGlobalModelMode(config, options.mode);
    } else assertModelSources(config, options.modelSources);
  };
  if (configPath) {
    if (retirement) {
      const config = readRetirementJson(configPath);
      const options = optionsPath ? readRetirementJson(optionsPath) : null;
      assertRetirementInputs(config, options, retirement.compose, retirement.env, retirement.inputs,
        retirement.retiredEndpointSource);
      try { checkConfig(config.value, options?.value); }
      catch { throw new Error('Invalid private model-source configuration'); }
    } else {
      const options = optionsPath ? readPrivateJson(optionsPath) : {};
      checkConfig(readPrivateJson(configPath), options);
    }
  }
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  if (!files.length) throw new Error('Source enumeration is empty');
  const records = [...new Set(files)].filter(file => fs.existsSync(path.join(root, file)))
    .map(file => {
      const absolute = path.join(root, file);
      if (!fs.statSync(absolute).isFile()) throw new Error('Source path is not a regular file: ' + file);
      return { file, content: fs.readFileSync(absolute).toString('utf8') };
    });
  const failures = inspect(records);
  if (failures.length) throw new Error('Retired backend references remain in: ' + failures.join(', '));
  console.log('Model source gate passed; only docs/, CHANGELOG.md and checker self are excluded.'
    + (retirement ? ' Supplied private retirement inputs passed.' : ' Private retirement inputs were not checked.'));
}

function parseArgs(args) {
  let config = null, options = null, retirement = false, retiredEndpointSource = null;
  const compose = [], env = [], inputs = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--retirement' && !retirement) { retirement = true; continue; }
    if (!['--config', '--options', '--compose', '--env', '--input', '--retired-endpoint-source'].includes(arg)
        || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error('Invalid model-source arguments');
    const value = args[++i];
    if (arg === '--config' && !config) config = value;
    else if (arg === '--options' && !options) options = value;
    else if (arg === '--compose') compose.push(value);
    else if (arg === '--env') env.push(value);
    else if (arg === '--input') inputs.push(value);
    else if (arg === '--retired-endpoint-source' && !retiredEndpointSource) retiredEndpointSource = value;
    else throw new Error('Invalid model-source arguments');
  }
  if ((options && !config)
      || (retirement && (!config || !compose.length || !env.length || !retiredEndpointSource))
      || (!retirement && (compose.length || env.length || inputs.length || retiredEndpointSource))) {
    throw new Error('Invalid model-source arguments');
  }
  return { config, options, retirement, compose, env, inputs, retiredEndpointSource };
}

if (require.main === module) {
  try {
    const parsed = parseArgs(process.argv.slice(2));
    check(undefined, parsed.config, parsed.options, parsed.retirement
      ? { compose: parsed.compose, env: parsed.env, inputs: parsed.inputs,
        retiredEndpointSource: parsed.retiredEndpointSource } : null);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { check, inspect, assertControls, parseArgs };
