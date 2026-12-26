import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ApiKey } from '../database/entities/index.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { ApiKeyGuard, KEY_RATE_LIMITER } from './api-key.guard.js';
import { ApiKeysService } from './api-keys.service.js';
import { RateLimiter } from './rate-limiter.js';

@Module({
  imports: [TypeOrmModule.forFeature([ApiKey]), ProjectsModule],
  providers: [
    ApiKeysService,
    ApiKeyGuard,
    { provide: KEY_RATE_LIMITER, inject: [ENV], useFactory: (env: Env) => new RateLimiter(env.VERIFY_RATE_PER_MIN) },
  ],
  exports: [ApiKeysService, ApiKeyGuard, KEY_RATE_LIMITER],
})
export class AuthModule {}
