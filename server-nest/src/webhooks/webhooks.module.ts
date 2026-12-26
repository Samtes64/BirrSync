import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Webhook } from '../database/entities/index.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { TelegramService } from './telegram.service.js';
import { WebhooksService } from './webhooks.service.js';

@Module({ imports: [TypeOrmModule.forFeature([Webhook]), ProjectsModule], providers: [WebhooksService, TelegramService], exports: [WebhooksService] })
export class WebhooksModule {}
