package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"github.com/birrsync/birrsync-server/internal/config"
	"github.com/birrsync/birrsync-server/internal/database"
	"github.com/birrsync/birrsync-server/internal/handlers"
	"github.com/birrsync/birrsync-server/internal/middleware"
	"github.com/birrsync/birrsync-server/internal/services"
)

func main() {
	cfg := config.LoadConfig()
	log.Printf("[INIT] Starting BirrSync Gateway Server v2.0.0 on port %s", cfg.Port)

	db, err := database.InitDB(cfg)
	if err != nil {
		log.Printf("[DB WARNING] Database connection error: %v. Continuing in degraded mode if DB is spinning up.", err)
	}
	if db != nil {
		defer db.Close()
	}

	tgService := services.NewTelegramService(cfg)
	whService := services.NewWebhookService(db)

	gwHandler := handlers.NewGatewayHandler(db, tgService, whService)
	payHandler := handlers.NewPaymentsHandler(db, tgService, whService, cfg.AllowPhoneMatch)
	adminHandler := handlers.NewAdminHandler(db)

	r := chi.NewRouter()

	// Base Chi middlewares
	r.Use(chimw.RequestID)
	r.Use(chimw.RealIP)
	r.Use(chimw.Logger)
	r.Use(chimw.Recoverer)
	r.Use(chimw.Timeout(30 * time.Second))

	// Browsers may call only from the origins in CORS_ORIGINS (none by default).
	r.Use(middleware.CORS(cfg.CORSOrigins))
	if len(cfg.APIKeys) == 0 {
		log.Printf("[CONFIG WARNING] API_KEYS is empty: /v1/payments, /v1/transactions and /v1/gateways are closed until it is set.")
	}

	// Root / Healthcheck endpoints
	r.Get("/healthz", adminHandler.Health)
	r.Get("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"service":"BirrSync Gateway Engine","version":"2.0.0","status":"running","docs":"https://github.com/Samtes64/BirrSync"}`)
	})

	// Merchant APIs: need an API key. Call them from your own backend, never from a browser or app,
	// so the key stays secret.
	r.Group(func(m chi.Router) {
		m.Use(middleware.APIKeyAuth(cfg.APIKeys))
		m.Get("/v1/transactions", adminHandler.ListTransactions)
		m.Get("/v1/gateways", adminHandler.ListGateways)
		m.Post("/v1/payments/verify", payHandler.Verify)
	})

	// Gateway Ingestion Endpoints (HMAC-SHA256 Authenticated)
	r.Route("/v1/gateway", func(g chi.Router) {
		g.Use(middleware.HMACAuth(&middleware.DBSecretGetter{DB: db}, cfg.AllowedTimeSkewSecs))
		g.Post("/ingest", gwHandler.Ingest)
		g.Post("/heartbeat", gwHandler.Heartbeat)
	})

	server := &http.Server{
		Addr:         ":" + cfg.Port,
		Handler:      r,
		ReadTimeout:  15 * time.Second,
		WriteTimeout: 15 * time.Second,
		IdleTimeout:  60 * time.Second,
	}

	// Graceful shutdown channel
	stopChan := make(chan os.Signal, 1)
	signal.Notify(stopChan, os.Interrupt, syscall.SIGTERM)

	go func() {
		log.Printf("[READY] BirrSync Gateway HTTP listening at http://0.0.0.0:%s", cfg.Port)
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[FATAL] HTTP server failed: %v", err)
		}
	}()

	<-stopChan
	log.Println("[SHUTDOWN] Signal received. Shutting down gracefully...")

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutdownCancel()

	if err := server.Shutdown(shutdownCtx); err != nil {
		log.Printf("[SHUTDOWN ERROR] Server shutdown failed: %v", err)
	}
	log.Println("[SHUTDOWN] Server exited cleanly.")
}
