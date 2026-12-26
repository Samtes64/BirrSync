import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { newSecret, SLUG } from '../auth/api-key.util.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { Gateway } from '../database/entities/index.js';
import { ProjectsService } from '../projects/projects.service.js';

@Injectable()
export class GatewaysService implements OnApplicationBootstrap {
  private readonly logger = new Logger(GatewaysService.name);

  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectRepository(Gateway) private readonly gateways: Repository<Gateway>,
    private readonly projects: ProjectsService,
  ) {}

  /** Optional phone from DEFAULT_GATEWAY_ID/SECRET, in the "default" project (as server-go does). */
  async onApplicationBootstrap(): Promise<void> {
    for (const w of this.env.warnings) this.logger.warn(w);
    const { DEFAULT_GATEWAY_ID: id, DEFAULT_GATEWAY_SECRET: secret } = this.env;
    if (!id || !secret) return;
    await this.gateways.createQueryBuilder().insert().values({ id, name: 'Default Merchant Phone', secretKey: secret, isOnline: true, projectId: 'default' }).orIgnore().execute();
  }

  /** The signing secret of a phone, or null. */
  async secretFor(id: string): Promise<string | null> {
    const g = await this.gateways.createQueryBuilder('g').addSelect('g.secretKey').where('g.id = :id', { id }).getOne();
    return g?.secretKey ?? null;
  }

  async projectOf(id: string): Promise<string | null> {
    return (await this.gateways.findOne({ where: { id }, select: { projectId: true } }))?.projectId ?? null;
  }

  /** Registers a phone for a project and returns its signing secret (shown once). */
  async create(projectId: string, id: string, name?: string): Promise<string> {
    await this.projects.mustExist(projectId);
    if (!SLUG.test(id)) throw new Error(`gateway id must be 2-64 lowercase letters, digits, - or _ (got "${id}")`);
    const secret = newSecret();
    const res = await this.gateways.createQueryBuilder().insert().values({ id, name: name?.trim() || id, secretKey: secret, projectId, isOnline: false }).orIgnore().returning(['id']).execute();
    if (!res.raw?.length) throw new Error(`gateway "${id}" already exists`);
    return secret;
  }

  async heartbeat(id: string, batteryLevel?: number): Promise<void> {
    await this.gateways.update(id, {
      lastHeartbeat: new Date(),
      isOnline: true,
      ...(batteryLevel && batteryLevel > 0 ? { batteryLevel: Math.min(100, Math.round(batteryLevel)) } : {}),
    });
  }

  listForProject(projectId: string): Promise<Gateway[]> {
    return this.gateways.find({ where: { projectId }, order: { createdAt: 'ASC' } });
  }
}
