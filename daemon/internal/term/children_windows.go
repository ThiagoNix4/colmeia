//go:build windows

package term

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

// descendants: nº de processos descendentes de pid (snapshot Toolhelp).
func descendants(pid int) int {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return 0
	}
	defer windows.CloseHandle(snap)
	pe := windows.ProcessEntry32{}
	pe.Size = uint32(unsafe.Sizeof(pe))
	kids := map[uint32][]uint32{}
	for err = windows.Process32First(snap, &pe); err == nil; err = windows.Process32Next(snap, &pe) {
		kids[pe.ParentProcessID] = append(kids[pe.ParentProcessID], pe.ProcessID)
	}
	return countTree(kids, uint32(pid), 0)
}

func countTree(kids map[uint32][]uint32, p uint32, depth int) int {
	if depth > 16 {
		return 0
	}
	n := 0
	for _, c := range kids[p] {
		n += 1 + countTree(kids, c, depth+1)
	}
	return n
}
