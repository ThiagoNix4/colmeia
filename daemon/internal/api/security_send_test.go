package api

import (
	"strings"
	"sync"
	"testing"
	"time"

	"colmeia/daemon/internal/term"
)

type screenMgr struct {
	fakeTerm
	screen string
	sent   int
}

func (m *screenMgr) Get(string) (term.Info, bool) {
	return term.Info{ID: "c1", Title: "Card", Alive: true}, true
}
func (m *screenMgr) ReadScreen(string) (string, error) { return m.screen, nil }
func (m *screenMgr) Send(string, string, bool) bool    { m.sent++; return true }
func (m *screenMgr) WaitIdle(string, time.Duration, time.Duration) (bool, time.Duration) {
	return true, 0
}

func sendResult(t *testing.T, out any) (sent []string, blocked []Args) {
	t.Helper()
	m, ok := out.(Args)
	if !ok {
		t.Fatalf("retorno inesperado: %T %v", out, out)
	}
	sent, _ = m["sent"].([]string)
	blocked, _ = m["blocked"].([]Args)
	return sent, blocked
}

func TestUIPtySendBlocksTrustAndMenu(t *testing.T) {
	cases := []struct {
		screen string
		msg    string
	}{
		{"Do you trust the files in this folder?\n❯ 1. Yes, I trust this folder\n  2. No, exit", "trust"},
		{"Bash command\n  ls\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n\nEsc to cancel", "open menu"},
	}
	for _, c := range cases {
		m := &screenMgr{screen: c.screen}
		s := &Server{cfg: Config{Term: m}}
		out, err := s.handleUI("pty.send", Args{"ids": []any{"c1"}, "text": "sim"})
		if err != nil {
			t.Fatalf("lote com bloqueado não deve abortar com erro: %v", err)
		}
		sent, blocked := sendResult(t, out)
		if len(sent) != 0 || len(blocked) != 1 || blocked[0]["id"] != "c1" {
			t.Fatalf("esperava bloqueado c1: sent=%v blocked=%v", sent, blocked)
		}
		if got, _ := blocked[0]["error"].(string); !strings.Contains(got, c.msg) {
			t.Fatalf("erro real de trust/menu deveria vir no bloqueado, veio %q", got)
		}
		if m.sent != 0 {
			t.Fatalf("não pode digitar no card bloqueado (enviou %d)", m.sent)
		}
	}

	m := &screenMgr{screen: "> \n  ? for shortcuts"}
	s := &Server{cfg: Config{Term: m}}
	out, err := s.handleUI("pty.send", Args{"ids": []any{"c1"}, "text": "ola"})
	if err != nil {
		t.Fatal(err)
	}
	sent, blocked := sendResult(t, out)
	if len(sent) != 1 || sent[0] != "c1" || len(blocked) != 0 || m.sent != 1 {
		t.Fatalf("card livre deveria receber: sent=%v blocked=%v sentCount=%d", sent, blocked, m.sent)
	}
}

type batchSendMgr struct {
	fakeTerm
	mu      sync.Mutex
	infos   map[string]*term.Info
	screens map[string]string
	readIDs map[string]int
	sent    []string
}

func (m *batchSendMgr) Get(id string) (term.Info, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if i := m.infos[id]; i != nil {
		return *i, true
	}
	return term.Info{}, false
}
func (m *batchSendMgr) ReadScreen(id string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.readIDs == nil {
		m.readIDs = map[string]int{}
	}
	m.readIDs[id]++
	return m.screens[id], nil
}
func (m *batchSendMgr) Send(id, text string, enter bool) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	i := m.infos[id]
	if i == nil || !i.Alive || i.Hibernated {
		return false
	}
	m.sent = append(m.sent, id+":"+text)
	return true
}
func (m *batchSendMgr) WaitIdle(string, time.Duration, time.Duration) (bool, time.Duration) {
	return true, 0
}
func (m *batchSendMgr) Wake(r term.SpawnReq) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if i := m.infos[r.ID]; i != nil {
		i.Hibernated, i.Alive = false, true
	}
	return nil
}
func (m *batchSendMgr) Descendants(string) int { return 0 }

func TestUIPtySendBatchPartialAndHibernated(t *testing.T) {
	m := &batchSendMgr{
		infos: map[string]*term.Info{
			"ok":   {ID: "ok", Preset: "agent", Alive: true},
			"menu": {ID: "menu", Preset: "agent", Alive: true},
			"hib":  {ID: "hib", Preset: "agent", Hibernated: true},
		},
		screens: map[string]string{
			// tela antiga do card hibernado ainda mostra trust: não pode bloquear o lote
			"hib":  "Do you trust the files in this folder?\n❯ 1. Yes, I trust this folder\n  2. No, exit",
			"menu": "Bash command\n  ls\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n\nEsc to cancel",
			"ok":   "> \n  ? for shortcuts",
		},
	}
	s := newHibServer(t, nil)
	s.cfg.Term = m
	s.presets = nil

	out, err := s.handleUI("pty.send", Args{"ids": []any{"ok", "menu", "hib"}, "text": "oi"})
	if err != nil {
		t.Fatalf("lote parcial não pode falhar inteiro: %v", err)
	}
	sent, blocked := sendResult(t, out)
	if strings.Join(sent, ",") != "ok,hib" {
		t.Fatalf("enviados = %v, esperava ok e hib", sent)
	}
	if len(blocked) != 1 || blocked[0]["id"] != "menu" {
		t.Fatalf("bloqueados = %v, esperava menu", blocked)
	}
	if msg, _ := blocked[0]["error"].(string); !strings.Contains(msg, "open menu") {
		t.Fatalf("erro específico do menu esperado, veio %q", msg)
	}
	if m.readIDs["hib"] != 0 {
		t.Fatalf("card hibernado não deveria ter a tela lida para bloquear: %v", m.readIDs)
	}
	waitFor(t, func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return len(m.sent) == 2
	}, 2*time.Second)
	m.mu.Lock()
	gotSent := append([]string(nil), m.sent...)
	m.mu.Unlock()
	if strings.Join(gotSent, ",") != "ok:oi,hib:oi" {
		t.Fatalf("sent = %v", gotSent)
	}
}
