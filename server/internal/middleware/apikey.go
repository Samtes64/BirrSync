package middleware

import (
	"crypto/subtle"
	"net/http"
	"strings"
)

// APIKeyAuth protects the merchant APIs (verify, transactions, gateways). A request must send one of the
// configured keys as "Authorization: Bearer <key>" or "X-API-Key: <key>". With no keys configured the APIs are closed.
func APIKeyAuth(keys []string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			if len(keys) == 0 {
				w.WriteHeader(http.StatusServiceUnavailable)
				w.Write([]byte(`{"error":"API_KEYS is not configured on this server"}`))
				return
			}
			given := r.Header.Get("X-API-Key")
			if auth := r.Header.Get("Authorization"); given == "" && strings.HasPrefix(auth, "Bearer ") {
				given = strings.TrimSpace(strings.TrimPrefix(auth, "Bearer "))
			}
			if given == "" || !matchesAny(given, keys) {
				w.WriteHeader(http.StatusUnauthorized)
				w.Write([]byte(`{"error":"Missing or invalid API key"}`))
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func matchesAny(given string, keys []string) bool {
	ok := 0
	for _, k := range keys {
		ok |= subtle.ConstantTimeCompare([]byte(given), []byte(k))
	}
	return ok == 1
}

// CORS allows only the listed browser origins. Server-to-server calls are unaffected.
func CORS(origins []string) func(http.Handler) http.Handler {
	allowed := map[string]bool{}
	for _, o := range origins {
		allowed[strings.TrimRight(o, "/")] = true
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if origin := r.Header.Get("Origin"); origin != "" && allowed[origin] {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Vary", "Origin")
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-API-Key")
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
