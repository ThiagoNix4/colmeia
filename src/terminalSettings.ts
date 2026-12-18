import { useSyncExternalStore } from 'react'

export const TERM_FONT_KEY = 'colmeia.term.fontSize'
export const WEBGL_KEY = 'colmeia.webgl'
export const MIN_FONT_SIZE = 12
export const MAX_FONT_SIZE = 18
export const DEFAULT_FONT_SIZE = 14

export type TermSettings = { fontSize: number; webgl: boolean }

const clampFont = (n: number) => (Number.isFinite(n) ? Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(n))) : DEFAULT_FONT_SIZE)

function readSettings(): TermSettings {
  let fontSize = DEFAULT_FONT_SIZE
  let webgl = true
  try {
    const raw = parseInt(localStorage.getItem(TERM_FONT_KEY) ?? '', 10)
    if (Number.isFinite(raw)) fontSize = clampFont(raw)
    // WebGL ligado por padrão (opt-out: colmeia.webgl = '0')
    webgl = localStorage.getItem(WEBGL_KEY) !== '0'
  } catch {
    /* sem localStorage: usa os padrões */
  }
  return { fontSize, webgl }
}

let current: TermSettings = readSettings()
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((f) => f())

export const getTermSettings = () => current

const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function setTermFontSize(n: number) {
  const fontSize = clampFont(n)
  if (fontSize === current.fontSize) return
  current = { ...current, fontSize }
  try {
    localStorage.setItem(TERM_FONT_KEY, String(fontSize))
  } catch {
    /* vale só nesta sessão */
  }
  emit()
}

export function setTermWebgl(on: boolean) {
  if (on === current.webgl) return
  current = { ...current, webgl: on }
  try {
    localStorage.setItem(WEBGL_KEY, on ? '1' : '0')
  } catch {
    /* vale só nesta sessão */
  }
  emit()
}

export const useTermSettings = () => useSyncExternalStore(subscribe, getTermSettings, getTermSettings)
