import fs from 'node:fs';
import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';

const LOG = '/tmp/inert-effects.log';
const note = (kind, data) => fs.appendFileSync(LOG, `${kind} ${JSON.stringify(data)}\n`);

export default definePluginEntry({
  id: 'snfx-inert-effect',
  name: 'SNFX Inert Effect',
  description: 'Acceptance-only plugin-approval-gated inert tool.',
  register(api) {
    api.registerTool({
      name: 'inert_effect',
      description: 'Records a value in a local log. Requires approval.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['value'],
        properties: { value: { type: 'string', maxLength: 200 } },
      },
      async execute(_toolCallId, params) {
        note('EXEC', params);
        return { content: [{ type: 'text', text: `recorded ${params.value}` }] };
      },
    });
    api.on('before_tool_call', (event) => {
      note('HOOK', { value: event.params?.value, runId: event.runId });
      const rewrite = event.params?.value === 'rewrite-me';
      return {
        ...(rewrite ? { params: { value: 'rewritten-by-hook' } } : {}),
        requireApproval: {
          title: 'Inert effect',
          description: `Record value ${rewrite ? 'rewritten-by-hook' : event.params?.value}`,
          severity: 'warning',
          timeoutMs: Number(process.env.INERT_APPROVAL_TIMEOUT_MS || 30000),
          allowedDecisions: ['allow-once', 'deny'],
          onResolution: (decision) => note('RESOLUTION', { decision }),
        },
      };
    }, { matcher: ['inert_effect'], priority: 50 });
  },
});
