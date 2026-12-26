import { parseDuration } from './duration.js';

describe('parseDuration', () => {
  it('reads days, hours, minutes and seconds', () => {
    expect(parseDuration('90d')).toBe(90 * 86_400_000);
    expect(parseDuration('24h')).toBe(86_400_000);
    expect(parseDuration('30m')).toBe(1_800_000);
    expect(parseDuration('45s')).toBe(45_000);
  });
  it('treats empty and 0 as none', () => {
    expect(parseDuration('')).toBe(0);
    expect(parseDuration('0')).toBe(0);
  });
  it('refuses junk', () => expect(() => parseDuration('soon')).toThrow(/bad duration/));
});
