//go:build !windows

package api

import "os/exec"

// setCmdLine: sem-op fora do Windows (lá a linha de comando crua não é usada).
func setCmdLine(*exec.Cmd, string) {}
