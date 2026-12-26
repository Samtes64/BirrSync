import { hashKey, newKey, normalizeScopes, parseKey, sameHash } from './api-key.util.js';

describe('API keys', () => {
  it('carry their public id and hash to exactly themselves', () => {
    const { key, id, hash } = newKey();
    expect(key.startsWith(`bsk_${id}_`)).toBe(true);
    expect(parseKey(key)).toBe(id);
    expect(sameHash(hash, hashKey(key))).toBe(true);
    expect(sameHash(hash, hashKey(key + 'x'))).toBe(false);
    expect(hash).toHaveLength(64);
    expect(hash).not.toContain(key);
    expect(newKey().key).not.toBe(key);
  });

  it('refuse anything that is not a key', () => {
    for (const k of ['', 'bsk_', 'sk_live_123', `bsk_XYZ_${'a'.repeat(43)}`, 'bsk_0123456789ab_short']) expect(() => parseKey(k)).toThrow();
  });

  it('normalise scopes and refuse unknown ones', () => {
    expect(normalizeScopes([' transactions:read', 'payments:verify', 'payments:verify'])).toEqual(['payments:verify', 'transactions:read']);
    expect(() => normalizeScopes(['payments:refund'])).toThrow(/unknown scope/);
    expect(() => normalizeScopes([])).toThrow(/at least one/);
  });
});
