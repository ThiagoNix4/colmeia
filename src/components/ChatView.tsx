import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { TranscriptBlock } from '../../electron/types'
import { useStore, type CardNode } from '../store'
import { useTranscript, type ChatEntry } from '../useTranscript'
import { ChevronDown, Send, SquareTerminal } from './icons'
import Markdown from './Markdown'
import ChatSidebar from './ChatSidebar'
import { KIND_LABEL, cardKind, defaultChatCard, sortChatCards } from './chatUtil'

// Modelos do Claude Code (mesmos ids do Provider Hub: claudeModels no daemon).
const CLAUDE_MODELS: { id: string; name: string }[] = [
  { id: 'opus', name: 'Claude Opus' },
  { id: 'sonnet', name: 'Claude Sonnet' },
  { id: 'haiku', name: 'Claude Haiku' }
]

type ToolUse = Extract<TranscriptBlock, { kind: 'tool_use' }>
type ToolResult = Extract<TranscriptBlock, { kind: 'tool_result' }>
type Item =
  | { kind: 'msg'; key: string; role: 'user' | 'assistant'; text: string; pending?: boolean }
  | { kind: 'tools'; key: string; tools: { use: ToolUse; result?: ToolResult }[] }

/** Achata a conversa em bolhas e fichas de ferramenta (resultados ligados à chamada pelo id). */
function toItems(entries: ChatEntry[]): Item[] {
  const results = new Map<string, ToolResult>()
  for (const e of entries) for (const b of e.blocks) if (b.kind === 'tool_result' && b.toolUseId) results.set(b.toolUseId, b)
  const items: Item[] = []
  for (const e of entries) {
    e.blocks.forEach((b, i) => {
      const key = `${e.id}:${i}`
      if (b.kind === 'text') {
        items.push({ kind: 'msg', key, role: e.role, text: b.text, pending: e.pending })
      } else if (b.kind === 'tool_use') {
        const tool = { use: b, result: b.toolUseId ? results.get(b.toolUseId) : undefined }
        const last = items[items.length - 1]
        if (last?.kind === 'tools') last.tools.push(tool)
        else items.push({ kind: 'tools', key, tools: [tool] })
      }
    })
  }
  return items
}

const ToolChip = memo(function ToolChip({ use, result }: { use: ToolUse; result?: ToolResult }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`chat-chip${open ? ' open' : ''}${result?.isError ? ' err' : ''}`}>
      <button className="chat-chip-head" onClick={() => setOpen((o) => !o)} title="Mostrar detalhes">
        <ChevronDown size={12} className="chat-chip-arrow" />
        <b>{use.name}</b>
        {use.summary && <span className="chat-chip-sum">{use.summary}</span>}
        {!result && <i className="chat-chip-run" title="Em andamento" />}
      </button>
      {open && (
        <div className="chat-chip-body">
          <div className="chat-chip-lbl">Entrada</div>
          <pre>{use.input}</pre>
          {result && (
            <>
              <div className="chat-chip-lbl">{result.isError ? 'Erro' : 'Resultado'}</div>
              <pre>{result.text || '(vazio)'}</pre>
            </>
          )}
        </div>
      )}
    </div>
  )
})

const Dots = () => (
  <div className="chat-working" aria-live="polite">
    <span>trabalhando</span>
    <i className="dots">
      <b />
      <b />
      <b />
    </i>
  </div>
)

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="chat-empty">
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  )
}

export default function ChatView({ onOpenTerminal }: { onOpenTerminal: (id: string) => void }) {
  const nodes = useStore((s) => s.nodes)
  const presets = useStore((s) => s.presets)
  const chatCard = useStore((s) => s.chatCard)
  const cards = useMemo(() => sortChatCards(nodes.filter((n): n is CardNode => n.type === 'terminal')), [nodes])
  const current = cards.find((c) => c.id === chatCard) ?? defaultChatCard(cards, presets)
  const id = current?.id ?? ''
  const preset = presets.find((p) => p.id === current?.data.preset)
  const kind = current ? cardKind(preset, current.data.preset) : 'shell'
  const isClaude = kind === 'claude'
  const { entries, found, loaded, working, error, model, addPending } = useTranscript(isClaude ? id : null, true)
  const items = useMemo(() => toItems(entries), [entries])

  const [text, setText] = useState('')
  // escolha do usuário por card, válida até uma resposta nova informar o modelo
  const [picked, setPicked] = useState<Record<string, { id: string; base: string }>>({})
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [atBottom, setAtBottom] = useState(true)

  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    stick.current = near
    setAtBottom(near)
  }
  const toBottom = useCallback(() => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
    stick.current = true
    setAtBottom(true)
  }, [])

  // outro agente: volta ao fim
  useEffect(() => {
    stick.current = true
  }, [id])
  // novas mensagens: acompanha o fim, a menos que o usuário tenha subido
  useLayoutEffect(() => {
    if (stick.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [items, working, id])

  const status = current?.data.status
  const canSend = !!current && status !== 'exited' && text.trim().length > 0

  const send = () => {
    const t = text.trim()
    if (!t || !current || status === 'exited') return
    // mesmo caminho do BroadcastBar: o daemon escreve no PTY e aperta Enter (com atraso)
    window.canvas.pty.send([id], t)
    if (isClaude) addPending(t)
    setText('')
    stick.current = true
  }

  const changeModel = (m: string) => {
    if (!m || !isClaude) return
    setPicked((x) => ({ ...x, [id]: { id: m, base: model } }))
    window.canvas.pty.send([id], `/model ${m}`)
  }

  const pick = picked[id]
  const fromModel = CLAUDE_MODELS.find((m) => model.toLowerCase().includes(m.id))?.id
  // a escolha vale enquanto o modelo informado não mudar desde o momento do clique
  const selectedModel = pick && pick.base === model ? pick.id : fromModel ?? (model ? model : pick?.id ?? '')
  const unknownModel = !!selectedModel && !CLAUDE_MODELS.some((m) => m.id === selectedModel)

  const showConversation = isClaude && (found || entries.length > 0)

  return (
    <div className="chat">
      <ChatSidebar cards={cards} selected={id} onSelect={(c) => useStore.getState().set({ chatCard: c })} />
      <section className="chat-main">
        {current ? (
          <>
            <header className="chat-head">
              <div className="chat-head-title">
                <b>{current.data.title}</b>
                <span>
                  {current.data.preset === 'claude-manager' ? 'Gerente' : preset?.label ?? current.data.preset} · {KIND_LABEL[kind]}
                </span>
              </div>
              <span className="spacer" />
              <select
                className="chat-model"
                value={selectedModel}
                disabled={!isClaude || status === 'exited'}
                title={isClaude ? 'Trocar o modelo deste agente (envia /model)' : 'Troca de modelo só para Claude Code por enquanto'}
                onChange={(e) => changeModel(e.target.value)}
              >
                <option value="" disabled>
                  Modelo
                </option>
                {unknownModel && (
                  <option value={selectedModel} disabled>
                    {selectedModel}
                  </option>
                )}
                {CLAUDE_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <button className="chat-open-term" onClick={() => onOpenTerminal(id)} title="Voltar ao canvas e focar este card">
                <SquareTerminal size={15} />
                Abrir terminal
              </button>
            </header>

            <div className="chat-scroll" ref={scroller} onScroll={onScroll}>
              <div className="chat-col">
                {!isClaude && <Empty title="Chat indisponível" text="Chat disponível só para agentes Claude Code por enquanto." />}
                {isClaude && !loaded && <div className="chat-loading">Carregando conversa…</div>}
                {isClaude && loaded && !showConversation && (
                  <Empty
                    title="Ainda não há conversa para mostrar"
                    text={error ? `Não foi possível ler a conversa: ${error}` : 'Escreva uma mensagem abaixo para começar.'}
                  />
                )}
                {showConversation &&
                  items.map((it) =>
                    it.kind === 'msg' ? (
                      <div key={it.key} className={`chat-msg ${it.role}${it.pending ? ' pending' : ''}`}>
                        <div className="chat-bubble">
                          {it.role === 'user' ? <div className="chat-plain">{it.text}</div> : <Markdown text={it.text} />}
                        </div>
                      </div>
                    ) : (
                      <div key={it.key} className="chat-tools">
                        {it.tools.map((t, i) => (
                          <ToolChip key={t.use.toolUseId ?? i} use={t.use} result={t.result} />
                        ))}
                      </div>
                    )
                  )}
                {isClaude && working && status !== 'exited' && <Dots />}
              </div>
              {!atBottom && (
                <button className="chat-down" onClick={toBottom} title="Ir para o fim">
                  <ChevronDown size={16} />
                </button>
              )}
            </div>

            <footer className="chat-input">
              <textarea
                rows={1}
                value={text}
                disabled={status === 'exited'}
                placeholder={status === 'exited' ? 'Este agente foi encerrado' : `Mensagem para ${current.data.title}… (Enter envia, Shift+Enter quebra linha)`}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    send()
                  }
                }}
              />
              <button className="send-btn" disabled={!canSend} onClick={send} title="Enviar (Enter)">
                <Send size={15} />
              </button>
            </footer>
          </>
        ) : (
          <Empty title="Nenhum agente" text="Crie um Gerente pelo menu Agentes para conversar com ele aqui." />
        )}
      </section>
    </div>
  )
}
