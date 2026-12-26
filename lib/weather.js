'use strict';

const { simpleCommandKind } = require('../public/js/frost/persona');
const { fromWallTime } = require('../public/utils/siteTime');
const { normalizeTranscript } = require('../integrations/openclaw/snfx-board-publisher/transcript-normalization.cjs');

const DEFAULT_WEATHER = Object.freeze({
  enabled: false,
  location: '',
  latitude: null,
  longitude: null,
  timezone: 'Etc/UTC',
  refreshMinutes: 30,
});

function finiteNumber(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const parsed = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function resolveWeatherConfig(integrations) {
  const source = integrations && typeof integrations === 'object' ? integrations : {};
  const latitude = finiteNumber(source.weatherLatitude);
  const longitude = finiteNumber(source.weatherLongitude);
  const refreshMinutes = finiteNumber(source.weatherRefreshMinutes);
  const location = String(source.weatherLocation || '').trim();
  const timezone = String(source.weatherTimezone || '').trim();
  return {
    enabled: source.weatherEnabled === undefined
      ? DEFAULT_WEATHER.enabled
      : source.weatherEnabled === true,
    location: location || DEFAULT_WEATHER.location,
    latitude: latitude !== null && latitude >= -90 && latitude <= 90
      ? latitude
      : DEFAULT_WEATHER.latitude,
    longitude: longitude !== null && longitude >= -180 && longitude <= 180
      ? longitude
      : DEFAULT_WEATHER.longitude,
    timezone: /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/.test(timezone)
      ? timezone
      : DEFAULT_WEATHER.timezone,
    refreshMinutes: refreshMinutes !== null && refreshMinutes >= 5 && refreshMinutes <= 180
      ? Math.round(refreshMinutes)
      : DEFAULT_WEATHER.refreshMinutes,
  };
}

function applyWeatherUpdate(current, body) {
  const next = { ...(current || {}) };
  const source = body && typeof body === 'object' ? body : {};
  if ('weatherEnabled' in source) next.weatherEnabled = source.weatherEnabled === true;
  if ('weatherLocation' in source) {
    const location = String(source.weatherLocation || '').trim();
    if ((!location && next.weatherEnabled === true) || location.length > 80) {
      throw new RangeError('Weather location must contain 1–80 characters');
    }
    next.weatherLocation = location;
  }
  if ('weatherLatitude' in source) {
    const latitude = finiteNumber(source.weatherLatitude);
    if ((latitude === null && (next.weatherEnabled === true || String(source.weatherLatitude ?? '').trim() !== ''))
      || (latitude !== null && (latitude < -90 || latitude > 90))) {
      throw new RangeError('Weather latitude must be between -90 and 90');
    }
    next.weatherLatitude = latitude === null ? '' : String(latitude);
  }
  if ('weatherLongitude' in source) {
    const longitude = finiteNumber(source.weatherLongitude);
    if ((longitude === null && (next.weatherEnabled === true || String(source.weatherLongitude ?? '').trim() !== ''))
      || (longitude !== null && (longitude < -180 || longitude > 180))) {
      throw new RangeError('Weather longitude must be between -180 and 180');
    }
    next.weatherLongitude = longitude === null ? '' : String(longitude);
  }
  if ('weatherTimezone' in source) {
    const timezone = String(source.weatherTimezone || '').trim();
    if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/.test(timezone)) {
      throw new RangeError('Weather timezone must be an IANA name such as Europe/Amsterdam');
    }
    next.weatherTimezone = timezone;
  }
  if ('weatherRefreshMinutes' in source) {
    const refreshMinutes = finiteNumber(source.weatherRefreshMinutes);
    if (refreshMinutes === null || refreshMinutes < 5 || refreshMinutes > 180) {
      throw new RangeError('Weather refresh must be between 5 and 180 minutes');
    }
    next.weatherRefreshMinutes = String(Math.round(refreshMinutes));
  }
  if (next.weatherEnabled === true) buildForecastUrl(resolveWeatherConfig(next));
  return next;
}

function buildForecastUrl(config) {
  if (!config.location || !Number.isFinite(config.latitude) || !Number.isFinite(config.longitude)) {
    throw new RangeError('Configure a weather location, latitude and longitude before enabling forecasts');
  }
  const query = new URLSearchParams({
    latitude: String(config.latitude),
    longitude: String(config.longitude),
    current: [
      'temperature_2m',
      'relative_humidity_2m',
      'apparent_temperature',
      'is_day',
      'weather_code',
      'wind_speed_10m',
    ].join(','),
    daily: [
      'weather_code',
      'temperature_2m_max',
      'temperature_2m_min',
      'precipitation_probability_max',
      'sunrise',
      'sunset',
    ].join(','),
    hourly: ['temperature_2m', 'weather_code', 'precipitation_probability', 'is_day'].join(','),
    timezone: config.timezone,
    forecast_days: '5',
  });
  return `https://api.open-meteo.com/v1/forecast?${query.toString()}`;
}

function weatherCodeInfo(code, isDay) {
  const value = Number(code);
  if (value === 0) return { icon: isDay === false ? '🌙' : '☀️', label: 'Clear' };
  if (value === 1) return { icon: isDay === false ? '🌙' : '🌤️', label: 'Mostly clear' };
  if (value === 2) return { icon: '⛅', label: 'Partly cloudy' };
  if (value === 3) return { icon: '☁️', label: 'Overcast' };
  if (value === 45 || value === 48) return { icon: '🌫️', label: 'Fog' };
  if (value >= 51 && value <= 57) return { icon: '🌦️', label: 'Drizzle' };
  if (value >= 61 && value <= 67) return { icon: '🌧️', label: 'Rain' };
  if (value >= 71 && value <= 77) return { icon: '🌨️', label: 'Snow' };
  if (value >= 80 && value <= 82) return { icon: '🌦️', label: 'Showers' };
  if (value === 85 || value === 86) return { icon: '🌨️', label: 'Snow showers' };
  if (value >= 95 && value <= 99) return { icon: '⛈️', label: 'Thunderstorm' };
  return { icon: '◌', label: 'Unknown' };
}

function requiredNumber(value, field) {
  const number = finiteNumber(value);
  if (number === null) throw new TypeError(`Weather response is missing ${field}`);
  return number;
}

function normalizeForecastPayload(payload, config, fetchedAt, { includeCurrentHour = false } = {}) {
  const current = payload && payload.current;
  const daily = payload && payload.daily;
  if (!current || !daily || !Array.isArray(daily.time) || daily.time.length < 5) {
    throw new TypeError('Weather response is missing current or five-day forecast data');
  }
  const condition = weatherCodeInfo(current.weather_code, Number(current.is_day) === 1);
  const days = daily.time.slice(0, 5).map((date, index) => {
    const dayCondition = weatherCodeInfo(daily.weather_code && daily.weather_code[index], true);
    return {
      date: String(date),
      icon: dayCondition.icon,
      condition: dayCondition.label,
      maxC: Math.round(requiredNumber(daily.temperature_2m_max && daily.temperature_2m_max[index], 'daily maximum temperature')),
      minC: Math.round(requiredNumber(daily.temperature_2m_min && daily.temperature_2m_min[index], 'daily minimum temperature')),
      precipitationPercent: Math.round(requiredNumber(
        daily.precipitation_probability_max && daily.precipitation_probability_max[index],
        'daily precipitation probability',
      )),
      sunrise: wallTimeInstant(daily.sunrise?.[index], config.timezone),
      sunset: wallTimeInstant(daily.sunset?.[index], config.timezone),
    };
  });
  const hourly = payload.hourly;
  const localTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
  const upcoming = hourly && Array.isArray(hourly.time) && localTime.test(current.time)
    ? hourly.time.map((time, index) => ({ time, index }))
      .filter(({ time }) => typeof time === 'string' && localTime.test(time)
        && (time > current.time || includeCurrentHour && time.slice(0, 13) === current.time.slice(0, 13))).slice(0, 5)
    : [];
  const completeHourly = upcoming.length === 5 && upcoming.every(({ index }) =>
    ['temperature_2m', 'weather_code', 'precipitation_probability', 'is_day'].every(field =>
      Array.isArray(hourly[field]) && typeof hourly[field][index] === 'number' && Number.isFinite(hourly[field][index]))
    && hourly.precipitation_probability[index] >= 0 && hourly.precipitation_probability[index] <= 100
    && [0, 1].includes(hourly.is_day[index]));
  const hours = completeHourly ? upcoming.map(({ time, index }) => {
    const hourCondition = weatherCodeInfo(hourly.weather_code[index], hourly.is_day[index] === 1);
    return {
      time,
      icon: hourCondition.icon,
      condition: hourCondition.label,
      temperatureC: Math.round(hourly.temperature_2m[index]),
      precipitationPercent: Math.round(hourly.precipitation_probability[index]),
    };
  }) : [];
  const eveningHours = hourly && Array.isArray(hourly.time) ? hourly.time.flatMap((time, index) => {
    if (typeof time !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:18|19|20|21|22|23):00$/.test(time)
        || !['temperature_2m', 'precipitation_probability'].every(field =>
          Array.isArray(hourly[field]) && typeof hourly[field][index] === 'number'
          && Number.isFinite(hourly[field][index]))
        || hourly.precipitation_probability[index] < 0 || hourly.precipitation_probability[index] > 100) return [];
    return [{ time, temperatureC: Math.round(hourly.temperature_2m[index]),
      precipitationPercent: Math.round(hourly.precipitation_probability[index]) }];
  }) : [];
  return {
    enabled: true,
    location: config.location,
    latitude: config.latitude,
    longitude: config.longitude,
    timezone: config.timezone,
    refreshMinutes: config.refreshMinutes,
    fetchedAt: new Date(fetchedAt || Date.now()).toISOString(),
    current: {
      icon: condition.icon,
      condition: condition.label,
      temperatureC: Math.round(requiredNumber(current.temperature_2m, 'current temperature')),
      apparentC: Math.round(requiredNumber(current.apparent_temperature, 'apparent temperature')),
      humidityPercent: Math.round(requiredNumber(current.relative_humidity_2m, 'relative humidity')),
      windKmh: Math.round(requiredNumber(current.wind_speed_10m, 'wind speed')),
    },
    days,
    hours,
    eveningHours,
    hourlyError: completeHourly ? null : 'Hourly forecast unavailable',
  };
}

function wallTimeInstant(value, timezone) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)$/.exec(value);
  if (!match) return null;
  try {
    return fromWallTime(match[1], match[2], timezone).toISOString();
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function weatherCacheKey(config) {
  return [
    config.latitude,
    config.longitude,
    config.timezone,
    config.location,
    config.refreshMinutes,
  ].join('|');
}

function weatherLanguage(query) {
  if (typeof query !== 'string') return null;
  const framed = query.trim().replace(/[’]/g, "'").replace(/\s+/g, ' ')
    .replace(/^(?:(?:hey|hi|hello|okay|ok|well|um|uh|erm)[\s,.:;!?—–-]+)*frost[\s,.:;!?—–-]+/i, '')
    .replace(/^(?:(?:hey|hi|hello|well|um|uh|erm)[\s,.:;!?—–-]+)+/i, '')
    .replace(/^(?:please[, ]+|(?:can|could|would) you (?:please )?(?:tell me|check)(?: about)?[, ]+)+/i, '')
    .replace(/[, ]+please(?=[?.!]*$)/i, '').trim();
  const text = normalizeTranscript(framed, { removeFillers: true });
  if (/[.!?;]\s*[^.!?;\s]/.test(text)) return null;
  if (simpleCommandKind(text) === 'weather') return /\bweer\b/i.test(text) ? 'nl' : 'en';
  const nl = /^(?:wat voor weer (?:is|wordt) het(?: buiten)?|hoe (?:is|wordt) het buiten|hoe (?:is|wordt) het weer(?: buiten)?|wat wordt het weer(?: buiten)?|wat is (?:het weer|de weersverwachting|de temperatuur|de wind(?:kracht)?)(?: buiten)?|(?:gaat|zal) het (?:vandaag |morgen |nu )?(?:regenen|waaien)|(?:regent|waait) het(?: buiten)?|hoe hard waait het(?: buiten)?|(?:is|wordt) het (?:vandaag |morgen |nu )?(?:(?:koud|warm) buiten|regenachtig(?: buiten)?)|hoeveel graden (?:is|wordt) het(?: buiten)?|(?:het weer|de weersverwachting|regen|wind)(?: buiten)?)(?: vandaag| morgen| nu)?[?.!]*$/i;
  if (nl.test(text)) return 'nl';
  const clauses = text.split(/[.!?;]+/).filter(clause =>
    /\b(?:weather|forecast|temperature|rain|raining|rainy|wind|windy|umbrella|wet|sunny|snow|snowing|cold|warm|hot)\b/i.test(clause));
  if (clauses.length > 1) return null;
  const english = text.toLowerCase().replace(/[.,:;!?—–-]+/g, ' ')
    .replace(/\b(what|how)'s\b/g, '$1 is')
    .replace(/\b(today|tomorrow)'s\b/g, '$1');
  if (/\b(?:indoor|indoors|inside|office|room|bedroom|kitchen|house|apartment)\b/.test(english)
      || /\b(?:and|or|then|also)\b/.test(english)) return null;
  if (!/^[a-z\s]+$/.test(english)) return null;
  const words = english.trim().split(/\s+/);
  const allowed = new Set(('what how is the weather forecast for temperature wind will be like outside '
    + 'does it rain raining rainy windy going to cold warm hot wet sunny snow snowing tonight '
    + 'many degrees today tomorrow now right this afternoon evening do i need an a my umbrella should bring take carry '
    + 'can could would you please tell me about').split(' '));
  if (words.some(word => !allowed.has(word))) return null;
  if (words.some(word => ['weather', 'forecast', 'rain', 'raining', 'rainy', 'wind', 'windy',
    'temperature', 'degrees', 'umbrella', 'wet', 'sunny', 'snow', 'snowing'].includes(word))
      || words.some(word => ['cold', 'warm', 'hot'].includes(word))
        && words.some(word => ['outside', 'tonight', 'today', 'tomorrow', 'afternoon', 'evening', 'now'].includes(word))) return 'en';
  return null;
}

function currentWeatherAnswer(query, forecast, now = new Date(), responseLanguage) {
  if (typeof query !== 'string' || !forecast || forecast.enabled === false) return null;
  const queryLanguage = weatherLanguage(query);
  if (!queryLanguage) return null;
  const language = ['en', 'nl'].includes(responseLanguage) ? responseLanguage : queryLanguage;
  const terms = normalizeTranscript(query, { removeFillers: true })
    .replace(/[.,:;!?—–-]+/g, ' ').replace(/\s+/g, ' ');
  const tomorrow = /\b(?:morgen|tomorrow)\b/i.test(terms);
  const tonight = /\b(?:tonight|this evening)\b/i.test(terms);
  const afternoon = /\bthis afternoon\b/i.test(terms);
  const umbrella = /\bumbrella\b/i.test(terms);
  const today = /\b(?:vandaag|today)\b/i.test(terms);
  const rain = /\b(?:regen(?:en|t|achtig)?|rain(?:ing|y)?|wet)\b/i.test(terms);
  const wind = /\b(?:wind(?:kracht|y)?|waai(?:en|t))\b/i.test(terms);
  const forecastRequested = /\b(?:forecast|weersverwachting|sunny|snow(?:ing)?)\b/i.test(terms);
  const nowRequested = /\b(?:nu|now)\b/i.test(terms);
  if (afternoon || (tomorrow && (tonight || nowRequested)) || (tonight && nowRequested)) return null;
  if (tonight) {
    if (/\b(?:sunny|snow(?:ing)?)\b/i.test(terms)) return null;
    if (!(now instanceof Date) || !Number.isFinite(now.getTime()) || !forecast.timezone) return null;
    let parts;
    try {
      parts = new Intl.DateTimeFormat('en-CA', { timeZone: forecast.timezone, year: 'numeric',
        month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now);
    } catch (error) {
      if (error instanceof RangeError) return null;
      throw error;
    }
    const part = name => parts.find(item => item.type === name)?.value;
    const date = `${part('year')}-${part('month')}-${part('day')}`;
    const start = Math.max(18, Number(part('hour')));
    const expected = Array.from({ length: 24 - start }, (_, i) =>
      `${date}T${String(start + i).padStart(2, '0')}:00`);
    const entries = expected.map(time => forecast.eveningHours?.find(item => item.time === time));
    if (!entries.length || entries.some(item => !item || !Number.isFinite(item.temperatureC)
        || !Number.isFinite(item.precipitationPercent) || item.precipitationPercent < 0
        || item.precipitationPercent > 100)) return null;
    const low = Math.min(...entries.map(item => item.temperatureC));
    const high = Math.max(...entries.map(item => item.temperatureC));
    const rainChance = Math.max(...entries.map(item => item.precipitationPercent));
    if (language === 'nl') {
      return `Vanavond in ${forecast.location}, van ${String(start).padStart(2, '0')}:00 tot middernacht, `
        + `is de verwachting per uur ${low} tot ${high} °C, met maximaal ${rainChance}% neerslagkans`
        + `${forecast.stale ? ' (uit cache)' : ''}.`;
    }
    return `Tonight in ${forecast.location}, from ${String(start).padStart(2, '0')}:00 to midnight, `
      + `the hourly forecast is ${low} to ${high} °C, with up to ${rainChance}% precipitation probability`
      + `${forecast.stale ? ' (cached)' : ''}.`;
  }
  if (tomorrow || umbrella || (today && (wind || /\b(?:cold|warm|hot)\b/i.test(terms)))
      || ((rain || forecastRequested) && !nowRequested)) {
    if (wind) return null;
    if (!(now instanceof Date) || !Number.isFinite(now.getTime()) || !forecast.timezone) return null;
    let date;
    try {
      date = new Intl.DateTimeFormat('en-CA', { timeZone: forecast.timezone, year: 'numeric',
        month: '2-digit', day: '2-digit' }).format(now);
    } catch (error) {
      if (error instanceof RangeError) return null;
      throw error;
    }
    if (tomorrow) {
      const next = new Date(`${date}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      date = next.toISOString().slice(0, 10);
    }
    const day = forecast.days?.find(item => item.date === date);
    if (!day || !Number.isFinite(day.precipitationPercent)
        || day.precipitationPercent < 0 || day.precipitationPercent > 100) return null;
    const stale = forecast.stale ? (language === 'nl' ? ' (uit cache)' : ' (cached)') : '';
    const period = tomorrow ? (language === 'nl' ? 'morgen' : 'tomorrow') : (language === 'nl' ? 'vandaag' : 'today');
    if (umbrella) return language === 'nl'
      ? `De maximale neerslagkans ${period} in ${forecast.location} is ${day.precipitationPercent}%${stale}; `
        + `${day.precipitationPercent >= 50 ? 'een paraplu meenemen is verstandig'
          : 'een paraplu is mogelijk niet nodig, maar regen blijft mogelijk'}.`
      : `The maximum precipitation probability ${period} in ${forecast.location} is `
        + `${day.precipitationPercent}%${stale}; ${day.precipitationPercent >= 50
          ? 'bringing an umbrella is advisable' : 'an umbrella may not be necessary, but rain is still possible'}.`;
    if (rain) return language === 'nl'
      ? `De maximale neerslagkans ${period} in ${forecast.location} is ${day.precipitationPercent}%${stale}.`
      : `The maximum precipitation probability ${period} in ${forecast.location} is ${day.precipitationPercent}%${stale}.`;
    if (!Number.isFinite(day.minC) || !Number.isFinite(day.maxC) || !day.condition) return null;
    const condition = weatherConditionForLanguage(day.condition, language);
    if (!condition) return null;
    return language === 'nl'
      ? `De verwachting ${period} in ${forecast.location}: ${condition}, ${day.minC} tot ${day.maxC} °C, maximale neerslagkans ${day.precipitationPercent}%${stale}.`
      : `The forecast ${period} in ${forecast.location}: ${condition}, ${day.minC} to ${day.maxC} °C, maximum precipitation probability ${day.precipitationPercent}%${stale}.`;
  }
  if (!forecast.current) return null;
  const current = forecast.current;
  const stale = forecast.stale ? (language === 'nl' ? ' (uit cache)' : ' (cached)') : '';
  const condition = weatherConditionForLanguage(current.condition, language);
  if (!condition) return null;
  if (language === 'nl') {
    return `In ${forecast.location} is het ${current.temperatureC} °C en ${condition.toLowerCase()}`
      + `, gevoelstemperatuur ${current.apparentC} °C, luchtvochtigheid ${current.humidityPercent}%`
      + ` en wind ${current.windKmh} km/u${stale}.`;
  }
  return `In ${forecast.location}, it is ${current.temperatureC} °C and ${condition.toLowerCase()}`
    + `, feels like ${current.apparentC} °C, with ${current.humidityPercent}% humidity`
    + ` and ${current.windKmh} km/h wind${stale}.`;
}

function weatherConditionForLanguage(condition, language) {
  if (typeof condition !== 'string' || !condition.trim()) return null;
  if (language !== 'nl') return condition;
  return ({
    clear: 'helder', 'mostly clear': 'grotendeels helder', 'partly cloudy': 'half bewolkt',
    overcast: 'bewolkt', fog: 'mistig', drizzle: 'motregen', rain: 'regen', snow: 'sneeuw',
    showers: 'buien', 'snow showers': 'sneeuwbuien', thunderstorm: 'onweer', unknown: 'onbekend',
  })[condition.trim().toLowerCase()] || null;
}

function createWeatherSourceCache({ sourceKey, load, logger = console, now = Date.now,
  refreshMs = 600000, timeoutMs = 8000, retryMs = 10000 } = {}) {
  let key;
  let generation = 0;
  let data;
  let refreshedAt = 0;
  let retryAt = 0;
  let pending;
  let closed = false;

  function synchronize() {
    const current = sourceKey();
    if (current !== key) {
      key = current;
      generation++;
      data = undefined;
      refreshedAt = 0;
      retryAt = 0;
      pending?.controller.abort();
      pending = undefined;
    }
  }

  function refresh(force = false) {
    if (closed) return;
    try {
      synchronize();
    } catch (error) {
      logger.warn('weather', 'Forecast cache configuration failed', { message: error.message });
      return;
    }
    if (pending || now() < retryAt
        || (!force && data !== undefined && now() - refreshedAt < refreshMs)) return;
    const currentGeneration = generation;
    const currentKey = key;
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
      timer = setTimeout(() => {
        controller.abort(new Error('Forecast cache refresh deadline exceeded'));
      }, timeoutMs);
      timer.unref?.();
    });
    const operation = { controller };
    pending = operation;
    operation.work = Promise.race([Promise.resolve().then(() => load(controller.signal, currentKey)), deadline])
      .then(result => {
        if (closed || currentGeneration !== generation) return;
        synchronize();
        if (currentGeneration !== generation) return;
        if (!result || result.stale) throw new Error('Forecast source did not return fresh data');
        data = result;
        refreshedAt = now();
        retryAt = 0;
      })
      .catch(error => {
        if (closed || currentGeneration !== generation) return;
        retryAt = now() + retryMs;
        logger.warn('weather', 'Forecast cache refresh failed', { message: error.message });
      })
      .finally(() => {
        clearTimeout(timer);
        if (pending === operation) pending = undefined;
      });
  }

  const startup = setImmediate(refresh);
  startup.unref?.();
  const interval = setInterval(() => refresh(true), refreshMs);
  interval.unref?.();
  return {
    read() {
      synchronize();
      const stale = data !== undefined && now() - refreshedAt >= refreshMs;
      if (data === undefined || stale) refresh();
      return data === undefined ? null : { ...data, stale };
    },
    async readWhenReady(signal, onWaiting) {
      signal?.throwIfAborted();
      const cached = this.read();
      if (cached || !pending) return cached;
      const operation = pending;
      const currentGeneration = generation;
      let abort;
      try {
        await onWaiting?.();
        await Promise.race([operation.work, new Promise((_, reject) => {
          abort = () => reject(signal.reason || new Error('Weather read cancelled'));
          signal?.addEventListener('abort', abort, { once: true });
          if (signal?.aborted) abort();
        })]);
        signal?.throwIfAborted();
        synchronize();
        if (closed || currentGeneration !== generation || data === undefined) return null;
        return { ...data, stale: now() - refreshedAt >= refreshMs };
      } finally {
        if (abort) signal?.removeEventListener('abort', abort);
      }
    },
    close() {
      closed = true;
      clearImmediate(startup);
      clearInterval(interval);
      pending?.controller.abort();
    },
  };
}

function createWeatherFastPath({ loadForecast, logger = console, timeoutMs = 3000, now = () => new Date() } = {}) {
  return async (query, { signal, language: responseLanguage, waitForRefresh = false, onWaiting } = {}) => {
    const queryLanguage = weatherLanguage(query);
    if (!queryLanguage) return null;
    const language = ['en', 'nl'].includes(responseLanguage) ? responseLanguage : queryLanguage;
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    let timer;
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Weather source deadline exceeded'));
        }, timeoutMs);
      });
      const forecast = await Promise.race([loadForecast(controller.signal, { waitForRefresh, onWaiting }), deadline]);
      signal?.throwIfAborted();
      const text = currentWeatherAnswer(query, forecast, now(), language);
      if (text) return { text: `${text}\nSource: https://open-meteo.com/` };
      logger.warn('weather', 'Requested weather is unavailable');
    } catch (error) {
      signal?.throwIfAborted();
      logger.warn('weather', 'Weather lookup failed', { message: error.message });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    return { text: language === 'nl'
      ? 'Ik kan het gevraagde weer of de weersverwachting momenteel niet controleren.'
      : 'I cannot check the requested weather or forecast right now.' };
  };
}

module.exports = {
  DEFAULT_WEATHER,
  applyWeatherUpdate,
  buildForecastUrl,
  normalizeForecastPayload,
  resolveWeatherConfig,
  currentWeatherAnswer,
  createWeatherFastPath,
  createWeatherSourceCache,
  weatherLanguage,
  weatherCacheKey,
  weatherCodeInfo,
};
