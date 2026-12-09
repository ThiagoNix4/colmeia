# Plan: melhorias gerente (2026-12-08)
Source: note "Achados Teste". No commit/push until user says.

## T1 P1 Operaria-CLI — cli/colmeia.mjs only
- `colmeia <cmd> --help` / `help <cmd>` for every cmd (spawn today errors "parâmetro obrigatório").
- `agents`: add `--free`, `--tool T`, `--short` (one recommended model per role/tier + policy, <=10 lines). Default output unchanged.
- `ask --result` / `result`: return full RESUMO block (from last "RESUMO:" line until prompt/blank+status), not last 15 screen lines; capture BEFORE --clear.
Done: node --check passes; help text documents new flags.

## T2 P1 Operaria-Docs — docs/ORCHESTRATOR.md, docs/WORKER.md only
- Replies to user: default <=5 lines, no preamble; full detail only if asked.
- Bossier: first response to any task = plan (tasks/role/model/files) + dispatch; manager never idle without a next step; checklist "what's next" each turn.
- Allowed minimal reads when blocked: ls, README/package.json head <=40 lines.
- Cost '?' models: treat as paid under policy ask/free.
- If colmeia spawn/send is denied by permission: tell user exactly once how to allow (Bash(colmeia:*)), don't loop.
- Prefer `agents --short`.
Done: concise, no contradictions with CLI.

## T3 P1 Operaria-Daemon — daemon/internal/store/store.go (+ launch code it finds)
- Gerente builtin preset: launch claude with `--allowedTools "Bash(colmeia:*)"` (scoped to manager card) so spawn isn't blocked.
- Fix contract-11/docs mismatch only if in same file; else report.
Done: go build ./... && go test ./... in daemon/ pass.

## T4 P1 Verificador: go test ./... (daemon), node --test scripts/test-fase0, node --check cli.
## T5 Revisor: git diff review.

## Round 2 (Operaria-Daemon, files: daemon/internal/** only)
- F8 Claude trust dialog ("Yes, I trust this folder"): wait must return a distinct state (e.g. `bloqueado: trust dialog`), never `ok`; if claude exited ("didn't start because this folder isn't trusted" / back at shell) → `saiu`. send/ask must refuse while dialog visible, error: "accept trust dialog in card <title>". Do NOT auto-accept.
- F10 send to opencode TUI (oc mini): text typed but not submitted. Send Enter as separate write after short delay (paste vs key).
- F12 spawn: title already used by another card → auto-suffix `-2`, `-3`… (cmds.go:484). Print final title.
Done: go build ./... && go test ./... (TestOpencodeSetup pre-existing fail ok). Add unit tests where cheap.

## Round 3: dead code cleanup (user: delete or rewrite what's unused)
Rule: before deleting, prove unused (rg refs across whole repo incl. package.json, electron-builder cfg, scripts, docs, Go embeds). Unsure → keep and list as "doubt". Prefer delete over rewrite; rewrite only if used but clearly redundant/duplicated.
Write log to docs/dev/cleanup-2026-12-08.md section of your area: `path — what it was — why removed/kept`.
- A Operaria-Daemon: daemon/** (unused funcs/types/files, stale tests). Done: go build/vet/test pass.
- B Operaria-Docs: electron/**, src/** (unimported files, unused exports/components/css, leftovers of ported TS→Go). Done: no dangling imports (rg); tsc not available without deps → say so.
- C Operaria-CLI: cli/**, scripts/**, package.json scripts/deps unused, root configs, docs/dev/** obsolete plans/audits (keep plan-gerente-2026-12-08.md, cleanup log, contract docs still referenced). Done: node --check, npm test.
Each worker appends only its own section in cleanup log (A/B/C headers).

## Round 4 F15: popups/menus swallow send (Operaria-Daemon, daemon/internal/** only)
- Generalize trust detection (api/wait.go, cmds.go trustBlocked, ReadScreen visible only) to any interactive menu on visible screen: Claude Code select menus ("Enter to confirm · Esc to cancel", "↑/↓ to navigate", "Esc to cancel" footer, "Teach auto mode", "Do you want to proceed?"/permission prompts), opencode dialogs if obvious.
- send/ask/broadcast refuse: `card <title> has an open menu (<first menu line>); answer it in the card or 'colmeia key <id> esc'`. Never auto-answer.
- wait: report `bloqueado: menu (<line>)` instead of ok.
- Avoid false positives: match only footer-style lines at bottom of visible screen, not arbitrary text.
- Unit tests with fixture screens (trust, teach auto mode, permission prompt, normal idle prompt = not blocked).
Done: go build/vet/test pass.

## Round 5 RAM (see docs/dev/ram-2026-12-09.md items 1 and 3)
- R1 Operaria-Daemon, daemon/** only: opencode cards share ONE `opencode serve` (started lazily by daemon, per user/port, reused; restarted if dead) and each card runs attach/mini against it instead of `--standalone` (spawn.go:108). Keep fallback to old mode if serve fails to start. Per-card cwd must still work. Done: go build/vet/test; describe manual test.
- R3 Operaria-UI, src/** only: React Flow `onlyRenderVisibleElements` (App.tsx:473); off-screen TerminalNode disposes xterm, on remount replays from daemon history (existing ring/history API) and resubscribes. No lost output, no duplicate output, focus/size correct. Done: no dangling imports; describe manual test.

## Round 6 (all changes inside repo only)
- R4 Operaria-UI: scrollback 5000→1500 in src/nodes/TerminalNode.tsx:65 and daemon/internal/term/manager.go:196 (make it one named const each side). Files: those 2 only.
- R6 Operaria-Daemon: port CLI cli/colmeia.mjs → Go binary `colmeia` (daemon/cmd/colmeia/, may share daemon/internal pkgs). Exact parity: every cmd/flag/output/exit code incl. new --help, agents --free/--tool/--short, result RESUMO parsing, TUI noise filter, stdin '-' BOM-safe, ref resolution, env/auth discovery. Wire build (package.json build:daemon), install-app, packaging (electron-builder extraResources/PATH shim, Linux+Windows), so installed `colmeia` is the Go binary. Then delete cli/colmeia.mjs (+ cli/ helpers) and fix refs in scripts/docs/dev. Parity check: run old node CLI vs new binary on read-only cmds (help, <cmd> --help, list, presets, agents, agents --short, note ls, policy) and diff outputs. Files: daemon/cmd/colmeia/**, cli/**, package.json, scripts/**, electron-builder config, docs/dev refs. Not: daemon/internal/term/manager.go.

## Round 7 release via GitHub Actions
- Workflow .github/workflows/release.yml (reuse/fix existing if any): on push tag v*, matrix ubuntu-latest + windows-latest: setup node 20 + go (version from daemon/go.mod), npm ci, build daemon+CLI (Go binary) + electron app, electron-builder for linux (AppImage/deb per current config) and windows (nsis), upload to GitHub Release for the tag (GITHUB_TOKEN, permissions: contents: write). Run go test ./... in CI before packaging.
- Bump package.json version (next patch).
- Ensure Go CLI binary is built in CI and packaged (cli/bin/colmeia, cli/colmeia.exe).
- Files: .github/**, package.json, electron-builder config, scripts/** if needed.
