import { useEffect, useRef } from 'react'
import { X } from './icons'

type Shortcut = { keys: string[]; label: string }
type Group = { title: string; items: Shortcut[] }

const GROUPS: Group[] = [
  {
    title: 'Geral',
    items: [
      { keys: ['Ctrl', '1'], label: 'Abrir o quadro' },
      { keys: ['Ctrl', '2'], label: 'Abrir o Modo Chat' },
      { keys: ['?'], label: 'Mostrar os atalhos de teclado' },
      { keys: ['Esc'], label: 'Sair do modo de criar link no quadro' }
    ]
  },
  {
    title: 'Modo Chat',
    items: [
      { keys: ['Ctrl', 'K'], label: 'Buscar agente na lista lateral' },
      { keys: ['Ctrl', 'F'], label: 'Buscar na conversa' },
      { keys: ['Enter'], label: 'Enviar a mensagem' },
      { keys: ['Shift', 'Enter'], label: 'Quebrar linha na mensagem' },
      { keys: ['F2'], label: 'Renomear o agente aberto' },
      { keys: ['Delete'], label: 'Excluir o agente aberto' },
      { keys: ['Esc'], label: 'Parar o agente ou fechar a busca' }
    ]
  },
  {
    title: 'Terminal',
    items: [
      { keys: ['Ctrl', 'Shift', 'C'], label: 'Copiar a seleção do terminal' },
      { keys: ['Ctrl', 'Shift', 'V'], label: 'Colar no terminal' },
      { keys: ['Ctrl', 'Shift', 'F'], label: 'Buscar no terminal' }
    ]
  },
  {
    title: 'Quadro',
    items: [
      { keys: ['F2'], label: 'Renomear o cartão ou a nota selecionada' },
      { keys: ['Esc'], label: 'Parar os agentes selecionados (Esc no Claude/opencode, Ctrl+C nos demais)' },
      { keys: ['Delete'], label: 'Fechar o cartão ou a nota selecionada' },
      { keys: ['Backspace'], label: 'Fechar o cartão ou a nota selecionada' },
      { keys: ['Enter'], label: 'Enviar a mensagem para vários agentes' },
      { keys: ['Shift', 'Enter'], label: 'Quebrar linha na mensagem para vários agentes' },
      { keys: ['Botão direito'], label: 'Abrir o menu do cartão, da nota, do link ou do quadro' },
      { keys: ['Ctrl', 'roda do mouse'], label: 'Dar zoom no quadro' },
      { keys: ['Botão do meio', 'arrastar'], label: 'Mover o quadro' }
    ]
  },
  {
    title: 'Menus, diálogos e edição',
    items: [
      { keys: ['↑', '↓'], label: 'Navegar pelos itens do menu' },
      { keys: ['Home', 'End'], label: 'Ir ao primeiro ou último item' },
      { keys: ['Tab'], label: 'Percorrer os itens sem sair do menu' },
      { keys: ['Enter'], label: 'Confirmar a edição ou o diálogo' },
      { keys: ['Esc'], label: 'Fechar o menu, diálogo ou cancelar a edição' }
    ]
  }
]

/** Painel "Atalhos de teclado" (tecla ? ou botão da toolbar). */
export default function ShortcutsPanel({ onClose }: { onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
        return
      }
      if (e.key !== 'Tab') return
      const list = Array.from(
        box.current?.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])') ?? []
      ).filter((el) => el.offsetParent !== null)
      if (!list.length) return
      e.preventDefault()
      const i = list.indexOf(document.activeElement as HTMLElement)
      const next = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : i < 0 ? 0 : (i + 1) % list.length
      list[next]?.focus()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      if (before && before.isConnected) before.focus()
    }
  }, [onClose])

  return (
    <div className="shortcuts-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className="shortcuts-box" role="dialog" aria-modal="true" aria-labelledby="shortcuts-title">
        <div className="shortcuts-head">
          <h3 id="shortcuts-title">Atalhos de teclado</h3>
          <button ref={closeRef} className="icon" onClick={onClose} title="Fechar (Esc)" aria-label="Fechar atalhos">
            <X size={15} />
          </button>
        </div>
        <div className="shortcuts-body">
          {GROUPS.map((g) => (
            <section key={g.title} className="shortcuts-group">
              <h4>{g.title}</h4>
              <ul>
                {g.items.map((it, i) => (
                  <li key={`${it.label}-${i}`}>
                    <span className="shortcuts-keys">
                      {it.keys.map((k) => (
                        <kbd key={k}>{k}</kbd>
                      ))}
                    </span>
                    <span>{it.label}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <p className="shortcuts-foot">Pressione <kbd>?</kbd> fora de campos de texto para abrir esta lista · <kbd>Esc</kbd> fecha.</p>
      </div>
    </div>
  )
}
