import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { validateEnv } from '../config/env.js';
import { dataSourceOptions } from './data-source.js';

/** npm run migration:run | migration:revert (the server also applies pending migrations when it starts). */
const ds = new DataSource(dataSourceOptions(validateEnv(process.env)));
await ds.initialize();
try {
  if (process.argv[2] === 'revert') {
    await ds.undoLastMigration({ transaction: 'each' });
    console.log('Reverted the last migration.');
  } else {
    const done = await ds.runMigrations({ transaction: 'each' });
    console.log(done.length ? `Applied: ${done.map((m) => m.name).join(', ')}` : 'Database is up to date.');
  }
} finally {
  await ds.destroy();
}
