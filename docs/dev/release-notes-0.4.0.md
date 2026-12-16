# Colmeia 0.4.0

Visual novo. Inclui tudo da 0.3.0 (Provider Hub, chaves no cofre, fechar o app fecha os terminais).

## Novidades
- **Barra de cima em uma linha só**, integrada à barra de título da janela (os botões de minimizar e fechar ficam no mesmo tom). Ícones simples e consistentes em todo o app.
- **Nova tela de escolha de agente**: provedores num trilho à esquerda com bolinha de status, busca, modelos em grupos (OpenCode Zen, OpenCode Go), rolagem e navegação pelo teclado.
- **Nomes reais dos modelos**: vindos do catálogo público models.dev (ex.: "DeepSeek V4.1 Flash 1214" em vez de `opencode-go/deepseek-v4.1-flash`). O catálogo fica em cache e é atualizado uma vez por dia; `COLMEIA_OFFLINE=1` desliga a busca. Etiqueta **Grátis** só para modelos realmente gratuitos.
- **Lista de agentes mais clara**: cada agente mostra modelo e provedor sem repetir o nome (ex.: "Gerente · Claude Code · coordena os outros cards").
- **Cards** entram com animação leve, têm bolinha de estado (ativo, iniciando, encerrado) e pedem dois cliques para fechar ("Fechar?").
- **Workspace novo continua na pasta atual** em vez de voltar para a pasta padrão.

## Correções
- Painel de provedores: o nome não sobrepõe mais a etiqueta de status.
- O menu de workspaces fecha ao criar um workspace.
- Com pouca largura, a barra esconde os rótulos e mantém os ícones, em vez de cortar botões.

## Limitações conhecidas
- O opencode mostra por instantes "Press ctrl+c again to exit" ao retomar uma conversa.
- O texto do terminal fica pequeno no zoom padrão do canvas.

## Notas técnicas
- Daemon: `catalog.go` busca e guarda `<config>/models-catalog.json`; `providers.models` passa a devolver `name`, `group`, `groupLabel`, `hint`, `free` e `selected`.
- UI: ícones de `lucide-react` (licença ISC). Guia visual em `docs/dev/design-hud.md`.
