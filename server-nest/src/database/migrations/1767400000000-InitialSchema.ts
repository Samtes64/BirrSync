import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The BirrSync schema, identical to server-go's. Every statement is idempotent, so this runs cleanly on an empty
 * database and on one server-go already created (including one from before projects existed: its phones,
 * payments and webhooks move into the "default" project).
 */
export class InitialSchema1767400000000 implements MigrationInterface {
  name = 'InitialSchema1767400000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS gateways (
        id VARCHAR(64) PRIMARY KEY,
        name VARCHAR(128) NOT NULL,
        secret_key VARCHAR(128) NOT NULL,
        last_heartbeat TIMESTAMP WITH TIME ZONE,
        battery_level INT,
        is_online BOOLEAN DEFAULT true,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      )`);
    await q.query(`
      CREATE TABLE IF NOT EXISTS transactions (
        id SERIAL PRIMARY KEY,
        gateway_id VARCHAR(64) REFERENCES gateways(id) ON DELETE SET NULL,
        transaction_id VARCHAR(64) UNIQUE NOT NULL,
        provider VARCHAR(32) NOT NULL,
        amount NUMERIC(12, 2) NOT NULL,
        masked_phone VARCHAR(32),
        phone_suffix VARCHAR(8),
        sender_name VARCHAR(128),
        raw_text TEXT NOT NULL,
        status VARCHAR(20) DEFAULT 'UNCLAIMED',
        claimed_by_app_id VARCHAR(64),
        claimed_by_user_id VARCHAR(64),
        claimed_at TIMESTAMP WITH TIME ZONE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      )`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_transactions_search ON transactions(phone_suffix, amount, status, created_at)`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_transactions_ref ON transactions(transaction_id)`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_transactions_created_at ON transactions(created_at)`);
    await q.query(`
      CREATE TABLE IF NOT EXISTS webhooks (
        id SERIAL PRIMARY KEY,
        app_id VARCHAR(64) NOT NULL,
        target_url TEXT NOT NULL,
        secret_key VARCHAR(128) NOT NULL,
        is_active BOOLEAN DEFAULT true,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      )`);

    // Projects
    await q.query(`
      CREATE TABLE IF NOT EXISTS projects (
        id VARCHAR(64) PRIMARY KEY,
        name VARCHAR(128) NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      )`);
    await q.query(`INSERT INTO projects (id, name) VALUES ('default', 'Default project') ON CONFLICT (id) DO NOTHING`);

    await q.query(`ALTER TABLE gateways ADD COLUMN IF NOT EXISTS project_id VARCHAR(64) REFERENCES projects(id) ON DELETE CASCADE`);
    await q.query(`UPDATE gateways SET project_id = 'default' WHERE project_id IS NULL`);
    await q.query(`ALTER TABLE gateways ALTER COLUMN project_id SET NOT NULL`);

    await q.query(`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS project_id VARCHAR(64) REFERENCES projects(id) ON DELETE CASCADE`);
    await q.query(`UPDATE transactions t SET project_id = COALESCE((SELECT g.project_id FROM gateways g WHERE g.id = t.gateway_id), 'default') WHERE t.project_id IS NULL`);
    await q.query(`ALTER TABLE transactions ALTER COLUMN project_id SET NOT NULL`);
    await q.query(`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS claimed_by_key_id VARCHAR(32)`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_transactions_project ON transactions(project_id, status, created_at)`);

    await q.query(`ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS project_id VARCHAR(64) REFERENCES projects(id) ON DELETE CASCADE`);
    await q.query(`UPDATE webhooks SET project_id = 'default' WHERE project_id IS NULL`);
    await q.query(`ALTER TABLE webhooks ALTER COLUMN project_id SET NOT NULL`);

    await q.query(`
      CREATE TABLE IF NOT EXISTS api_keys (
        id VARCHAR(32) PRIMARY KEY,
        project_id VARCHAR(64) NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name VARCHAR(128) NOT NULL,
        key_hash CHAR(64) NOT NULL,
        scopes TEXT[] NOT NULL,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        last_used_at TIMESTAMP WITH TIME ZONE,
        expires_at TIMESTAMP WITH TIME ZONE,
        revoked_at TIMESTAMP WITH TIME ZONE
      )`);
    await q.query(`CREATE INDEX IF NOT EXISTS idx_api_keys_project ON api_keys(project_id)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Drops everything, also tables server-go created: only for a disposable database.
    await q.query(`DROP TABLE IF EXISTS api_keys, webhooks, transactions, gateways, projects`);
  }
}
