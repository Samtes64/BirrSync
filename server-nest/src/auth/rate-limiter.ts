/** Fixed one-minute window per key, in memory (one server instance). */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly perMinute: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Whether the key may make another request now, and if not, how many ms until it may. */
  allow(id: string): { ok: true } | { ok: false; retryAfterMs: number } {
    if (this.perMinute <= 0) return { ok: true };
    const now = this.now();
    let w = this.windows.get(id);
    if (!w || now - w.start >= 60_000) {
      w = { start: now, count: 0 };
      this.windows.set(id, w);
      if (this.windows.size > 10_000) for (const [k, v] of this.windows) if (now - v.start >= 60_000) this.windows.delete(k);
    }
    if (w.count >= this.perMinute) return { ok: false, retryAfterMs: 60_000 - (now - w.start) };
    w.count++;
    return { ok: true };
  }
}
