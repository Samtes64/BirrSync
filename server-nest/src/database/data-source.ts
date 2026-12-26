import type { DataSourceOptions } from 'typeorm';
import type { Env } from '../config/env.js';
import { SUPABASE_ROOT_CA } from './supabase-ca.js';
import { ENTITIES } from './entities/index.js';
import { InitialSchema1767400000000 } from './migrations/1767400000000-InitialSchema.js';
import { DisableLeakedSecret1767400000001 } from './migrations/1767400000001-DisableLeakedSecret.js';

export const MIGRATIONS = [InitialSchema1767400000000, DisableLeakedSecret1767400000001];

export function dataSourceOptions(env: Env): DataSourceOptions {
  return {
    type: 'postgres',
    url: env.DATABASE_URL,
    ssl: env.DATABASE_SSL ? { rejectUnauthorized: true, ...caFor(env) } : false,
    entities: ENTITIES,
    migrations: MIGRATIONS,
    migrationsTableName: 'birrsync_migrations',
    migrationsTransactionMode: 'each',
    synchronize: false, // the schema is owned by migrations
    logging: env.NODE_ENV === 'development' ? ['error', 'warn', 'migration'] : ['error'],
    maxQueryExecutionTime: 500,
    extra: { max: env.DATABASE_POOL_MAX, idleTimeoutMillis: 30_000, application_name: 'birrsync-nest' },
  };
}

/** Pasted PEM (literal "\\n" allowed), or Supabase's root CA when the database is on Supabase. */
function caFor(env: Env): { ca?: string } {
  if (env.DATABASE_SSL_CA.trim()) return { ca: env.DATABASE_SSL_CA.trim().replace(/\\n/g, '\n') };
  let host = '';
  try {
    host = new URL(env.DATABASE_URL).hostname;
  } catch {
    /* validated elsewhere */
  }
  return /\.supabase\.(com|co)$/.test(host) ? { ca: SUPABASE_ROOT_CA } : {};
}
