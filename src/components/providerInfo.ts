// Informações compartilhadas sobre os providers de IA (instalação e login),
// usadas pelo Provedores e pelo seletor de agentes.
export const INSTALL: Record<string, string> = {
  claude: 'npm i -g @anthropic-ai/claude-code',
  opencode: 'npm i -g opencode-ai',
  codex: 'npm i -g @openai/codex'
}

// comando de login no terminal (mostrado quando o status é "auth").
export const LOGIN_HINT: Record<string, string> = {
  claude: 'claude',
  opencode: 'opencode auth login',
  codex: 'codex login'
}
