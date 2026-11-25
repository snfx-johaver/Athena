import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';

export function readServiceCredential(path: string): { token: string; expiresAt: number } {
  if (!path || statSync(path).size > 8192) {
    throw new Error('MCP service credential file is missing or too large');
  }
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error('MCP service credential file is not valid JSON');
  }
  if (!value || typeof value !== 'object'
    || !('token' in value) || typeof value.token !== 'string'
    || value.token.length < 32 || value.token.length > 4096
    || !/^[A-Za-z0-9\-._~+/]+=*$/.test(value.token)) {
    throw new Error('MCP service credential is invalid or expired');
  }
  let expiresAt = Number.POSITIVE_INFINITY;
  if ('expiresAt' in value) {
    if (typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt)
      || value.expiresAt <= Date.now() / 1000) {
      throw new Error('MCP service credential is invalid or expired');
    }
    expiresAt = value.expiresAt;
  }
  // The stock SDK requires a numeric expiry; infinity represents no deadline.
  return { token: value.token, expiresAt };
}

export function createServiceBearerAuth(path = process.env.MCP_AUTH_FILE) {
  if (!path) throw new Error('MCP_AUTH_FILE is required');
  const credential = readServiceCredential(path);
  const expected = createHash('sha256').update(credential.token).digest();
  return requireBearerAuth({
    verifier: {
      async verifyAccessToken(token: string): Promise<AuthInfo> {
        if (token.length > 4096
          || !timingSafeEqual(expected, createHash('sha256').update(token).digest())) {
          throw new InvalidTokenError('Invalid service credential');
        }
        return {
          token,
          clientId: 'deployment-service',
          scopes: ['mcp'],
          expiresAt: credential.expiresAt,
        };
      },
    },
    requiredScopes: ['mcp'],
  });
}
