package database

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/birrsync/birrsync-server/internal/config"
)

// InitDB initializes PostgreSQL connection pool and runs schema migrations
func InitDB(cfg config.Config) (*sql.DB, error) {
	db, err := sql.Open("pgx", cfg.DatabaseURL)
	if err != nil {
		return nil, fmt.Errorf("failed to open database connection: %w", err)
	}

	db.SetMaxOpenConns(25)
	db.SetMaxIdleConns(10)
	db.SetConnMaxLifetime(5 * time.Minute)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := db.PingContext(ctx); err != nil {
		log.Printf("[DB WARNING] Failed to ping database: %v. Running in offline/unmigrated mode if mock.", err)
		return db, err
	}

	log.Println("[DB] Connected to PostgreSQL. Running migrations...")
	if err := Migrate(db, cfg); err != nil {
		return nil, fmt.Errorf("migration failed: %w", err)
	}

	return db, nil
}

// Migrate executes idempotent schema definitions and seeds default credentials
func Migrate(db *sql.DB, cfg config.Config) error {
	schema := `
	CREATE TABLE IF NOT EXISTS gateways (
		id VARCHAR(64) PRIMARY KEY,
		name VARCHAR(128) NOT NULL,
		secret_key VARCHAR(128) NOT NULL,
		last_heartbeat TIMESTAMP WITH TIME ZONE,
		battery_level INT,
		is_online BOOLEAN DEFAULT true,
		created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
	);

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
	);

	CREATE INDEX IF NOT EXISTS idx_transactions_search ON transactions(phone_suffix, amount, status, created_at);
	CREATE INDEX IF NOT EXISTS idx_transactions_ref ON transactions(transaction_id);
	CREATE INDEX IF NOT EXISTS idx_transactions_created_at ON transactions(created_at);

	CREATE TABLE IF NOT EXISTS webhooks (
		id SERIAL PRIMARY KEY,
		app_id VARCHAR(64) NOT NULL,
		target_url TEXT NOT NULL,
		secret_key VARCHAR(128) NOT NULL,
		is_active BOOLEAN DEFAULT true,
		created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
	);
	`

	if _, err := db.Exec(schema); err != nil {
		return fmt.Errorf("schema execution failed: %w", err)
	}

	// Projects: every phone, payment, webhook and API key belongs to one. A key can only see and claim
	// its own project's payments. Data from before projects existed moves into "default".
	projects := `
	CREATE TABLE IF NOT EXISTS projects (
		id VARCHAR(64) PRIMARY KEY,
		name VARCHAR(128) NOT NULL,
		created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
	);
	INSERT INTO projects (id, name) VALUES ('default', 'Default project') ON CONFLICT (id) DO NOTHING;

	ALTER TABLE gateways ADD COLUMN IF NOT EXISTS project_id VARCHAR(64) REFERENCES projects(id) ON DELETE CASCADE;
	UPDATE gateways SET project_id = 'default' WHERE project_id IS NULL;
	ALTER TABLE gateways ALTER COLUMN project_id SET NOT NULL;

	ALTER TABLE transactions ADD COLUMN IF NOT EXISTS project_id VARCHAR(64) REFERENCES projects(id) ON DELETE CASCADE;
	UPDATE transactions t SET project_id = COALESCE((SELECT g.project_id FROM gateways g WHERE g.id = t.gateway_id), 'default') WHERE t.project_id IS NULL;
	ALTER TABLE transactions ALTER COLUMN project_id SET NOT NULL;
	ALTER TABLE transactions ADD COLUMN IF NOT EXISTS claimed_by_key_id VARCHAR(32);
	CREATE INDEX IF NOT EXISTS idx_transactions_project ON transactions(project_id, status, created_at);

	ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS project_id VARCHAR(64) REFERENCES projects(id) ON DELETE CASCADE;
	UPDATE webhooks SET project_id = 'default' WHERE project_id IS NULL;
	ALTER TABLE webhooks ALTER COLUMN project_id SET NOT NULL;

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
	);
	CREATE INDEX IF NOT EXISTS idx_api_keys_project ON api_keys(project_id);
	`
	if _, err := db.Exec(projects); err != nil {
		return fmt.Errorf("projects migration failed: %w", err)
	}

	// Older versions shipped one public example secret. A phone still using it could be impersonated
	// by anyone, so it is switched off until it gets a new secret (gateway create).
	if res, err := db.Exec(`UPDATE gateways SET secret_key = 'disabled-' || md5(random()::text), is_online = false WHERE secret_key = 'birrsync_secret_live_key_2026'`); err == nil {
		if n, _ := res.RowsAffected(); n > 0 {
			log.Printf("[SECURITY] Disabled %d gateway(s) that used the public example secret. Register the phone again: birrsync-server gateway create --project <id>", n)
		}
	}

	// Seed default gateway if provided and table is empty
	if cfg.DefaultGatewayID != "" && cfg.DefaultGatewaySecret != "" {
		seedQuery := `
		INSERT INTO gateways (id, name, secret_key, is_online, project_id)
		VALUES ($1, $2, $3, true, 'default')
		ON CONFLICT (id) DO NOTHING;
		`
		if _, err := db.Exec(seedQuery, cfg.DefaultGatewayID, "Default Merchant Phone", cfg.DefaultGatewaySecret); err != nil {
			log.Printf("[DB WARNING] Failed to seed default gateway: %v", err)
		} else {
			log.Printf("[DB] Initialized default gateway '%s'", cfg.DefaultGatewayID)
		}
	}

	log.Println("[DB] Schema migrations applied successfully.")
	return nil
}
