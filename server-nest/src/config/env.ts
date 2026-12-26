import { z } from 'zod';

/** The example secret older versions shipped. It is public, so it is never accepted. */
export const LEAKED_DEFAULT_SECRET = 'birrsync_secret_live_key_2026';

const csv = z
  .string()
  .optional()
  .default('')
  .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean));

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .default('false')
  .transform((v) => v === 'true' || v === '1');

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  DATABASE_URL: z.string().min(1).default('postgres://postgres:password@localhost:5432/birrsync?sslmode=disable'),
  /** Apply pending migrations when the server or CLI starts (as server-go does). Turn off to run them as a deploy step. */
  MIGRATE_ON_START: z
    .enum(['true', 'false', '1', '0', ''])
    .optional()
    .default('true')
    .transform((v) => v !== 'false' && v !== '0'),
  /** Postgres TLS: "true" verifies the server certificate (use with managed databases). */
  DATABASE_SSL: bool,
  /** CA certificate for the database's TLS (PEM text). Supabase's is built in. */
  DATABASE_SSL_CA: z.string().optional().default(''),
  /** Connections per server instance: keep it small on serverless (each instance has its own pool). */
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),
  TELEGRAM_BOT_TOKEN: z.string().optional().default(''),
  TELEGRAM_CHAT_ID: z.string().optional().default(''),
  /** How far a phone's clock may be off, in seconds, before its signed requests are refused. */
  ALLOWED_TIME_SKEW_SECS: z.coerce.number().int().min(5).max(3600).default(120),
  /** Optional phone created at start-up in the "default" project. Prefer: cli gateway create. */
  DEFAULT_GATEWAY_ID: z.string().optional().default(''),
  DEFAULT_GATEWAY_SECRET: z.string().optional().default(''),
  /** Browser origins allowed to call the API. Empty = no browser access (server-to-server only). */
  CORS_ORIGINS: csv,
  /** Verifying by the last 4 phone digits can hand one customer's payment to another: off unless "true". */
  ALLOW_PHONE_MATCH: bool,
  /** Requests per API key per minute; 0 = no limit. */
  VERIFY_RATE_PER_MIN: z.coerce.number().int().min(0).default(120),
});

export type Env = z.infer<typeof envSchema> & { warnings: string[] };

export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const env: Env = { ...parsed.data, warnings: [] };
  if (env.DEFAULT_GATEWAY_SECRET === LEAKED_DEFAULT_SECRET) {
    env.warnings.push('DEFAULT_GATEWAY_SECRET is the public example value; ignoring it. Generate your own (openssl rand -hex 32).');
    env.DEFAULT_GATEWAY_SECRET = '';
  }
  if (raw.API_KEYS) {
    env.warnings.push('API_KEYS is no longer used. Create a key per project: npm run cli -- key create --project <id> --name <where it is used>');
  }
  return env;
}
