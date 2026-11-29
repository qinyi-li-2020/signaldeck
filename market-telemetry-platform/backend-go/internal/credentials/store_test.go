package credentials

import (
	"bytes"
	"testing"
)

func TestEncryptDecryptRoundTrip(t *testing.T) {
	key := bytes.Repeat([]byte{0x42}, 32)
	orig := AlpacaCreds{
		APIKey:    "PK1234567890ABCDEF",
		APISecret: "super-secret-value-999",
		DataFeed:  "iex",
	}
	enc, err := encryptJSON(key, orig)
	if err != nil {
		t.Fatalf("encryptJSON failed: %v", err)
	}
	if bytes.Contains(enc, []byte(orig.APISecret)) {
		t.Fatalf("ciphertext leaked plaintext secret")
	}

	var decoded AlpacaCreds
	if err := decryptJSON(key, enc, &decoded); err != nil {
		t.Fatalf("decryptJSON failed: %v", err)
	}
	if decoded != orig {
		t.Fatalf("round-trip mismatch: got %+v, want %+v", decoded, orig)
	}

	// Wrong key must fail authentication tag check
	wrongKey := bytes.Repeat([]byte{0x24}, 32)
	var bad AlpacaCreds
	if err := decryptJSON(wrongKey, enc, &bad); err == nil {
		t.Fatalf("expected error with wrong decryption key")
	}
}

func TestMaskSecret(t *testing.T) {
	if got := MaskSecret(""); got != "" {
		t.Fatalf("empty mask mismatch: %q", got)
	}
	if got := MaskSecret("short"); got != "••••••••" {
		t.Fatalf("short mask mismatch: %q", got)
	}
	if got := MaskSecret("PK1234567890XYZ"); got != "PK12••••••XYZ" {
		t.Fatalf("long mask mismatch: %q", got)
	}
}
