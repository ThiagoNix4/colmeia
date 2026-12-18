import { memo, useEffect, useRef, useState } from 'react'
import { STATUS_LABEL, useAgentStatus, useStore } from '../store'
import { KIND_LABEL, baseName, cardKind, type ChatCard } from './chatUtil'
import { AgentAvatar } from './AgentAvatar'
import { Ellipsis, LayoutGrid, Plus } from './icons'
import RenameInput from './RenameInput'

interface RowProps {
  c: ChatCard
  selected: boolean
  renaming: boolean
  menuOpen: boolean
  onSelect: (id: string) => void
  onMenu: (id: string, x: number, y: number) => void
  onRenameDone: (id: string, value: string | null) => void
}

const Row = memo(function Row({ c, selected, renaming, menuOpen, onSelect, onMenu, onRenameDone }: RowProps) {
  const preset = useStore((s) => s.presets.find((p) => p.id === c.data.preset))
  const status = useAgentStatus(c.id)
  const unread = useStore((s) => s.chatUnread[c.id] ?? 0)
  const kind = cardKind(preset, c.data.preset)
  const role = c.data.preset === 'claude-manager' ? 'Gerente' : preset?.label ?? c.data.preset
  const label = STATUS_LABEL[status]
  const dot = status === 'alive' ? 'idle' : status
  const body = (
    <>
      <span className="chat-row-av">
        <AgentAvatar preset={preset} presetId={c.data.preset} size={30} />
        <i className={`chat-dot ${dot}`} aria-hidden="true" />
      </span>
      <span className="chat-row-body">
        {renaming ? (
          <RenameInput value={c.data.title} onDone={(v) => onRenameDone(c.id, v)} />
        ) : (
          <span className="chat-row-title">{c.data.title}</span>
        )}
        <span className={`chat-row-sub st-${status}`}>
          {label} · {role === KIND_LABEL[kind] ? role : `${role} · ${KIND_LABEL[kind]}`}
        </span>
        {c.data.cwd && (
          <span className="chat-row-cwd" title={c.data.cwd}>
            {baseName(c.data.cwd)}
          </span>
        )}
        {kind !== 'claude' && (
          <span className="chat-row-tag" title="A conversa deste agente fica no terminal">
            só no terminal
          </span>
        )}
      </span>
      {unread > 0 && !selected && (
        <span className="chat-badge" aria-label={`${unread} mensagem(ns) nova(s)`}>
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </>
  )
  return (
    <div
      className={`chat-row-wrap${selected ? ' on' : ''}`}
      style={{ ['--accent' as string]: preset?.color ?? '#8f8576' }}
      onContextMenu={(e) => {
        e.preventDefault()
        onSelect(c.id)
        onMenu(c.id, e.clientX, e.clientY)
      }}
    >
      {renaming ? (
        <div className="chat-row on">{body}</div>
      ) : (
        <button className={`chat-row${selected ? ' on' : ''}`} onClick={() => onSelect(c.id)} title={`${c.data.title} · ${label}`} aria-current={selected ? 'true' : undefined}>
          {body}
        </button>
      )}
      <button
        className="icon chat-row-more"
        title="Mais ações"
        aria-label={`Mais ações para ${c.data.title}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          onMenu(c.id, r.left, r.bottom + 4)
        }}
      >
        <Ellipsis size={15} />
      </button>
    </div>
  )
})

/** Lista de agentes do espaço de trabalho (Gerente primeiro) com o estado de cada um. */
function ChatSidebar({
  cards,
  selected,
  onSelect,
  onMenu,
  renamingId,
  menuId,
  onRenameDone,
  onNew
}: {
  cards: ChatCard[]
  selected: string
  onSelect: (id: string) => void
  onMenu: (id: string, x: number, y: number) => void
  renamingId: string | null
  menuId: string | null
  onRenameDone: (id: string, value: string | null) => void
  onNew: () => void
}) {
  const workspace = useStore((s) => s.workspace)
  const [filter, setFilter] = useState('')
  const filterRef = useRef<HTMLInputElement>(null)

  // Ctrl+K (tratado no App) foca o filtro rápido
  useEffect(() => {
    const on = () => {
      filterRef.current?.focus()
      filterRef.current?.select()
    }
    window.addEventListener('colmeia:focus-filter', on)
    return () => window.removeEventListener('colmeia:focus-filter', on)
  }, [])

  const q = filter.trim().toLowerCase()
  const shown = q ? cards.filter((c) => c.data.title.toLowerCase().includes(q) || baseName(c.data.cwd || '').toLowerCase().includes(q)) : cards
  const mgr = shown.filter((c) => c.data.preset === 'claude-manager')
  const workers = shown.filter((c) => c.data.preset !== 'claude-manager')
  const row = (c: ChatCard) => (
    <Row key={c.id} c={c} selected={c.id === selected} renaming={renamingId === c.id} menuOpen={menuId === c.id} onSelect={onSelect} onMenu={onMenu} onRenameDone={onRenameDone} />
  )

  return (
    <aside className="chat-side" aria-label="Agentes">
      <div className="chat-side-head">
        <span className="chat-side-ws" title="Espaço de trabalho">
          <LayoutGrid size={14} />
          <span className="chat-side-ws-name">{workspace}</span>
        </span>
        <button className="primary chat-new" onClick={onNew} title="Criar um novo agente">
          <Plus size={14} /> Novo agente
        </button>
        {(
          <input
            ref={filterRef}
            className="chat-filter"
            value={filter}
            placeholder="Buscar agente (Ctrl+K)"
            aria-label="Buscar agente"
            title="Buscar agente (Ctrl+K)"
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setFilter('')
                e.currentTarget.blur()
              } else if (e.key === 'Enter' && shown[0]) {
                onSelect(shown[0].id)
                setFilter('')
                e.currentTarget.blur()
              }
            }}
          />
        )}
      </div>
      <div className="chat-side-list">
        {mgr.length > 0 && <div className="chat-side-label">Gerente</div>}
        {mgr.map(row)}
        {workers.length > 0 && <div className="chat-side-label">Operárias</div>}
        {workers.map(row)}
        {cards.length === 0 && <div className="chat-side-empty">Nenhum agente neste espaço de trabalho. Use "Novo agente" para criar o primeiro.</div>}
        {cards.length > 0 && shown.length === 0 && <div className="chat-side-empty">Nenhum agente com esse nome.</div>}
      </div>
    </aside>
  )
}

export default memo(ChatSidebar)
