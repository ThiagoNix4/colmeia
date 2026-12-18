package api

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestScreenshotPathValidation(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	ws := t.TempDir()
	s := New(Config{Term: fakeTerm{}, SockPath: testSockPath(t), DaemonPid: 999999})
	s.curCwd = ws

	// extensão obrigatória
	if _, err := s.handleCLI("", "screenshot", Args{"file": filepath.Join(ws, "a.txt")}); err == nil || !strings.Contains(err.Error(), ".png") {
		t.Fatalf("extensão .txt deveria ser recusada: %v", err)
	}
	// from vazio: fora do temp e da pasta do workspace é recusado
	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(wd, "colmeia-fora-teste.png")
	if _, err := s.handleCLI("", "screenshot", Args{"file": outside}); err == nil || !strings.Contains(err.Error(), "fora de") {
		t.Fatalf("caminho fora do workspace/temp deveria ser recusado: %v", err)
	}
	// symlink dentro do workspace apontando para fora é recusado
	link := filepath.Join(ws, "atalho.png")
	if err := os.Symlink(outside, link); err == nil {
		if _, err := s.handleCLI("", "screenshot", Args{"file": link}); err == nil || strings.Contains(err.Error(), "UI não está aberta") {
			t.Fatalf("symlink para fora deveria ser recusado: %v", err)
		}
	}
	// caminho válido (pasta do workspace) passa pela validação e chega à UI
	valid := filepath.Join(ws, "ok.png")
	if _, err := s.handleCLI("", "screenshot", Args{"file": valid}); err == nil || !strings.Contains(err.Error(), "UI não está aberta") {
		t.Fatalf("caminho válido deveria pedir a UI: %v", err)
	}
	// temp válido também
	validTmp := filepath.Join(os.TempDir(), "colmeia-screenshot-teste.png")
	if _, err := s.handleCLI("", "screenshot", Args{"file": validTmp}); err == nil || !strings.Contains(err.Error(), "UI não está aberta") {
		t.Fatalf("temp válido deveria pedir a UI: %v", err)
	}
}
