import { useSyncExternalStore } from 'react'

/** Preferência de avisos do sistema (terminou, pediu permissão, encerrou com erro). */
const KEY = 'colmeia.notifications.enabled'
const listeners = new Set<() => void>()

function load(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0'
  } catch {
    return true
  }
}

let enabled = load()

export const notificationsEnabled = () => enabled

export function setNotificationsEnabled(on: boolean) {
  enabled = on
  try {
    localStorage.setItem(KEY, on ? '1' : '0')
  } catch {
    /* sem localStorage: vale nesta sessão */
  }
  for (const fn of listeners) fn()
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Hook React para a opção das Configurações. */
export function useNotificationsEnabled(): boolean {
  return useSyncExternalStore(subscribe, notificationsEnabled, notificationsEnabled)
}
