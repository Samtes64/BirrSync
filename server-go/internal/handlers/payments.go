package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/birrsync/birrsync-server/internal/middleware"
	"github.com/birrsync/birrsync-server/internal/models"
	"github.com/birrsync/birrsync-server/internal/services"
)

type PaymentsHandler struct {
	db       *sql.DB
	telegram services.TelegramNotifier
	webhooks services.WebhookDispatcher
	// allowPhoneMatch enables matching by the last 4 phone digits (ALLOW_PHONE_MATCH=true).
	allowPhoneMatch bool
}

func NewPaymentsHandler(db *sql.DB, tg services.TelegramNotifier, wh services.WebhookDispatcher, allowPhoneMatch bool) *PaymentsHandler {
	return &PaymentsHandler{
		db:              db,
		telegram:        tg,
		webhooks:        wh,
		allowPhoneMatch: allowPhoneMatch,
	}
}

// Verify finds a payment that reached one of the caller's project phones and atomically marks it CLAIMED.
// The project comes from the API key, so one project can never see or claim another project's payments.
func (h *PaymentsHandler) Verify(w http.ResponseWriter, r *http.Request) {
	p, ok := middleware.PrincipalFrom(r.Context())
	if !ok {
		middleware.WriteError(w, http.StatusUnauthorized, "missing_api_key", "Send your project key as: Authorization: Bearer bsk_...")
		return
	}

	var req models.VerifyRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		middleware.WriteError(w, http.StatusBadRequest, "invalid_request", "Body must be JSON like {\"transaction_id\": \"DJD1R7KTJJ\", \"expected_amount\": 490}")
		return
	}
	if req.ExpectedAmount <= 0 {
		middleware.WriteError(w, http.StatusBadRequest, "invalid_request", "expected_amount must be greater than 0")
		return
	}
	if req.MaxAgeMinutes <= 0 {
		req.MaxAgeMinutes = 30
	}

	req.TransactionID = models.CleanTransactionID(req.TransactionID)
	cleanPhone := cleanPhoneNumber(req.SenderPhone)
	reference := strings.TrimSpace(req.Reference)
	if reference == "" {
		reference = strings.TrimSpace(req.UserID)
	}
	if len(reference) > 64 {
		middleware.WriteError(w, http.StatusBadRequest, "invalid_request", "reference must be at most 64 characters")
		return
	}
	wantProvider := strings.ToUpper(strings.TrimSpace(req.Provider))
	if wantProvider != "" && wantProvider != "TELEBIRR" && wantProvider != "CBE" {
		middleware.WriteError(w, http.StatusBadRequest, "invalid_request", "provider must be TELEBIRR or CBE")
		return
	}

	if req.TransactionID == "" && cleanPhone != "" && !h.allowPhoneMatch {
		middleware.WriteError(w, http.StatusBadRequest, "phone_match_disabled", "Verifying by phone is turned off on this server; send transaction_id")
		return
	}
	if req.TransactionID == "" && cleanPhone == "" {
		middleware.WriteError(w, http.StatusBadRequest, "invalid_request", "Send transaction_id (the number in the customer's Telebirr/CBE message)")
		return
	}

	tx, err := h.db.BeginTx(r.Context(), nil)
	if err != nil {
		middleware.WriteError(w, http.StatusInternalServerError, "server_error", "Could not start a database transaction")
		return
	}
	defer tx.Rollback()

	var id int
	var txnID, provider string
	var senderName, maskedPhone sql.NullString
	var amount float64
	var createdAt time.Time

	if req.TransactionID != "" {
		err = tx.QueryRowContext(r.Context(), `
			SELECT id, transaction_id, provider, amount, sender_name, masked_phone, created_at
			FROM transactions
			WHERE project_id = $1 AND transaction_id = $2 AND amount >= $3 AND status = 'UNCLAIMED'
			  AND ($4 = '' OR provider = $4) AND ($5::timestamptz IS NULL OR created_at >= $5)
			FOR UPDATE`, p.ProjectID, req.TransactionID, req.ExpectedAmount, wantProvider, req.ReceivedAfter).
			Scan(&id, &txnID, &provider, &amount, &senderName, &maskedPhone, &createdAt)
	} else {
		if len(cleanPhone) < 4 {
			middleware.WriteError(w, http.StatusBadRequest, "invalid_request", "sender_phone must have at least 4 digits")
			return
		}
		suffix := cleanPhone[len(cleanPhone)-4:]
		err = tx.QueryRowContext(r.Context(), `
			SELECT id, transaction_id, provider, amount, sender_name, masked_phone, created_at
			FROM transactions
			WHERE project_id = $1 AND phone_suffix = $2 AND amount >= $3 AND status = 'UNCLAIMED'
			  AND created_at >= NOW() - ($4 || ' minutes')::INTERVAL
			  AND ($5 = '' OR provider = $5) AND ($6::timestamptz IS NULL OR created_at >= $6)
			ORDER BY created_at DESC
			LIMIT 1
			FOR UPDATE`, p.ProjectID, suffix, req.ExpectedAmount, req.MaxAgeMinutes, wantProvider, req.ReceivedAfter).
			Scan(&id, &txnID, &provider, &amount, &senderName, &maskedPhone, &createdAt)
	}

	if err == sql.ErrNoRows && reference != "" && req.TransactionID != "" {
		// A retry: this reference already claimed this payment. Answer the same way again.
		var claimedAt time.Time
		err2 := h.db.QueryRowContext(r.Context(), `
			SELECT transaction_id, provider, amount, sender_name, masked_phone, created_at, claimed_at
			FROM transactions
			WHERE project_id = $1 AND transaction_id = $2 AND status = 'CLAIMED' AND claimed_by_user_id = $3`,
			p.ProjectID, req.TransactionID, reference).Scan(&txnID, &provider, &amount, &senderName, &maskedPhone, &createdAt, &claimedAt)
		if err2 == nil {
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(models.VerifyResponse{
				Verified: true, TransactionID: txnID, Provider: provider, Amount: amount, SenderName: senderName.String,
				MaskedPhone: maskedPhone.String, PaidAt: createdAt, ClaimedAt: claimedAt, Reference: reference, Replayed: true,
			})
			return
		}
	}

	if err == sql.ErrNoRows {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		json.NewEncoder(w).Encode(map[string]interface{}{
			"verified": false,
			"error":    "payment_not_found",
			"message":  "No unclaimed payment with that transaction number and at least that amount has reached this project's phones yet.",
		})
		return
	} else if err != nil {
		middleware.WriteError(w, http.StatusInternalServerError, "server_error", "Database query failed")
		return
	}

	claimedAt := time.Now().UTC()
	_, err = tx.ExecContext(r.Context(), `
		UPDATE transactions
		SET status = 'CLAIMED', claimed_by_app_id = $1, claimed_by_key_id = $2, claimed_by_user_id = $3, claimed_at = $4
		WHERE id = $5`, p.ProjectID, p.KeyID, nullIfEmpty(reference), claimedAt, id)
	if err != nil {
		middleware.WriteError(w, http.StatusInternalServerError, "server_error", "Could not claim the payment")
		return
	}
	if err := tx.Commit(); err != nil {
		middleware.WriteError(w, http.StatusInternalServerError, "server_error", "Could not save the claim")
		return
	}

	claimedTxn := &models.Transaction{
		ID:            id,
		ProjectID:     p.ProjectID,
		TransactionID: txnID,
		Provider:      provider,
		Amount:        amount,
		SenderName:    senderName.String,
		MaskedPhone:   maskedPhone.String,
		Status:        "CLAIMED",
		ClaimedAt:     &claimedAt,
		CreatedAt:     createdAt,
	}
	if h.webhooks != nil {
		h.webhooks.Dispatch("payment.verified", claimedTxn)
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	json.NewEncoder(w).Encode(models.VerifyResponse{
		Verified:      true,
		TransactionID: txnID,
		Provider:      provider,
		Amount:        amount,
		SenderName:    senderName.String,
		MaskedPhone:   maskedPhone.String,
		PaidAt:        createdAt,
		ClaimedAt:     claimedAt,
		Reference:     reference,
	})
}

func cleanPhoneNumber(input string) string {
	var sb strings.Builder
	for _, r := range input {
		if unicode.IsDigit(r) {
			sb.WriteRune(r)
		}
	}
	return sb.String()
}

func nullIfEmpty(s string) interface{} {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return nil
	}
	return trimmed
}
