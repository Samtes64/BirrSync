import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import type { z } from 'zod';
import { CurrentGateway, GatewaySignatureGuard } from '../gateways/gateway-signature.guard.js';
import { GatewaysService } from '../gateways/gateways.service.js';
import { heartbeatSchema, ingestSchema, type IngestInput } from './payments.schemas.js';
import { PaymentsService } from './payments.service.js';

/** Called by the phone app (signed). Replies 200, which the app expects. */
@Controller({ path: 'gateway', version: '1' })
@UseGuards(GatewaySignatureGuard)
export class GatewayIngestController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly gateways: GatewaysService,
  ) {}

  @Post('ingest')
  @HttpCode(200)
  ingest(@CurrentGateway() gatewayId: string, @Body({ schema: ingestSchema }) body: IngestInput) {
    return this.payments.ingest(gatewayId, body);
  }

  @Post('heartbeat')
  @HttpCode(200)
  async heartbeat(@CurrentGateway() gatewayId: string, @Body({ schema: heartbeatSchema }) body: z.infer<typeof heartbeatSchema>) {
    await this.gateways.heartbeat(gatewayId, body.battery_level);
    return { success: true, gateway_id: gatewayId, server_time: new Date().toISOString() };
  }
}

