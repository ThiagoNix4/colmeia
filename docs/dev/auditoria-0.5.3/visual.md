# Auditoria visual — Colmeia 0.5.3 (branch `melhorias-0.5.3`)

- **Data:** 18/12/2026
- **Papel:** auditor (somente leitura). Nenhum arquivo de código foi alterado, nada foi executado (nem app, nem daemon) e nenhum commit foi feito.
- **Método:** leitura estática de `src/styles.css`, `src/App.tsx`, `src/components/*`, `src/nodes/*`, `src/edges/*`, `src/store.ts`, `index.html`, `assets/icon.svg` e das opções de janela em `electron/main.ts`; conferência de contraste por cálculo de luminância relativa (WCAG 2.x); conferência das regras padrão do `@xyflow/react` em `node_modules/@xyflow/react/dist/style.css`.
- **Checklist usado:** skills `frontend-design` (identidade, tipografia, escrita, restrição), `acabamento-visual` (pixels, ícones/marcas, ritmo, estados, contraste, movimento) e `theme-factory` (paleta coerente, contraste, pareamento de fontes).
- **Verificação executada:** `npm run -s typecheck` → saiu **0** (sem erros). `git status --short` → limpo antes desta auditoria.
- **Limitação:** sem rodar o app não foi possível tirar prints em 100%/150% nem medir zoom fracionário real; os pontos que dependem de DPI/zoom estão marcados com "(verificar em 150%)".

---

## 1. Veredito rápido

| Dimensão | Situação | Nota curta |
|---|---|---|
| Tokens (cor, raio, sombra, tipo, espaço) | **Ruim** | Existem 22 variáveis em `:root`, mas 74 hex, 18 valores de raio, 14 tamanhos de fonte e 43 `box-shadow` estão soltos no CSS; blocos finais sobrescrevem regras antigas. |
| Contraste (WCAG AA) | **Misto** | Texto principal e muted passam (5,2–13,9:1). Placeholders, `ap-model-id`, card hibernado, ponto hibernado e placeholder de chip falham. |
| Ícones e marcas | **Ruim** | Marcas de Claude/opencode/codex são aproximações com 4 pesos de traço diferentes e escala fracionária; Lucide com 6 tamanhos e 4 espessuras; Logo com traço subpixel em 20 px e cor fixa. |
| Estados (hover, foco, ativo, desabilitado, carregando, vazio, erro) | **Misto** | Cobertura boa em menus e chat, mas há dois sistemas de foco, anel cortado por `overflow`, botões desabilitados sem motivo, swatches sem hover e carregamento da nota inexistente. |
| Movimento | **Misto** | O bloco `prefers-reduced-motion` cobre animações CSS, mas não as câmeras animadas do React Flow (300–350 ms). Há saltos de layout no cabeçalho do card. |
| Linhas 1 px / alinhamento | **Ruim** | Cabeçalho de card com 34 px − borda de 1 px = 33 px (centro em meio pixel), portas de link com 1 px de folga, bordas de card sob `transform: scale`, ícone `.icon` 26×24. |
| Linguagem (pt-BR simples) | **Ruim** | "daemon", "workspace" (misturado com "espaço de trabalho"), "pipe → control", "WebGL", "shell puro", "token", "vault", "CLI", "canvas", "card". |
| Identidade "colmeia" | **Promissora, mas genérica** | O link de pólen com alvéolos e a abelha são ótimos; o resto (fundo de bolinhas, cards iguais, Inter padrão, Lucide) não parece favo/mel. Base azul-acinzentada fria briga com o âmbar. |

---

## 2. Cores, espaçamentos, raios, sombras e fontes (tokens)

### 2.1 O que existe hoje em `:root` (`src/styles.css:1-27`)

`--bg`, `--panel`, `--panel-2`, `--panel-3`, `--border`, `--border-hi`, `--text`, `--muted`, `--gold`, `--danger`, `--ok`, `--warn`, `--radius: 8px`, `--gold-soft`, `--shadow-sm/md/lg`, `--t-fast`, `--t-med`, `--ring`, `--ease`.
Só isso. **Não há** tokens de: tipografia (tamanhos, pesos, alturas), espaçamento, raios auxiliares, cores de texto secundárias, cores de estado ("acordando"), superfícies (card, terminal, código), cor sobre dourado/perigo, durações intermediárias.

### 2.2 Cores quase iguais e hex soltos

| Onde | Valor | Problema |
|---|---|---|
| `styles.css:9` | `--muted: #8b93a7` | Token. |
| `styles.css:228`, `380`, `892` | `#9aa2b6` | Cinza "quase muted" para `card-id`, dica do vazio e `chat-row-cwd`; 3 usos fora do token. |
| `styles.css:834`, `893`, `898`, `926`, `990`, `1006` | `#a0a8bb` | Outro cinza "quase muted" para `chat-hint`, `chat-divider`, `confirm-box p`, `boot-error p`, `fatal-card p`; sobrescreve `var(--muted)` (ex.: `.chat-row-sub` é `--muted` na linha 693 e vira `#a0a8bb` na 893). |
| `styles.css:356`, `380` (`color-mix` de `#fff3d6`), `765` (`#82c4ff`), `862`, `1129`... | vários | Cores semânticas de link/código/realce sem token. |
| `styles.css:225-226`, `889`, `891` | `#8fb8e6`, `#6b9fd6` | Azul de "acordando" repetido 4× sem token (e fora da paleta âmbar). |
| `styles.css:698` | `#5c6370` | Ponto de hibernado sem token; igual a `brightBlack` do xterm. |
| `styles.css:186`, `267`, `768` | `#12151c`, `#0c0e13` | Fundo de card/terminal/código solto; repetido em `TerminalNode.tsx:114,117` (`THEME.background`). |
| `styles.css:59`, `60`, `111-112`, `254`, `404`, `653`, `862`, `894`, `1074` | `#1a1405` (texto sobre dourado) | Mesmo "tinta" repetido ~10× sem token; `#1a0a0c` (sobre vermelho) em 75, 234, 1152. |
| `styles.css:323` | `#ffd68a` | Hover de link inline fora da paleta (parecido com `--gold` clareado). |
| `styles.css:355` | `#e8b04a14` | Seleção do canvas com hex de 8 dígitos em vez de `color-mix(... )` do token `--gold`. |
| TSX | `ProviderIcon.tsx:7-13`, `TerminalNode.tsx:38-45, 113-135`, `Logo.tsx:7-9`, `App.tsx:69, 148, 149`, `AgentsMenu.tsx:22`, `ChatSidebar.tsx:62`, `TerminalNode.tsx:692` | Paleta duplicada em componentes (inclusive `#8b93a7` = `--muted` e `#e8b04a` = `--gold`). O xterm exige `#RRGGBB`, mas os demais poderiam ler de tokens ou de um único módulo `theme.ts`. `AgentsMenu.COLORS` repete cores do xterm sem relação explícita. |
| `electron/main.ts:54, 64` | `#0f1115`, `#161a22`, `#8b93a7` | Precisam ser iguais a `--bg`, `--panel` e `--muted`; hoje estão duplicados no processo principal sem teste de sincronia. |

### 2.3 Escalas que não são escalas

- **Tipografia:** 14 tamanhos distintos em `styles.css`: `9, 10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14, 14.5, 16, 20, 22` px (`font-size` aparece ~108×). Valores como `10.5px` (13×), `11.5px` (13×), `12.5px` (6×), `13.5px` (5×), `14.5px` (2×) existem só para ajustes finos e criam degraus invisíveis. Pesos: `600`, `650`, `700` misturados (`font-weight: 650` em 378, 671, 730, 989, 1091).
- **Raios:** 18 valores diferentes: `999px (16×), 50% (14×), var(--radius) (14×), 6px (14×), 10px (13×), 12px (11×), 16px (4×), 14px (3×), 3px (3×), 2px (3×), 8px (2×), 5px (2×), 9px, 7px, 4px, 20px, 26px, 18px`. O token `--radius` só é usado em 14 dos ~110 raios.
- **Sombras:** 43 declarações de `box-shadow`; só 10 usam `--shadow-*`/`--ring`. `0 18px 48px #000a` aparece 2× literal (149, 360) e 1× dentro de `.usage-pop` (554) além de `--shadow-lg`; `.card:hover` (192) e `.card.selected` (195) criam sombras próprias; `.link-banner` (368) usa `0 10px 30px #0009`.
- **Durações:** `.12s`, `.15s`, `.16s`, `.18s`, `.2s`, `.22s`, `.25s`, `.26s`, `.3s`, `.4s` convivem com `--t-fast: .15s` e `--t-med: .22s`; as transições de botão (linha 53) usam `.12s` literal, não os tokens.
- **Espaçamento:** fora da escala 4/8/12/16/24/32: `gap: 7px` (100, 124, 198, 242, 499, 671), `gap: 5px` (212, 539, 1123), `gap: 9px` (869, 1022), `gap: 10px` (392, 670, 1118), `gap: 18px`; `padding: 5px 10px` (53), `0 9px` (124, 253), `4px 6px`, `5px 8px`, `7px 8px`; alturas de controle: 22, 24, 26, 28, 30, 32, 34, 36, 38, 40, 42 px sem relação clara (botões da toolbar 30, `.chat-new` 32, `.broadcast select` 32, `.send-btn` 32/34, `.close-confirm` 22→24 em duas regras).
- **Fonte principal não é empacotada:** `styles.css:23` pede `Inter` primeiro, mas não há `@font-face`, arquivo em `assets/` (só `icon.png` e `icon.svg`) nem dependência no `package.json`. Resultado: no Windows cai em `Segoe UI Variable Text/Segoe UI`; no Linux em `Cantarell/system-ui`; em máquinas com Inter instalado muda de novo. O layout e as larguras de título/abas variam por máquina.

### 2.4 Blocos legados que se sobrescrevem

O CSS cresceu por lotes e tem seções que redefinem as mesmas classes mais abaixo:

- `/* Polimento visual */` (668), `/* polimento geral */` (836), `/* Modo Chat: crítica ... */` (887), `/* lote3-ui */` (1021), `/* lote3-term */` (1109). Exemplos de conflito real:
  - `.close-confirm` definido em 232-236 (`height: 22px`, `font-weight: 600`, `padding: 0 9px`) e redefinido em 1149-1155 (`height: 24px`, `font-weight: 700`, `padding: 0 9px 0 7px`, animações). Só o segundo vale no card.
  - `.edge-menu button` definido em 363-364 e de novo em 1022-1025; `.card-menu button` em 869-874.
  - `.card-id` nasce em 228 (`color: #9aa2b6`) e ganha `opacity: 0` em 1111; `.chat-hint` em 834 e `.chat-row-sub` em 893 são reescritos por um seletor agrupado.
  - `.chat-side-title` (661) não é usado por nenhum componente (regra morta).
- Esse empilhamento é a causa raiz de metade dos "valores quase iguais": cada correção nova criou um override em vez de ajustar o token. Antes de qualquer polimento visual, vale consolidar em um bloco único por componente.

### 2.5 Proposta de tokens (mínima)

```css
:root {
  /* superfícies */
  --bg: #0f1115; --panel: #161a22; --panel-2: #1c212b; --panel-3: #222836;
  --surface-card: #12151c; --surface-code: #0c0e13;
  --border: #272d3a; --border-hi: #3a4252;
  /* texto */
  --text: #d8dee9; --text-secondary: #a0a8bb; --muted: #8b93a7;
  /* acentos e estados */
  --gold: #e8b04a; --gold-strong: #ffd68a; --on-gold: #1a1405;
  --danger: #e06c75; --on-danger: #1a0a0c;
  --ok: #98c379; --warn: #e5a13a; --info: #8fb8e6; --off: #6b7280;
  /* raios */
  --r-xs: 4px; --r-sm: 6px; --r-md: 8px; --r-lg: 12px; --r-xl: 16px; --r-pill: 999px;
  /* sombras */
  --shadow-sm: ...; --shadow-md: ...; --shadow-pop: 0 18px 48px #000a, 0 0 0 1px #0004;
  /* tipografia */
  --fs-xs: 10px; --fs-sm: 11px; --fs-md: 12px; --fs-base: 13px; --fs-lg: 14px; --fs-xl: 16px; --fs-2xl: 20px;
  /* movimento */
  --t-fast: .12s; --t-med: .16s; --t-slow: .24s;
}
```

Substituir `#9aa2b6`/`#a0a8bb` por `--text-secondary` (ou `--muted`), `#8fb8e6`/`#6b9fd6` por `--info`, `#1a1405` por `--on-gold`, `#1a0a0c` por `--on-danger`; adicionar teste simples de sincronia entre `electron/main.ts` e `:root` (ou documentar).

---

## 3. Ícones e marcas

### 3.1 `ProviderIcon.tsx` (marcas de IA)

- `src/components/ProviderIcon.tsx:24-62`: as marcas **não são os símbolos oficiais** e o próprio comentário admite isso para Claude ("estouro radial original, não é o logotipo oficial"). Hoje:
  - Claude = 8 raios com `strokeWidth 2.3` (linha 26);
  - opencode = retângulo arredondado com `>_` / `strokeWidth 1.8` (38-42) — um terminal genérico, não a marca do opencode;
  - codex = duas chaves `{ }` com `strokeWidth 1.9` (44-48) — símbolo genérico de "código";
  - gemini = estrela de 4 pontas **preenchida** (50-55), sem traço, destoando das outras;
  - shell = `>_` com `strokeWidth 2` (56-61), muito parecido com o desenho do opencode (risco de confundir os dois à primeira vista, ainda mais com cores próximas: opencode `#61afef` azul, codex `#56b6c2` ciano).
- `ProviderIcon.tsx:75`: `const glyph = px <= 14 ? 10 : px <= 16 ? 12 : px <= 20 ? 14 : px <= 26 ? 16 : 20`. O `viewBox` é 24. Em tamanho 16 o desenho é renderizado a 12 px (escala 0,5 exata, ok), mas em 20 → 14 px = 0,583× (traço 1,8 vira 1,05 px), em 14 → 10 px = 0,417×, em 36 (avatar) → 20 px = 0,833×. Escalas não inteiras + `strokeWidth` fracionário produzem traços borrados/desiguais em 100% e pioram em 125%/150%. O comentário das linhas 66-67 diz que "a escala usual é 14/16/20", mas os usos reais vão de 13 a 36 px (`TerminalNode:720` 16, `AgentPicker:269` 20, `ChatView:822` 34, `ChatView:691` → `AgentAvatar:20` 36, `UsageMeter:87,122` 16, `AgentsMenu:302` 20).
- `ProviderIcon.tsx:7-13, 79`: cores hex fixas e `color-mix(in srgb, ${color} 16%, transparent)` inline. `shell` `#8b93a7` é exatamente `--muted`; o fundo a 16% deixa o tile quase cinza e o traço fino perde força (em tamanho 16/20 o traço cai para ~0,9–1,05 px efetivos).
- `AgentAvatar.tsx:19-20` + `styles.css:703`: avatar redondo de 30/36 px com `ProviderIcon` do mesmo tamanho; como o miolo do tile é um círculo colorido a 16% e o glifo ocupa só 20 px no centro de 36, o avatar parece "anel com símbolo pequeno", diferente do avatar de abelha (`Logo` 0,62×) que preenche melhor.
- `ChatView.tsx:821-823` + `styles.css:1045`: o estado vazio do provedor usa `ProviderIcon 34` dentro de um quadrado de 64 px `chat-empty-icon` cujo fundo foi zerado (`.chat-empty-provider { background: transparent; padding: 0; overflow: hidden }`), sobrando um tile de 34 px com borda reta dentro de um container de 64 px com cantos 20 px — desalinhado e sem propósito.

**Correção:** usar SVG oficial (quando a licença permitir) ou um conjunto neutro próprio com todos os glifos no mesmo esquema (mesmo `viewBox`, traço 1,75–2, `linecap/linejoin` iguais, mesmos pesos ópticos), desenhar em tamanhos exatos na grade 16/20/24 (não escalar 24→14), e definir cores de marca em um único mapa `theme.ts`. Para o opencode/codex, desenhar marcas distintas que não pareçam "terminal" nem "chaves".

### 3.2 Logo e ícone do app

- `Logo.tsx:3-10`: usa `fill="#e8b04a"`/`stroke="#e8b04a"` fixos, então `.logo { color: var(--gold) }` (`styles.css:102`) não tem efeito sobre o desenho; trocar o tema não muda a logo.
- `Logo.tsx:4`: `stroke={8}` em `viewBox="36 36 184 184"`. Em `size={20}` (toolbar, `Toolbar.tsx:357`), o traço vira **0,87 px** (borrado); em `size={18}` (padrão) 0,78 px; em `size={46}` (vazio) 2,0 px. O mesmo componente é usado em 18 (padrão), 19 (avatar de 30 px em `AgentAvatar.tsx:14`) e 46, então a nitidez muda conforme o lugar. Em tamanhos pequenos, usar uma variante preenchida (sem `stroke`) ou um traço calibrado para ≥1 px efetivo.
- `assets/icon.svg:2-5` usa as mesmas três células, porém com `fill-opacity="0.35"` nas duas de baixo e fundo `rx="56"`; `Logo.tsx:7-8` usa `fillOpacity="0.55"` e sem fundo. É a mesma marca com acabamento diferente entre ícone do sistema e app.
- O favo de três células funciona bem como ideia; o problema é só execução/nitidez e cor presa.

### 3.3 Conjunto Lucide e símbolos diversos

- Tamanhos usados em TSX: **12, 13, 14, 15, 16, 17, 26** (e `Logo` 18–46). Exemplos: 12/13 em chevrons, checks e ícones de busca; 14/15/16/17 misturados em botões da mesma família (`TerminalNode:742-776`: 14, 13, 14; `ChatView:748` 15, `762` 17, `768` 14; `ShortcutsPanel:98` 15; `Toasts:22` 15).
- Espessuras (`strokeWidth`): padrão Lucide 2; `AgentAvatar.tsx:29` 1,9; `ChatView.tsx:143` 1,6; `Toasts.tsx:22` 2,2; `ProviderIcon` 1,8/1,9/2/2,3. O ícone de vazio do chat fica visivelmente mais fino que o de toast.
- Ícone do card de nota vs terminal: `NoteNode.tsx:312-314` usa `StickyNote size={13}` dentro de `.note-tool` 20×20 com fundo dourado 18%; `TerminalNode.tsx:719-721` usa `ProviderIcon 16` sem caixa. Os dois cabeçalhos têm pesos e alinhamentos diferentes.
- Controles do React Flow: `styles.css:352-354` pinta os botões, mas o ícone interno vem do CSS do xyflow com `max-width: 12px` (fora da escala 14/16/20 do app) e o último botão mantém `border-bottom` dentro de um container que já tem borda (linha dupla de 1 px no rodapé do controle).
- Símbolos de texto: não há emoji no código (bom). Há setas `→` em `App.tsx:198` e `↑ ↓` em `ShortcutsPanel.tsx:51` (aceitáveis em `<kbd>`), e `·` como separador em várias strings (`Toolbar`/`ChatView`/`AgentsMenu`) — o `frontend-design` cita "A · B · C" como tique de UI gerada; aqui é usado com moderação, mas "Gerente · Claude Code" e "título · status" repetem o padrão.
- `select` customizado: seta em data-URI `styles.css:845` com cor `%238b93a7` fixa; se `--muted` mudar, a seta fica dessincronizada.

---

## 4. Estados (hover, foco, ativo, desabilitado, carregando, vazio, erro)

### 4.1 Inventário resumido

| Elemento | Hover | Foco teclado | Ativo | Desabilitado | Carregando | Vazio | Erro |
|---|---|---|---|---|---|---|---|
| Botões base (`button`) | ok (55) | anel global (32) | `translateY(.5px)` (56) | `opacity .45`, sem motivo | raro | — | — |
| Botões toolbar (`tool-btn`, `icon-btn`, pills) | ok (109) | global | `scale(.97)` **anulado** por especificidade (840 vs 56) | — | — | — | — |
| Botão primário | ok (60/113) | global | idem | idem | sem spinner | — | — |
| `button.icon` (26×24) | ok (68) | global; **cortado** dentro de cards/controles | global | idem | `spin` em alguns | — | — |
| Swatches de cor (456-458) | **nenhum** (fundo inline vence `button:hover`) | anel global pequeno | — | — | — | — | — |
| Ações do agente (443-444) | só no hover da linha | aparece com `:focus-within` | — | — | — | — | — |
| Modelos do picker (515-528) | highlight via `onMouseEnter` | foco global; anel **cortado** por `overflow-y: auto` (506-508) | — | `opacity: 1` (524) **parece habilitado** durante "abrindo…" | skeleton bom (540-544) | "Nenhum modelo encontrado" bom | erro do IPC em vermelho (328) |
| Provedores (223-350) | botões ok | global | — | durante teste só o botão testado | "Carregando…" | "Sem modelos" sem ação | erros ok; `pv-pop` sem scrollbar estilizada |
| Nota (`NoteNode`) | botões ok | textarea com inset (333) | — | — | **não há**: textarea fica em branco até `read` (352) | placeholder ok | conflito em texto corrido "conflito — recarregar / sobrescrever" (323-332) |
| Card terminal | `card:hover` (192) | `:focus-visible` global em botões | — | lua "não hibernar" só muda cor (231) e não tem `aria-pressed` (745) | status "iniciando/reconectando" ok | — | banner de conexão/chave ok |
| Campo de busca da conversa/terminal | — | dois estilos diferentes (928 vs 1053/1065 + 1137) | — | botões `disabled` ok | contador `0/0` | "0/0" sem mensagem "nenhum resultado" | — |
| Broadcast (391-409) | ok | `:focus` + `:focus-visible` (400-401) | — | botão enviar `disabled` sem motivo no title (BroadcastBar:65) | sem estado de envio | flash "nenhum card disponível" ok | toast ok |
| Menus (CardMenu/EdgeMenu/NoteMenu) | ok | global + `.edge-menu button:focus-visible` (1015) | — | itens de modelo desabilitados com motivo no `title` (bom) | "Carregando modelos…" ok | "Nenhum modelo listado…" ok | "Não consegui carregar os modelos." ok |
| Popovers da toolbar (workspace/config/provedores/uso) | ok | global | — | Excluir workspace desabilitado sem explicação (Toolbar:206) | — | — | toast |

### 4.2 Problemas de estado (detalhado)

1. **Dois sistemas de foco.** Fora do chat o foco é `box-shadow: var(--ring)` (dourado 55%, 2 px, sem offset) em `:focus-visible { outline: none; box-shadow: var(--ring) }` (`styles.css:31-32`). Dentro de `.chat` e `.confirm-box` vira `outline: 2px solid var(--gold); outline-offset: 2px; box-shadow: none` (`928`). O usuário vê um anel "encostado" na toolbar e um anel "afastado" no chat; nos campos do chat que também têm `border-color: gold` no `:focus` (`.chat-filter:focus` 896, `.chat-find-input:focus` 1065, `.chat-terminal-input:1053`, `.chat-model`) aparece **borda dourada + outline dourado = foco duplo**.
2. **Anéis cortados.** `overflow: hidden` em `.card` (186) e `.react-flow__controls` (352), e `overflow-y: auto` em `.ap-models-list` (506-508), `.ws-list` (161), `.agent-list` (432) recortam o `box-shadow` externo de 2 px de botões focados junto às bordas.
3. **Exceções que apagam o foco sem substituto forte.** `.ap-search input:focus-visible { box-shadow: none }` (`505`) e `.chat-composer textarea:focus-visible { box-shadow: none }` (`824`) dependem só da borda de 1 px mudando de cor no container (`:focus-within` 503/818). Em `.ap-search` não há nem anel no container, só `border-color: var(--gold)`.
4. **Botões desabilitados sem motivo.** `button:disabled { opacity: .45; cursor: default }` (57) é bom visualmente, mas:
   - `BroadcastBar.tsx:65`: `title="Enviar (Enter)"` mesmo desabilitado (o motivo seria "sem alvo" ou "escreva uma mensagem");
   - `ChatView.tsx:1031`: botão de enviar desabilitado sem `title` explicando (falta texto / agente dormindo / aguardando resposta);
   - `Toolbar.tsx:206`: "Excluir" workspace desabilitado quando há só um, sem `title`;
   - `AgentPicker.tsx:219, 524`: enquanto `opening !== null`, todos os modelos ficam `disabled` mas `.ap-model:disabled { opacity: 1; cursor: default }` — os outros itens continuam com aparência normal, só o escolhido mostra "abrindo…";
   - `ProvidersPanel.tsx:287, 322`: "Aplicar" e "Remover" não mostram estado ocupado (clique duplo possível, sem feedback).
5. **Swatches de cor sem hover/estado claro.** `styles.css:456-458`: `button:hover` (55) é vencido pelo `style={{ background: c }}` inline; o selecionado só troca a borda de 2 px para `--text` (sem marca de check nem anel), e o `input[type=color]` ao lado (458, 22×26) não parece um seletor de cor e tem altura diferente dos swatches (18×18).
6. **Ações escondidas em toque.** `.agent-actions { opacity: 0 }` (443-444) e `.chat-row-wrap .chat-row-more { opacity: 0 }` (687-690) só aparecem com hover/focus; em tela sensível ao toque ou para quem não usa mouse, editar/excluir agente fica invisível até tocar (e o toque abre o agente em vez de mostrar as ações). O mesmo vale para `.card-id` (1111-1114) e para as portas de link (`.port` `opacity: 0`, 275, aparecem só com hover do card ou foco). Sugestão: em `@media (hover: none)` deixar visíveis, ou oferecer menu "⋯" sempre visível.
7. **Estado selecionado ambíguo na lua "não hibernar".** `TerminalNode.tsx:745-751` + `styles.css:231`: só a cor do ícone muda para dourado; não há preenchimento, nem `aria-pressed`, nem mudança de rótulo visual.
8. **Carregando da nota inexistente.** `NoteNode.tsx:86-102` lê o `.md` de forma assíncrona, mas `textarea` (352-358) já aparece vazia com placeholder — o usuário pode começar a digitar antes do `read` chegar e o `setText(r.body)` sobrescreve o que ele digitou (além do susto visual). Mostrar "Carregando nota…" ou um `readOnly` até carregar.
9. **Erro de conversa com cara de vazio.** `ChatView.tsx:868-871`: `error` do transcript é passado como `text` do `<Empty>`, em cinza `--muted`, sem ícone nem botão "Tentar de novo" — parece só "não há conversa". Erro deveria ter cor/ícone e ação.
10. **Conflito de nota pouco explicado.** `NoteNode.tsx:323-332` mostra "conflito — recarregar / sobrescrever": para usuário não técnico, não fica claro qual versão será perdida; os dois links têm o mesmo peso e ficam colados no título.

---

## 5. Contraste (WCAG AA)

Cálculos com luminância relativa sRGB. AA texto normal = 4,5:1; texto grande/ícone de interface = 3:1.

| Elemento | Cores (frente × fundo) | Razão | Situação |
|---|---|---|---|
| Texto principal | `#d8dee9` × `#161a22` | 12,9:1 | ok |
| `--muted` em painel | `#8b93a7` × `#161a22` | 5,67:1 | ok |
| `--muted` em `panel-3` (hover) | `#8b93a7` × `#222836` | 4,79:1 | ok (limite) |
| `--gold` sobre painel | `#e8b04a` × `#161a22` | 8,91:1 | ok |
| Texto escuro sobre dourado | `#1a1405` × `#e8b04a` | 9,37:1 | ok |
| Texto `#1a0a0c` sobre perigo | × `#e06c75` | 6,01:1 | ok |
| `--danger`, `--ok`, `--warn` sobre painel | — | 5,45 / 8,65 / 7,88 | ok |
| Azul "acordando" | `#8fb8e6` × `#161a22` | 8,44:1 | ok |
| **Placeholder da nota** | `#8b93a7` a 70% sobre `#12151c` (`styles.css:334`) | **~3,55:1** | **falha AA** (texto 13,5 px) |
| **Placeholder do composer** | `#8b93a7` a 75% sobre `#161a22` (`825`) | **~3,78:1** | **falha** |
| **Placeholder da busca do terminal** | `#8b93a7` a 75% sobre `#0f1115` (`1139`) | **~3,98:1** | **falha** |
| **`ap-model-id`** | `#8b93a7` a 80% sobre `#161a22` (`533`, 11 px mono) | **~4,11:1** | **falha** |
| **Card hibernado (texto secundário)** | card inteiro `opacity: .6` (`227`): `--muted` efetivo ~`#585f6b` sobre canvas | **~2,95:1** | **falha** (status, cwd, RAM ficam ilegíveis) |
| **Ponto "dormindo" do chat** | `#5c6370` × `#161a22`/`#1c212b` (`698`) | **2,88 / 2,67:1** | **falha 1.4.11** (componente de UI < 3:1) |
| **Placeholder de medidor** | `opacity: .55` (`963`) | **~2,63:1** | baixo (é carregando, mas ainda é texto) |

- Observação: `opacity` no pai (`.card.hibernated`) reduz **tudo**, inclusive os botões do cabeçalho; melhor escurecer só o corpo/terminal (ex.: `filter: saturate(.6)` no `.term-host` + `background` mais escuro) e manter cabeçalho/status com contraste cheio.
- Placeholder deve usar `--text-secondary` (`#a0a8bb`, 7,3:1) sem opacidade, ou no mínimo `--muted` a 100% (5,7:1).
- **Cor como único indicador:** no rail do `AgentPicker` (`styles.css:479-486`, `AgentPicker.tsx:270`) o status do provedor é só um ponto colorido (verde/amarelo/vermelho/cinza) com `title`; para daltonismo não há forma/ícone diferente. Adicionar um símbolo (✓, !, ?, –) ou padrão no ponto. Nos cards o status tem texto ao lado (bom).
- O tile do provedor `shell` (`#8b93a7` a 16%) fica com contraste de fundo muito baixo; o glifo cinza sobre painel ainda passa (>5:1), mas o contorno do tile desaparece.

---

## 6. Linguagem: inglês e termos técnicos para usuário não técnico

O produto fala pt-BR na maior parte, mas mistura termos de infraestrutura e alterna tradução. Para o Thiago (fala pt-BR, não técnico), isto pesa tanto quanto o visual:

| Termo atual | Onde | Por que atrapalha | Sugestão |
|---|---|---|---|
| "daemon" | `App.tsx:951, 956`; `TerminalNode.tsx:803, 808`; `ErrorBoundary.tsx:33`; `Toolbar.tsx:282` | Usuário não sabe o que é daemon; parece erro de sistema | "serviço do Colmeia", "motor do Colmeia" ou "segundo plano" ("Reconectando ao serviço…", "Sem conexão com o serviço do Colmeia") |
| "workspace" × "espaço de trabalho" | `Toolbar.tsx:201` ("Novo workspace") convive com `159` ("Espaço de trabalho") e `98` ("Trocar de espaço de trabalho?") | Duas palavras para a mesma coisa | Padronizar "espaço de trabalho" em todo o app (inclusive "Novo espaço de trabalho", "nome do espaço de trabalho") |
| "pipe → control" / "control → pipe" | `App.tsx:198` | Termo interno de implementação, sem explicação do efeito | "Modo: enviar resumo / enviar conversa completa" ou "Resumir o que o agente fizer" |
| "RESUMO" no link | `SmartEdge.tsx:77` (9 px) | Rótulo minúsculo e em maiúsculas que só aparece com zoom perto de 1 | Texto maior (≥11 px) com fundo/pílula legível, ou tooltip no hover do link |
| "WebGL" | `Toolbar.tsx:314, 317` ("Aceleração de vídeo do terminal (WebGL)") | Ninguém fora de tecnologia sabe o que é | "Aceleração gráfica do terminal (deixe ligado; desligue se aparecer falhas)" |
| "shell puro" / "manter shell ao sair" | `Toolbar.tsx:368`; `AgentsMenu.tsx:82, 94, 101, 431` | "shell" não é pt-BR | "Terminal comum" / "manter o terminal aberto ao sair" |
| "token" | `AgentsMenu.tsx:412` ("Regras do Colmeia (economia de token)") | Jargão de IA | "Regras do Colmeia (economiza créditos)" |
| "vault" | `Toolbar.tsx:372`; `NoteNode.tsx:356` | "vault" é termo do Obsidian | "pasta de notas" / "suas notas" |
| "CLI colmeia" | `TerminalNode.tsx:738` (`title="ID para a CLI colmeia"`) | "CLI" e ID técnico | "Código deste card (para comandos avançados)" |
| "canvas" / "card(s)" | `Toolbar.tsx:332`; `App.tsx:1009`; `BroadcastBar.tsx:36, 52`; `ConfirmHost.tsx:56`; `ChatSidebar`/`ChatView` etc. | Anglicismos repetidos; "canvas" é termo de design | "quadro" e "cartão/cartões" (se quiser manter "card", padronizar em todo o app e explicar no primeiro uso) |
| "Ferramenta: Bash" no chip | `ChatView.tsx:73` | `toolLabel` traduz o título do chip, mas o detalhe aberto volta ao nome cru em inglês ("Bash") | "Ação: Rodando comando (Bash)" ou só o rótulo traduzido com o nome entre parênteses |
| "Aguardando…"/"acordando." | `store.ts:96` (`waking: 'acordando.'` com ponto) vs `TerminalNode.tsx:708` (`acordando…`) e `ChatView.tsx:925` (`acordando…`) | Pontuação/estado inconsistente | Padronizar `acordando…` |
| "modelo" em "sem modelo" / "Modelos do Gerente" | `Toolbar.tsx:212`; `AgentsMenu.tsx:396` | ok isolado, mas "Modelos do Gerente" não explica que é política de gastos | "Modelos que o Gerente pode usar" + "Só grátis / Perguntar antes de pago / Acesso total" (esses já estão bons) |
| "e-mail"/inglês em `ap-model-hint` | `AgentPicker.tsx:227, 232` (dados do daemon) | textos "Free", "hint" | Se vierem do daemon, ok; na UI os rótulos já estão pt-BR ("Grátis", "abrindo…") |

- Também há mistura de caixa nas ações: "Novo agente" (sentence case), "Validar e salvar", "Verificar de novo", "Tentar de novo" (bons), convivendo com "Modelos" e "Aplicar" (ok) e títulos em CAIXA ALTA com tracking (`menu-title`, `agents-head`, `ap-group`, `chat-side-label`, `shortcuts-group h4`, `md-code-bar`, 13 ocorrências). O `frontend-design` lista "all caps em rótulo" como tique genérico; além disso o tracking varia entre `.06em`, `.07em`, `.08em`, `.09em` sem sistema.

---

## 7. Movimento

- **Base boa:** `styles.css:628-634` zera `animation-duration` e `transition-duration` de todos os elementos e desliga `spin`, dots, glow, `empty-logo`; `958-960` desliga toast; `1176-1180` desliga busca/close-confirm. `SmartEdge` esconde `.hive-bee` (via `display: none` em 633) e `.hive-pulse` (884) — funciona, embora dependa de um hack: o movimento real é SMIL `<animateMotion>` (`SmartEdge.tsx:83-93`), que não é afetado por `animation-duration`.
- **Faltam:**
  1. `reactFlow.setCenter(..., { duration: 300/350 })` e `fitBounds({ duration: 350 })` e `fitView` animado em `App.tsx:330-331, 449, 634-637` e `TerminalNode.tsx:561`. Quem pediu "reduzir movimento" continua vendo o quadro deslizar por 300–350 ms ao criar/focar cards. Ler `window.matchMedia('(prefers-reduced-motion: reduce)').matches` e passar `duration: 0`.
  2. `scrollIntoView({ block: 'center' })` em `ChatView.tsx:308` — hoje é instantâneo (ok), mas se alguém trocar para `smooth` precisa checar a preferência.
  3. Animações infinitas de status (`glow` em 216/697, `pulse` 217/222/226, `float` do logo 385) param com reduced-motion, mas em uso normal o `box-shadow` animado do `glow` repinta o ponto a cada frame; preferir `opacity`/`transform` (compositor) para não esquentar a GPU.
- **Transições percebidas como bruscas / saltos de layout:**
  1. **Cabeçalho do card:** o texto de status muda de largura ("parado" → "trabalhando" → "hibernado") e `CardMem` aparece/some (`TerminalNode.tsx:732-736`; `styles.css:212, 237`). Como título, cwd, status, RAM e botões dividem o mesmo flex, tudo à esquerda "pula" e o título trunca em pontos diferentes a cada mudança. Reservar largura mínima fixa para o bloco de status (ex.: `min-width: 84px`, `justify-content: flex-end`) e `min-width` para a RAM.
  2. **ID oculto ocupa espaço:** `.card-id` tem `opacity: 0` (1111) mas continua no fluxo flex com `max-width: 64px` (228). O cabeçalho desperdiça até 64 px mesmo sem hover, fazendo o título truncar antes do necessário. Use `position: absolute`/`width: 0` ou só renderize no hover.
  3. **Câmera ao criar card:** `reveal` (App 322-334) centraliza/fitBounds com duração; em janela pequena com zoom, o conteúdo "salta" depois do card aparecer.
  4. **Troca Canvas/Chat:** `.view-switch` anima o thumb em 260 ms (`645`) e o chat entra com fade 150 ms (`659`), enquanto o canvas some por `visibility: hidden` instantâneo (`656`) — a troca parece cortada de um lado só.
- **Dica:** padronizar hover em 120 ms `ease-out`, painéis/menus em 160 ms, e uma única assinatura de movimento (a abelha/pulso do link) — o resto discreto.

---

## 8. Linhas de 1 px, meio pixel e alinhamento

1. **Cabeçalho de card com centro em meio pixel.** `.card-header` tem `height: 34px` + `border-bottom: 1px` e `box-sizing: border-box` (28, 197-199) → caixa de conteúdo de 33 px; itens com `align-items: center` ficam em y = 16,5 px. Ícones/textos de 24 px começam em 4,5 px → anti-aliasing e texto "meio pixel" acima do ideal. Use altura par de conteúdo (ex.: `height: 35px` com borda = 34 conteúdo, ou `height: 36px` com 35 conteúdo ainda ímpar; melhor `content-box`/`min-height: 36px` com borda fora) e botões de 24/28 px.
2. **Toolbar:** `height: 44px` com `border-bottom: 1px` → 43 px de conteúdo (ímpar); itens de 30 px caem em 6,5 px. O `titleBarOverlay` tem `height: 43` (`electron/main.ts:64`), que combina com os 43 px de conteúdo, mas qualquer ajuste de 1 px na toolbar desalinha os botões nativos da janela.
3. **Bordas dentro de transform escala.** Os cards têm `border: 1px solid var(--border)` (186) e vivem dentro do viewport do React Flow, que aplica `transform: translate(...) scale(z)` com `minZoom 0.1`/`maxZoom 2` (`App.tsx:99-100`) e `fitView` gera zoom fracionário (ex.: 0,73). Nesse caso a borda de 1 px vira 0,73 px e "serrilha"/some; em Windows com 150% de escala (verificar em 150%) mesmo zoom 1 vira 1,5 px físicos. Para hairline nítido em HiDPI, usar `box-shadow: inset 0 0 0 1px var(--border)` (ou `outline`), que o Chromium desenha em pixel inteiro; e considerar snap de zoom para múltiplos simples no `onMoveEnd`.
4. **Portas de link 1 px fora do card.** `.port.react-flow__handle` tem 10×10 px (272-273) posicionadas em `-11px` (278-281). O CSS base do xyflow posiciona `top/left: 50%` e usa `translate(-50%,-50%)`; o override troca o transform para `translateX(-50%)`/`translateY(-50%)` e mantém `-11px`. Resultado: o círculo começa 11 px para fora e termina 1 px antes da borda do card — **fica um vão de 1 px** em todos os lados (além de, nas laterais, remover o deslocamento horizontal do `transform` original). Use `-10px` (metade do diâmetro) com o `translate` correto para o centro cair exatamente na borda.
5. **`button.icon` 26×24** (`styles.css:64-66`) não é quadrado (2 px de diferença); os mesmos botões aparecem como 24×24 no card (229), 30×30 na toolbar (115), 22×22 na busca (1145), 26×26 na busca da conversa (1067), 24×24 no "⋯" da sidebar (688), 30×30 no header do chat (713), 22×22 no toast (953). Padronizar em 24/28/32 quadrados.
6. **Pontos de 7 px** (`.status-dot`, 213) e 9 px (`.chat-dot`, 695; `.ap-dot`, 480) são ímpares e com borda/anel; usar 6/8 px para centralizar sem meio pixel.
7. **Ativo em subpixel:** `button:active:not(:disabled) { transform: translateY(.5px) }` (56) e `.tool-btn:active, .icon-btn:active { transform: scale(.97) }` (840). Além de o `translateY(.5px)` borrar o texto/borda durante o clique, a regra da linha 56 tem especificidade maior `(0,2,1)` que `.tool-btn:active` `(0,2,0)`, então o `scale(.97)` **nunca se aplica** aos `.tool-btn`/`.icon-btn` (código morto). Use `0` ou `1px` inteiro, e corrija a especificidade se quiser o scale.
8. **Thumb do Canvas/Chat 1 px largo demais.** Container `.view-switch`: `padding: 3px`, `gap: 2px`, `border: 1px`, `grid 1fr 1fr`, botões `min-width: 66px` (637-651). Cada coluna mede `(W − 10)/2`; o thumb mede `calc(50% − 4px) = W/2 − 4`, ou seja **1 px mais largo que a coluna**, e em `data-mode='chat'` (`translateX(calc(100% + 2px))`) encosta/estoura 1 px no padding direito. Ajustar para `calc(50% − 5px)` (ou usar `grid` no thumb) e conferir em 100% e 150%.
9. **Controle do React Flow:** borda externa de 1 px + `border-bottom` interno no último botão gera linha dupla no rodapé; `border-radius: 10px` fora do token `8px`; anel de foco cortado por `overflow: hidden` (352).
10. **Scrollbars:** só alguns painéis têm `scrollbar-width: thin; scrollbar-color` (ap-models-list 508, chat-side-list 675, chat-scroll 721, md-pre 772, menu-sub 1031, shortcuts-body 1092, composer 822, chat-chip 790). Ficam com barra padrão do Chromium (clara no tema escuro do Windows, dependendo do sistema): `.ws-list` (161), `.agent-list` (432), `.pv-pop` (576), `.pv-models` (593) — padronizar um mixin/regra global `*` ou classe `.scroll`.
11. **Alinhamento de botão em menus:** `.edge-menu button` põe `display: flex` mas o foco global (`box-shadow` 2 px) em itens com `border-radius: 6px` fica retangular em menus que têm padding 4 px (cabe, mas sem seguir o raio). Aplicar `box-shadow: inset 0 0 0 2px` ou outline com `border-radius` igual.

---

## 9. Identidade visual "colmeia" (ideias sem atrapalhar)

### 9.1 Diagnóstico

- O app hoje tem **duas temperaturas**: superfícies azul-acinzentadas frias (`#0f1115`, `#161a22`, `#1c212b`) e acento âmbar quente (`#e8b04a`). O resultado é "painel de dev com detalhe dourado", não "colmeia".
- O que já é específico e deve ser **preservado e refinado**: o link de pólen pontilhado com alvéolo nas pontas (`SmartEdge.tsx:73`, `styles.css:340-349`), a abelha hexágono viajando e o pulso quando um card manda texto; o logo de três células. Isso é a assinatura do produto.
- O que ainda é genérico: fundo de bolinhas (`BackgroundVariant.Dots`, gap 28, cor `#2b3140`, `App.tsx:148`), cartões iguais com raio 12 e borda cinza, Lucide padrão, Inter como fonte, rótulos em caixa alta com tracking, e o dourado usado em tudo (primário, seleção, foco, nota inteira, status "trabalhando", barra de uso, citação, retângulo de seleção, borda de bloco de código no hover). Quando o acento é usado em tudo, deixa de ser acento.

### 9.2 Proposta de sistema (baseada em `frontend-design` + `theme-factory`)

**Paleta (escura, quente, favo/mel/própolis) — 6 cores nomeadas:**

| Token | Hex | Papel |
|---|---|---|
| `--ink` | `#100e0b` | fundo do quadro (carvão quente, não azulado) |
| `--wax` | `#19150f` | painéis/toolbar (`--panel`) |
| `--wax-2` | `#221c13` | cartões, campos, superfícies elevadas |
| `--comb` | `#332a1d` | bordas/divisórias (uma só para borda e separador) |
| `--honey` | `#f0b443` | acento único: ações primárias e seleção |
| `--pollen` | `#ffe0a3` | realce de foco/brilho de link (uso raro) |
| `--leaf` | `#9cc47f` (ok) / `--clay` `#e07a6a` (perigo) / `--amber` `#e59a3c` (aviso) | estados, harmonizados ao quente |

Contraste calculado (WCAG): `#d9d2c4` sobre `#19150f` = **12,09:1**; muted `#a39a8a` sobre `#19150f` = **6,53:1** (sobre `--wax-2` `#221c13` = 6,07:1); `--honey` `#f0b443` sobre `#19150f` = **9,79:1**; texto `#1a1405` sobre `--honey` = **9,87:1**.

**Tipografia (2 famílias + mono):**
- Display/marca e títulos de estado vazio: uma serifada expressiva e quente (ex.: `Fraunces` ou `Bricolage Grotesque` — escolher **uma**), empacotada com `@font-face` local (WOFF2 em `assets/fonts/`), usada só em "Colmeia", títulos do estado vazio e "Algo deu errado".
- UI: `Inter` empacotada (ou trocar para `Plus Jakarta Sans`/`Segoe UI` como fallback oficial); uma escala só: 11/12/13/14/16/20.
- Mono: `Fira Code` (já usada no terminal via `CanvasTerm`) para IDs, caminhos e blocos de código.
- Evitar caixa alta com tracking em rótulos de menu; usar 12 px `font-weight: 600` em sentence case, com separador de grupo discreto (linha + espaço), não "eyebrow".

**Layout e princípios:**
1. **Um motivo só, repetido com disciplina: o hexágono do favo.** Fundo do canvas com favo hexagonal bem sutil (padrão SVG de hexágonos a ~5–6% de `--honey`, célula ~56 px, em vez de bolinhas); portas de link como mini-alvéolos hexagonais (mesmo formato do logo e do `hive-cell` já existente); seleção de card com canto/entalhe de célula ou moldura de favo; título do vazio com uma célula grande como moldura do logo.
2. **Mel e cera como hierarquia:** superfícies de cera (`--wax`, `--wax-2`) ficam quietas; o mel (`--honey`) aparece só em: botão primário, card selecionado, foco e link de pólen. Nota vira "cera com mel" discreta (tinta quente ~5%, borda favo) — hoje ela já usa dourado 7–13%, o que compete com seleção/primário.
3. **Links como trilha de pólen:** manter exatamente o que existe (trilha pontilhada + alvéolos + abelha só no hover/seleção + pulso ao enviar), e melhorar a legibilidade: rótulo "RESUMO" em pílula 11 px com fundo `--wax-2` (em vez de texto solto 9 px que desaparece no zoom).
4. **Abelha como assinatura de movimento:** a abelha no link e o pulso são o único momento de movimento "expressivo"; menus/cards ficam em 120–160 ms. Incluir ícone de abelha/hexágono só onde ajuda a orientar (ex.: estado vazio, botão "Agente" com célula de favo em vez de `+` genérico? — com moderação).
5. **Ícones:** manter Lucide para ações genéricas, mas em **3 tamanhos (14/16/20)** e traço 1,75–2; criar 4–6 ícones próprios de favo/abela/nota para os lugares de identidade; marcas de IA em conjunto próprio normalizado (seção 3.1).
6. **Fundo do quadro:** se o favo hexagonal pesar em performance, uma alternativa é grade de pontos hexagonais (células de favo minúsculas) em `--comb`, mais barata que padrão SVG e ainda diferente de "bolinhas genéricas".

**O que não fazer:** não espalhar mel em gradientes por todos os cards; não usar emoji de abelha; não trocar todos os ícones por hexágonos (vira tema de festa); não colocar textura de favo atrás de texto do chat (prejudica leitura). Manter o chat em `--ink` liso.

**Ordem de implantação (baixo risco → maior):**
1. Tokens + remover cinzas duplicados + corrigir contraste e foco (seção 2.5 e 5).
2. Corrigir pixels: cabeçalho ímpar, portas −10 px, `.icon` quadrado, thumb 1 px, logo preenchido em tamanho pequeno, `@font-face` empacotada.
3. Substituir marcas de provedor por conjunto consistente e `ProviderIcon` em grade exata.
4. Trocar fundo de bolinhas por favo sutil; portas hexagonais; ajustar paleta para os tons quentes; pílula no rótulo RESUMO.
5. Microcopy pt-BR (seção 6) e estados faltantes (seção 4).
6. Revisar em 100% e 150%, com redução de movimento ligada, e repetir uma rodada de crítica.

---

## 10. Lista completa de achados (priorizada)

Legenda de gravidade: **ALTA** = compromete identidade, legibilidade ou entendimento do usuário; **MÉDIA** = incomoda e parece inacabado; **BAIXA** = refinamento.

| ID | Grav. | Arquivo:linha | Problema | Correção sugerida |
|---|---|---|---|---|
| V01 | ALTA | `ProviderIcon.tsx:24-62` | Marcas de Claude/opencode/codex são aproximações genéricas (estouro radial, `>_`, `{ }`), com 4 traços diferentes (2,3/1,8/1,9/2) e Gemini preenchido — símbolos errados/inconsistentes. | Usar SVG oficial (se a licença permitir) ou conjunto neutro próprio, todos com mesmo traço 1,75–2 e mesmo peso óptico; diferenciar opencode de shell. |
| V02 | ALTA | `ProviderIcon.tsx:71-85` + `AgentAvatar.tsx:19-20` | Glifo em escala fracionária (14/24, 10/24) e tile inline `color-mix` com hex fixo; avatar 36 px com glifo de 20 px parece anel; borda/traço borram. | Renderizar em tamanhos exatos 16/20/24 (sem escalar o viewBox), cores de marca em mapa único/token, avatar com glifo proporcional e fundo mais cheio. |
| V03 | ALTA | `styles.css:332-335, 819-825, 1130-1139, 533, 227, 698, 963` | Contraste abaixo de AA: placeholders 3,5–4,0:1; `ap-model-id` 4,11:1; card hibernado derruba secundário para ~2,95:1; ponto hibernado 2,67–2,88:1; placeholder de chip 2,63:1. | Placeholders com `--text-secondary` sem opacidade; `ap-model-id` sem `opacity:.8`; escurecer só o corpo do card hibernado; clarear ponto hibernado (≥3:1). |
| V04 | ALTA | `styles.css:1109-1181` e `1014-1037` (vs 232-236, 363, 667-835) | Blocos "lote3"/"polimento" redefinem as mesmas classes; 74 hex, 18 raios, 14 fontes, 43 sombras soltos; cinzas `#8b93a7`, `#9aa2b6`, `#a0a8bb` quase iguais; regra morta `.chat-side-title`. | Consolidar CSS em um bloco por componente e adotar tokens de cor/raio/tipo/sombra/espaço da seção 2.5. |
| V05 | ALTA | `App.tsx:198`, `Toolbar.tsx:201` × `98,159`, `Toolbar.tsx:314,317,368`, `AgentsMenu.tsx:82,94,101,412,431`, `Toolbar.tsx:372`, `NoteNode.tsx:356`, `TerminalNode.tsx:738`, `App.tsx:951,956`; `TerminalNode.tsx:803,808`; `ErrorBoundary.tsx:33` | Linguagem técnica/inglesa para usuário não técnico e termos inconsistentes ("workspace" × "espaço de trabalho", "pipe → control", "WebGL", "shell puro", "token", "vault", "CLI", "daemon", "canvas", "card"). | Traduzir para linguagem simples e padronizar "espaço de trabalho", "quadro", "cartão", "serviço do Colmeia" (tabela da seção 6). |
| V06 | ALTA | `Logo.tsx:3-10`; `assets/icon.svg:2-5` | Logo com `#e8b04a` fixo (ignora `currentColor`/tema), traço 8/184 = 0,87 px em 20 px (borrado) e opacidades diferentes do ícone do app (0,55 × 0,35). | Usar `currentColor`/token, variante preenchida ou traço calibrado para ≥1 px em 16–20 px, e unificar `fill-opacity` com `icon.svg`. |
| V07 | MÉDIA | `styles.css:23`; `assets/` | `Inter` não é empacotada; tipografia muda conforme o sistema (Segoe UI/Cantarell/system-ui). | Empacotar a fonte principal em WOFF2 com `@font-face` ou remover `Inter` e assumir um fallback oficial testado nos 3 SOs. |
| V08 | MÉDIA | `styles.css:53, 154, 211-238, 390-461, 500-609, 650-834, 880-1180` | Escala tipográfica com 14 tamanhos (inclui 10,5/11,5/12,5/13,5/14,5), pesos 600/650/700, 13 rótulos em caixa alta com 4 trackings; 10 px em tags e legendas. | Escala 11/12/13/14/16/20 e 2–3 pesos; trocar caixa alta por sentence case com peso 600; subir legendas para ≥11 px. |
| V09 | MÉDIA | `styles.css:53, 100, 124, 163, 212, 392, 443, 670, 869` | Espaçamentos e alturas fora de escala (gaps 5/7/9/10/18 px; alturas de controle 22–42 px; padding 5px 10px, 0 9px...). | Adotar escala 4/8/12/16/24 e alturas 24/28/32/36. |
| V10 | MÉDIA | `styles.css:149, 192, 195, 360, 368, 554` | Sombras e durações duplicadas fora dos tokens (`--shadow-*`, `--t-fast/med`), criando 43 declarações e variações imperceptíveis. | Usar `--shadow-pop/md/lg` e `--t-fast/med/slow` em todas as transições e popovers. |
| V11 | MÉDIA | `Logo.tsx:7-9`; `App.tsx:69,148,149`; `ChatSidebar.tsx:62`; `TerminalNode.tsx:692, 38-45, 113-135`; `AgentsMenu.tsx:22`; `electron/main.ts:54,64` | Paleta duplicada em TSX/electron; `#8b93a7`/`#e8b04a` copiados de tokens; `COLORS` sem relação com `--gold`/estados; `titleBarOverlay` precisa acompanhar `:root` à mão. | Centralizar cores em `theme.ts` (ou tokens lidos por `getComputedStyle`) e documentar/testar os 3 hex do `main.ts`. |
| V12 | MÉDIA | `styles.css:64-66`; `AgentAvatar.tsx:29`; `ChatView.tsx:143, 748, 762`; `Toasts.tsx:22`; `Toolbar.tsx:357`; `TerminalNode.tsx:720`; `NoteNode.tsx:313` | Ícones fora de escala: 12/13/14/15/16/17/26 px; traços 1,6/1,9/2/2,2; ícone de nota 13 px em caixa 20 px vs provedor 16 px sem caixa; controles do xyflow a 12 px. | Escala 14/16/20 e traço 1,75–2; alinhar ícone do cabeçalho de nota ao do terminal ou padronizar caixa 20×20 para ambos; sobrescrever ícone dos controles para 14 px. |
| V13 | MÉDIA | `styles.css:31-32, 505, 824, 928, 1053, 1065` | Dois sistemas de foco (box-shadow vs outline+offset) e foco duplo nos campos do chat (borda dourada + outline); `.ap-search` perde o anel (só borda 1 px). | Um único padrão `outline: 2px solid var(--gold); outline-offset: 2px` (ou box-shadow inset) global; remover `:focus` borda+outline duplicados; dar anel ao container do `.ap-search` via `:focus-within`. |
| V14 | MÉDIA | `styles.css:186, 352, 506-508` | Anéis de foco externos cortados por `overflow: hidden/auto` (cards, controles, lista de modelos, menus). | Usar `box-shadow: inset 0 0 0 2px` em itens focáveis dentro de áreas com scroll/overflow ou adicionar padding. |
| V15 | MÉDIA | `AgentPicker.tsx:219`; `styles.css:524, 456-458`; `TerminalNode.tsx:745-751`; `styles.css:443-444, 687-690, 275, 1111` | Estados fracos: itens do picker parecem habilitados durante "abrindo…" (`opacity:1`); swatch sem hover/check; lua sem `aria-pressed` e só muda cor; ações (editar/excluir/⋯/ID/portas) somem em toque (`opacity:0` até hover). | Escurecer `.ap-model:disabled` não escolhido; hover/anel/check nos swatches; `aria-pressed` + fundo no toggle; `@media (hover:none)` sempre visível. |
| V16 | MÉDIA | `BroadcastBar.tsx:65`; `ChatView.tsx:1031`; `Toolbar.tsx:206`; `ProvidersPanel.tsx:287, 322` | Botões desabilitados sem motivo (enviar do broadcast/chat, excluir workspace único) e ações de provedor sem estado ocupando. | `title`/texto auxiliar explicando o motivo; spinner/disabled em "Aplicar"/"Remover" durante a chamada. |
| V17 | MÉDIA | `NoteNode.tsx:86-102, 352-358, 323-332` | Nota não tem estado "carregando" (textarea vazia e editável antes do `read`, risco de sobrescrever digitação) e conflito é um texto corrido sem explicar qual versão prevalece. | Mostrar "Carregando…" / `readOnly` até `read`; transformar conflito em faixa com botões claros ("Usar versão do disco" / "Manter a minha"). |
| V18 | MÉDIA | `ChatView.tsx:868-871` | Erro de transcrição aparece com cara de estado vazio (cinza, sem ícone nem ação). | Estado de erro com ícone, cor `--warn/--danger` e botão "Tentar de novo". |
| V19 | MÉDIA | `App.tsx:330-331, 449, 634-637`; `TerminalNode.tsx:561`; `SmartEdge.tsx:83-93` | Câmeras animadas (300–350 ms) e `fitView` ignoram `prefers-reduced-motion`; SMIL não é coberto por `animation-duration` (funciona só pelo `display:none`). | Checar `matchMedia('(prefers-reduced-motion: reduce)')` e usar `duration: 0`; para o pulso/abelha, condicionar render (não só CSS). |
| V20 | MÉDIA | `TerminalNode.tsx:732-736, 738-740`; `styles.css:212, 228, 237, 1111` | Saltos de layout: largura do status e `CardMem` mudam no cabeçalho, empurrando título/botões; `.card-id` invisível ocupa até 64 px. | `min-width` fixa no status/RAM; ID fora do fluxo (absoluto) ou renderizado só no hover. |
| V21 | MÉDIA | `styles.css:184-202, 272-281, 640-648` | Meio pixel e alinhamento: header 34−1=33 px (centro 16,5); toolbar 44−1=43; portas em −11 px com 10 px deixam vão de 1 px; thumb do view-switch 1 px largo; `button.icon` 26×24. | Alturas de conteúdo pares, portas em −10 px com translate centralizado, thumb `calc(50% − 5px)`, botões `.icon` quadrados. |
| V22 | MÉDIA | `styles.css:56, 840` | `button:active` usa `translateY(.5px)` (borra no clique) e vence por especificidade o `scale(.97)` dos botões da toolbar, que nunca roda. | Usar `translateY(1px)`/corrigir especificidade (`button.tool-btn:active` ou mover a regra) e testar o feedback de clique. |
| V23 | MÉDIA | `styles.css:714-717, 532`; `AgentPicker.tsx:227-229` | `chat-model` sem `max-width`/ellipsis: nomes longos de modelo (opencode) esticam o select e espremem/empurram "Ver no canvas"/"⋯"; `ap-model-hint` `nowrap` sem ellipsis pode estourar a linha. | `max-width: 200px; text-overflow: ellipsis` no select; `overflow:hidden; text-overflow:ellipsis; min-width:0` no hint. |
| V24 | BAIXA | `styles.css:479-486`; `AgentPicker.tsx:270` | Status do provedor no rail é só cor (ponto verde/amarelo/vermelho/cinza): falha para daltonismo e não há forma/ícone. | Colocar glifo/símbolo distinto por estado (✓ ! ? –) ou anel tracejado para "sem verificação". |
| V25 | BAIXA | `styles.css:340-371, 148` (`App.tsx:148-149`) | Fundo de bolinhas genérico e cores do minimapa/seleção hardcoded; controles do xyflow com raio 10 fora do token e borda dupla no último botão. | Fundo de favo sutil por token; `maskColor`/`nodeColor` via tokens; raio token e remover `border-bottom` do último botão. |
| V26 | BAIXA | `styles.css:161, 432, 576, 593` | Scrollbars padrão do sistema em `.ws-list`, `.agent-list`, `.pv-pop`/`.pv-models`, destoando dos painéis que têm `scrollbar-width: thin`. | Regra global de scrollbar (largura fina + `--border-hi`) para todos os contêineres com `overflow`. |
| V27 | BAIXA | `styles.css:225-226, 309-315, 355, 365, 559, 774, 894, 1041` | Dourado superutilizado como decoração (nota inteira, status, barra de uso, citação, seleção, foco, primário): perde hierarquia; a nota compete com o card selecionado. | Reservar `--honey` para primário/seleção/foco; nota em cera neutra com detalhe mínimo; status "trabalhando" em tom próprio. |
| V28 | BAIXA | `styles.css:357`; `SmartEdge.tsx:76-78` | Rótulo "RESUMO" 9 px solto sobre o link some com zoom < 1 e é minúsculo. | Pílula 11 px com fundo `--wax-2`/borda, ou mostrar só no hover/seleção com tooltip. |
| V29 | BAIXA | `store.ts:96`; `TerminalNode.tsx:708`; `ChatView.tsx:925`; `ChatView.tsx:73` | Inconsistência de copy: `acordando.` vs `acordando…`; chip traduz o título mas o detalhe expõe "Ferramenta: Bash". | Padronizar `acordando…`; no detalhe "Ação: Rodando comando (Bash)". |
| V30 | BAIXA | `ChatView.tsx:750-756`; `styles.css:750-755`; `Toolbar.tsx:159-163`; `ChatSidebar.tsx:76-88` | Horário da mensagem só aparece com hover na bolha (invisível em toque/teclado); botões de menu sem afordância visual de "abre menu" (chevron só no workspace; cabeçalho do chat e `⋯` da sidebar não). | Mostrar horário em `:focus-within` e/ou sempre discreto; aceitar `aria-haspopup` + chevron onde cabe. |
| V31 | BAIXA | `electron/main.ts:64`; `styles.css:94-95, 617-623` | Botões nativos da janela e CSS dependem de `data-platform`/larguras mágicas (150/138 px) e altura 43 px sincronizada manualmente com a toolbar de 44 px. | Testar em 100/125/150% e nos 3 SOs; documentar a constante compartilhada de altura/cor. |

---

## 11. Plano de correção sugerido (para depois desta auditoria)

1. **Sprint 1 — barato e visível (1–2 h):** V03 (contraste), V21 (pixels: header ímpar, portas −10 px, thumb, `.icon`), V22 (ativo/subpixel), V06 (logo `currentColor` + traço), V29/V30, scrollbars (V26), V16 (motivos de disabled).
2. **Sprint 2 — tokens e CSS (meio dia):** V04 (remover overrides/legado, tokens da seção 2.5), V07 (empacotar fonte), V08/V09/V10 (escala de tipo/espaço/sombra), V11 (theme.ts), V25.
3. **Sprint 3 — identidade e marcas (meio dia):** V01/V02 (marcas oficiais/neutras + grade exata + avatar), V12 (escala de ícones), paleta quente + fundo de favo + portas hexagonais + pílula RESUMO (seção 9).
4. **Sprint 4 — estados e linguagem (meio dia):** V05 (microcopy pt-BR), V13/V14 (foco único), V15 (swatch/disabled/toque), V17/V18 (nota carregando/conflito, erro de conversa), V19 (reduced motion nas câmeras), V20 (layout estável), V23/V24.
5. **Fechamento:** revisar em 100% e 150%, com `prefers-reduced-motion` ligado, e repetir uma rodada de crítica visual nos pontos tocados.

---

## 12. Arquivos consultados (referência rápida)

- `src/styles.css` (1–1181), `src/App.tsx`, `src/store.ts` (constantes de status/avisos), `src/components/*` (Toolbar, AgentsMenu, AgentPicker, CardMenu, ChatView, ChatSidebar, ProvidersPanel, UsageMeter, MemMeter, ShortcutsPanel, Toasts, ConfirmHost, BroadcastBar, Markdown, RenameInput, ErrorBoundary, highlight, Ports, icons, ProviderIcon, Logo, AgentAvatar, providerInfo, chatUtil, menuNav), `src/nodes/TerminalNode.tsx`, `src/nodes/NoteNode.tsx`, `src/edges/SmartEdge.tsx`, `index.html`, `assets/icon.svg`, `electron/main.ts` (opções de janela), `node_modules/@xyflow/react/dist/style.css` (handles/controles).
