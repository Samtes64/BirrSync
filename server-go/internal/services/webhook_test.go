package services

import "testing"

func TestSignCoversTimestampAndBody(t *testing.T) {
	a := Sign("whsec_x", 1700000000, []byte(`{"a":1}`))
	if len(a) != 64 {
		t.Fatalf("want 64 hex chars, got %d", len(a))
	}
	if a == Sign("whsec_x", 1700000001, []byte(`{"a":1}`)) {
		t.Fatal("timestamp must be signed")
	}
	if a == Sign("whsec_x", 1700000000, []byte(`{"a":2}`)) {
		t.Fatal("body must be signed")
	}
	if a == Sign("whsec_y", 1700000000, []byte(`{"a":1}`)) {
		t.Fatal("secret must matter")
	}
}
