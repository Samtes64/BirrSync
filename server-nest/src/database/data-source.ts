import type { DataSourceOptions } from 'typeorm';
import type { Env } from '../config/env.js';
import { ENTITIES } from './entities/index.js';
import { InitialSchema1767400000000 } from './migrations/1767400000000-InitialSchema.js';
import { DisableLeakedSecret1767400000001 } from './migrations/1767400000001-DisableLeakedSecret.js';

export const MIGRATIONS = [InitialSchema1767400000000, DisableLeakedSecret1767400000001];

export function dataSourceOptions(env: Env): DataSourceOptions {
  return {
    type: 'postgres',
    url: env.DATABASE_URL,
    ssl: env.DATABASE_SSL ? { rejectUnauthorized: true } : false,
    entities: ENTITIES,
    migrations: MIGRATIONS,
    migrationsTableName: 'birrsync_migrations',
    migrationsTransactionMode: 'each',
    synchronize: false, // the schema is owned by migrations
    logging: env.NODE_ENV === 'development' ? ['error', 'warn', 'migration'] : ['error'],
    maxQueryExecutionTime: 500,
    extra: { max: 25, idleTimeoutMillis: 30_000, application_name: 'birrsync-nest' },
  };
}
