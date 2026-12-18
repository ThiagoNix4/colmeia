//go:build !windows

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"colmeia/daemon/internal/auth"
	"colmeia/daemon/internal/term"

	"golang.org/x/sys/unix"
)

// acquireLock: flock exclusivo no pidfile; o arquivo trancado precisa ser o do disco (N6).
func acquireLock(pidf string) (*os.File, error) {
	f, err := os.OpenFile(pidf, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, err
	}
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		f.Close()
		return nil, errBusy
	}
	var a, b unix.Stat_t
	if unix.Fstat(int(f.Fd()), &a) == nil && unix.Stat(pidf, &b) == nil && a.Ino == b.Ino && a.Dev == b.Dev {
		return f, nil
	}
	f.Close()
	return nil, errBusy // pidfile trocado
}

func writePid(lock *os.File, _ string, pid int) {
	_ = lock.Truncate(0)
	_, _ = lock.WriteAt([]byte(strconv.Itoa(pid)), 0)
}

// clearPid: não remove (outra instância pode já ter o inode).
func clearPid(lock *os.File, _ string) { _ = lock.Truncate(0) }

// setupProcess: órfãos dos cards são reparentados ao daemon (peer creds os rejeita).
func setupProcess() { _ = unix.Prctl(unix.PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) }

// defaultSock: $XDG_RUNTIME_DIR/<instância>.sock (ou tmp); padrão colmeia.sock.
func defaultSock() string {
	rt := os.Getenv("XDG_RUNTIME_DIR")
	if rt == "" {
		rt = os.TempDir()
	}
	return filepath.Join(rt, auth.Instance()+".sock")
}

// notifyStop: no unix a parada vem por SIGTERM.
func notifyStop(chan<- os.Signal) {}

// stopPid: valida lock livre e identidade do PID (pidfile velho pode apontar para um PID
// reaproveitado por outro processo) antes de mandar SIGTERM; espera o daemon soltar o lock
// e devolve erro se ele continuar rodando depois do prazo.
func stopPid(pid int, pidf string) error {
	if f, err := acquireLock(pidf); err == nil { // lock livre = daemon não está rodando
		f.Close()
		return errors.New("não está rodando")
	} else if !errors.Is(err, errBusy) {
		return err
	}
	if !isColmeiad(pid) {
		return errors.New("pid não é colmeiad")
	}
	if err := syscall.Kill(pid, syscall.SIGTERM); err != nil {
		return err
	}
	for i := 0; i < 50; i++ { // shutdown gracioso solta o lock ao final
		if f, err := acquireLock(pidf); err == nil {
			f.Close()
			return nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	return errors.New("o daemon não parou a tempo (ainda está rodando depois de 5 segundos)")
}

// isColmeiad: confere em /proc se o pid é mesmo um colmeiad (sem /proc, não dá para validar).
func isColmeiad(pid int) bool {
	if pid <= 0 {
		return false
	}
	if exe, err := os.Readlink("/proc/" + strconv.Itoa(pid) + "/exe"); err == nil {
		return filepath.Base(exe) == "colmeiad"
	}
	b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/cmdline")
	if err == nil {
		parts := strings.Split(strings.TrimRight(string(b), "\x00"), "\x00")
		if len(parts) > 0 && filepath.Base(parts[0]) == "colmeiad" {
			return true
		}
	}
	if _, err := os.Stat("/proc"); err != nil {
		return true // sem /proc (ex.: macOS)
	}
	return false
}

// killChildren: SIGHUP (suave) ou SIGKILL na árvore de cada card vivo.
func killChildren(infos []term.Info, hard bool) {
	sig := syscall.SIGHUP
	if hard {
		sig = syscall.SIGKILL
	}
	for _, i := range infos {
		if i.Alive && i.Pid > 0 {
			term.SignalTree(i.Pid, sig)
		}
	}
}
