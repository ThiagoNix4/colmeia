package api

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"colmeia/daemon/internal/store"
	"colmeia/daemon/internal/term"
)

func TestResolveCwdOrder(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	root, other := t.TempDir(), t.TempDir()
	if got := resolveCwdIn(other, root); got != other {
		t.Fatalf("card cwd: %s", got)
	}
	if got := resolveCwdIn("", root); got != root {
		t.Fatalf("raiz: %s", got)
	}
	sub := filepath.Join(root, "novo")
	if got := resolveCwdIn(sub, root); got != sub || !isDir(sub) {
		t.Fatalf("sub da raiz deve ser criado: %s", got)
	}
	out := filepath.Join(other, "x", "y") // fora da raiz: não cria
	if got := resolveCwdIn(out, root); got != root || isDir(out) {
		t.Fatalf("fora da raiz: %s", got)
	}
	missing := filepath.Join(t.TempDir(), "naoexiste")
	if got := resolveCwdIn("", missing); got != home {
		t.Fatalf("raiz inexistente → HOME, got %s", got)
	}
	if _, err := os.Stat(missing); err == nil {
		t.Fatal("raiz não pode ser criada")
	}
}

// hibFake: Manager mínimo em memória para testar wake/sweeper.
type hibFake struct {
	term.Manager
	mu    sync.Mutex
	infos map[string]*term.Info
	desc  map[string]int
	sent  []string
	woke  int
	hib   []string
}

func (f *hibFake) Get(id string) (term.Info, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if i := f.infos[id]; i != nil {
		return *i, true
	}
	return term.Info{}, false
}
func (f *hibFake) List() []term.Info {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []term.Info
	for _, i := range f.infos {
		out = append(out, *i)
	}
	return out
}
func (f *hibFake) Hibernate(id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.infos[id].Hibernated, f.infos[id].Alive = true, false
	f.hib = append(f.hib, id)
	return nil
}
func (f *hibFake) Wake(r term.SpawnReq) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.infos[r.ID].Hibernated, f.infos[r.ID].Alive = false, true
	f.woke++
	return nil
}
func (f *hibFake) WaitIdle(string, time.Duration, time.Duration) (bool, time.Duration) {
	return true, 0
}
func (f *hibFake) Descendants(id string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.desc[id]
}
func (f *hibFake) Send(id, text string, enter bool) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.infos[id].Hibernated {
		return false
	}
	f.sent = append(f.sent, id+":"+text)
	return true
}
func (f *hibFake) ShellPids() map[int]string              { return nil }
func (f *hibFake) Subscribe() (<-chan term.Event, func()) { return make(chan term.Event), func() {} }

func newHibServer(t *testing.T, f *hibFake) *Server {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", os.Getenv("HOME"))
	s := New(Config{Term: f})
	s.presets = []store.Preset{
		{ID: "agent", Tool: "claude", Command: "claude"},
		{ID: "sh", Command: "bash -c 'claude x'"},
		{ID: store.ManagerID, Tool: "claude", Command: "claude"},
	}
	return s
}

func TestSendWakesHibernated(t *testing.T) {
	f := &hibFake{infos: map[string]*term.Info{"c1": {ID: "c1", Preset: "agent", Hibernated: true}}}
	s := newHibServer(t, f)
	if !(waker{f, s}).Send("c1", "oi", true) {
		t.Fatal("send deve acordar e entregar")
	}
	if f.woke != 1 || len(f.sent) != 1 || f.sent[0] != "c1:oi" {
		t.Fatalf("woke=%d sent=%v", f.woke, f.sent)
	}
}

func TestSweepSkips(t *testing.T) {
	old := time.Now().Add(-time.Hour)
	mk := func(id, preset string) *term.Info {
		return &term.Info{ID: id, Preset: preset, Alive: true, LastActive: old}
	}
	f := &hibFake{
		infos: map[string]*term.Info{
			"ok": mk("ok", "agent"), "focus": mk("focus", "agent"), "mgr": mk("mgr", store.ManagerID),
			"shell": mk("shell", "sh"), "nohib": mk("nohib", "agent"), "busy": mk("busy", "agent"),
			"fresh": {ID: "fresh", Preset: "agent", Alive: true, LastActive: time.Now()},
		},
		desc: map[string]int{},
	}
	s := newHibServer(t, f)
	_ = store.SaveWorkspace(store.Workspace{"name": "default", "cards": []any{map[string]any{"id": "nohib", "noHibernate": true}}})
	s.cardFocus(Args{"id": "focus"})
	s.hibernateSweep(5) // 1º passe: baseline (busy=0)
	f.mu.Lock()
	for _, id := range []string{"ok", "focus"} { // busy segue o fluxo original do teste
		f.infos[id].Hibernated, f.infos[id].Alive = false, true
	}
	f.hib = nil
	f.mu.Unlock()
	f.desc["busy"] = 3 // build longo iniciou depois do baseline
	s.hibernateSweep(5)
	got := map[string]bool{}
	for _, id := range f.hib {
		got[id] = true
	}
	if len(f.hib) != 2 || !got["ok"] || !got["focus"] {
		t.Fatalf("só 'ok' e 'focus' (foco não protege) hibernam, got %v", f.hib)
	}
}

func TestSweepIgnoresFocusAndUsesOneMinute(t *testing.T) {
	f := &hibFake{infos: map[string]*term.Info{
		"idle":   {ID: "idle", Preset: "agent", Alive: true, LastActive: time.Now().Add(-70 * time.Second)},
		"recent": {ID: "recent", Preset: "agent", Alive: true, LastActive: time.Now().Add(-30 * time.Second)},
	}, desc: map[string]int{}}
	s := newHibServer(t, f)
	s.uis = []*conn{{}} // UI conectada sem relatório de foco: não bloqueia mais
	s.hibernateSweep(1)
	if len(f.hib) != 1 || f.hib[0] != "idle" {
		t.Fatalf("1 min: só 'idle' hiberna, got %v", f.hib)
	}
}

func TestIsResumableAgent(t *testing.T) {
	for p, want := range map[store.Preset]bool{
		{Tool: "claude"}: true, {Command: "claude --x"}: true, {Command: `C:\x\opencode.exe`}: true,
		{Tool: "custom", Command: "claude"}: false, {Command: "bash -c claude"}: false,
	} {
		if isResumableAgent(p) != want {
			t.Fatalf("%+v want %v", p, want)
		}
	}
}

func (f *hibFake) Write(id string, d []byte) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.infos[id].Hibernated {
		return errors.New("hibernado")
	}
	f.sent = append(f.sent, id+":"+string(d))
	return nil
}
func (f *hibFake) Kill(string) error { return nil }

func TestWakeSeedsBaselineAndKillDropsIt(t *testing.T) {
	f := &hibFake{infos: map[string]*term.Info{"c1": {ID: "c1", Preset: "agent", Hibernated: true}}, desc: map[string]int{"c1": 2}}
	s := newHibServer(t, f)
	if err := s.wake("c1"); err != nil {
		t.Fatal(err)
	}
	if s.baseMap()["c1"] != 2 {
		t.Fatalf("baseline no wake: %v", s.baseMap())
	}
	_ = (waker{f, s}).Kill("c1")
	if _, ok := s.baseMap()["c1"]; ok {
		t.Fatal("kill deve limpar baseline")
	}
}

func TestUIWriteKeepsOrderWhileWaking(t *testing.T) {
	f := &hibFake{infos: map[string]*term.Info{"c1": {ID: "c1", Preset: "agent", Hibernated: true}}, desc: map[string]int{}}
	s := newHibServer(t, f)
	for _, d := range []string{"a", "b", "c"} {
		if _, err := s.handleUI("pty.write", Args{"id": "c1", "data": d}); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 100; i++ {
		f.mu.Lock()
		n := len(f.sent)
		f.mu.Unlock()
		if n == 3 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if got := strings.Join(f.sent, ","); got != "c1:a,c1:b,c1:c" {
		t.Fatalf("ordem: %s", got)
	}
}

func TestManualHibernateOnlyAgents(t *testing.T) {
	f := &hibFake{infos: map[string]*term.Info{
		"shell": {ID: "shell", Preset: "sh", Alive: true},
		"ag":    {ID: "ag", Preset: "agent", Alive: true},
	}}
	s := newHibServer(t, f)
	if _, err := s.hibernateCmd("", "card.hibernate", Args{"id": "shell"}); err == nil {
		t.Fatal("shell não pode hibernar (perderia o processo)")
	}
	if _, err := s.hibernateCmd("", "card.hibernate", Args{"id": "ag"}); err != nil {
		t.Fatalf("agente deve hibernar: %v", err)
	}
	if len(f.hib) != 1 || f.hib[0] != "ag" {
		t.Fatalf("hib=%v", f.hib)
	}
}
