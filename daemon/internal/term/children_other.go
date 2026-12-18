//go:build !windows

package term

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

// descendants: nº de processos descendentes de pid (pgrep -P recursivo).
func descendants(pid int) int { return countKids(pid, 0) }

func countKids(pid, depth int) int {
	if depth > 16 {
		return 0
	}
	out, err := exec.Command("pgrep", "-P", strconv.Itoa(pid)).Output()
	if err != nil {
		return 0
	}
	n := 0
	for _, f := range strings.Fields(string(out)) {
		if c, err := strconv.Atoi(f); err == nil {
			n += 1 + countKids(c, depth+1)
		}
	}
	return n
}

// descendantPids: pids dos descendentes de pid lidos de /proc (Linux), inclusive netos
// que saíram do grupo/sessão (setsid), que o kill no grupo não alcança. Vazio sem /proc.
func descendantPids(pid int) []int {
	ents, err := os.ReadDir("/proc")
	if err != nil {
		return nil
	}
	kids := map[int][]int{}
	for _, e := range ents {
		p, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		b, err := os.ReadFile(filepath.Join("/proc", e.Name(), "stat"))
		if err != nil {
			continue
		}
		// formato: pid (comm) S ppid ...; comm pode ter espaços/parênteses
		s := string(b)
		i := strings.LastIndexByte(s, ')')
		if i < 0 {
			continue
		}
		f := strings.Fields(s[i+1:])
		if len(f) < 2 {
			continue
		}
		if ppid, err := strconv.Atoi(f[1]); err == nil && ppid > 0 {
			kids[ppid] = append(kids[ppid], p)
		}
	}
	var out []int
	var walk func(p, depth int)
	walk = func(p, depth int) {
		if depth > 16 {
			return
		}
		for _, c := range kids[p] {
			out = append(out, c)
			walk(c, depth+1)
		}
	}
	walk(pid, 0)
	return out
}

// SignalTree: envia sig aos descendentes (inclusive os que saíram do grupo via setsid),
// depois ao grupo do processo e ao próprio pid.
func SignalTree(pid int, sig syscall.Signal) {
	if pid <= 0 {
		return
	}
	for _, c := range descendantPids(pid) {
		_ = syscall.Kill(c, sig)
	}
	_ = syscall.Kill(-pid, sig)
	_ = syscall.Kill(pid, sig)
}
