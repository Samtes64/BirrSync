import type { MigrationInterface, QueryRunner } from 'typeorm';
import { LEAKED_DEFAULT_SECRET } from '../../config/env.js';

/**
 * Older versions shipped one public example secret. A phone still using it could be impersonated by anyone,
 * so it is switched off until it is registered again (cli gateway create).
 */
export class DisableLeakedSecret1767400000001 implements MigrationInterface {
  name = 'DisableLeakedSecret1767400000001';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`UPDATE gateways SET secret_key = 'disabled-' || md5(random()::text), is_online = false WHERE secret_key = $1`, [LEAKED_DEFAULT_SECRET]);
  }

  public async down(): Promise<void> {
    // Nothing to restore: the old secret must never work again.
  }
}
