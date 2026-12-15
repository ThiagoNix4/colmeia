package api

import (
	"strings"
	"testing"

	"colmeia/daemon/internal/store"
)

// newProviderServer: servidor isolado (config em temp) p/ os comandos do Provider Hub.
func newProviderServer(t *testing.T) *Server {
	t.Helper()
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	return New(Config{Term: fakeTerm{}, SockPath: testSockPath(t), DaemonPid: 999999})
}

// resetOcModels: injeta uma lista fixa de modelos opencode (não roda o opencode real).
func resetOcModels(t *testing.T) {
	t.Helper()
	t.Cleanup(func() { ocModelsFn = opencodeModels })
	ocModelsFn = func() []string { return []string{"opencode/big-pickle", "opencode-go/deepseek-v4-pro"} }
}

// addUserPreset: cria um agente do usuário e atualiza s.presets.
func addUserPreset(t *testing.T, s *Server, title, model string) store.Preset {
	t.Helper()
	s.mu.Lock()
	list, p, err := store.AddUserPreset(s.presets, title, "claude", model, false)
	if err != nil {
		s.mu.Unlock()
		t.Fatal(err)
	}
	s.presets = list
	s.mu.Unlock()
	return p
}

func presetByID(t *testing.T, s *Server, id string) store.Preset {
	t.Helper()
	for _, p := range s.presets {
		if p.ID == id {
			return p
		}
	}
	t.Fatalf("preset %s não encontrado", id)
	return store.Preset{}
}

func TestHubPresetsSetCreatesWorkers(t *testing.T) {
	s := newProviderServer(t)
	r, err := s.providersPresetsSet("", "claude", []string{"sonnet", "haiku"})
	if err != nil {
		t.Fatal(err)
	}
	ids := r["presets"].([]string)
	if len(ids) != 2 || ids[0] != "claude-sonnet" || ids[1] != "claude-haiku" {
		t.Fatalf("presets = %v", ids)
	}
	sonnet := presetByID(t, s, "claude-sonnet")
	if !sonnet.Hub || sonnet.Tool != "claude" || sonnet.Model != "sonnet" {
		t.Fatalf("sonnet = %+v", sonnet)
	}
	if sonnet.Label != "Claude sonnet" {
		t.Fatalf("label = %q", sonnet.Label)
	}
	if !strings.Contains(sonnet.Command, "WORKER.md") {
		t.Fatalf("comando worker esperado, veio %q", sonnet.Command)
	}
	if sonnet.Color != "#98c379" || !sonnet.KeepShell {
		t.Fatalf("cor/keepShell = %+v", sonnet)
	}
}

func TestHubPresetsSetRemovesAndKeepsUser(t *testing.T) {
	s := newProviderServer(t)
	if _, err := s.providersPresetsSet("", "claude", []string{"sonnet", "haiku"}); err != nil {
		t.Fatal(err)
	}
	user := addUserPreset(t, s, "Meu Agente", "opus") // id "meu-agente"
	if user.ID != "meu-agente" {
		t.Fatalf("id do usuário = %q", user.ID)
	}
	r, err := s.providersPresetsSet("", "claude", []string{"sonnet"})
	if err != nil {
		t.Fatal(err)
	}
	removed := r["removed"].([]string)
	if len(removed) != 1 || removed[0] != "claude-haiku" {
		t.Fatalf("removed = %v", removed)
	}
	_ = presetByID(t, s, "claude-sonnet")
	if u := presetByID(t, s, "meu-agente"); u.Hub {
		t.Fatal("preset do usuário não pode virar Hub")
	}
	for _, p := range s.presets {
		if p.ID == "claude-haiku" {
			t.Fatal("claude-haiku deveria ter sido removido")
		}
	}
}

func TestHubPresetsSetSkipsNonHubCollision(t *testing.T) {
	s := newProviderServer(t)
	// agente do usuário ocupa o id "claude-sonnet"
	user := addUserPreset(t, s, "Claude sonnet", "sonnet")
	if user.ID != "claude-sonnet" {
		t.Fatalf("id = %q", user.ID)
	}
	r, err := s.providersPresetsSet("", "claude", []string{"sonnet"})
	if err != nil {
		t.Fatal(err)
	}
	skipped := r["skipped"].([]string)
	if len(skipped) != 1 || skipped[0] != "sonnet" {
		t.Fatalf("skipped = %v", skipped)
	}
	got := presetByID(t, s, "claude-sonnet")
	if got.Hub {
		t.Fatal("preset do usuário foi sobrescrito pelo Hub")
	}
}

func TestHubPresetsSetKeepsOtherProvider(t *testing.T) {
	s := newProviderServer(t)
	if _, err := s.providersPresetsSet("", "claude", []string{"sonnet"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.providersPresetsSet("", "opencode", []string{"opencode/big-pickle"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.providersPresetsSet("", "claude", []string{"haiku"}); err != nil {
		t.Fatal(err)
	}
	// opencode continua; claude-sonnet saiu; claude-haiku entrou
	if p := presetByID(t, s, "opencode-opencode-big-pickle"); !p.Hub || p.Tool != "opencode" {
		t.Fatalf("opencode hub = %+v", p)
	}
	_ = presetByID(t, s, "claude-haiku")
	for _, p := range s.presets {
		if p.ID == "claude-sonnet" {
			t.Fatal("claude-sonnet deveria ter sido removido")
		}
	}
}

func TestHubPresetsSetRejectsFrom(t *testing.T) {
	s := newProviderServer(t)
	if _, err := s.providersPresetsSet("card-1", "claude", []string{"sonnet"}); err == nil {
		t.Fatal("from != \"\" deve ser rejeitado")
	}
}

func TestHubModelsSelectedAndFree(t *testing.T) {
	s := newProviderServer(t)
	resetOcModels(t)
	if _, err := s.providersPresetsSet("", "opencode", []string{"opencode/big-pickle"}); err != nil {
		t.Fatal(err)
	}
	r, err := s.providersModels("opencode")
	if err != nil {
		t.Fatal(err)
	}
	models := r["models"].([]providerModel)
	if len(models) != 2 {
		t.Fatalf("models = %+v", models)
	}
	got := map[string]providerModel{}
	for _, m := range models {
		got[m.ID] = m
	}
	if !got["opencode/big-pickle"].Free || !got["opencode/big-pickle"].Selected {
		t.Fatalf("big-pickle = %+v", got["opencode/big-pickle"])
	}
	if got["opencode-go/deepseek-v4-pro"].Free || got["opencode-go/deepseek-v4-pro"].Selected {
		t.Fatalf("deepseek = %+v", got["opencode-go/deepseek-v4-pro"])
	}

	// claude/codex: sempre pago
	cr, err := s.providersModels("claude")
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range cr["models"].([]providerModel) {
		if m.Free || m.Selected {
			t.Fatalf("claude %s = %+v", m.ID, m)
		}
	}
	codex, err := s.providersModels("codex")
	if err != nil {
		t.Fatal(err)
	}
	cx := codex["models"].([]providerModel)
	if len(cx) != 1 || cx[0].ID != "gpt-5-codex" || cx[0].Free {
		t.Fatalf("codex = %+v", cx)
	}
}

func TestHubModelsUnknownID(t *testing.T) {
	s := newProviderServer(t)
	if _, err := s.providersModels("gemini"); err == nil {
		t.Fatal("provider desconhecido deveria dar erro")
	}
}
