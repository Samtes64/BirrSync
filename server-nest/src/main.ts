import 'reflect-metadata';
import './load-env.js';
import { Logger } from '@nestjs/common';
import type { Server } from 'node:http';
import { createApp } from './app.factory.js';
import { ENV } from './config/config.module.js';
import type { Env } from './config/env.js';
import { VERSION } from './health/health.controller.js';

async function bootstrap(): Promise<void> {
  const app = await createApp();
  const env = app.get<Env>(ENV);
  const server = app.getHttpServer() as Server;
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 60_000;
  await app.listen(env.PORT, '0.0.0.0');
  new Logger('BirrSync').log(`BirrSync ${VERSION} (NestJS) listening on http://0.0.0.0:${env.PORT}`);
}

bootstrap().catch((e: unknown) => {
  new Logger('BirrSync').error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
