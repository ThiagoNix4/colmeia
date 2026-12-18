package fsutil

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWriteFileAtomicCreatesAndOverwrites(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "sub", "dados.json")
	if err := WriteFileAtomic(path, []byte("primeiro"), 0o644); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != "primeiro" {
		t.Fatalf("conteúdo = %q, err = %v", b, err)
	}
	if err := WriteFileAtomic(path, []byte("segundo"), 0o644); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != "segundo" {
		t.Fatalf("sobrescrita = %q, err = %v", b, err)
	}
	ents, err := os.ReadDir(filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range ents {
		if strings.HasSuffix(e.Name(), ".tmp") {
			t.Fatalf("temporário sobrou: %s", e.Name())
		}
	}
}

func TestWriteFileAtomicRenamesDirTargetCleansTemp(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "ocupado")
	if err := os.Mkdir(target, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := WriteFileAtomic(target, []byte("x"), 0o644); err == nil {
		t.Fatal("renomear sobre diretório deveria falhar")
	}
	ents, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range ents {
		if e.Name() != "ocupado" {
			t.Fatalf("temporário sobrou após falha: %s", e.Name())
		}
	}
}
