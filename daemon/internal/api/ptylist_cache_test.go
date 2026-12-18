package api

import (
	"sync"
	"testing"
	"time"

	"colmeia/daemon/internal/term"
)

type ptyListMgr struct {
	term.Manager
	mu     sync.Mutex
	infos  []term.Info
	screen string
	reads  int
}

func (m *ptyListMgr) List() []term.Info {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]term.Info, len(m.infos))
	copy(out, m.infos)
	return out
}

func (m *ptyListMgr) ReadScreen(string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.reads++
	return m.screen, nil
}

func (m *ptyListMgr) update(infos []term.Info, screen string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.infos, m.screen = infos, screen
}

func (m *ptyListMgr) readCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.reads
}

func TestPtyListCachesScreenPerOutput(t *testing.T) {
	created := time.Unix(100, 0)
	active := time.Unix(200, 0)
	trust := "Do you trust the files in this folder?\n❯ 1. Yes, I trust this folder\n  2. No, exit"
	menu := "Teach auto mode\n\n❯ 1. Yes\n  2. No\n\nEnter to confirm · Esc to cancel"
	infos := []term.Info{
		{ID: "c1", Alive: true, Created: created, LastActive: active},
		{ID: "off", Alive: false, Created: created, LastActive: active},
		{ID: "hib", Alive: true, Hibernated: true, Created: created, LastActive: active},
	}
	m := &ptyListMgr{infos: infos, screen: trust}
	s := &Server{cfg: Config{Term: m}}
	t.Cleanup(func() {
		ptyListMu.Lock()
		delete(ptyListCache, s)
		ptyListMu.Unlock()
	})

	list := func() []cardInfo {
		t.Helper()
		v, err := s.handleUI("pty.list", Args{})
		if err != nil {
			t.Fatal(err)
		}
		out, ok := v.([]cardInfo)
		if !ok {
			t.Fatalf("retorno inesperado: %T", v)
		}
		return out
	}

	out := list()
	if len(out) != 3 {
		t.Fatalf("esperava 3 cards, veio %d", len(out))
	}
	if !out[0].Waiting || out[0].WaitingKind != "trust" {
		t.Fatalf("c1 deveria estar esperando trust: %+v", out[0])
	}
	if out[1].Waiting || out[2].Waiting {
		t.Fatalf("card morto/hibernado não deve esperar: %+v %+v", out[1], out[2])
	}
	if got := m.readCount(); got != 1 {
		t.Fatalf("ReadScreen chamado %d vezes, esperava 1 (só card vivo)", got)
	}

	// mesma saída (mesmo LastActive): cache evita novo ReadScreen
	_ = list()
	if got := m.readCount(); got != 1 {
		t.Fatalf("poll sem mudança não deveria reler a tela: %d", got)
	}

	// saída nova: relê e reclassifica
	next := active.Add(time.Second)
	changed := []term.Info{
		{ID: "c1", Alive: true, Created: created, LastActive: next},
		{ID: "off", Alive: false, Created: created, LastActive: active},
		{ID: "hib", Alive: true, Hibernated: true, Created: created, LastActive: active},
	}
	m.update(changed, menu)
	out = list()
	if !out[0].Waiting || out[0].WaitingKind != "menu" {
		t.Fatalf("c1 deveria ter virado menu: %+v", out[0])
	}
	if got := m.readCount(); got != 2 {
		t.Fatalf("saída nova deveria reler a tela uma vez: %d", got)
	}

	// hibernou: não lê tela e limpa o estado waiting
	hib := []term.Info{
		{ID: "c1", Alive: true, Hibernated: true, Created: created, LastActive: next},
		{ID: "off", Alive: false, Created: created, LastActive: active},
		{ID: "hib", Alive: true, Hibernated: true, Created: created, LastActive: active},
	}
	m.update(hib, menu)
	out = list()
	if out[0].Waiting {
		t.Fatalf("card hibernado não deve ficar waiting: %+v", out[0])
	}
	if got := m.readCount(); got != 2 {
		t.Fatalf("card hibernado não deveria ler a tela: %d", got)
	}
}
