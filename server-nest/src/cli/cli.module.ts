import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ConfigModule } from '../config/config.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { GatewaysModule } from '../gateways/gateways.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { WebhooksModule } from '../webhooks/webhooks.module.js';
import { CliService } from './cli.service.js';

/** Everything the admin commands need, and no HTTP server. */
@Module({ imports: [ConfigModule, DatabaseModule, ProjectsModule, AuthModule, GatewaysModule, WebhooksModule], providers: [CliService] })
export class CliModule {}
