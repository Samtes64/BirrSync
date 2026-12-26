package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAPIKeyAuth(t *testing.T) {
	ok := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	cases := []struct {
		name   string
		keys   []string
		header [2]string
		want   int
	}{
		{"no keys configured closes the API", nil, [2]string{"Authorization", "Bearer anything"}, http.StatusServiceUnavailable},
		{"missing key", []string{"k1"}, [2]string{}, http.StatusUnauthorized},
		{"wrong key", []string{"k1"}, [2]string{"Authorization", "Bearer nope"}, http.StatusUnauthorized},
		{"bearer key", []string{"k1", "k2"}, [2]string{"Authorization", "Bearer k2"}, http.StatusOK},
		{"x-api-key", []string{"k1"}, [2]string{"X-API-Key", "k1"}, http.StatusOK},
	}
	for _, tc := range cases {
		req := httptest.NewRequest(http.MethodPost, "/v1/payments/verify", nil)
		if tc.header[0] != "" {
			req.Header.Set(tc.header[0], tc.header[1])
		}
		rec := httptest.NewRecorder()
		APIKeyAuth(tc.keys)(ok).ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Errorf("%s: got %d, want %d", tc.name, rec.Code, tc.want)
		}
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
