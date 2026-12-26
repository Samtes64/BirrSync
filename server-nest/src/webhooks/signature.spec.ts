import { signWebhook } from './signature.js';

describe('signWebhook', () => {
  it('covers the timestamp, the body and the secret', () => {
    const a = signWebhook('whsec_x', 1_700_000_000, '{"a":1}');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(signWebhook('whsec_x', 1_700_000_001, '{"a":1}'));
    expect(a).not.toBe(signWebhook('whsec_x', 1_700_000_000, '{"a":2}'));
    expect(a).not.toBe(signWebhook('whsec_y', 1_700_000_000, '{"a":1}'));
  });
  it('matches server-go byte for byte', () => {
    // Value computed by server-go's services.Sign with the same inputs.
    const want = 'b3438763ab46d9634b9844c8722818eaf523f803db1327484c6067462a5fd6d1';
    expect(signWebhook('whsec_x', 1_700_000_000, '{"a":1}')).toBe(want);
    expect(signWebhook('whsec_x', 1_700_000_000, Buffer.from('{"a":1}'))).toBe(want);
  });
});
