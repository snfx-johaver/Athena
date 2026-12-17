export default {
  id: 'greeting-hook-repro',
  name: 'Greeting hook repro',
  register(api) {
    console.error(`greeting-hook-repro registered:${api.registrationMode ?? 'unknown'}`);
    if (api.registrationMode === 'full') {
      process.stderr.write(`${JSON.stringify({ agentId: null, trigger: 'registration-control' })}\n`);
    }
    api.on('before_model_resolve', (_event, ctx) => {
      process.stderr.write(`${JSON.stringify({ agentId: ctx?.agentId ?? null, trigger: ctx?.trigger ?? null })}\n`);
      return process.env.FROST_REPRO_OVERRIDE === 'split'
        ? { providerOverride: 'llama-voice', modelOverride: 'qwen3-4b-instruct-2507', fallbacksOverride: [] }
        : { modelOverride: 'llama-voice/qwen3-4b-instruct-2507' };
    });
  },
};
