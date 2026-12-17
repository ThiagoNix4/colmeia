import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import { confirmDelete, deleteCard, restartCard, wakeCard } from '../cardActions'
import { CLAUDE_MODELS, cardKind } from './chatUtil'
import { Crosshair, Link, Moon, Pencil, RotateCw, Sparkles, Trash2 } from './icons'

interface Props {
  id: string
  x: number
  y: number
  onClose: () => void
  onRename: () => void
  /** Só no Modo Chat: volta ao canvas e foca o card. */
  onOpenCanvas?: () => void
}

/** Menu de contexto de um agente (botão direito no canvas e no chat, "⋯" no chat). */
export default function CardMenu({ id, x, y, onClose, onRename, onOpenCanvas }: Props) {
  const node = useStore((s) => s.nodes.find((n) => n.id === id))
  const presets = useStore((s) => s.presets)
  const ref = useRef<HTMLDivElement>(null)
  const [models, setModels] = useState(false)
  const [pos, setPos] = useState({ left: x, top: y })

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  // mantém o menu dentro da janela
  useEffect(() => {
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    setPos({ left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) })
  }, [x, y, models])

  if (!node || node.type !== 'terminal') return null
  const preset = presets.find((p) => p.id === node.data.preset)
  const isClaude = cardKind(preset, node.data.preset) === 'claude'
  const status = node.data.status
  const act = (fn: () => void) => () => {
    onClose()
    fn()
  }

  return (
    <div className="edge-menu card-menu" ref={ref} style={pos} onContextMenu={(e) => e.preventDefault()}>
      <button onClick={act(onRename)}>
        <Pencil size={14} /> Renomear
      </button>
      {isClaude && status !== 'exited' && (
        <>
          <button onClick={() => setModels((m) => !m)} className={models ? 'open' : ''}>
            <Sparkles size={14} /> Trocar modelo
          </button>
          {models && (
            <div className="menu-sub">
              {CLAUDE_MODELS.map((m) => (
                <button key={m.id} onClick={act(() => void window.canvas.pty.send([id], `/model ${m.id}`))}>
                  {m.name}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {status === 'hibernated' && (
        <button onClick={act(() => void wakeCard(id))}>
          <Moon size={14} /> Acordar
        </button>
      )}
      <button onClick={act(() => void restartCard(id))}>
        <RotateCw size={14} /> Reiniciar
      </button>
      {onOpenCanvas && (
        <button onClick={act(onOpenCanvas)}>
          <Crosshair size={14} /> Abrir no canvas
        </button>
      )}
      <button
        onClick={act(() => {
          const st = useStore.getState()
          st.set({ linkFrom: id })
          if (st.viewMode === 'chat') st.setViewMode('canvas')
        })}
      >
        <Link size={14} /> Criar link
      </button>
      <div className="menu-sep" />
      <button className="danger" onClick={act(() => confirmDelete(node.data.title) && deleteCard(id))}>
        <Trash2 size={14} /> Excluir
      </button>
    </div>
  )
}
