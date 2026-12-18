import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import { Send } from './icons'
import { toast } from '../toast'
import { errorText } from '../errors'

type Target = 'selected' | 'linked' | 'all'

function BroadcastBar() {
  const [text, setText] = useState('')
  const [target, setTarget] = useState<Target>('selected')
  const [flash, setFlash] = useState('')
  // seletor retorna string estável (sem re-render a cada frame de drag)
  const key = useStore((s) => {
    const term = new Set(s.nodes.filter((n) => n.type === 'terminal').map((n) => n.id))
    const selected = s.nodes.filter((n) => n.selected && n.type === 'terminal').map((n) => n.id)
    if (target === 'all') return [...term].join(',')
    if (target === 'selected') return selected.join(',')
    const sel = new Set(s.nodes.filter((n) => n.selected).map((n) => n.id))
    const out = new Set<string>()
    for (const e of s.edges) {
      if (sel.has(e.source) && term.has(e.target)) out.add(e.target)
      if (sel.has(e.target) && term.has(e.source)) out.add(e.source)
    }
    return [...out].join(',')
  })
  const ids = useMemo(() => (key ? key.split(',') : []), [key])
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(flashTimer.current), [])

  const send = async () => {
    const t = text.trim()
    if (!t || !ids.length) return
    try {
      const sent = await window.canvas.pty.send(ids, t)
      setFlash(sent.length ? `enviado para ${sent.length} card(s)` : 'nenhum card disponível')
      clearTimeout(flashTimer.current)
      flashTimer.current = setTimeout(() => setFlash(''), 3000)
      if (sent.length) setText('')
    } catch (err) {
      toast.erro(`Não consegui enviar: ${errorText(err)}`)
    }
  }

  return (
    <footer className="broadcast">
      <select value={target} onChange={(e) => setTarget(e.target.value as Target)} aria-label="Destino da mensagem">
        <option value="selected">Selecionados</option>
        <option value="linked">Conectados aos selecionados</option>
        <option value="all">Todos</option>
      </select>
      <span className="target-count">{ids.length} alvo(s)</span>
      <textarea
        rows={1}
        value={text}
        placeholder="Mensagem para os cards… (Enter envia, Shift+Enter quebra linha)"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            void send()
          }
        }}
      />
      <button className="send-btn" disabled={!ids.length || !text.trim()} onClick={() => void send()} title="Enviar (Enter)" aria-label="Enviar (Enter)">
        <Send size={15} />
      </button>
      {flash && <span className="flash">{flash}</span>}
    </footer>
  )
}

export default memo(BroadcastBar)
