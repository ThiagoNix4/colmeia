source: user report 2026-11-17 (managers' session). audit 2026-12-15 on integracao-0.2.0 (code checked, not just docs)
status: ✓ done | ~ partial | todo
1 ✓ [P0] opencode not found in shell card → card PATH gets %APPDATA%\npm, ~/.opencode/bin (api/path_windows.go); `agents` shows exe/✗ (cmd/colmeia/agents.go)
2 ✓ [P1] presets per model + `spawn --model <provider/model>`
3 ✓ [P0] `send` long text on Windows → CLI is Go now (no shell:true, no DEP0190); stdin `-` also works
4 ✓ [P1] `wait` classifies ok | error | saiu | timeout | bloqueado (trust/menu) + last line (api/wait.go)
5 ✓ [P2] cost `?` → `agents set <model> free|paid|auto`
6 ✓ [P1] new workspace seeds notes Contexto do Workspace, Comandos, Decisoes, Handoff (api/notes_seed.go)
7 ✓ [P2] playbook docs/agents/playbooks/sistema-windows.md
10 ✓ [P1] `result` cuts at end of RESUMO block
11 ✓ [P1] opencode card model choice via `spawn --model` (same as 2)
12 todo [P2] admin card: `spawn --admin` (UAC)
13 ✓ [P1] `wait <id1> <id2> [--all|--any]`
14 ✓ [P1] `read` strips ANSI/TUI noise (`--raw` keeps)
15 ✓ [P2] `note append <ref> -` stdin documented in help
16 ✓ [P1] language: agent↔agent + notes English; manager→user in user's last language (ORCHESTRATOR.md, WORKER.md)
17 ✓ [P1] manager asks numbered text questions, never AskUserQuestion (ORCHESTRATOR.md)
18 ✓ [P2] manager appends new app limitations to "Melhorias Colmeia" (ORCHESTRATOR.md)
19 ~ [P1] stdin UTF-8: CLI strips BOM, CRLF→LF, invalid bytes → �. Windows PowerShell 5.1 encodes pipes with $OutputEncoding = US-ASCII (checked 2026-12-15), so accents die before the CLI. Not fixable in the CLI → WORKER.md tells agents: pass text as argument or set $OutputEncoding to UTF-8 first.

extra (2026-12-15)
- ✓ hibernate timeout path tested (term/hibernate_timeout_test.go)
- ✓ [P0] Windows: GC finalizer closed the pidfile lock handle minutes after start → `colmeiad --stop` said "não está rodando" and a 2nd daemon could start. Fix: runtime.KeepAlive(lock) (cmd/colmeiad/main.go)
- ✓ [P1] cards inherited Claude Code session markers (CLAUDECODE, CLAUDE_CODE_CHILD_SESSION…) when the app was launched from inside Claude Code → card claude turned transcript saving off → --resume/hibernate lost history. Fix: api/env_inherit.go + test
- ✓ CI workflow .github/workflows/ci.yml (go vet/test Linux+Windows, gofmt, typecheck, electron-vite build)
- todo Provider Hub (spec in note "Backlog Produto")
- todo RAM: NODE_OPTIONS heap cap for claude cards (needs stability test), Electron js-flags
