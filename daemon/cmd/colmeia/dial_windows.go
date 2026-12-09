//go:build windows

package main

import (
	"net"
	"os"
	"os/exec"
	"os/user"
	"strings"
	"syscall"

	"github.com/Microsoft/go-winio"
)

// pipe nomeado `\\.\pipe\<instância>-<usuário>`
func defaultSock(instance string) string {
	name := os.Getenv("USERNAME")
	if u, err := user.Current(); err == nil && u.Username != "" {
		name = u.Username
		if i := strings.LastIndex(name, `\`); i >= 0 {
			name = name[i+1:]
		}
	}
	return `\\.\pipe\` + instance + `-` + name
}

func dial(path string) (net.Conn, error) { return winio.DialPipe(path, nil) }

func setCmdLine(c *exec.Cmd, line string) {
	c.SysProcAttr = &syscall.SysProcAttr{CmdLine: line, HideWindow: true}
}

func ignoreSigpipe() {}
