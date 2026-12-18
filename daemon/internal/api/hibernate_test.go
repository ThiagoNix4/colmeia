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
	if got := resolveCwdIn(other, root, true); got != root {
		t.Fatalf("card novo com cwd fora da raiz deve cair na raiz do workspace: %s", got)
	}
	if got := resolveCwdIn(other, root, false); got != other {
		t.Fatalf("card existente fora da raiz mantém a pasta salva: %s", got)
	}
	if got := resolveCwdIn("", root, true); got != root {
		t.Fatalf("raiz: %s", got)
	}
	sub := filepath.Join(root, "novo")
	if got := resolveCwdIn(sub, root, true); got != sub || !isDir(sub) {
		t.Fatalf("sub da raiz deve ser criado: %s", got)
	}
	out := filepath.Join(other, "x", "y") // fora da raiz: não cria
	if got := resolveCwdIn(out, root, true); got != root || isDir(out) {
		t.Fatalf("fora da raiz: %s", got)
	}
	if got := resolveCwdIn(out, root, false); got != root || isDir(out) {
		t.Fatalf("existente com pasta fora da raiz inexistente cai na raiz: %s", got)
	}
	missing := filepath.Join(t.TempDir(), "naoexiste")
	if got := resolveCwdIn("", missing, true); got != home {
		t.Fatalf("raiz inexistente → HOME, got %s", got)
	}
	if _, err := os.Stat(missing); err == nil {
		t.Fatal("raiz não pode ser criada")
	}
	// Sem raiz definida (workspace legado), respeita o cwd existente do card.
	if got := resolveCwdIn(other, "", false); got != other {
		t.Fatalf("sem raiz: cwd existente vale, got %s", got)
	}
	// Subpasta da raiz continua valendo.
	inside := filepath.Join(root, "sub")
	if err := os.MkdirAll(inside, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := resolveCwdIn(inside, root, true); got != inside {
		t.Fatalf("subpasta da raiz: got %s want %s", got, inside)
	}
}

// hibFake: Manager mínimo em memória para testar wake/sweeper.
type hibFake struct {
	term.Manager
	mu            sync.Mutex
	infos         map[string]*term.Info
	desc          map[string]int
	sent          []string
	woke          int
	hib           []string
	wakeErr       error
	wakeDead      bool
	readText      string
	readScreen    string
	waitCalls     int
	waitNeverIdle bool
	waitIdle      time.Duration
	waitTimeout   time.Duration
}

func (f *hibFake) Read(string, int) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.readText, nil
}
func (f *hibFake) ReadScreen(string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.readScreen, nil
}
func (f *hibFake) WaitIdleCalls() int { f.mu.Lock(); defer f.mu.Unlock(); return f.waitCalls }
func (f *hibFake) LastWait() (time.Duration, time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.waitIdle, f.waitTimeout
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
	if f.wakeErr != nil {
		return f.wakeErr
	}
	f.woke++
	if f.wakeDead {
		f.infos[r.ID].Hibernated, f.infos[r.ID].Alive = false, false
		return nil
	}
	f.infos[r.ID].Hibernated, f.infos[r.ID].Alive = false, true
	return nil
}
func (f *hibFake) WaitIdle(_ string, idle, timeout time.Duration) (bool, time.Duration) {
	f.mu.Lock()
	f.waitCalls++
	f.waitIdle, f.waitTimeout = idle, timeout
	never := f.waitNeverIdle
	f.mu.Unlock()
	if never {
		return false, timeout
	}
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
	if f.infos[id] == nil || !f.infos[id].Alive || f.infos[id].Hibernated {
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

func TestCLISendWakesHibernated(t *testing.T) {
	f := &hibFake{infos: map[string]*term.Info{"c1": {ID: "c1", Preset: "agent", Hibernated: true}}}
	s := newHibServer(t, f)
	if _, err := s.handleCLI("", "send", Args{"id": "c1", "text": "oi"}); err != nil {
		t.Fatal(err)
	}
	if f.woke != 1 || len(f.sent) != 1 || f.sent[0] != "c1:oi" {
		t.Fatalf("woke=%d sent=%v", f.woke, f.sent)
	}
}

func TestCLISendWakeErrorIsClear(t *testing.T) {
	f := &hibFake{
		infos:   map[string]*term.Info{"c1": {ID: "c1", Preset: "agent", Hibernated: true}},
		wakeErr: errors.New("opencode recusou --session"),
	}
	s := newHibServer(t, f)
	_, err := s.handleCLI("", "send", Args{"id": "c1", "text": "oi"})
	if err == nil || !strings.Contains(err.Error(), "acordar") || !strings.Contains(err.Error(), "--session") {
		t.Fatalf("erro do wake deve aparecer no send, veio %v", err)
	}
	if strings.Count(strings.ToLower(err.Error()), "acordar") != 1 {
		t.Fatalf("prefixo de wake duplicado: %v", err)
	}
	if strings.Contains(err.Error(), "card encerrado") {
		t.Fatalf("erro não pode ser mascarado como card encerrado: %v", err)
	}
	if len(f.sent) != 0 {
		t.Fatalf("não pode enviar quando o wake falha: %v", f.sent)
	}
}

func TestSendWaitsReadyForFreshCard(t *testing.T) {
	now := time.Now()
	f := &hibFake{infos: map[string]*term.Info{
		"c1": {ID: "c1", Preset: "agent", Alive: true, Created: now.Add(-time.Second), LastActive: now},
	}}
	s := newHibServer(t, f)
	if _, err := s.handleCLI("", "send", Args{"id": "c1", "text": "oi"}); err != nil {
		t.Fatal(err)
	}
	if f.WaitIdleCalls() == 0 {
		t.Fatal("send em card recém-criado deve esperar ficar pronto (WaitIdle)")
	}
	if len(f.sent) != 1 || f.sent[0] != "c1:oi" {
		t.Fatalf("sent=%v", f.sent)
	}
}

func TestSendProceedsWhenCardNeverIdles(t *testing.T) {
	now := time.Now()
	f := &hibFake{
		infos: map[string]*term.Info{
			"c1": {ID: "c1", Preset: "agent", Alive: true, Created: now.Add(-time.Second), LastActive: now},
		},
		waitNeverIdle: true, // card continua emitindo saída (spinner): nunca fica ocioso
	}
	s := newHibServer(t, f)
	if _, err := s.handleCLI("", "send", Args{"id": "c1", "text": "oi"}); err != nil {
		t.Fatalf("não ficar ocioso não pode dar erro: %v", err)
	}
	if f.WaitIdleCalls() == 0 {
		t.Fatal("deveria tentar esperar ficar ocioso ao menos uma vez")
	}
	idle, timeout := f.LastWait()
	if idle <= 0 || timeout <= 0 || timeout > 3*time.Second {
		t.Fatalf("espera de idle deve ser limitada (~2-3s), veio idle=%v timeout=%v", idle, timeout)
	}
	if len(f.sent) != 1 || f.sent[0] != "c1:oi" {
		t.Fatalf("deveria enviar mesmo sem ficar ocioso: %v", f.sent)
	}
}

func TestCLIKeyWakesHibernated(t *testing.T) {
	f := &hibFake{infos: map[string]*term.Info{"c1": {ID: "c1", Preset: "agent", Hibernated: true}}, desc: map[string]int{}}
	s := newHibServer(t, f)
	if _, err := s.handleCLI("", "key", Args{"id": "c1", "data": "\x03"}); err != nil {
		t.Fatal(err)
	}
	if f.woke != 1 || len(f.sent) != 1 || f.sent[0] != "c1:\x03" {
		t.Fatalf("woke=%d sent=%v", f.woke, f.sent)
	}
}

func TestCLIKeyReturnsError(t *testing.T) {
	f := &hibFake{
		infos:   map[string]*term.Info{"c1": {ID: "c1", Preset: "agent", Hibernated: true}},
		wakeErr: errors.New("wake falhou"),
	}
	s := newHibServer(t, f)
	_, err := s.handleCLI("", "key", Args{"id": "c1", "data": "\x03"})
	if err == nil || !strings.Contains(err.Error(), "acordar") || !strings.Contains(err.Error(), "wake falhou") {
		t.Fatalf("key deve devolver erro do wake, veio %v", err)
	}
	dead := &hibFake{infos: map[string]*term.Info{"c1": {ID: "c1", Preset: "agent", Alive: false}}}
	s2 := newHibServer(t, dead)
	_, err = s2.handleCLI("", "key", Args{"id": "c1", "data": "\x03"})
	if err == nil || !strings.Contains(err.Error(), "encerrado") {
		t.Fatalf("key em card morto deve dar erro real, veio %v", err)
	}
}

func TestCLIBroadcastReportsFailedCards(t *testing.T) {
	f := &hibFake{
		infos: map[string]*term.Info{
			"ok":   {ID: "ok", Preset: "agent", Alive: true},
			"dead": {ID: "dead", Preset: "agent", Alive: false},
			"hib":  {ID: "hib", Preset: "agent", Hibernated: true},
		},
		desc: map[string]int{},
	}
	s := newHibServer(t, f)
	res, err := s.handleCLI("", "broadcast", Args{"text": "oi", "ids": []any{"ok", "dead", "hib"}})
	if err != nil {
		t.Fatal(err)
	}
	m, _ := res.(Args)
	sent, _ := m["sent"].([]string)
	if strings.Join(sent, ",") != "ok,hib" {
		t.Fatalf("sent=%v", m["sent"])
	}
	failed, _ := m["failed"].([]Args)
	if len(failed) != 1 {
		t.Fatalf("falhas por card = %v", m["failed"])
	}
	errMsg, _ := failed[0]["error"].(string)
	if failed[0]["id"] != "dead" || !strings.Contains(errMsg, "encerrado") {
		t.Fatalf("falhas por card = %v", m["failed"])
	}
	if f.woke != 1 {
		t.Fatalf("broadcast deve acordar hibernado, woke=%d", f.woke)
	}
}

func TestWakeErrorCleansScreenLine(t *testing.T) {
	f := &hibFake{
		infos:    map[string]*term.Info{"c1": {ID: "c1", Preset: "agent", Hibernated: true}},
		readText: "╭────────╮\n│ borda  │\n│  falhou    feio  │\n╰────────╯\n",
		wakeDead: true,
		desc:     map[string]int{},
	}
	s := newHibServer(t, f)
	err := s.wake("c1")
	if err == nil {
		t.Fatal("wake de card que morreu deve dar erro")
	}
	msg := err.Error()
	if !strings.Contains(msg, "card c1 encerrou ao acordar: falhou feio") {
		t.Fatalf("mensagem deveria limpar a linha: %q", msg)
	}
	if strings.ContainsAny(msg, "│╭╮╰╯─") {
		t.Fatalf("mensagem não deve conter box drawing: %q", msg)
	}
	if strings.Count(strings.ToLower(msg), "acordar") != 1 {
		t.Fatalf("prefixo duplicado: %q", msg)
	}

	long := &hibFake{
		infos:    map[string]*term.Info{"c1": {ID: "c1", Preset: "agent", Hibernated: true}},
		readText: "│" + strings.Repeat("x", 300) + "│\n",
		wakeDead: true,
		desc:     map[string]int{},
	}
	s2 := newHibServer(t, long)
	err = s2.wake("c1")
	if err == nil {
		t.Fatal("wake deveria falhar")
	}
	const prefix = "card c1 encerrou ao acordar: "
	line := strings.TrimPrefix(err.Error(), prefix)
	if line == err.Error() || len([]rune(line)) > 120 {
		t.Fatalf("linha deveria ser cortada em ~120 caracteres: %q", err.Error())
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
		desc: map[string]int{"busy": 3},
	}
	s := newHibServer(t, f)
	_ = store.SaveWorkspace(store.Workspace{"name": "default", "cards": []any{map[string]any{"id": "nohib", "noHibernate": true}}})
	s.setBase("busy", 1) // baseline anterior: build novo (3 > 1) = card ocupado
	s.cardFocus(Args{"id": "focus"})
	s.hibernateSweep(5)
	got := map[string]bool{}
	for _, id := range f.hib {
		got[id] = true
	}
	if len(f.hib) != 1 || !got["ok"] {
		t.Fatalf("só 'ok' deve hibernar (foco/build ocupado/etc protegidos), got %v", f.hib)
	}
}

func TestSweepFocusProtectsRecentlyAndExpires(t *testing.T) {
	old := time.Now().Add(-time.Hour)
	mk := func(id string) *term.Info {
		return &term.Info{ID: id, Preset: "agent", Alive: true, LastActive: old}
	}
	f := &hibFake{
		infos: map[string]*term.Info{"focus": mk("focus"), "visible": mk("visible"), "other": mk("other")},
		desc:  map[string]int{},
	}
	s := newHibServer(t, f)
	s.cardFocus(Args{"id": "focus", "visible": []any{"visible"}})
	s.hibernateSweep(1)
	if got := strings.Join(f.hib, ","); got != "other" {
		t.Fatalf("foco/visível recente não podem hibernar; só 'other' deveria, got %q", got)
	}
	f.mu.Lock()
	f.hib = nil
	f.mu.Unlock()
	s.mu.Lock()
	s.focusAt = time.Now().Add(-focusTTL - time.Second) // UI fechou: foco expira
	s.mu.Unlock()
	s.hibernateSweep(1)
	got := map[string]bool{}
	for _, id := range f.hib {
		got[id] = true
	}
	if !got["focus"] || !got["visible"] {
		t.Fatalf("após expirar o foco os cards devem hibernar, got %v", f.hib)
	}
}

func TestSweepUsesOneMinuteWithoutFocusReport(t *testing.T) {
	f := &hibFake{infos: map[string]*term.Info{
		"idle":   {ID: "idle", Preset: "agent", Alive: true, LastActive: time.Now().Add(-70 * time.Second)},
		"recent": {ID: "recent", Preset: "agent", Alive: true, LastActive: time.Now().Add(-30 * time.Second)},
	}, desc: map[string]int{}}
	s := newHibServer(t, f)
	s.uis = []*conn{{}} // UI conectada sem relatório de foco: não bloqueia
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
	if f.infos[id] == nil || f.infos[id].Hibernated {
		return errors.New("hibernado")
	}
	if !f.infos[id].Alive {
		return errors.New("card encerrado")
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
	if b, ok := s.baseAt("c1"); !ok || b != 2 {
		t.Fatalf("baseline no wake: %v %v", b, ok)
	}
	_ = (waker{f, s}).Kill("c1")
	if _, ok := s.baseAt("c1"); ok {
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
