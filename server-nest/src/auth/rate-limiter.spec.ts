import { RateLimiter } from './rate-limiter.js';

describe('RateLimiter', () => {
  it('gives each key its own allowance per minute', () => {
    let now = 1_000_000;
    const l = new RateLimiter(2, () => now);
    expect(l.allow('a').ok).toBe(true);
    expect(l.allow('a').ok).toBe(true);
    const third = l.allow('a');
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.retryAfterMs).toBeGreaterThan(0);
    expect(l.allow('b').ok).toBe(true);
    now += 61_000;
    expect(l.allow('a').ok).toBe(true);
  });
  it('is off at 0', () => {
    const l = new RateLimiter(0);
    for (let i = 0; i < 1000; i++) expect(l.allow('a').ok).toBe(true);
  });
});
