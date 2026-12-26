import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * A key looks like  bsk_3f9c1a7e2b4d_<43 random characters>.
 * The middle part is the key's public id (safe to log and list); the whole key is secret. Only a SHA-256 hash is
 * stored, so a database leak gives no working keys, and the key is shown exactly once.
 */
export const SCOPES = {
  verify: 'payments:verify', // POST /v1/payments/verify (claims a payment)
  readTransactions: 'transactions:read', // GET /v1/transactions
  readGateways: 'gateways:read', // GET /v1/gateways
} as const;
export type Scope = (typeof SCOPES)[keyof typeof SCOPES];
export const ALL_SCOPES: readonly Scope[] = Object.values(SCOPES);

const KEY_PATTERN = /^bsk_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$/;

export class InvalidKeyError extends Error {
  constructor() {
    super('invalid API key');
  }
}

export function newKey(): { key: string; id: string; hash: string } {
  const id = randomBytes(6).toString('hex');
  const key = `bsk_${id}_${randomBytes(32).toString('base64url')}`;
  return { key, id, hash: hashKey(key) };
}

/** The public id of a well-formed key. */
export function parseKey(key: string): string {
  const m = KEY_PATTERN.exec(key.trim());
  if (!m?.[1]) throw new InvalidKeyError();
  return m[1];
}

/** Keys carry 256 random bits, so a plain SHA-256 is safe (slow password hashes are for guessable secrets). */
export function hashKey(key: string): string {
  return createHash('sha256').update(key.trim()).digest('hex');
}

/** Constant-time comparison of two hex hashes. */
export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Validates, de-duplicates and sorts a scope list. */
export function normalizeScopes(input: readonly string[]): Scope[] {
  const out = new Set<Scope>();
  for (const raw of input) {
    const s = raw.trim();
    if (!s) continue;
    if (!(ALL_SCOPES as readonly string[]).includes(s)) throw new Error(`unknown scope "${s}" (choose from ${ALL_SCOPES.join(', ')})`);
    out.add(s as Scope);
  }
  if (out.size === 0) throw new Error('a key needs at least one scope');
  return [...out].sort();
}

/** A random secret for a phone (gateway) or webhook to sign with. */
export function newSecret(): string {
  return randomBytes(32).toString('hex');
}

export const SLUG = /^[a-z0-9][a-z0-9_-]{1,63}$/;
