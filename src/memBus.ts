import { useSyncExternalStore } from 'react'
import type { MemReport } from '../electron/types'

// Última medição de RAM (push do daemon a cada ~15 s). Uma só inscrição no IPC para todos os cards.
let last: MemReport | null = null
const subs = new Set<() => void>()
let wired = false

const wire = () => {
  if (wired) return
  wired = true
  window.canvas.mem.onChange((r) => {
    last = r
    subs.forEach((f) => f())
  })
}

const subscribe = (f: () => void) => {
  wire()
  subs.add(f)
  return () => {
    subs.delete(f)
  }
}

export const useMem = () => useSyncExternalStore(subscribe, () => last)

/** MB → "850 MB" / "1,4 GB" */
export const fmtMB = (mb: number) =>
  mb >= 1024 ? `${(mb / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} GB` : `${Math.round(mb)} MB`
