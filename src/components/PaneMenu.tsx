import { useEffect, useRef, useState } from 'react'
import { Crosshair, LayoutGrid, Plus, StickyNote } from './icons'
import { useMenuNav } from './menuNav'

interface Props {
  x: number
  y: number
  onClose: () => void
  onNewAgent: () => void
  onNewNote: () => void
  onTidy: () => void
  onFit: () => void
}

/** Menu do botão direito no fundo do canvas. */
export default function PaneMenu({ x, y, onClose, onNewAgent, onNewNote, onTidy, onFit }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  useMenuNav(ref, onClose)

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [onClose])

  useEffect(() => {
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    setPos({ left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) })
  }, [x, y])

  const act = (fn: () => void) => () => {
    onClose()
    fn()
  }

  return (
    <div
      className="edge-menu pane-menu"
      ref={ref}
      role="menu"
      aria-label="Ações do quadro"
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button role="menuitem" onClick={act(onNewAgent)} title="Criar um agente novo neste ponto do quadro">
        <Plus size={14} /> Novo agente aqui
      </button>
      <button role="menuitem" onClick={act(onNewNote)} title="Criar uma nota nova neste ponto do quadro">
        <StickyNote size={14} /> Nova nota aqui
      </button>
      <div className="menu-sep" role="separator" />
      <button role="menuitem" onClick={act(onTidy)} title="Organizar os cartões e notas numa grade">
        <LayoutGrid size={14} /> Organizar
      </button>
      <button role="menuitem" onClick={act(onFit)} title="Ajustar o zoom para mostrar tudo">
        <Crosshair size={14} /> Ajustar à tela
      </button>
    </div>
  )
}
