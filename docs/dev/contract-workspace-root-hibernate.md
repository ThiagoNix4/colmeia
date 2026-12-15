# Contract: workspace root + hibernate idle cards

Owners: **BE** = Dev backend Go (daemon/, cli/colmeia.mjs) · **UI** = Dev UI TS (src/, electron/). One file, one owner.

## A. Workspace root
Today: ws JSON already has `cwd` (store.go:500 `WorkspaceCwd`) → `s.curCwd` (server.go:91, ui.go:226/242); used only as default for `spawn` (cmds.go:488-490). Card `cwd` persisted per card; spawn.go:133-140 falls back to `$HOME`.

Data:
- ws key `root` (string, abs path). Read: `store.WorkspaceRoot(ws)` = `root` || legacy `cwd` (migration-free). Write `root`; keep `cwd` untouched.
- Fallback order at spawn (single helper `s.resolveCwd(in.Cwd)`, spawn.go:133):
  1. card `cwd` (explicit, `colmeia spawn --cwd`) if exists
  2. ws `root` if exists dir
  3. `$HOME`
  - Never `MkdirAll` a root (typo creates junk dirs) → only MkdirAll card cwd if under root; else fallback next.
- Env: `COLMEIA_WORKSPACE_ROOT=<root>` in spawn env (spawn.go:~198) → agent knows root w/o memory. Also add 1 line to WORKER.md/ORCHESTRATOR.md: "project root = $COLMEIA_WORKSPACE_ROOT".
- New cards created in UI: `cwd: ''` (empty = follow root) instead of copying `s.cwd` (store.ts:188/246). Old cards keep their stored cwd.

API/CLI:
- daemon cmd `ws.root.get` → `{root, effective}`; `ws.root.set {path}` → validate abs + `os.Stat` dir, `store.Mutate(cur, ws["root"]=path)`, update `s.curCwd`, broadcast `ws.changed`. Empty path = clear.
- CLI `colmeia workspace root [<path>]` (no arg = print). Resolve relative path against caller `process.cwd()` before sending. Permission: any card (read), Manager or UI only (set) — reuse existing `need(from, …)` pattern / manager check.
- UI: Settings/ws header field "Pasta do projeto" + folder picker (electron `dialog.showOpenDialog`, IPC `ws:pickRoot`). Shows effective path, warns if missing.

Change only applies to future spawns/wakes; running cards keep cwd (toast: "reinicie cards para aplicar").

Files:
- BE: store/store.go (WorkspaceRoot, test), api/spawn.go (resolveCwd, env), api/cmds.go (spawn default, ws.root.*), api/ui.go (ws.load/save use root), cli/colmeia.mjs (`workspace root`), docs WORKER.md/ORCHESTRATOR.md line.
- UI: src/store.ts (root state, new card cwd ''), src/components/<Settings|WorkspaceBar>.tsx, electron main/preload (pickRoot IPC), src/global.d.ts.

Edge: root deleted/unmounted → fallback HOME + warn once in card ring; UNC/WSL paths on win32 → accept if Stat ok; rename ws keeps root; claude session dir keyed by cwd (claude_session.go:31) → changing root breaks `--resume` for cards with empty cwd → store resolved cwd on card at first spawn (pin), root change affects only cards never spawned.

## B. Hibernate idle cards
Setting (global, config.json via store): `hibernateMin` int, default `0` = off; UI options off/1/5/15/30/60. Focus/visibility does not block hibernation (2026-12-15, user request); sweeper ticks every 15 s. Per-card opt-out flag `noHibernate` (Manager card default true).

Idle def: `now - max(lastOut, lastIn) >= N` AND not focused in UI AND card is agent (claude/opencode; plain shells never) AND no active pipe/link delivery pending (links.Piper idle) AND agent not mid-turn (WaitIdle-style: no output ≥ N already implies).

Daemon (BE):
- term/manager.go: `Hibernate(id) error` = idLock; flush history (same as Detach/flush) → `discard(s)` w/o exit event → keep `ss` entry as stub `{hibernated:true, req, cols, rows, title}`, ring kept in memory capped (or reload from history on wake). Emit `Event{Type:"hibernated"}`. `Info.Hibernated bool`.
- `Ensure` on hibernated stub → spawn(req, seed=history) — existing path; claudeSessionArg/opencodeSessionFor already add `--resume <uuid>`/`--session` (claude_session.go:76) → same conversation. Wake must re-run `buildSpawn` (fresh token/env/settings), so api layer calls RestartWith(buildSpawn(...)).
- `Send`/`Write`/`Key` to hibernated id → api wakes first, waits ready (WaitIdle short, ≤10s) then delivers; `colmeia send` to hibernated card must not drop text.
- Sweeper goroutine in api/server.go every 60s: for each live agent session check idle rule → Hibernate. UI focus reported via cmd `card.focus {id}` (last focused id + visible set).
- `Kill` on stub: delete stub + history (current semantics).
- Files BE: term/manager.go, term/api.go (Info/Event/interface), api/server.go (sweeper, setting), api/cmds.go (send/write wake), api/ui.go (`card.focus`, `card.wake`, setting get/set), store/store.go (setting), cli `colmeia hibernate <card>` / `wake <card>` (optional, Manager only).

UI:
- store.ts: status `'starting'|'running'|'exited'|'hibernated'`; listen `hibernated` event.
- TerminalNode.tsx: badge "hibernado" (dim card, zzz icon); keep xterm instance + scrollback (don't dispose term); on focus/mousedown/keypress → `pty.ensure` (wake) then resume stream. Input typed while waking buffered then sent.
- WebGL: only focused card gets WebglAddon (TerminalNode.tsx:76); on blur dispose addon (DOM renderer); on focus load; keep `colmeia.webgl` localStorage as master switch. Hibernated cards: no WebGL, no resize observers.
- Settings: hibernate minutes select. Files UI: src/store.ts, src/nodes/TerminalNode.tsx, src/App.tsx (focus report), settings component, src/global.d.ts.

Edge cases: card mid tool-call with no output for N min (long build) → lastOut stale → add guard: child proc CPU/children alive? MVP: skip if PTY has child processes besides agent (ShellPids) — else false hibernate kills build. Opencode restartOnReopen already respawns → same wake path. Daemon restart while hibernated → stub lost; card loads as normal Ensure (history seed + resume) = fine. Card linked to note watcher → watch only, no wake. Hibernated card targeted by `colmeia read` → serve ring/history, no wake. Two wakes racing → idLock serializes. Resume fails (session file missing) → claudeSessionArg already falls back to `--session-id` new; print notice line in ring.

## Tests (go test ./daemon/...)
1. store: WorkspaceRoot fallback (root > cwd > ""); resolveCwd order incl. missing root → HOME, no MkdirAll on root.
2. term: Hibernate → Info.Hibernated, history flushed, no exit event; Ensure after → new pid, seed contains old ring; Kill on stub removes history.
3. api: send to hibernated card wakes + delivers (fake shell cmd); sweeper skips focused/noHibernate/non-agent.
UI: tsc --noEmit; manual: idle 1 min setting, check RAM drop in Task Manager.

## Risks
- False hibernate during silent long tasks (mitigation: child-proc guard, per-card opt-out, default off).
- `--resume` cost: claude re-reads transcript → tokens/latency on wake (prompt cache likely cold after >5 min).
- Scrollback replay of TUI bytes can render garbled (known for opencode) → separator line + full redraw on resume.
- cwd pinning needed or resume breaks (claude project dir keyed by cwd).
- Windows ConPTY teardown leaks if discard incomplete → verify with pty_windows_test.

## API for UI (BE done)
Daemon cmds (UI conn `{cmd,args}`):
- `ws.root.get` → `{root, effective, exists}`; `ws.root.set {path}` ("" clears; abs existing dir) → same shape; also broadcasts `{ev:"ws.changed", root}`. `ws.load` result carries ws `root` (daemon reads root||cwd; UI should write `root` on ws, keep `cwd`).
- `card.focus {id, visible:[ids]}` → report focused/visible cards (never hibernated). Send on focus change.
- `card.hibernate {id}`, `card.wake {id}` (wake waits ≤10s idle); `hibernate.get` → `{min}`; `hibernate.set {min}` (0=off) in config.json.
- `pty.ensure` on a hibernated card wakes it and returns replay (ring + separator) as usual. `pty.write`/`pty.send` to hibernated auto-wake first.
- Card per-card opt-out: persist `noHibernate: true` on the card in the ws JSON (daemon reads it from disk; Manager preset always exempt).
Events (UI conn): `{ev:"pty.hibernated", id}` (no pty.exit), `{ev:"pty.woke", id}` (after non-UI wake; re-`pty.ensure` to rehydrate offset).
CardInfo (`pty.list`/ensure `info`): new `hibernated?: boolean` (alive=false while hibernated; don't treat as exited).
Spawn: card cwd '' → daemon resolves card cwd → ws root → $HOME; env `COLMEIA_WORKSPACE_ROOT`. Resolved cwd returned in `info.cwd` (UI should pin it on the card).
CLI: `colmeia workspace root [<path>]`, `colmeia hibernate <id>`, `colmeia wake <id>`.
Not done (out of file scope): WORKER.md/ORCHESTRATOR.md line "project root = $COLMEIA_WORKSPACE_ROOT".
