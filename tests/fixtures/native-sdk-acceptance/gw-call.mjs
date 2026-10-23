// Disposable-fixture Gateway client with explicit operator scopes.
// usage: node gw-call.mjs <method> '<params json>' '<scope,scope>' [expectFinal]
import { callGateway } from '/app/dist/call-CahzJfS6.mjs';

const [method, paramsJson = '{}', scopeCsv = '', expectFinal] = process.argv.slice(2);
try {
  const res = await callGateway({
    url: 'ws://127.0.0.1:18789',
    token: process.env.FX_TOKEN,
    method,
    params: JSON.parse(paramsJson),
    scopes: scopeCsv ? scopeCsv.split(',') : undefined,
    expectFinal: expectFinal === 'final',
    timeoutMs: 60000
  });
  console.log(JSON.stringify(res));
} catch (e) {
  console.log('ERR ' + (e && e.message ? e.message : String(e)).slice(0, 300));
  process.exitCode = 1;
}
