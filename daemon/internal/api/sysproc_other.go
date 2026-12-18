//go:build !windows

package api

import (
	"os/exec"
	"syscall"

	"colmeia/daemon/internal/term"
)

// hideWindow: só o Windows abre janela de console para processos filhos.
func hideWindow(*exec.Cmd) {}

// bindTree: derruba o processo e toda a árvore (descendentes lidos de /proc, grupo e pid).
func bindTree(c *exec.Cmd) (kill func()) {
	return func() {
		if c.Process != nil {
			term.SignalTree(c.Process.Pid, syscall.SIGTERM)
		}
	}
}
