'use strict';

const { simpleCommandKind } = require('../public/js/frost/persona');
const { fromWallTime } = require('../public/utils/siteTime');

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
  const text = query.trim().replace(/[’]/g, "'");
  if (simpleCommandKind(text) === 'weather') return /\bweer\b/i.test(text) ? 'nl' : 'en';
  if (/^wat voor weer is het(?: vandaag| nu)?[?.!]*$/i.test(text)) return 'nl';
  return null;
}

function currentWeatherAnswer(query, forecast) {
  if (typeof query !== 'string' || !forecast || forecast.enabled === false || !forecast.current) return null;
  const language = weatherLanguage(query);
  if (!language) return null;
  const current = forecast.current;
  const stale = forecast.stale ? ' (cached)' : '';
  if (language === 'nl') {
    return `In ${forecast.location} is het ${current.temperatureC} °C en ${String(current.condition).toLowerCase()}`
      + `, gevoelstemperatuur ${current.apparentC} °C, luchtvochtigheid ${current.humidityPercent}%`
      + ` en wind ${current.windKmh} km/u${stale}.`;
  }
  return `In ${forecast.location}, it is ${current.temperatureC} °C and ${String(current.condition).toLowerCase()}`
    + `, feels like ${current.apparentC} °C, with ${current.humidityPercent}% humidity`
    + ` and ${current.windKmh} km/h wind${stale}.`;
}

function createWeatherFastPath({ loadForecast, logger = console, timeoutMs = 3000 } = {}) {
  return async (query, { signal } = {}) => {
    const language = weatherLanguage(query);
    if (!language) return null;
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
      const forecast = await Promise.race([loadForecast(controller.signal), deadline]);
      signal?.throwIfAborted();
      const text = currentWeatherAnswer(query, forecast);
      if (text) return { text };
      logger.warn('weather', 'Current weather is unavailable');
    } catch (error) {
      signal?.throwIfAborted();
      logger.warn('weather', 'Current weather lookup failed', { message: error.message });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    return { text: language === 'nl'
      ? 'Ik kan het actuele weer momenteel niet controleren.'
      : 'I cannot check the current weather right now.' };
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
  weatherLanguage,
  weatherCacheKey,
  weatherCodeInfo,
};
