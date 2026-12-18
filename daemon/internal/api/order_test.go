package api

import (
	"encoding/json"
	"sync"
	"testing"
	"time"

	"colmeia/daemon/internal/term"
)

// orderMgr: registra a ordem de Send e Write; Send demora conforme o card para expor execução fora de ordem.
type orderMgr struct {
	fakeTerm
	mu        sync.Mutex
	events    []string
	sendDelay time.Duration
	delays    map[string]time.Duration // atraso de Send por card
	wrote     chan string              // avisa cada Write concluído
}

func (m *orderMgr) Get(id string) (term.Info, bool) {
	return term.Info{ID: id, Title: "Card", Alive: true}, true
}
func (m *orderMgr) ReadScreen(string) (string, error) { return "> \n", nil }
func (m *orderMgr) WaitIdle(string, time.Duration, time.Duration) (bool, time.Duration) {
	return true, 0
}
func (m *orderMgr) Send(id, text string, enter bool) bool {
	d := m.sendDelay
	if dd, ok := m.delays[id]; ok {
		d = dd
	}
	time.Sleep(d)
	m.mu.Lock()
	m.events = append(m.events, "send:"+text)
	m.mu.Unlock()
	return true
}
func (m *orderMgr) Write(id string, d []byte) error {
	m.mu.Lock()
	m.events = append(m.events, "write:"+string(d))
	m.mu.Unlock()
	if m.wrote != nil {
		m.wrote <- id
	}
	return nil
}
func (m *orderMgr) snapshot() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]string(nil), m.events...)
}

// waitEvents: espera até n eventos (com limite), para o dispatch assíncrono.
func (m *orderMgr) waitEvents(t *testing.T, n int, limit time.Duration) []string {
	t.Helper()
	deadline := time.Now().Add(limit)
	for {
		got := m.snapshot()
		if len(got) >= n {
			return got
		}
		if time.Now().After(deadline) {
			t.Fatalf("esperava %d eventos, vieram %v", n, got)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestDispatchKeepsPtySendBeforeWrite(t *testing.T) {
	m := &orderMgr{sendDelay: 40 * time.Millisecond}
	s := &Server{cfg: Config{Term: m}}
	c := &conn{out: make(chan []byte, 8), done: make(chan struct{})}
	c.ui.Store(true)

	sendLine, _ := json.Marshal(Args{"id": 1, "cmd": "pty.send", "args": Args{"ids": []any{"c1"}, "text": "oi"}})
	writeLine, _ := json.Marshal(Args{"id": 2, "cmd": "pty.write", "args": Args{"id": "c1", "data": "x"}})
	s.dispatch(c, append(sendLine, '\n'))
	s.dispatch(c, append(writeLine, '\n'))

	got := m.waitEvents(t, 2, 2*time.Second)
	if len(got) != 2 || got[0] != "send:oi" || got[1] != "write:x" {
		t.Fatalf("ordem errada entre pty.send e pty.write: %v", got)
	}
}

func TestDispatchSlowPtySendDoesNotDelayOtherCard(t *testing.T) {
	m := &orderMgr{sendDelay: 300 * time.Millisecond, wrote: make(chan string, 4)}
	s := &Server{cfg: Config{Term: m}}
	c := &conn{out: make(chan []byte, 8), done: make(chan struct{})}
	c.ui.Store(true)

	sendLine, _ := json.Marshal(Args{"id": 1, "cmd": "pty.send", "args": Args{"ids": []any{"c1"}, "text": "oi"}})
	writeLine, _ := json.Marshal(Args{"id": 2, "cmd": "pty.write", "args": Args{"id": "c2", "data": "y"}})
	s.dispatch(c, append(sendLine, '\n'))
	s.dispatch(c, append(writeLine, '\n'))

	select {
	case id := <-m.wrote:
		if id != "c2" {
			t.Fatalf("write de outro card chegou, mas era %q", id)
		}
	case <-time.After(150 * time.Millisecond):
		t.Fatal("pty.write do card c2 ficou atrás do pty.send lento do card c1")
	}
	got := m.waitEvents(t, 2, 2*time.Second)
	if len(got) != 2 || got[0] != "write:y" || got[1] != "send:oi" {
		t.Fatalf("esperava write do c2 antes do send lento do c1: %v", got)
	}
}
