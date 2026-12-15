package api

import "testing"

func TestSkipInheritedEnv(t *testing.T) {
	cases := []struct {
		k      string
		nested bool
		skip   bool
	}{
		{"PATH", true, false},
		{"HOME", false, false},
		{"ELECTRON_RUN_AS_NODE", false, true},
		{"CHROME_DESKTOP", false, true},
		{"CLAUDECODE", false, true},
		{"CLAUDE_CODE_CHILD_SESSION", false, true},
		{"CLAUDE_CODE_SESSION_ID", true, true},
		{"CLAUDE_AGENT_SDK_VERSION", false, true},
		{"OPENBOT_AGENT_PROCESS", false, true},
		// fora de sessão aninhada: ajuste do usuário passa
		{"CLAUDE_CODE_DISABLE_AUTO_MEMORY", false, false},
		{"CLAUDE_EFFORT", false, false},
		// aninhada: ajuste da sessão-mãe fica de fora…
		{"CLAUDE_CODE_DISABLE_AUTO_MEMORY", true, true},
		{"CLAUDE_EFFORT", true, true},
		// …mas configuração de conta/provedor do usuário passa
		{"CLAUDE_CODE_USE_BEDROCK", true, false},
		{"CLAUDE_CONFIG_DIR", true, false},
		{"ANTHROPIC_API_KEY", true, false},
	}
	for _, c := range cases {
		if got := skipInheritedEnv(c.k, c.nested); got != c.skip {
			t.Errorf("skipInheritedEnv(%q, nested=%v) = %v, quer %v", c.k, c.nested, got, c.skip)
		}
	}
}
