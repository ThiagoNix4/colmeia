//go:build linux

package keyring

import (
	"fmt"
	"os/exec"
	"strings"
)

// Available: secret-tool (libsecret) encontrado no PATH.
func Available() bool {
	_, err := exec.LookPath("secret-tool")
	return err == nil
}

// Set grava o segredo via secret-tool. O segredo entra pelo STDIN (nunca como
// argumento, para não aparecer em `ps`).
func Set(name, secret string) error {
	c := exec.Command("secret-tool", "store", "--label="+name, "service", "colmeia", "account", name)
	c.Stdin = strings.NewReader(secret)
	if _, err := c.CombinedOutput(); err != nil {
		// a saída não carrega o segredo (foi via stdin); descartada de qualquer forma
		return fmt.Errorf("secret-tool store: %w", err)
	}
	return nil
}

// Get lê o segredo. Ausente (ou qualquer falha) → ErrNotFound.
func Get(name string) (string, error) {
	c := exec.Command("secret-tool", "lookup", "service", "colmeia", "account", name)
	out, err := c.Output()
	if err != nil {
		return "", ErrNotFound
	}
	return strings.TrimRight(string(out), "\r\n"), nil
}

// Delete remove o segredo. Ausente = sucesso (idempotente).
func Delete(name string) error {
	_ = exec.Command("secret-tool", "clear", "service", "colmeia", "account", name).Run()
	return nil
}
