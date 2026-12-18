package api

import (
	"os"
	"testing"

	"colmeia/daemon/internal/store"
)

func TestPruneCardFallbacksRemovesDeletedCards(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	t.Setenv("APPDATA", t.TempDir())

	ws := store.Workspace{"name": "default", "cwd": t.TempDir(), "edges": []any{}, "cards": []any{
		map[string]any{"id": "keep", "preset": "p"},
	}}
	if err := store.SaveWorkspace(ws); err != nil {
		t.Fatal(err)
	}
	p := store.Preset{ID: "p", Label: "P", Command: "eco", Color: "#98c379"}
	saveCardFallback("keep", p)
	saveCardFallback("gone", p)

	pruneCardFallbacks()

	if _, ok := cardFallback("keep"); !ok {
		t.Fatal("fallback do card existente não pode ser removido")
	}
	if _, ok := cardFallback("gone"); ok {
		t.Fatal("fallback de card apagado deveria ser podado")
	}
	if _, err := os.Stat(cardFallbackFile()); err != nil {
		t.Fatal(err)
	}
}
