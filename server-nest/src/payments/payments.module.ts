import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { Transaction } from '../database/entities/index.js';
import { GatewaysModule } from '../gateways/gateways.module.js';
import { WebhooksModule } from '../webhooks/webhooks.module.js';
import { GatewayIngestController } from './gateway-ingest.controller.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([Transaction]), AuthModule, GatewaysModule, WebhooksModule],
  controllers: [PaymentsController, GatewayIngestController],
  providers: [PaymentsService],
})
export class PaymentsModule {}
