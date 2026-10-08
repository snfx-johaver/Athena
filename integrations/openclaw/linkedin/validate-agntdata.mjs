import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export function readAgntdataKey(env = process.env, envPath) {
  const inherited = String(env.AGNTDATA_API_KEY || '').trim();
  if (inherited) return inherited;
  if (!envPath || !fs.existsSync(envPath) || !fs.statSync(envPath).isFile()) return '';

  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = rawLine.match(/^\s*AGNTDATA_API_KEY\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    let value = match[1];
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    return value.trim();
  }
  return '';
}

export async function validateAgntdata({ env = process.env, envPath, fetchImpl = fetch } = {}) {
  const key = readAgntdataKey(env, envPath);
  if (!key) throw new Error('AGNTDATA_API_KEY is absent or empty');

  const response = await fetchImpl('https://api.agntdata.dev/v1/platforms', {
    headers: { Authorization: ['Bearer', key].join(' ') },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    throw new Error(`agntdata authenticated validation returned HTTP ${response.status}`);
  }
  const payload = await response.json();
  const data = payload && payload.data;
  const emptyData =
    data == null ||
    (Array.isArray(data) && data.length === 0) ||
    (
      typeof data === 'object' &&
      !Array.isArray(data) &&
      Object.keys(data).length === 0
    );
  if (!payload || typeof payload !== 'object' || payload.success === false || emptyData) {
    throw new Error('agntdata authenticated validation returned an empty or failed payload');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const envPath = process.argv[2];
  await validateAgntdata({ envPath });
  console.log('agntdata authenticated validation passed');
}
