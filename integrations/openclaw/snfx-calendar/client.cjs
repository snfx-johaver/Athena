'use strict';

const { execFile } = require('node:child_process');
const path = require('node:path');
const MAX_BYTES = 2 * 1024 * 1024;
const text = (value, limit) => typeof value === 'string' && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
const validCalendarId = value => text(value, 512) && /^[A-Za-z0-9._~!$&'()*+,;=:@%#-]+$/.test(value);
const fail = code => { throw Object.assign(new Error(code), { code }); };

function validateRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || !['calendars', 'events'].includes(input.operation)
      || Object.keys(input).some(key => !['operation', 'account', 'calendarId', 'start', 'end', 'continuation'].includes(key))
      || input.account !== undefined && (!text(input.account, 254) || !/^[A-Za-z0-9._+@-]*$/.test(input.account))
      || input.continuation !== undefined && (!text(input.continuation, 8192) || !input.continuation)) {
    fail('invalid-google-calendar-request');
  }
  if (input.operation === 'calendars') {
    if (['calendarId', 'start', 'end'].some(key => input[key] !== undefined)) fail('invalid-google-calendar-request');
  } else {
    const iso = value => text(value, 24) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
      && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
    if (!validCalendarId(input.calendarId) || !iso(input.start) || !iso(input.end)
        || Date.parse(input.end) <= Date.parse(input.start)
        || Date.parse(input.end) - Date.parse(input.start) > 93 * 86400000) fail('invalid-google-calendar-request');
  }
  return input;
}

function readArguments(input) {
  validateRequest(input);
  const args = ['--readonly', '--no-input', '--json', '--color', 'never',
    '--enable-commands-exact=calendar.calendars,calendar.events'];
  if (input.account) args.push('--account=' + input.account);
  args.push('calendar', input.operation === 'calendars' ? 'calendars' : 'events');
  if (input.operation === 'events') args.push('--from', input.start, '--to', input.end);
  args.push('--max', '100');
  if (input.continuation) args.push('--page=' + input.continuation);
  if (input.operation === 'events') args.push('--', input.calendarId);
  return args;
}

function runCli(args, { env, signal }) {
  return new Promise((resolve, reject) => {
    execFile('gog', args, { env, signal, timeout: 15000, maxBuffer: MAX_BYTES, encoding: 'utf8' }, (error, stdout) => {
      if (error) return reject(Object.assign(new Error('google-calendar-command-failed'), {
        code: error.code === 'ENOENT' ? 'google-calendar-cli-unavailable' : 'google-calendar-command-failed',
      }));
      resolve(stdout);
    });
  });
}

function createGoogleCalendarClient({ run = runCli, environment = () => process.env } = {}) {
  return {
    async read(input, signal, assertCurrent) {
      const args = readArguments(input);
      signal?.throwIfAborted();
      assertCurrent();
      const output = await run(args, { env: environment(), signal });
      signal?.throwIfAborted();
      assertCurrent();
      if (typeof output !== 'string' || Buffer.byteLength(output) > MAX_BYTES) fail('invalid-google-calendar-response');
      let value;
      try { value = JSON.parse(output); } catch { fail('invalid-google-calendar-response'); }
      const items = value?.[input.operation];
      if (!(Array.isArray(items) || input.operation === 'calendars' && items === null)
          || items?.length > 100 || !text(value.nextPageToken, 8192)
          || value.nextPageTokens !== undefined || value.error !== undefined) fail('invalid-google-calendar-response');
      return { source: 'google-calendar', operation: input.operation, items: items || [],
        truncated: Boolean(value.nextPageToken), ...(value.nextPageToken ? { continuation: value.nextPageToken } : {}) };
    },
  };
}

function nativeEnvironment(config = {}, current = process.env) {
  const env = { ...current };
  for (const key of ['GOG_HOME', 'GOG_KEYRING_BACKEND', 'GOG_KEYRING_PASSWORD', 'GOG_ACCOUNT', 'GOG_CLIENT']) {
    const value = config.env?.vars?.[key];
    if (typeof value === 'string') env[key] = value;
  }
  const prepend = config.tools?.exec?.pathPrepend;
  if (Array.isArray(prepend) && prepend.length) env.PATH = [...prepend, env.PATH || ''].join(path.delimiter);
  return env;
}

module.exports = { createGoogleCalendarClient, validateRequest, readArguments, validCalendarId, nativeEnvironment };
