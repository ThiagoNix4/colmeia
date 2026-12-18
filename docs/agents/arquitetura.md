# Arquitetura do Colmeia

Canvas espacial onde cada card é um terminal real (PTY). Um card **Gerente** (Claude com `docs/ORCHESTRATOR.md`) cria e comanda os demais pela CLI `colmeia`.

## Stack
Electron + electron-vite, React 19, `@xyflow/react` (canvas), `@xterm/xterm` (UI), zustand, TypeScript estrito. Backend: daemon Go `colmeiad` (`daemon/`, PTY via `creack/pty`).

## Processos
Fluxo: Electron UI (`src/`) → preload IPC → `electron/main.ts` (ponte fina, `daemonClient.ts`) → daemon Go `colmeiad` (`daemon/`) ← CLI `colmeia` (Go, `daemon/cmd/colmeia`, binário em `cli/colmeia`).
- **colmeiad** (Go): dono dos PTYs, workspaces, notas e do socket Unix `$XDG_RUNTIME_DIR/colmeia.sock`. Os processos dos cards sobrevivem ao app.
- **Main** (Node): só ponte para o daemon (`main.ts`, `daemonClient.ts`), janela e IPC.
- **Preload**: `window.canvas` (`pty`, `app`, `presets`, `ws`) via `contextBridge`.
- **Renderer**: React Flow + xterm por card; autosave do workspace com debounce de 1 s.
- **CLI** (`daemon/cmd/colmeia`): processo separado; uma linha JSON por conexão no socket.

## Arquivos-chave
| Arquivo | Papel |
|---|---|
| `electron/types.ts` | Contrato: `Preset`, `CardMeta`, `CardInfo`, `Workspace`, `CanvasEvent` |
| `electron/main.ts`, `preload.ts`, `daemonClient.ts` | Janela, IPC e cliente do socket do daemon |
| `daemon/` | colmeiad: PTY (spawn, replay, resize, send, read, wait, kill), socket, presets/workspaces/notas em `~/.config/colmeia` |
| `src/App.tsx`, `src/store.ts` | Canvas, eventos da CLI, estado zustand |
| `src/nodes/*.tsx`, `src/components/*.tsx`, `src/styles.css` | Cards, barras, estilo |

## Dados
`~/.config/colmeia/`: `presets.json`, `workspaces/<nome>.json`, `state.json`, `notes/<ws>.json`, `history/<id>.log` (≤ 512 KB). `XDG_CONFIG_HOME tem prioridade. Socket: `$XDG_RUNTIME_DIR/colmeia.sock` (0600).

## Socket
JSON por linha: `{id, cmd, args}` → `{id, ok, result|error}`. Comandos: `ping presets list sessions spawn send key broadcast read wait transcript link focus screenshot kill detach` e `note.*`.

## Modo Chat
Toolbar `Canvas | Chat` (`viewMode` no store, salvo em `localStorage colmeia.viewMode`). O canvas fica montado e escondido (`visibility`) para os PTYs/xterm continuarem. `src/components/ChatView.tsx` (+ `ChatSidebar`, `Markdown`) lê a conversa de cards Claude pelo comando `transcript` (`daemon/internal/api/transcript.go`): acha `<CLAUDE_CONFIG_DIR|~/.claude>/projects/<cwd com não-alfanuméricos → ->/<uuid>.jsonl`, onde `<uuid>` vem de `sessions/claude-<card>.txt` (statusline) ou do id fixo do card. Polling de 1,5 s por offset; envio = `pty.send` (igual ao BroadcastBar); modelo = `/model <opus|sonnet|haiku>`.

## Rodar
`npm install` · `npm run dev` · `npm run build` · `npm run install-app` · `npm run dist` (AppImage + deb). Requer Node 20+ e Go.

## Armadilhas
- Single instance; segunda instância sai.
- O autosave do renderer pode sobrescrever escrita externa → metadado novo vive no main, com índice próprio.
- Eventos da CLI antes do workspace carregar vão para `pendingEvents`.
- `fontReady` deve resolver antes do `pty.ensure`; xterm usa WebGL no card ativo (opt-out: `localStorage colmeia.webgl=0`) e DOM nos demais/fallback (`src/xtermWebglFix.ts` corrige fonte/largura do atlas).
- `loadWorkspace()` grava `state.json`; para varrer workspaces use `allCardIds()`.
- Erros de IPC vêm embrulhados; `ipcError()` em `App.tsx` limpa.
