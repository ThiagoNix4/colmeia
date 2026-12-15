# Colmeia 0.2.0 (pré-release)

Inclui tudo da 0.1.5 (PR #1): CLI `colmeia` em Go, opencode compartilhado, Gerente mais direto, guarda de menus e workflow único de release.

## Novidades
- **Raiz do workspace configurável**: cada workspace tem uma "pasta do projeto". Cards novos nascem nela (cwd vazio = segue a raiz), e os agentes recebem `COLMEIA_WORKSPACE_ROOT`. Ordem de resolução ao iniciar: cwd do card → raiz → `$HOME` (a raiz nunca é criada automaticamente).
- **Hibernação de cards ociosos**: agentes (claude/opencode) parados há 1/5/15/30/60 min têm o processo encerrado para liberar RAM; a conversa é retomada (`--resume`) ao voltar ao card. Desligado por padrão.
- **WebGL só no card focado**: os demais usam o renderer DOM (continua valendo a chave `colmeia.webgl`).
- **CLI**: `colmeia workspace root [<pasta>]` (mostra/define; definir é só do Gerente ou da UI), `colmeia hibernate <card>` e `colmeia wake <card>`.
- **UI**: seletor 💤 na barra (off/1/5/15/30/60 min), botão **zZ** no card para nunca hibernar, badge "💤 hibernado" com card esmaecido, botão 📁 define a pasta do projeto.

## Como usar
1. Clique em 📁 e escolha a pasta do projeto (vale para cards novos/reiniciados; reinicie os existentes para aplicar).
2. Escolha um tempo no seletor 💤. Qualquer agente sem uso hiberna, mesmo visível ou em foco (a tela fica, e qualquer tecla acorda). O Gerente, shells, cards com zZ ligado e cards rodando um processo (build, testes) nunca hibernam.
3. Clique ou digite num card hibernado: ele acorda e retoma a conversa. `colmeia send` para um card hibernado também o acorda sem perder o texto.

## Correções (rodadas de revisão)
- `colmeia hibernate` manual em card de shell encerrava o processo de vez; agora só claude/opencode hibernam também pelo comando (o sweeper já respeitava).
- `colmeia list` mostra `hibernado` em vez de `saiu undefined`.
- Botão **zZ** aparecia duplicado em cada card.
- Guarda contra hibernar durante build longo (baseline de processos filhos semeado ao acordar/criar, limpo ao matar/hibernar).
- Reabrir o app/trocar de workspace não acorda todos os cards (`pty.ensure` em card hibernado só devolve o snapshot; acordar é explícito).
- Entrada da UI em card hibernado acorda em segundo plano, sem travar a fila ordenada, e mantém a ordem das teclas.
- Hibernar espera o fim do processo antes de anunciar; em timeout o card volta ao normal em vez de ficar travado.
- `card.hibernate`/`card.wake` restritos ao Gerente/UI; só claude/opencode são hibernáveis.

## Limitações conhecidas
- O caminho de timeout do `Hibernate` não tem teste automatizado.
- Ainda **não testado manualmente no app**; `tsc` não foi executado nesta máquina (sem `node_modules`).
- Retomar custa releitura da conversa (cache de prompt provavelmente frio). Scrollback de TUIs pode redesenhar torto até o próximo redraw.
- Guarda de processos filhos é heurística (compara com o baseline); builds muito silenciosos podem, em teoria, escapar.

## Notas técnicas
- Daemon: `term.Hibernate/Wake/Descendants`, `Info.Hibernated`, evento `hibernated`; sweeper de 60 s; comandos `ws.root.get/set`, `card.focus`, `card.hibernate/wake`, `hibernate.get/set`. Config global em `config.json` (`hibernateMin`), `root` no JSON do workspace (fallback para `cwd`).
- Contrato e revisões: `docs/dev/contract-workspace-root-hibernate.md`, `docs/dev/review-hibernate.md`.
