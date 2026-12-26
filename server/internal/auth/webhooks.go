package auth

import (
	"context"
	"fmt"
	"net/url"
	"strings"
	"time"
)

type WebhookInfo struct {
	ID        int
	ProjectID string
	URL       string
	Active    bool
	CreatedAt time.Time
}

// CreateWebhook registers an endpoint that hears about the project's payments, and returns its signing secret
// (shown once). https only; plain http for localhost, or anywhere with allowHTTP (local testing).
func (s *Store) CreateWebhook(ctx context.Context, projectID, rawURL string, allowHTTP bool) (int, string, error) {
	if err := s.projectExists(ctx, projectID); err != nil {
		return 0, "", err
	}
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Host == "" || (u.Scheme != "https" && !(u.Scheme == "http" && (allowHTTP || u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1"))) {
		return 0, "", fmt.Errorf("webhook URL must be https:// (http:// only for localhost), got %q", rawURL)
	}
	secret, err := NewSecret()
	if err != nil {
		return 0, "", err
	}
	secret = "whsec_" + secret
	var id int
	err = s.DB.QueryRowContext(ctx, `INSERT INTO webhooks (app_id, target_url, secret_key, project_id) VALUES ($1, $2, $3, $1) RETURNING id`, projectID, u.String(), secret).Scan(&id)
	return id, secret, err
}

func (s *Store) ListWebhooks(ctx context.Context, projectID string) ([]WebhookInfo, error) {
	q := `SELECT id, project_id, target_url, is_active, created_at FROM webhooks`
	args := []interface{}{}
	if projectID != "" {
		q += ` WHERE project_id = $1`
		args = append(args, projectID)
	}
	rows, err := s.DB.QueryContext(ctx, q+` ORDER BY id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []WebhookInfo
	for rows.Next() {
		var w WebhookInfo
		if err := rows.Scan(&w.ID, &w.ProjectID, &w.URL, &w.Active, &w.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, w)
	}
	return out, rows.Err()
}

func (s *Store) DeleteWebhook(ctx context.Context, id int) error {
	res, err := s.DB.ExecContext(ctx, `DELETE FROM webhooks WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("no webhook %d", id)
	}
	return nil
}
