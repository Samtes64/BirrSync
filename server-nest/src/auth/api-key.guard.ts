import { applyDecorators, type CanActivate, createParamDecorator, type ExecutionContext, Inject, Injectable, SetMetadata, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { ApiException } from '../common/api-exception.js';
import type { BirrSyncRequest } from '../common/request.js';
import type { Scope } from './api-key.util.js';
import { ApiKeysService } from './api-keys.service.js';
import type { Principal } from './principal.js';
import { RateLimiter } from './rate-limiter.js';

const SCOPE_KEY = 'birrsync:scope';

/** One limiter for the whole app, so a key has a single budget whichever controller it calls. */
export const KEY_RATE_LIMITER = Symbol('KEY_RATE_LIMITER');

/**
 * Admits a request only with a valid project key that holds `scope` (none = any valid key). The key is read from
 * "Authorization: Bearer <key>" or "X-API-Key: <key>". Each key is rate-limited on its own.
 */
export const ApiKeyAuth = (scope?: Scope) => applyDecorators(SetMetadata(SCOPE_KEY, scope ?? null), UseGuards(ApiKeyGuard));

/** The project and key the request was authenticated as. */
export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => {
  const p = ctx.switchToHttp().getRequest<BirrSyncRequest>().principal;
  if (!p) throw new Error('CurrentPrincipal used without ApiKeyAuth');
  return p;
});

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly keys: ApiKeysService,
    @Inject(KEY_RATE_LIMITER) private readonly limiter: RateLimiter,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<BirrSyncRequest>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const scope = this.reflector.getAllAndOverride<Scope | null>(SCOPE_KEY, [ctx.getHandler(), ctx.getClass()]);

    let key = req.header('x-api-key') ?? '';
    const authz = req.header('authorization') ?? '';
    if (!key && authz.startsWith('Bearer ')) key = authz.slice(7).trim();
    if (!key) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="birrsync"');
      throw new ApiException(401, 'missing_api_key', 'Send your project key as: Authorization: Bearer bsk_...');
    }

    let principal: Principal;
    try {
      principal = await this.keys.authenticate(key);
    } catch {
      res.setHeader('WWW-Authenticate', 'Bearer realm="birrsync", error="invalid_token"');
      throw new ApiException(401, 'invalid_api_key', 'This API key is not valid, was revoked or has expired.');
    }
    if (scope && !principal.scopes.includes(scope)) {
      throw new ApiException(403, 'insufficient_scope', `This key does not have the ${scope} scope. Create one with: key create --scopes ${scope}`);
    }
    const allowed = this.limiter.allow(principal.keyId);
    if (!allowed.ok) {
      res.setHeader('Retry-After', String(Math.ceil(allowed.retryAfterMs / 1000)));
      throw new ApiException(429, 'rate_limited', 'Too many requests for this key. Slow down and retry.');
    }
    req.principal = principal;
    return true;
  }
}
