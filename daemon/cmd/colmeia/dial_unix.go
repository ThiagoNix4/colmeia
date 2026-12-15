//go:build !windows

package main

import (
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"
)

func defaultSock(instance string) string {
	rt := os.Getenv("XDG_RUNTIME_DIR")
	if rt == "" {
		rt = os.TempDir()
	}
	return filepath.Join(rt, instance+".sock")
}

func dial(path string) (net.Conn, error) { return net.Dial("unix", path) }

// sem-op no unix (no Windows: linha de comando crua p/ .cmd/.bat)
func setCmdLine(*exec.Cmd, string) {}

func ignoreSigpipe() { signal.Ignore(syscall.SIGPIPE) }
