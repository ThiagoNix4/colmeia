package api

import (
	"sync/atomic"
	"testing"
	"time"

	"colmeia/daemon/internal/store"
	"colmeia/daemon/internal/term"
)

// withGrace encurta a janela de auto-saída e a restaura ao fim do teste.
func withGrace(t *testing.T, d time.Duration) {
	t.Helper()
	old := uiGrace
	uiGrace = d
	t.Cleanup(func() { uiGrace = old })
}

// newLifeServer: Server com Quit que conta chamadas e config dir temporário.
func newLifeServer(t *testing.T) (*Server, *atomic.Int32) {
	t.Helper()
	var calls atomic.Int32
	s := newHibServer(t, &hibFake{infos: map[string]*term.Info{}})
	s.cfg.Quit = func() { calls.Add(1) }
	return s, &calls
}

func waitFor(t *testing.T, cond func() bool, d time.Duration) {
	t.Helper()
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestLifecycleQuitOnLastUIRemoved(t *testing.T) {
	withGrace(t, 50*time.Millisecond)
	s, calls := newLifeServer(t)
	s.uis = []*conn{{}} // UI anexada
	s.uiAttached()
	s.uis = nil // última UI saiu (dropConn removeu)
	s.uiDetached()
	waitFor(t, func() bool { return calls.Load() == 1 }, 2*time.Second)
	if got := calls.Load(); got != 1 {
		t.Fatalf("Quit chamado %d vezes, esperava 1", got)
	}
}

func TestLifecycleReattachCancelsQuit(t *testing.T) {
	withGrace(t, 200*time.Millisecond)
	s, calls := newLifeServer(t)
	s.uis = []*conn{{}}
	s.uiAttached()
	s.uis = nil
	s.uiDetached() // agenda a saída
	time.Sleep(50 * time.Millisecond)
	s.uis = []*conn{{}}
	s.uiAttached() // reanexou a tempo: cancela
	time.Sleep(300 * time.Millisecond)
	if got := calls.Load(); got != 0 {
		t.Fatalf("Quit não deveria ser chamado após reanexar, chamou %d", got)
	}
}

func TestLifecycleKeepDaemonPreventsQuit(t *testing.T) {
	withGrace(t, 50*time.Millisecond)
	s, calls := newLifeServer(t)
	if err := store.SetKeepDaemon(true); err != nil {
		t.Fatal(err)
	}
	s.uis = []*conn{{}}
	s.uiAttached()
	s.uis = nil
	s.uiDetached()
	time.Sleep(150 * time.Millisecond)
	if got := calls.Load(); got != 0 {
		t.Fatalf("Quit não deveria ser chamado com keepDaemon=true, chamou %d", got)
	}
}

func TestLifecycleSessionKeepDoesNotPersist(t *testing.T) {
	withGrace(t, 50*time.Millisecond)
	s, calls := newLifeServer(t)
	if _, err := s.keepCmd("", "daemon.keep.session", nil); err != nil {
		t.Fatal(err)
	}
	if store.KeepDaemon() {
		t.Fatal("daemon.keep.session não pode gravar keepDaemon no config.json")
	}
	// reabrir uma UI zera o "manter" da sessão anterior
	s.uis = []*conn{{}}
	s.uiAttached()
	s.uis = nil
	s.uiDetached()
	waitFor(t, func() bool { return calls.Load() == 1 }, 2*time.Second)

	// nova sessão: escolher "manter rodando" segura o daemon só até a próxima UI anexar
	s.uis = []*conn{{}}
	s.uiAttached()
	if _, err := s.keepCmd("", "daemon.keep.session", nil); err != nil {
		t.Fatal(err)
	}
	s.uis = nil
	s.uiDetached()
	time.Sleep(150 * time.Millisecond)
	if got := calls.Load(); got != 1 {
		t.Fatalf("Quit não deveria ser chamado de novo com daemon.keep.session, chamou %d", got)
	}
}

func TestLifecycleNoUIQuitNeverCalled(t *testing.T) {
	withGrace(t, 50*time.Millisecond)
	s, calls := newLifeServer(t)
	s.uiDetached() // nunca anexou: não agenda
	time.Sleep(150 * time.Millisecond)
	if got := calls.Load(); got != 0 {
		t.Fatalf("Quit não deveria ser chamado sem UI anexada, chamou %d", got)
	}
}

func TestKeepCmd(t *testing.T) {
	s, _ := newLifeServer(t)
	if _, err := s.keepCmd("card1", "daemon.keep.set", Args{"keep": true}); err == nil {
		t.Fatal("daemon.keep.set de um card deve ser rejeitado")
	}
	r, err := s.keepCmd("", "daemon.keep.set", Args{"keep": true})
	if err != nil {
		t.Fatalf("set da UI: %v", err)
	}
	if got := r.(Args)["keep"]; got != true {
		t.Fatalf("set: keep=%v", got)
	}
	r, err = s.keepCmd("", "daemon.keep.get", nil)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if got := r.(Args)["keep"]; got != true {
		t.Fatalf("get: keep=%v", got)
	}
	if store.KeepDaemon() != true {
		t.Fatal("KeepDaemon persistido deveria ser true")
	}
}
