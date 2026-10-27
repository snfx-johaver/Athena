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

module.exports = { REVIEWED_PATCH_SHA256, FILES, SUPPORT, patchAuthoritySource, prepareAgentRunAuthorityPatch };
