//go:build windows

package api

import (
	"os/exec"
	"syscall"
)

// setCmdLine: linha de comando crua (usada p/ rodar .cmd/.bat via cmd.exe /d /s /c).
func setCmdLine(c *exec.Cmd, line string) {
	c.SysProcAttr = &syscall.SysProcAttr{CmdLine: line, HideWindow: true, CreationFlags: 0x08000000} // CREATE_NO_WINDOW: sem piscar console
}
