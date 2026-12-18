package auth

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestSecretCreatedWithPrivatePermissions(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	mu.Lock()
	oldSecret, oldHex, oldErr := secret, hexStr, secretErr
	secret, hexStr, secretErr = nil, "", nil
	mu.Unlock()
	t.Cleanup(func() {
		mu.Lock()
		secret, hexStr, secretErr = oldSecret, oldHex, oldErr
		mu.Unlock()
	})

	h := SecretHex()
	if len(h) != 64 {
		t.Fatalf("segredo inesperado: %q", h)
	}
	if !CheckSecret(h) || CheckSecret(h+"x") {
		t.Fatal("comparação do segredo")
	}
	if TokenFor("c1") == "" || !VerifyToken("c1", TokenFor("c1")) || VerifyToken("c1", "errado") {
		t.Fatal("token do card")
	}
	if runtime.GOOS == "windows" {
		return
	}
	file := filepath.Join(ConfigDir(), "secret")
	if fi, err := os.Stat(file); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("secret mode = %v err=%v", fi.Mode().Perm(), err)
	}
	if fi, err := os.Stat(ConfigDir()); err != nil || fi.Mode().Perm() != 0o700 {
		t.Fatalf("config dir mode = %v err=%v", fi.Mode().Perm(), err)
	}
}
