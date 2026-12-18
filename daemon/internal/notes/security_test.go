package notes

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func isolateNotesForTest(t *testing.T) {
	t.Helper()
	t.Setenv("COLMEIA_NOTES_DIR", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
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

func TestUpdateIgnoresFileAndConfineChecks(t *testing.T) {
	isolateNotesForTest(t)
	body := "conteudo"
	n, err := Create("ws-sec", "Nota", &body)
	if err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), "fora.md")
	if err := os.WriteFile(outside, []byte("segredo"), 0o644); err != nil {
		t.Fatal(err)
	}

	// notes.update não pode trocar o arquivo da nota
	got, err := Update("ws-sec", n.ID, map[string]any{"file": outside, "x": 12.0})
	if err != nil {
		t.Fatal(err)
	}
	if got.File != n.File || got.X != 12.0 {
		t.Fatalf("file mudou: %+v", got)
	}
	if _, err := ReadNote("ws-sec", n.ID); err != nil {
		t.Fatalf("nota original deveria continuar legível: %v", err)
	}

	// índice adulterado apontando para fora da pasta do workspace: recusa
	mu.Lock()
	idx := loadIndex("ws-sec")
	idx.Notes[0].File = outside
	mu.Unlock()
	if _, err := ReadNote("ws-sec", n.ID); err == nil {
		t.Fatal("leitura fora das notas do workspace deveria falhar")
	}
	if _, err := Write("ws-sec", n.ID, "x", nil); err == nil {
		t.Fatal("escrita fora das notas do workspace deveria falhar")
	}
	if _, err := Append("ws-sec", n.ID, "x"); err == nil {
		t.Fatal("append fora das notas do workspace deveria falhar")
	}

	// só .md dentro do NoteDir
	txt := filepath.Join(NoteDir("ws-sec"), "segredo.txt")
	if err := os.WriteFile(txt, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	idx.Notes[0].File = txt
	mu.Unlock()
	if _, err := ReadNote("ws-sec", n.ID); err == nil {
		t.Fatal("arquivo .txt deveria ser recusado")
	}

	// symlink dentro do NoteDir apontando para fora: recusa
	link := filepath.Join(NoteDir("ws-sec"), "link.md")
	if err := os.Symlink(outside, link); err == nil {
		mu.Lock()
		idx.Notes[0].File = link
		mu.Unlock()
		if _, err := ReadNote("ws-sec", n.ID); err == nil {
			t.Fatal("symlink para fora das notas deveria ser recusado")
		}
	} else if runtime.GOOS != "windows" {
		t.Logf("symlink não suportado: %v", err)
	}
}

func TestInternalFilesPrivatePermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("permissões POSIX não se aplicam ao Windows")
	}
	isolateNotesForTest(t)
	body := "conteudo"
	n, err := Create("ws-perm", "Nota", &body)
	if err != nil {
		t.Fatal(err)
	}
	if fi, err := os.Stat(n.File); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("nota mode = %v err=%v", fi.Mode().Perm(), err)
	}
	if fi, err := os.Stat(indexFile("ws-perm")); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("índice mode = %v err=%v", fi.Mode().Perm(), err)
	}
	if fi, err := os.Stat(NoteDir("ws-perm")); err != nil || fi.Mode().Perm() != 0o700 {
		t.Fatalf("pasta de notas mode = %v err=%v", fi.Mode().Perm(), err)
	}
}
