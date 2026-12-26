import 'reflect-metadata';
import './load-env.js';
import { NestFactory } from '@nestjs/core';
import { CliModule } from './cli/cli.module.js';
import { CliService, USAGE } from './cli/cli.service.js';

/**
 * Admin commands: node dist/cli.js <group> <action> ... (npm run cli -- key create ...).
 * There is deliberately no HTTP admin API: whoever can run this next to the database is the admin.
 */
async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') {
    process.stdout.write(USAGE);
    return 0;
  }
  const app = await NestFactory.createApplicationContext(CliModule, { logger: ['error'] });
  try {
    return await app.get(CliService).run(argv, (s) => process.stdout.write(s), (s) => process.stderr.write(s));
  } finally {
    await app.close();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`error: ${(e as Error).message}\n`);
    process.exitCode = 1;
  },
);
