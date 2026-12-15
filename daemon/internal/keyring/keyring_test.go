package keyring

import (
	"errors"
	"fmt"
	"runtime"
	"testing"
	"time"
)

// TestKeyringRoundtrip roda contra o cofre real com um nome descartável. Fora do Windows
// (ou sem cofre disponível), pula.
func TestKeyringRoundtrip(t *testing.T) {
	if !Available() {
		t.Skip("cofre do sistema indisponível")
	}
	name := fmt.Sprintf("colmeia-test:%d", time.Now().UnixNano())
	secret := "segredo-de-teste-1234567890"
	if err := Set(name, secret); err != nil {
		if runtime.GOOS != "windows" {
			// Linux/macOS de CI: o binário existe mas não há sessão de cofre (sem D-Bus/login).
			t.Skipf("cofre do sistema sem sessão: %v", err)
		}
		t.Fatalf("Set: %v", err)
	}
	got, err := Get(name)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if got != secret {
		t.Fatalf("Get = %q, quero %q", got, secret)
	}
	if err := Delete(name); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := Get(name); !errors.Is(err, ErrNotFound) {
		t.Fatalf("após Delete, Get deveria dar ErrNotFound; veio %v", err)
	}
}
