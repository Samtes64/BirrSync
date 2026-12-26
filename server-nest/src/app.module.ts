import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { GatewaysModule } from './gateways/gateways.module.js';
import { HealthController } from './health/health.controller.js';
import { PaymentsModule } from './payments/payments.module.js';

@Module({
  imports: [ConfigModule, DatabaseModule, GatewaysModule, PaymentsModule],
  controllers: [HealthController],
})
export class AppModule {}
