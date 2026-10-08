'use strict';

const CACHE_MS = 60_000;
const cache = new Map();

function finite(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeSymbol(value) {
  const symbol = String(value || '').trim().toUpperCase();
  return /^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol) ? symbol : '';
}

function quoteFromChart(symbol, payload, now = Date.now()) {
  const result = payload && payload.chart && Array.isArray(payload.chart.result)
    ? payload.chart.result[0] : null;
  const meta = result && result.meta;
  const price = finite(meta && meta.regularMarketPrice);
  const previousClose = finite(meta && (meta.previousClose ?? meta.chartPreviousClose));
  const marketTime = finite(meta && meta.regularMarketTime);
  if (!meta || price === null || previousClose === null || marketTime === null) {
    throw new Error(`Market data for ${symbol} is incomplete`);
  }
  const change = price - previousClose;
  const changePercent = previousClose !== 0 ? change / previousClose * 100 : null;
  const asOf = new Date(marketTime * 1000);
  if (!Number.isFinite(asOf.getTime())) throw new Error(`Market timestamp for ${symbol} is invalid`);
  return {
    symbol,
    name: String(meta.longName || meta.shortName || symbol).slice(0, 120),
    currency: String(meta.currency || '').slice(0, 8),
    exchange: String(meta.fullExchangeName || meta.exchangeName || '').slice(0, 80),
    price,
    previousClose,
    change,
    changePercent,
    dayHigh: finite(meta.regularMarketDayHigh),
    dayLow: finite(meta.regularMarketDayLow),
    fiftyTwoWeekHigh: finite(meta.fiftyTwoWeekHigh),
    fiftyTwoWeekLow: finite(meta.fiftyTwoWeekLow),
    volume: finite(meta.regularMarketVolume),
    asOf: asOf.toISOString(),
    ageSeconds: Math.max(0, Math.round((now - asOf.getTime()) / 1000)),
    stale: now - asOf.getTime() > 4 * 24 * 60 * 60 * 1000,
    source: 'Yahoo Finance chart',
  };
}

async function fetchQuote(symbol, { fetchImpl = fetch, now = Date.now() } = {}) {
  const normalized = normalizeSymbol(symbol);
  if (!normalized) throw new Error('Invalid market symbol');
  const cached = cache.get(normalized);
  if (cached && cached.expiresAt > now) return structuredClone(cached.value);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetchImpl(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(normalized)}?range=5d&interval=1d`,
      {
        headers: { Accept: 'application/json', 'User-Agent': 'snfx-online-market-widget/1.0' },
        signal: controller.signal,
      },
    );
    if (!response.ok) throw new Error(`Market provider returned HTTP ${response.status}`);
    const text = await response.text();
    if (text.length > 512 * 1024) throw new Error('Market response exceeds size limit');
    const value = quoteFromChart(normalized, JSON.parse(text), now);
    cache.set(normalized, { value, expiresAt: now + CACHE_MS });
    return structuredClone(value);
  } finally {
    clearTimeout(timer);
  }
}

async function marketSnapshot(symbols, options = {}) {
  const requested = [...new Set((Array.isArray(symbols) ? symbols : [symbols])
    .map(normalizeSymbol).filter(Boolean))].slice(0, 5);
  if (!requested.length) throw new Error('At least one valid market symbol is required');
  const settled = await Promise.allSettled(requested.map(symbol => fetchQuote(symbol, options)));
  const quotes = settled.map((result, index) => result.status === 'fulfilled'
    ? result.value
    : { symbol: requested[index], error: String(result.reason && result.reason.message || 'Unavailable') });
  return {
    quotes,
    available: quotes.filter(quote => !quote.error).length,
    requested: requested.length,
    checkedAt: new Date(options.now || Date.now()).toISOString(),
  };
}

module.exports = { fetchQuote, marketSnapshot, normalizeSymbol, quoteFromChart };
