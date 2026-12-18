import { useEffect } from 'react'
import { agentStatusOf, useStore, type AgentStatus, type CardNode } from './store'
import { cardKind, defaultChatCard, hasFullChat, sortChatCards } from './components/chatUtil'
import { notificationsEnabled } from './notifySettings'

const POLL_MS = 2500
const POLL_MAX_MS = 5000
/** Com a janela minimizada/oculta o monitor continua ativo (avisos do sistema), mas mais devagar. */
const HIDDEN_POLL_MS = 15000
/** O agente precisa ficar parado por este tempo antes de avisar que terminou. */
const DONE_AFTER_MS = 5000
/** Avisos que chegam juntos viram um popup só. */
const BATCH_MS = 800
/** Espera um pouco antes de avisar saída: fechar o card pelo usuário não gera aviso. */
const EXIT_NOTIFY_MS = 400
/** Saída recente no terminal conta como "trabalhando" para provedores sem conversa (codex, gemini, shell…). */
const WORK_MS = 4500

type NotifyKind = 'done' | 'waiting' | 'error'

function terminalCards() {
  return useStore.getState().nodes.filter((n): n is CardNode => n.type === 'terminal')
}
const kindOf = (c: CardNode) => {
  const st = useStore.getState()
  return cardKind(st.presets.find((p) => p.id === c.data.preset), c.data.preset)
}
/** Tem conversa completa no Modo Chat (transcript): Claude e opencode. */
const hasChat = (c: CardNode) => hasFullChat(kindOf(c))
/** Agente aberto no chat agora (null no canvas). */
function selectedChat(): string | null {
  const st = useStore.getState()
  if (st.viewMode !== 'chat') return null
  const cards = sortChatCards(terminalCards())
  return (cards.find((c) => c.id === st.chatCard) ?? defaultChatCard(cards, st.presets))?.id ?? null
}
/** Usuário está vendo este agente com o app em foco: chat aberto nele ou quadro visível. */
function userWatchingCard(id: string): boolean {
  if (!document.hasFocus()) return false
  return useStore.getState().viewMode === 'canvas' || selectedChat() === id
}

const batches: Record<NotifyKind, Set<string>> = { done: new Set(), waiting: new Set(), error: new Set() }
const batchTimers: Partial<Record<NotifyKind, ReturnType<typeof setTimeout>>> = {}

/** Junta os avisos que chegam em sequência: um popup só ("3 agentes terminaram"). */
function notify(id: string, kind: NotifyKind) {
  if (!notificationsEnabled()) return
  const card = terminalCards().find((c) => c.id === id)
  if (!card) return
  // Se o usuário está com o agente aberto no chat ou vendo o quadro em foco, ele já está olhando.
  if (userWatchingCard(id)) return
  batches[kind].add(id)
  if (batchTimers[kind]) return
  batchTimers[kind] = setTimeout(() => {
    try {
      const ids = [...batches[kind]]
      flush(ids, kind)
    } finally {
      batches[kind].clear()
      batchTimers[kind] = undefined
    }
  }, BATCH_MS)
}

function waitingDescription(id: string): string {
  const st = useStore.getState()
  const b = st.chatBlocked[id]
  if (b?.kind === 'trust') return 'Ele está pedindo para confirmar se você confia nesta pasta no terminal.'
  if (b?.kind === 'menu') return 'Ele está com um menu aberto esperando sua resposta no terminal.'
  const w = st.chatWaiting[id]
  if (w?.question) return w.question
  if (b?.kind === 'permission') return 'Ele está pedindo uma permissão no terminal.'
  return 'Abra o cartão para responder.'
}

function flush(all: string[], kind: NotifyKind) {
  if (typeof Notification === 'undefined') return
  const st = useStore.getState()
  const cards = all
    .map((id) => st.nodes.find((n) => n.id === id))
    .filter((n): n is CardNode => !!n && n.type === 'terminal')
  if (!cards.length) return
  const one = cards.length === 1 ? cards[0] : null
  if (one && userWatchingCard(one.id)) return
  const title = one
    ? kind === 'waiting'
      ? `${one.data.title} está esperando você`
      : kind === 'error'
        ? `${one.data.title} encerrou com erro`
        : `${one.data.title} terminou`
    : kind === 'waiting'
      ? `${cards.length} agentes esperando você`
      : kind === 'error'
        ? `${cards.length} agentes encerraram com erro`
        : `${cards.length} agentes terminaram`
  const body = one
    ? kind === 'waiting'
      ? waitingDescription(one.id)
      : kind === 'error'
        ? `O agente parou com erro${one.data.exitCode != null ? ` (código ${one.data.exitCode})` : ''}. Abra o cartão para ver o terminal.`
        : 'Abra o cartão ou o chat para ver a resposta.'
    : kind === 'waiting'
      ? 'Abra o cartão para responder.'
      : kind === 'error'
        ? 'Abra os cartões para ver o terminal.'
        : 'Abra o chat ou o cartão para ver as respostas.'
  try {
    const first = cards[0]
    // tag por tipo (e por card quando é um só): um aviso novo não apaga o de outro tipo
    const n = new Notification(title, { body, tag: `colmeia-${kind}-${one ? one.id : 'batch'}`, silent: false })
    n.onclick = () => {
      window.canvas.app.focusWindow()
      window.focus()
      if (useStore.getState().nodes.some((x) => x.id === first.id)) {
        const s = useStore.getState()
        s.set({ chatCard: first.id })
        s.setViewMode('chat')
      }
      n.close()
    }
  } catch {
    /* sem suporte a notificações: segue sem avisar */
  }
}

/**
 * Vigia todos os agentes (Claude, opencode, Codex, Gemini, shell) mesmo fora do Modo Chat:
 * estado vivo/trabalhando/esperando/encerrou, mensagens novas (badge) e avisos do sistema.
 * Não pausa com a janela minimizada (em ritmo mais leve). O agente aberto no chat é atualizado pelo useTranscript.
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
    const prev = new Map<string, AgentStatus>()
    const doneTimers = new Map<string, ReturnType<typeof setTimeout>>()
    const exitTimers = new Map<string, ReturnType<typeof setTimeout>>()

    const schedule = (ms: number) => {
      if (dead) return
      clearTimeout(timer)
      timer = setTimeout(() => void tick(), ms)
    }
    const kick = () => {
      if (dead) return
      if (document.hidden) {
        // oculto: não foge do ritmo leve (avisos continuam, só que a cada HIDDEN_POLL_MS)
        delay = HIDDEN_POLL_MS
        if (!busy) schedule(HIDDEN_POLL_MS)
        return
      }
      delay = POLL_MS
      if (busy) return
      clearTimeout(timer)
      void tick()
    }

    const tick = async () => {
      if (dead || busy) return
      busy = true
      let changed = false
      let gotList = false
      try {
        const list = await window.canvas.pty.list()
        if (dead) return
        gotList = true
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

        // estado de tela (trust/menu/permissão) para todos e "trabalhando" dos provedores sem conversa
        const byId = new Map(list.map((i) => [i.id, i]))
        const now = Date.now()
        for (const c of terminalCards()) {
          const info = byId.get(c.id)
          if (!info) continue
          const prevKind = st.chatBlocked[c.id]?.kind
          const nextKind = info.waiting ? (info.waitingKind === 'trust' ? 'trust' : info.waitingKind === 'menu' ? 'menu' : 'permission') : undefined
          if (prevKind !== nextKind) changed = true
          if (nextKind) st.setChatBlocked(c.id, { kind: nextKind as 'trust' | 'menu' | 'permission' })
          else st.setChatBlocked(c.id, null)
          if (!hasChat(c)) {
            const active = info.alive && !info.hibernated && !!info.lastActive && now - info.lastActive < WORK_MS
            if (!!st.chatWorking[c.id] !== active) changed = true
            st.setChatWorking(c.id, active)
            if (c.data.status === 'exited' || info.hibernated) st.setChatWaiting(c.id, null)
          }
        }

        // esquece o que sobrou de cards que não existem mais
        const ids = new Set(st.nodes.map((n) => n.id))
        for (const k of [...baseline.keys()]) if (!ids.has(k)) baseline.delete(k)
        for (const k of [...metaSigs.keys()]) if (!ids.has(k)) metaSigs.delete(k)
        for (const k of [...prev.keys()]) if (!ids.has(k)) prev.delete(k)
        for (const [k, t] of doneTimers) if (!ids.has(k)) (clearTimeout(t), doneTimers.delete(k))
        for (const [k, t] of exitTimers) if (!ids.has(k)) (clearTimeout(t), exitTimers.delete(k))
        // janela minimizada: o monitor também vigia o agente aberto no chat (o useTranscript pausa quando oculto)
        const sel = document.hidden ? null : selectedChat()
        // no canvas e com a janela em foco o usuário já vê os terminais: não conta como não lida
        const watching = document.hasFocus() && st.viewMode === 'canvas'
        await Promise.all(
          terminalCards().map(async (c) => {
            const lv = live[c.id]
            if (!hasChat(c)) {
              metaSigs.delete(c.id)
              return
            }
            if (!lv?.alive || lv.hibernated) {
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
            // "esperando você" só vale para o Claude; opencode usa a conversa só para trabalhar/parado
            st.setChatWaiting(c.id, kindOf(c) === 'claude' && r.waiting ? { tool: r.waitingTool ?? '', question: r.question, options: r.options ?? [], multi: r.waitingMulti } : null)
            // no opencode o "tamanho" é a quantidade de mensagens já lidas (offset)
            const size = r.size ?? (r.source === 'opencode' ? r.offset : undefined)
            if (!r.found || size == null) return
            const base = baseline.get(c.id)
            if (base == null || size < base) baseline.set(c.id, size)
            else if (size > base) {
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
      if (gotList) {
        // semeia o status só depois do primeiro tick: cards que já estavam esperando/encerrados não viram aviso
        const cur = useStore.getState()
        const aliveIds = new Set<string>()
        for (const n of cur.nodes) {
          if (n.type !== 'terminal') continue
          aliveIds.add(n.id)
          if (!prev.has(n.id)) prev.set(n.id, agentStatusOf(cur, n.id))
        }
        for (const k of [...prev.keys()]) if (!aliveIds.has(k)) prev.delete(k)
      }
      delay = changed ? POLL_MS : Math.min(POLL_MAX_MS, Math.round(delay * 1.5))
      if (document.hidden) delay = Math.max(delay, HIDDEN_POLL_MS)
      schedule(delay)
    }
    void tick()
    // ao voltar para a janela ou interagir, atualiza já e volta ao ritmo rápido; oculta, desacelera
    const onVisible = () => {
      if (document.hidden) {
        delay = HIDDEN_POLL_MS
        if (!busy) schedule(HIDDEN_POLL_MS)
        return
      }
      kick()
    }
    const onFocus = () => kick()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onFocus)

    // avisos: terminou (trabalhando → parado), esperando você (chat ou tela) ou encerrou com erro
    let lastSig = ''
    let lastMaps: unknown[] = []
    const unsub = useStore.subscribe((s) => {
      let sig = ''
      for (const n of s.nodes) if (n.type === 'terminal') sig += `${n.id}:${n.data.status}:${n.data.exitCode};`
      const maps: unknown[] = [s.chatWorking, s.chatWaiting, s.chatBlocked, s.chatLive, s.chatWaking]
      const sameMaps = maps.length === lastMaps.length && maps.every((x, i) => x === lastMaps[i])
      if (sig === lastSig && sameMaps) return
      const statusesChanged = sig !== lastSig
      lastSig = sig
      lastMaps = maps
      if (statusesChanged) kick()
      const aliveIds = new Set(s.nodes.map((n) => n.id))
      for (const k of [...prev.keys()]) if (!aliveIds.has(k)) prev.delete(k)
      for (const n of s.nodes) {
        if (n.type !== 'terminal') continue
        const p = prev.get(n.id)
        if (p === undefined) continue // ainda sem status semeado (primeiro tick/bootstrap)
        const cur = agentStatusOf(s, n.id)
        if (p === cur) continue
        prev.set(n.id, cur)
        // voltou a andar: cancela o aviso de "terminou" que estava esperando
        const t = doneTimers.get(n.id)
        if (t && cur !== 'alive') {
          clearTimeout(t)
          doneTimers.delete(n.id)
        }
        if (cur === 'waiting') {
          notify(n.id, 'waiting')
        } else if (p === 'working' && cur === 'alive') {
          // só provedores com detecção de trabalho confiável (conversa completa: Claude e opencode); os demais usam heurística de saída
          if (!hasChat(n)) continue
          const id = n.id
          if (t) clearTimeout(t)
          doneTimers.set(
            id,
            setTimeout(() => {
              doneTimers.delete(id)
              if (agentStatusOf(useStore.getState(), id) === 'alive') notify(id, 'done')
            }, DONE_AFTER_MS)
          )
        } else if (cur === 'exited') {
          const id = n.id
          const code = n.data.exitCode
          const et = exitTimers.get(id)
          if (et) clearTimeout(et)
          exitTimers.set(
            id,
            setTimeout(() => {
              exitTimers.delete(id)
              const st = useStore.getState()
              const node = st.nodes.find((x) => x.id === id)
              if (!node || node.type !== 'terminal' || agentStatusOf(st, id) !== 'exited') return
              if (code === 0) notify(id, 'done')
              else notify(id, 'error')
            }, EXIT_NOTIFY_MS)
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
      for (const t of exitTimers.values()) clearTimeout(t)
      for (const kind of ['done', 'waiting', 'error'] as const) {
        if (batchTimers[kind]) {
          clearTimeout(batchTimers[kind])
          batchTimers[kind] = undefined
        }
        batches[kind].clear()
      }
      unsub()
    }
  }, [enabled])
}
