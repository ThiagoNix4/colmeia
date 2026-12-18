import { useEffect } from 'react'
import { agentStatusOf, useStore, type CardNode } from './store'
import { cardKind, defaultChatCard, sortChatCards } from './components/chatUtil'

const POLL_MS = 2500
const POLL_MAX_MS = 10_000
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
  const card = terminalCards().find((c) => c.id === id)
  if (!card || !isClaude(card)) return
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
  const cards = all
    .map((id) => st.nodes.find((n) => n.id === id))
    .filter((n): n is CardNode => !!n && n.type === 'terminal' && isClaude(n))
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
    let busy = false
    let delay = POLL_MS
    const baseline = new Map<string, number>()
    const metaSigs = new Map<string, string>()
    const prev = new Map<string, string>()
    const doneTimers = new Map<string, ReturnType<typeof setTimeout>>()

    const paused = () => document.hidden
    const schedule = (ms: number) => {
      if (dead) return
      clearTimeout(timer)
      if (paused()) return
      timer = setTimeout(() => void tick(), ms)
    }
    const kick = () => {
      if (dead) return
      delay = POLL_MS
      if (paused() || busy) return
      clearTimeout(timer)
      void tick()
    }

    const tick = async () => {
      if (dead || busy || paused()) return
      busy = true
      let changed = false
      try {
        const list = await window.canvas.pty.list()
        if (dead) return
        const st = useStore.getState()
        const curLive = st.chatLive
        if (
          list.length !== Object.keys(curLive).length ||
          list.some((i) => {
            const c = curLive[i.id]
            return !c || c.alive !== i.alive || c.hibernated !== !!i.hibernated
          })
        ) {
          changed = true
        }
        const live: Record<string, { alive: boolean; hibernated: boolean }> = {}
        for (const i of list) live[i.id] = { alive: i.alive, hibernated: !!i.hibernated }
        st.setChatLive(live)
        for (const id of Object.keys(st.chatWaking)) if (st.chatWaking[id] && !live[id]?.hibernated) st.setWaking(id, false)
        // esquece o que sobrou de cards que não existem mais
        const ids = new Set(st.nodes.map((n) => n.id))
        for (const k of [...baseline.keys()]) if (!ids.has(k)) baseline.delete(k)
        for (const k of [...metaSigs.keys()]) if (!ids.has(k)) metaSigs.delete(k)
        for (const k of [...prev.keys()]) if (!ids.has(k)) prev.delete(k)
        for (const [k, t] of doneTimers) if (!ids.has(k)) (clearTimeout(t), doneTimers.delete(k))
        const sel = selectedChat()
        // no canvas e com a janela em foco o usuário já vê os terminais: não conta como não lida
        const watching = document.hasFocus() && st.viewMode === 'canvas'
        await Promise.all(
          terminalCards().map(async (c) => {
            const lv = live[c.id]
            if (!isClaude(c) || !lv?.alive || lv.hibernated) {
              metaSigs.delete(c.id)
              st.setChatWorking(c.id, false)
              st.setChatWaiting(c.id, null)
              return
            }
            // o card aberto no chat é vigiado pelo useTranscript (mesmo estado no store): não duplica
            if (c.id === sel) {
              baseline.delete(c.id)
              metaSigs.delete(c.id)
              st.clearUnread(c.id)
              return
            }
            const r = await window.canvas.transcript.get(c.id, 0, undefined, true).catch(() => null)
            if (dead || !r) return
            const sig = `${r.found ? 1 : 0}|${r.size ?? ''}|${r.working ? 1 : 0}|${r.waiting ? 1 : 0}|${r.waitingTool ?? ''}|${r.question ?? ''}|${(r.options ?? []).join('\u0001')}|${r.waitingMulti ? 1 : 0}|${r.model ?? ''}`
            if (metaSigs.get(c.id) !== sig) {
              metaSigs.set(c.id, sig)
              changed = true
            }
            st.setChatWorking(c.id, r.working)
            st.setChatWaiting(c.id, r.waiting ? { tool: r.waitingTool ?? '', question: r.question, options: r.options ?? [], multi: r.waitingMulti } : null)
            if (!r.found || r.size == null) return
            const base = baseline.get(c.id)
            if (base == null || r.size < base) baseline.set(c.id, r.size)
            else if (r.size > base) {
              const r2 = await window.canvas.transcript.get(c.id, base).catch(() => null)
              if (dead || !r2) return
              if (r2.entries.length) changed = true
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
      if (dead) return
      delay = changed ? POLL_MS : Math.min(POLL_MAX_MS, Math.round(delay * 1.5))
      schedule(delay)
    }
    void tick()
    // ao voltar para a janela ou interagir, atualiza já e volta ao ritmo rápido
    const onVisible = () => {
      if (document.hidden) {
        clearTimeout(timer)
        return
      }
      kick()
    }
    const onFocus = () => kick()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onFocus)

    // avisos: terminou (trabalhando → parado) ou passou a esperar o usuário
    let refs: unknown[] = []
    let nodeStatusSig = ''
    for (const n of useStore.getState().nodes) if (n.type === 'terminal') nodeStatusSig += `${n.id}:${n.data.status};`
    const unsub = useStore.subscribe((s) => {
      let statusSig = ''
      for (const n of s.nodes) if (n.type === 'terminal') statusSig += `${n.id}:${n.data.status};`
      if (statusSig !== nodeStatusSig) {
        nodeStatusSig = statusSig
        kick()
      }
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
      window.removeEventListener('focus', onFocus)
      for (const t of doneTimers.values()) clearTimeout(t)
      unsub()
    }
  }, [enabled])
}
