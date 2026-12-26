import { LEAKED_DEFAULT_SECRET, validateEnv } from './env.js';

describe('validateEnv', () => {
  it('has safe defaults', () => {
    const env = validateEnv({});
    expect(env.PORT).toBe(8080);
    expect(env.ALLOW_PHONE_MATCH).toBe(false);
    expect(env.CORS_ORIGINS).toEqual([]);
    expect(env.VERIFY_RATE_PER_MIN).toBe(120);
    expect(env.MIGRATE_ON_START).toBe(true);
  });
  it('never accepts the public example secret', () => {
    const env = validateEnv({ DEFAULT_GATEWAY_ID: 'p', DEFAULT_GATEWAY_SECRET: LEAKED_DEFAULT_SECRET });
    expect(env.DEFAULT_GATEWAY_SECRET).toBe('');
    expect(env.warnings.join(' ')).toMatch(/public example/);
  });
  it('reads lists and flags', () => {
    const env = validateEnv({ CORS_ORIGINS: 'https://a.example, https://b.example', ALLOW_PHONE_MATCH: 'true', VERIFY_RATE_PER_MIN: '0' });
    expect(env.CORS_ORIGINS).toEqual(['https://a.example', 'https://b.example']);
    expect(env.ALLOW_PHONE_MATCH).toBe(true);
    expect(env.VERIFY_RATE_PER_MIN).toBe(0);
  });
  it('fails loudly on bad values', () => expect(() => validateEnv({ PORT: 'eighty' })).toThrow(/PORT/));
});
