# Review: workspace root + hibernate (daemon/**, cli) vs contract-workspace-root-hibernate.md

Ranked, most severe first.

1. daemon/internal/api/hibernate.go:184 — false hibernate: busy-guard baseline first recorded when card already idle → long silent build's descendants become baseline → `n > base` false → busy card killed same pass — record baseline at spawn/wake (or every sweep for all live agents before idle check); skip if `n > base`.
2. daemon/internal/term/manager.go:125 — Ensure on stub wakes; UI calls `pty.ensure` on every mount/resync/ws switch/app reopen (src/nodes/TerminalNode.tsx:140) → all hibernated cards wake at once, feature void — Ensure on stub returns snapshot (ring + Hibernated) w/o waking; wake only via `card.wake`/waker.
3. daemon/internal/api/hibernate.go:128 — `waker.Write`/`Send` in UI ordered path (`pty.write`/`pty.send` not in `isSlow`) blocks up to 10s on WaitIdle → whole ordered UI stream stalls — UI path: wake async + buffer input, or mark wake-triggering writes slow; blocking wait only for CLI `send`.
4. daemon/internal/term/manager.go:533 — race/ConPTY leak: Hibernate emits `hibernated` w/o waiting `s.done`; if terminate timed out, old readLoop alive → wakeLocked spawns new session, old readLoop later `flush(s)` overwrites new history; PTY handle stays open — Hibernate waits `<-s.done` before emit; wakeLocked refuses until `s.done` closed.
5. daemon/internal/api/hibernate_test.go:9 — contract test 3 missing: no test for send-wakes-card nor sweeper skip paths (focused/noHibernate/Manager/non-agent/busy) — add `TestSendWakesHibernated`, `TestSweepSkips` with fake Manager (stubbable Descendants).
6. daemon/internal/api/hibernate.go:172 — no UI focus report yet (old UI/app closed) → `focused` empty → card user is looking at can hibernate — treat nil `focused` (never reported) as "skip sweep" or require report age < 2 min.
7. daemon/internal/api/hibernate.go:229 — `card.hibernate`/`card.wake` gated only by `need(from,id)` → any linked worker can hibernate peers; contract: Manager/UI only — add ManagerID check like `ws.root.set`.
8. daemon/internal/api/hibernate.go:158 — `isAgent` substring match on Command (`claude`/`opencode`) → custom shell presets mentioning them get hibernated (no resume) — match first field via `isOpencodeCmd`/`f[0]=="claude"` or Tool only.
9. daemon/internal/api/spawn.go:195 — not gofmt'd (`],env`) — run gofmt.

## Round 2

1. daemon/internal/api/hibernate.go:183 — #1 partial: baseline = min over sweeps, but silent build started before card's first sweep enters baseline → busy card can still hibernate; `base` never reset on wake/kill (stale tree, map leak) — seed baseline at spawn/wake (Info/hook), `delete(base, id)` on wake/kill/hibernate.
2. daemon/internal/api/ui.go:158 — #3 partial / reorder: after Wake clears Hibernated, new keystrokes bypass still-draining `s.wq[id]` → typed bytes delivered before older queued ones — in pty.write also enqueue when `len(s.wq[id]) > 0` (check under s.mu).
3. daemon/internal/term/manager.go:516 — new: Hibernate timeout returns error but leaves `hibernated=true` with process alive → Write refuses ("card hibernado"), Wake fails waiting `s.done`, card bricked — on timeout reset `hibernated=false` (or force Kill + keep stub), don't emit.
Note: #3's only remaining gap is the reorder bug (item 2), so 2 = #3 partial + new bug.
