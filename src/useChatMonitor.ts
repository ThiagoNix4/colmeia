import { useEffect } from 'react'
import { agentStatusOf, useStore, type CardNode } from './store'
import { cardKind, defaultChatCard, sortChatCards } from './components/chatUtil'

const POLL_MS = 2500
const POLL_HIDDEN_MS = 10_000
/** O agente precisa ficar parado por este tempo antes de avisar que terminou. */
const DONE_AFTER_MS = 5000
/** Avisos que chegam juntos viram um popup só. */
const BATCH_MS = 800

function terminalCards() {
  return useStore.getState().nodes.filter((n): n is CardNode => n.type === 'terminal')
}
const isClaude = (c: CardNode) => {
  const st = useStore.getState()
  return cardKind(st.presets.find((p) => p.id === c.data.preset), c.data.preset) === 'claude'
}
/** Agente aberto no chat agora (null no canvas). */
function selectedChat(): string | null {
  const st = useStore.getState()
  if (st.viewMode !== 'chat') return null
  const cards = sortChatCards(terminalCards())
  return (cards.find((c) => c.id === st.chatCard) ?? defaultChatCard(cards, st.presets))?.id ?? null
}

const batches: Record<'done' | 'waiting', Set<string>> = { done: new Set(), waiting: new Set() }
const batchTimers: Partial<Record<'done' | 'waiting', ReturnType<typeof setTimeout>>> = {}

/** Junta os avisos que chegam em sequência: um popup só ("3 agentes terminaram"). */
function notify(id: string, kind: 'done' | 'waiting') {
  if (document.hasFocus() || typeof Notification === 'undefined') return
  batches[kind].add(id)
  if (batchTimers[kind]) return
  batchTimers[kind] = setTimeout(() => {
    batchTimers[kind] = undefined
    const ids = [...batches[kind]]
    batches[kind].clear()
    flush(ids, kind)
  }, BATCH_MS)
}

function flush(all: string[], kind: 'done' | 'waiting') {
  if (document.hasFocus()) return
  const st = useStore.getState()
  const cards = all.map((id) => st.nodes.find((n) => n.id === id)).filter((n): n is CardNode => !!n && n.type === 'terminal')
  if (!cards.length) return
  const one = cards.length === 1 ? cards[0] : null
  const w = one ? st.chatWaiting[one.id] : undefined
  const title = one
    ? kind === 'waiting'
      ? `${one.data.title} está esperando você`
      : `${one.data.title} terminou`
    : kind === 'waiting'
      ? `${cards.length} agentes esperando você`
      : `${cards.length} agentes terminaram`
  const body = one
    ? kind === 'waiting'
      ? w?.question || 'Abra o chat para responder.'
      : 'Abra o chat para ver a resposta.'
    : kind === 'waiting'
      ? 'Abra o chat para responder.'
      : 'Abra o chat para ver as respostas.'
  try {
    // mesma tag: um popup novo substitui o anterior em vez de empilhar
    const n = new Notification(title, { body, tag: 'colmeia-notify', silent: false })
    n.onclick = () => {
      window.canvas.app.focusWindow()
      window.focus()
      const s = useStore.getState()
      s.set({ chatCard: cards[0].id })
      s.setViewMode('chat')
      n.close()
    }
  } catch {
    /* sem suporte a notificações: segue sem avisar */
  }
}

/**
 * Vigia todos os agentes Claude (mesmo fora do Modo Chat): estado vivo/dormindo, "trabalhando",
 * "esperando você", mensagens novas (badge) e avisos do sistema quando a janela não está em foco.
 * O agente aberto no chat é atualizado pelo próprio useTranscript.
 */
export function useChatMonitor(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    let dead = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const baseline = new Map<string, number>()
    const prev = new Map<string, string>()
    const doneTimers = new Map<string, ReturnType<typeof setTimeout>>()
    let busy = false

    const tick = async () => {
      busy = true
      try {
        const list = await window.canvas.pty.list()
        if (dead) return
        const st = useStore.getState()
        const live: Record<string, { alive: boolean; hibernated: boolean }> = {}
        for (const i of list) live[i.id] = { alive: i.alive, hibernated: !!i.hibernated }
        st.setChatLive(live)
        for (const id of Object.keys(st.chatWaking)) if (st.chatWaking[id] && !live[id]?.hibernated) st.setWaking(id, false)
        // esquece o que sobrou de cards que não existem mais
        const ids = new Set(st.nodes.map((n) => n.id))
        for (const k of [...baseline.keys()]) if (!ids.has(k)) baseline.delete(k)
        for (const k of [...prev.keys()]) if (!ids.has(k)) prev.delete(k)
        for (const [k, t] of doneTimers) if (!ids.has(k)) (clearTimeout(t), doneTimers.delete(k))
        const sel = selectedChat()
        // no canvas e com a janela em foco o usuário já vê os terminais: não conta como não lida
        const watching = document.hasFocus() && st.viewMode === 'canvas'
        await Promise.all(
          terminalCards().map(async (c) => {
            const lv = live[c.id]
            if (!isClaude(c) || !lv?.alive || lv.hibernated) {
              st.setChatWorking(c.id, false)
              st.setChatWaiting(c.id, null)
              return
            }
            if (c.id === sel) {
              baseline.delete(c.id)
              st.clearUnread(c.id)
              return
            }
            const r = await window.canvas.transcript.get(c.id, 0, undefined, true).catch(() => null)
            if (dead || !r) return
            st.setChatWorking(c.id, r.working)
            st.setChatWaiting(c.id, r.waiting ? { tool: r.waitingTool ?? '', question: r.question, options: r.options ?? [], multi: r.waitingMulti } : null)
            if (!r.found || r.size == null) return
            const base = baseline.get(c.id)
            if (base == null || r.size < base) baseline.set(c.id, r.size)
            else if (r.size > base) {
              const r2 = await window.canvas.transcript.get(c.id, base).catch(() => null)
              if (dead || !r2) return
              if (!r2.reset) {
                const msgs = new Set<string>()
                for (const e of r2.entries) if (e.role === 'assistant' && e.blocks.some((b) => b.kind === 'text')) msgs.add(e.msgId ?? e.id)
                if (msgs.size && !watching) useStore.getState().addUnread(c.id, msgs.size)
              }
              baseline.set(c.id, r2.offset)
            }
          })
        )
      } catch {
        /* daemon indisponível: tenta de novo */
      }
      busy = false
      if (!dead) timer = setTimeout(tick, document.hidden ? POLL_HIDDEN_MS : POLL_MS)
    }
    tick()
    // ao voltar para a janela, atualiza já em vez de esperar o intervalo lento
    const onVisible = () => {
      if (document.hidden || busy || dead) return
      clearTimeout(timer)
      void tick()
    }
    document.addEventListener('visibilitychange', onVisible)

    // avisos: terminou (trabalhando → parado) ou passou a esperar o usuário
    let refs: unknown[] = []
    const unsub = useStore.subscribe((s) => {
      const now = [s.chatWorking, s.chatWaiting, s.chatLive, s.chatWaking, s.nodes.length]
      if (refs.length === now.length && now.every((x, i) => x === refs[i])) return
      refs = now
      for (const n of s.nodes) {
        if (n.type !== 'terminal') continue
        const cur = agentStatusOf(s, n.id)
        const p = prev.get(n.id)
        prev.set(n.id, cur)
        if (!p || p === cur || !isClaude(n)) continue
        // voltou a trabalhar: cancela o aviso de "terminou" que estava esperando
        const t = doneTimers.get(n.id)
        if (t && cur !== 'alive') {
          clearTimeout(t)
          doneTimers.delete(n.id)
        }
        if (cur === 'waiting') notify(n.id, 'waiting')
        else if (p === 'working' && cur === 'alive') {
          // só avisa se continuar parado por alguns segundos (agentes alternam trabalhando/parado)
          const id = n.id
          if (t) clearTimeout(t)
          doneTimers.set(
            id,
            setTimeout(() => {
              doneTimers.delete(id)
              if (agentStatusOf(useStore.getState(), id) === 'alive') notify(id, 'done')
            }, DONE_AFTER_MS)
          )
        }
      }
    })
    return () => {
      dead = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      for (const t of doneTimers.values()) clearTimeout(t)
      unsub()
    }
  }, [enabled])
}
