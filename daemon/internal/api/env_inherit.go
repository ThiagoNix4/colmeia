package api

import "strings"

// Variáveis que o daemon herdou de quem abriu o app e que não devem chegar aos cards.
//
// Caso real: abrir o Colmeia (npm run dev) de dentro de uma sessão do Claude Code passa para
// os cards marcadores da sessão-mãe (CLAUDECODE, CLAUDE_CODE_CHILD_SESSION…). O Claude do card
// então se acha "filho", desliga o salvamento da conversa e o --resume (hibernação, reabrir
// o app) volta sem histórico.

// sempre fora: pertencem ao Electron ou a uma sessão específica, nunca à configuração do usuário
var envSessionMarkers = map[string]bool{
	"CHROME_DESKTOP":               true,
	"CLAUDECODE":                   true,
	"CLAUDE_PID":                   true,
	"CLAUDE_CODE_ENTRYPOINT":       true,
	"CLAUDE_CODE_CHILD_SESSION":    true,
	"CLAUDE_CODE_SESSION_ID":       true,
	"CLAUDE_CODE_SESSION_ATTENDED": true,
	"CLAUDE_CODE_SSE_PORT":         true,
	"CLAUDE_CODE_EXECPATH":         true,
	"CLAUDE_CODE_MESSAGING_SOCKET": true,
	"CLAUDE_CODE_MESSAGING_TOKEN":  true,
	"CLAUDE_CODE_CHILD_NOTES_DIR":  true,
	"CLAUDE_CODE_ARTIFACT":         true,
}

// configuração legítima do usuário: passa mesmo quando o app veio de dentro do Claude Code
var envUserClaudeConfig = map[string]bool{
	"CLAUDE_CONFIG_DIR":                        true,
	"CLAUDE_CODE_USE_BEDROCK":                  true,
	"CLAUDE_CODE_USE_VERTEX":                   true,
	"CLAUDE_CODE_MAX_OUTPUT_TOKENS":            true,
	"CLAUDE_CODE_GIT_BASH_PATH":                true,
	"CLAUDE_CODE_SKIP_BEDROCK_AUTH":            true,
	"CLAUDE_CODE_SKIP_VERTEX_AUTH":             true,
	"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": true,
}

// skipInheritedEnv: true = não repassar k ao card. nested = o daemon nasceu dentro de uma
// sessão do Claude Code (CLAUDECODE presente); aí os demais CLAUDE_CODE_* são ajustes da
// sessão-mãe (não do usuário) e também ficam de fora.
func skipInheritedEnv(k string, nested bool) bool {
	switch {
	case strings.HasPrefix(k, "ELECTRON_"), envSessionMarkers[k]:
		return true
	case strings.HasPrefix(k, "CLAUDE_AGENT_SDK_"), strings.HasPrefix(k, "OPENBOT_"):
		return true
	case nested && envUserClaudeConfig[k]:
		return false
	case nested && (strings.HasPrefix(k, "CLAUDE_CODE_") || k == "CLAUDE_EFFORT"):
		return true
	}
	return false
}
