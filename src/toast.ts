import { create } from 'zustand'

export type ToastKind = 'ok' | 'erro' | 'info'
export type ToastItem = { id: number; kind: ToastKind; text: string }

interface ToastState {
  toasts: ToastItem[]
  dismiss: (id: number) => void
}

const MAX_TOASTS = 3
let seq = 0
const timers = new Map<number, ReturnType<typeof setTimeout>>()

const clearTimer = (id: number) => {
  const t = timers.get(id)
  if (t) clearTimeout(t)
  timers.delete(id)
}

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  dismiss: (id) => {
    clearTimer(id)
    const cur = get().toasts
    const next = cur.filter((t) => t.id !== id)
    if (next.length !== cur.length) set({ toasts: next })
  }
}))

function push(kind: ToastKind, text: string) {
  const msg = text.trim()
  if (!msg) return
  const id = ++seq
  const cur = useToasts.getState().toasts
  const next = [...cur, { id, kind, text: msg }]
  const dropped = next.length > MAX_TOASTS ? next.splice(0, next.length - MAX_TOASTS) : []
  for (const t of dropped) clearTimer(t.id)
  useToasts.setState({ toasts: next })
  timers.set(
    id,
    setTimeout(() => useToasts.getState().dismiss(id), kind === 'erro' ? 6000 : 3500)
  )
}

export const toast = {
  ok: (text: string) => push('ok', text),
  erro: (text: string) => push('erro', text),
  info: (text: string) => push('info', text)
}
