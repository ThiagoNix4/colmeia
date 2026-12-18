package store

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadPresetsMigratesLegacyClaudeIDs(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	t.Setenv("APPDATA", t.TempDir())

	// presets.json antigo com os ids legados claude-opus/sonnet/haiku
	_, err := SavePresets([]map[string]any{
		{"id": "claude-opus", "label": "Claude Opus", "command": "claude --model opus", "color": "#98c379"},
		{"id": "claude-sonnet", "label": "Claude Sonnet", "command": "claude --model sonnet", "color": "#98c379"},
		{"id": "claude-haiku", "label": "Claude Haiku", "command": "claude --model haiku", "color": "#98c379"},
	})
	if err != nil {
		t.Fatal(err)
	}

	got := LoadPresets()
	byID := map[string]Preset{}
	for _, p := range got {
		byID[p.ID] = p
	}
	for _, id := range []string{"claude-opus", "claude-sonnet", "claude-haiku"} {
		if _, ok := byID[id]; ok {
			t.Fatalf("id legado %s não deveria continuar na lista", id)
		}
	}
	for _, model := range []string{"opus", "sonnet", "haiku"} {
		id := "hub-claude-" + model
		p, ok := byID[id]
		if !ok {
			t.Fatalf("preset %s não foi migrado: %+v", id, got)
		}
		if !p.Hub || p.Tool != "claude" || p.Model != model {
			t.Fatalf("%s migrado incorreto: %+v", id, p)
		}
	}
}

func TestLoadWorkspaceAndPresetsMigrateLegacyCard(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	t.Setenv("APPDATA", t.TempDir())

	// Card antigo sem entrada legada em presets.json (limpa por removedPresets em versões antigas).
	ws := Workspace{"name": "antigo", "cwd": t.TempDir(), "edges": []any{}, "cards": []any{
		map[string]any{"id": "c1", "preset": "claude-opus", "title": "Opus"},
		map[string]any{"id": "c2", "preset": "claude-sonnet", "title": "Sonnet"},
		map[string]any{"id": "c3", "preset": "claude-haiku", "title": "Haiku"},
	}}
	if err := SaveWorkspace(ws); err != nil {
		t.Fatal(err)
	}

	presets := LoadPresets()
	byID := map[string]Preset{}
	for _, p := range presets {
		byID[p.ID] = p
	}
	for _, id := range []string{"hub-claude-opus", "hub-claude-sonnet", "hub-claude-haiku"} {
		if p, ok := byID[id]; !ok || !p.Hub || p.Tool != "claude" {
			t.Fatalf("preset de compatibilidade %s ausente/incorreto: %+v", id, p)
		}
	}

	loaded := LoadWorkspace("antigo")
	cs := loaded["cards"].([]any)
	want := map[string]string{"c1": "hub-claude-opus", "c2": "hub-claude-sonnet", "c3": "hub-claude-haiku"}
	for _, c := range cs {
		m := c.(map[string]any)
		id := m["id"].(string)
		if got := m["preset"].(string); got != want[id] {
			t.Fatalf("card %s preset = %q, esperava %q", id, got, want[id])
		}
	}
}

func TestSaveWorkspaceKeepsMainWhenBackupFails(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	t.Setenv("APPDATA", t.TempDir())

	ws := Workspace{"name": "bk", "cwd": t.TempDir(), "edges": []any{}, "cards": []any{
		map[string]any{"id": "c1", "preset": "shell"},
	}}
	if err := SaveWorkspace(ws); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(wsDir(), SafeName("bk")+".json")
	// força falha na gravação do .bak (um diretório no lugar do arquivo)
	if err := os.Mkdir(file+".bak", 0o755); err != nil {
		t.Fatal(err)
	}
	ws2 := Workspace{"name": "bk", "cwd": ws["cwd"], "edges": []any{}, "cards": []any{
		map[string]any{"id": "c2", "preset": "shell"},
	}}
	if err := SaveWorkspace(ws2); err != nil {
		t.Fatalf("falha no .bak não pode bloquear o save principal: %v", err)
	}
	got := LoadWorkspace("bk")
	if ids := CardIDsOf(got); len(ids) != 1 || ids[0] != "c2" {
		t.Fatalf("workspace principal não foi salvo: %v", ids)
	}
}

func TestCardFlagsPrunedOnWorkspaceChanges(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	t.Setenv("APPDATA", t.TempDir())

	if err := SaveWorkspace(Workspace{"name": "w1", "edges": []any{}, "cards": []any{
		map[string]any{"id": "keep", "preset": "shell", "noHibernate": true},
	}}); err != nil {
		t.Fatal(err)
	}
	if err := SaveWorkspace(Workspace{"name": "w2", "edges": []any{}, "cards": []any{
		map[string]any{"id": "gone", "preset": "shell"},
	}}); err != nil {
		t.Fatal(err)
	}
	if _, ok := cardFlags["gone"]; !ok {
		t.Fatal("cache deveria conter o card recém-salvo")
	}
	if err := DeleteWorkspace("w2"); err != nil {
		t.Fatal(err)
	}
	if _, ok := cardFlags["gone"]; ok {
		t.Fatal("card de workspace apagado deveria sair do cache cardFlags")
	}
	if _, ok := cardFlags["keep"]; !ok {
		t.Fatal("card de workspace existente não pode sair do cache")
	}

	// remover o card do workspace também poda o cache ao salvar
	if err := SaveWorkspace(Workspace{"name": "w1", "edges": []any{}, "cards": []any{}}); err != nil {
		t.Fatal(err)
	}
	if _, ok := cardFlags["keep"]; ok {
		t.Fatal("card removido deveria sair do cache cardFlags ao salvar")
	}
}
