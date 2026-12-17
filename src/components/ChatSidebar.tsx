import { useEffect, useRef, useState } from 'react'
import { useStore, type CardNode } from '../store'
import { KIND_LABEL, cardKind } from './chatUtil'

type Live = { hibernated?: boolean; alive?: boolean }

/** Lista de agentes do workspace (Gerente primeiro) com o estado de cada um. */
export default function ChatSidebar({ cards, selected, onSelect }: { cards: CardNode[]; selected: string; onSelect: (id: string) => void }) {
  const presets = useStore((s) => s.presets)
  const working = useStore((s) => s.chatWorking)
  const [live, setLive] = useState<Record<string, Live>>({})
  const cardsRef = useRef(cards)
  cardsRef.current = cards
  const selRef = useRef(selected)
  selRef.current = selected

  // Estado real dos cards (o canvas escondido pode estar desatualizado) e "trabalhando" dos demais agentes Claude.
  useEffect(() => {
    let dead = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      try {
        const list = await window.canvas.pty.list()
        if (dead) return
        const m: Record<string, Live> = {}
        for (const i of list) m[i.id] = { hibernated: i.hibernated, alive: i.alive }
        setLive(m)
        const st = useStore.getState()
        await Promise.all(
          cardsRef.current.map(async (c) => {
            if (c.id === selRef.current) return // o chat aberto atualiza o próprio
            const kind = cardKind(st.presets.find((p) => p.id === c.data.preset), c.data.preset)
            if (kind !== 'claude' || !m[c.id]?.alive) return st.setChatWorking(c.id, false)
            const r = await window.canvas.transcript.get(c.id, 0, undefined, true).catch(() => null)
            if (!dead && r) st.setChatWorking(c.id, r.working)
          })
        )
      } catch {
        /* daemon indisponível: tenta de novo */
      }
      if (!dead) timer = setTimeout(tick, 3000)
    }
    tick()
    return () => {
      dead = true
      clearTimeout(timer)
    }
  }, [])

  return (
    <aside className="chat-side">
      <div className="chat-side-title">Agentes</div>
      <div className="chat-side-list">
        {cards.map((c) => {
          const preset = presets.find((p) => p.id === c.data.preset)
          const kind = cardKind(preset, c.data.preset)
          const lv = live[c.id]
          const hib = lv?.hibernated ?? c.data.status === 'hibernated'
          const gone = lv ? !lv.alive && !hib : c.data.status === 'exited'
          const state = gone ? 'exited' : hib ? 'hibernated' : working[c.id] ? 'working' : 'idle'
          const role = c.data.preset === 'claude-manager' ? 'Gerente' : preset?.label ?? c.data.preset
          const label = { working: 'trabalhando', idle: 'parado', hibernated: 'hibernado', exited: 'encerrado' }[state]
          return (
            <button
              key={c.id}
              className={`chat-row${c.id === selected ? ' on' : ''}`}
              onClick={() => onSelect(c.id)}
              style={{ ['--accent' as string]: preset?.color ?? '#8b93a7' }}
              title={`${c.data.title} · ${label}`}
            >
              <i className={`chat-dot ${state}`} />
              <span className="chat-row-body">
                <span className="chat-row-title">{c.data.title}</span>
                <span className="chat-row-sub">
                  {role} · {KIND_LABEL[kind]}
                </span>
              </span>
            </button>
          )
        })}
        {cards.length === 0 && <div className="chat-side-empty">Nenhum agente neste workspace. Crie um pelo menu Agentes.</div>}
      </div>
    </aside>
  )
}
