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

func TestBuildSpawnDocsArgEscapesQuote(t *testing.T) {
	got := docsArg("/tmp/a'b")
	if runtime.GOOS == "windows" {
		if got != "/tmp/a''b" {
			t.Fatalf("Windows docsArg = %q", got)
		}
	} else if got != `/tmp/a'\''b` {
		t.Fatalf("Unix docsArg = %q", got)
	}
}

func TestBuildSpawnKeepsFallbackWhenPresetDeleted(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
	s := &Server{cfg: Config{DocsDir: t.TempDir()}, presets: []store.Preset{{
		ID: "meu-agente", Label: "Meu", Tool: "claude", Command: store.WorkerCommand("sonnet"),
	}}}
	req := s.buildSpawn(spawnIn{ID: "c-fallback", Preset: "meu-agente", Title: "Agente", Cwd: t.TempDir()})
	if !strings.Contains(strings.Join(req.Args, " "), "WORKER.md") {
		t.Fatalf("spawn inicial deveria usar o preset: %v", req.Args)
	}
	// simula preset excluído/desmarcado no Provider Hub + restart do daemon (sem current preset)
	s2 := &Server{cfg: Config{DocsDir: t.TempDir()}}
	req2, warn := s2.buildSpawnWarn(spawnIn{ID: "c-fallback", Preset: "meu-agente", Title: "Agente", Cwd: t.TempDir()})
	if !strings.Contains(strings.Join(req2.Args, " "), "WORKER.md") || !strings.Contains(strings.Join(req2.Args, " "), "--model sonnet") {
		t.Fatalf("fallback deveria manter o comando anterior: %v", req2.Args)
	}
	if warn == "" || !strings.Contains(warn, "Mantive o último comando") {
		t.Fatalf("aviso claro esperado, veio %q", warn)
	}
}

func TestWithModelAndEffort(t *testing.T) {
	cases := []struct{ in, model, effort, want string }{
		{"claude --model sonnet --effort medium --append-system-prompt x", "opus", "high", "claude --effort high --model opus --append-system-prompt x"},
		{"claude --model sonnet", "default", "", "claude"},
		{"claude --model sonnet", "opus", "xhigh", "claude --effort xhigh --model opus"},
		{"opencode mini -m opencode-go/a", "opencode/b#high", "", "opencode mini -m opencode/b#high"},
		{"codex -m gpt-5-codex \"prompt\"", "gpt-6-codex", "high", "codex -c model_reasoning_effort=high -m gpt-6-codex \"prompt\""},
		{"codex -m a -c model_reasoning_effort=low \"p\"", "", "medium", "codex -c model_reasoning_effort=medium -m a \"p\""},
		{"gemini -m gemini-2.5-pro -i prompt", "gemini-3-pro", "", "gemini -m gemini-3-pro -i prompt"},
	}
	for _, c := range cases {
		got := withEffort(withModel(c.in, c.model), c.effort)
		if got != c.want {
			t.Fatalf("withModel/withEffort(%q, %q, %q) = %q, quer %q", c.in, c.model, c.effort, got, c.want)
		}
	}
	// níveis inválidos para o provedor são ignorados
	if got := withEffort("codex -m a", "max"); got != "codex -m a" {
		t.Fatalf("codex não aceita max: %q", got)
	}
	if got := withEffort("gemini -m a", "high"); got != "gemini -m a" {
		t.Fatalf("gemini não tem esforço: %q", got)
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
