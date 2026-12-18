package api

import (
	"context"
	"regexp"
	"strings"
	"time"

	"colmeia/daemon/internal/term"
)

// errMarkers: saída que indica comando que falhou (§0).
var errMarkers = []string{
	"CommandNotFoundException", "ParserError", "ERROR", "Error:", "error:",
	"not recognized", "não é reconhecido",
}

// promptRe: linha de prompt de shell (PowerShell `PS C:\x>`, bash `user@h:~$`, `>`/`%`/`#` soltos).
var promptRe = regexp.MustCompile(`^(PS [^>]*>|\S*[$%#>])\s*$`)

// psPromptRe: prompt do PowerShell com comando digitado (`PS C:\x> cmd`).
var psPromptRe = regexp.MustCompile(`^PS [^>]*>`)

// waitOne espera um card ficar ocioso e classifica: ok | error | exited | timeout.
func waitOne(t term.Manager, isClaude func(preset string) bool, id string, idle, timeout time.Duration) Args {
	return waitOneCtx(context.Background(), t, isClaude, id, idle, timeout)
}

// waitOneCtx: como waitOne, mas cancelável por ctx (wait --any cancela os demais).
func waitOneCtx(ctx context.Context, t term.Manager, isClaude func(preset string) bool, id string, idle, timeout time.Duration) Args {
	var ok bool
	var waited time.Duration
	if c, supports := t.(interface {
		WaitIdleContext(context.Context, string, time.Duration, time.Duration) (bool, time.Duration)
	}); supports {
		ok, waited = c.WaitIdleContext(ctx, id, idle, timeout)
	} else {
		ok, waited = t.WaitIdle(id, idle, timeout)
	}
	if ctx.Err() != nil && !ok {
		return Args{"id": id, "status": "cancelled"}
	}
	res := Args{"id": id, "title": id, "seconds": int(waited.Seconds() + 0.5)}
	info, found := t.Get(id)
	if found && info.Title != "" {
		res["title"] = info.Title
	}
	text, _ := t.Read(id, 20)
	screen, _ := t.ReadScreen(id)
	last, hasErr := scanTail(text)
	switch {
	case found && info.Hibernated && hasErr:
		// terminou com erro antes de o sweeper hibernar: o erro vale mais que o estado
		res["status"] = "error"
	case found && info.Hibernated:
		// terminou o trabalho sem erro e o sweeper hibernou: conta como concluído
		res["status"] = "ok"
		res["hibernated"] = true
	case found && isClaude(info.Preset) && trustExited(text) && (!found || !info.Alive || endsAtPrompt(text)):
		res["status"] = "saiu"
		res["lastLine"] = "claude saiu: pasta não confiável"
		return res
	case found && info.Alive && trustDialog(screen):
		res["status"] = "bloqueado: trust dialog"
		res["lastLine"] = "accept trust dialog in card " + res["title"].(string)
		return res
	case found && info.Alive && openMenu(screen) != "":
		line := openMenu(screen)
		res["status"] = "bloqueado: menu (" + line + ")"
		res["lastLine"] = "answer menu in card " + res["title"].(string)
		return res
	case !ok:
		res["status"] = "timeout"
	case found && !info.Alive && info.ExitCode != nil:
		res["status"] = "exited"
		res["exitCode"] = *info.ExitCode
	case !found || !info.Alive:
		res["status"] = "exited"
	case hasErr:
		res["status"] = "error"
	default:
		res["status"] = "ok"
	}
	if res["status"] != "ok" && last != "" {
		res["lastLine"] = last
	}
	return res
}

// scanTail: última linha não vazia que não seja prompt + se há marcador de erro nas linhas finais.
func scanTail(text string) (last string, hasErr bool) {
	lines := strings.Split(text, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		l := strings.TrimSpace(lines[i])
		if l == "" || promptRe.MatchString(l) {
			continue
		}
		if last == "" {
			last = l
		}
	}
	// erro só conta se o card voltou ao prompt (última linha não vazia é prompt)
	end := len(lines) - 1
	for end >= 0 && strings.TrimSpace(lines[end]) == "" {
		end--
	}
	if end < 0 || !promptRe.MatchString(strings.TrimSpace(lines[end])) {
		return last, false
	}
	// só o trecho depois do prompt anterior (comando mais recente)
	for i := end - 1; i >= 0; i-- {
		l := strings.TrimSpace(lines[i])
		if psPromptRe.MatchString(l) || promptRe.MatchString(l) || promptCmdRe.MatchString(l) {
			break
		}
		for _, m := range errMarkers {
			if strings.Contains(l, m) {
				return last, true
			}
		}
	}
	return last, false
}

// promptCmdRe: prompt bash/zsh com o comando digitado (user@h:~/x$ make).
var promptCmdRe = regexp.MustCompile(`^\S+[$%#>]\s+\S`)

// trustDialog: diálogo de confiança de pasta do Claude visível (nunca aceitar sozinho).
func trustDialog(text string) bool {
	tail := strings.Join(tailLines(text, 12), "\n")
	return strings.Contains(tail, "Yes, I trust this folder") || strings.Contains(tail, "Do you trust the files in this folder")
}

// trustExited: claude recusou iniciar por pasta não confiável.
func trustExited(text string) bool {
	return strings.Contains(text, "isn't trusted") || strings.Contains(text, "is not trusted")
}

// endsAtPrompt: última linha não vazia é prompt de shell.
func endsAtPrompt(text string) bool {
	lines := strings.Split(text, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if l := strings.TrimSpace(lines[i]); l != "" {
			return promptRe.MatchString(l)
		}
	}
	return false
}

// tailLines: últimas n linhas não vazias (trim) da tela.
func tailLines(screen string, n int) []string {
	var tail []string
	for _, l := range strings.Split(screen, "\n") {
		if strings.TrimSpace(l) != "" {
			tail = append(tail, strings.TrimSpace(l))
		}
	}
	if len(tail) > n {
		tail = tail[len(tail)-n:]
	}
	return tail
}

var optionRowRe = regexp.MustCompile(`^[❯>]?\s*\d+\.\s`)

// openMenu: rodapé de menu interativo nas últimas linhas da tela ("" = nenhum).
// Claude: rodapé "Enter to confirm/Esc to cancel/↑/↓ to navigate" + linha de opção "N." logo acima.
// opencode: rodapé "enter select/esc dismiss". Prompt já respondido (saída depois) não casa.
func openMenu(screen string) string {
	tail := tailLines(screen, 12)
	for i := len(tail) - 1; i >= 0 && i >= len(tail)-3; i-- {
		l := tail[i]
		for _, m := range []string{"enter select", "esc dismiss"} {
			if strings.Contains(l, m) {
				return l
			}
		}
		for _, m := range []string{"Enter to confirm", "Esc to cancel", "↑/↓ to navigate", "↑↓ to navigate"} {
			if !strings.Contains(l, m) {
				continue
			}
			for _, o := range tail[:i] {
				if optionRowRe.MatchString(o) {
					return l
				}
			}
		}
	}
	return ""
}
