package api

import (
	"os"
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
