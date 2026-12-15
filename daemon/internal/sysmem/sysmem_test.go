package sysmem

import (
	"os"
	"testing"
)

func TestSumTreeCycleAndDepth(t *testing.T) {
	kids := map[int][]int{1: {2, 3}, 2: {4}, 4: {1}} // laço 1→2→4→1
	got := sumTree(kids, func(int) float64 { return 10 }, 1)
	if got != 40 {
		t.Fatalf("soma = %v, quero 40 (1,2,3,4 uma vez cada)", got)
	}
}

func TestMeasuresSelf(t *testing.T) {
	m := Trees([]int{os.Getpid()})
	avail, total := System()
	if total == 0 {
		t.Skip("plataforma sem medição")
	}
	if m[os.Getpid()] <= 0 {
		t.Fatalf("RAM do próprio processo = %v", m[os.Getpid()])
	}
	if avail <= 0 || avail > total {
		t.Fatalf("avail=%v total=%v", avail, total)
	}
}
