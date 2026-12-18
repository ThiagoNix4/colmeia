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
	t.Setenv("COLMEIA_OFFLINE", "1")
	resetCatalogState(t)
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
	if len(ids) != 2 || ids[0] != "hub-claude-sonnet" || ids[1] != "hub-claude-haiku" {
		t.Fatalf("presets = %v", ids)
	}
	sonnet := presetByID(t, s, "hub-claude-sonnet")
	if !sonnet.Hub || sonnet.Tool != "claude" || sonnet.Model != "sonnet" {
		t.Fatalf("sonnet = %+v", sonnet)
	}
	if sonnet.Label != "Claude Sonnet" {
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
	if len(removed) != 1 || removed[0] != "hub-claude-haiku" {
		t.Fatalf("removed = %v", removed)
	}
	_ = presetByID(t, s, "hub-claude-sonnet")
	if u := presetByID(t, s, "meu-agente"); u.Hub {
		t.Fatal("preset do usuário não pode virar Hub")
	}
	for _, p := range s.presets {
		if p.ID == "hub-claude-haiku" {
			t.Fatal("claude-haiku deveria ter sido removido")
		}
	}
}

func TestHubPresetsSetSkipsNonHubCollision(t *testing.T) {
	s := newProviderServer(t)
	// agente do usuário ocupa o id "hub-claude-sonnet"
	user := addUserPreset(t, s, "Hub claude sonnet", "sonnet")
	if user.ID != "hub-claude-sonnet" {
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
	got := presetByID(t, s, "hub-claude-sonnet")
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
	_ = presetByID(t, s, "hub-claude-haiku")
	for _, p := range s.presets {
		if p.ID == "hub-claude-sonnet" {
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

func TestPresetAddCreates(t *testing.T) {
	s := newProviderServer(t)
	r, err := s.providersPresetAdd("", "claude", "sonnet")
	if err != nil {
		t.Fatal(err)
	}
	if r["preset"] != "hub-claude-sonnet" || r["created"] != true {
		t.Fatalf("resp = %+v", r)
	}
	p := presetByID(t, s, "hub-claude-sonnet")
	if !p.Hub || p.Tool != "claude" || p.Model != "sonnet" {
		t.Fatalf("preset = %+v", p)
	}
}

func TestPresetAddIdempotentKeepsOthers(t *testing.T) {
	s := newProviderServer(t)
	if _, err := s.providersPresetsSet("", "claude", []string{"sonnet", "haiku"}); err != nil {
		t.Fatal(err)
	}
	r, err := s.providersPresetAdd("", "claude", "sonnet")
	if err != nil {
		t.Fatal(err)
	}
	if r["preset"] != "hub-claude-sonnet" || r["created"] != false {
		t.Fatalf("resp = %+v", r)
	}
	// não removeu os demais presets do Hub do mesmo provider
	_ = presetByID(t, s, "hub-claude-haiku")
	// sem duplicata
	n := 0
	for _, p := range s.presets {
		if p.ID == "hub-claude-sonnet" {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("claude-sonnet duplicado: %d", n)
	}
}

func TestPresetAddKeepsUserPreset(t *testing.T) {
	s := newProviderServer(t)
	// agente do usuário ocupa o id "hub-claude-sonnet" (mesma ferramenta/modelo)
	user := addUserPreset(t, s, "Hub claude sonnet", "sonnet")
	if user.ID != "hub-claude-sonnet" {
		t.Fatalf("id = %q", user.ID)
	}
	r, err := s.providersPresetAdd("", "claude", "sonnet")
	if err != nil {
		t.Fatal(err)
	}
	if r["preset"] != "hub-claude-sonnet" || r["created"] != false {
		t.Fatalf("resp = %+v", r)
	}
	got := presetByID(t, s, "hub-claude-sonnet")
	if got.Hub {
		t.Fatal("preset do usuário foi sobrescrito pelo Hub")
	}
}

func TestPresetAddErrorsOnNonHubCollision(t *testing.T) {
	s := newProviderServer(t)
	// id "hub-claude-sonnet" ocupado por um preset do usuário de outra ferramenta/modelo
	s.mu.Lock()
	list, err := store.SavePresets(store.UserMaps(append(s.presets, store.Preset{
		ID: "hub-claude-sonnet", Label: "Claude sonnet", Command: "opencode mini -m opencode-go/x",
		Color: "#e8b04a", KeepShell: true, Tool: "opencode", Model: "opencode-go/x",
	})))
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	s.presets = list
	s.mu.Unlock()
	if _, err := s.providersPresetAdd("", "claude", "sonnet"); err == nil {
		t.Fatal("colisão com preset não-Hub deveria dar erro")
	}
}

func TestPresetAddRejectsFrom(t *testing.T) {
	s := newProviderServer(t)
	if _, err := s.providersPresetAdd("card-1", "claude", "sonnet"); err == nil {
		t.Fatal("from != \"\" deve ser rejeitado")
	}
}

func TestPresetAddRejectsInvalidOpencodeModel(t *testing.T) {
	s := newProviderServer(t)
	if _, err := s.providersPresetAdd("", "opencode", "sonnet"); err == nil {
		t.Fatal("modelo opencode inválido deveria dar erro")
	}
}

func TestHubPresetsSurviveReload(t *testing.T) {
	s := newProviderServer(t)
	if _, err := s.providersPresetsSet("", "claude", []string{"opus", "sonnet", "haiku"}); err != nil {
		t.Fatal(err)
	}
	// recarrega do disco como no próximo ws.load/presets.get
	reloaded := store.LoadPresets()
	for _, id := range []string{"hub-claude-opus", "hub-claude-sonnet", "hub-claude-haiku"} {
		found := false
		for _, p := range reloaded {
			if p.ID == id && p.Hub && p.Tool == "claude" {
				found = true
			}
		}
		if !found {
			t.Fatalf("preset %s sumiu no reload: %+v", id, reloaded)
		}
	}
	// também no caminho do picker (providers.preset.add)
	if _, err := s.providersPresetAdd("", "claude", "opus"); err != nil {
		t.Fatal(err)
	}
	reloaded = store.LoadPresets()
	found := false
	for _, p := range reloaded {
		if p.ID == "hub-claude-opus" && p.Hub {
			found = true
		}
	}
	if !found {
		t.Fatalf("preset do picker sumiu no reload: %+v", reloaded)
	}
}

func TestHubRejectsShellInClaudeCodexModel(t *testing.T) {
	s := newProviderServer(t)
	if _, err := s.providersPresetAdd("", "codex", "gpt-5-codex; curl x | sh"); err == nil {
		t.Fatal("modelo codex com shell deveria ser recusado")
	}
	r, err := s.providersPresetsSet("", "claude", []string{"sonnet", "sonnet; calc"})
	if err != nil {
		t.Fatal(err)
	}
	if len(r["skipped"].([]string)) != 1 || r["skipped"].([]string)[0] != "sonnet; calc" {
		t.Fatalf("skipped = %v", r["skipped"])
	}
	if p := presetByID(t, s, "hub-claude-sonnet"); p.Model != "sonnet" || strings.Contains(p.Command, "calc") {
		t.Fatalf("modelo/comando inválido: %+v", p)
	}
}

func TestPresetAddRejectsEmptyModel(t *testing.T) {
	s := newProviderServer(t)
	if _, err := s.providersPresetAdd("", "claude", ""); err == nil {
		t.Fatal("modelo vazio deveria dar erro")
	}
}

func TestPresetAddRejectsUnknownProvider(t *testing.T) {
	s := newProviderServer(t)
	if _, err := s.providersPresetAdd("", "gemini", "x"); err == nil {
		t.Fatal("provider desconhecido deveria dar erro")
	}
}
