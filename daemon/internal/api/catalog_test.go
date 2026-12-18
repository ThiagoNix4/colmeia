package api

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"
)

// TestMain: nenhum teste do pacote toca a rede (catálogo sempre offline/fake).
func TestMain(m *testing.M) {
	os.Setenv("COLMEIA_OFFLINE", "1")
	catalogFetch = noNetFetch
	os.Exit(m.Run())
}

// noNetFetch: fetch de teste que nunca acessa a rede.
func noNetFetch(context.Context) ([]byte, error) { return nil, errors.New("sem rede nos testes") }

// resetCatalogState: zera o estado global do catálogo (memória, falha e fetch) entre testes.
func resetCatalogState(t *testing.T) {
	t.Helper()
	catalogFetch = noNetFetch
	catalogMu.Lock()
	catalogLoaded = nil
	catalogFailAt = time.Time{}
	catalogRefreshing = false
	catalogMu.Unlock()
	t.Cleanup(func() {
		catalogFetch = noNetFetch
		catalogMu.Lock()
		catalogLoaded = nil
		catalogFailAt = time.Time{}
		catalogRefreshing = false
		catalogMu.Unlock()
	})
}

// catalogTestEnv: config em temp e sem rede (o teste liga a rede desfazendo COLMEIA_OFFLINE).
func catalogTestEnv(t *testing.T) {
	t.Helper()
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("COLMEIA_OFFLINE", "1")
	resetCatalogState(t)
}

// injectCatalog: catálogo fake, rede ligada e estado zerado (usado com newProviderServer).
func injectCatalog(t *testing.T, fixture string) {
	t.Helper()
	t.Setenv("COLMEIA_OFFLINE", "")
	resetCatalogState(t)
	catalogFetch = func(ctx context.Context) ([]byte, error) {
		return []byte(fixture), nil
	}
}

const catalogFixture = `{
  "opencode": {"name": "OpenCode Zen", "models": {
    "big-pickle": {"name": "Big Pickle", "cost": {"input": 0}}
  }},
  "opencode-go": {"name": "OpenCode Go", "models": {
    "deepseek-v4-pro": {"name": "DeepSeek V4 Pro", "cost": {"input": 0.5}}
  }},
  "openai": {"name": "OpenAI", "models": {
    "gpt-5-codex": {"name": "GPT-5 Codex"}
  }},
  "anthropic": {"name": "Anthropic", "models": {
    "claude-x": {"name": "Claude X", "cost": {"input": 8}}
  }}
}`

func TestPrettyModelName(t *testing.T) {
	cases := []struct{ in, want string }{
		{"deepseek-v4.1-flash-free", "Deepseek V4.1 Flash Free"},
		{"opencode-go/deepseek-v4-pro", "Deepseek V4 Pro"},
		{"gpt-5-codex", "GPT 5 Codex"},
		{"glm-4.5", "GLM 4.5"},
		{"anthropic/claude-x", "Claude X"},
		{"my_ai_model", "My AI Model"},
		{"v4", "V4"},
		{"4.1", "4.1"},
		{"", ""},
	}
	for _, c := range cases {
		if got := prettyModelName(c.in); got != c.want {
			t.Errorf("prettyModelName(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestCatalogNamesFreeAndCache(t *testing.T) {
	catalogTestEnv(t)
	t.Setenv("COLMEIA_OFFLINE", "")
	catalogFetch = func(ctx context.Context) ([]byte, error) { return []byte(catalogFixture), nil }

	name, free, ok := catalogModel("opencode-go", "deepseek-v4-pro")
	if !ok || name != "DeepSeek V4 Pro" || free {
		t.Fatalf("deepseek = %q %v %v", name, free, ok)
	}
	name, free, ok = catalogModel("opencode", "big-pickle")
	if !ok || name != "Big Pickle" || !free {
		t.Fatalf("big-pickle = %q %v %v", name, free, ok)
	}
	// cost ausente → não grátis
	name, free, ok = catalogModel("openai", "gpt-5-codex")
	if !ok || name != "GPT-5 Codex" || free {
		t.Fatalf("codex = %q %v %v", name, free, ok)
	}
	if n, ok := catalogProviderName("opencode-go"); !ok || n != "OpenCode Go" {
		t.Fatalf("providerName = %q %v", n, ok)
	}

	// cache escrito em disco e recarregável com a memória zerada
	if _, err := os.Stat(catalogFile()); err != nil {
		t.Fatalf("cache não escrito: %v", err)
	}
	catalogMu.Lock()
	catalogLoaded = nil
	catalogMu.Unlock()
	if _, _, ok := catalogModel("opencode", "big-pickle"); !ok {
		t.Fatal("cache em disco não recarregado")
	}
}

func TestCatalogServesStaleCache(t *testing.T) {
	catalogTestEnv(t)
	t.Setenv("COLMEIA_OFFLINE", "")
	writeCatalogFile(&catalog{
		FetchedAt: time.Now().Add(-25 * time.Hour).Unix(),
		Providers: map[string]catalogProvider{
			"opencode-go": {Name: "OpenCode Go", Models: map[string]catalogEntry{
				"deepseek-v4-pro": {Name: "DeepSeek V4 Pro", Free: false},
			}},
		},
	})
	block := make(chan struct{})
	catalogFetch = func(ctx context.Context) ([]byte, error) {
		<-block // nunca retorna: uma chamada síncrona travaria o teste
		return nil, nil
	}

	name, _, ok := catalogModel("opencode-go", "deepseek-v4-pro")
	if !ok || name != "DeepSeek V4 Pro" {
		t.Fatalf("cache velho não servido sem bloquear: %q %v", name, ok)
	}
	close(block) // destrava o refresh em background
}

func TestCatalogOffline(t *testing.T) {
	catalogTestEnv(t) // já deixa COLMEIA_OFFLINE=1
	called := false
	catalogFetch = func(ctx context.Context) ([]byte, error) {
		called = true
		return []byte(catalogFixture), nil
	}
	if _, _, ok := catalogModel("opencode", "big-pickle"); ok {
		t.Fatal("offline não deve ter nomes")
	}
	if called {
		t.Fatal("offline não deve buscar")
	}
}

func TestProvidersModelsGroupsAndSorting(t *testing.T) {
	s := newProviderServer(t)
	injectCatalog(t, catalogFixture)
	t.Cleanup(func() { ocModelsFn = opencodeModels })
	ocModelsFn = func() []string {
		return []string{"anthropic/claude-x", "opencode-go/deepseek-v4-pro", "opencode/big-pickle"}
	}

	r, err := s.providersModels("opencode")
	if err != nil {
		t.Fatal(err)
	}
	models := r["models"].([]providerModel)
	wantOrder := []string{"opencode/big-pickle", "opencode-go/deepseek-v4-pro", "anthropic/claude-x"}
	if len(models) != len(wantOrder) {
		t.Fatalf("models = %+v", models)
	}
	for i, m := range models {
		if m.ID != wantOrder[i] {
			t.Fatalf("ordem %d = %s, esperado %s", i, m.ID, wantOrder[i])
		}
	}
	got := map[string]providerModel{}
	for _, m := range models {
		got[m.ID] = m
	}
	if m := got["opencode/big-pickle"]; m.Name != "Big Pickle" || m.Group != "opencode" || m.GroupLabel != "OpenCode Zen" || !m.Free {
		t.Fatalf("big-pickle = %+v", m)
	}
	if m := got["opencode-go/deepseek-v4-pro"]; m.Name != "DeepSeek V4 Pro" || m.Group != "opencode-go" || m.GroupLabel != "OpenCode Go" || m.Free {
		t.Fatalf("deepseek = %+v", m)
	}
	if m := got["anthropic/claude-x"]; m.Name != "Claude X" || m.Group != "anthropic" || m.GroupLabel != "Anthropic" || m.Free {
		t.Fatalf("claude-x = %+v", m)
	}
}

func TestModelDisplayClaudeCodex(t *testing.T) {
	opus := modelDisplay("claude", "opus")
	if opus.Name != "Claude Opus" || opus.Hint != "o mais capaz" || opus.Group != "claude" || opus.GroupLabel != "Claude" || opus.Free {
		t.Fatalf("opus = %+v", opus)
	}
	if s := modelDisplay("claude", "sonnet"); s.Name != "Claude Sonnet" || s.Hint != "equilibrado" {
		t.Fatalf("sonnet = %+v", s)
	}
	if h := modelDisplay("claude", "haiku"); h.Name != "Claude Haiku" || h.Hint != "o mais rápido" {
		t.Fatalf("haiku = %+v", h)
	}

	newProviderServer(t)
	injectCatalog(t, catalogFixture)
	cx := modelDisplay("codex", "gpt-5-codex")
	if cx.Name != "GPT-5 Codex" || cx.Group != "codex" || cx.GroupLabel != "Codex" || cx.Free {
		t.Fatalf("codex = %+v", cx)
	}
}

func TestHubPresetLabel(t *testing.T) {
	catalogTestEnv(t) // sem catálogo: usa prettyModelName
	if p := hubPreset("claude", "sonnet"); p.Label != "Claude Sonnet" {
		t.Fatalf("claude label = %q", p.Label)
	}
	if p := hubPreset("opencode", "opencode-go/deepseek-v4-pro"); p.Label != "Deepseek V4 Pro" {
		t.Fatalf("opencode label = %q", p.Label)
	}
	if p := hubPreset("codex", "gpt-5-codex"); p.Label != "GPT 5 Codex" {
		t.Fatalf("codex label = %q", p.Label)
	}
}

func TestRelabelHubPresets(t *testing.T) {
	s := newProviderServer(t)
	resetOcModels(t)
	if _, err := s.providersPresetsSet("", "claude", []string{"sonnet", "haiku"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.providersPresetsSet("", "opencode", []string{"opencode/big-pickle"}); err != nil {
		t.Fatal(err)
	}

	// simula presets salvos na versão antiga (rótulo "<curto> <modelo>")
	s.mu.Lock()
	for i := range s.presets {
		if s.presets[i].Hub {
			s.presets[i].Label = providerShortLabel[s.presets[i].Tool] + " " + s.presets[i].Model
		}
	}
	s.mu.Unlock()
	// rótulo editado pelo usuário (não bate com o formato antigo) fica intacto
	s.mu.Lock()
	for i := range s.presets {
		if s.presets[i].ID == "hub-claude-haiku" {
			s.presets[i].Label = "Meu Haiku"
		}
	}
	s.mu.Unlock()

	s.relabelHubPresets()

	if p := presetByID(t, s, "hub-claude-sonnet"); p.Label != "Claude Sonnet" {
		t.Fatalf("sonnet não migrou: %q", p.Label)
	}
	if p := presetByID(t, s, "opencode-opencode-big-pickle"); p.Label != "Big Pickle" {
		t.Fatalf("big-pickle não migrou: %q", p.Label)
	}
	if p := presetByID(t, s, "hub-claude-haiku"); p.Label != "Meu Haiku" {
		t.Fatalf("rótulo do usuário foi mexido: %q", p.Label)
	}
}
