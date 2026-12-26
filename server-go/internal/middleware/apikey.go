package middleware

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/birrsync/birrsync-server/internal/auth"
)

// KeyAuthenticator turns a presented API key into the project it belongs to.
type KeyAuthenticator interface {
	Authenticate(ctx context.Context, key string) (auth.Principal, error)
}

type principalCtxKey struct{}

// PrincipalFrom returns the project and key a request was authenticated as.
func PrincipalFrom(ctx context.Context) (auth.Principal, bool) {
	p, ok := ctx.Value(principalCtxKey{}).(auth.Principal)
	return p, ok
}

// WithPrincipal is for tests and internal calls.
func WithPrincipal(ctx context.Context, p auth.Principal) context.Context {
	return context.WithValue(ctx, principalCtxKey{}, p)
}

// RequireKey admits a request only with a valid project key that holds scope ("" = any valid key). The key is read from
// "Authorization: Bearer <key>" or "X-API-Key: <key>". Each key is rate-limited on its own.
func RequireKey(a KeyAuthenticator, scope string, limit *Limiter) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			key := r.Header.Get("X-API-Key")
			if authz := r.Header.Get("Authorization"); key == "" && strings.HasPrefix(authz, "Bearer ") {
				key = strings.TrimSpace(strings.TrimPrefix(authz, "Bearer "))
			}
			if key == "" {
				w.Header().Set("WWW-Authenticate", `Bearer realm="birrsync"`)
				WriteError(w, http.StatusUnauthorized, "missing_api_key", "Send your project key as: Authorization: Bearer bsk_...")
				return
			}
			p, err := a.Authenticate(r.Context(), key)
			if err != nil {
				w.Header().Set("WWW-Authenticate", `Bearer realm="birrsync", error="invalid_token"`)
				WriteError(w, http.StatusUnauthorized, "invalid_api_key", "This API key is not valid, was revoked or has expired.")
				return
			}
			if scope != "" && !p.Has(scope) {
				WriteError(w, http.StatusForbidden, "insufficient_scope", "This key does not have the "+scope+" scope. Create one with: key create --scopes "+scope)
				return
			}
			if limit != nil {
				if ok, retry := limit.Allow(p.KeyID); !ok {
					w.Header().Set("Retry-After", strconv.Itoa(int(retry.Seconds())+1))
					WriteError(w, http.StatusTooManyRequests, "rate_limited", "Too many requests for this key. Slow down and retry.")
					return
				}
			}
			next.ServeHTTP(w, r.WithContext(WithPrincipal(r.Context(), p)))
		})
	}
}

// WriteError sends the one error shape every endpoint uses: {"error": code, "message": text}.
func WriteError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": code, "message": message})
}

// Limiter allows each key a number of requests per minute (fixed window, in memory).
type Limiter struct {
	perMinute int
	mu        sync.Mutex
	windows   map[string]*window
	now       func() time.Time
}

type window struct {
	start time.Time
	count int
}

func NewLimiter(perMinute int) *Limiter {
	if perMinute <= 0 {
		return nil
	}
	return &Limiter{perMinute: perMinute, windows: map[string]*window{}, now: time.Now}
}

func (l *Limiter) Allow(id string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	w := l.windows[id]
	if w == nil || now.Sub(w.start) >= time.Minute {
		w = &window{start: now}
		l.windows[id] = w
		if len(l.windows) > 10_000 { // drop stale windows so memory stays bounded
			for k, v := range l.windows {
				if now.Sub(v.start) >= time.Minute {
					delete(l.windows, k)
				}
			}
		}
	}
	if w.count >= l.perMinute {
		return false, time.Minute - now.Sub(w.start)
	}
	w.count++
	return true, 0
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
