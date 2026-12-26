import { type CanActivate, createParamDecorator, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiException } from '../common/api-exception.js';
import type { BirrSyncRequest } from '../common/request.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { GatewaysService } from './gateways.service.js';

/**
 * Requests from the phone app: X-Gateway-ID, X-Gateway-Timestamp (ms) and X-Gateway-Signature =
 * hex HMAC-SHA256(phone secret, "<timestamp>.<exact body bytes>"), within ALLOWED_TIME_SKEW_SECS.
 */
@Injectable()
export class GatewaySignatureGuard implements CanActivate {
  constructor(
    private readonly gateways: GatewaysService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<BirrSyncRequest>();
    const id = req.header('x-gateway-id') ?? '';
    const ts = req.header('x-gateway-timestamp') ?? '';
    const sig = req.header('x-gateway-signature') ?? '';
    if (!id || !ts || !sig) throw new ApiException(401, 'missing_signature', 'Missing X-Gateway-ID, X-Gateway-Timestamp or X-Gateway-Signature.');
    if (!/^\d{10,16}$/.test(ts)) throw new ApiException(401, 'invalid_signature', 'Malformed X-Gateway-Timestamp.');
    if (Math.abs(Date.now() - Number(ts)) > this.env.ALLOWED_TIME_SKEW_SECS * 1000) {
      throw new ApiException(401, 'request_expired', 'Request expired or the phone clock is wrong.');
    }
    const secret = await this.gateways.secretFor(id);
    if (!secret) throw new ApiException(401, 'invalid_signature', 'Unknown or unauthorized gateway ID.');
    if (!req.rawBody) throw new ApiException(400, 'invalid_request', 'Send a JSON body.');
    const want = createHmac('sha256', secret).update(`${ts}.`).update(req.rawBody).digest();
    const got = /^[0-9a-f]{64}$/i.test(sig) ? Buffer.from(sig, 'hex') : Buffer.alloc(0);
    if (got.length !== want.length || !timingSafeEqual(got, want)) throw new ApiException(401, 'invalid_signature', 'Invalid gateway signature.');
    req.gatewayId = id;
    return true;
  }
}

/** The phone that signed the request. */
export const CurrentGateway = createParamDecorator((_: unknown, ctx: ExecutionContext): string => {
  const id = ctx.switchToHttp().getRequest<BirrSyncRequest>().gatewayId;
  if (!id) throw new Error('CurrentGateway used without GatewaySignatureGuard');
  return id;
});
