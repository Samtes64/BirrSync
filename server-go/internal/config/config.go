package config

import (
	"log"
	"os"
	"strconv"
	"strings"
)

// The secret that older versions shipped as a default. It is public, so it is never accepted.
const leakedDefaultSecret = "birrsync_secret_live_key_2026"

// Config holds runtime configuration loaded from environment variables
type Config struct {
	Port                string
	DatabaseURL         string
	TelegramBotToken    string
	TelegramChatID      string
	AllowedTimeSkewSecs int64
	DefaultGatewayID    string
	DefaultGatewaySecret string
	// VerifyPerMinute caps requests per API key per minute (VERIFY_RATE_PER_MIN, default 120; 0 = no limit).
	VerifyPerMinute int
	// CORSOrigins are browser origins allowed to call the server. Empty means no browser access.
	CORSOrigins []string
	// AllowPhoneMatch enables verifying by the last 4 phone digits. Off by default: 4 digits are easy to share
	// by accident, so another customer's payment could be claimed.
	AllowPhoneMatch bool
}

// LoadConfig populates Config from environment variables with sensible defaults
func LoadConfig() Config {
	skewSecs, err := strconv.ParseInt(getEnv("ALLOWED_TIME_SKEW_SECS", "120"), 10, 64)
	if err != nil {
		skewSecs = 120
	}

	secret := os.Getenv("DEFAULT_GATEWAY_SECRET")
	if secret == leakedDefaultSecret {
		log.Printf("[CONFIG] DEFAULT_GATEWAY_SECRET is the public example value; ignoring it. Generate your own (openssl rand -hex 32).")
		secret = ""
	}

	if os.Getenv("API_KEYS") != "" {
		log.Printf("[CONFIG] API_KEYS is no longer used. Create a key per project: birrsync-server key create --project <id> --name <where it is used>")
	}
	verifyRate, err := strconv.Atoi(getEnv("VERIFY_RATE_PER_MIN", "120"))
	if err != nil || verifyRate < 0 {
		verifyRate = 120
	}

	return Config{
		Port:                getEnv("PORT", "8080"),
		DatabaseURL:         getEnv("DATABASE_URL", "postgres://postgres:password@localhost:5432/birrsync?sslmode=disable"),
		TelegramBotToken:    os.Getenv("TELEGRAM_BOT_TOKEN"),
		TelegramChatID:      os.Getenv("TELEGRAM_CHAT_ID"),
		AllowedTimeSkewSecs: skewSecs,
		DefaultGatewayID:    getEnv("DEFAULT_GATEWAY_ID", "gateway_agent_01"),
		DefaultGatewaySecret: secret,
		VerifyPerMinute:      verifyRate,
		CORSOrigins:          splitList(os.Getenv("CORS_ORIGINS")),
		AllowPhoneMatch:      os.Getenv("ALLOW_PHONE_MATCH") == "true",
	}
}

func getEnv(key, fallback string) string {
	if val := os.Getenv(key); val != "" {
		return val
	}
	return fallback
}

func splitList(v string) []string {
	var out []string
	for _, part := range strings.Split(v, ",") {
		if p := strings.TrimSpace(part); p != "" {
			out = append(out, p)
		}
	}
	return out
}
