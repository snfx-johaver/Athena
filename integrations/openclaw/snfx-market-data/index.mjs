import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

const CACHE_MS = 60_000;
const cache = new Map();
const finite = value => Number.isFinite(Number(value)) ? Number(value) : null;
const normalizeSymbol = value => {
  const symbol = String(value || "").trim().toUpperCase();
  return /^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol) ? symbol : "";
};

async function loadQuote(symbol) {
  const normalized = normalizeSymbol(symbol);
  if (!normalized) throw new Error("Invalid market symbol.");
  const now = Date.now();
  const cached = cache.get(normalized);
  if (cached?.expiresAt > now) return cached.value;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(normalized)}?range=5d&interval=1d`,
      {
        headers: { accept: "application/json", "user-agent": "snfx-openclaw-market-data/1.0" },
        signal: controller.signal,
      },
    );
    if (!response.ok) throw new Error(`Market provider returned HTTP ${response.status}.`);
    const text = await response.text();
    if (text.length > 512 * 1024) throw new Error("Market response exceeds size limit.");
    const payload = JSON.parse(text);
    const meta = payload?.chart?.result?.[0]?.meta;
    const price = finite(meta?.regularMarketPrice);
    const previousClose = finite(meta?.previousClose ?? meta?.chartPreviousClose);
    const marketTime = finite(meta?.regularMarketTime);
    if (!meta || price === null || previousClose === null || marketTime === null) {
      throw new Error(`Market data for ${normalized} is incomplete.`);
    }
    const change = price - previousClose;
    const value = {
      symbol: normalized,
      name: String(meta.longName || meta.shortName || normalized).slice(0, 120),
      currency: String(meta.currency || "").slice(0, 8),
      exchange: String(meta.fullExchangeName || meta.exchangeName || "").slice(0, 80),
      price,
      previousClose,
      change,
      changePercent: previousClose === 0 ? null : change / previousClose * 100,
      dayLow: finite(meta.regularMarketDayLow),
      dayHigh: finite(meta.regularMarketDayHigh),
      fiftyTwoWeekLow: finite(meta.fiftyTwoWeekLow),
      fiftyTwoWeekHigh: finite(meta.fiftyTwoWeekHigh),
      volume: finite(meta.regularMarketVolume),
      asOf: new Date(marketTime * 1000).toISOString(),
      source: "Yahoo Finance chart",
    };
    cache.set(normalized, { value, expiresAt: now + CACHE_MS });
    return value;
  } finally {
    clearTimeout(timer);
  }
}

export default definePluginEntry({
  id: "snfx-market-data",
  name: "Athena Market Data",
  description: "Read-only bounded stock quotes for AUREUS.",
  register(api) {
    api.registerTool({
      name: "stock_quote",
      description: "Get a current read-only market quote for a stock symbol such as MSFT. This tool cannot trade.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          symbol: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9.-]{0,9}$" },
        },
        required: ["symbol"],
      },
      async execute(_id, params) {
        const quote = await loadQuote(params?.symbol);
        return { content: [{ type: "text", text: JSON.stringify(quote) }] };
      },
    });
  },
});

export { loadQuote, normalizeSymbol };
