//go:build !windows

package api

import "os/exec"

// hideWindow: só o Windows abre janela de console para processos filhos.
func hideWindow(*exec.Cmd) {}

// bindTree: fora do Windows o órfão é tratado por ocReapOrphans (pidfile); aqui só mata o processo.
func bindTree(c *exec.Cmd) (kill func()) {
	return func() {
		if c.Process != nil {
			_ = c.Process.Kill()
		}
	}
}
