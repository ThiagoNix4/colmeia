//go:build windows

package api

import (
	"os/exec"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// hideWindow: o daemon roda sem console; um processo de console filho (ex.: opencode.cmd do npm)
// abriria uma janela de terminal que pisca na tela. CREATE_NO_WINDOW evita isso.
func hideWindow(c *exec.Cmd) {
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
}

// bindTree põe o processo já iniciado num job com KILL_ON_JOB_CLOSE e devolve quem derruba a árvore.
// Sem isso: (1) se o daemon cair, o servidor fica órfão (o Windows não mata filhos com o pai);
// (2) Process.Kill num shim do npm (opencode.cmd) mata só o cmd.exe e o node/bun de baixo segue vivo.
// O handle do job fica aberto no daemon: quando o daemon morre por qualquer motivo, o Windows mata a árvore.
func bindTree(c *exec.Cmd) (kill func()) {
	fallback := func() {
		if c.Process != nil {
			_ = c.Process.Kill()
		}
	}
	if c.Process == nil {
		return fallback
	}
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return fallback
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		_ = windows.CloseHandle(job)
		return fallback
	}
	h, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(c.Process.Pid))
	if err != nil {
		_ = windows.CloseHandle(job)
		return fallback
	}
	defer windows.CloseHandle(h)
	if err := windows.AssignProcessToJobObject(job, h); err != nil {
		_ = windows.CloseHandle(job)
		return fallback
	}
	return func() {
		_ = windows.TerminateJobObject(job, 1)
		_ = windows.CloseHandle(job)
	}
}
