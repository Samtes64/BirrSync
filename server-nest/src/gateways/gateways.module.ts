import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module.js';
import { Gateway } from '../database/entities/index.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { GatewaySignatureGuard } from './gateway-signature.guard.js';
import { GatewaysController } from './gateways.controller.js';
import { GatewaysService } from './gateways.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([Gateway]), ProjectsModule, AuthModule],
  controllers: [GatewaysController],
  providers: [GatewaysService, GatewaySignatureGuard],
  exports: [GatewaysService, GatewaySignatureGuard],
})
export class GatewaysModule {}
