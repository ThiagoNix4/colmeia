//go:build windows

package api

import (
	"os/exec"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func procAlive(pid uint32) bool {
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, pid)
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	r, _ := windows.WaitForSingleObject(h, 0)
	return r == uint32(windows.WAIT_TIMEOUT)
}

func childrenOf(pid uint32) []uint32 {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil
	}
	defer windows.CloseHandle(snap)
	var pe windows.ProcessEntry32
	pe.Size = uint32(568)
	var out []uint32
	for err = windows.Process32First(snap, &pe); err == nil; err = windows.Process32Next(snap, &pe) {
		if pe.ParentProcessID == pid {
			out = append(out, pe.ProcessID)
		}
	}
	return out
}

// bindTree derruba também os netos (o caso do shim opencode.cmd → node/bun).
func TestBindTreeKillsGrandchildren(t *testing.T) {
	c := exec.Command("cmd.exe", "/c", "ping -n 30 127.0.0.1 >NUL")
	hideWindow(c)
	if err := c.Start(); err != nil {
		t.Fatal(err)
	}
	kill := bindTree(c)
	var kids []uint32
	for i := 0; i < 50 && len(kids) == 0; i++ {
		time.Sleep(100 * time.Millisecond)
		kids = childrenOf(uint32(c.Process.Pid))
	}
	if len(kids) == 0 {
		kill()
		t.Skip("cmd.exe não abriu o ping a tempo")
	}
	kill()
	_ = c.Wait()
	time.Sleep(300 * time.Millisecond)
	for _, k := range kids {
		if procAlive(k) {
			t.Fatalf("neto %d sobreviveu ao kill da árvore", k)
		}
	}
}
