import { useEffect, useRef, type RefObject } from 'react'

/**
 * Navegação de menu de contexto: foco no primeiro item ao abrir, setas/Home/End,
 * Esc fecha e o foco volta para quem estava focado antes.
 */
export function useMenuNav(ref: RefObject<HTMLElement | null>, onClose: () => void) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    const root = ref.current
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const items = () =>
      Array.from(
        root?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled]), [role="menuitemcheckbox"]:not([disabled]), [role="menuitemradio"]:not([disabled])') ?? []
      ).filter((el) => el.offsetParent !== null)
    const first = items()[0]
    first?.focus()

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeRef.current()
        return
      }
      if (e.key === 'Tab') {
        // o foco fica preso dentro do menu aberto
        const list = items()
        if (!list.length) {
          e.preventDefault()
          return
        }
        e.preventDefault()
        e.stopPropagation()
        const i = list.indexOf(document.activeElement as HTMLElement)
        let next = 0
        if (e.shiftKey) next = i <= 0 ? list.length - 1 : i - 1
        else next = i < 0 ? 0 : (i + 1) % list.length
        list[next]?.focus()
        return
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
      const list = items()
      if (!list.length) return
      e.preventDefault()
      e.stopPropagation()
      const i = list.indexOf(document.activeElement as HTMLElement)
      let next = 0
      if (e.key === 'ArrowDown') next = i < 0 ? 0 : (i + 1) % list.length
      else if (e.key === 'ArrowUp') next = i <= 0 ? list.length - 1 : i - 1
      else if (e.key === 'Home') next = 0
      else if (e.key === 'End') next = list.length - 1
      list[next]?.focus()
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      if (before && before.isConnected) before.focus()
    }
  }, [ref])
}
