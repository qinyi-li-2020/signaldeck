package auth

import (
	"crypto/rand"
	"encoding/base32"
	"testing"
	"time"
)

func TestArgon2idHashAndVerify(t *testing.T) {
	hash, err := HashPassword("SuperSecret!2026")
	if err != nil {
		t.Fatalf("HashPassword failed: %v", err)
	}
	if !VerifyPassword("SuperSecret!2026", hash) {
		t.Fatal("expected valid password to verify")
	}
	if VerifyPassword("wrong-password", hash) {
		t.Fatal("expected wrong password to fail")
	}
}

func TestEncryptDecryptSecret(t *testing.T) {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	enc, err := EncryptSecret(key, "JBSWY3DPEHPK3PXP")
	if err != nil {
		t.Fatalf("EncryptSecret failed: %v", err)
	}
	plain, err := DecryptSecret(key, enc)
	if err != nil {
		t.Fatalf("DecryptSecret failed: %v", err)
	}
	if plain != "JBSWY3DPEHPK3PXP" {
		t.Fatalf("got %q want %q", plain, "JBSWY3DPEHPK3PXP")
	}
}

func TestTOTPGenerationAndVerification(t *testing.T) {
	secret, err := GenerateTOTPSecret()
	if err != nil {
		t.Fatalf("GenerateTOTPSecret failed: %v", err)
	}
	rawKey, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(secret)
	if err != nil {
		t.Fatalf("invalid base32 secret: %v", err)
	}
	now := time.Unix(1700000000, 0)
	code := computeHOTP(rawKey, uint64(now.Unix()/30))
	if !VerifyTOTP(secret, code, now) {
		t.Fatalf("expected code %s to verify", code)
	}
	if !VerifyTOTP(secret, code, now.Add(29*time.Second)) {
		t.Fatal("expected ±1 step window tolerance")
	}
	if VerifyTOTP(secret, "000000", now) && code != "000000" {
		t.Fatal("expected bogus code to fail")
	}
}
