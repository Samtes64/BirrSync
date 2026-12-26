import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

export const VERSION = '2.1.0';

@Controller({ version: VERSION_NEUTRAL })
export class HealthController {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  @Get()
  root() {
    return { service: 'BirrSync Gateway Engine', version: VERSION, status: 'running', docs: 'https://github.com/Samtes64/BirrSync' };
  }

  @Get('healthz')
  async health() {
    const database = await this.ds
      .query('SELECT 1')
      .then(() => 'connected')
      .catch(() => 'unreachable');
    return { status: 'healthy', service: 'birrsync-gateway', version: VERSION, database, timestamp: new Date().toISOString() };
  }
}
