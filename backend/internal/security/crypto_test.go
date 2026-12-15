package security

import (
	"strings"
	"testing"
)

func TestPasswordHashAndVerify(t *testing.T) {
	pw := "InternalNetwork!2026#Secure"
	hash, err := HashPassword(pw)
	if err != nil {
		t.Fatalf("HashPassword error: %v", err)
	}
	if !strings.HasPrefix(hash, "$argon2id$") {
		t.Fatalf("expected argon2id PHC format, got %s", hash)
	}

	ok, err := VerifyPassword(pw, hash)
	if err != nil || !ok {
		t.Fatalf("expected password verification to succeed, ok=%v err=%v", ok, err)
	}

	bad, err := VerifyPassword("WrongPassword123!", hash)
	if err != nil || bad {
		t.Fatalf("expected wrong password to fail verification")
	}
}

func TestPersonalAccessTokenGeneration(t *testing.T) {
	plain, prefix, shaHex, err := GeneratePersonalAccessToken()
	if err != nil {
		t.Fatalf("GeneratePersonalAccessToken error: %v", err)
	}
	if !strings.HasPrefix(plain, "hrm_pat_") {
		t.Fatalf("unexpected token prefix: %s", plain)
	}
	if len(prefix) != 16 {
		t.Fatalf("expected 16-char visible prefix, got %d", len(prefix))
	}
	if HashTokenSHA256(plain) != shaHex {
		t.Fatalf("SHA-256 digest mismatch")
	}
}
