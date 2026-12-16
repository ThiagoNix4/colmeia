# Colmeia 0.4.1

Correção do botão direito nos cards. Inclui tudo da 0.4.0.

## Correções
- **Botão direito no card não cola mais nada no terminal.** Com o mouse ligado no programa do card (Claude Code, opencode), o clique ia para o programa, e o Claude Code cola a área de transferência no botão direito. Agora o botão direito fica só com o Colmeia (menu "Criar link").
- **Menu "Criar link" no lugar certo com zoom.** Com o canvas fora de 100%, o menu abria longe do clique.

## Notas técnicas
- `src/nodes/TerminalNode.tsx`: `mousedown`/`mouseup` do botão direito são barrados na captura do host do card, antes do xterm.
- `src/xtermZoomFix.ts`: `contextmenu` saiu da lista de eventos com coordenadas remapeadas.
