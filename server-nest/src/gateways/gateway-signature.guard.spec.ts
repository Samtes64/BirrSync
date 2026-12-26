import type { ExecutionContext } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { ApiException } from '../common/api-exception.js';
import type { BirrSyncRequest } from '../common/request.js';
import { GatewaySignatureGuard } from './gateway-signature.guard.js';
import type { GatewaysService } from './gateways.service.js';

const SECRET = 'a'.repeat(64);
const gateways = { secretFor: async (id: string) => (id === 'phone1' ? SECRET : null) } as unknown as GatewaysService;
const guard = new GatewaySignatureGuard(gateways, { ALLOWED_TIME_SKEW_SECS: 120 } as never);
const body = '{"provider":"TELEBIRR","transaction_id":"DJD1R7KTJJ","amount":69,"raw":"..."}';

function signed(opts: { raw?: string; ts?: number; secret?: string; id?: string } = {}) {
  const ts = opts.ts ?? Date.now();
  const sig = createHmac('sha256', opts.secret ?? SECRET).update(`${ts}.${body}`).digest('hex');
  const headers: Record<string, string> = { 'x-gateway-id': opts.id ?? 'phone1', 'x-gateway-timestamp': String(ts), 'x-gateway-signature': sig };
  const req = { header: (n: string) => headers[n.toLowerCase()], rawBody: Buffer.from(opts.raw ?? body) } as unknown as BirrSyncRequest;
  return { req, ctx: { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext };
}

const code = async (s: ReturnType<typeof signed>) =>
  guard.canActivate(s.ctx).then(
    () => 'ok',
    (e: ApiException) => (e.getResponse() as { error: string }).error,
  );

describe('GatewaySignatureGuard', () => {
  it('accepts a correctly signed, fresh request and names the phone', async () => {
    const s = signed();
    expect(await code(s)).toBe('ok');
    expect(s.req.gatewayId).toBe('phone1');
  });
  it('refuses a changed body, the wrong secret or an unknown phone', async () => {
    expect(await code(signed({ raw: body.replace('69', '6900') }))).toBe('invalid_signature');
    expect(await code(signed({ secret: 'b'.repeat(64) }))).toBe('invalid_signature');
    expect(await code(signed({ id: 'other' }))).toBe('invalid_signature');
  });
  it('refuses an old (replayed) request', async () => {
    expect(await code(signed({ ts: Date.now() - 5 * 60_000 }))).toBe('request_expired');
  });
});
