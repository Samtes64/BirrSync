package middleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/birrsync/birrsync-server/internal/auth"
)

type fakeKeys map[string]auth.Principal

func (f fakeKeys) Authenticate(_ context.Context, key string) (auth.Principal, error) {
	if p, ok := f[key]; ok {
		return p, nil
	}
	return auth.Principal{}, auth.ErrInvalidKey
}

func TestRequireKey(t *testing.T) {
	keys := fakeKeys{
		"shop-verify": {ProjectID: "shop", KeyID: "k1", Scopes: []string{auth.ScopeVerify}},
		"shop-read":   {ProjectID: "shop", KeyID: "k2", Scopes: []string{auth.ScopeReadTransactions}},
	}
	var seen auth.Principal
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen, _ = PrincipalFrom(r.Context())
		w.WriteHeader(http.StatusOK)
	})
	h := RequireKey(keys, auth.ScopeVerify, nil)(ok)

	cases := []struct {
		name   string
		header [2]string
		want   int
	}{
		{"no key", [2]string{}, http.StatusUnauthorized},
		{"unknown key", [2]string{"Authorization", "Bearer nope"}, http.StatusUnauthorized},
		{"key without the scope", [2]string{"Authorization", "Bearer shop-read"}, http.StatusForbidden},
		{"bearer key", [2]string{"Authorization", "Bearer shop-verify"}, http.StatusOK},
		{"x-api-key", [2]string{"X-API-Key", "shop-verify"}, http.StatusOK},
	}
	for _, tc := range cases {
		seen = auth.Principal{}
		req := httptest.NewRequest(http.MethodPost, "/v1/payments/verify", nil)
		if tc.header[0] != "" {
			req.Header.Set(tc.header[0], tc.header[1])
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, rec.Code, tc.want)
		}
		if tc.want == http.StatusOK && seen.ProjectID != "shop" {
			t.Errorf("%s: handler did not get the key's project", tc.name)
		}
	}
}

func TestLimiterPerKey(t *testing.T) {
	l := NewLimiter(2)
	now := time.Unix(1_000_000, 0)
	l.now = func() time.Time { return now }
	if ok, _ := l.Allow("a"); !ok {
		t.Fatal("first request refused")
	}
	l.Allow("a")
	if ok, retry := l.Allow("a"); ok || retry <= 0 {
		t.Fatal("third request in a minute should be refused with a retry time")
	}
	if ok, _ := l.Allow("b"); !ok {
		t.Fatal("another key has its own allowance")
	}
	now = now.Add(61 * time.Second)
	if ok, _ := l.Allow("a"); !ok {
		t.Fatal("allowance should reset after a minute")
	}
}

func TestCORSOnlyListedOrigins(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	h := CORS([]string{"https://shop.example"})(ok)
	for origin, want := range map[string]string{"https://shop.example": "https://shop.example", "https://evil.example": ""} {
		req := httptest.NewRequest(http.MethodGet, "/v1/transactions", nil)
		req.Header.Set("Origin", origin)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if got := rec.Header().Get("Access-Control-Allow-Origin"); got != want {
			t.Errorf("origin %s: allow-origin %q, want %q", origin, got, want)
		}
	}
}
