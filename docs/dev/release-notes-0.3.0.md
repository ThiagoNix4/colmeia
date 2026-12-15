# Colmeia 0.3.0

Inclui tudo da 0.1.5 (CLI em Go, Gerente mais direto) e da 0.2.0 (raiz do workspace e hibernação).

## Novidades
- **Escolher agente sem digitar**: em **Agentes → + Novo agente** aparece uma tela com os provedores (Claude Code, opencode, Codex) e os modelos de cada um. Um clique salva o agente e abre o card. Filtro quando há muitos modelos, etiqueta grátis/pago e "★ salvo" no que já existe. O formulário antigo continua em **Avançado**, agora com o modelo em lista.
- **Provider Hub** (botão **Provedores**): mostra o que está instalado e logado (versão, login, caminho), lista os modelos de cada provedor e gera agentes por modelo.
- **Chaves de API no cofre do sistema**: a chave do Claude (Anthropic) ou do Codex (OpenAI) fica no Gerenciador de Credenciais do Windows, Keychain do macOS ou Secret Service do Linux, nunca em arquivo. É validada antes de salvar, aparece mascarada e só entra nos cards novos se você ligar a opção.
- **Fechar o Colmeia fecha tudo**: o daemon e os terminais agora são filhos do app e terminam junto com ele (também se o app travar). Quem prefere o jeito antigo marca **manter ao fechar** na barra.
- **Monitor de RAM**: RAM livre na barra e MB no cabeçalho de cada card (`colmeia mem` na CLI). Com a hibernação ligada e pouca RAM livre, o agente ocioso que mais consome hiberna primeiro (nunca o Gerente nem um card rodando build).
- **Hibernação**: 1 minuto já vale, o foco não impede mais de hibernar e há um só botão **zZ** por card.

## Correções
- Ao reconectar, a primeira letra digitada não some mais.
- opencode compartilhado termina com toda a árvore de processos no Windows; o verificador de hibernação sobrevive a erros.
- Trava do arquivo de PID no Windows; cards não herdam mais marcadores do Claude Code.
- A barra de cima quebra em duas linhas em janelas estreitas em vez de cortar botões.

## Limitações conhecidas
- A primeira lista de modelos do opencode leva alguns segundos (depois fica em cache).
- Ao remover uma chave de API, cards que já estavam abertos continuam com ela até serem fechados.
- No macOS a chave é passada ao `security` como argumento (visível por instantes na lista de processos).

## Notas técnicas
- Daemon: comandos `providers.list|refresh|test|models|presets.set|preset.add` e `providers.key.status|set|rm|inject` (os de chave só pela UI). Contrato em `docs/dev/contract-provider-hub.md`.
- CLI: `colmeia providers [--short] [--json] [--refresh]`, `colmeia providers models <id>` e `colmeia mem [--json]`.
