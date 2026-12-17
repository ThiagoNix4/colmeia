import { useEffect, useRef, useState } from 'react'
import { useStore, type CardNode } from '../store'
import { KIND_LABEL, cardKind } from './chatUtil'
import { AgentAvatar } from './AgentAvatar'
import { Ellipsis, LayoutGrid, Plus } from './icons'

type Live = { hibernated?: boolean; alive?: boolean }

/** Lista de agentes do workspace (Gerente primeiro) com o estado de cada um. */
export default function ChatSidebar({
  cards,
  selected,
  onSelect,
  onMenu,
  renamingId,
  onRenameDone,
  onNew
}: {
  cards: CardNode[]
  selected: string
  onSelect: (id: string) => void
  onMenu: (id: string, x: number, y: number) => void
  renamingId: string | null
  onRenameDone: (id: string, value: string | null) => void
  onNew: () => void
}) {
  const presets = useStore((s) => s.presets)
  const workspace = useStore((s) => s.workspace)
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

  const mgr = cards.filter((c) => c.data.preset === 'claude-manager')
  const workers = cards.filter((c) => c.data.preset !== 'claude-manager')

  const row = (c: CardNode) => {
    const preset = presets.find((p) => p.id === c.data.preset)
    const kind = cardKind(preset, c.data.preset)
    const lv = live[c.id]
    const hib = lv?.hibernated ?? c.data.status === 'hibernated'
    const gone = lv ? !lv.alive && !hib : c.data.status === 'exited'
    const state = gone ? 'exited' : hib ? 'hibernated' : working[c.id] ? 'working' : 'idle'
    const role = c.data.preset === 'claude-manager' ? 'Gerente' : preset?.label ?? c.data.preset
    const label = { working: 'trabalhando', idle: 'parado', hibernated: 'hibernado', exited: 'encerrado' }[state]
    const body = (
      <>
        <span className="chat-row-av">
          <AgentAvatar preset={preset} presetId={c.data.preset} size={30} />
          <i className={`chat-dot ${state}`} />
        </span>
        <span className="chat-row-body">
          {renamingId === c.id ? (
            <input
              className="title-input chat-rename"
              autoFocus
              defaultValue={c.data.title}
              onClick={(e) => e.stopPropagation()}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => onRenameDone(c.id, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
                if (e.key === 'Escape') onRenameDone(c.id, null)
              }}
            />
          ) : (
            <span className="chat-row-title">{c.data.title}</span>
          )}
          <span className="chat-row-sub">
            {label} · {role === KIND_LABEL[kind] ? role : `${role} · ${KIND_LABEL[kind]}`}
          </span>
        </span>
      </>
    )
    return (
      <div
        key={c.id}
        className={`chat-row-wrap${c.id === selected ? ' on' : ''}`}
        style={{ ['--accent' as string]: preset?.color ?? '#8b93a7' }}
        onContextMenu={(e) => {
          e.preventDefault()
          onSelect(c.id)
          onMenu(c.id, e.clientX, e.clientY)
        }}
      >
        {renamingId === c.id ? (
          <div className="chat-row on">{body}</div>
        ) : (
          <button className={`chat-row${c.id === selected ? ' on' : ''}`} onClick={() => onSelect(c.id)} title={`${c.data.title} · ${label}`}>
            {body}
          </button>
        )}
        <button
          className="icon chat-row-more"
          title="Mais ações"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            onMenu(c.id, r.left, r.bottom + 4)
          }}
        >
          <Ellipsis size={15} />
        </button>
      </div>
    )
  }

  return (
    <aside className="chat-side">
      <div className="chat-side-head">
        <span className="chat-side-ws" title="Workspace">
          <LayoutGrid size={14} />
          {workspace}
        </span>
        <button className="primary chat-new" onClick={onNew} title="Criar um novo agente">
          <Plus size={14} /> Novo agente
        </button>
      </div>
      <div className="chat-side-list">
        {mgr.length > 0 && <div className="chat-side-label">Gerente</div>}
        {mgr.map(row)}
        {workers.length > 0 && <div className="chat-side-label">Operárias</div>}
        {workers.map(row)}
        {cards.length === 0 && <div className="chat-side-empty">Nenhum agente neste workspace. Use "Novo agente" para criar o primeiro.</div>}
      </div>
    </aside>
  )
}
