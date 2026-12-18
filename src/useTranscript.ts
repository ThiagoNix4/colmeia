import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { TranscriptEntry } from '../electron/types'
import { agentStatusOf, useStore, type PendingMsg } from './store'

const POLL_MS = 1500
const POLL_MAX_MS = 10_000
const MAX_ENTRIES = 600
const PENDING_MS = 60_000
const PENDING_WORKING_MS = 20_000

export interface ChatEntry extends TranscriptEntry {
  /** Enviada agora pela UI e ainda não apareceu na conversa gravada. */
  pending?: boolean
  /** O envio falhou (daemon não aceitou). */
  failed?: boolean
  /** Motivo da falha de envio. */
  error?: string
  /** Marca "Conversa nova" (depois de /clear): o que vem antes é da conversa anterior. */
  divider?: boolean
}
type Pend = ChatEntry & { at: number }

const userText = (e: TranscriptEntry) => {
  const b = e.blocks.find((x) => x.kind === 'text')
  return b && b.kind === 'text' ? b.text.trim() : ''
}

/**
 * Junta as linhas da mesma mensagem do assistente (o Claude grava um bloco por linha).
 * No opencode a última mensagem é reenviada inteira com o mesmo id enquanto o agente trabalha:
 * substitui a entrada existente em vez de duplicar.
 */
function join(prev: ChatEntry[], add: ChatEntry[], replaceById = false): ChatEntry[] {
  const out = prev.slice()
  for (const e of add) {
    if (replaceById) {
      const i = out.findIndex((x) => x.id === e.id)
      if (i >= 0) out[i] = e
      else out.push(e)
      continue
    }
    const last = out[out.length - 1]
    if (e.role === 'assistant' && e.msgId && last && last.role === 'assistant' && last.msgId === e.msgId) {
      out[out.length - 1] = { ...last, blocks: [...last.blocks, ...e.blocks] }
    } else out.push(e)
  }
  return out
}
const cap = (l: ChatEntry[]) => (l.length > MAX_ENTRIES ? l.slice(l.length - MAX_ENTRIES) : l)

const toPend = (m: PendingMsg): Pend => ({ id: m.id, role: 'user', pending: !m.failed, failed: m.failed, error: m.error, at: m.at, blocks: [{ kind: 'text', text: m.text }] })
const fromPend = (p: Pend): PendingMsg => {
  const b = p.blocks[0]
  return { id: p.id, text: b && b.kind === 'text' ? b.text : '', at: p.at, failed: p.failed, ...(p.error ? { error: p.error } : {}) }
}

/** Tira o embrulho do IPC e diz se o agente simplesmente não existe mais. */
function readError(e: unknown): { gone: boolean; text: string } {
  const raw = e instanceof Error ? e.message : String(e)
  const msg = raw.replace(/^.*?Error invoking remote method '[^']*':\s*(Error:\s*)?/, '')
  if (/card encerrado|n[ãa]o encontrado/i.test(msg)) return { gone: true, text: '' }
  return { gone: false, text: 'Não consegui ler a conversa agora.' }
}

/** Lê a conversa de um card com chat completo (Claude ou opencode), incremental por offset, enquanto `active`. */
export function useTranscript(id: string | null, active: boolean) {
  const [real, setReal] = useState<ChatEntry[]>([])
  const [pending, setPending] = useState<Pend[]>(() => (id ? (useStore.getState().chatPending[id] ?? []).map(toPend) : []))
  const [found, setFound] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [gone, setGone] = useState(false)
  const [model, setModel] = useState('')
  const [hasOlder, setHasOlder] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const pendRef = useRef<Pend[]>(id ? (useStore.getState().chatPending[id] ?? []).map(toPend) : [])
  const realRef = useRef<ChatEntry[]>([])
  const idRef = useRef(id)
  idRef.current = id
  const state = useRef({ offset: 0, session: '', source: '' })
  const older = useRef({ offset: 0, loaded: false })
  const kickRef = useRef<(force?: boolean) => void>(() => {})

  // useLayoutEffect: zera a conversa do agente anterior antes do paint (sem piscar na troca)
  useLayoutEffect(() => {
    realRef.current = []
    setReal([])
    // bolhas pendentes/"Não enviada" ficam no store: voltam ao reabrir este agente
    const saved = id ? (useStore.getState().chatPending[id] ?? []).map(toPend) : []
    pendRef.current = saved
    setPending(saved)
    setModel('')
    setFound(false)
    setLoaded(false)
    setWorking(false)
    setError('')
    setGone(false)
    setHasOlder(false)
    setLoadingOlder(false)
    state.current = { offset: 0, session: '', source: '' }
    older.current = { offset: 0, loaded: false }
    if (!id || !active) return
    let dead = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let busy = false
    let delay = POLL_MS
    let lastSig = ''
    let attempted = false
    const paused = () => {
      if (document.hidden) return true
      const status = agentStatusOf(useStore.getState(), id)
      return status === 'exited' || status === 'hibernated'
    }
    const schedule = (ms: number) => {
      if (dead) return
      clearTimeout(timer)
      if (paused()) return
      timer = setTimeout(() => void tick(), ms)
    }
    const kick = (force = false) => {
      if (dead) return
      delay = POLL_MS
      if ((paused() && !force) || busy) return
      clearTimeout(timer)
      void tick(force)
    }
    kickRef.current = kick
    const setRealNow = (fn: (p: ChatEntry[]) => ChatEntry[]) => {
      realRef.current = fn(realRef.current)
      setReal(realRef.current)
    }
    /** Corta o excesso do começo; o que sobrou continua paginável a partir da 1ª entrada mantida. */
    const capKeep = (l: ChatEntry[]) => {
      const out = cap(l)
      if (out !== l) {
        const off = out[0]?.off ?? 0
        if (off > 0) {
          older.current = { offset: off, loaded: false }
          setHasOlder(true)
        }
      }
      return out
    }
    const tick = async (force = false) => {
      // pausado (card encerrado/hibernado ou janela escondida): não faz polling, mas a primeira leitura sempre acontece
      if (dead || busy || (attempted && paused() && !force)) return
      busy = true
      attempted = true
      let changed = false
      try {
        const s = state.current
        const r = await window.canvas.transcript.get(id, s.offset, s.session)
        if (dead) return
        const sig = `${r.found ? 1 : 0}|${r.source ?? ''}|${r.session}|${r.offset}|${r.working ? 1 : 0}|${r.waiting ? 1 : 0}|${r.waitingTool ?? ''}|${r.question ?? ''}|${(r.options ?? []).join('\u0001')}|${r.model ?? ''}|${r.reset ? 1 : 0}|${r.truncated ? 1 : 0}|${r.olderOffset ?? 0}`
        changed = sig !== lastSig || r.entries.length > 0 || pendRef.current.length > 0
        lastSig = sig
        const st = useStore.getState()
        setError('')
        setGone(false)
        setFound(r.found)
        setLoaded(true)
        if (r.model) setModel(r.model)
        st.setChatWaiting(id, r.waiting ? { tool: r.waitingTool ?? '', question: r.question, options: r.options ?? [], multi: r.waitingMulti } : null)
        if (r.found) {
          const prevSession = s.session
          const source = r.source || 'claude'
          // opencode reenvia a última mensagem inteira com o mesmo id enquanto trabalha: substitui, não duplica
          const replaceById = source === 'opencode'
          state.current = { offset: r.offset, session: r.session, source }
          if (r.reset) {
            const fresh = !!prevSession && prevSession !== r.session
            // /clear: a conversa anterior fica em cima, separada por "Conversa nova"
            const base = !fresh && r.truncated ? r.olderOffset ?? 0 : 0
            older.current = { offset: base, loaded: false }
            setHasOlder(base > 0)
            setRealNow((p) =>
              fresh && p.length
                ? [...p, { id: `div-${r.session}`, role: 'user' as const, blocks: [], divider: true }, ...join([], r.entries, replaceById)]
                : capKeep(join([], r.entries, replaceById))
            )
          } else {
            if (!prevSession) {
              older.current = { offset: r.truncated ? r.olderOffset ?? 0 : 0, loaded: false }
              setHasOlder(older.current.offset > 0)
            }
            if (r.entries.length) setRealNow((p) => (older.current.loaded ? join(p, r.entries, replaceById) : capKeep(join(p, r.entries, replaceById))))
          }
          // cada mensagem confirmada tira só UMA bolha pendente igual (dois "ok" seguidos não somem juntos)
          const now = Date.now()
          let pend = pendRef.current.filter((x) => x.failed || now - x.at < PENDING_MS)
          for (const e of r.entries) {
            if (e.role !== 'user') continue
            const t = userText(e)
            if (!t) continue
            const i = pend.findIndex((x) => !x.failed && userText(x) === t)
            if (i >= 0) pend = [...pend.slice(0, i), ...pend.slice(i + 1)]
          }
          if (pend.length !== pendRef.current.length) {
            pendRef.current = pend
            setPending(pend)
            st.setPendingMsgs(id, pend.map(fromPend))
          }
        }
        // a mensagem enviada ainda não apareceu na conversa gravada: segue "trabalhando" (no máx. 20 s)
        const waiting = pendRef.current.some((x) => !x.failed && Date.now() - x.at < PENDING_WORKING_MS)
        setWorking(r.working || waiting)
        st.setChatWorking(id, r.working || waiting)
      } catch (e) {
        if (!dead) {
          const er = readError(e)
          setLoaded(true)
          setGone(er.gone)
          setError(er.text)
        }
      }
      busy = false
      if (dead) return
      if (pendRef.current.some((x) => !x.failed && Date.now() - x.at < PENDING_WORKING_MS)) changed = true
      delay = changed ? POLL_MS : Math.min(POLL_MAX_MS, Math.round(delay * 1.5))
      schedule(delay)
    }
    void tick()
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
    let wasPaused = paused()
    const unsub = useStore.subscribe(() => {
      const now = paused()
      if (now === wasPaused) return
      wasPaused = now
      if (now) clearTimeout(timer)
      else kick()
    })
    return () => {
      dead = true
      clearTimeout(timer)
      kickRef.current = () => {}
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onFocus)
      unsub()
    }
  }, [id, active])

  /** Carrega mensagens anteriores (quando o daemon avisou `truncated`). */
  const loadOlder = useCallback(async () => {
    if (!id || loadingOlder || older.current.offset <= 0) return
    setLoadingOlder(true)
    const sess = state.current.session
    const from = older.current
    try {
      const r = await window.canvas.transcript.get(id, state.current.offset, sess, true, from.offset)
      // /clear (ou troca de agente) durante a carga: o resultado é de outra conversa
      if (r.older && state.current.session === sess && older.current === from) {
        realRef.current = join(r.entries, realRef.current)
        setReal(realRef.current)
        older.current = { offset: r.truncated ? r.olderOffset ?? 0 : 0, loaded: true }
        setHasOlder(older.current.offset > 0)
      }
    } catch {
      /* tenta de novo no próximo clique */
    }
    setLoadingOlder(false)
  }, [id, loadingOlder])

  /** Mostra a mensagem enviada já, antes de o Claude gravá-la. Devolve o id da bolha. */
  const addPending = useCallback(
    (text: string) => {
      const pid = `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      setWorking(true)
      if (id) useStore.getState().setChatWorking(id, true)
      pendRef.current = [...pendRef.current, { id: pid, role: 'user', pending: true, at: Date.now(), blocks: [{ kind: 'text', text }] }]
      setPending(pendRef.current)
      if (id) useStore.getState().setPendingMsgs(id, pendRef.current.map(fromPend))
      kickRef.current()
      return pid
    },
    [id]
  )
  const patchPending = useCallback(
    (pid: string, p: Partial<Pend>) => {
      if (id && idRef.current !== id) {
        // o envio terminou depois de trocar de agente: atualiza só a lista guardada daquele agente
        const st = useStore.getState()
        st.setPendingMsgs(
          id,
          (st.chatPending[id] ?? []).map((m) =>
            m.id === pid
              ? { ...m, failed: !!p.failed, ...(p.error !== undefined ? { error: p.error } : !p.failed ? { error: undefined } : {}) }
              : m
          )
        )
        return
      }
      pendRef.current = pendRef.current.map((x) => (x.id === pid ? { ...x, ...p } : x))
      setPending(pendRef.current)
      if (id) useStore.getState().setPendingMsgs(id, pendRef.current.map(fromPend))
    },
    [id]
  )
  /** O envio falhou: a bolha vira "Não enviada" com o motivo real. */
  const markFailed = useCallback(
    (pid: string, reason?: string) => {
      patchPending(pid, { failed: true, pending: false, error: reason || undefined })
      if (idRef.current === id) setWorking(false)
      if (id) useStore.getState().setChatWorking(id, false)
    },
    [id, patchPending]
  )
  const retryPending = useCallback(
    (pid: string) => {
      patchPending(pid, { failed: false, pending: true, error: undefined, at: Date.now() })
      setWorking(true)
      if (id) useStore.getState().setChatWorking(id, true)
      kickRef.current()
    },
    [id, patchPending]
  )

  /** Tenta de novo a leitura da conversa (inclusive com o card encerrado/hibernado). */
  const reload = useCallback(() => {
    setError('')
    setLoaded(false)
    kickRef.current(true)
  }, [])

  const entries: ChatEntry[] = useMemo(() => [...real, ...pending], [real, pending])
  return { entries, found, loaded, working, error, gone, model, addPending, markFailed, retryPending, hasOlder, loadingOlder, loadOlder, reload }
}
