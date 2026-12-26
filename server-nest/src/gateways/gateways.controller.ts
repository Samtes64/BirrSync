import { Controller, Get } from '@nestjs/common';
import { SCOPES } from '../auth/api-key.util.js';
import { ApiKeyAuth, CurrentPrincipal } from '../auth/api-key.guard.js';
import type { Principal } from '../auth/principal.js';
import { GatewaysService } from './gateways.service.js';

/** The caller's project's phones. */
@Controller({ path: 'gateways', version: '1' })
export class GatewaysController {
  constructor(private readonly gateways: GatewaysService) {}

  @ApiKeyAuth(SCOPES.readGateways)
  @Get()
  async list(@CurrentPrincipal() p: Principal) {
    return (await this.gateways.listForProject(p.projectId)).map((g) => ({
      id: g.id,
      name: g.name,
      last_heartbeat: g.lastHeartbeat?.toISOString() ?? null,
      battery_level: g.batteryLevel,
      is_online: g.isOnline,
      created_at: g.createdAt.toISOString(),
    }));
  }
}
