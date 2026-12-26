package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"
)

var slugPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{1,63}$`)

// Store keeps projects, their phones (gateways) and API keys in Postgres.
type Store struct {
	DB *sql.DB

	mu       sync.Mutex
	lastSeen map[string]time.Time // last_used_at is written at most once a minute per key
}

func NewStore(db *sql.DB) *Store { return &Store{DB: db, lastSeen: map[string]time.Time{}} }

// Authenticate turns a presented key into a Principal, or ErrInvalidKey.
func (s *Store) Authenticate(ctx context.Context, key string) (Principal, error) {
	id, err := ParseKey(key)
	if err != nil || s.DB == nil {
		return Principal{}, ErrInvalidKey
	}
	var p Principal
	var hash string
	var scopes string
	var expires, revoked sql.NullTime
	err = s.DB.QueryRowContext(ctx, `
		SELECT k.project_id, k.id, k.name, k.key_hash, array_to_string(k.scopes, ','), k.expires_at, k.revoked_at
		FROM api_keys k WHERE k.id = $1`, id).Scan(&p.ProjectID, &p.KeyID, &p.KeyName, &hash, &scopes, &expires, &revoked)
	// Compare even when the row is missing, so timing does not reveal which IDs exist.
	if !SameHash(hash, HashKey(key)) || err != nil {
		return Principal{}, ErrInvalidKey
	}
	now := time.Now()
	if revoked.Valid || (expires.Valid && now.After(expires.Time)) {
		return Principal{}, ErrInvalidKey
	}
	p.Scopes = strings.Split(scopes, ",")
	s.touch(p.KeyID, now)
	return p, nil
}

func (s *Store) touch(id string, now time.Time) {
	s.mu.Lock()
	last := s.lastSeen[id]
	if now.Sub(last) < time.Minute {
		s.mu.Unlock()
		return
	}
	s.lastSeen[id] = now
	s.mu.Unlock()
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_, _ = s.DB.ExecContext(ctx, `UPDATE api_keys SET last_used_at = NOW() WHERE id = $1`, id)
	}()
}

// ---------------------------------------------------------------- management (CLI)

type Project struct {
	ID        string
	Name      string
	CreatedAt time.Time
}

func (s *Store) CreateProject(ctx context.Context, id, name string) error {
	if !slugPattern.MatchString(id) {
		return fmt.Errorf("project id must be 2-64 lowercase letters, digits, - or _ (got %q)", id)
	}
	if name == "" {
		name = id
	}
	res, err := s.DB.ExecContext(ctx, `INSERT INTO projects (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`, id, name)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("project %q already exists", id)
	}
	return nil
}

func (s *Store) ListProjects(ctx context.Context) ([]Project, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id, name, created_at FROM projects ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Project
	for rows.Next() {
		var p Project
		if err := rows.Scan(&p.ID, &p.Name, &p.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) projectExists(ctx context.Context, id string) error {
	var one int
	if err := s.DB.QueryRowContext(ctx, `SELECT 1 FROM projects WHERE id = $1`, id).Scan(&one); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("no project %q (create it with: project create %s)", id, id)
		}
		return err
	}
	return nil
}

// CreateGateway registers a phone for a project and returns its signing secret (shown once).
func (s *Store) CreateGateway(ctx context.Context, projectID, id, name string) (string, error) {
	if err := s.projectExists(ctx, projectID); err != nil {
		return "", err
	}
	if !slugPattern.MatchString(id) {
		return "", fmt.Errorf("gateway id must be 2-64 lowercase letters, digits, - or _ (got %q)", id)
	}
	secret, err := NewSecret()
	if err != nil {
		return "", err
	}
	if name == "" {
		name = id
	}
	res, err := s.DB.ExecContext(ctx, `INSERT INTO gateways (id, name, secret_key, project_id, is_online) VALUES ($1, $2, $3, $4, false) ON CONFLICT (id) DO NOTHING`, id, name, secret, projectID)
	if err != nil {
		return "", err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return "", fmt.Errorf("gateway %q already exists", id)
	}
	return secret, nil
}

type KeyInfo struct {
	ID         string
	ProjectID  string
	Name       string
	Scopes     []string
	CreatedAt  time.Time
	LastUsedAt *time.Time
	ExpiresAt  *time.Time
	RevokedAt  *time.Time
}

// CreateKey makes a key for a project. The returned key is never stored and cannot be shown again.
func (s *Store) CreateKey(ctx context.Context, projectID, name string, scopes []string, ttl time.Duration) (key string, info KeyInfo, err error) {
	if err = s.projectExists(ctx, projectID); err != nil {
		return
	}
	if strings.TrimSpace(name) == "" {
		err = errors.New("give the key a name that says where it is used, e.g. --name \"shop backend (production)\"")
		return
	}
	if scopes, err = NormalizeScopes(scopes); err != nil {
		return
	}
	key, id, hash, err := NewKey()
	if err != nil {
		return
	}
	var expires *time.Time
	if ttl > 0 {
		t := time.Now().Add(ttl)
		expires = &t
	}
	_, err = s.DB.ExecContext(ctx, `INSERT INTO api_keys (id, project_id, name, key_hash, scopes, expires_at) VALUES ($1, $2, $3, $4, string_to_array($5, ','), $6)`,
		id, projectID, strings.TrimSpace(name), hash, strings.Join(scopes, ","), expires)
	if err != nil {
		return "", KeyInfo{}, err
	}
	return key, KeyInfo{ID: id, ProjectID: projectID, Name: strings.TrimSpace(name), Scopes: scopes, CreatedAt: time.Now(), ExpiresAt: expires}, nil
}

func (s *Store) ListKeys(ctx context.Context, projectID string) ([]KeyInfo, error) {
	q := `SELECT id, project_id, name, array_to_string(scopes, ','), created_at, last_used_at, expires_at, revoked_at FROM api_keys`
	args := []interface{}{}
	if projectID != "" {
		q += ` WHERE project_id = $1`
		args = append(args, projectID)
	}
	rows, err := s.DB.QueryContext(ctx, q+` ORDER BY created_at`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []KeyInfo
	for rows.Next() {
		var k KeyInfo
		var scopes string
		var used, exp, rev sql.NullTime
		if err := rows.Scan(&k.ID, &k.ProjectID, &k.Name, &scopes, &k.CreatedAt, &used, &exp, &rev); err != nil {
			return nil, err
		}
		k.Scopes = strings.Split(scopes, ",")
		k.LastUsedAt, k.ExpiresAt, k.RevokedAt = ptr(used), ptr(exp), ptr(rev)
		out = append(out, k)
	}
	return out, rows.Err()
}

func ptr(t sql.NullTime) *time.Time {
	if !t.Valid {
		return nil
	}
	return &t.Time
}

// RevokeKey stops a key working at once.
func (s *Store) RevokeKey(ctx context.Context, id string) error {
	res, err := s.DB.ExecContext(ctx, `UPDATE api_keys SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL`, strings.TrimPrefix(id, keyPrefix))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("no active key %q", id)
	}
	return nil
}

// RotateKey issues a replacement with the same project, name and scopes. The old key keeps working
// for the grace period (0 = stops now), so a deploy can switch keys with no failed requests.
func (s *Store) RotateKey(ctx context.Context, id string, grace time.Duration) (string, KeyInfo, error) {
	var projectID, name, scopes string
	err := s.DB.QueryRowContext(ctx, `SELECT project_id, name, array_to_string(scopes, ',') FROM api_keys WHERE id = $1 AND revoked_at IS NULL`, id).Scan(&projectID, &name, &scopes)
	if err != nil {
		return "", KeyInfo{}, fmt.Errorf("no active key %q", id)
	}
	key, info, err := s.CreateKey(ctx, projectID, name, strings.Split(scopes, ","), 0)
	if err != nil {
		return "", KeyInfo{}, err
	}
	if grace <= 0 {
		_, err = s.DB.ExecContext(ctx, `UPDATE api_keys SET revoked_at = NOW() WHERE id = $1`, id)
	} else {
		_, err = s.DB.ExecContext(ctx, `UPDATE api_keys SET expires_at = LEAST(COALESCE(expires_at, 'infinity'), NOW() + $2 * INTERVAL '1 second') WHERE id = $1`, id, int64(grace.Seconds()))
	}
	return key, info, err
}
