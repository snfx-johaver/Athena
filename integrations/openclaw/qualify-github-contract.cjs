'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function extractFactory(source, name) {
  const anchor = `function ${name}(options = {}) {`;
  const start = source.indexOf(anchor);
  assert.ok(start >= 0 && source.indexOf(anchor, start + 1) === -1,
    `Expected exactly one ${name} factory`);
  const end = source.indexOf('\n}\n//#endregion', start);
  assert.ok(end > start, `Missing ${name} factory boundary`);
  return source.slice(start, end + 2);
}

async function qualifyGitHubContract({ sourcePath, expectedSha256 }) {
  assert.match(expectedSha256 || '', /^[a-f0-9]{64}$/,
    'An independently pinned source SHA-256 is required');
  const bytes = fs.readFileSync(sourcePath);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha256, expectedSha256, 'Retained source does not match the pinned SHA-256');
  const source = bytes.toString('utf8');
  const factories = [
    extractFactory(source, 'createGitHubIdentityStatusTool'),
    extractFactory(source, 'createGitHubPublishTool'),
  ].join('\n');
  assert.match(source, /options\?\.githubPublicationAvailable !== void 0 \? createGitHubIdentityStatusTool\(\) : null/,
    'Identity status availability must be explicitly supplied by the native runtime');
  assert.match(source, /options\?\.githubPublicationAvailable === true \? createGitHubPublishTool\(\) : null/,
    'Native publication must require explicit availability');

  let caller;
  let assistantTurnId;
  const calls = [];
  let response;
  let failure;
  const sandbox = {
    Type: {
      Object: (properties, options) => ({ properties, ...options }),
      Optional: value => ({ optional: value }),
    },
    GitHubPublicationTitleSchema: 'native-title-schema-not-executed',
    GitHubPublicationBodySchema: 'native-body-schema-not-executed',
    getGatewayToolCallerIdentity: () => caller,
    getAgentToolAssistantTurnId: () => assistantTurnId,
    callInProcessGatewayTool: async () => { throw new Error('Uninjected Gateway call refused'); },
    jsonResult: value => ({ fixtureResult: value }),
  };
  const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
  vm.runInContext(factories, context, { timeout: 1000 });
  const callGateway = async (method, params) => {
    calls.push({ method, params: JSON.parse(JSON.stringify(params)) });
    if (failure) throw failure;
    return response;
  };
  const identity = context.createGitHubIdentityStatusTool({ callGateway });
  const publish = context.createGitHubPublishTool({ callGateway });
  assert.equal(identity.name, 'github_identity_status');
  assert.equal(publish.name, 'github_publish');
  assert.equal(publish.parameters.additionalProperties, false);
  assert.equal(identity.parameters.additionalProperties, false);
  assert.deepEqual(Object.keys(identity.parameters.properties), []);
  assert.deepEqual(Object.keys(publish.parameters.properties), ['title', 'body']);
  assert.equal(publish.parameters.properties.title.optional, sandbox.GitHubPublicationTitleSchema);
  assert.equal(publish.parameters.properties.body.optional, sandbox.GitHubPublicationBodySchema);

  await assert.rejects(identity.execute(), /requires the current Gateway agent/);
  await assert.rejects(publish.execute('call-1', {}), /requires the current Gateway session/);
  assert.equal(calls.length, 0, 'Missing caller identity must not reach the Gateway');
  caller = { agentId: 'main', sessionKey: 'agent:main:qualification' };
  response = { effective: { credentialState: 'available', refreshState: 'available' } };
  const status = await identity.execute();
  assert.deepEqual(calls.pop(), {
    method: 'tools.github.status',
    params: { agentId: 'main', selectedScope: 'agent' },
  });
  assert.equal(status.fixtureResult.nextAction, undefined);
  response = { effective: { credentialState: 'unavailable', refreshState: 'failed' } };
  const reconnect = await identity.execute();
  assert.match(reconnect.fixtureResult.nextAction, /connect or reconnect GitHub/);
  calls.pop();

  assistantTurnId = 'turn-1';
  response = { status: 'pending', requestId: 'fixture-request' };
  const pending = await publish.execute('call-1', {
    title: 'Fixture draft',
    body: 'Fixture body',
    sessionKey: 'agent:other:forged',
    repository: 'forged/repository',
    action: 'merge',
    idempotencyKey: 'forged',
  });
  assert.deepEqual(calls.pop(), {
    method: 'sessions.github.publish',
    params: {
      sessionKey: caller.sessionKey,
      idempotencyKey: 'turn-1:call-1',
      title: 'Fixture draft',
      body: 'Fixture body',
    },
  }, 'Native caller/turn identity wins; raw args cannot select a session, repository, merge, or retry key');
  assert.equal(pending.fixtureResult, response, 'Pending is forwarded, never promoted to success');
  assistantTurnId = undefined;
  response = { status: 'blocked', reason: 'fixture-workspace-busy' };
  const blocked = await publish.execute('call-2', {});
  assert.deepEqual(calls.pop(), {
    method: 'sessions.github.publish',
    params: { sessionKey: caller.sessionKey, idempotencyKey: 'call-2' },
  });
  assert.equal(blocked.fixtureResult, response, 'A blocked result stays blocked');
  response = { status: 'failed', reason: 'fixture-credential-unavailable' };
  const failed = await publish.execute('call-failed', {});
  assert.equal(failed.fixtureResult, response, 'A failed result stays failed');
  calls.pop();
  failure = new Error('fixture gateway refusal');
  await assert.rejects(publish.execute('call-3', {}), /fixture gateway refusal/);
  assert.equal(calls.length, 1, 'A refused request is not retried by the tool factory');

  return {
    source: path.basename(sourcePath),
    sha256,
    qualifiedFactories: ['github_identity_status', 'github_publish'],
    execution: 'extracted-native-factories-with-inert-gateway',
    limitations: [
      'Native title/body schema implementations were not executed.',
      'Gateway broker authorization, repository custody, credentials, network effects, and live tool selection were not qualified.',
      'The GitHub CLI skill and general issue/review/merge actions are separate contracts.',
    ],
  };
}

if (require.main === module) {
  const [sourcePath, expectedSha256, ...extra] = process.argv.slice(2);
  if (!sourcePath || !expectedSha256 || extra.length) {
    console.error('Usage: node qualify-github-contract.cjs PUBLIC_NATIVE_TOOL_SOURCE EXPECTED_SHA256');
    process.exitCode = 1;
  } else {
    qualifyGitHubContract({ sourcePath, expectedSha256 }).then(result => {
      console.log(JSON.stringify(result, null, 2));
    }).catch(error => {
      console.error(`Native GitHub contract qualification failed: ${error.message}`);
      process.exitCode = 1;
    });
  }
}

module.exports = { extractFactory, qualifyGitHubContract };
