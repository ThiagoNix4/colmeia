import { create } from 'zustand'
import { addEdge, applyEdgeChanges, applyNodeChanges, type Edge, type EdgeChange, type Node, type NodeChange } from '@xyflow/react'
import type { DaemonConnState, LayoutItem, NoteCard, Preset, Workspace, WorkspaceEdge } from '../electron/types'
import { toast } from './toast'
import { errorText } from './errors'
import { cardKind } from './components/chatUtil'

export type CardData = {
  preset: string
  title: string
  cwd: string
  model?: string
  effort?: string
  fast?: boolean
  noHibernate?: boolean
  status: 'starting' | 'running' | 'exited' | 'hibernated'
  exitCode: number | null
}
export type CardNode = Node<CardData, 'terminal'>

export type { NoteCard }
export type NotePatch = Partial<Omit<NoteCard, 'id' | 'workspace'>>

/** Contrato de window.canvas.notes (electron/preload.ts). */
export interface NotesApi {
  list: (workspace: string) => Promise<NoteCard[]>
  create: (workspace: string, title: string) => Promise<NoteCard>
  update: (workspace: string, id: string, patch: NotePatch) => Promise<NoteCard>
  remove: (workspace: string, id: string, deleteFile?: boolean) => Promise<void>
  read: (workspace: string, ref: string) => Promise<{ body: string; mtime: number }>
  write: (workspace: string, ref: string, text: string, baseMtime: number) => Promise<{ mtime: number }>
  root: () => Promise<string>
  closed: (workspace: string) => Promise<{ title: string; file: string }[]>
  reopen: (workspace: string, file: string) => Promise<NoteCard>
  dir: (workspace: string) => Promise<string>
  vault: (workspace: string) => Promise<{ dir: string; vault: string }>
  openFolder: (workspace: string) => Promise<void>
  openObsidian: (workspace: string, file: string) => Promise<void>
}

/** Guard: app antigo em execução pode não ter o canal de notas no preload. */
export function notesApi(): NotesApi | undefined {
  return window.canvas.notes as NotesApi | undefined
}

export type NoteData = { title: string; file: string }
export type NoteNode = Node<NoteData, 'note'>
export type CanvasNode = CardNode | NoteNode
export type EdgeMode = NonNullable<WorkspaceEdge['mode']>
export type EdgeData = { mode?: EdgeMode }
export const edgeMode = (e: Edge): EdgeMode => ((e.data as EdgeData | undefined)?.mode ?? 'control')

export const CARD_W = 640
export const CARD_H = 400
export const NOTE_W = 420
export const NOTE_H = 320

/** Cards/notas criados agora: só eles tocam a animação de entrada (não os remontados pelo canvas). */
export const freshIds = new Set<string>()
const markFresh = (id: string) => {
  freshIds.add(id)
  setTimeout(() => freshIds.delete(id), 800)
}

/** Título sem repetir outro card: "Gerente", "Gerente 2", "Gerente 3"… */
export function uniqueTitle(base: string, taken: string[]): string {
  const used = new Set(taken.map((t) => t.toLowerCase()))
  let out = base
  for (let n = 2; used.has(out.toLowerCase()); n++) out = `${base} ${n}`
  return out
}

/** Tira o sufixo antigo de id no título ("Gerente 77fd" → "Gerente") quando o sufixo é o começo do id. */
export function cleanCardTitle(title: string, id: string): string {
  const m = /^(.*\S)\s+([0-9a-f]{4})$/i.exec(title.trim())
  if (!m || !id.toLowerCase().startsWith(m[2].toLowerCase())) return title
  return m[1]
}

/** Chave de API mudou/foi removida: o card aberto ainda usa a chave antiga até reiniciar. */
export type KeyStale = { provider: string; label: string; reason: 'removida' | 'alterada' | 'desligada' }
export function keyNoticeText(k: KeyStale): string {
  const who = k.label || k.provider
  if (k.reason === 'alterada') return `A chave de API de ${who} foi alterada. Reinicie o agente para usar a chave nova.`
  if (k.reason === 'desligada') return `A injeção da chave de API de ${who} foi desligada. Reinicie o agente para parar de usar a chave antiga.`
  return `A chave de API de ${who} foi removida. Reinicie o agente para parar de usar a chave antiga.`
}

/** Agente esperando o usuário (pergunta, permissão ou plano), inferido pelo daemon. */
export type Waiting = { tool: string; question?: string; options: string[]; multi?: boolean }
/** Tela do card bloqueada esperando resposta (confiança de pasta, menu ou permissão). */
export type ScreenBlock = { kind: 'trust' | 'menu' | 'permission' }
/** Mensagem enviada pela UI que ainda não apareceu na conversa gravada (ou falhou). */
export type PendingMsg = { id: string; text: string; at: number; failed?: boolean; error?: string }
/** Pergunta de confirmação genérica (ConfirmHost). */
export type ConfirmAsk = { id: number; title: string; body?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }
// logo depois de responder, o daemon ainda vê a pergunta por um instante: ignora o "esperando" até esse horário
const waitGrace = new Map<string, number>()
/** Estado único de um agente (sidebar, cabeçalho e campo de texto usam o mesmo). */
export type AgentStatus = 'alive' | 'working' | 'waiting' | 'hibernated' | 'waking' | 'exited'
export const STATUS_LABEL: Record<AgentStatus, string> = {
  alive: 'parado',
  working: 'trabalhando',
  waiting: 'esperando você',
  hibernated: 'dormindo',
  waking: 'acordando…',
  exited: 'encerrado'
}

export type ViewMode = 'canvas' | 'chat'
const VIEW_KEY = 'colmeia.viewMode'
const loadViewMode = (): ViewMode => {
  try {
    return localStorage.getItem(VIEW_KEY) === 'chat' ? 'chat' : 'canvas'
  } catch {
    return 'canvas'
  }
}

interface State {
  /** Modo Chat: canvas continua montado (escondido) para os terminais não perderem a saída. */
  viewMode: ViewMode
  setViewMode: (m: ViewMode) => void
  /** Agente aberto no chat (null = Gerente). */
  chatCard: string | null
  /** Card ocupado, inferido da conversa (Modo Chat). */
  chatWorking: Record<string, boolean>
  /** Pulso viajando num link (id do link → instante), disparado quando um card manda texto a outro. */
  pulses: Record<string, number>
  pulseEdge: (from: string, to: string) => void
  setChatWorking: (id: string, w: boolean) => void
  chatWaiting: Record<string, Waiting | undefined>
  setChatWaiting: (id: string, w: Waiting | null) => void
  /** Tela do card esperando resposta (trust/menu/permissão), para todos os provedores. */
  chatBlocked: Record<string, ScreenBlock | undefined>
  setChatBlocked: (id: string, b: ScreenBlock | null) => void
  /** Processo vivo/hibernado, vindo do daemon (o status do canvas escondido pode estar velho). */
  chatLive: Record<string, { alive: boolean; hibernated: boolean }>
  setChatLive: (m: Record<string, { alive: boolean; hibernated: boolean }>) => void
  /** Mensagens novas do agente desde a última vez que o chat dele esteve aberto. */
  chatUnread: Record<string, number>
  addUnread: (id: string, n: number) => void
  clearUnread: (id: string) => void
  /** Bolhas pendentes/"Não enviada" por agente (sobrevivem à troca de agente no chat). */
  chatPending: Record<string, PendingMsg[]>
  setPendingMsgs: (id: string, list: PendingMsg[]) => void
  /** Respondeu à pergunta: some o aviso já e ignora "esperando" por `ms`. */
  holdWaiting: (id: string, ms: number) => void
  chatDrafts: Record<string, string>
  setDraft: (id: string, text: string) => void
  /** Mensagem enviada a um agente dormindo; vale até ele acordar. */
  chatWaking: Record<string, boolean>
  setWaking: (id: string, on: boolean) => void
  /** Troca de workspace: esquece o estado de chat de quem não está mais aqui. */
  pruneChat: (keep: Set<string>) => void
  /** Conexão com o daemon (cards e aviso global). */
  conn: DaemonConnState
  setConn: (c: DaemonConnState) => void
  /** Cards que ainda usam chave de API antiga (removida/alterada/desligada). */
  keyStale: Record<string, KeyStale>
  markKeyStale: (provider: string, reason: KeyStale['reason']) => void
  clearKeyStale: (id: string) => void
  clearKeyStaleReason: (provider: string, reason: KeyStale['reason']) => void
  /** Confirmação genérica (diálogo do app). */
  confirmAsk: ConfirmAsk | null
  ready: boolean
  workspace: string
  workspaces: string[]
  cwd: string
  presets: Preset[]
  nodes: CanvasNode[]
  edges: Edge[]
  viewport?: Workspace['viewport']
  onNodesChange: (c: NodeChange<CanvasNode>[]) => void
  onEdgesChange: (c: EdgeChange[]) => void
  connect: (source: string, target: string, sourceHandle?: string, targetHandle?: string, mode?: EdgeMode) => void
  unlink: (a: string, b: string) => void
  removeEdge: (id: string) => void
  reverseEdge: (id: string) => void
  setEdgeMode: (id: string, mode: EdgeMode) => void
  addCard: (
    card: { id: string; preset: string; title: string; cwd: string; model?: string; effort?: string; noHibernate?: boolean },
    pos: { x: number; y: number },
    size?: { width?: number; height?: number }
  ) => void
  removeCard: (id: string) => void
  patchCard: (id: string, patch: Partial<CardData>) => void
  addNote: (note: NoteCard, pos: { x: number; y: number }) => void
  removeNote: (id: string) => void
  patchNote: (id: string, patch: Partial<NoteData>) => void
  applyLayout: (cards: LayoutItem[], notes: LayoutItem[]) => void
  linkFrom: string | null
  set: (s: Partial<State>) => void
}

// Posição/tamanho da nota vão para o índice do main (não para Workspace.cards)
const noteTimers = new Map<string, ReturnType<typeof setTimeout>>()

function scheduleNoteGeometry(get: () => State, node: NoteNode) {
  const id = node.id
  const pending = noteTimers.get(id)
  if (pending) clearTimeout(pending)
  noteTimers.set(
    id,
    setTimeout(() => {
      noteTimers.delete(id)
      // fechou o card ou trocou de workspace nesse meio tempo
      if (!get().nodes.some((n) => n.id === id)) return
      const w = node.width ?? node.measured?.width
      const h = node.height ?? node.measured?.height
      const patch: NotePatch = { x: node.position.x, y: node.position.y }
      if (w != null) patch.width = w
      if (h != null) patch.height = h
      // workspace lido na hora do disparo (rename no meio do debounce)
      notesApi()
        ?.update(get().workspace, id, patch)
        .catch((err) => toast.erro(`Não consegui salvar a posição da nota: ${errorText(err)}`))
    }, 350)
  )
}

export const useStore = create<State>((set, get) => ({
  viewMode: loadViewMode(),
  setViewMode: (m) => {
    try {
      localStorage.setItem(VIEW_KEY, m)
    } catch {
      /* sem localStorage: vale só nesta sessão */
    }
    set({ viewMode: m })
  },
  chatCard: null,
  chatWorking: {},
  pulses: {},
  pulseEdge: (from, to) => {
    const hit = get().edges.filter((e) => (e.source === from && e.target === to) || (e.source === to && e.target === from))
    if (!hit.length) return
    const at = Date.now()
    const next = { ...get().pulses }
    for (const e of hit) next[e.id] = at
    set({ pulses: next })
    setTimeout(() => {
      const cur = get().pulses
      const left = { ...cur }
      let changed = false
      for (const e of hit) if (left[e.id] === at) { delete left[e.id]; changed = true }
      if (changed) set({ pulses: left })
    }, 1400)
  },
  setChatWorking: (id, w) => {
    if (!!get().chatWorking[id] !== w) set({ chatWorking: { ...get().chatWorking, [id]: w } })
  },
  conn: { state: 'online' },
  setConn: (c) => {
    // Reconexão/queda pode remontar os cards: modo rápido é só da sessão atual, então deixa de valer.
    if (c.state !== 'online') {
      const st = get()
      if (st.nodes.some((n) => n.type === 'terminal' && n.data.fast)) {
        set({
          conn: c,
          nodes: st.nodes.map((n) => (n.type === 'terminal' && n.data.fast ? { ...n, data: { ...n.data, fast: false } } : n))
        })
        return
      }
    }
    set({ conn: c })
  },
  keyStale: {},
  markKeyStale: (provider, reason) => {
    const st = get()
    const label = provider === 'claude' ? 'Claude' : provider === 'codex' ? 'Codex' : provider === 'opencode' ? 'opencode' : provider
    const next = { ...st.keyStale }
    let changed = false
    for (const n of st.nodes) {
      if (n.type !== 'terminal') continue
      const preset = st.presets.find((p) => p.id === n.data.preset)
      if (cardKind(preset, n.data.preset) !== provider) continue
      const lv = st.chatLive[n.id]
      const alive = lv ? lv.alive && !lv.hibernated : n.data.status === 'running' || n.data.status === 'starting'
      if (!alive) continue
      next[n.id] = { provider, label, reason }
      changed = true
    }
    if (changed) set({ keyStale: next })
  },
  clearKeyStale: (id) => {
    const cur = get().keyStale
    if (!cur[id]) return
    const next = { ...cur }
    delete next[id]
    set({ keyStale: next })
  },
  clearKeyStaleReason: (provider, reason) => {
    const cur = get().keyStale
    let changed = false
    const next = { ...cur }
    for (const id of Object.keys(next)) {
      if (next[id].provider === provider && next[id].reason === reason) {
        delete next[id]
        changed = true
      }
    }
    if (changed) set({ keyStale: next })
  },
  confirmAsk: null,
  chatWaiting: {},
  setChatWaiting: (id, w) => {
    const cur = get().chatWaiting[id]
    if (w && (waitGrace.get(id) ?? 0) > Date.now()) w = null
    if (!w) {
      if (cur) set({ chatWaiting: { ...get().chatWaiting, [id]: undefined } })
      return
    }
    if (cur && cur.tool === w.tool && cur.question === w.question && !cur.multi === !w.multi && cur.options.join('\u0001') === w.options.join('\u0001')) return
    set({ chatWaiting: { ...get().chatWaiting, [id]: w } })
  },
  chatBlocked: {},
  setChatBlocked: (id, b) => {
    const cur = get().chatBlocked[id]
    if (!b) {
      if (cur) set({ chatBlocked: { ...get().chatBlocked, [id]: undefined } })
      return
    }
    if (cur?.kind === b.kind) return
    set({ chatBlocked: { ...get().chatBlocked, [id]: b } })
  },
  chatLive: {},
  setChatLive: (m) => {
    const cur = get().chatLive
    const ks = Object.keys(m)
    if (ks.length === Object.keys(cur).length && ks.every((k) => cur[k] && cur[k].alive === m[k].alive && cur[k].hibernated === m[k].hibernated)) return
    set({ chatLive: m })
  },
  chatUnread: {},
  addUnread: (id, n) => set({ chatUnread: { ...get().chatUnread, [id]: (get().chatUnread[id] ?? 0) + n } }),
  clearUnread: (id) => {
    if (get().chatUnread[id]) set({ chatUnread: { ...get().chatUnread, [id]: 0 } })
  },
  chatPending: {},
  setPendingMsgs: (id, list) => {
    const cur = get().chatPending
    if (!list.length) {
      if (cur[id]) set({ chatPending: Object.fromEntries(Object.entries(cur).filter(([k]) => k !== id)) })
      return
    }
    set({ chatPending: { ...cur, [id]: list } })
  },
  holdWaiting: (id, ms) => {
    waitGrace.set(id, Date.now() + ms)
    get().setChatWaiting(id, null)
  },
  chatDrafts: {},
  setDraft: (id, text) => set({ chatDrafts: { ...get().chatDrafts, [id]: text } }),
  chatWaking: {},
  setWaking: (id, on) => {
    if (!!get().chatWaking[id] !== on) set({ chatWaking: { ...get().chatWaking, [id]: on } })
  },
  pruneChat: (keep) => {
    for (const k of [...waitGrace.keys()]) if (!keep.has(k)) waitGrace.delete(k)
    for (const [id, t] of noteTimers) if (!keep.has(id)) (clearTimeout(t), noteTimers.delete(id))
    const f = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([k]) => keep.has(k))) as Record<string, T>
    const s = get()
    set({
      chatCard: s.chatCard && keep.has(s.chatCard) ? s.chatCard : null,
      chatWorking: f(s.chatWorking),
      chatWaiting: f(s.chatWaiting),
      chatBlocked: f(s.chatBlocked),
      chatLive: f(s.chatLive),
      chatUnread: f(s.chatUnread),
      chatDrafts: f(s.chatDrafts),
      chatPending: f(s.chatPending),
      chatWaking: f(s.chatWaking),
      keyStale: f(s.keyStale)
    })
  },
  ready: false,
  workspace: 'default',
  workspaces: [],
  cwd: '',
  presets: [],
  nodes: [],
  edges: [],
  onNodesChange: (c) => {
    const prev = get().nodes
    const nodes = applyNodeChanges(c, prev)
    set({ nodes })
    // só mudanças de posição/tamanho de notas (evita O(n²) por frame)
    const touched = new Set<string>()
    for (const ch of c) if (ch.type === 'position' || ch.type === 'dimensions') touched.add(ch.id)
    if (touched.size) {
      for (const n of nodes) if (n.type === 'note' && touched.has(n.id)) scheduleNoteGeometry(get, n)
    }
  },
  onEdgesChange: (c) => set({ edges: applyEdgeChanges(c, get().edges) }),
  unlink: (a, b) =>
    set({ edges: get().edges.filter((e) => !((e.source === a && e.target === b) || (e.source === b && e.target === a))) }),
  removeEdge: (id) => set({ edges: get().edges.filter((e) => e.id !== id) }),
  reverseEdge: (id) => {
    const edges = get().edges
    const cur = edges.find((e) => e.id === id)
    if (!cur) return
    // já existe um link no sentido inverso: faz merge (sem duplicar id) e remove o original
    const other = edges.find((e) => e.source === cur.target && e.target === cur.source)
    if (other) {
      set({ edges: edges.filter((e) => e.id !== id).map((e) => (e === other ? { ...e, data: { ...(e.data as EdgeData | undefined), mode: edgeMode(cur) } } : e)) })
      return
    }
    const newId = `e-${cur.target}-${cur.source}`
    set({
      edges: edges.map((e) =>
        e.id === id
          ? {
              ...e,
              id: edges.some((x) => x.id === newId) ? e.id : newId,
              source: e.target,
              target: e.source,
              sourceHandle: e.targetHandle,
              targetHandle: e.sourceHandle
            }
          : e
      )
    })
  },
  setEdgeMode: (id, mode) =>
    set({ edges: get().edges.map((e) => (e.id === id ? { ...e, data: { ...(e.data as EdgeData | undefined), mode } } : e)) }),
  connect: (source, target, sourceHandle, targetHandle, mode) => {
    if (source === target) return
    const { nodes, edges } = get()
    const a = nodes.find((n) => n.id === source)
    const b = nodes.find((n) => n.id === target)
    // ambos precisam existir; nota↔nota não tem efeito (nota não chama CLI)
    if (!a || !b || (a.type === 'note' && b.type === 'note')) return
    // upsert: mesma direção só atualiza o modo; direção oposta/nova adiciona
    const same = edges.find((e) => e.source === source && e.target === target)
    if (same) {
      if (mode && mode !== edgeMode(same))
        set({ edges: edges.map((e) => (e === same ? { ...e, data: { ...(e.data as EdgeData | undefined), mode } } : e)) })
      return
    }
    set({
      edges: addEdge(
        {
          id: `e-${source}-${target}`,
          source,
          target,
          sourceHandle,
          targetHandle,
          type: 'smart',
          data: { mode: mode ?? 'control' } satisfies EdgeData
        },
        edges
      )
    })
  },
  linkFrom: null,
  applyLayout: (cards, notes) => {
    const ids = new Set(get().nodes.map((n) => n.id))
    const changes: NodeChange<CanvasNode>[] = []
    for (const it of [...cards, ...notes]) {
      if (!ids.has(it.id)) continue
      changes.push({ type: 'position', id: it.id, position: { x: it.x, y: it.y } })
      changes.push({ type: 'dimensions', id: it.id, dimensions: { width: it.width, height: it.height }, setAttributes: true })
    }
    if (changes.length) get().onNodesChange(changes)
  },
  addCard: (card, pos, size) => {
    if (get().nodes.some((n) => n.id === card.id)) return
    const node: CardNode = {
      id: card.id,
      type: 'terminal',
      position: pos,
      width: size?.width || CARD_W,
      height: size?.height || CARD_H,
      dragHandle: '.card-header',
      data: {
        preset: card.preset,
        title: cleanCardTitle(card.title, card.id),
        cwd: card.cwd,
        ...(card.model ? { model: card.model } : {}),
        ...(card.effort ? { effort: card.effort } : {}),
        ...(card.noHibernate ? { noHibernate: true } : {}),
        status: 'starting',
        exitCode: null
      }
    }
    markFresh(card.id)
    set({ nodes: [...get().nodes.map((n) => ({ ...n, selected: false })), { ...node, selected: true }] })
  },
  addNote: (note, pos) => {
    if (get().nodes.some((n) => n.id === note.id)) return
    const width = note.width || NOTE_W
    const height = note.height || NOTE_H
    const node: NoteNode = {
      id: note.id,
      type: 'note',
      position: pos,
      width,
      height,
      dragHandle: '.card-header',
      data: { title: note.title, file: note.file }
    }
    markFresh(note.id)
    set({ nodes: [...get().nodes.map((n) => ({ ...n, selected: false })), { ...node, selected: true }] })
    // grava já a posição do freeSpot(), senão o card volta para 0,0 ao reabrir o workspace
    notesApi()
      ?.update(get().workspace, note.id, { x: pos.x, y: pos.y, width, height })
      .catch((err) => toast.erro(`Não consegui salvar a posição da nota: ${errorText(err)}`))
  },
  removeCard: (id) => {
    const st = get()
    const drop = <T,>(r: Record<string, T>) => {
      if (!(id in r)) return r
      const out = { ...r }
      delete out[id]
      return out
    }
    set({
      nodes: st.nodes.filter((n) => n.id !== id),
      edges: st.edges.filter((e) => e.source !== id && e.target !== id),
      chatWorking: drop(st.chatWorking),
      chatWaiting: drop(st.chatWaiting),
      chatBlocked: drop(st.chatBlocked),
      chatLive: drop(st.chatLive),
      chatUnread: drop(st.chatUnread),
      chatDrafts: drop(st.chatDrafts),
      chatPending: drop(st.chatPending),
      chatWaking: drop(st.chatWaking),
      keyStale: drop(st.keyStale)
    })
  },
  removeNote: (id) => {
    const pending = noteTimers.get(id)
    if (pending) {
      clearTimeout(pending)
      noteTimers.delete(id)
    }
    get().removeCard(id)
  },
  patchCard: (id, patch) => {
    const cur = get().nodes.find((n) => n.id === id)
    const prevStatus = cur?.type === 'terminal' ? cur.data.status : undefined
    // Modo rápido do Claude é só da sessão atual: processo que sai, hiberna ou acorda volta desligado.
    const resetFast =
      patch.fast === undefined &&
      (patch.status === 'exited' || patch.status === 'hibernated' || (prevStatus === 'hibernated' && patch.status === 'running'))
    const next: Partial<State> = {
      nodes: get()
        .nodes.map((n) =>
          n.id === id && n.type === 'terminal' ? { ...n, data: { ...n.data, ...patch, ...(resetFast ? { fast: false } : {}) } } : n
        )
    }
    if ((patch.status === 'exited' || patch.status === 'hibernated') && get().keyStale[id]) {
      const ks = { ...get().keyStale }
      delete ks[id]
      next.keyStale = ks
    }
    set(next)
  },
  patchNote: (id, patch) => {
    const node = get().nodes.find((n) => n.id === id)
    if (!node || node.type !== 'note') return
    set({
      nodes: get().nodes.map((n) => (n.id === id && n.type === 'note' ? { ...n, data: { ...n.data, ...patch } } : n))
    })
    if (patch.title) {
      notesApi()
        ?.update(get().workspace, id, { title: patch.title })
        .catch((err) => toast.erro(`Não consegui salvar o título da nota: ${errorText(err)}`))
    }
  },
  set: (s) => set(s)
}))

type Snap = ReturnType<typeof useStore.getState>

/** Estado do agente: fonte única (daemon > canvas), usada por sidebar, cabeçalho e campo de texto. */
export function agentStatusOf(s: Snap, id: string): AgentStatus {
  const n = s.nodes.find((x) => x.id === id)
  if (!n || n.type !== 'terminal') return 'exited'
  const lv = s.chatLive[id]
  const hib = lv ? lv.hibernated : n.data.status === 'hibernated'
  const gone = lv ? !lv.alive && !lv.hibernated : n.data.status === 'exited'
  if (gone) return 'exited'
  if (hib) return s.chatWaking[id] ? 'waking' : 'hibernated'
  if (s.chatWaiting[id] || s.chatBlocked[id]) return 'waiting'
  if (s.chatWorking[id]) return 'working'
  return 'alive'
}

/** Agente vivo (rodando, parado, trabalhando ou esperando você). */
export function agentRunning(s: Snap, id: string): boolean {
  const st = agentStatusOf(s, id)
  return st === 'alive' || st === 'working' || st === 'waiting' || st === 'waking'
}

export const useAgentStatus = (id: string): AgentStatus => useStore((s) => agentStatusOf(s, id))

export function toWorkspace(s: State, viewport?: Workspace['viewport']): Workspace {
  return {
    name: s.workspace,
    cwd: s.cwd,
    root: s.cwd, // pasta do projeto: o daemon lê root (senão cwd legado)
    viewport,
    // notas ficam no índice próprio do main, não no Workspace.cards
    cards: s.nodes
      .filter((n): n is CardNode => n.type === 'terminal')
      .map((n) => ({
        id: n.id,
        preset: n.data.preset,
        title: n.data.title,
        cwd: n.data.cwd,
        ...(n.data.noHibernate ? { noHibernate: true } : {}),
        ...(n.data.model ? { model: n.data.model } : {}),
        ...(n.data.effort ? { effort: n.data.effort } : {}),
        x: n.position.x,
        y: n.position.y,
        width: n.width ?? n.measured?.width ?? CARD_W,
        height: n.height ?? n.measured?.height ?? CARD_H
      })),
    edges: s.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
      ...(e.targetHandle ? { targetHandle: e.targetHandle } : {}),
      mode: edgeMode(e)
    }))
  }
}
