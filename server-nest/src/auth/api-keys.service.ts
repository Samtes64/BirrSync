import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { ApiKey } from '../database/entities/index.js';
import { ProjectsService } from '../projects/projects.service.js';
import { InvalidKeyError, hashKey, newKey, normalizeScopes, parseKey, sameHash } from './api-key.util.js';
import type { Principal } from './principal.js';

/** A hash no real key has, compared when the id is unknown so timing does not reveal which ids exist. */
const NO_KEY_HASH = '0'.repeat(64);

@Injectable()
export class ApiKeysService {
  private readonly logger = new Logger(ApiKeysService.name);
  /** last_used_at is written at most once a minute per key. */
  private readonly lastTouched = new Map<string, number>();

  constructor(
    @InjectRepository(ApiKey) private readonly keys: Repository<ApiKey>,
    private readonly projects: ProjectsService,
  ) {}

  /** Turns a presented key into a Principal, or throws InvalidKeyError. */
  async authenticate(key: string): Promise<Principal> {
    let id: string;
    try {
      id = parseKey(key);
    } catch {
      throw new InvalidKeyError();
    }
    const row = await this.keys.createQueryBuilder('k').addSelect('k.keyHash').where('k.id = :id', { id }).getOne();
    const matches = sameHash(row?.keyHash ?? NO_KEY_HASH, hashKey(key));
    const now = new Date();
    if (!row || !matches || row.revokedAt || (row.expiresAt && now > row.expiresAt)) throw new InvalidKeyError();
    this.touch(row.id, now.getTime());
    return { projectId: row.projectId, keyId: row.id, keyName: row.name, scopes: row.scopes };
  }

  private touch(id: string, now: number): void {
    if (now - (this.lastTouched.get(id) ?? 0) < 60_000) return;
    this.lastTouched.set(id, now);
    this.keys.update(id, { lastUsedAt: new Date(now) }).catch((e: unknown) => this.logger.warn(`last_used_at for ${id}: ${String(e)}`));
  }

  /** Creates a key. The returned key is never stored and cannot be shown again. */
  async create(projectId: string, name: string, scopes: readonly string[], ttlMs = 0): Promise<{ key: string; info: ApiKey }> {
    await this.projects.mustExist(projectId);
    if (!name.trim()) throw new Error('give the key a name that says where it is used, e.g. --name "shop backend (production)"');
    const normalized = normalizeScopes(scopes);
    const { key, id, hash } = newKey();
    const info = this.keys.create({ id, projectId, name: name.trim(), keyHash: hash, scopes: normalized, expiresAt: ttlMs > 0 ? new Date(Date.now() + ttlMs) : null });
    await this.keys.insert(info);
    return { key, info: await this.keys.findOneByOrFail({ id }) };
  }

  list(projectId?: string): Promise<ApiKey[]> {
    return this.keys.find({ where: projectId ? { projectId } : {}, order: { createdAt: 'ASC' } });
  }

  /** Stops a key working at once. */
  async revoke(id: string): Promise<void> {
    const res = await this.keys.update({ id, revokedAt: IsNull() }, { revokedAt: new Date() });
    if (!res.affected) throw new Error(`no active key "${id}"`);
  }

  /**
   * Issues a replacement with the same project, name and scopes. The old key keeps working for the grace period
   * (0 = stops now), so a deploy can switch keys with no failed requests.
   */
  async rotate(id: string, graceMs: number): Promise<{ key: string; info: ApiKey }> {
    const old = await this.keys.findOneBy({ id, revokedAt: IsNull() });
    if (!old) throw new Error(`no active key "${id}"`);
    const fresh = await this.create(old.projectId, old.name, old.scopes);
    if (graceMs <= 0) await this.keys.update(id, { revokedAt: new Date() });
    else {
      const until = new Date(Date.now() + graceMs);
      await this.keys.update(id, { expiresAt: old.expiresAt && old.expiresAt < until ? old.expiresAt : until });
    }
    return fresh;
  }
}
