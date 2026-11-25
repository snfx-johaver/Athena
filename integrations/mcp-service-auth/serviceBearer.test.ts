import express from 'express';
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { describe, it, expect, vi } from 'vitest';
import { createServiceBearerAuth, readServiceCredential } from '../src/serviceBearer.js';

describe('file-backed service credentials and stock MCP authentication', () => {
  it('rejects missing, malformed and expired credentials before listening', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-auth-fixture-'));
    const file = join(dir, 'credential.json');
    try {
      expect(() => readServiceCredential(file)).toThrow();
      writeFileSync(file, '{"token":"do-not-echo-fixture-secret"');
      expect(() => readServiceCredential(file)).toThrow('not valid JSON');
      writeFileSync(file, JSON.stringify({ token: 'a'.repeat(64), expiresAt: 1 }));
      expect(() => readServiceCredential(file)).toThrow('invalid or expired');
      writeFileSync(file, JSON.stringify({ token: 'short', expiresAt: 4102444800 }));
      expect(() => readServiceCredential(file)).toThrow('invalid or expired');
      for (const expiresAt of [null, false, 'never', 1.5]) {
        writeFileSync(file, JSON.stringify({ token: 'a'.repeat(64), expiresAt }));
        expect(() => readServiceCredential(file)).toThrow('invalid or expired');
      }
    } finally {
      unlinkSync(file);
      rmdirSync(dir);
    }
  });

  it('authenticates every HTTP/streaming route before parsing or dispatch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-auth-fixture-'));
    const file = join(dir, 'credential.json');
    const token = 'a'.repeat(64);
    writeFileSync(file, JSON.stringify({ token }));
    expect(readServiceCredential(file).expiresAt).toBe(Number.POSITIVE_INFINITY);
    const app = express();
    let dispatched = 0;
    app.use(createServiceBearerAuth(file));
    app.use(express.json());
    app.use((_req, res) => { dispatched++; res.json({ authorized: true }); });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture did not bind TCP');
    const origin = `http://127.0.0.1:${address.port}`;
    try {
      for (const path of ['/mcp', '/sse', '/messages?sessionId=guessed', '/tools', '/clusters', '/healthz']) {
        for (const authorization of ['', 'Bearer incorrect', `Basic ${token}`]) {
          const response = await fetch(origin + path, {
            method: 'POST',
            headers: { authorization, 'content-type': 'application/json' },
            body: '{invalid-json',
          });
          expect(response.status).toBe(401);
          expect(await response.text()).not.toContain(token);
        }
      }
      expect(dispatched).toBe(0);
      const response = await fetch(origin + '/mcp', { headers: { authorization: `Bearer ${token}` } });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ authorized: true });
      expect(dispatched).toBe(1);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Number.MAX_SAFE_INTEGER);
      try {
        const futureResponse = await fetch(origin + '/mcp', {
          headers: { authorization: `Bearer ${token}` },
        });
        expect(futureResponse.status).toBe(200);
        expect(await futureResponse.json()).toEqual({ authorized: true });
        expect(dispatched).toBe(2);
      } finally {
        clock.mockRestore();
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      unlinkSync(file);
      rmdirSync(dir);
    }
  });
});
