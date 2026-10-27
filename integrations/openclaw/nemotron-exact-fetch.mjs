export function withNemotronExactBudget(model, completionFetch, tokenizerFetch = completionFetch) {
  if (model.api !== 'openai-completions' || model.provider !== 'vllm' || model.id !== 'nemotron') return completionFetch;
  const reject = (message, code = 'exact_tokenization_failed') => Response.json({
    error: { message, type: 'invalid_request_error', code },
  }, { status: 400 });
  return async (input, init) => {
    const request = new Request(input instanceof Request ? input.clone() : input, init);
    const endpoint = new URL(request.url);
    const configured = new URL(model.baseUrl);
    if (endpoint.origin !== configured.origin
        || endpoint.pathname !== `${configured.pathname.replace(/\/$/, '')}/chat/completions`) {
      return reject('Exact Nemotron budgeting requires the configured chat completions endpoint.');
    }
    request.signal.throwIfAborted();
    const payload = JSON.parse(await request.clone().text());
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)
        || payload.model !== model.id || !Array.isArray(payload.messages)) {
      return reject('Exact Nemotron budgeting requires a complete chat request.');
    }
    const output = payload.max_completion_tokens ?? payload.max_tokens;
    if (!Number.isSafeInteger(output) || output < 1 || !Number.isSafeInteger(model.maxTokens)
        || model.maxTokens < output || !Number.isSafeInteger(model.contextWindow) || model.contextWindow < 1) {
      return reject('Exact Nemotron budgeting requires a positive integer budget within the configured model limit.');
    }
    if (payload.truncate_prompt_tokens != null
        || payload.tool_choice === 'none' && Array.isArray(payload.tools) && payload.tools.length) {
      return reject('Exact Nemotron budgeting does not permit prompt truncation or ambiguous tool omission.');
    }
    const headers = new Headers(request.headers);
    headers.delete('content-length');
    headers.set('content-type', 'application/json');
    headers.set('accept', 'application/json');
    const tokenizationStarted = performance.now();
    const measuredResponse = await tokenizerFetch(new URL('/tokenize', endpoint), {
      method: 'POST', headers,
      body: JSON.stringify({ ...payload,
        stream: false,
        add_generation_prompt: payload.add_generation_prompt ?? true,
        continue_final_message: payload.continue_final_message ?? false,
        add_special_tokens: payload.add_special_tokens ?? false }),
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(30000)]),
    });
    if (!measuredResponse.ok) {
      await measuredResponse.body?.cancel();
      return reject(`Exact Nemotron tokenizer returned HTTP ${measuredResponse.status}; no completion was sent.`);
    }
    const measured = await measuredResponse.json();
    request.signal.throwIfAborted();
    if (!measured || !Number.isSafeInteger(measured.count) || measured.count < 0
        || !Number.isSafeInteger(measured.max_model_len) || measured.max_model_len < 1
        || !Array.isArray(measured.tokens) || measured.tokens.length !== measured.count
        || !measured.tokens.every(token => Number.isSafeInteger(token) && token >= 0)) {
      return reject('Exact Nemotron tokenizer returned invalid count/token/context evidence; no completion was sent.');
    }
    const context = Math.min(model.contextWindow, measured.max_model_len);
    console.info('[native-budget]', JSON.stringify({
      provider: model.provider, model: model.id, inputTokens: measured.count,
      reservedOutputTokens: output, contextTokens: context,
      tokenizerMs: Math.round(performance.now() - tokenizationStarted),
      status: measured.count + output > context ? 'overflow' : 'fits',
    }));
    if (measured.count + output > context) {
      return reject(`This model's maximum context length is ${context} tokens. However, your messages resulted in ${measured.count + output} tokens (exact input ${measured.count} plus reserved output ${output}).`,
        'context_length_exceeded');
    }
    request.signal.throwIfAborted();
    return completionFetch(input, init);
  };
}
