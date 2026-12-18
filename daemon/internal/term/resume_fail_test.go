package term

import (
	"errors"
	"io"
	"sync"
	"testing"
	"time"

	"github.com/charmbracelet/x/vt"
)

type fakePTY struct {
	ch   chan []byte
	once sync.Once
}

func newFakePTY() *fakePTY { return &fakePTY{ch: make(chan []byte)} }

func (p *fakePTY) Read(b []byte) (int, error) {
	data, ok := <-p.ch
	if !ok {
		return 0, io.EOF
	}
	return copy(b, data), nil
}
func (p *fakePTY) Write(b []byte) (int, error) { return len(b), nil }
func (p *fakePTY) Close() error {
	p.once.Do(func() { close(p.ch) })
	return nil
}
func (p *fakePTY) Resize(int, int) error { return nil }

type fakeProc struct{ pid int }

func (p *fakeProc) Pid() int            { return p.pid }
func (p *fakeProc) Wait() (int, error)  { return 0, nil }
func (p *fakeProc) Terminate(hard bool) {}

// RestartWith/Wake com spawn falhando preservam a sessão/stub existente (não somem do mapa).
func TestRestartAndWakeFailureKeepsSession(t *testing.T) {
	m := New(Options{HistoryDir: t.TempDir()}).(*mgr)
	var mu sync.Mutex
	fail := false
	var ptys []*fakePTY
	pid := 1000
	oldHook := startProcHook
	startProcHook = func(name string, args []string, dir string, env []string, cols, rows int) (ptyIO, procHandle, error) {
		mu.Lock()
		defer mu.Unlock()
		if fail {
			return nil, nil, errors.New("spawn simulado falhou")
		}
		pid++
		p := newFakePTY()
		ptys = append(ptys, p)
		return p, &fakeProc{pid: pid}, nil
	}
	setFail := func(v bool) {
		mu.Lock()
		fail = v
		mu.Unlock()
	}
	t.Cleanup(func() {
		startProcHook = oldHook
		mu.Lock()
		all := append([]*fakePTY(nil), ptys...)
		mu.Unlock()
		for _, p := range all {
			_ = p.Close()
		}
		for _, id := range []string{"c1", "c2"} {
			if s := m.get(id); s != nil {
				select {
				case <-s.done:
				case <-time.After(time.Second):
				}
			}
			_ = m.Kill(id)
		}
	})

	if _, _, err := m.Ensure(SpawnReq{ID: "c1", Command: "fake", Cols: 80, Rows: 24}); err != nil {
		t.Fatal(err)
	}
	before, ok := m.Get("c1")
	if !ok || !before.Alive {
		t.Fatalf("sessão inicial: %+v", before)
	}
	setFail(true)
	if err := m.RestartWith(SpawnReq{ID: "c1", Command: "fake", Cols: 80, Rows: 24}); err == nil {
		t.Fatal("RestartWith deveria falhar com spawn quebrado")
	}
	after, ok := m.Get("c1")
	if !ok || !after.Alive || after.Pid != before.Pid {
		t.Fatalf("sessão antiga deveria continuar no mapa após falha do restart: %+v (antes %+v)", after, before)
	}

	// stub hibernado: wake com falha mantém o stub; com sucesso substitui a sessão
	stub := &session{
		meta: Info{ID: "c2", Preset: "p", Title: "Stub"}, proc: &fakeProc{pid: 222},
		ptmx: newFakePTY(), emu: vt.NewEmulator(80, 24), cols: 80, rows: 24,
		ring: []byte("saida antiga"), hibernated: true, done: make(chan struct{}),
	}
	close(stub.done)
	m.mu.Lock()
	m.ss["c2"] = stub
	m.mu.Unlock()
	if err := m.Wake(SpawnReq{ID: "c2", Command: "fake", Cols: 80, Rows: 24}); err == nil {
		t.Fatal("Wake deveria falhar com spawn quebrado")
	}
	info, ok := m.Get("c2")
	if !ok || !info.Hibernated || info.Alive || m.get("c2") != stub {
		t.Fatalf("stub deveria permanecer após falha do wake: %+v", info)
	}
	setFail(false)
	if err := m.Wake(SpawnReq{ID: "c2", Command: "fake", Cols: 80, Rows: 24}); err != nil {
		t.Fatalf("wake com spawn ok: %v", err)
	}
	info, ok = m.Get("c2")
	if !ok || !info.Alive || info.Hibernated || m.get("c2") == stub {
		t.Fatalf("wake deveria trocar o stub por sessão viva: %+v", info)
	}
}
