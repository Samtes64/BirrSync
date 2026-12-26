import { type INestApplication, StandardSchemaValidationPipe, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { AllExceptionsFilter } from './common/all-exceptions.filter.js';
import { ENV } from './config/config.module.js';
import type { Env } from './config/env.js';

/** Builds the configured app without listening, so the server and the e2e tests share it. */
export async function createApp(): Promise<INestApplication> {
  // rawBody: phones sign the exact bytes they send (GatewaySignatureGuard).
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, bufferLogs: true });
  const env = app.get<Env>(ENV);

  app.disable('x-powered-by');
  app.use(helmet());
  app.useBodyParser('json', { limit: '64kb' });
  const allowed = new Set(env.CORS_ORIGINS.map((o) => o.replace(/\/$/, '')));
  app.enableCors({
    // Browsers only from CORS_ORIGINS (none by default); server-to-server calls are unaffected.
    origin: (origin, cb) => cb(null, origin !== undefined && allowed.has(origin)),
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key'],
    maxAge: 600,
  });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();
  return app;
}
