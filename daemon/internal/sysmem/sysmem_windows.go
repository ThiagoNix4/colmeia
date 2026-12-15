//go:build windows

package sysmem

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	kernel32       = windows.NewLazySystemDLL("kernel32.dll")
	procMemInfo    = kernel32.NewProc("K32GetProcessMemoryInfo")
	procMemStatusE = kernel32.NewProc("GlobalMemoryStatusEx")
)

type procMemCounters struct {
	cb                         uint32
	pageFaultCount             uint32
	peakWorkingSetSize         uintptr
	workingSetSize             uintptr
	quotaPeakPagedPoolUsage    uintptr
	quotaPagedPoolUsage        uintptr
	quotaPeakNonPagedPoolUsage uintptr
	quotaNonPagedPoolUsage     uintptr
	pagefileUsage              uintptr
	peakPagefileUsage          uintptr
}

type memStatusEx struct {
	length               uint32
	memoryLoad           uint32
	totalPhys            uint64
	availPhys            uint64
	totalPageFile        uint64
	availPageFile        uint64
	totalVirtual         uint64
	availVirtual         uint64
	availExtendedVirtual uint64
}

const mb = 1024 * 1024

func workingSetMB(pid int) float64 {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return 0
	}
	defer windows.CloseHandle(h)
	var c procMemCounters
	c.cb = uint32(unsafe.Sizeof(c))
	if r, _, _ := procMemInfo.Call(uintptr(h), uintptr(unsafe.Pointer(&c)), uintptr(c.cb)); r == 0 {
		return 0
	}
	return float64(c.workingSetSize) / mb
}

func trees(roots []int) map[int]float64 {
	out := make(map[int]float64, len(roots))
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return out
	}
	defer windows.CloseHandle(snap)
	pe := windows.ProcessEntry32{}
	pe.Size = uint32(unsafe.Sizeof(pe))
	kids := map[int][]int{}
	for err = windows.Process32First(snap, &pe); err == nil; err = windows.Process32Next(snap, &pe) {
		if pe.ProcessID != pe.ParentProcessID {
			kids[int(pe.ParentProcessID)] = append(kids[int(pe.ParentProcessID)], int(pe.ProcessID))
		}
	}
	for _, r := range roots {
		out[r] = sumTree(kids, workingSetMB, r)
	}
	return out
}

func system() (float64, float64) {
	var m memStatusEx
	m.length = uint32(unsafe.Sizeof(m))
	if r, _, _ := procMemStatusE.Call(uintptr(unsafe.Pointer(&m))); r == 0 {
		return 0, 0
	}
	return float64(m.availPhys) / mb, float64(m.totalPhys) / mb
}
