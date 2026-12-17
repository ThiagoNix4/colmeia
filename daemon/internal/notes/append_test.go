package notes

import (
	"os"
	"testing"
)

func TestAppendInsertsNewline(t *testing.T) {
	t.Setenv("COLMEIA_NOTES_DIR", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("APPDATA", t.TempDir())
	body := "linha 1"
	n, err := Create("ws-append", "Teste", &body)
	if err != nil {
		t.Fatal(err)
	}
	read := func() string {
		b, err := os.ReadFile(n.File)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	if _, err := Append("ws-append", n.ID, "linha 2"); err != nil {
		t.Fatal(err)
	}
	if got := read(); got != "linha 1\nlinha 2" {
		t.Fatalf("sem quebra de linha: %q", got)
	}
	if _, err := Append("ws-append", n.ID, "\nlinha 3"); err != nil {
		t.Fatal(err)
	}
	if got := read(); got != "linha 1\nlinha 2\nlinha 3" {
		t.Fatalf("quebra duplicada: %q", got)
	}
}
