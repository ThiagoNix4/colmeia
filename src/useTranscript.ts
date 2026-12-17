import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TranscriptEntry } from '../electron/types'
import { useStore } from './store'

const POLL_MS = 1500
const MAX_ENTRIES = 600
const PENDING_MS = 60_000

export interface ChatEntry extends TranscriptEntry {
  /** Enviada agora pela UI e ainda não apareceu na conversa gravada. */
  pending?: boolean
}

const userText = (e: TranscriptEntry) => {
  const b = e.blocks.find((x) => x.kind === 'text')
  return b && b.kind === 'text' ? b.text.trim() : ''
}

/** Junta as linhas da mesma mensagem do assistente (o Claude grava um bloco por linha). */
function merge(prev: TranscriptEntry[], add: TranscriptEntry[]): TranscriptEntry[] {
  const out = prev.slice()
  for (const e of add) {
    const last = out[out.length - 1]
    if (e.role === 'assistant' && e.msgId && last && last.role === 'assistant' && last.msgId === e.msgId) {
      out[out.length - 1] = { ...last, blocks: [...last.blocks, ...e.blocks] }
    } else out.push(e)
  }
  return out.length > MAX_ENTRIES ? out.slice(out.length - MAX_ENTRIES) : out
}

/** Lê a conversa de um card Claude (incremental por offset) enquanto `active`. */
export function useTranscript(id: string | null, active: boolean) {
  const [real, setReal] = useState<TranscriptEntry[]>([])
  const [pending, setPending] = useState<(ChatEntry & { at: number })[]>([])
  const [found, setFound] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [model, setModel] = useState('')
  const pendRef = useRef<(ChatEntry & { at: number })[]>([])
  const state = useRef({ offset: 0, session: '' })

  useEffect(() => {
    setReal([])
    setPending([])
    pendRef.current = []
    setModel('')
    setFound(false)
    setLoaded(false)
    setWorking(false)
    setError('')
    state.current = { offset: 0, session: '' }
    if (!id || !active) return
    let dead = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      try {
        const s = state.current
        const r = await window.canvas.transcript.get(id, s.offset, s.session)
        if (dead) return
        setError('')
        setFound(r.found)
        setLoaded(true)
        if (r.model) setModel(r.model)
        useStore.getState().setChatWorking(id, r.working)
        if (r.found) {
          state.current = { offset: r.offset, session: r.session }
          if (r.reset) setReal(merge([], r.entries))
          else if (r.entries.length) setReal((p) => merge(p, r.entries))
          const users = r.entries.filter((e) => e.role === 'user').map(userText)
          const now = Date.now()
          if (users.length || r.reset) {
            pendRef.current = pendRef.current.filter((x) => now - x.at < PENDING_MS && !users.includes(userText(x)))
            setPending(pendRef.current)
          }
        }
        // a mensagem enviada ainda não apareceu na conversa gravada: segue "trabalhando" (no máx. 20 s)
        const waiting = pendRef.current.some((x) => Date.now() - x.at < 20_000)
        setWorking(r.working || waiting)
      } catch (e) {
        if (!dead) {
          setLoaded(true)
          setError(e instanceof Error ? e.message.replace(/^.*?Error invoking remote method '[^']*':\s*(Error:\s*)?/, '') : String(e))
        }
      }
      if (!dead) timer = setTimeout(tick, POLL_MS)
    }
    tick()
    return () => {
      dead = true
      clearTimeout(timer)
    }
  }, [id, active])

  /** Mostra a mensagem enviada já, antes de o Claude gravá-la. */
  const addPending = useCallback((text: string) => {
    setWorking(true)
    pendRef.current = [...pendRef.current, { id: `local-${Date.now()}`, role: 'user', pending: true, at: Date.now(), blocks: [{ kind: 'text', text }] }]
    setPending(pendRef.current)
  }, [])

  const entries: ChatEntry[] = useMemo(() => [...real, ...pending], [real, pending])
  return { entries, found, loaded, working, error, model, addPending }
}
