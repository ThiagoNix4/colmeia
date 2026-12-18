import { useEffect, useRef } from 'react'

/**
 * Campo de renomear título. Pega o foco depois que o menu que o abriu fechou e ignora um blur logo no
 * início (o menu desmontando devolve o foco ao corpo da página), senão o campo some na hora.
 */
export default function RenameInput({
  value,
  className = 'title-input',
  onDone
}: {
  value: string
  className?: string
  /** texto novo, ou null se cancelou (Esc) */
  onDone: (v: string | null) => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  const born = useRef(Date.now())
  const done = useRef(false)
  const blurTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const finish = (v: string | null) => {
    if (done.current) return
    done.current = true
    onDone(v)
  }
  useEffect(() => {
    born.current = Date.now()
    const grab = () => {
      const el = ref.current
      if (!el || done.current) return
      if (document.activeElement !== el) {
        el.focus()
        el.select()
      }
    }
    grab()
    const raf = requestAnimationFrame(grab)
    const t1 = setTimeout(grab, 60)
    const t2 = setTimeout(grab, 180)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(t1)
      clearTimeout(t2)
      clearTimeout(blurTimer.current)
    }
  }, [])
  return (
    <input
      ref={ref}
      className={className}
      aria-label="Novo nome"
      defaultValue={value}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onBlur={(e) => {
        if (Date.now() - born.current < 250) {
          const el = e.currentTarget
          clearTimeout(blurTimer.current)
          blurTimer.current = setTimeout(() => {
            if (!done.current && el.isConnected) el.focus()
          }, 0)
          return
        }
        finish(e.target.value)
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') finish(e.currentTarget.value)
        else if (e.key === 'Escape') finish(null)
      }}
    />
  )
}
