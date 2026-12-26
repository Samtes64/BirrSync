import { RateLimiter } from './rate-limiter.js';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiException } from '../common/api-exception.js';
import type { BirrSyncRequest } from '../common/request.js';
import { ApiKeyGuard } from './api-key.guard.js';
import { InvalidKeyError } from './api-key.util.js';
import type { ApiKeysService } from './api-keys.service.js';
import type { Principal } from './principal.js';

const principals: Record<string, Principal> = {
  'shop-verify': { projectId: 'shop', keyId: 'k1', keyName: 'v', scopes: ['payments:verify'] },
  'shop-read': { projectId: 'shop', keyId: 'k2', keyName: 'r', scopes: ['transactions:read'] },
};
const keys = { authenticate: async (k: string) => principals[k] ?? Promise.reject(new InvalidKeyError()) } as unknown as ApiKeysService;

function context(headers: Record<string, string>, scope: string | null) {
  const req = { header: (n: string) => headers[n.toLowerCase()] } as unknown as BirrSyncRequest;
  const resHeaders: Record<string, string> = {};
  const res = { setHeader: (k: string, v: string) => (resHeaders[k] = v) };
  const handler = () => undefined;
  Reflect.defineMetadata('birrsync:scope', scope, handler);
  const ctx = { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }), getHandler: () => handler, getClass: () => class {} } as unknown as ExecutionContext;
  return { ctx, req, resHeaders };
}

async function status(guard: ApiKeyGuard, headers: Record<string, string>, scope: string | null = 'payments:verify') {
  const { ctx, req, resHeaders } = context(headers, scope);
  try {
    await guard.canActivate(ctx);
    return { code: 200, req, resHeaders };
  } catch (e) {
    return { code: (e as ApiException).getStatus(), body: (e as ApiException).getResponse() as { error: string }, resHeaders };
  }
}

describe('ApiKeyGuard', () => {
  const guard = () => new ApiKeyGuard(new Reflector(), keys, new RateLimiter(2));

  it('needs a key', async () => {
    const r = await status(guard(), {});
    expect(r.code).toBe(401);
    expect(r.body?.error).toBe('missing_api_key');
    expect(r.resHeaders['WWW-Authenticate']).toContain('Bearer');
  });
  it('refuses an unknown key', async () => {
    expect((await status(guard(), { authorization: 'Bearer nope' })).body?.error).toBe('invalid_api_key');
  });
  it('refuses a key without the scope', async () => {
    const r = await status(guard(), { authorization: 'Bearer shop-read' });
    expect(r.code).toBe(403);
    expect(r.body?.error).toBe('insufficient_scope');
  });
  it('accepts Bearer and X-API-Key and attaches the project', async () => {
    const a = await status(guard(), { authorization: 'Bearer shop-verify' });
    expect(a.code).toBe(200);
    expect(a.req?.principal?.projectId).toBe('shop');
    expect((await status(guard(), { 'x-api-key': 'shop-verify' })).code).toBe(200);
  });
  it('any valid key passes an endpoint with no scope', async () => {
    expect((await status(guard(), { authorization: 'Bearer shop-read' }, null)).code).toBe(200);
  });
  it('rate-limits per key with Retry-After', async () => {
    const g = guard();
    await status(g, { authorization: 'Bearer shop-verify' });
    await status(g, { authorization: 'Bearer shop-verify' });
    const r = await status(g, { authorization: 'Bearer shop-verify' });
    expect(r.code).toBe(429);
    expect(Number(r.resHeaders['Retry-After'])).toBeGreaterThan(0);
  });
});
