package services

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"time"

	"github.com/birrsync/birrsync-server/internal/models"
)

type WebhookDispatcher interface {
	Dispatch(event string, txn *models.Transaction)
}

type WebhookService struct {
	db     *sql.DB
	client *http.Client
}

func NewWebhookService(db *sql.DB) *WebhookService {
	return &WebhookService{
		db: db,
		client: &http.Client{
			Timeout: 10 * time.Second,
		},
	}
}

type targetHook struct {
	ID        int
	AppID     string
	TargetURL string
	SecretKey string
}

func (w *WebhookService) Dispatch(event string, txn *models.Transaction) {
	if w.db == nil {
		return
	}

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()

		// Only the project's own webhooks hear about its payments.
		rows, err := w.db.QueryContext(ctx, "SELECT id, app_id, target_url, secret_key FROM webhooks WHERE is_active = true AND project_id = $1", txn.ProjectID)
		if err != nil {
			log.Printf("[WEBHOOK WARNING] Failed to query active webhooks: %v", err)
			return
		}
		defer rows.Close()

		var hooks []targetHook
		for rows.Next() {
			var h targetHook
			if err := rows.Scan(&h.ID, &h.AppID, &h.TargetURL, &h.SecretKey); err == nil {
				hooks = append(hooks, h)
			}
		}

		payload := models.WebhookPayload{
			Event:         event,
			Project:       txn.ProjectID,
			TransactionID: txn.TransactionID,
			Provider:      txn.Provider,
			Amount:        txn.Amount,
			SenderName:    txn.SenderName,
			MaskedPhone:   txn.MaskedPhone,
			Timestamp:     time.Now().UTC(),
		}

		bodyBytes, err := json.Marshal(payload)
		if err != nil {
			log.Printf("[WEBHOOK] Serialization failed: %v", err)
			return
		}

		for _, hook := range hooks {
			w.deliver(hook, bodyBytes)
		}
	}()
}

// Sign returns the X-BirrSync-Signature for a delivery: hex HMAC-SHA256 of "<unix seconds>.<body>" with the
// webhook's secret. Receivers recompute it, compare in constant time and refuse timestamps older than 5 minutes.
func Sign(secret string, ts int64, body []byte) string {
	h := hmac.New(sha256.New, []byte(secret))
	h.Write([]byte(strconv.FormatInt(ts, 10) + "."))
	h.Write(body)
	return hex.EncodeToString(h.Sum(nil))
}

// deliver posts one event, retrying failures (network errors, 5xx, 429) after 1 s and 4 s.
func (w *WebhookService) deliver(hook targetHook, body []byte) {
	for attempt, wait := range []time.Duration{0, time.Second, 4 * time.Second} {
		time.Sleep(wait)
		ts := time.Now().Unix()
		req, err := http.NewRequest("POST", hook.TargetURL, bytes.NewReader(body))
		if err != nil {
			log.Printf("[WEBHOOK] Malformed URL for webhook %d: %v", hook.ID, err)
			return
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("User-Agent", "BirrSync-Webhook/2.1")
		req.Header.Set("X-BirrSync-Timestamp", strconv.FormatInt(ts, 10))
		req.Header.Set("X-BirrSync-Signature", Sign(hook.SecretKey, ts, body))
		req.Header.Set("X-BirrSync-Webhook-Id", strconv.Itoa(hook.ID))

		resp, err := w.client.Do(req)
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode < 300 {
				return
			}
			if resp.StatusCode < 500 && resp.StatusCode != http.StatusTooManyRequests {
				log.Printf("[WEBHOOK] webhook %d refused the event with %d; not retrying", hook.ID, resp.StatusCode)
				return
			}
			err = fmt.Errorf("status %d", resp.StatusCode)
		}
		log.Printf("[WEBHOOK] webhook %d attempt %d failed: %v", hook.ID, attempt+1, err)
	}
}
