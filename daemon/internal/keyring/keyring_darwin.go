//go:build darwin

package keyring

import (
	"fmt"
	"os/exec"
	"strings"
)

// Available: binário `security` (sempre presente no macOS).
func Available() bool {
	_, err := exec.LookPath("security")
	return err == nil
}

// Set grava o segredo no Keychain. No macOS o único caminho é `-w <segredo>` como
// argumento (aceitável); não há como enviar por stdin.
func Set(name, secret string) error {
	c := exec.Command("security", "add-generic-password", "-U", "-s", "colmeia", "-a", name, "-w", secret)
	if _, err := c.CombinedOutput(); err != nil {
		return fmt.Errorf("security add-generic-password: %w", err)
	}
	return nil
}

// Get lê o segredo. Ausente (ou qualquer falha) → ErrNotFound.
func Get(name string) (string, error) {
	c := exec.Command("security", "find-generic-password", "-s", "colmeia", "-a", name, "-w")
	out, err := c.Output()
	if err != nil {
		return "", ErrNotFound
	}
	return strings.TrimRight(string(out), "\r\n"), nil
}

// Delete remove o segredo. Ausente = sucesso (idempotente).
func Delete(name string) error {
	_ = exec.Command("security", "delete-generic-password", "-s", "colmeia", "-a", name).Run()
	return nil
}
