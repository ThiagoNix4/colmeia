import { useEffect, useRef } from 'react'
import { useStore } from '../store'
import { confirmedDelete } from '../cardActions'
import { answerConfirm } from '../confirm'

/** Diálogos do app (no tema): exclusão de agente e confirmações em geral. Montado uma vez no App. */
export default function ConfirmHost() {
  const deleteAsk = useStore((s) => s.deleteAsk)
  const confirmAsk = useStore((s) => s.confirmAsk)
  const open = !!(deleteAsk || confirmAsk)
  const cancel = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)

  const cancelDialog = () => {
    const st = useStore.getState()
    if (st.deleteAsk) st.set({ deleteAsk: null })
    else answerConfirm(false)
  }

  useEffect(() => {
    if (!open) return
    const before = document.activeElement as HTMLElement | null
    cancel.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        cancelDialog()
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
  }, [open])

  if (!open) return null
  const title = deleteAsk ? `Excluir "${deleteAsk.title}"?` : confirmAsk!.title
  const body = deleteAsk
    ? 'O agente e o terminal dele serão fechados. Isso não pode ser desfeito.'
    : confirmAsk!.body
  const confirmLabel = deleteAsk ? 'Excluir' : confirmAsk!.confirmLabel ?? 'Confirmar'
  const cancelLabel = deleteAsk ? 'Cancelar' : confirmAsk!.cancelLabel ?? 'Cancelar'
  const danger = deleteAsk ? true : !!confirmAsk!.danger

  const confirm = () => {
    if (deleteAsk) confirmedDelete(deleteAsk.id)
    else answerConfirm(true)
  }

  return (
    <div className="confirm-back" onMouseDown={(e) => e.target === e.currentTarget && cancelDialog()}>
      <div ref={box} className="confirm-box" role="alertdialog" aria-modal="true" aria-labelledby="confirm-t" aria-describedby={body ? 'confirm-b' : undefined}>
        <h3 id="confirm-t">{title}</h3>
        {body && <p id="confirm-b">{body}</p>}
        <div className="confirm-actions">
          <button ref={cancel} onClick={cancelDialog}>
            {cancelLabel}
          </button>
          <button className={danger ? 'danger-btn' : 'primary'} onClick={confirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
