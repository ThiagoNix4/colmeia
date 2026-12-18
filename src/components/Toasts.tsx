import { AlertTriangle, Check, Info, X } from './icons'
import { useToasts, type ToastKind } from '../toast'

const ICON: Record<ToastKind, typeof Check> = {
  ok: Check,
  erro: AlertTriangle,
  info: Info
}

/** Avisos do app no canto inferior: somem sozinhos, empilham até 3. */
export default function Toasts() {
  const toasts = useToasts((s) => s.toasts)
  const dismiss = useToasts((s) => s.dismiss)
  if (!toasts.length) return null
  return (
    <div className="toasts" aria-label="Avisos">
      {toasts.map((t) => {
        const Icon = ICON[t.kind]
        return (
          <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === 'erro' ? 'alert' : 'status'}>
            <span className="toast-icon" aria-hidden="true">
              <Icon size={15} strokeWidth={2.2} />
            </span>
            <span className="toast-text">{t.text}</span>
            <button className="toast-close" onClick={() => dismiss(t.id)} title="Fechar aviso" aria-label="Fechar aviso">
              <X size={13} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
