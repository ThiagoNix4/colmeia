package api

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"colmeia/daemon/internal/auth"
)

// Provider Hub (fase 1): detecta quais CLIs de IA estão instaladas e o status de cada uma.
// Só detecção e status; sem API keys nem geração de presets.

type providerDef struct {
	id    string
	label string
}

var providerDefs = []providerDef{
	{"claude", "Claude Code"},
	{"opencode", "OpenCode"},
	{"codex", "Codex"},
}

// Provider: resultado da checagem de um provider.
type Provider struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	Status    string `json:"status"` // ok|missing|auth|error
	Path      string `json:"path"`
	Version   string `json:"version"`
	Auth      string `json:"auth"` // login|apikey|none|unknown
	Detail    string `json:"detail"`
	CheckedAt int64  `json:"checkedAt"`
}

// Dependências injetáveis (testes).
var (
	providerLookup  = lookupBin
	providerVersion = runVersion
	providerHome    = os.UserHomeDir
	providerGetenv  = os.Getenv
)

// Cache em memória do último resultado (arquivo em <config>/providers.json).
var (
	providersMu    sync.Mutex
	providersCache []Provider
)

var (
	reProviderVersion = regexp.MustCompile(`\d+\.\d+(\.\d+)?`)
	reProviderCmdArg  = regexp.MustCompile(`^[\w./\\:=+@-]+$`)
)

func providerCmdArg(s string) string {
	if reProviderCmdArg.MatchString(s) {
		return s
	}
	return `"` + strings.ReplaceAll(s, `"`, `\"`) + `"`
}

// providerDirs: diretórios de busca do binário (PATH recalculado + extras).
func providerDirs() []string {
	dirs := []string{}
	for _, d := range filepath.SplitList(freshPath(os.Getenv("PATH"))) {
		if d != "" {
			dirs = append(dirs, d)
		}
	}
	home, _ := os.UserHomeDir()
	if runtime.GOOS == "windows" {
		ad := os.Getenv("APPDATA")
		if ad == "" && home != "" {
			ad = filepath.Join(home, "AppData", "Roaming")
		}
		if ad != "" {
			dirs = append(dirs, filepath.Join(ad, "npm"))
		}
	}
	if home != "" {
		dirs = append(dirs, filepath.Join(home, ".opencode", "bin"))
	}
	return dirs
}

// lookupBin: caminho do binário no PATH (extensões .exe/.cmd/.bat no Windows).
func lookupBin(bin string) string {
	exts := []string{""}
	if runtime.GOOS == "windows" {
		exts = []string{".exe", ".cmd", ".bat", ""}
	}
	for _, d := range providerDirs() {
		for _, x := range exts {
			p := filepath.Join(d, bin+x)
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				return p
			}
		}
	}
	return ""
}

// runVersion: roda <bin> --version (4 s, janela oculta). "" em falha/timeout.
func runVersion(bin string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	var c *exec.Cmd
	lf := strings.ToLower(bin)
	if runtime.GOOS == "windows" && (strings.HasSuffix(lf, ".cmd") || strings.HasSuffix(lf, ".bat")) {
		sh := os.Getenv("ComSpec")
		if sh == "" {
			sh = "cmd.exe"
		}
		parts := []string{}
		for _, x := range append([]string{bin}, "--version") {
			parts = append(parts, providerCmdArg(x))
		}
		c = exec.CommandContext(ctx, sh)
		setCmdLine(c, sh+` /d /s /c "`+strings.Join(parts, " ")+`"`)
	} else {
		c = exec.CommandContext(ctx, bin, "--version")
		hideWindow(c)
	}
	out, err := c.Output()
	if err != nil {
		return ""
	}
	return string(out)
}

// parseVersion: primeiro \d+\.\d+(\.\d+)? da saída.
func parseVersion(out string) string {
	return reProviderVersion.FindString(out)
}

// fileExists / fileNonEmpty: checagem de existência (nunca lê o conteúdo).
func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

func fileNonEmpty(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir() && st.Size() > 0
}

func providerClaudeDir(home string) string {
	if d := providerGetenv("CLAUDE_CONFIG_DIR"); d != "" {
		return d
	}
	return filepath.Join(home, ".claude")
}

func opencodeAuthFiles(home string) []string {
	files := []string{filepath.Join(home, ".local", "share", "opencode", "auth.json")}
	if runtime.GOOS == "windows" {
		if up := providerGetenv("USERPROFILE"); up != "" {
			files = append(files, filepath.Join(up, ".local", "share", "opencode", "auth.json"))
		}
	}
	return files
}

func codexHome(home string) string {
	if d := providerGetenv("CODEX_HOME"); d != "" {
		return d
	}
	return filepath.Join(home, ".codex")
}

// checkAuth: só arquivo/env; nunca imprime ou devolve valores secretos.
func checkAuth(id string) string {
	home, _ := providerHome()
	switch id {
	case "claude":
		if fileExists(filepath.Join(providerClaudeDir(home), ".credentials.json")) {
			return "login"
		}
		if providerGetenv("ANTHROPIC_API_KEY") != "" {
			return "apikey"
		}
		return "none"
	case "opencode":
		for _, f := range opencodeAuthFiles(home) {
			if fileNonEmpty(f) {
				return "login"
			}
		}
		return "unknown"
	case "codex":
		if fileExists(filepath.Join(codexHome(home), "auth.json")) {
			return "login"
		}
		if providerGetenv("OPENAI_API_KEY") != "" {
			return "apikey"
		}
		return "none"
	}
	return "unknown"
}

// checkProvider: detecção completa de um provider.
func checkProvider(d providerDef) Provider {
	p := Provider{ID: d.id, Label: d.label, CheckedAt: time.Now().UnixMilli()}
	p.Auth = checkAuth(d.id)
	bin := providerLookup(d.id)
	if bin == "" {
		p.Status = "missing"
		p.Detail = "não encontrado no PATH"
		return p
	}
	p.Path = bin
	out := providerVersion(bin)
	if out == "" {
		p.Status = "error"
		p.Detail = "não respondeu a --version"
		return p
	}
	p.Version = parseVersion(out)
	if p.Auth == "none" {
		p.Status = "auth"
		p.Detail = "instalado, sem login"
	} else {
		p.Status = "ok"
	}
	return p
}

// refreshProviders: checa os 3 em paralelo (cada um com timeout próprio de 4 s).
func refreshProviders() []Provider {
	results := make([]Provider, len(providerDefs))
	var wg sync.WaitGroup
	for i, d := range providerDefs {
		wg.Add(1)
		go func(i int, d providerDef) {
			defer wg.Done()
			results[i] = checkProvider(d)
		}(i, d)
	}
	wg.Wait()
	return results
}

func providersFile() string {
	return filepath.Join(auth.ConfigDir(), "providers.json")
}

func loadProvidersFile() ([]Provider, bool) {
	b, err := os.ReadFile(providersFile())
	if err != nil {
		return nil, false
	}
	var list []Provider
	if json.Unmarshal(b, &list) != nil || len(list) == 0 {
		return nil, false
	}
	return list, true
}

// saveProvidersFile: escrita atômica (temp + rename).
func saveProvidersFile(list []Provider) {
	f := providersFile()
	_ = os.MkdirAll(filepath.Dir(f), 0o755)
	b, err := json.Marshal(list)
	if err != nil {
		return
	}
	tmp := f + ".tmp"
	if os.WriteFile(tmp, b, 0o644) == nil {
		_ = os.Rename(tmp, f)
	}
}

// providersAnswer monta a resposta { providers, checkedAt }.
func providersAnswer(list []Provider) Args {
	var checked int64
	for _, p := range list {
		if p.CheckedAt > checked {
			checked = p.CheckedAt
		}
	}
	return Args{"providers": list, "checkedAt": checked}
}

// providersLoaded: cache em memória; se vazia, tenta o arquivo (e carrega na memória).
// Sempre devolve uma cópia: quem recebe pode iterar/guardar sem corrida com o cache.
func providersLoaded() []Provider {
	providersMu.Lock()
	defer providersMu.Unlock()
	if providersCache != nil {
		return append([]Provider(nil), providersCache...)
	}
	if list, ok := loadProvidersFile(); ok {
		providersCache = list
		return append([]Provider(nil), list...)
	}
	return nil
}

func (s *Server) providersList() Args {
	if list := providersLoaded(); list != nil {
		return providersAnswer(list)
	}
	return s.providersRefresh()
}

func (s *Server) providersRefresh() Args {
	list := refreshProviders() // fora do lock: providers.list segue respondendo do cache
	providersMu.Lock()
	providersCache = list
	providersMu.Unlock()
	saveProvidersFile(list)
	ans := providersAnswer(list)
	s.broadcastUI(Args{"ev": "providers.changed", "providers": list})
	return ans
}

// replaceProvider: troca (ou insere) p na lista pelo id. Nunca muta o slice recebido
// (pode ser a backing array do cache lida por outra goroutine): clona antes.
func replaceProvider(list []Provider, p Provider) []Provider {
	out := append([]Provider(nil), list...)
	for i := range out {
		if out[i].ID == p.ID {
			out[i] = p
			return out
		}
	}
	return append(out, p)
}

func (s *Server) providersTest(id string) (Provider, error) {
	for _, d := range providerDefs {
		if d.id != id {
			continue
		}
		p := checkProvider(d)
		providersMu.Lock()
		list := providersCache
		if list == nil {
			if cached, ok := loadProvidersFile(); ok {
				list = cached
			} else {
				list = []Provider{}
			}
		}
		list = replaceProvider(list, p) // clona: o cache antigo não é mutado
		providersCache = list
		snapshot := append([]Provider(nil), list...)
		providersMu.Unlock()
		saveProvidersFile(snapshot)
		s.broadcastUI(Args{"ev": "providers.changed", "providers": snapshot})
		return p, nil
	}
	return Provider{}, fmt.Errorf("provider desconhecido: %s", id)
}

// providersCmd: comandos providers.* (providers.list / providers.refresh / providers.test).
func (s *Server) providersCmd(cmd string, a Args) (any, error) {
	switch cmd {
	case "providers.list":
		return s.providersList(), nil
	case "providers.refresh":
		return s.providersRefresh(), nil
	case "providers.test":
		id, err := str(a["id"], "id")
		if err != nil {
			return nil, err
		}
		return s.providersTest(id)
	}
	return nil, fmt.Errorf("comando desconhecido: %s", cmd)
}
