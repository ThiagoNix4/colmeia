package api

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"

	"colmeia/daemon/internal/auth"
	"colmeia/daemon/internal/store"
	"colmeia/daemon/internal/term"
)

var lean = os.Getenv("COLMEIA_LEAN") == "1"

// shQuote: aspas simples do shell (bash: '\” ; PowerShell: ”).
func shQuote(s string) string {
	if runtime.GOOS == "windows" {
		return "'" + strings.ReplaceAll(s, "'", "''") + "'"
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// statusCmd: comando da statusline (executado pelo Claude Code, não pelo nosso shell).
func statusCmd(cliDir string) string {
	if runtime.GOOS == "windows" {
		// wrapper .cmd: node do PATH ou o Colmeia.exe (COLMEIA_NODE); cmd/PowerShell/bash entendem aspas duplas
		return `"` + filepath.Join(cliDir, "colmeia-statusline.cmd") + `"`
	}
	f := filepath.Join(cliDir, "colmeia-statusline.mjs")
	return "node " + shQuote(f)
}

// writeClaudeSettings gera (atômico) o settings do Claude Code com a statusline do Colmeia.
func writeClaudeSettings(cliDir string) string {
	file := filepath.Join(auth.ConfigDir(), "claude-settings.json")
	_ = os.MkdirAll(filepath.Dir(file), 0o755)
	set := map[string]any{"statusLine": map[string]any{"type": "command", "command": statusCmd(cliDir)}}
	if lean {
		set["permissions"] = map[string]any{"deny": []string{"Artifact", "mcp__claude_ai_Claude_Docs", "ScheduleWakeup", "SendFeedback"}}
	}
	b, _ := jsonIndent(set)
	tmp := file + ".tmp"
	if os.WriteFile(tmp, b, 0o644) != nil || os.Rename(tmp, file) != nil {
		return ""
	}
	return file
}

// withClaudeSettings injeta --settings se o comando começa com `claude`.
func withClaudeSettings(cmd, settings string) string {
	if settings == "" {
		return cmd
	}
	t := strings.TrimLeft(cmd, " \t\r\n")
	if !(t == "claude" || strings.HasPrefix(t, "claude ") || strings.HasPrefix(t, "claude\t") || strings.HasPrefix(t, "claude\n")) {
		return cmd
	}
	if strings.Contains(t, "--settings ") || strings.Contains(t, "--settings=") {
		return cmd
	}
	worker := ""
	if lean && strings.Contains(t, "WORKER.md") {
		worker = " --disallowedTools Agent AskUserQuestion"
	}
	return "claude --settings " + shQuote(settings) + worker + strings.TrimPrefix(t, "claude")
}

type spawnIn struct {
	ID     string `json:"id"`
	Preset string `json:"preset"`
	Title  string `json:"title"`
	Cwd    string `json:"cwd"`
	Cols   int    `json:"cols"`
	Rows   int    `json:"rows"`
	// FreshBefore (ms epoch): o app abriu neste instante; sessão viva mais antiga recomeça do zero.
	FreshBefore int64 `json:"freshBefore"`
	// Model: sobrescreve o modelo do preset (claude: --model; opencode: mini -m).
	Model string `json:"model"`
	// KeepSession: recuperação de servidor compartilhado mantém o id de sessão já registrado do card.
	KeepSession bool `json:"-"`
	// ForceStandalone: religa o card em --standalone (sem servidor compartilhado).
	ForceStandalone bool `json:"-"`
	// NewCard: criação de card novo (a pasta precisa ficar dentro da raiz do workspace).
	NewCard bool `json:"-"`
}

var (
	modelOK   = regexp.MustCompile(`^[A-Za-z0-9._:/@#\[\]-]+$`)
	modelFlag = regexp.MustCompile(`\s(--model|-m)(\s+|=)\S+`)
)

// withModel troca/insere o modelo no comando de claude (--model) ou opencode (-m).
func withModel(cmd, model string) string {
	model = strings.TrimSpace(model)
	f := strings.Fields(cmd)
	if model == "" || !modelOK.MatchString(model) || len(f) == 0 {
		return cmd
	}
	flag := ""
	switch f[0] {
	case "claude":
		flag = "--model"
	case "opencode":
		flag = "-m"
	default:
		return cmd
	}
	t := strings.TrimLeft(cmd, " \t\r\n")
	rest := strings.TrimPrefix(t, f[0])
	if f[0] == "opencode" { // TUI com modelo: "opencode mini -m X"
		if r := strings.TrimLeft(rest, " \t"); r == "mini" || strings.HasPrefix(r, "mini ") {
			rest = strings.TrimPrefix(r, "mini")
		}
		flag = "mini -m"
	}
	rest = modelFlag.ReplaceAllString(rest, "")
	return f[0] + " " + flag + " " + model + rest
}

// buildSpawn monta o SpawnReq (shell de login, comando do preset, env do card).
func (s *Server) buildSpawn(in spawnIn) term.SpawnReq {
	s.mu.Lock()
	var preset *store.Preset
	for i := range s.presets {
		if s.presets[i].ID == in.Preset {
			preset = &s.presets[i]
		}
	}
	s.mu.Unlock()
	if preset == nil {
		if lp, ok := store.LegacyPreset(in.Preset); ok { // cards antigos claude-haiku/sonnet/opus
			preset = &lp
		}
	}
	shell, shellArgs := term.DefaultShell()
	cwd := s.resolveCwd(in.Cwd, in.NewCard) // card (novo: dentro da raiz) → raiz do workspace → $HOME
	args := shellArgs                       // unix: -l; windows: -NoLogo
	ocPass := ""                            // OPENCODE_PASSWORD do servidor compartilhado
	ocConfig := ""                          // OPENCODE_CONFIG_CONTENT do card (modelo + instruções do Colmeia), se for opencode
	isOC := false                           // card do opencode (controla OPENCODE_PASSWORD herdado)
	agent := false                          // card de agente que retoma a própria conversa (sem replay de histórico cru)
	restartOnReopen := false
	if in.Model == "" {
		s.mu.Lock()
		in.Model = s.cardModel[in.ID]
		s.mu.Unlock()
		if in.Model == "" { // daemon reiniciado: lê do registro do card no workspace
			in.Model = store.CardModel(in.ID)
		}
	}
	if preset != nil && preset.Command != "" {
		cmd := withModel(strings.ReplaceAll(preset.Command, "{docs}", docsArg(s.cfg.DocsDir)), in.Model)
		cmd = withClaudeSettings(cmd, writeClaudeSettings(s.cfg.CliDir))
		if c := claudeSessionArg(cmd, in.ID, cwd); c != cmd {
			cmd, agent = c, true
		}
		if isOpencodeCmd(cmd) {
			isOC = true
			agent = true
			// TUI de tela cheia: o replay de bytes crus sai quebrado ao reabrir o app. Recria o
			// processo; com a sessão fixa ele volta na mesma conversa, desenhado do zero.
			restartOnReopen = true
			// instruções implícitas (prompt de sistema, sem mensagem inicial = sem gastar tokens ao abrir)
			rules := "WORKER.md"
			if preset.ID == store.ManagerID {
				rules = "ORCHESTRATOR.md"
			}
			cmd, ocConfig = opencodeSetup(cmd, os.Getenv("OPENCODE_CONFIG_CONTENT"), filepath.Join(s.cfg.DocsDir, rules), opencodeHelp())
			// depois do setup; run não aceita --session
			cmd = opencodeSessionArg(cmd, opencodeSessionPicker(in.ID, cwd, in.KeepSession))
			if in.ForceStandalone {
				ocDropRef(in.ID)
			} else {
				cmd, ocPass = ocUseShared(cmd, ocConfig, in.ID) // servidor único por config (fallback: --standalone)
			}
		}
		if runtime.GOOS == "windows" {
			// PowerShell: -NoExit mantém o shell após o comando
			args = []string{"-NoLogo"}
			if preset.KeepShell {
				args = append(args, "-NoExit")
			}
			args = append(args, "-Command", cmd)
		} else {
			script := cmd
			if preset.KeepShell {
				script = cmd + "; exec " + shell + " -l"
			}
			args = []string{"-l", "-i", "-c", script}
		}
	} else if base := strings.ToLower(filepath.Base(shell)); runtime.GOOS == "windows" && (strings.HasPrefix(base, "pwsh") || strings.HasPrefix(base, "powershell")) {
		// shell puro: PowerShell em UTF-8 (entrada/eco/saída), sem ruído visível
		args = []string{"-NoLogo", "-NoExit", "-Command",
			"$null=chcp 65001; [Console]::InputEncoding=[Console]::OutputEncoding=$OutputEncoding=New-Object System.Text.UTF8Encoding $false"}
	}
	env := map[string]string{}
	osEnv := os.Environ()
	nested := false
	for _, kv := range osEnv {
		if k, _, _ := strings.Cut(kv, "="); k == "CLAUDECODE" {
			nested = true
		}
	}
	for _, kv := range osEnv {
		if k, v, ok := strings.Cut(kv, "="); ok && !skipInheritedEnv(k, nested) {
			env[k] = v
		}
	}
	env["TERM"], env["COLORTERM"] = "xterm-256color", "truecolor"
	env["COLMEIA_CARD_ID"], env["COLMEIA_CARD_TITLE"] = in.ID, in.Title
	if r := s.root(); r != "" {
		env["COLMEIA_WORKSPACE_ROOT"] = r
	}
	env["COLMEIA_SOCK"], env["COLMEIA_TOKEN"] = s.cfg.SockPath, auth.TokenFor(in.ID)
	// Windows: env é case-insensitive e a chave costuma ser "Path"; escolhe de forma determinística
	// e remove variantes duplicadas. No unix o ambiente é case-sensitive: só a chave "PATH" exata.
	pathKey := pathEnvKey(env)
	if cli := strings.TrimSpace(s.cfg.CliDir); cli != "" {
		if runtime.GOOS == "windows" {
			for k := range env {
				if k != pathKey && strings.EqualFold(k, "PATH") {
					delete(env, k)
				}
			}
		}
		if p := freshPath(env[pathKey]); p != "" {
			env[pathKey] = cli + string(os.PathListSeparator) + p
		} else {
			env[pathKey] = cli
		}
	}
	env["COLMEIA_INSTANCE"] = auth.Instance() // CLI e statusline dos cards falam com ESTE daemon
	if runtime.GOOS == "windows" {
		// CLIs instaladas pelo npm (opencode, codex, gemini…) são shims .ps1, que o PowerShell recusa com a
		// política padrão (Restricted). Escopo Process = só os processos do card; respeita o que já vier definido.
		hasPolicy := false
		for k := range env {
			if strings.EqualFold(k, "PSExecutionPolicyPreference") {
				hasPolicy = true
			}
		}
		if !hasPolicy {
			env["PSExecutionPolicyPreference"] = "RemoteSigned"
		}
	}
	// Chave de API do provider (injeção opt-in): só entra quando a flag está ligada e há chave
	// no cofre; sobrescreve qualquer valor herdado. Sem chave, nada muda (assinatura segue valendo).
	if preset != nil {
		tool := preset.Tool
		if tool == "" {
			if f := strings.Fields(preset.Command); len(f) > 0 {
				tool = strings.TrimSuffix(strings.TrimSuffix(strings.ToLower(filepath.Base(f[0])), ".exe"), ".cmd")
			}
		}
		for k, v := range providerKeyEnv(tool) {
			env[k] = v
		}
	}
	if isOC {
		for k := range env {
			if strings.EqualFold(k, "OPENCODE_PASSWORD") {
				delete(env, k)
			}
		}
		if ocPass != "" {
			env["OPENCODE_PASSWORD"] = ocPass
		}
	}
	if ocConfig != "" {
		env["OPENCODE_CONFIG_CONTENT"] = ocConfig
	}
	cols, rows := in.Cols, in.Rows
	if cols == 0 {
		cols = 100
	}
	if rows == 0 {
		rows = 30
	}
	cols, rows = max(20, cols), max(5, rows)
	req := term.SpawnReq{ID: in.ID, Preset: in.Preset, Title: in.Title, Cwd: cwd, Command: shell, Args: args, Env: env, Cols: cols, Rows: rows, NoHistory: agent}
	if in.FreshBefore > 0 && restartOnReopen {
		req.FreshBefore = time.UnixMilli(in.FreshBefore)
	}
	return req
}

// pathEnvKey: chave do PATH no env herdado. No Windows (case-insensitive) escolhe de forma
// determinística entre variantes; nos demais sistemas a chave é exatamente "PATH".
func pathEnvKey(env map[string]string) string {
	if runtime.GOOS != "windows" {
		return "PATH"
	}
	keys := make([]string, 0, 1)
	for k := range env {
		if strings.EqualFold(k, "PATH") {
			keys = append(keys, k)
		}
	}
	if len(keys) == 0 {
		return "PATH"
	}
	sort.Strings(keys)
	for _, k := range keys {
		if k == "Path" { // grafia canônica do Windows
			return k
		}
	}
	return keys[0]
}

// docsArg: no Windows (PowerShell) ' vira ” dentro de aspas simples.
func docsArg(d string) string {
	if runtime.GOOS == "windows" {
		return strings.ReplaceAll(d, "'", "''")
	}
	return d
}
