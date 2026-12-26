/** Durations like "90d", "24h", "30m", "45s". Empty or "0" means none. */
export function parseDuration(v: string | undefined): number {
  const s = (v ?? '').trim();
  if (!s || s === '0') return 0;
  const m = /^(\d+)(d|h|m|s)$/.exec(s);
  if (!m) throw new Error(`bad duration "${s}" (use e.g. 90d, 24h, 30m)`);
  const unit = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 }[m[2] as 'd' | 'h' | 'm' | 's'];
  return Number(m[1]) * unit;
}
