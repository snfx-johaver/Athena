import { normalizeTranscript } from "./transcript-normalization.cjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createWeatherFastPath, createWeatherSourceCache, weatherLanguage } = require("../../../lib/weather");

const phrases = new Map([
  ["hoe laat is het", ["nl", "time"]],
  ["wat is de tijd", ["nl", "time"]],
  ["welke datum is het vandaag", ["nl", "date"]],
  ["wat is de datum vandaag", ["nl", "date"]],
  ["hoe laat is het en welke datum is het vandaag", ["nl", "clock"]],
  ["what time is it", ["en", "time"]],
  ["what is the time", ["en", "time"]],
  ["what is the date today", ["en", "date"]],
  ["what time and date is it", ["en", "clock"]],
  ["hoe is het weer", ["nl", "weather"]],
  ["wat is het weer nu", ["nl", "weather"]],
  ["wat voor weer is het", ["nl", "weather"]],
  ["what is the weather", ["en", "weather"]],
  ["what is the weather now", ["en", "weather"]],
  ["how is the weather", ["en", "weather"]],
]);
const conditions = {
  "clear-night": ["helder", "clear"],
  cloudy: ["bewolkt", "cloudy"],
  fog: ["mistig", "foggy"],
  hail: ["hagelachtig", "hailing"],
  lightning: ["onweer", "thundery"],
  "lightning-rainy": ["onweer met regen", "thundery with rain"],
  partlycloudy: ["gedeeltelijk bewolkt", "partly cloudy"],
  pouring: ["zware regen", "raining heavily"],
  rainy: ["regenachtig", "rainy"],
  snowy: ["sneeuwachtig", "snowy"],
  "snowy-rainy": ["natte sneeuw", "sleeting"],
  sunny: ["zonnig", "sunny"],
  windy: ["winderig", "windy"],
  "windy-variant": ["winderig en bewolkt", "windy and cloudy"],
};
class SourceVerificationError extends Error {}

function clockReply(language, kind, instant, timeZone) {
  if (!Number.isFinite(instant?.getTime()) || typeof timeZone !== "string" || !timeZone) {
    throw new SourceVerificationError("Frost ingress clock requires a verified instant and configured timezone");
  }
  const locale = language === "nl" ? "nl-NL" : "en-GB";
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: "2-digit",
    minute: "2-digit", hourCycle: "h23" }).format(instant);
  const date = new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "full" }).format(instant);
  if (kind === "time") return language === "nl" ? `Het is ${time}.` : `It is ${time}.`;
  if (kind === "date") return language === "nl" ? `Vandaag is het ${date}.` : `Today is ${date}.`;
  return language === "nl" ? `Het is ${time} op ${date}.` : `It is ${time} on ${date}.`;
}

async function readWeather(config, entityId, fetchImpl, instant, signal) {
  const source = config.mcp?.servers?.haassist;
  const authorizationKeys = Object.keys(source?.headers || {});
  if (!/^weather\.[a-z0-9_]+$/.test(entityId || "") || !source || source.enabled === false
      || source.transport !== "streamable-http" || source.sslVerify !== true
      || source.command !== undefined || source.oauth !== undefined
      || source.auth !== undefined && source.auth !== "none"
      || authorizationKeys.length !== 1 || authorizationKeys[0].toLowerCase() !== "authorization") {
    throw new SourceVerificationError("Frost ingress weather requires one configured HA entity and fixed HA authorization");
  }
  const authorization = source.headers[authorizationKeys[0]];
  let origin;
  try {
    origin = new URL(source.url);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new SourceVerificationError("Frost ingress HA origin is invalid");
  }
  if (!["http:", "https:"].includes(origin.protocol) || origin.username || origin.password
      || origin.pathname !== "/api/mcp/assist" || origin.search || origin.hash
      || typeof authorization !== "string" || !/^Bearer [^\s]+$/.test(authorization)) {
    throw new SourceVerificationError("Frost ingress weather source is not the fixed HA Assist origin");
  }
  let state;
  try {
    const response = await fetchImpl(new URL(`/api/states/${entityId}`, origin), {
      headers: { authorization }, redirect: "error", cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(1200)]),
    });
    if (!response.ok) throw new SourceVerificationError(`Frost ingress HA state read failed (${response.status})`);
    state = await response.json();
  } catch (error) {
    if (error instanceof TypeError || error instanceof SyntaxError
        || error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new SourceVerificationError("Frost ingress HA read did not return verifiable JSON");
    }
    throw error;
  }
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new SourceVerificationError("Frost ingress HA state is invalid");
  }
  const temperature = state.attributes?.temperature;
  const unit = state.attributes?.temperature_unit;
  if (state.entity_id !== entityId || !Object.hasOwn(conditions, state.state)
      || typeof temperature !== "number" || !Number.isFinite(temperature)
      || !["\u00b0C", "\u00b0F"].includes(unit)
      || !Number.isFinite(Date.parse(state.last_updated))
      || Date.parse(state.last_updated) > instant.getTime() + 30000) {
    throw new SourceVerificationError("Frost ingress HA weather entity returned unverifiable values");
  }
  return { condition: state.state, temperature, unit };
}

function weatherReply(state, language, stale) {
  const index = language === "nl" ? 0 : 1;
  const degrees = new Intl.NumberFormat(language === "nl" ? "nl-NL" : "en-GB",
    { maximumFractionDigits: 1 }).format(state.temperature);
  const scale = state.unit === "\u00b0C" ? "Celsius" : "Fahrenheit";
  const cached = stale ? (language === "nl" ? " (uit cache)" : " (cached)") : "";
  return language === "nl"
    ? `Het is ${conditions[state.condition][index]} en ${degrees} graden ${scale}${cached}.`
    : `It is ${conditions[state.condition][index]} and ${degrees} degrees ${scale}${cached}.`;
}

function weatherSourceKey(config) {
  const settings = config.plugins?.entries?.["snfx-board-publisher"];
  return JSON.stringify([settings?.enabled === true, settings?.config?.ingressReplies === true,
    settings?.config?.weatherEntity, config.mcp?.servers?.haassist]);
}

export function registerIngressReplies(api, { now = () => new Date(), cacheNow = Date.now,
  fetchImpl = globalThis.fetch, loadForecast } = {}) {
  if (api.pluginConfig?.ingressReplies !== true) return;
  if (api.config?.plugins?.entries?.["snfx-board-publisher"]?.hooks?.allowConversationAccess !== true) {
    throw new Error("Frost ingress replies require native conversation hook access");
  }
  const forecastReply = createWeatherFastPath({
    loadForecast: signal => {
      if (typeof loadForecast !== "function") throw new Error("Weather forecast source unavailable");
      return loadForecast(signal);
    },
    now, timeoutMs: 2000,
    logger: { warn: () => api.logger.error("Frost ingress forecast unavailable") },
  });
  const currentWeather = createWeatherSourceCache({
    sourceKey: () => weatherSourceKey(api.runtime.config.current()),
    load: async (signal, expectedKey) => {
      const config = api.runtime.config.current();
      if (weatherSourceKey(config) !== expectedKey) throw new Error("Weather source changed");
      const settings = config.plugins?.entries?.["snfx-board-publisher"];
      if (settings?.enabled !== true || settings.config?.ingressReplies !== true) return { disabled: true };
      const instant = now();
      if (!Number.isFinite(instant?.getTime())) throw new SourceVerificationError("Frost ingress clock is invalid");
      return readWeather(config, settings.config.weatherEntity, fetchImpl, instant, signal);
    },
    now: cacheNow,
    logger: { warn: () => api.logger.error("Frost ingress weather source unavailable") },
  });
  api.on("before_agent_reply", async (event, context) => {
    if (context?.agentId !== "frost-mind" || context.trigger !== "user"
        || !context.runId || !context.sessionId || !context.sessionKey
        || context.inputProvenance && context.inputProvenance.kind !== "external_user") return;
    const config = api.runtime.config.current();
    const settings = config.plugins?.entries?.["snfx-board-publisher"];
    if (settings?.enabled !== true || settings.config?.ingressReplies !== true) return;
    const phrase = typeof event.cleanedBody === "string"
      ? event.cleanedBody.split(/\n\nWorking context captured at send time\./, 1)[0].trim().toLowerCase()
        .replace(/[.!?]+$/, "").replace(/(?:\s+[a-z]{1,8}-\d+)+\s*$/, "").replace(/[.!?]+$/, "").trim() : "";
    const normalized = normalizeTranscript(phrase).replace(/[’]/g, "'").replace(/\bwhat's\b/g, "what is").replace(/\s+/g, " ")
      .replace(/[.!?]+$/, "").trim();
    const normalizedSelection = phrases.get(normalized);
    const selected = phrases.get(phrase) || (normalizedSelection?.[0] === "en"
      && normalizedSelection[1] !== "weather" ? normalizedSelection : undefined);
    if (!selected) {
      if (weatherLanguage(phrase) !== "en") return;
      const answer = await forecastReply(phrase);
      return { handled: true, reply: { text: answer.text } };
    }
    const [language, kind] = selected;
    try {
      const instant = now();
      if (!Number.isFinite(instant?.getTime())) throw new SourceVerificationError("Frost ingress clock is invalid");
      let text;
      if (kind === "weather") {
        const state = currentWeather.read();
        if (!state || state.disabled) throw new SourceVerificationError("Frost ingress weather is unavailable");
        text = weatherReply(state, language, state.stale);
      } else {
        text = clockReply(language, kind, instant, config.agents?.defaults?.userTimezone);
      }
      return { handled: true, reply: { text } };
    } catch (error) {
      if (!(error instanceof SourceVerificationError) && !(error instanceof RangeError)) throw error;
      api.logger.error(`Frost ingress source verification failed (${kind}); no factual template emitted`);
      return { handled: true, reply: { text: language === "nl"
        ? "Ik kan de actuele gegevens niet controleren."
        : "I cannot verify the current information.", isError: true } };
    }
  });
  return () => currentWeather.close();
}
