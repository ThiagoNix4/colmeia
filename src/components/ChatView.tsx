import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { TranscriptBlock } from '../../electron/types'
import { STATUS_LABEL, useAgentStatus, useStore, type CardNode } from '../store'
import { useTranscript, type ChatEntry } from '../useTranscript'
import { ChevronDown, Ellipsis, MessagesSquare, Send, SquareTerminal } from './icons'
import { AgentAvatar, UserAvatar } from './AgentAvatar'
import Markdown from './Markdown'
import ChatSidebar from './ChatSidebar'
import CardMenu from './CardMenu'
import RenameInput from './RenameInput'
import { renameCard, requestDelete, restartCard } from '../cardActions'
import { CLAUDE_MODELS, KIND_LABEL, cardKind, defaultChatCard, modelName, sortChatCards, toolLabel } from './chatUtil'

type ToolUse = Extract<TranscriptBlock, { kind: 'tool_use' }>
type ToolResult = Extract<TranscriptBlock, { kind: 'tool_result' }>
type Tool = { use: ToolUse; result?: ToolResult }
/** Comandos do Claude Code (/clear, /model…): não viram bolha de mensagem. */
const SLASH_RE = /^\/(clear|compact|model|cost|help|init|review|resume)(\s|$)|^\/[a-z-]+$/
const isSlash = (t: string) => SLASH_RE.test(t)
/** Imagens coladas ficam em <tmp>/colmeia-paste e entram no texto como @caminho. */
const PASTE_RE = /@(\S*colmeia-paste[\\/]\d+\.png)/g
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

type Item =
  | { kind: 'msg'; key: string; eid: string; role: 'user' | 'assistant'; text: string; pending?: boolean; failed?: boolean; ts?: string }
  | { kind: 'divider'; key: string }
  | { kind: 'tools'; key: string; tools: Tool[] }

/** Achata a conversa em bolhas e fichas de ferramenta (resultados ligados à chamada pelo id). */
function toItems(entries: ChatEntry[]): Item[] {
  const results = new Map<string, ToolResult>()
  for (const e of entries) for (const b of e.blocks) if (b.kind === 'tool_result' && b.toolUseId) results.set(b.toolUseId, b)
  const items: Item[] = []
  for (const e of entries) {
    if (e.divider) {
      items.push({ kind: 'divider', key: e.id })
      continue
    }
    e.blocks.forEach((b, i) => {
      const key = `${e.id}:${i}`
      if (b.kind === 'text') {
        items.push({ kind: 'msg', key, eid: e.id, role: e.role, text: b.text, pending: e.pending, failed: e.failed, ts: e.ts })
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

const ToolChip = memo(function ToolChip({ use, result }: Tool) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`chat-chip${open ? ' open' : ''}${result?.isError ? ' err' : ''}`}>
      <button className="chat-chip-head" onClick={() => setOpen((o) => !o)} title="Mostrar detalhes" aria-expanded={open}>
        <ChevronDown size={12} className="chat-chip-arrow" />
        <b>{toolLabel(use.name)}</b>
        {use.summary && <span className="chat-chip-sum">{use.summary}</span>}
        {!result && <i className="chat-chip-run" title="Em andamento" />}
      </button>
      {open && (
        <div className="chat-chip-body">
          <div className="chat-chip-lbl">Ferramenta: {use.name}</div>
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

/** Muitas ações seguidas viram uma só linha "N ações" que abre a lista. */
function ToolGroup({ tools }: { tools: Tool[] }) {
  const [open, setOpen] = useState(false)
  if (tools.length <= 4) return <>{tools.map((t, i) => <ToolChip key={t.use.toolUseId ?? i} use={t.use} result={t.result} />)}</>
  const running = tools.some((t) => !t.result)
  const failed = tools.some((t) => t.result?.isError)
  return (
    <div className={`chat-chip chat-group${open ? ' open' : ''}${failed ? ' err' : ''}`}>
      <button className="chat-chip-head" onClick={() => setOpen((o) => !o)} aria-expanded={open} title="Mostrar as ações">
        <ChevronDown size={12} className="chat-chip-arrow" />
        <b>{tools.length} ações</b>
        <span className="chat-chip-sum">{toolLabel(tools[tools.length - 1].use.name)}</span>
        {running && <i className="chat-chip-run" title="Em andamento" />}
      </button>
      {open && (
        <div className="chat-group-body">
          {tools.map((t, i) => (
            <ToolChip key={t.use.toolUseId ?? i} use={t.use} result={t.result} />
          ))}
        </div>
      )}
    </div>
  )
}

/** HH:MM local, ou vazio se a data não for válida. */
function hhmm(ts?: string) {
  if (!ts) return ''
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

const Dots = ({ avatar, label, onStop }: { avatar: ReactNode; label: string; onStop?: () => void }) => (
  <div className="chat-msg assistant first chat-working-row">
    <div className="chat-av">{avatar}</div>
    <div className="chat-working">
      <span>{label}</span>
      <i className="dots" aria-hidden="true">
        <b />
        <b />
        <b />
      </i>
      {onStop && (
        <button className="chat-stop" onClick={onStop} title="Parar o agente (Esc)">
          Parar
        </button>
      )}
    </div>
  </div>
)

function Empty({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className="chat-empty">
      <div className="chat-empty-icon">
        <MessagesSquare size={26} strokeWidth={1.6} />
      </div>
      <h3>{title}</h3>
      <p>{text}</p>
      {children}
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
  const { entries, found, loaded, error, model, addPending, markFailed, retryPending, hasOlder, loadingOlder, loadOlder } = useTranscript(isClaude ? id : null, true)
  const items = useMemo(() => toItems(entries), [entries])
  const status = useAgentStatus(id)
  const waitInfo = useStore((s) => s.chatWaiting[id])
  const text = useStore((s) => s.chatDrafts[id] ?? '')
  const setText = (v: string) => useStore.getState().setDraft(id, v)

  const [menu, setMenu] = useState<{ id: string; x: number; y: number; where: 'sidebar' | 'header' } | null>(null)
  // só um campo de renomear existe por vez: na linha da sidebar OU no cabeçalho
  const [renaming, setRenaming] = useState<{ id: string; where: 'sidebar' | 'header' } | null>(null)
  const [toast, setToast] = useState('')
  const awaitNew = useRef<Set<string> | null>(null)
  // escolha do usuário por card, válida até uma resposta nova informar o modelo
  const [picked, setPicked] = useState<Record<string, { id: string; base: string }>>({})
  const scroller = useRef<HTMLDivElement>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const stick = useRef(true)
  const anchor = useRef<{ h: number; t: number } | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  const [dropping, setDropping] = useState(false)
  // miniaturas das imagens coladas nesta sessão (caminho -> url temporária)
  const thumbs = useRef<Map<string, string>>(new Map())
  useEffect(() => {
    const m = thumbs.current
    return () => {
      for (const u of m.values()) URL.revokeObjectURL(u)
      m.clear()
    }
  }, [])

  const say = useCallback((m: string) => {
    setToast(m)
    window.setTimeout(() => setToast((t) => (t === m ? '' : t)), 3500)
  }, [])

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

  // outro agente: volta ao fim e zera as não lidas dele
  useEffect(() => {
    stick.current = true
    if (id) useStore.getState().clearUnread(id)
  }, [id])
  // novas mensagens: acompanha o fim, a menos que o usuário tenha subido (ou tenha carregado mensagens antigas)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    if (anchor.current) {
      el.scrollTop = anchor.current.t + (el.scrollHeight - anchor.current.h)
      anchor.current = null
    } else if (stick.current) el.scrollTop = el.scrollHeight
  }, [items, status, id])

  const showOlder = async () => {
    const el = scroller.current
    if (el) anchor.current = { h: el.scrollHeight, t: el.scrollTop }
    stick.current = false
    await loadOlder()
    if (anchor.current && el) {
      // nada novo chegou: não deixa a âncora para a próxima mensagem
      requestAnimationFrame(() => (anchor.current = null))
    }
  }

  // depois de "Novo agente": abre o card que aparecer
  useEffect(() => {
    const seen = awaitNew.current
    if (!seen) return
    const fresh = cards.find((c) => !seen.has(c.id))
    if (fresh) {
      awaitNew.current = null
      useStore.getState().set({ chatCard: fresh.id })
    }
  }, [cards])

  const finishRename = (cid: string, value: string | null) => {
    setRenaming((r) => (r?.id === cid ? null : r))
    if (value !== null) renameCard(cid, value)
  }
  const startRename = (cid: string, where: 'sidebar' | 'header') => setTimeout(() => setRenaming({ id: cid, where }), 0)

  // F2 renomeia o agente aberto; Delete pergunta se quer excluir
  useEffect(() => {
    if (!id) return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      if (e.key === 'F2') {
        e.preventDefault()
        setRenaming({ id, where: 'header' })
      } else if (e.key === 'Delete') {
        e.preventDefault()
        e.stopPropagation() // o canvas (escondido) não deve tratar o Delete
        requestDelete(id)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [id])

  const exited = status === 'exited'
  const working = isClaude && status === 'working'
  const waiting = isClaude && status === 'waiting'
  const hibernated = status === 'hibernated'
  const waking = status === 'waking'
  const inputOff = !isClaude || exited
  const wOpts = waitInfo?.options ?? []
  const multi = !!waitInfo?.multi
  const planFallback = waiting && waitInfo?.tool === 'ExitPlanMode' && wOpts.length === 0 && !multi
  // com um menu aberto no Claude, texto + Enter escolheria uma opção sem querer: só os botões respondem
  const waitLock = waiting && (wOpts.length > 0 || multi || planFallback)
  const composerOff = inputOff || waitLock
  const attached = useMemo(() => [...text.matchAll(PASTE_RE)].map((m) => m[1]), [text])

  // textarea cresce com o texto (o CSS limita a ~8 linhas)
  useLayoutEffect(() => {
    const el = taRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text, id])
  const canSend = !!current && !composerOff && text.trim().length > 0

  /** Manda ao agente e confere o retorno do daemon (lista dos ids que receberam). */
  const deliver = async (t: string): Promise<boolean> => {
    try {
      const sent = await window.canvas.pty.send([id], t)
      return Array.isArray(sent) && sent.includes(id)
    } catch {
      return false
    }
  }
  const sendText = async (t: string, retryId?: string) => {
    if (hibernated) useStore.getState().setWaking(id, true)
    const slash = isSlash(t) // /clear, /compact, /model…: comandos, não mensagens
    // esperando sem menu detectado: Esc fecha o que estiver aberto antes do texto
    if (waiting && !waitLock) {
      window.canvas.pty.write(id, '\x1b')
      useStore.getState().holdWaiting(id, 3000)
      await sleep(150)
    }
    let pid: string | null = null
    if (!slash) {
      if (retryId) {
        retryPending(retryId)
        pid = retryId
      } else pid = addPending(t)
    }
    const ok = await deliver(t)
    if (!ok) {
      useStore.getState().setWaking(id, false)
      if (pid) markFailed(pid)
      else {
        // o comando não saiu: devolve o texto ao campo para não perder
        const st = useStore.getState()
        if (!st.chatDrafts[id]) st.setDraft(id, t)
        say('Não consegui enviar o comando. Tente de novo.')
      }
    }
  }
  const send = () => {
    const t = text.trim()
    if (!t || !current || composerOff) return
    setText('')
    stick.current = true
    void sendText(t)
  }
  const retry = (eid: string, t: string) => void sendText(t, eid)

  const stop = () => {
    if (id) window.canvas.pty.write(id, '\x1b') // Esc interrompe o Claude
  }
  const answer = (n: number) => {
    window.canvas.pty.write(id, String(n))
    // o daemon ainda vê a pergunta por um instante: não deixa o aviso voltar
    useStore.getState().holdWaiting(id, 3000)
  }
  const dismiss = () => {
    stop()
    useStore.getState().holdWaiting(id, 3000)
  }

  const addRef = (token: string) => {
    const cur = useStore.getState().chatDrafts[id] ?? ''
    setText(`${cur && !/\s$/.test(cur) ? cur + ' ' : cur}${token} `)
    taRef.current?.focus()
  }
  const savePng = async (blob: Blob) => {
    try {
      const path = await window.canvas.app.savePastedImage(await blob.arrayBuffer())
      thumbs.current.set(path, URL.createObjectURL(blob))
      addRef(`@${path}`)
    } catch {
      say('Não consegui anexar a imagem.')
    }
  }
  const onPaste = (e: React.ClipboardEvent) => {
    const f = [...e.clipboardData.files].find((x) => x.type.startsWith('image/'))
    if (!f) return
    e.preventDefault()
    void savePng(f)
  }
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDropping(false)
    if (!isClaude || composerOff) return
    for (const f of e.dataTransfer.files) {
      const p = window.canvas.app.pathForFile(f)
      if (p) addRef(/\s/.test(p) ? `@"${p}"` : `@${p}`)
      else if (f.type.startsWith('image/')) void savePng(f)
    }
  }
  const removeAttach = (p: string) => setText(text.replace(`@${p}`, '').replace(/ {2,}/g, ' ').trimStart())

  const changeModel = async (m: string) => {
    if (!m || !isClaude) return
    setPicked((x) => ({ ...x, [id]: { id: m, base: model } }))
    if (hibernated) useStore.getState().setWaking(id, true)
    if (!(await deliver(`/model ${m}`))) {
      useStore.getState().setWaking(id, false)
      say('Não consegui trocar o modelo agora.')
    }
  }

  // aviso quando o modelo informado pela conversa muda
  const lastModel = useRef({ id: '', model: '' })
  useEffect(() => {
    const prev = lastModel.current
    lastModel.current = { id, model }
    if (prev.id === id && prev.model && model && prev.model !== model) say(`Modelo trocado para ${modelName(model)}`)
  }, [id, model, say])

  const pick = picked[id]
  const fromModel = CLAUDE_MODELS.find((m) => m.id !== 'default' && model.toLowerCase().includes(m.id))?.id
  const presetModel = CLAUDE_MODELS.find((m) => m.id !== 'default' && (current?.data.model ?? preset?.model ?? '').toLowerCase().includes(m.id))?.id
  // a escolha vale enquanto o modelo informado não mudar desde o momento do clique
  const selectedModel = pick && pick.base === model ? pick.id : fromModel ?? (model ? model : pick?.id ?? presetModel ?? 'default')
  const unknownModel = !!selectedModel && !CLAUDE_MODELS.some((m) => m.id === selectedModel)

  const showConversation = isClaude && (found || entries.length > 0)
  const modelBusy = working || waiting || waking
  const st = status === 'alive' ? 'idle' : status

  return (
    <div className="chat">
      <ChatSidebar
        cards={cards}
        selected={id}
        onSelect={(c) => useStore.getState().set({ chatCard: c })}
        onMenu={(cid, x, y) => setMenu({ id: cid, x, y, where: 'sidebar' })}
        renamingId={renaming?.where === 'sidebar' ? renaming.id : null}
        onRenameDone={finishRename}
        onNew={() => {
          awaitNew.current = new Set(cards.map((c) => c.id))
          window.dispatchEvent(new CustomEvent('colmeia:open-agents'))
        }}
      />
      {menu && (
        <CardMenu
          id={menu.id}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          onRename={() => startRename(menu.id, menu.where)}
          onOpenCanvas={() => onOpenTerminal(menu.id)}
        />
      )}
      <section
        className={`chat-main${dropping ? ' chat-dropping' : ''}`}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            setDropping(true)
          }
        }}
        onDragLeave={(e) => e.currentTarget === e.target && setDropping(false)}
        onDrop={onDrop}
      >
        {current ? (
          <>
            <header className="chat-head">
              <AgentAvatar preset={preset} presetId={current.data.preset} size={36} />
              <div className="chat-head-title">
                {renaming?.where === 'header' && renaming.id === id ? (
                  <RenameInput className="title-input chat-rename" value={current.data.title} onDone={(v) => finishRename(id, v)} />
                ) : (
                  <b onDoubleClick={() => setRenaming({ id, where: 'header' })} title="Duplo clique para renomear">
                    {current.data.title}
                  </b>
                )}
                <span className="chat-head-sub">
                  <i className={`chat-dot ${st}`} aria-hidden="true" />
                  <span className={`st-${status}`}>{STATUS_LABEL[status]}</span>
                  <em>·</em>
                  {current.data.preset === 'claude-manager' ? 'Gerente' : preset?.label ?? current.data.preset} · {KIND_LABEL[kind]}
                </span>
              </div>
              <span className="spacer" />
              <select
                className="chat-model"
                value={selectedModel}
                disabled={!isClaude || exited || modelBusy}
                aria-label="Modelo do agente"
                title={
                  !isClaude
                    ? 'Troca de modelo só para Claude Code por enquanto'
                    : modelBusy
                      ? 'Espere o agente terminar para trocar o modelo'
                      : 'Trocar o modelo deste agente'
                }
                onChange={(e) => void changeModel(e.target.value)}
              >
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
              <button className="chat-open-term" onClick={() => onOpenTerminal(id)} title="Voltar ao canvas e focar este card (Ctrl+1)">
                <SquareTerminal size={15} />
                Ver no canvas
              </button>
              <button
                className="icon chat-head-more"
                title="Mais ações"
                aria-label="Mais ações"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  setMenu({ id, x: r.right - 190, y: r.bottom + 6, where: 'header' })
                }}
              >
                <Ellipsis size={17} />
              </button>
            </header>

            <div className="chat-scroll" ref={scroller} onScroll={onScroll}>
              <div className="chat-col" role="log" aria-live="polite" aria-relevant="additions" aria-label={`Conversa com ${current.data.title}`}>
                {!isClaude && (
                  <Empty title="Chat indisponível para este agente" text="Para ver a conversa deste agente, abra no canvas.">
                    <button className="primary chat-big" onClick={() => onOpenTerminal(id)}>
                      <SquareTerminal size={17} /> Ver no canvas
                    </button>
                  </Empty>
                )}
                {isClaude && !loaded && <div className="chat-loading">Carregando conversa…</div>}
                {isClaude && loaded && !showConversation && (
                  <Empty
                    title="Ainda não há conversa para mostrar"
                    text={error || (exited ? 'Este agente foi encerrado.' : 'Escreva uma mensagem abaixo para começar.')}
                  />
                )}
                {showConversation && hasOlder && (
                  <button className="chat-older" onClick={() => void showOlder()} disabled={loadingOlder}>
                    {loadingOlder ? 'Carregando…' : 'Mostrar mensagens anteriores'}
                  </button>
                )}
                {showConversation &&
                  items.map((it, idx) => {
                    if (it.kind === 'divider') {
                      return (
                        <div key={it.key} className="chat-divider">
                          <span>Conversa nova</span>
                        </div>
                      )
                    }
                    if (it.kind === 'msg') {
                      const prev = items[idx - 1]
                      const first = !(prev && prev.kind === 'msg' && prev.role === it.role)
                      const time = hhmm(it.ts)
                      return (
                        <div key={it.key} className={`chat-msg ${it.role} ${first ? 'first' : 'cont'}${it.pending ? ' pending' : ''}${it.failed ? ' failed' : ''}`}>
                          <div className="chat-av">
                            {first && (it.role === 'user' ? <UserAvatar /> : <AgentAvatar preset={preset} presetId={current.data.preset} />)}
                          </div>
                          <div className="chat-bubble">
                            {it.role === 'user' ? <div className="chat-plain">{it.text}</div> : <Markdown text={it.text} />}
                            {time && <time className="chat-time">{time}</time>}
                            {it.failed && (
                              <div className="chat-failed">
                                <span>Não enviada</span>
                                <button onClick={() => retry(it.eid, it.text)}>Tentar de novo</button>
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    }
                    return (
                      <div key={it.key} className="chat-tools">
                        <ToolGroup tools={it.tools} />
                      </div>
                    )
                  })}
                {(working || waking) && (
                  <Dots
                    avatar={<AgentAvatar preset={preset} presetId={current.data.preset} />}
                    label={waking ? 'acordando…' : 'trabalhando…'}
                    onStop={working ? stop : undefined}
                  />
                )}
              </div>
              {!atBottom && (
                <button className="chat-down" onClick={toBottom} title="Ir para o fim" aria-label="Ir para o fim">
                  <ChevronDown size={16} />
                </button>
              )}
            </div>

            <footer className="chat-input">
              {toast && (
                <div className="chat-toast" role="status">
                  {toast}
                </div>
              )}
              {exited && (
                <div className="chat-banner exited" role="alert">
                  <span>Este agente foi encerrado.</span>
                  <button className="primary" onClick={() => void restartCard(id)}>
                    Reiniciar
                  </button>
                  <button onClick={() => requestDelete(id)}>Excluir</button>
                </div>
              )}
              {waiting && (
                <div className="chat-banner waiting" role="alert">
                  <b>Este agente está esperando você</b>
                  {waitInfo?.question && <p>{waitInfo.question}</p>}
                  {!waitInfo?.question && waitInfo?.tool && waitInfo.tool !== 'permission' && <p>Ele pediu para usar: {toolLabel(waitInfo.tool)}.</p>}
                  {multi && <p>Essa pergunta tem várias partes — responda no canvas.</p>}
                  <div className="chat-banner-btns">
                    {!multi &&
                      wOpts.slice(0, 9).map((o, i) => (
                        <button key={i} className={i === 0 ? 'primary' : ''} onClick={() => answer(i + 1)} title={`Responder ${i + 1}`}>
                          {o}
                        </button>
                      ))}
                    {planFallback && (
                      <>
                        <button className="primary" onClick={() => answer(1)}>
                          Aprovar plano
                        </button>
                        <button onClick={dismiss} title="Esc">
                          Continuar planejando
                        </button>
                      </>
                    )}
                    {!planFallback && (
                      <button onClick={dismiss} title="Cancelar (Esc)">
                        Cancelar (Esc)
                      </button>
                    )}
                    <button onClick={() => onOpenTerminal(id)}>Ver no canvas</button>
                  </div>
                </div>
              )}
              {attached.length > 0 && (
                <div className="chat-attach">
                  {attached.map((p) => (
                    <span key={p} className="chat-attach-chip" title={p}>
                      {thumbs.current.get(p) && <img src={thumbs.current.get(p)} alt="" />}
                      imagem anexada
                      <button onClick={() => removeAttach(p)} aria-label="Tirar a imagem">
                        Tirar
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="chat-composer">
                <textarea
                  ref={taRef}
                  rows={1}
                  value={text}
                  disabled={composerOff}
                  aria-label={`Mensagem para ${current.data.title}`}
                  placeholder={
                    !isClaude
                      ? 'O chat só funciona com agentes Claude Code'
                      : exited
                        ? 'Este agente foi encerrado'
                        : waitLock
                          ? multi
                            ? 'Responda no canvas'
                            : 'Responda usando os botões acima'
                          : waiting
                            ? 'Escreva aqui para responder…'
                          : `Mensagem para ${current.data.title}…`
                  }
                  onChange={(e) => setText(e.target.value)}
                  onPaste={onPaste}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      if (!composerOff) send()
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      if (working) stop()
                      else e.currentTarget.blur()
                    }
                  }}
                />
                <button className="send-btn" disabled={!canSend} onClick={send} title="Enviar (Enter)" aria-label="Enviar mensagem">
                  <Send size={15} />
                </button>
              </div>
              <div className="chat-hint">
                {hibernated
                  ? 'Este agente está dormindo; ao enviar ele acorda (leva alguns segundos).'
                  : waking
                    ? 'Acordando o agente… a mensagem vai ser entregue assim que ele estiver pronto.'
                    : `Enter envia · Shift+Enter quebra a linha${working ? ' · Esc para o agente' : ''}`}
              </div>
            </footer>
          </>
        ) : (
          <Empty title="Nenhum agente" text="Crie um Gerente pelo menu Agentes para conversar com ele aqui." />
        )}
      </section>
    </div>
  )
}
