//go:build !windows

package term

import (
	"os/exec"
	"strconv"
	"strings"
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
