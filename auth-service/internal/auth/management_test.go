package auth

import (
	"testing"

	"github.com/google/uuid"
)

func TestRecoveryCodesGenerateNormalizeAndHash(t *testing.T) {
	codes, err := GenerateRecoveryCodes(8)
	if err != nil {
		t.Fatalf("GenerateRecoveryCodes failed: %v", err)
	}
	if len(codes) != 8 {
		t.Fatalf("expected 8 codes, got %d", len(codes))
	}

	key := []byte("0123456789abcdef0123456789abcdef")
	uidA := uuid.New()
	uidB := uuid.New()

	seen := make(map[string]struct{}, 8)
	for _, c := range codes {
		if len(c) != 9 || c[4] != '-' {
			t.Fatalf("unexpected recovery code format: %q", c)
		}
		norm := NormalizeRecoveryCode(c)
		if len(norm) != 8 {
			t.Fatalf("unexpected normalized code length: %q", norm)
		}
		if _, dup := seen[norm]; dup {
			t.Fatalf("duplicate code generated: %q", c)
		}
		seen[norm] = struct{}{}

		// Formatting variations (lowercase, no dash, spaces) must hash identically
		h1 := HashRecoveryCode(key, uidA, c)
		h2 := HashRecoveryCode(key, uidA, " "+norm[:4]+" "+norm[4:]+" ")
		if h1 != h2 {
			t.Fatalf("normalized recovery code hashes differed")
		}
		// Per-user domain separation
		hOther := HashRecoveryCode(key, uidB, c)
		if h1 == hOther {
			t.Fatalf("expected distinct hashes for distinct user IDs")
		}
	}
}
