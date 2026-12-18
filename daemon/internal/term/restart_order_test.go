package term

import (
	"io"
	"sync"
	"testing"
	"time"
)

type orderPTY struct {
	ch     chan []byte
	once   sync.Once
	onRead func()
}

func (p *orderPTY) Read(b []byte) (int, error) {
	if p.onRead != nil {
		p.onRead()
	}
	data, ok := <-p.ch
	if !ok {
		return 0, io.EOF
	}
	return copy(b, data), nil
}
func (p *orderPTY) Write(b []byte) (int, error) { return len(b), nil }
func (p *orderPTY) Close() error {
	p.once.Do(func() { close(p.ch) })
	return nil
}
func (p *orderPTY) Resize(int, int) error { return nil }

type orderProc struct {
	pid    int
	onTerm func(bool)
}

func (p *orderProc) Pid() int           { return p.pid }
func (p *orderProc) Wait() (int, error) { return 0, nil }
func (p *orderProc) Terminate(hard bool) {
	if p.onTerm != nil {
		p.onTerm(hard)
	}
}

// Restart encerra/descarta a sessão antiga antes de publicar e ativar a nova.
func TestRestartTerminatesOldBeforeActivatingNew(t *testing.T) {
	m := New(Options{HistoryDir: t.TempDir()}).(*mgr)
	var mu sync.Mutex
	var events []string
	add := func(e string) {
		mu.Lock()
		events = append(events, e)
		mu.Unlock()
	}
	has := func(e string) bool {
		mu.Lock()
		defer mu.Unlock()
		for _, x := range events {
			if x == e {
				return true
			}
		}
		return false
	}
	index := func(e string) int {
		mu.Lock()
		defer mu.Unlock()
		for i, x := range events {
			if x == e {
				return i
			}
		}
		return -1
	}
	oldHook := startProcHook
	var muHook sync.Mutex
	calls := 0
	var ptys []*orderPTY
	startProcHook = func(name string, args []string, dir string, env []string, cols, rows int) (ptyIO, procHandle, error) {
		muHook.Lock()
		defer muHook.Unlock()
		calls++
		pid := 7000 + calls
		if calls == 1 {
			p := &orderPTY{ch: make(chan []byte)}
			ptys = append(ptys, p)
			proc := &orderProc{pid: pid, onTerm: func(bool) {
				add("old-terminated")
				_ = p.Close()
			}}
			return p, proc, nil
		}
		readOnce := sync.Once{}
		p := &orderPTY{ch: make(chan []byte), onRead: func() {
			readOnce.Do(func() { add("new-read") })
		}}
		ptys = append(ptys, p)
		proc := &orderProc{pid: pid, onTerm: func(bool) { _ = p.Close() }}
		return p, proc, nil
	}
	t.Cleanup(func() {
		startProcHook = oldHook
		muHook.Lock()
		all := append([]*orderPTY(nil), ptys...)
		muHook.Unlock()
		for _, p := range all {
			_ = p.Close()
		}
		_ = m.Kill("c1")
	})

	req := SpawnReq{ID: "c1", Command: "fake", Cols: 80, Rows: 24}
	if _, _, err := m.Ensure(req); err != nil {
		t.Fatal(err)
	}
	if err := m.RestartWith(req); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for !has("new-read") && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	oldAt, newAt := index("old-terminated"), index("new-read")
	if oldAt < 0 || newAt < 0 || oldAt > newAt {
		t.Fatalf("ordem inválida: antiga deveria encerrar antes de a nova ativar; eventos=%v", events)
	}
}
