# Colmeia

Um canvas infinito onde cada card é um terminal real. Você distribui as IAs (Claude Code, opencode, shells) pelo espaço, vê todas trabalhando ao mesmo tempo e manda mensagens para uma, para várias ou para todas. Um card **Gerente** (Claude) consegue criar e comandar os outros cards sozinho pela CLI `colmeia`.

Feito para Linux (testado no Arch, Wayland/GNOME), com versão beta para Windows. Usa Electron (UI) + daemon Go `colmeiad` (PTYs) + xterm.js + React Flow.

## Requisitos
- Node.js 20+ e npm. O `node` do sistema é dependência de runtime: a CLI `colmeia` e o statusline dos cards rodam com ele (o pacote `.deb` declara `depends: nodejs`; no AppImage instale o Node à parte). No Linux não há fallback para o executável do app (no Windows há; veja abaixo).
- Go 1.22+ (compila o daemon `colmeiad`)
- Opcional: `claude` (Claude Code) e `opencode` no PATH

## Novidades da 0.5.5
- **Escolha de modelo redesenhada:** recomendados no topo, nomes limpos, selo grátis discreto e grupos organizados.
- **Editar agente mais claro:** título, lista de modelos com busca, "Avançado" recolhível, aviso de salvo e botão direito com Editar/Excluir.

Detalhes em [docs/dev/release-notes-0.5.5.md](docs/dev/release-notes-0.5.5.md).

## Novidades da 0.5.4
- **Chat completo para agentes do opencode** e **seletor de modelo novo** (provedor, cartões de modelo, busca, esforço e velocidade).
- **Barra de cima mais limpa** (sem medidores de uso e de memória) e ícones oficiais dos provedores.
- **"Manter rodando e fechar"** corrigido no Windows: os agentes continuam vivos e o app fecha de verdade.

Detalhes em [docs/dev/release-notes-0.5.4.md](docs/dev/release-notes-0.5.4.md).

## Novidades da 0.5.0
- **Modo Chat:** converse com os agentes em balões, como num app de mensagens (botão "Canvas | Chat" na barra de cima).
- **Responda perguntas do agente por botões**, pare o agente, troque o modelo, cole imagens e receba avisos quando ele terminar.
- **Menu do agente** com Renomear, Trocar modelo, Reiniciar, Excluir e mais; visual com animações.

Detalhes em [docs/dev/release-notes-0.5.0.md](docs/dev/release-notes-0.5.0.md).

## Novidades da 0.4.1
- **Botão direito no card não cola mais nada no terminal:** antes o Claude Code e o opencode recebiam o clique e colavam o que estava copiado.
- **Menu "Criar link"** abre no ponto do clique mesmo com o canvas com zoom.

Detalhes em [docs/dev/release-notes-0.4.1.md](docs/dev/release-notes-0.4.1.md).

## Novidades da 0.4.0
- **Visual novo:** barra de cima em uma linha só, integrada à janela, com ícones simples e animações leves.
- **Escolher agente ficou mais fácil:** provedores à esquerda, busca, modelos em grupos com rolagem e teclado.
- **Nomes reais dos modelos** (catálogo models.dev, em cache diário), com a etiqueta **Grátis** só onde é grátis.
- **Cards** com bolinha de estado e confirmação ao fechar; workspace novo continua na pasta atual.

Detalhes em [docs/dev/release-notes-0.4.0.md](docs/dev/release-notes-0.4.0.md).

## Novidades da 0.3.0
- **Escolher agente sem digitar:** em **Agentes → + Novo agente** você vê os provedores (Claude Code, opencode, Codex) e os modelos de cada um; um clique abre o card.
- **Provedores:** botão na barra que mostra o que está instalado e logado, e os modelos de cada provedor.
- **Chaves de API no cofre do sistema** (Windows, macOS, Linux), validadas, mascaradas e usadas só se você ligar.
- **Fechar o app fecha os terminais** (marque **manter ao fechar** para o jeito antigo).
- **RAM** livre na barra e por card; hibernação a partir de 1 minuto.

Detalhes em [docs/dev/release-notes-0.3.0.md](docs/dev/release-notes-0.3.0.md). A 0.2.0 trouxe a raiz do workspace e a hibernação ([notas](docs/dev/release-notes-0.2.0.md)).

## Novidades da 0.1.2
- Cards do Claude e do opencode reabrem na **mesma conversa** (sessão fixa por card); o opencode não fica mais com a tela quebrada ao reabrir o app.
- opencode recebe as instruções do Colmeia como prompt de sistema: nenhuma mensagem é enviada ao abrir o card (sem gastar tokens).
- Windows: CLIs instaladas com o app aberto (ex.: `claude`) funcionam nos cards novos, e não piscam mais janelas de console ao abrir o app.
- Clique e seleção no terminal acertam a célula com qualquer zoom do canvas.
- Variantes (forks) do Colmeia rodam lado a lado sem misturar daemon e dados (ver [Variantes](#variantes-forks-do-colmeia)).
- Nota `Handoff` nas diretrizes do Gerente e dos workers para passar trabalho entre cards.

## Novidades da 0.1.1
- Gerente escolhe entre todos os agentes do PC (`colmeia agents`), policy por workspace free/ask/all (`colmeia policy` + seletor Modelos na barra).

## Download (Releases)
Baixe na página **Releases** do GitHub. O código é o mesmo para Linux e Windows; só muda o pacote.

Troque `<versão>` pelo número da release (por exemplo `0.4.1`).

**Linux x64**
- **AppImage:** `chmod +x Colmeia-<versão>.AppImage && ./Colmeia-<versão>.AppImage`
- **Debian/Ubuntu:** `sudo apt install ./colmeia_<versão>_amd64.deb`

**Windows 10/11 x64 (beta)**
- **Instalador:** baixe `Colmeia-Setup-<versão>.exe`, execute e abra **Colmeia** pelo menu Iniciar.
- **Portátil:** baixe `Colmeia-<versão>-portable.exe` e abra com duplo clique (não precisa instalar).
- O SmartScreen pode avisar "editor desconhecido" (o app não é assinado): clique em **Mais informações → Executar assim mesmo**.
- **Não precisa instalar nada além do app** para os cards de terminal. A CLI `colmeia` e a linha de status do Claude usam o Node.js se estiver no PATH; senão usam o próprio `Colmeia.exe` como Node.
- Para os cards de agente (Gerente, Apis…): instale o [Claude Code](https://docs.claude.com/claude-code) (`irm https://claude.ai/install.ps1 | iex` no PowerShell) e faça login uma vez com `claude`. Ele exige o [Git for Windows](https://git-scm.com/download/win).
- Opcional: [PowerShell 7](https://aka.ms/powershell) (`pwsh`, usado no lugar do Windows PowerShell se instalado; troque com `COLMEIA_SHELL`, que precisa ser um PowerShell), `opencode` e outras CLIs de agente instaladas pelo npm.
- Ao atualizar, o instalador fecha o daemon antigo; os cards do workspace são recriados ao abrir o app. Guia completo e solução de problemas: [docs/WINDOWS.md](docs/WINDOWS.md).

Nos dois sistemas o app sobe o daemon `colmeiad` sozinho. Ao fechar o app, o daemon e os terminais fecham junto; marque **manter ao fechar** na barra para deixá-los vivos.

## Instalação a partir do código (Linux)
```sh
cd ~/colmeia
npm install            # instala as dependências
npm run install-app    # build + CLI `colmeia` em ~/.local/bin + atalho no menu
```
Depois disso, abra **Colmeia** pelo menu do GNOME. Para desenvolver, use `npm run dev`.

## Instalação a partir do código (Windows)
Requer Node.js 20+, Go 1.22+ e Git. No PowerShell, dentro da pasta do projeto:
```powershell
npm ci                 # dependências
npm run dist:win       # gera dist\Colmeia-Setup-<versão>.exe e o portátil
```
Para desenvolver: `npm run build:daemon:win` uma vez e depois `npm run dev`.

CLIs instaladas com o app já aberto (ex.: `claude`) aparecem nos cards novos sem reiniciar nada: o daemon relê o PATH do registro do Windows a cada card.

Para gerar os pacotes: `npm run dist` (Linux: AppImage + .deb) e `npm run dist:win` (Windows: instalador + portátil; no Windows roda direto com Node + Go, a partir do Linux precisa também de `wine`). Veja [docs/WINDOWS.md](docs/WINDOWS.md).

## Uso
| Ação | Como |
|---|---|
| Novo card | **Terminal**, ou **Agentes** → escolha um agente salvo |
| Novo agente | **Agentes → + Novo agente**: escolha o provedor e o modelo (ou **Avançado** para um comando próprio) |
| Provedores e chaves | Botão **Provedores**: instalados, login, modelos e chave de API |
| Hibernar | Seletor 💤 na barra (off/1/5/15/30/60 min); **zZ** no card para nunca hibernar |
| Pasta dos novos cards | Botão 📁 na barra superior |
| Mover o canvas | Roda do mouse, ou arrastar com o botão do meio/direito |
| Zoom | Ctrl + roda |
| Selecionar vários | Arrastar no fundo com o botão esquerdo, ou Ctrl/Shift + clique |
| Mover/redimensionar card | Arrastar pelo cabeçalho / pelas bordas do card selecionado |
| Renomear | Duplo clique no título |
| Focar (zoom 100%) | Botão ⌖, ou duplo clique no cabeçalho |
| Conectar cards | Arrastar da bolinha direita de um card até a esquerda de outro |
| Copiar / colar no terminal | Ctrl+Shift+C / Ctrl+Shift+V |
| Mensagem em massa | Barra inferior: alvo **Selecionados**, **Conectados aos selecionados** ou **Todos**. Enter envia, Shift+Enter quebra linha |
| Workspaces | Seletor no canto superior direito: ＋ cria, ✎ renomeia e 🗑 exclui o workspace atual |

O layout é salvo sozinho. Fechar o app fecha os terminais (com **manter ao fechar** marcado, o daemon os mantém). Ao reabrir:
- **Claude Code e terminais comuns** continuam exatamente onde estavam.
- **opencode** é reaberto na **mesma conversa** (cada card tem uma sessão fixa, `--session ses_colmeia_<id>`), desenhado do zero. A tela cheia do opencode não sobrevive a um replay de bytes.
- Se o PC reiniciou, cada card do Claude volta na sua conversa (`--resume`, com uma sessão fixa por card) e o do opencode também.

Para passar trabalho a um card novo, o Gerente e os workers registram o que fizeram na nota `Handoff` (regras em `docs/ORCHESTRATOR.md` e `docs/WORKER.md`).

As instruções do Colmeia entram de forma implícita: no Claude Code por `--append-system-prompt`, no opencode pelo campo `instructions` da configuração. Nenhuma mensagem é enviada ao abrir o card, então isso não gasta tokens.

## CLI `colmeia`
Funciona dentro de qualquer card (já está no PATH deles) e em qualquer terminal depois do `install-app`.

```
colmeia list                                  lista os cards
colmeia presets                               lista os presets disponíveis
colmeia agents                                inventário de agentes do PC (tool, modelo, custo) + policy
colmeia policy [free|ask|all]                 mostra / define a policy de modelos do workspace
colmeia providers [--refresh] [--json]        provedores instalados (claude, opencode, codex) e login
colmeia providers models <id>                 modelos de um provedor (grátis/pago)
colmeia mem [--json]                          RAM livre e uso por card
colmeia workspace root [<pasta>]              mostra / define a pasta do projeto do workspace
colmeia hibernate <id> / colmeia wake <id>    hiberna / retoma um agente na mesma conversa
colmeia spawn <preset> [--title T] [--cwd D] [--near ID]
                                             cria um card (imprime o id)
colmeia send <id> <texto...> [--no-enter]     escreve no card e aperta Enter
colmeia key <id> <ctrl-c|esc|enter|tab|up|down>  envia uma tecla
colmeia broadcast <texto...> [--ids a,b]      envia para vários (padrão: todos menos você)
colmeia read <id> [--lines N]                 últimas N linhas (padrão 60), sem cores
colmeia wait <id> [--idle 5] [--timeout 600]  espera o card ficar ocioso (segundos)
colmeia ask <id> <texto...> [--idle 8]        send + wait + read numa tacada só
colmeia link <a> <b>                          conecta dois cards no canvas
colmeia focus <id>                            centraliza o card na tela
colmeia kill <id>                             fecha o card
colmeia screenshot [arquivo.png]              captura a janela do canvas
colmeia whoami                                id do card atual
```
O `<id>` aceita o id, um prefixo dele ou o título do card. Use `-` como texto para ler do stdin.

## O Gerente
O preset **Gerente** abre o Claude Code com as instruções de `docs/ORCHESTRATOR.md`. Ele age como a rainha da colmeia: não põe a mão no código, só planeja e distribui por castas — **Batedor** (Haiku, mapeia o repo), **Operária** (Sonnet, implementa), **Verificador** (Haiku, tsc/build/testes), **Revisor** (Opus, lê o diff) — escolhendo sempre o modelo mais barato que resolve e lendo só o `RESUMO:` de cada um. Os workers aparecem ao lado dele no canvas, ligados por uma linha.

## Configuração
- Presets: `~/.config/colmeia/presets.json`
- Workspaces: `~/.config/colmeia/workspaces/*.json`
- Pasta padrão dos projetos: `~/ai-projects`
- Socket da API: `$XDG_RUNTIME_DIR/colmeia.sock` (Windows: named pipe `\\.\pipe\colmeia-<usuário>`)

No Windows (inclusive `C:\Users\<você>\.config\colmeia`), os caminhos são os mesmos, a partir da pasta do usuário.

## Variantes (forks) do Colmeia
Cada instalação tem uma **instância**, que é o `"name"` do `package.json` (padrão `colmeia`). Dela saem a pasta de config (`~/.config/<name>`), o socket/pipe do daemon, a pasta de dados (`~/.local/share/<name>`), o perfil do Electron e a trava de "um app aberto por vez".

Para criar uma variante que rode **ao lado** do Colmeia original, sem misturar workspaces, agentes e cards, mude no `package.json`:
```json
"name": "colmeia-minha-variante",
"build": { "appId": "dev.colmeia.minha-variante", "productName": "Colmeia Minha Variante" }
```
Se o `name` ficar igual, as duas cópias são o **mesmo app**: dividem o daemon e os dados. Para testar sem editar o arquivo, também dá para usar a variável `COLMEIA_INSTANCE=<nome>`. Um app aberto de dentro de um card (por exemplo, uma IA rodando `npm run dev`) ignora as variáveis herdadas do card.

Exemplo de preset novo (os presets são lidos quando o app abre):
```json
{ "id": "claude-sonnet", "label": "Sonnet", "command": "claude --model sonnet", "color": "#9b7bf0", "keepShell": true }
```
- `command`: roda num shell de login. Vazio abre um shell puro. `{docs}` é trocado pela pasta `docs/` do app.
- `keepShell`: quando o comando termina, o card continua aberto num shell.

## Agentes e economia de token

Regras dos workers em [`docs/WORKER.md`](docs/WORKER.md); referência do CLI, notas, arquitetura, protocolo de economia e playbooks em [`docs/agents/`](docs/agents/). O Gerente usa `colmeia ask --result` / `colmeia result` para ler só o `RESUMO:` dos workers.

## Notas
- Os terminais usam a fonte **FiraCode Nerd Font Mono** (alias `CanvasTerm` em `src/styles.css`). O card ativo/selecionado usa o renderer WebGL do xterm (com `customGlyphs` para blocos e linhas conectarem); os demais e o fallback usam o renderer DOM. O WebGL aplica uma correção de runtime (`src/xtermWebglFix.ts`) para o atlas usar a fonte certa e a célula fracionária ficar igual à do DOM; se a API interna do addon mudar, o card cai no DOM. Para desligar o WebGL, rode `localStorage.setItem('colmeia.webgl','0')` no DevTools (Ctrl+Shift+I) e recarregue.
- Se `colmeia` não for encontrado fora do app, adicione `export PATH="$HOME/.local/bin:$PATH"` ao `~/.zshrc`. Dentro dos cards ele já está no PATH.
