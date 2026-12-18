package notes

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestClosedSkipsNotesThatReopenRefuses(t *testing.T) {
	isolateNotesForTest(t)
	ws := "ws-closed"
	dir := NoteDir(ws)

	normal := filepath.Join(dir, "normal.md")
	if err := os.WriteFile(normal, []byte("# Normal\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), "fora.md")
	if err := os.WriteFile(outside, []byte("# Fora\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	linkOut := filepath.Join(dir, "fora-link.md")
	linkBroken := filepath.Join(dir, "quebrado.md")
	err := os.Symlink(outside, linkOut)
	linked := err == nil
	if linked {
		_ = os.Symlink(filepath.Join(t.TempDir(), "nao-existe.md"), linkBroken)
	} else if runtime.GOOS != "windows" {
		t.Logf("symlink não suportado: %v", err)
	}

	closed := Closed(ws)
	has := func(list []ClosedNote, file string) bool {
		for _, c := range list {
			if pathKey(c.File) == pathKey(file) {
				return true
			}
		}
		return false
	}
	if !has(closed, normal) {
		t.Fatalf("nota comum fechada deveria aparecer: %+v", closed)
	}
	if linked {
		if has(closed, linkOut) || has(closed, linkBroken) {
			t.Fatalf("symlink que Reopen recusa não deveria aparecer em Closed: %+v", closed)
		}
		if _, err := Reopen(ws, linkOut); err == nil {
			t.Fatal("Reopen deveria recusar symlink para fora")
		}
	}

	if _, err := Reopen(ws, normal); err != nil {
		t.Fatalf("Reopen da nota comum deveria funcionar: %v", err)
	}
	if closed = Closed(ws); has(closed, normal) {
		t.Fatalf("nota reaberta não deveria continuar em Closed: %+v", closed)
	}
}
