package auth

import (
	"strings"
	"testing"
)

func TestNewKeyRoundTrip(t *testing.T) {
	key, id, hash, err := NewKey()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(key, "bsk_"+id+"_") {
		t.Fatalf("key %q does not carry its id %q", key, id)
	}
	got, err := ParseKey(key)
	if err != nil || got != id {
		t.Fatalf("ParseKey = %q, %v", got, err)
	}
	if !SameHash(hash, HashKey(key)) || SameHash(hash, HashKey(key+"x")) {
		t.Fatal("hash does not identify exactly this key")
	}
	if strings.Contains(hash, key) || len(hash) != 64 {
		t.Fatal("hash must not contain the key")
	}
	other, _, _, _ := NewKey()
	if other == key {
		t.Fatal("keys must be random")
	}
}

func TestParseKeyRejectsJunk(t *testing.T) {
	for _, k := range []string{"", "bsk_", "sk_live_123", "bsk_XYZ_" + strings.Repeat("a", 43), "bsk_0123456789ab_short"} {
		if _, err := ParseKey(k); err == nil {
			t.Errorf("ParseKey(%q) accepted", k)
		}
	}
}

func TestNormalizeScopes(t *testing.T) {
	got, err := NormalizeScopes([]string{" transactions:read", "payments:verify", "payments:verify"})
	if err != nil || strings.Join(got, ",") != "payments:verify,transactions:read" {
		t.Fatalf("got %v, %v", got, err)
	}
	if _, err := NormalizeScopes([]string{"payments:refund"}); err == nil {
		t.Fatal("unknown scope accepted")
	}
	if _, err := NormalizeScopes(nil); err == nil {
		t.Fatal("empty scopes accepted")
	}
}
