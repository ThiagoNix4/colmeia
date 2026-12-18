import { useStore } from './store'

export interface ConfirmOptions {
  title: string
  body?: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}

let seq = 0
let pending: ((ok: boolean) => void) | null = null

/** Abre o diálogo estilizado do app (ConfirmHost) e resolve true/false. */
export function askConfirm(opts: ConfirmOptions): Promise<boolean> {
  if (pending) {
    const prev = pending
    pending = null
    prev(false)
  }
  return new Promise<boolean>((resolve) => {
    pending = resolve
    useStore.getState().set({
      confirmAsk: { id: ++seq, ...opts }
    })
  })
}

export function answerConfirm(ok: boolean) {
  const ask = useStore.getState().confirmAsk
  if (!ask) return
  useStore.getState().set({ confirmAsk: null })
  const r = pending
  pending = null
  r?.(ok)
}
