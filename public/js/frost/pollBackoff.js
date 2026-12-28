const MAX_BACKOFF_MS = 15 * 60 * 1000;
const FALLBACK_BACKOFF_MS = 60 * 1000;

export function createPollBackoff() {
  let retryAt = 0;
  return {
    observe(response) {
      if (response.status !== 429) return;
      const now = Date.now();
      const value = response.headers?.get('Retry-After')?.trim() || '';
      const delay = /^\d+$/.test(value) ? Math.min(MAX_BACKOFF_MS, Number(value) * 1000)
        : value ? Date.parse(value) - now : NaN;
      const bounded = Number.isFinite(delay) ? Math.min(MAX_BACKOFF_MS, Math.max(1000, delay)) : FALLBACK_BACKOFF_MS;
      retryAt = Math.max(retryAt, now + bounded);
    },
    remaining() { return Math.max(0, retryAt - Date.now()); },
  };
}
