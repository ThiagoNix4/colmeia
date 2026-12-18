package notes

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func isolateNotesDirs(t *testing.T) {
	t.Helper()
	t.Setenv("COLMEIA_NOTES_DIR", "")
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("APPDATA", t.TempDir())
	mu.Lock()
	oldRoot := root
	root = struct {
		at time.Time
		v  string
	}{}
	mu.Unlock()
	t.Cleanup(func() {
		mu.Lock()
		root = oldRoot
		mu.Unlock()
	})
}

func writeObsidianVault(t *testing.T, vault string) {
	t.Helper()
	f := obsidianFile()
	if err := os.MkdirAll(filepath.Dir(f), 0o755); err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(map[string]any{
		"vaults": map[string]any{
			"v1": map[string]any{"path": vault, "open": true},
		},
	})
	if err := os.WriteFile(f, body, 0o644); err != nil {
		t.Fatal(err)
	}
}

func savedRoot(t *testing.T) string {
	t.Helper()
	var cfg struct {
		Root string `json:"root"`
	}
	b, err := os.ReadFile(configFile())
	if err != nil {
		t.Fatalf("notes-config.json não foi gravado: %v", err)
	}
	if err := json.Unmarshal(b, &cfg); err != nil {
		t.Fatal(err)
	}
	return cfg.Root
}

func TestComputeRootKeepsLegacyNotesWhenObsidianAppears(t *testing.T) {
	isolateNotesDirs(t)
	oldRoot := abs(fallbackRoot())
	oldNote := filepath.Join(oldRoot, "jogo", "antiga.md")
	if err := os.MkdirAll(filepath.Dir(oldNote), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(oldNote, []byte("# Antiga\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	vault := t.TempDir()
	writeObsidianVault(t, vault)

	if got := computeRoot(); got != oldRoot {
		t.Fatalf("deveria continuar na pasta antiga com notas: got %q want %q", got, oldRoot)
	}
	if got := savedRoot(t); abs(got) != oldRoot {
		t.Fatalf("root gravado: %q want %q", got, oldRoot)
	}

	// Outro cofre aparece depois: a escolha gravada não pode mudar sozinha.
	vault2 := t.TempDir()
	writeObsidianVault(t, vault2)
	if got := computeRoot(); got != oldRoot {
		t.Fatalf("root mudou depois de gravado: got %q want %q", got, oldRoot)
	}
}

func TestComputeRootFreshInstallUsesObsidianVaultAndPersists(t *testing.T) {
	isolateNotesDirs(t)
	vault := t.TempDir()
	writeObsidianVault(t, vault)
	want := abs(filepath.Join(vault, "Colmeia"))

	if got := computeRoot(); got != want {
		t.Fatalf("instalação nova com Obsidian: got %q want %q", got, want)
	}
	if got := savedRoot(t); abs(got) != want {
		t.Fatalf("root gravado: %q want %q", got, want)
	}

	// Trocou o cofre aberto: continua no primeiro, já gravado.
	writeObsidianVault(t, t.TempDir())
	if got := computeRoot(); got != want {
		t.Fatalf("root não deveria seguir outro cofre: got %q want %q", got, want)
	}
}

func TestComputeRootIgnoresDeletedNotesForLegacyCheck(t *testing.T) {
	isolateNotesDirs(t)
	oldRoot := abs(fallbackRoot())
	deleted := filepath.Join(oldRoot, "_deleted", "jogo-123", "antiga.md")
	if err := os.MkdirAll(filepath.Dir(deleted), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(deleted, []byte("# Antiga\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	vault := t.TempDir()
	writeObsidianVault(t, vault)
	want := abs(filepath.Join(vault, "Colmeia"))

	if got := computeRoot(); got != want {
		t.Fatalf("só há notas em _deleted: deveria adotar o vault do Obsidian %q, veio %q", want, got)
	}
}

func TestComputeRootFreshWithoutObsidianPersistsFallback(t *testing.T) {
	isolateNotesDirs(t)
	want := abs(fallbackRoot())
	if got := computeRoot(); got != want {
		t.Fatalf("sem Obsidian: got %q want %q", got, want)
	}
	if got := savedRoot(t); abs(got) != want {
		t.Fatalf("root gravado: %q want %q", got, want)
	}
	vault := t.TempDir()
	writeObsidianVault(t, vault)
	if got := computeRoot(); got != want {
		t.Fatalf("Obsidian instalado depois não pode mover a pasta já decidida: got %q want %q", got, want)
	}
}
