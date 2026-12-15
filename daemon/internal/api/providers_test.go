package api

import (
	"os"
	"path/filepath"
	"testing"
)

// resetProviders restaura as dependências injetáveis e o cache em memória.
func resetProviders(t *testing.T) {
	t.Helper()
	t.Cleanup(func() {
		providerLookup = lookupBin
		providerVersion = runVersion
		providerHome = os.UserHomeDir
		providerGetenv = os.Getenv
		providersMu.Lock()
		providersCache = nil
		providersMu.Unlock()
	})
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestProviderMissing(t *testing.T) {
	resetProviders(t)
	providerLookup = func(string) string { return "" }
	providerHome = func() (string, error) { return t.TempDir(), nil }
	providerGetenv = func(string) string { return "" }

	p := checkProvider(providerDefs[0]) // claude
	if p.Status != "missing" {
		t.Fatalf("status = %q, quero missing", p.Status)
	}
	if p.Detail != "não encontrado no PATH" {
		t.Fatalf("detail = %q", p.Detail)
	}
}

func TestParseVersion(t *testing.T) {
	for in, want := range map[string]string{
		"2.1.3 (Claude Code)": "2.1.3",
		"opencode v2.4.1":     "2.4.1",
		"codex-cli 0.46.0":    "0.46.0",
	} {
		if got := parseVersion(in); got != want {
			t.Fatalf("parseVersion(%q) = %q, quero %q", in, got, want)
		}
	}
}

func TestCheckAuth(t *testing.T) {
	resetProviders(t)
	home := t.TempDir()
	providerHome = func() (string, error) { return home, nil }
	env := map[string]string{}
	providerGetenv = func(k string) string { return env[k] }

	// claude: none → login (.credentials.json) → apikey (ANTHROPIC_API_KEY)
	if got := checkAuth("claude"); got != "none" {
		t.Fatalf("claude sem nada = %q, quero none", got)
	}
	writeFile(t, filepath.Join(home, ".claude", ".credentials.json"), "{}")
	if got := checkAuth("claude"); got != "login" {
		t.Fatalf("claude com .credentials.json = %q, quero login", got)
	}
	_ = os.Remove(filepath.Join(home, ".claude", ".credentials.json"))
	env["ANTHROPIC_API_KEY"] = "sk-x"
	if got := checkAuth("claude"); got != "apikey" {
		t.Fatalf("claude com ANTHROPIC_API_KEY = %q, quero apikey", got)
	}
	delete(env, "ANTHROPIC_API_KEY")

	// opencode: unknown → login (auth.json não vazio); vazio continua unknown
	if got := checkAuth("opencode"); got != "unknown" {
		t.Fatalf("opencode sem auth = %q, quero unknown", got)
	}
	writeFile(t, filepath.Join(home, ".local", "share", "opencode", "auth.json"), "")
	if got := checkAuth("opencode"); got != "unknown" {
		t.Fatalf("opencode com auth.json vazio = %q, quero unknown", got)
	}
	writeFile(t, filepath.Join(home, ".local", "share", "opencode", "auth.json"), "{}")
	if got := checkAuth("opencode"); got != "login" {
		t.Fatalf("opencode com auth.json = %q, quero login", got)
	}

	// codex: none → login (auth.json) → apikey (OPENAI_API_KEY)
	if got := checkAuth("codex"); got != "none" {
		t.Fatalf("codex sem nada = %q, quero none", got)
	}
	writeFile(t, filepath.Join(home, ".codex", "auth.json"), "{}")
	if got := checkAuth("codex"); got != "login" {
		t.Fatalf("codex com auth.json = %q, quero login", got)
	}
	_ = os.Remove(filepath.Join(home, ".codex", "auth.json"))
	env["OPENAI_API_KEY"] = "sk-y"
	if got := checkAuth("codex"); got != "apikey" {
		t.Fatalf("codex com OPENAI_API_KEY = %q, quero apikey", got)
	}
}

func TestProvidersTestUnknownID(t *testing.T) {
	resetProviders(t)
	s := &Server{}
	if _, err := s.providersTest("gemini"); err == nil {
		t.Fatal("id desconhecido deveria dar erro")
	}
}

func TestProviderCacheRoundtrip(t *testing.T) {
	resetProviders(t)
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	list := []Provider{
		{ID: "claude", Label: "Claude Code", Status: "ok", Version: "2.1.3", Auth: "login", CheckedAt: 123},
		{ID: "codex", Label: "Codex", Status: "missing", Detail: "não encontrado no PATH", CheckedAt: 124},
	}
	saveProvidersFile(list)
	got, ok := loadProvidersFile()
	if !ok {
		t.Fatal("cache não lida de volta")
	}
	if len(got) != len(list) || got[0].ID != "claude" || got[0].Version != "2.1.3" || got[1].Status != "missing" {
		t.Fatalf("cache lida errada: %+v", got)
	}
}
