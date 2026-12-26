// Package auth issues and checks project API keys.
//
// A key looks like  bsk_3f9c1a7e2b4d_<43 random characters>.
// The middle part is the key's public ID (safe to log and show in listings); the whole key is secret.
// The server stores only a SHA-256 hash of the key, so a database leak does not leak working keys,
// and the key is shown exactly once, when it is created.
package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
)

const keyPrefix = "bsk_"

// Scopes a key can hold. New keys get only ScopeVerify unless asked otherwise.
const (
	ScopeVerify           = "payments:verify"   // POST /v1/payments/verify (claims a payment)
	ScopeReadTransactions = "transactions:read" // GET /v1/transactions
	ScopeReadGateways     = "gateways:read"     // GET /v1/gateways
)

var AllScopes = []string{ScopeVerify, ScopeReadTransactions, ScopeReadGateways}

var keyPattern = regexp.MustCompile(`^bsk_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$`)

// ErrInvalidKey is the only error callers show: it never says which part was wrong.
var ErrInvalidKey = errors.New("invalid API key")

// NewKey returns a fresh key, its public ID and the hash to store.
func NewKey() (key, id, hash string, err error) {
	idBytes := make([]byte, 6)
	secret := make([]byte, 32)
	if _, err = rand.Read(idBytes); err != nil {
		return
	}
	if _, err = rand.Read(secret); err != nil {
		return
	}
	id = hex.EncodeToString(idBytes)
	key = keyPrefix + id + "_" + base64.RawURLEncoding.EncodeToString(secret)
	hash = HashKey(key)
	return
}

// ParseKey returns the public ID of a well-formed key.
func ParseKey(key string) (id string, err error) {
	m := keyPattern.FindStringSubmatch(strings.TrimSpace(key))
	if m == nil {
		return "", ErrInvalidKey
	}
	return m[1], nil
}

// HashKey is what the database stores. Keys carry 256 random bits, so a plain SHA-256 is safe here
// (slow password hashes are for guessable secrets).
func HashKey(key string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(key)))
	return hex.EncodeToString(sum[:])
}

// SameHash compares in constant time.
func SameHash(a, b string) bool {
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

// NormalizeScopes validates, de-duplicates and sorts a scope list.
func NormalizeScopes(in []string) ([]string, error) {
	known := map[string]bool{}
	for _, s := range AllScopes {
		known[s] = true
	}
	seen := map[string]bool{}
	var out []string
	for _, s := range in {
		s = strings.TrimSpace(s)
		if s == "" || seen[s] {
			continue
		}
		if !known[s] {
			return nil, fmt.Errorf("unknown scope %q (choose from %s)", s, strings.Join(AllScopes, ", "))
		}
		seen[s] = true
		out = append(out, s)
	}
	if len(out) == 0 {
		return nil, errors.New("a key needs at least one scope")
	}
	sort.Strings(out)
	return out, nil
}

// NewSecret returns a random secret for a phone (gateway) to sign its requests with.
func NewSecret() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// Principal is who a request acts for, taken from its key: never from the request body.
type Principal struct {
	ProjectID string
	KeyID     string
	KeyName   string
	Scopes    []string
}

func (p Principal) Has(scope string) bool {
	for _, s := range p.Scopes {
		if s == scope {
			return true
		}
	}
	return false
}
