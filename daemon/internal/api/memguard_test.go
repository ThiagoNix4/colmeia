package api

import (
	"testing"
	"time"

	"colmeia/daemon/internal/store"
	"colmeia/daemon/internal/term"
)

func fakeMem(t *testing.T, mb map[int]float64, avail, total float64) {
	oldT, oldS := memTrees, memSystem
	t.Cleanup(func() { memTrees, memSystem = oldT, oldS })
	memTrees = func(roots []int) map[int]float64 {
		out := map[int]float64{}
		for _, r := range roots {
			out[r] = mb[r]
		}
		return out
	}
	memSystem = func() (float64, float64) { return avail, total }
}

func memCards() *hibFake {
	old := time.Now().Add(-time.Minute)
	mk := func(id, preset string, pid int, last time.Time) *term.Info {
		return &term.Info{ID: id, Preset: preset, Alive: true, Pid: pid, LastActive: last}
	}
	return &hibFake{infos: map[string]*term.Info{
		"mgr":    mk("mgr", store.ManagerID, 1, old),   // maior, mas Manager nunca
		"recent": mk("recent", "agent", 2, time.Now()), // em uso
		"busy":   mk("busy", "agent", 3, old),          // build rodando
		"nohib":  mk("nohib", "agent", 4, old),         // marcado para não hibernar
		"shell":  mk("shell", "sh", 5, old),            // shell não retoma
		"big":    mk("big", "agent", 6, old),           // ← alvo
		"small":  mk("small", "agent", 7, old),
	}, desc: map[string]int{}}
}

var memMB = map[int]float64{1: 5000, 2: 4000, 3: 3000, 4: 2500, 5: 2400, 6: 900, 7: 300}

func TestMemPressureHibernatesBiggestIdleAgent(t *testing.T) {
	f := memCards()
	s := newHibServer(t, f)
	_ = store.SaveWorkspace(store.Workspace{"name": "default", "cards": []any{map[string]any{"id": "nohib", "noHibernate": true}}})
	for id := range f.infos {
		s.setBase(id, 0)
	}
	f.desc["busy"] = 2
	fakeMem(t, memMB, 500, 16000) // 500 MB livres de 16 GB: apertado
	s.memPass(1)
	if len(f.hib) != 1 || f.hib[0] != "big" {
		t.Fatalf("deve hibernar só 'big', got %v", f.hib)
	}
}

func TestMemPressureNeedsHibernateOnAndLowRAM(t *testing.T) {
	f := memCards()
	s := newHibServer(t, f)
	for id := range f.infos {
		s.setBase(id, 0)
	}
	fakeMem(t, memMB, 500, 16000)
	s.memPass(0) // hibernação desligada: só mede
	fakeMem(t, memMB, 8000, 16000)
	s.memPass(1) // RAM folgada
	if len(f.hib) != 0 {
		t.Fatalf("nada deveria hibernar, got %v", f.hib)
	}
}

func TestLowMemMB(t *testing.T) {
	for total, want := range map[float64]float64{4000: 700, 16000: 1600, 64000: 3072} {
		if got := lowMemMB(total); got != want {
			t.Fatalf("lowMemMB(%v) = %v, quero %v", total, got, want)
		}
	}
}
