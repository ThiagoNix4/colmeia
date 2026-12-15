//go:build linux

package sysmem

import (
	"bufio"
	"os"
	"strconv"
	"strings"
)

// rssMB: VmRSS de /proc/<pid>/status.
func rssMB(pid int) float64 {
	f, err := os.Open("/proc/" + strconv.Itoa(pid) + "/status")
	if err != nil {
		return 0
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		if v, ok := strings.CutPrefix(sc.Text(), "VmRSS:"); ok {
			return kbField(v) / 1024
		}
	}
	return 0
}

func kbField(v string) float64 {
	f := strings.Fields(v)
	if len(f) == 0 {
		return 0
	}
	n, _ := strconv.ParseFloat(f[0], 64)
	return n
}

// ppid: 4º campo de /proc/<pid>/stat (depois do "(comm)", que pode ter espaços).
func ppid(pid string) (int, bool) {
	b, err := os.ReadFile("/proc/" + pid + "/stat")
	if err != nil {
		return 0, false
	}
	s := string(b)
	i := strings.LastIndexByte(s, ')')
	if i < 0 {
		return 0, false
	}
	f := strings.Fields(s[i+1:])
	if len(f) < 2 {
		return 0, false
	}
	n, err := strconv.Atoi(f[1])
	return n, err == nil
}

func trees(roots []int) map[int]float64 {
	out := make(map[int]float64, len(roots))
	ents, err := os.ReadDir("/proc")
	if err != nil {
		return out
	}
	kids := map[int][]int{}
	for _, e := range ents {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		if pp, ok := ppid(e.Name()); ok && pp != pid {
			kids[pp] = append(kids[pp], pid)
		}
	}
	for _, r := range roots {
		out[r] = sumTree(kids, rssMB, r)
	}
	return out
}

func system() (float64, float64) {
	f, err := os.Open("/proc/meminfo")
	if err != nil {
		return 0, 0
	}
	defer f.Close()
	var avail, total float64
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		l := sc.Text()
		if v, ok := strings.CutPrefix(l, "MemAvailable:"); ok {
			avail = kbField(v) / 1024
		} else if v, ok := strings.CutPrefix(l, "MemTotal:"); ok {
			total = kbField(v) / 1024
		}
	}
	return avail, total
}
