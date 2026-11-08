'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const REVIEWED_PATCH_SHA256 = 'f5194115598a530dd3cdf846e08aca3838c0963e2a85a0d98286521aef903e11';
const FILES = Object.freeze([
  ['openclaw-tools-CxUqgPlW.mjs',
    'a5fa0f3792d144a19f7a3cf6b9f7eedea2a0cae7188270111cf07044519640b7',
    'dc6876b7d0a3338630ea3ea43cbc9a21e126777a2afe0a8f58af6eff708d412d'],
  ['agent-tools-BShSbQUS.mjs',
    '01a32139d4b5afdbf87f39fd73a4be1358811a8174dafa8391e3b34686423a93',
    '79f9a25e31d6ea1af6bb00dd133ef1b73e569a1996cce9f27abadcfe89ad35a6'],
  ['gateway-caller-context-B7uUpcbg.mjs',
    '9c774f92e1e2f7e888b844acb5d2c4ebed745636de50050f50bfb20d4b7e5e2b',
    'bacb3bff2f04afc305f2819906e3c67813e76fc693d52d88f7fc4611d9daab1c'],
  ['tool-authority.runtime-BXEQPc-G.mjs',
    'da309b1b9c89d45d6054c7a411e48e62965331ef807116e67819317c66d80f51',
    'b5dd1e31946aa216b5e0c52baf37e6860cfac66b11a85dc7d6b6a2291d855576'],
  ['plugin-effect-context.mjs', null,
    '11e258404055b305a53827458ebfe0e5132408f19a9c3c81d13bb5e75d08ae65'],
].map(entry => Object.freeze(entry)));

const SUPPORT = Object.freeze([
  ['session-utils-store-worker-DXU9dAPH.mjs', 'a89240c2e41c65f11039ee819c92eee7c55c8171ea51f21b57b6eb46710476dc'],
  ['host-private-capabilities-BL8gRbZP.mjs', '8d0a2dd1b06eee98e7db21b47f159a7425ed3bb44d95969bc5b0c4d547ffd1a9'],
  ['reply-tool-authority-Bx3PD_Qi.mjs', '2217712ef948bb59d9e17b552b27d38f12fd08f5820e162dd4c0fd44fe8ff3f6'],
].map(entry => Object.freeze(entry)));

const CANDIDATE_2026_11_1 = Object.freeze({
  files: Object.freeze([
    ['openclaw-tools-29VthqSX.mjs',
      '84ad3713a96cd1634affd0d7975f52321f03ac10aa1b6cefce072efc4de1fdf2',
      'c7bb38bcd665dc263e53b154caf8d5a7763b05800f2db6455b68410b933a6866'],
    ['agent-tools-l-d1iQzK.mjs',
      'fb7793a3b2b91b802ba2ac7f0c54eedc721701daf0278e4696be6a55a819b01c',
      '13233d85308d487efdb0d454da94e98bf75b13d4f08a5859043de6b5df62b767'],
    ['gateway-caller-context-C_CpiC_T.mjs',
      '37185c38995d3d53418fdba782894292b0a29a750f28e86b4b863acd10e82d02',
      '00fe99afddfb0e37038a322fc70be5b1b06a79b82bf2d30e032f7d05307fbf3c'],
    ['tool-authority.runtime-BlzJ2Xs0.mjs',
      'a62dd644e433042c5cf8fa9e19ea0b35c3e213e7a3980d8acdb58d24a812cdec',
      '9e1a466030aa43a13076b6dd41e425f15fcb28eb45fccc15b883e6cc6f0508fd'],
    ['plugin-effect-context.mjs', null,
      'cf745baff8b86042d3c9eca7838322cdd6eafb9ea633f010a5064d81ac76b18e'],
  ].map(entry => Object.freeze(entry))),
  support: Object.freeze([
    ['session-utils-store-worker-CcMIlwyn.mjs',
      '0cb54c13ad5716bb2144bb046a9ce931b5ef76f0e2658a9f998b1ff942a77aae'],
    ['session-utils-store-worker-Bqm8EG_c.mjs',
      '4e00e5db19d057d5e14a9800f546ab3e3ef2c66bc8d1a70c0433fe7c9521cb50'],
    ['session-permission-exec-mode-orsENUww.mjs',
      '5ddd4b5bbcd8a4f4dd362ae09b180a380014a7197ca39ae91af7a9473d2ee14e'],
    ['host-private-capabilities-eTr803c9.mjs',
      'd96bdbbee4117f5ebac34ac6488a814269faa12833b2cb155b8452033c9a886b'],
    ['reply-tool-authority-BJE0SGT_.mjs',
      '32ffcba2b39a2a373360a22891c77fb87916b7867bb45bb0016d585049905390'],
  ].map(entry => Object.freeze(entry))),
});

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('Agent-run authority anchor missing or ambiguous');
  return source.replace(before, after);
}

function patchAuthoritySource(name, source) {
  switch (name) {
    case FILES[0][0]:
      return replaceOnce(source,
        '\t\t\tsessionId: options?.sessionId,\n\t\t\ttoolBindings: options?.toolBindings,',
        '\t\t\tsessionId: options?.sessionId,\n\t\t\trunId: options?.runId,\n\t\t\ttoolBindings: options?.toolBindings,');
    case FILES[1][0]: {
      const imported = replaceOnce(source,
        'import { normalizeToolParameterSchema } from "@openclaw/ai/internal/tool-schema";\n',
        'import { normalizeToolParameterSchema } from "@openclaw/ai/internal/tool-schema";\n'
          + 'import { createPluginPermissionReader } from "./plugin-effect-context.mjs";\n');
      return replaceOnce(imported, '\t\trunId: options?.runId,\n\t\ttrigger: options?.trigger,',
        '\t\trunId: options?.runId,\n'
          + '\t\tgetPermissionMode: createPluginPermissionReader({\n'
          + '\t\t\trunId: options?.runId,\n\t\t\tsessionId: options?.sessionId,\n'
          + '\t\t\tsessionKey: executionSessionKey,\n\t\t\tagentId: executionAgentId\n'
          + '\t\t}),\n\t\ttrigger: options?.trigger,');
    }
    case FILES[2][0]: {
      const exports = source.match(/^export \{ resolveSessionPermissionExecPolicy as S, [^\n]+\};\n/gm);
      if (exports?.length !== 1 || source.includes('export { intersectSessionPermissionModes };')) {
        throw new Error('Agent-run authority anchor missing or ambiguous');
      }
      return replaceOnce(source, exports[0], exports[0] + 'export { intersectSessionPermissionModes };\n');
    }
    case FILES[3][0]: {
      const imported = replaceOnce(source,
        'import { t as prepareReplyToolAuthority } from "./reply-tool-authority-Bx3PD_Qi.mjs";\n',
        'import { t as prepareReplyToolAuthority } from "./reply-tool-authority-Bx3PD_Qi.mjs";\n'
          + 'import { withPluginEffectContext } from "./plugin-effect-context.mjs";\n');
      return replaceOnce(imported, '\t\t}, runPrepared);',
        '\t\t}, () => withPluginEffectContext({\n'
          + '\t\t\trunId,\n\t\t\tsessionId,\n\t\t\tsessionKey,\n\t\t\tagentId,\n'
          + '\t\t\tconfig: attempt.config,\n\t\t\tenv: { ...process.env },\n'
          + '\t\t\tpermissionMode: attempt.permissionMode,\n\t\t\tassertCurrent: assertActive\n'
          + '\t\t}, runPrepared));');
    }
    default:
      throw new Error('Unreviewed agent-run authority target');
  }
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function requireHash(bytes, expected, name) {
  if (sha256(bytes) !== expected) throw new Error(`Agent-run authority SHA-256 mismatch: ${name}`);
}

function prepareAgentRunAuthorityPatch(root) {
  const dist = path.join(root, 'dist');
  for (const [name, expected] of SUPPORT) {
    requireHash(fs.readFileSync(path.join(dist, name)), expected, name);
  }
  const outputs = [];
  for (const [name, before, after] of FILES) {
    const file = path.join(dist, name);
    let content;
    if (before === null) {
      if (fs.existsSync(file)) throw new Error('Agent-run authority bridge already exists');
      // The reviewed new module used CRLF; reproduce its bytes independently of checkout EOL.
      content = fs.readFileSync(path.join(__dirname, name), 'utf8').replace(/\r?\n/g, '\r\n');
    } else {
      const bytes = fs.readFileSync(file);
      requireHash(bytes, before, name);
      content = patchAuthoritySource(name, bytes.toString('utf8'));
    }
    requireHash(content, after, `patched ${name}`);
    outputs.push([file, content]);
  }
  return outputs;
}

function patchAuthoritySource2026111(name, source) {
  switch (name) {
    case CANDIDATE_2026_11_1.files[0][0]:
      return replaceOnce(source,
        '\t\t\tsessionId: options?.sessionId,\n\t\t\ttoolBindings: options?.toolBindings,',
        '\t\t\tsessionId: options?.sessionId,\n\t\t\trunId: options?.runId,\n\t\t\ttoolBindings: options?.toolBindings,');
    case CANDIDATE_2026_11_1.files[1][0]: {
      const imported = replaceOnce(source,
        'import { isStrictOpenAIJsonSchemaCompatible, normalizeOpenAIStrictToolParameters, normalizeToolParameterSchema, prepareAnthropicInputSchema, prepareOpenAIFunctionTool, publishRuntimeToolInputSchema } from "@openclaw/ai/internal/tool-schema";\n',
        'import { isStrictOpenAIJsonSchemaCompatible, normalizeOpenAIStrictToolParameters, normalizeToolParameterSchema, prepareAnthropicInputSchema, prepareOpenAIFunctionTool, publishRuntimeToolInputSchema } from "@openclaw/ai/internal/tool-schema";\n'
          + 'import { createPluginPermissionReader } from "./plugin-effect-context.mjs";\n');
      return replaceOnce(imported, '\t\trunId: options?.runId,\n\t\ttrigger: options?.trigger,',
        '\t\trunId: options?.runId,\n'
          + '\t\tgetPermissionMode: createPluginPermissionReader({\n'
          + '\t\t\trunId: options?.runId,\n\t\t\tsessionId: options?.sessionId,\n'
          + '\t\t\tsessionKey: executionSessionKey,\n\t\t\tagentId: executionAgentId\n'
          + '\t\t}),\n\t\ttrigger: options?.trigger,');
    }
    case CANDIDATE_2026_11_1.files[2][0]: {
      if (!source.includes('import { n as intersectSessionPermissionModes } from "./session-permission-exec-mode-orsENUww.mjs";')
        || source.includes('export { intersectSessionPermissionModes };')) {
        throw new Error('Agent-run authority anchor missing or ambiguous');
      }
      return `${source}export { intersectSessionPermissionModes };\n`;
    }
    case CANDIDATE_2026_11_1.files[3][0]: {
      const imported = replaceOnce(source,
        'import { n as prepareReplyToolAuthority } from "./reply-tool-authority-BJE0SGT_.mjs";\n',
        'import { n as prepareReplyToolAuthority } from "./reply-tool-authority-BJE0SGT_.mjs";\n'
          + 'import { withPluginEffectContext } from "./plugin-effect-context.mjs";\n');
      return replaceOnce(imported, '\t\t}, runPrepared);',
        '\t\t}, () => withPluginEffectContext({\n'
          + '\t\t\trunId,\n'
          + '\t\t\tsessionId,\n'
          + '\t\t\tsessionKey,\n'
          + '\t\t\tagentId,\n'
          + '\t\t\tconfig: attempt.config,\n'
          + '\t\t\tenv: { ...process.env },\n'
          + '\t\t\tpermissionMode: attempt.permissionMode,\n'
          + '\t\t\tassertCurrent: assertActive\n'
          + '\t\t}, runPrepared));');
    }
    default:
      throw new Error('Unreviewed OpenClaw 2026.11.1 agent-run authority target');
  }
}

function prepareAgentRunAuthorityPatch2026111(root) {
  const packageInfo = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (packageInfo.version !== '2026.11.1') {
    throw new Error('Only qualified OpenClaw 2026.11.1 agent-run authority is supported');
  }
  const dist = path.join(root, 'dist');
  for (const [name, expected] of CANDIDATE_2026_11_1.support) {
    requireHash(fs.readFileSync(path.join(dist, name)), expected, name);
  }
  const outputs = [];
  for (const [name, before, after] of CANDIDATE_2026_11_1.files) {
    const file = path.join(dist, name);
    let content;
    if (before === null) {
      if (fs.existsSync(file)) throw new Error('OpenClaw 2026.11.1 authority bridge already exists');
      content = fs.readFileSync(path.join(__dirname, 'plugin-effect-context.mjs'), 'utf8');
      content = replaceOnce(content, './session-utils-store-worker-DXU9dAPH.mjs',
        './session-utils-store-worker-CcMIlwyn.mjs');
      content = replaceOnce(content, './gateway-caller-context-B7uUpcbg.mjs',
        './gateway-caller-context-C_CpiC_T.mjs');
      content = content.replace(/\r?\n/g, '\r\n');
    } else {
      const bytes = fs.readFileSync(file);
      requireHash(bytes, before, name);
      content = patchAuthoritySource2026111(name, bytes.toString('utf8'));
    }
    requireHash(content, after, `patched ${name}`);
    outputs.push([file, content]);
  }
  return outputs;
}

module.exports = {
  REVIEWED_PATCH_SHA256,
  FILES,
  SUPPORT,
  CANDIDATE_2026_11_1,
  patchAuthoritySource,
  prepareAgentRunAuthorityPatch,
  patchAuthoritySource2026111,
  prepareAgentRunAuthorityPatch2026111,
};
