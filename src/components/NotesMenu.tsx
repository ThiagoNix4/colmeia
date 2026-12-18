import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { NoteCard } from '../../electron/types'
import { useStore } from '../store'
import { toast } from '../toast'
import { errorText } from '../errors'
import { useMenuNav } from './menuNav'
import { BookOpen, ChevronDown, FolderOpen, Loader2, RefreshCw } from './icons'
import './NotesMenu.css'

/** Monta a navegação de menu só enquanto o popover está aberto. */
function MenuNavBridge({ menuRef, onClose }: { menuRef: RefObject<HTMLDivElement | null>; onClose: () => void }) {
  useMenuNav(menuRef, onClose)
  return null
}

type ClosedNote = { title: string; file: string }

const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p

/** Menu de notas: lista as notas fechadas do vault da pasta de notas para reabrir e abre a pasta. */
export default function NotesMenu() {
  const workspace = useStore((s) => s.workspace)
  const [open, setOpen] = useState(false)
  const [closed, setClosed] = useState<ClosedNote[] | null>(null)
  const [busy, setBusy] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const pop = useRef<HTMLDivElement>(null)

  const refresh = useCallback(async () => {
    try {
      const list = await window.canvas.notes.closed(workspace)
      setClosed(Array.isArray(list) ? list : [])
    } catch (err) {
      setClosed([])
      toast.erro(`Não consegui listar as notas fechadas: ${errorText(err)}`)
    }
  }, [workspace])

  useEffect(() => {
    if (!open) return
    setClosed(null)
    void refresh()
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open, refresh])

  const openFolder = async () => {
    try {
      await window.canvas.notes.openFolder(workspace)
      setOpen(false)
    } catch (err) {
      toast.erro(`Não consegui abrir a pasta das notas: ${errorText(err)}`)
    }
  }

  const reopen = async (n: ClosedNote) => {
    if (busy) return
    setBusy(n.file)
    try {
      const card = await window.canvas.notes.reopen(workspace, n.file)
      window.dispatchEvent(new CustomEvent<NoteCard>('colmeia:reopen-note', { detail: card }))
      toast.ok(`Nota "${card.title}" reaberta`)
      setOpen(false)
    } catch (err) {
      toast.erro(`Não consegui reabrir a nota: ${errorText(err)}`)
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="notes-menu" ref={root}>
      <button
        className="tool-btn"
        onClick={() => setOpen((o) => !o)}
        title="Notas fechadas e pasta das notas"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <BookOpen size={16} />
        <span className="lbl">Notas</span>
        <ChevronDown size={13} />
      </button>
      {open && (
        <>
          <MenuNavBridge menuRef={pop} onClose={() => setOpen(false)} />
          <div className="pop notes-menu-pop" role="menu" aria-label="Notas salvas" ref={pop}>
          <div className="notes-menu-head">
            <span>Reabrir nota</span>
            <button
              className="icon"
              role="menuitem"
              onClick={() => void refresh()}
              title="Atualizar lista"
              aria-label="Atualizar lista"
            >
              <RefreshCw size={13} />
            </button>
          </div>
          {closed === null && <div className="notes-menu-empty">Carregando…</div>}
          {closed !== null && closed.length === 0 && (
            <div className="notes-menu-empty">Nenhuma nota fechada na pasta das notas.</div>
          )}
          {closed !== null && closed.length > 0 && (
            <div className="notes-menu-list">
              {closed.map((n) => (
                <div key={n.file} className="notes-menu-row" title={n.file}>
                  <span className="notes-menu-text">
                    <span className="notes-menu-title">{n.title}</span>
                    <span className="notes-menu-file">{baseName(n.file)}</span>
                  </span>
                  <button className="ghost" role="menuitem" disabled={!!busy} onClick={() => void reopen(n)}>
                    {busy === n.file ? <Loader2 size={13} className="spin" /> : 'Reabrir'}
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="menu-sep" />
          <button className="notes-menu-folder" role="menuitem" onClick={() => void openFolder()}>
            <FolderOpen size={14} /> Abrir pasta das notas
          </button>
          </div>
        </>
      )}
    </div>
  )
}
