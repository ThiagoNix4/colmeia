import { useStore } from './store'

/** Campo de texto, select ou contenteditable: atalhos globais não devem agir. */
export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null
  if (!el) return false
  if (el.closest('.xterm')) return true
  if (el.isContentEditable) return true
  if (el.closest('[contenteditable]:not([contenteditable="false"])')) return true
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

/** Foco dentro do terminal (xterm). */
export function isInsideXterm(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !!target.closest('.xterm')
}

/** Menu, popover ou diálogo aberto: atalhos globais ficam quietos. */
export function isMenuOrDialogOpen(): boolean {
  const st = useStore.getState()
  if (st.confirmAsk || st.deleteAsk) return true
  return !!document.querySelector('.confirm-back, .shortcuts-back, .pop, [role="menu"], [role="dialog"], [role="alertdialog"]')
}

/** Atalho global bloqueado por campo de texto, terminal ou menu/diálogo aberto. */
export function shouldIgnoreShortcut(e: KeyboardEvent): boolean {
  return isEditableTarget(e.target) || isInsideXterm(e.target) || isMenuOrDialogOpen()
}
