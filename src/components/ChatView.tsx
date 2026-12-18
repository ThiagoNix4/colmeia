import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { TranscriptBlock } from '../../electron/types'
import { STATUS_LABEL, keyNoticeText, useAgentStatus, useStore } from '../store'
import { useTranscript, type ChatEntry } from '../useTranscript'
import { AlertTriangle, ChevronDown, ChevronUp, Ellipsis, Loader2, MessagesSquare, Plus, Search, Send, SquareTerminal, X } from './icons'
import { AgentAvatar, UserAvatar } from './AgentAvatar'
import Markdown from './Markdown'
import ChatSidebar from './ChatSidebar'
import CardMenu from './CardMenu'
import RenameInput from './RenameInput'
import { ProviderIcon } from './ProviderIcon'
import { HighlightText, countMatches } from './highlight'
import ModelPicker from './ModelPicker'
import { isInsideXterm, isMenuOrDialogOpen, shouldIgnoreShortcut } from '../keyGuards'
import { renameCard, requestDelete, restartCard, stopCard } from '../cardActions'
import { CLAUDE_MODELS, KIND_LABEL, cardKind, defaultChatCard, hasFullChat, modelName, sortChatCards, toolLabel, type ChatCard } from './chatUtil'
import { toast } from '../toast'
import { errorText } from '../errors'
import { sendErrorText } from '../sendErrors'

type ToolUse = Extract<TranscriptBlock, { kind: 'tool_use' }>
type ToolResult = Extract<TranscriptBlock, { kind: 'tool_result' }>
type Tool = { use: ToolUse; result?: ToolResult }
/** Comandos do Claude Code (/clear, /model…): não viram bolha de mensagem. */
const SLASH_RE = /^\/(clear|compact|model|cost|help|init|review|resume|effort|fast)(\s|$)|^\/[a-z-]+$/
const isSlash = (t: string) => SLASH_RE.test(t)
/** Imagens coladas ficam em <tmp>/colmeia-paste e entram no texto como @caminho. */
const PASTE_RE = /@(\S*colmeia-paste[\\/]\d+\.png)/g
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

type Item =
  | { kind: 'msg'; key: string; eid: string; role: 'user' | 'assistant'; text: string; pending?: boolean; failed?: boolean; error?: string; ts?: string }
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
        items.push({ kind: 'msg', key, eid: e.id, role: e.role, text: b.text, pending: e.pending, failed: e.failed, error: e.error, ts: e.ts })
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
          <div className="chat-chip-lbl">Ação: {toolLabel(use.name)} ({use.name})</div>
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
        <button className="chat-stop" onClick={onStop} title="Parar o agente (Esc no Claude/opencode, Ctrl+C nos demais)">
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
  const presets = useStore((s) => s.presets)
  const chatCard = useStore((s) => s.chatCard)
  // só os campos exibidos no chat: arrastar/redimensionar card no canvas não re-renderiza a conversa
  const flatCards = useStore(
    useShallow((s) => {
      const out: string[] = []
      for (const n of s.nodes) {
        if (n.type !== 'terminal') continue
        out.push(n.id, n.data.title, n.data.preset, n.data.cwd ?? '', n.data.model ?? '')
      }
      return out
    })
  )
  const cards = useMemo(() => {
    const list: ChatCard[] = []
    for (let i = 0; i + 4 < flatCards.length; i += 5) {
      list.push({
        id: flatCards[i],
        data: {
          title: flatCards[i + 1],
          preset: flatCards[i + 2],
          cwd: flatCards[i + 3],
          ...(flatCards[i + 4] ? { model: flatCards[i + 4] } : {})
        }
      })
    }
    return sortChatCards(list)
  }, [flatCards])
  const current = cards.find((c) => c.id === chatCard) ?? defaultChatCard(cards, presets)
  const id = current?.id ?? ''
  const preset = presets.find((p) => p.id === current?.data.preset)
  const kind = current ? cardKind(preset, current.data.preset) : 'shell'
  const isClaude = kind === 'claude'
  const fullChat = hasFullChat(kind)
  const providerId = preset?.tool && preset.tool !== 'custom' ? preset.tool : kind === 'other' ? current?.data.preset ?? '' : kind
  const { entries, found, loaded, error, model, addPending, markFailed, retryPending, hasOlder, loadingOlder, loadOlder, reload: reloadTranscript } = useTranscript(fullChat ? id : null, true)
  const items = useMemo(() => toItems(entries), [entries])
  const status = useAgentStatus(id)
  const waitInfo = useStore((s) => s.chatWaiting[id])
  const blocked = useStore((s) => s.chatBlocked[id])
  const keyNotice = useStore((s) => s.keyStale[id])
  const text = useStore((s) => s.chatDrafts[id] ?? '')
  const setText = (v: string) => useStore.getState().setDraft(id, v)

  const [menu, setMenu] = useState<{ id: string; x: number; y: number; where: 'sidebar' | 'header' } | null>(null)
  // só um campo de renomear existe por vez: na linha da sidebar OU no cabeçalho
  const [renaming, setRenaming] = useState<{ id: string; where: 'sidebar' | 'header' } | null>(null)
  const [notice, setNotice] = useState('')
  const [termText, setTermText] = useState('')
  const [termNotice, setTermNotice] = useState('')
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findIdx, setFindIdx] = useState(0)
  const [restartingId, setRestartingId] = useState<string | null>(null)
  const findInput = useRef<HTMLInputElement>(null)
  const awaitNew = useRef<Set<string> | null>(null)
  const awaitNewTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const scroller = useRef<HTMLDivElement>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const wakeTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const noticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const termNoticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const renameTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const stick = useRef(true)
  const anchor = useRef<{ h: number; t: number } | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  const [dropping, setDropping] = useState(false)
  const selectCard = useCallback((cid: string) => useStore.getState().set({ chatCard: cid }), [])
  const openSidebarMenu = useCallback((cid: string, x: number, y: number) => setMenu({ id: cid, x, y, where: 'sidebar' }), [])
  const closeMenu = useCallback(() => setMenu(null), [])
  // miniaturas das imagens coladas nesta sessão (caminho -> url temporária)
  const thumbs = useRef<Map<string, string>>(new Map())
  useEffect(() => {
    const m = thumbs.current
    return () => {
      for (const u of m.values()) URL.revokeObjectURL(u)
      m.clear()
    }
  }, [])
  useEffect(() => {
    const timers = wakeTimers.current
    return () => {
      for (const t of timers.values()) clearTimeout(t)
      timers.clear()
      clearTimeout(noticeTimer.current)
      clearTimeout(termNoticeTimer.current)
      clearTimeout(renameTimer.current)
    }
  }, [])

  // busca na conversa (Ctrl+F): contador, Enter/Shift+Enter, Esc e destaque
  const find = findQuery.trim()
  const searchInfo = useMemo(() => {
    const bases = new Map<string, number>()
    const counts = new Map<string, number>()
    let total = 0
    if (find) {
      for (const it of items) {
        if (it.kind !== 'msg') continue
        const c = countMatches(it.text, find)
        bases.set(it.key, total)
        counts.set(it.key, c)
        total += c
      }
    }
    return { total, bases, counts }
  }, [items, find])
  const activeMatch = searchInfo.total ? ((findIdx % searchInfo.total) + searchInfo.total) % searchInfo.total : 0
  const closeFind = useCallback(() => {
    setFindOpen(false)
    setFindQuery('')
    setFindIdx(0)
  }, [])
  const stepFind = (dir: number) => {
    if (!searchInfo.total) return
    setFindIdx((activeMatch + dir + searchInfo.total) % searchInfo.total)
  }
  useEffect(() => {
    if (findOpen) {
      findInput.current?.focus()
      findInput.current?.select()
    }
  }, [findOpen])
  useEffect(() => {
    if (searchInfo.total && findIdx >= searchInfo.total) setFindIdx(0)
  }, [searchInfo.total, findIdx])
  useEffect(() => {
    if (!findOpen || !find) return
    scroller.current?.querySelector('.chat-hit-cur')?.scrollIntoView({ block: 'center' })
  }, [findOpen, find, activeMatch, items])

  // Ctrl+F dentro do chat abre a busca da conversa
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return
      if (e.key.toLowerCase() !== 'f') return
      if (isMenuOrDialogOpen() || isInsideXterm(e.target)) return
      e.preventDefault()
      e.stopPropagation()
      setFindOpen(true)
      requestAnimationFrame(() => {
        findInput.current?.focus()
        findInput.current?.select()
      })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const say = useCallback((m: string) => {
    setNotice(m)
    clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice((t) => (t === m ? '' : t)), 3500)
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

  // outro agente: volta ao fim, zera as não lidas e o estado de UI (menu/renomear/busca)
  useEffect(() => {
    stick.current = true
    if (id) useStore.getState().clearUnread(id)
    setMenu(null)
    setRenaming(null)
    setFindOpen(false)
    setFindQuery('')
    setFindIdx(0)
    setRestartingId(null)
    setDropping(false)
  }, [id])
  // mensagem ao terminal de quem não tem chat completo é por card
  useEffect(() => {
    setTermText('')
    setTermNotice('')
    setNotice('')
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

  // depois de "Novo agente": abre o card que aparecer (ou expira em 30 s)
  useEffect(() => {
    const seen = awaitNew.current
    if (!seen) return
    const fresh = cards.find((c) => !seen.has(c.id))
    if (fresh) {
      awaitNew.current = null
      clearTimeout(awaitNewTimer.current)
      useStore.getState().set({ chatCard: fresh.id })
    }
  }, [cards])
  // menu de novo agente fechado sem criar: não deixa o awaitNew armado
  useEffect(() => {
    const onClosed = (e: Event) => {
      const detail = (e as CustomEvent<{ launched?: boolean }>).detail
      if (detail?.launched) return
      awaitNew.current = null
      clearTimeout(awaitNewTimer.current)
    }
    window.addEventListener('colmeia:agents-closed', onClosed)
    return () => {
      window.removeEventListener('colmeia:agents-closed', onClosed)
      clearTimeout(awaitNewTimer.current)
    }
  }, [])

  const finishRename = useCallback((cid: string, value: string | null) => {
    setRenaming((r) => (r?.id === cid ? null : r))
    if (value !== null) renameCard(cid, value)
  }, [])
  const startRename = useCallback((cid: string, where: 'sidebar' | 'header') => {
    clearTimeout(renameTimer.current)
    renameTimer.current = setTimeout(() => setRenaming({ id: cid, where }), 0)
  }, [])

  // F2 renomeia o agente aberto; Delete pergunta se quer excluir
  useEffect(() => {
    if (!id) return
    const onKey = (e: KeyboardEvent) => {
      if (shouldIgnoreShortcut(e)) return
      if (e.key === 'F2') {
        e.preventDefault()
        setRenaming({ id, where: 'header' })
      } else if (e.key === 'Delete') {
        e.preventDefault()
        e.stopPropagation() // o canvas (escondido) não deve tratar o Delete
        void requestDelete(id)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [id])

  const exited = status === 'exited'
  const restarting = restartingId === id
  const working = fullChat && status === 'working'
  const waiting = isClaude && status === 'waiting'
  const hibernated = status === 'hibernated'
  const waking = status === 'waking'
  const inputOff = !fullChat || exited
  const wOpts = waitInfo?.options ?? []
  const multi = !!waitInfo?.multi
  const planFallback = waiting && waitInfo?.tool === 'ExitPlanMode' && wOpts.length === 0 && !multi
  // com um menu/diálogo de tela aberto (trust/menu/permissão) ou pergunta com opções: só responder no terminal/botões
  const waitLock = waiting && (!!blocked || wOpts.length > 0 || multi || planFallback)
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
  const deliver = async (t: string): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await window.canvas.pty.sendDetailed([id], t)
      if (res.sent?.includes(id)) return { ok: true }
      const blocked = res.blocked?.find((b) => b.id === id)
      return { ok: false, error: blocked ? sendErrorText(blocked.error) : 'o agente não está disponível' }
    } catch (err) {
      return { ok: false, error: sendErrorText(err) }
    }
  }
  /** Marca "acordando…" e desiste depois de 20 s se o agente continuar dormindo (wake falhou). */
  const startWaking = (cid: string) => {
    useStore.getState().setWaking(cid, true)
    const prev = wakeTimers.current.get(cid)
    if (prev) clearTimeout(prev)
    wakeTimers.current.set(
      cid,
      setTimeout(() => {
        wakeTimers.current.delete(cid)
        const st = useStore.getState()
        if (!st.chatWaking[cid]) return
        st.setWaking(cid, false)
        if (st.chatLive[cid]?.hibernated) toast.erro('Não consegui acordar o agente a tempo. Tente de novo.')
      }, 20_000)
    )
  }

  const sendText = async (t: string, retryId?: string) => {
    if (hibernated) startWaking(id)
    const slash = isSlash(t) // /clear, /compact, /model…: comandos, não mensagens
    // esperando sem menu/diálogo detectado: Esc fecha o que estiver aberto antes do texto
    // (nunca manda Esc automático com trust/menu/permissão: cancelaria o diálogo antes do texto)
    if (waiting && !waitLock && !blocked) {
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
    const res = await deliver(t)
    if (!res.ok) {
      const reason = res.error || 'falha desconhecida'
      useStore.getState().setWaking(id, false)
      if (pid) {
        markFailed(pid, reason)
        toast.erro(`Não consegui enviar a mensagem: ${reason}`)
      } else {
        // o comando não saiu: devolve o texto ao campo para não perder
        const st = useStore.getState()
        if (!st.chatDrafts[id]) st.setDraft(id, t)
        toast.erro(`Não consegui enviar o comando: ${reason}`)
      }
    }
  }
  const restartAgent = async () => {
    if (!id || restartingId === id) return
    const cid = id
    setRestartingId(cid)
    try {
      await restartCard(cid)
    } catch (err) {
      toast.erro(`Não consegui reiniciar o agente: ${errorText(err)}`)
    } finally {
      setRestartingId((cur) => (cur === cid ? null : cur))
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

  /** Envia ao terminal do card não-Claude (mesmo caminho da BroadcastBar). */
  const sendTerminal = async () => {
    const t = termText.trim()
    if (!t || !id || exited) return
    try {
      const res = await window.canvas.pty.sendDetailed([id], t)
      if (!res.sent?.includes(id)) {
        const blocked = res.blocked?.find((b) => b.id === id)
        toast.erro(`Não consegui enviar a mensagem: ${blocked ? sendErrorText(blocked.error) : 'o agente não está disponível.'}`)
        return
      }
      setTermText('')
      setTermNotice('Mensagem enviada ao terminal')
      clearTimeout(termNoticeTimer.current)
      termNoticeTimer.current = setTimeout(() => setTermNotice((m) => (m === 'Mensagem enviada ao terminal' ? '' : m)), 3000)
    } catch (err) {
      toast.erro(`Não consegui enviar a mensagem: ${sendErrorText(err)}`)
    }
  }

  const stop = () => {
    if (id) stopCard(id) // Esc (Claude/opencode) ou Ctrl+C (Codex/Gemini/shell)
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
    } catch (err) {
      toast.erro(`Não consegui anexar a imagem: ${errorText(err)}`)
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

  // aviso quando o modelo informado pela conversa muda e sincroniza a escolha persistida no cartão
  const lastModel = useRef({ id: '', model: '' })
  useEffect(() => {
    const prev = lastModel.current
    lastModel.current = { id, model }
    if (prev.id === id && prev.model && model && prev.model !== model) {
      say(`Modelo trocado para ${modelName(model)}`)
      const alias = CLAUDE_MODELS.find((m) => m.id !== 'default' && model.toLowerCase().includes(m.id))?.id
      if (isClaude && alias) {
        const n = useStore.getState().nodes.find((x) => x.id === id)
        if (n?.type === 'terminal' && n.data.model !== alias) useStore.getState().patchCard(id, { model: alias })
      }
    }
  }, [id, model, say, isClaude])

  const cardModelOverride = current?.data.model ?? ''
  const currentModel = cardModelOverride || preset?.model || ''
  const cardClaude = cardModelOverride
    ? CLAUDE_MODELS.find((m) => m.id === cardModelOverride || (m.id !== 'default' && cardModelOverride.toLowerCase().includes(m.id)))?.id
    : undefined
  const fromModel = CLAUDE_MODELS.find((m) => m.id !== 'default' && model.toLowerCase().includes(m.id))?.id
  const presetClaude = CLAUDE_MODELS.find((m) => m.id !== 'default' && (preset?.model ?? '').toLowerCase().includes(m.id))?.id
  const selectedModel = cardClaude ?? fromModel ?? (model ? model : presetClaude ?? 'default')
  const modelBusy = working || waiting || waking
  const modelTitle = modelBusy
    ? 'Espere o agente terminar para trocar o modelo'
    : exited
      ? 'O agente foi encerrado'
      : 'Modelo, esforço e velocidade do agente'

  const showConversation = fullChat && (found || entries.length > 0)
  const st = status === 'alive' ? 'idle' : status
  const newAgent = useCallback(() => {
    awaitNew.current = new Set(cards.map((c) => c.id))
    clearTimeout(awaitNewTimer.current)
    awaitNewTimer.current = setTimeout(() => {
      awaitNew.current = null
    }, 30_000)
    window.dispatchEvent(new CustomEvent('colmeia:open-agents'))
  }, [cards])

  return (
    <div className="chat">
      <ChatSidebar
        cards={cards}
        selected={id}
        onSelect={selectCard}
        onMenu={openSidebarMenu}
        renamingId={renaming?.where === 'sidebar' ? renaming.id : null}
        menuId={menu?.where === 'sidebar' ? menu.id : null}
        onRenameDone={finishRename}
        onNew={newAgent}
      />
      {menu && (
        <CardMenu
          id={menu.id}
          x={menu.x}
          y={menu.y}
          onClose={closeMenu}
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
              {kind !== 'shell' && kind !== 'other' ? (
                <ModelPicker
                  cardId={id}
                  activeModel={isClaude ? selectedModel : undefined}
                  disabled={exited || modelBusy}
                  title={modelTitle}
                  ariaLabel="Modelo do agente"
                />
              ) : null}
              <button className="chat-open-term" onClick={() => onOpenTerminal(id)} title="Voltar ao quadro e focar este cartão (Ctrl+1)">
                <SquareTerminal size={15} />
                Ver no quadro
              </button>
              <button
                className="icon chat-head-more"
                title="Mais ações"
                aria-label="Mais ações"
                aria-haspopup="menu"
                aria-expanded={menu?.id === id && menu.where === 'header'}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect()
                  setMenu({ id, x: r.right - 190, y: r.bottom + 6, where: 'header' })
                }}
              >
                <Ellipsis size={17} />
              </button>
            </header>

            {findOpen && (
              <div className="chat-find" role="search" aria-label="Buscar na conversa">
                <Search size={14} />
                <input
                  ref={findInput}
                  className="chat-find-input"
                  value={findQuery}
                  placeholder="Buscar na conversa…"
                  aria-label="Buscar na conversa"
                  onChange={(e) => {
                    setFindQuery(e.target.value)
                    setFindIdx(0)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      stepFind(e.shiftKey ? -1 : 1)
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      e.stopPropagation()
                      closeFind()
                    }
                  }}
                />
                <span className="chat-find-count" aria-live="polite">
                  {searchInfo.total ? `${activeMatch + 1}/${searchInfo.total}` : '0/0'}
                </span>
                <button className="icon" onClick={() => stepFind(-1)} disabled={!searchInfo.total} title="Anterior (Shift+Enter)" aria-label="Resultado anterior">
                  <ChevronUp size={14} />
                </button>
                <button className="icon" onClick={() => stepFind(1)} disabled={!searchInfo.total} title="Próximo (Enter)" aria-label="Próximo resultado">
                  <ChevronDown size={14} />
                </button>
                <button className="icon" onClick={closeFind} title="Fechar busca (Esc)" aria-label="Fechar busca">
                  <X size={14} />
                </button>
              </div>
            )}

            {keyNotice && (
              <div className="chat-notice-wrap">
                <div className="chat-banner key-stale" role="status">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <span>{keyNoticeText(keyNotice)}</span>
                  <button className="primary" disabled={restarting} onClick={() => void restartAgent()}>
                    {restarting ? <><Loader2 size={14} className="spin" aria-hidden="true" /> Reiniciando…</> : 'Reiniciar'}
                  </button>
                </div>
              </div>
            )}

            <div className="chat-scroll" ref={scroller} onScroll={onScroll}>
              <div className="chat-col" role="log" aria-live="polite" aria-relevant="additions" aria-label={`Conversa com ${current.data.title}`}>
                {!fullChat && (
                  <div className="chat-empty chat-terminal-empty">
                    <div className="chat-empty-icon chat-empty-provider">
                      <ProviderIcon id={providerId} model={currentModel} size={34} />
                    </div>
                    <h3>Conversa no terminal</h3>
                    <p>
                      O chat completo funciona com Claude Code e opencode. Para {KIND_LABEL[kind]}, use o terminal do cartão ou mande uma mensagem direta abaixo.
                    </p>
                    <div className="chat-terminal-actions">
                      <button className="primary chat-big" onClick={() => onOpenTerminal(id)}>
                        <SquareTerminal size={17} /> Ver no quadro
                      </button>
                    </div>
                    <form
                      className="chat-terminal-form"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void sendTerminal()
                      }}
                    >
                      <textarea
                        className="chat-terminal-input"
                        rows={2}
                        value={termText}
                        disabled={exited}
                        placeholder={exited ? 'Este agente foi encerrado' : `Mensagem para ${current.data.title} (vai para o terminal)…`}
                        aria-label={`Mensagem para o terminal de ${current.data.title}`}
                        onChange={(e) => setTermText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault()
                            void sendTerminal()
                          }
                        }}
                      />
                      <button type="submit" className="primary chat-terminal-send" disabled={exited || !termText.trim()}>
                        <Send size={15} /> Enviar mensagem
                      </button>
                    </form>
                    {termNotice && (
                      <p className="chat-terminal-notice" role="status">
                        {termNotice}
                      </p>
                    )}
                  </div>
                )}
                {fullChat && !loaded && <div className="chat-loading">Carregando conversa…</div>}
                {kind === 'opencode' && loaded && !showConversation && !error && !found && (
                  <div className="chat-empty chat-terminal-empty">
                    <div className="chat-empty-icon chat-empty-provider">
                      <ProviderIcon id={providerId} model={currentModel} size={34} />
                    </div>
                    <h3>Conversa no terminal</h3>
                    <p>O opencode ainda não tem uma conversa salva neste cartão. Mande uma mensagem abaixo para começar ou use o terminal do cartão.</p>
                    <div className="chat-terminal-actions">
                      <button className="primary chat-big" onClick={() => onOpenTerminal(id)}>
                        <SquareTerminal size={17} /> Ver no quadro
                      </button>
                    </div>
                  </div>
                )}
                {fullChat && loaded && !showConversation && (isClaude || error || found) && (
                  <Empty
                    title={error ? 'Não consegui carregar a conversa' : 'Ainda não há conversa para mostrar'}
                    text={error || (exited ? 'Este agente foi encerrado.' : 'Escreva uma mensagem abaixo para começar.')}
                  >
                    {error && (
                      <button className="primary chat-big" onClick={reloadTranscript}>
                        Tentar de novo
                      </button>
                    )}
                  </Empty>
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
                      const msgSearch = find ? { query: find, base: searchInfo.bases.get(it.key) ?? 0, active: activeMatch } : undefined
                      return (
                        <div key={it.key} className={`chat-msg ${it.role} ${first ? 'first' : 'cont'}${it.pending ? ' pending' : ''}${it.failed ? ' failed' : ''}`}>
                          <div className="chat-av">
                            {first && (it.role === 'user' ? <UserAvatar /> : <AgentAvatar preset={preset} presetId={current.data.preset} />)}
                          </div>
                          <div className="chat-bubble">
                            {it.role === 'user' ? (
                              <div className="chat-plain">
                                <HighlightText text={it.text} search={msgSearch} />
                              </div>
                            ) : (
                              <Markdown text={it.text} search={msgSearch} />
                            )}
                            {time && <time className="chat-time">{time}</time>}
                            {it.failed && (
                              <div className="chat-failed">
                                <span title={it.error}>{it.error ? `Não enviada: ${it.error}` : 'Não enviada'}</span>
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

            {(fullChat || exited) && (
            <footer className="chat-input">
              {notice && (
                <div className="chat-toast" role="status">
                  {notice}
                </div>
              )}
              {exited && (
                <div className="chat-banner exited" role="alert">
                  <span>Este agente foi encerrado.</span>
                  <button className="primary" disabled={restarting} onClick={() => void restartAgent()}>
                    {restarting ? <><Loader2 size={14} className="spin" aria-hidden="true" /> Reiniciando…</> : 'Reiniciar'}
                  </button>
                  <button onClick={() => void requestDelete(id)}>Excluir</button>
                </div>
              )}
              {waiting && (
                <div className="chat-banner waiting" role="alert">
                  <b>Este agente está esperando você</b>
                  {blocked ? (
                    <p>
                      {blocked.kind === 'trust'
                        ? 'Ele está pedindo para confirmar se você confia nesta pasta no terminal.'
                        : blocked.kind === 'menu'
                          ? 'Ele está com um menu aberto esperando sua resposta no terminal.'
                          : 'Ele está pedindo uma permissão no terminal.'}
                    </p>
                  ) : (
                    <>
                      {waitInfo?.question && <p>{waitInfo.question}</p>}
                      {!waitInfo?.question && waitInfo?.tool && waitInfo.tool !== 'permission' && <p>Ele pediu para usar: {toolLabel(waitInfo.tool)}.</p>}
                      {multi && <p>Essa pergunta tem várias partes — responda no quadro.</p>}
                    </>
                  )}
                  <div className="chat-banner-btns">
                    {!blocked &&
                      !multi &&
                      wOpts.slice(0, 9).map((o, i) => (
                        <button key={i} className={i === 0 ? 'primary' : ''} onClick={() => answer(i + 1)} title={`Responder ${i + 1}`}>
                          {o}
                        </button>
                      ))}
                    {!blocked && planFallback && (
                      <>
                        <button className="primary" onClick={() => answer(1)}>
                          Aprovar plano
                        </button>
                        <button onClick={dismiss} title="Esc">
                          Continuar planejando
                        </button>
                      </>
                    )}
                    {!blocked && !planFallback && (
                      <button onClick={dismiss} title="Cancelar (Esc)">
                        Cancelar (Esc)
                      </button>
                    )}
                    <button className={blocked ? 'primary' : ''} onClick={() => onOpenTerminal(id)}>
                      Ver no quadro
                    </button>
                  </div>
                </div>
              )}
              {attached.length > 0 && isClaude && (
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
              {fullChat && (
                <>
                  <div className="chat-composer">
                    <textarea
                      ref={taRef}
                      rows={1}
                      value={text}
                      disabled={composerOff}
                      aria-label={`Mensagem para ${current.data.title}`}
                      placeholder={
                        exited
                          ? 'Este agente foi encerrado'
                          : waitLock
                            ? blocked
                              ? 'Responda no terminal (Ver no quadro)'
                              : multi
                                ? 'Responda no quadro'
                                : 'Responda usando os botões acima'
                            : waiting
                              ? 'Escreva aqui para responder…'
                              : `Mensagem para ${current.data.title}…`
                      }
                      onChange={(e) => setText(e.target.value)}
                      onPaste={isClaude ? onPaste : undefined}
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
                    <button
                      className="send-btn"
                      disabled={!canSend}
                      onClick={send}
                      title={!canSend ? (composerOff ? 'Não dá para enviar agora' : 'Escreva uma mensagem primeiro') : 'Enviar (Enter)'}
                      aria-label="Enviar mensagem"
                    >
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
                </>
              )}
            </footer>
            )}
          </>
        ) : (
          <Empty title="Nenhum agente" text='Crie um agente pelo botão "Novo agente" para conversar com ele aqui.'>
            <button className="primary chat-big" onClick={newAgent}>
              <Plus size={17} /> Novo agente
            </button>
          </Empty>
        )}
      </section>
    </div>
  )
}
