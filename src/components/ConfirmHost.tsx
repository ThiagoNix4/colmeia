import { useEffect, useRef } from 'react'
import { useStore } from '../store'
import { confirmedDelete } from '../cardActions'

/** Diálogo do app (no tema) para confirmar a exclusão de um agente. Montado uma vez no App. */
export default function ConfirmHost() {
  const ask = useStore((s) => s.deleteAsk)
  const cancel = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!ask) return
    const before = document.activeElement as HTMLElement | null
    cancel.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        useStore.getState().set({ deleteAsk: null })
      } else if (e.key === 'Tab') {
        // o foco fica preso dentro do diálogo
        const btns = box.current?.querySelectorAll<HTMLElement>('button:not([disabled])')
        if (!btns || !btns.length) return
        const first = btns[0]
        const last = btns[btns.length - 1]
        const inside = box.current?.contains(document.activeElement)
        if (!inside || (e.shiftKey && document.activeElement === first)) {
          e.preventDefault()
          ;(e.shiftKey ? last : first).focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      // devolve o foco a quem estava com ele antes de abrir
      if (before && before.isConnected) before.focus()
    }
  }, [ask])
  if (!ask) return null
  return (
    <div className="confirm-back" onMouseDown={(e) => e.target === e.currentTarget && useStore.getState().set({ deleteAsk: null })}>
      <div ref={box} className="confirm-box" role="alertdialog" aria-modal="true" aria-labelledby="confirm-t">
        <h3 id="confirm-t">Excluir "{ask.title}"?</h3>
        <p>O agente e o terminal dele serão fechados. Isso não pode ser desfeito.</p>
        <div className="confirm-actions">
          <button ref={cancel} onClick={() => useStore.getState().set({ deleteAsk: null })}>
            Cancelar
          </button>
          <button className="danger-btn" onClick={() => confirmedDelete(ask.id)}>
            Excluir
          </button>
        </div>
      </div>
    </div>
  )
}
