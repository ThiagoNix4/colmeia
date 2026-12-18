package api

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"colmeia/daemon/internal/store"
)

// Worker (e qualquer card) recebe a pasta da CLI no início do PATH.
func TestBuildSpawnPathHasCliDir(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	cliDir := t.TempDir()
	s := &Server{cfg: Config{CliDir: cliDir, DocsDir: t.TempDir()}}
	s.presets = []store.Preset{{
		ID: "worker", Label: "Worker", Tool: "claude", Command: store.WorkerCommand("haiku"),
	}}
	req := s.buildSpawn(spawnIn{ID: "w1", Preset: "worker", Title: "Worker", Cwd: t.TempDir()})
	path := ""
	for k, v := range req.Env {
		if strings.EqualFold(k, "PATH") {
			path = v
		}
	}
	if path == "" || !strings.HasPrefix(path, cliDir+string(os.PathListSeparator)) {
		t.Fatalf("PATH do worker deve começar com %q, veio %q", cliDir, path)
	}
	if runtime.GOOS != "windows" {
		if _, ok := req.Env["Path"]; ok {
			t.Fatal("no unix o env é case-sensitive: não pode criar/remover variante Path")
		}
	}
}

func TestBuildSpawnUsesWorkspaceRootOverParentCwd(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	root := t.TempDir()
	parent := t.TempDir() // pasta de outro card/workspace, fora da raiz
	s := &Server{cfg: Config{DocsDir: t.TempDir()}}
	s.curCwd = root
	s.presets = []store.Preset{{ID: "shell", Label: "Shell", Command: ""}}
	// Card novo: cwd vazio ou fora da raiz cai na raiz do workspace.
	for _, cwd := range []string{"", parent} {
		req := s.buildSpawn(spawnIn{ID: "c1", Preset: "shell", Title: "Card", Cwd: cwd, NewCard: true})
		if req.Cwd != root {
			t.Fatalf("card novo cwd %q: deveria usar a raiz do workspace %q, veio %q", cwd, root, req.Cwd)
		}
	}
	// Card existente (restart/wake/ensure): mantém a pasta salva fora da raiz se ela existe.
	req := s.buildSpawn(spawnIn{ID: "c1", Preset: "shell", Title: "Card", Cwd: parent})
	if req.Cwd != parent {
		t.Fatalf("card existente deveria manter a pasta salva %q, veio %q", parent, req.Cwd)
	}
	// Pasta salva que sumiu: cai na raiz.
	gone := filepath.Join(parent, "sumiu")
	req = s.buildSpawn(spawnIn{ID: "c1", Preset: "shell", Title: "Card", Cwd: gone})
	if req.Cwd != root {
		t.Fatalf("card existente com pasta inexistente deveria cair na raiz %q, veio %q", root, req.Cwd)
	}
}

func TestPathEnvKeyDeterministic(t *testing.T) {
	env := map[string]string{"PATH": "a", "Path": "b", "path": "c"}
	first := pathEnvKey(env)
	for i := 0; i < 20; i++ {
		if got := pathEnvKey(env); got != first {
			t.Fatalf("escolha não determinística: %q != %q", got, first)
		}
	}
	if runtime.GOOS == "windows" {
		if first != "Path" {
			t.Fatalf("no Windows deve preferir Path, veio %q", first)
		}
	} else if first != "PATH" {
		t.Fatalf("fora do Windows a chave deve ser PATH exato, veio %q", first)
	}
}
