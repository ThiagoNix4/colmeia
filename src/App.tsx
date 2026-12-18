import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MiniMap,
  ReactFlow,
  SelectionMode,
  useReactFlow,
  type Connection,
  type Edge
} from '@xyflow/react'
import TerminalNode from './nodes/TerminalNode'
import NoteNode from './nodes/NoteNode'
import SmartEdge from './edges/SmartEdge'
import Toolbar from './components/Toolbar'
import BroadcastBar from './components/BroadcastBar'
import ChatView from './components/ChatView'
import Logo from './components/Logo'
import CardMenu from './components/CardMenu'
import PaneMenu from './components/PaneMenu'
import { ModelPickerHost } from './components/ModelPicker'
import { deleteCard, startCanvasRename, stopCards } from './cardActions'
import ConfirmHost from './components/ConfirmHost'
import Toasts from './components/Toasts'
import { useChatMonitor } from './useChatMonitor'
import { AlertTriangle, BookOpen, Copy, CopyPlus, Crosshair, FolderOpen, Link, Loader2, Pencil, Plus, RotateCw, Trash2, X } from './components/icons'
import { askConfirm } from './confirm'
import { toast } from './toast'
import { useMenuNav } from './components/menuNav'
import ShortcutsPanel from './components/ShortcutsPanel'
import { isInsideXterm, isMenuOrDialogOpen, shouldIgnoreShortcut } from './keyGuards'
import { CARD_H, CARD_W, NOTE_H, NOTE_W, cleanCardTitle, edgeMode, notesApi, toWorkspace, uniqueTitle, useStore, type CanvasNode, type CardNode, type NoteCard, type NoteNode as NoteNodeModel } from './store'
import type { CanvasEvent, Preset, Workspace } from '../electron/types'
import { errorText } from './errors'
import './components/Welcome.css'

const nodeTypes = { terminal: TerminalNode, note: NoteNode }
const edgeTypes = { smart: SmartEdge }
const defaultEdgeOptions = { type: 'smart' }


/** Erros de ipcRenderer.invoke vêm como "Error invoking remote method 'x': Error: msg". */
function ipcError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err)
  return new Error(raw.replace(/^.*?Error invoking remote method '[^']*':\s*(Error:\s*)?/, ''))
}

type FlowCanvasProps = {
  scheduleSave: () => void
  onEdgeMenu: (id: string, x: number, y: number) => void
  onNodeMenu: (id: string, x: number, y: number) => void
  onPaneMenu: (x: number, y: number) => void
  onPaneClick: () => void
  onMoveStart: () => void
}

/** Ilha do ReactFlow: assina nodes/edges só aqui, para arrastar um card não re-renderizar o resto do app. */
const FlowCanvas = memo(function FlowCanvas({ scheduleSave, onEdgeMenu, onNodeMenu, onPaneMenu, onPaneClick, onMoveStart }: FlowCanvasProps) {
  const nodes = useStore((s) => s.nodes)
  const edges = useStore((s) => s.edges)
  const presets = useStore((s) => s.presets)
  const linkFrom = useStore((s) => s.linkFrom)
  const onNodesChange = useStore((s) => s.onNodesChange)
  const onEdgesChange = useStore((s) => s.onEdgesChange)
  const connect = useStore((s) => s.connect)
  const shownNodes = useMemo(
    () => (linkFrom ? nodes.map((n) => (n.id === linkFrom ? { ...n, className: 'link-src' } : n)) : nodes),
    [nodes, linkFrom]
  )
  const minimapColor = useMemo(() => {
    const map = new Map(presets.map((p) => [p.id, p.color]))
    return (n: CanvasNode) => (n.type === 'note' ? '#e8b04a' : map.get(n.data.preset) ?? '#8f8576')
  }, [presets])
  const onConnect = useCallback(
    (c: Connection) => connect(c.source, c.target, c.sourceHandle ?? undefined, c.targetHandle ?? undefined),
    [connect]
  )
  const onLinkClick = useCallback((id: string) => {
    const st = useStore.getState()
    const src = st.linkFrom
    if (!src || src === id) return
    const a = st.nodes.find((n) => n.id === src)
    const b = st.nodes.find((n) => n.id === id)
    if (!a || !b || (a.type === 'note' && b.type === 'note')) return
    if (st.edges.some((e) => (e.source === src && e.target === id) || (e.source === id && e.target === src))) st.unlink(src, id)
    else st.connect(src, id)
  }, [])

  return (
    <ReactFlow<CanvasNode>
      nodes={shownNodes}
      edges={edges}
      nodeTypes={nodeTypes}
      // onlyRenderVisibleElements removido: replay do daemon (anel 512KB) não preserva seleção/scrollback
      edgeTypes={edgeTypes}
      defaultEdgeOptions={defaultEdgeOptions}
      connectionMode={ConnectionMode.Loose}
      onNodesChange={onNodesChange}
      onEdgesChange={onEdgesChange}
      onConnect={onConnect}
      onMoveEnd={() => {
        scheduleSave()
        window.dispatchEvent(new CustomEvent('colmeia:viewport-changed'))
      }}
      minZoom={0.1}
      maxZoom={2}
      panOnScroll
      zoomOnScroll={false}
      zoomActivationKeyCode="Control"
      panOnDrag={[1, 2]}
      selectionOnDrag
      selectionMode={SelectionMode.Partial}
      selectionKeyCode={null}
      multiSelectionKeyCode={['Control', 'Shift']}
      deleteKeyCode={['Delete', 'Backspace']}
      onSelectionStart={() => {
        // tira o foco do terminal/nota: senão o Delete vai para o xterm e não para o canvas
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      }}
      onBeforeDelete={async ({ nodes: sel, edges }) => {
        // cards/notas fecham pelo próprio close() (mata o pty, salva a nota), igual ao X
        if (sel.length) {
          const ok = await askConfirm({
            title: `Fechar ${sel.length} ${sel.length === 1 ? 'cartão selecionado' : 'cartões selecionados'}?`,
            body: 'Os terminais e notas selecionados serão fechados.',
            confirmLabel: 'Fechar',
            danger: true
          })
          if (ok) window.dispatchEvent(new CustomEvent('colmeia:close-nodes', { detail: sel.map((n) => n.id) }))
          return false
        }
        return edges.length ? { nodes: [], edges } : false
      }}
      onEdgeContextMenu={(e, edge) => {
        e.preventDefault()
        onEdgeMenu(edge.id, e.clientX, e.clientY)
      }}
      onPaneClick={onPaneClick}
      onPaneContextMenu={(e) => {
        e.preventDefault()
        onPaneMenu(e.clientX, e.clientY)
      }}
      onNodeClick={(_e, n) => onLinkClick(n.id)}
      onNodeContextMenu={(e, n) => {
        e.preventDefault()
        onNodeMenu(n.id, e.clientX, e.clientY)
      }}
      onMoveStart={onMoveStart}
      isValidConnection={(c) => {
        const ns = useStore.getState().nodes
        const a = ns.find((n) => n.id === c.source)
        const b = ns.find((n) => n.id === c.target)
        return !!a && !!b && !(a.type === 'note' && b.type === 'note')
      }}
      proOptions={{ hideAttribution: true }}
      colorMode="dark"
    >
      <Background variant={BackgroundVariant.Dots} gap={28} size={1.4} color="#2b2318" />
      {nodes.length > 0 && <MiniMap<CanvasNode> pannable zoomable nodeColor={minimapColor} maskColor="#100e0bcc" />}
      <Controls showInteractive={false} />
    </ReactFlow>
  )
})

function EdgeMenu({ id, x, y, onClose }: { id: string; x: number; y: number; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  useMenuNav(ref, onClose)
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [onClose])
  useEffect(() => {
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    setPos({ left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) })
  }, [x, y])
  const edge = useStore((s) => s.edges.find((e) => e.id === id))
  const nodes = useStore((s) => s.nodes)
  if (!edge) return null
  const mode = edgeMode(edge)
  const bothTerm = ['source', 'target'].every((k) => nodes.find((n) => n.id === edge[k as 'source' | 'target'])?.type === 'terminal')
  const act = (fn: () => void) => () => {
    fn()
    onClose()
  }
  const st = useStore.getState()
  return (
    <div
      className="edge-menu"
      ref={ref}
      role="menu"
      aria-label="Ações do link"
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button role="menuitem" className="danger" onClick={act(() => st.removeEdge(id))}>
        <Trash2 size={14} /> Excluir
      </button>
      <button
        role="menuitem"
        onClick={act(() => st.reverseEdge(id))}
        title="Inverter quem comanda quem"
      >
        <RotateCw size={14} /> Inverter direção
      </button>
      {bothTerm && (
        <button
          role="menuitem"
          onClick={act(() => st.setEdgeMode(id, mode === 'pipe' ? 'control' : 'pipe'))}
          title={
            mode === 'pipe'
              ? 'Este link comanda o agente e encaminha o resumo dele. Clique para deixar só comandando.'
              : 'Este link só comanda o agente destino. Clique para também encaminhar o resumo dele.'
          }
        >
          <Link size={14} />{' '}
          {mode === 'pipe' ? 'Link: comanda e encaminha o resumo (mudar para só comandar)' : 'Link: comanda (mudar para encaminhar o resumo)'}
        </button>
      )}
    </div>
  )
}

function NoteMenu({
  id,
  x,
  y,
  workspace,
  file,
  onClose,
  onRename,
  onDuplicate,
  onLink,
  onDelete
}: {
  id: string
  x: number
  y: number
  workspace: string
  file: string
  onClose: () => void
  onRename: () => void
  onDuplicate: () => void
  onLink: () => void
  onDelete: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x, top: y })
  const [obsidian, setObsidian] = useState(false)
  useMenuNav(ref, onClose)
  useEffect(() => {
    let live = true
    notesApi()
      ?.vault?.(workspace)
      .then((r) => live && setObsidian(!!r?.vault))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [workspace])
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [onClose])
  useEffect(() => {
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    setPos({ left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) })
  }, [x, y, obsidian])
  const act = (fn: () => void) => () => {
    onClose()
    fn()
  }
  const openFolder = async () => {
    try {
      await window.canvas.notes.openFolder(workspace)
    } catch (err) {
      toast.erro(`Não consegui abrir a pasta das notas: ${errorText(err)}`)
    }
  }
  const openObsidian = async () => {
    try {
      await window.canvas.notes.openObsidian(workspace, file)
    } catch (err) {
      toast.erro(`Não consegui abrir no Obsidian: ${errorText(err)}`)
    }
  }
  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(file)
      toast.ok('Caminho da nota copiado')
    } catch (err) {
      toast.erro(`Não consegui copiar o caminho: ${errorText(err)}`)
    }
  }
  return (
    <div
      className="edge-menu card-menu note-menu"
      ref={ref}
      role="menu"
      aria-label="Ações da nota"
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button role="menuitem" onClick={act(() => setTimeout(onRename, 80))}>
        <Pencil size={14} /> Renomear <kbd>F2</kbd>
      </button>
      <button role="menuitem" onClick={act(onDuplicate)}>
        <CopyPlus size={14} /> Duplicar
      </button>
      <button role="menuitem" onClick={act(onLink)}>
        <Link size={14} /> Criar link
      </button>
      {obsidian && (
        <button role="menuitem" onClick={act(() => void openObsidian())} title="Abrir este arquivo .md no Obsidian">
          <BookOpen size={14} /> Abrir no Obsidian
        </button>
      )}
      <button role="menuitem" onClick={act(() => void openFolder())} title="Abrir a pasta das notas no gerenciador de arquivos">
        <FolderOpen size={14} /> Abrir pasta das notas
      </button>
      <button role="menuitem" onClick={act(() => void copyPath())} title={file}>
        <Copy size={14} /> Copiar caminho
      </button>
      <div className="menu-sep" role="separator" />
      <button role="menuitem" className="danger" title="Fechar (o arquivo .md continua salvo)" onClick={act(onDelete)}>
        <X size={14} /> Fechar (o arquivo .md continua salvo)
      </button>
    </div>
  )
}

export default function App() {
  const ready = useStore((s) => s.ready)
  const viewMode = useStore((s) => s.viewMode)
  const hasCards = useStore((s) => s.nodes.some((n) => n.type === 'terminal'))
  const hasNotes = useStore((s) => s.nodes.some((n) => n.type === 'note'))
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [paneMenu, setPaneMenu] = useState<{ x: number; y: number; flow: { x: number; y: number } } | null>(null)
  const pendingPos = useRef<{ x: number; y: number; at: number } | null>(null)
  const openShortcuts = useCallback(() => setShortcutsOpen(true), [])
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), [])
  const [bootError, setBootError] = useState('')
  const conn = useStore((s) => s.conn)
  const loadSeq = useRef(0)
  const wsOp = useRef(0)
  const rf = useReactFlow()
  const rfRef = useRef(rf)
  rfRef.current = rf
  const openTermTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(openTermTimer.current), [])

  /** Posição livre perto do centro da tela (ou ao lado de outro card), sem sobrepor cards. */
  /** Posição sugerida pelo daemon, se estiver livre. */
  const suggested = useCallback((it: { x?: number; y?: number }, w?: number, h?: number) => {
    if (typeof it.x !== 'number' || typeof it.y !== 'number') return undefined
    const p = { x: it.x, y: it.y }
    const cw = w || CARD_W
    const ch = h || CARD_H
    const hit = useStore.getState().nodes.some((n) => {
      const nw = n.width ?? n.measured?.width ?? CARD_W
      const nh = n.height ?? n.measured?.height ?? CARD_H
      return p.x < n.position.x + nw && p.x + cw > n.position.x && p.y < n.position.y + nh && p.y + ch > n.position.y
    })
    if (hit) return undefined
    // fora da tela? deixa o freeSpot achar um lugar visível
    const el = document.querySelector('.canvas .react-flow') as HTMLElement | null
    const r = el?.getBoundingClientRect()
    if (r && r.width && r.height) {
      const tl = rfRef.current.screenToFlowPosition({ x: r.left, y: r.top })
      const br = rfRef.current.screenToFlowPosition({ x: r.right, y: r.bottom })
      if (p.x < tl.x || p.y < tl.y || p.x + cw > br.x || p.y + ch > br.y) return undefined
    }
    return p
  }, [])

  /** Área do canvas visível, em coordenadas do fluxo. */
  const viewRect = useCallback(() => {
    const el = document.querySelector('.canvas .react-flow') as HTMLElement | null
    const r = el?.getBoundingClientRect()
    if (!r || !r.width || !r.height) return null
    const tl = rfRef.current.screenToFlowPosition({ x: r.left, y: r.top })
    const br = rfRef.current.screenToFlowPosition({ x: r.right, y: r.bottom })
    return { x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y }
  }, [])

  /** Se o card novo não cabe inteiro na tela, leva o canvas até ele (suave). */
  const reveal = useCallback(
    (p: { x: number; y: number }, w = CARD_W, h = CARD_H) => {
      const v = viewRect()
      if (!v) return
      const m = 24
      if (p.x >= v.x + m && p.y >= v.y + m && p.x + w <= v.x + v.w - m && p.y + h <= v.y + v.h - m) return
      const rf = rfRef.current
      const zoom = rf.getViewport().zoom
      if (w + m * 2 <= v.w && h + m * 2 <= v.h) rf.setCenter(p.x + w / 2, p.y + h / 2, { zoom, duration: 350 })
      else rf.fitBounds({ x: p.x, y: p.y, width: w, height: h }, { padding: 0.12, duration: 350 })
    },
    [viewRect]
  )

  /** Posição livre dentro da tela (perto do centro ou ao lado de outro card), sem sobrepor cards. */
  const freeSpot = useCallback(
    (nearId?: string, cw = CARD_W, ch = CARD_H) => {
      const { nodes } = useStore.getState()
      const GAP = 40
      const overlaps = (p: { x: number; y: number }) =>
        nodes.some((n) => {
          const w = n.width ?? n.measured?.width ?? CARD_W
          const h = n.height ?? n.measured?.height ?? CARD_H
          return p.x < n.position.x + w + GAP && p.x + cw + GAP > n.position.x && p.y < n.position.y + h + GAP && p.y + ch + GAP > n.position.y
        })
      const view = viewRect()
      const m = 24
      const inside = (p: { x: number; y: number }) =>
        !view || (p.x >= view.x + m && p.y >= view.y + m && p.x + cw <= view.x + view.w - m && p.y + ch <= view.y + view.h - m)
      const near = nearId ? nodes.find((n) => n.id === nearId) : undefined
      const c = view
        ? { x: view.x + view.w / 2, y: view.y + view.h / 2 }
        : rfRef.current.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
      const origin = near
        ? { x: near.position.x + (near.width ?? CARD_W) + 80, y: near.position.y }
        : { x: c.x - cw / 2, y: c.y - ch / 2 }
      if (!overlaps(origin) && inside(origin)) return origin
      // procura em anéis crescentes ao redor da origem; prefere o que fica dentro da tela
      const stepX = cw + GAP
      const stepY = ch + GAP
      let firstFree: { x: number; y: number } | undefined = !overlaps(origin) ? origin : undefined
      for (let r = 1; r < 12; r++) {
        const ring: { x: number; y: number }[] = []
        for (let dx = -r; dx <= r; dx++)
          for (let dy = -r; dy <= r; dy++)
            if (Math.max(Math.abs(dx), Math.abs(dy)) === r) ring.push({ x: origin.x + dx * stepX, y: origin.y + dy * stepY })
        ring.sort((a, b) => Math.hypot(a.x - origin.x, a.y - origin.y) - Math.hypot(b.x - origin.x, b.y - origin.y))
        for (const p of ring) {
          if (overlaps(p) || (near && p.x < near.position.x)) continue
          if (inside(p)) return p
          firstFree ??= p
        }
      }
      return firstFree ?? { x: origin.x + 40, y: origin.y + 40 }
    },
    [viewRect]
  )

  const loadWorkspace = useCallback(async (name?: string) => {
    const seq = ++loadSeq.current
    const [ws, list, presets] = await Promise.all([
      window.canvas.ws.load(name),
      window.canvas.ws.list(),
      window.canvas.presets.get()
    ])
    if (seq !== loadSeq.current) return false
    // As notas vêm do índice próprio do main (mesmo store que o CLI e o Obsidian usam)
    const notes =
      (await notesApi()?.list(ws.name).catch((err) => {
        toast.erro(`Não consegui carregar as notas: ${ipcError(err).message}`)
        return []
      })) ?? []
    if (seq !== loadSeq.current) return false
    const renamed: { id: string; title: string }[] = []
    const nodes: CanvasNode[] = [
      ...ws.cards.map((c): CardNode => {
        const title = cleanCardTitle(c.title, c.id)
        if (title !== c.title) renamed.push({ id: c.id, title })
        return {
          id: c.id,
          type: 'terminal',
          position: { x: c.x, y: c.y },
          width: c.width,
          height: c.height,
          dragHandle: '.card-header',
          data: {
            preset: c.preset,
            title,
            cwd: c.cwd,
            ...(c.noHibernate ? { noHibernate: true } : {}),
            ...(c.model ? { model: c.model } : {}),
            ...(c.effort ? { effort: c.effort } : {}),
            ...(c.fast ? { fast: true } : {}),
            status: 'starting',
            exitCode: null
          }
        }
      }),
      ...notes.map(
        (n): NoteNodeModel => ({
          id: n.id,
          type: 'note',
          position: { x: n.x, y: n.y },
          width: n.width,
          height: n.height,
          dragHandle: '.card-header',
          data: { title: n.title, file: n.file }
        })
      )
    ]
    if (seq !== loadSeq.current) return false
    useStore.getState().set({
      ready: true,
      workspace: ws.name,
      workspaces: list.includes(ws.name) ? list : [...list, ws.name].sort(),
      cwd: ws.root || ws.cwd,
      presets,
      nodes,
      edges: ws.edges
        .filter((e) => nodes.some((n) => n.id === e.source) && nodes.some((n) => n.id === e.target))
        .map((e) => ({
          id: e.id,
          source: e.source,
          target: e.target,
          ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
          ...(e.targetHandle ? { targetHandle: e.targetHandle } : {}),
          type: 'smart',
          data: { mode: e.mode ?? 'control' }
        }))
    })
    // títulos antigos com sufixo de id ("Gerente 77fd"): atualiza o daemon também
    for (const r of renamed) window.canvas.pty.setMeta(r.id, { title: r.title })
    // trocou de espaço de trabalho: esquece chat/rascunhos/não lidas de quem não está mais aqui
    useStore.getState().pruneChat(new Set(nodes.map((n) => n.id)))
    requestAnimationFrame(() => {
      if (seq !== loadSeq.current) return
      if (ws.viewport) rfRef.current.setViewport(ws.viewport)
      else if (nodes.length) rfRef.current.fitView({ padding: 0.2, minZoom: 0.4, maxZoom: 1 })
    })
    return true
  }, [])

  // Carga inicial
  const boot = useCallback(async () => {
    setBootError('')
    try {
      await loadWorkspace()
    } catch (err) {
      setBootError(ipcError(err).message || 'Erro desconhecido')
    }
  }, [loadWorkspace])
  useEffect(() => {
    void boot()
  }, [boot])

  // Autosave (debounce 1s)
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  // bloqueia autosave durante rename/delete (save no meio gravaria sob o nome antigo)
  const saveBlocked = useRef(false)
  const scheduleSave = useCallback(() => {
    if (saveBlocked.current) return
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      const s = useStore.getState()
      if (s.ready && !saveBlocked.current) window.canvas.ws.save(toWorkspace(s, rfRef.current.getViewport()))
    }, 1000)
  }, [])
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.nodes !== prev.nodes || s.edges !== prev.edges || s.cwd !== prev.cwd) scheduleSave()
      }),
    [scheduleSave]
  )

  // Informa ao daemon o card focado e os cards visíveis na tela → nunca hibernam (debounce 300ms)
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    let last: string | null = null // null: primeiro relatório sai mesmo sem seleção (daemon só hiberna após ele)
    const report = (s: ReturnType<typeof useStore.getState>) => {
      const sel = s.nodes.filter((n) => n.type === 'terminal' && n.selected).map((n) => n.id)
      const v = viewRect()
      const visible = new Set(sel)
      for (const n of s.nodes) {
        if (n.type !== 'terminal') continue
        if (!v) continue
        const w = n.width ?? n.measured?.width ?? CARD_W
        const h = n.height ?? n.measured?.height ?? CARD_H
        if (n.position.x < v.x + v.w && n.position.x + w > v.x && n.position.y < v.y + v.h && n.position.y + h > v.y) visible.add(n.id)
      }
      const vis = [...visible].sort()
      const key = `${sel[0] ?? ''}|${vis.join(',')}`
      if (key === last) return
      last = key
      clearTimeout(t)
      t = setTimeout(() => window.canvas.pty.focus(sel[0] ?? '', vis), 300)
    }
    // reenvia a cada 60s (daemon reiniciado/UI reanexada zera o foco)
    const iv = setInterval(() => {
      last = null
      report(useStore.getState())
    }, 60_000)
    const unsub = useStore.subscribe((s, prev) => s.nodes !== prev.nodes && report(s))
    const onViewport = () => report(useStore.getState())
    window.addEventListener('colmeia:viewport-changed', onViewport)
    return () => {
      clearInterval(iv)
      clearTimeout(t)
      unsub()
      window.removeEventListener('colmeia:viewport-changed', onViewport)
    }
  }, [viewRect])

  // Conexão com o daemon: estado inicial + eventos de reconexão
  useEffect(() => {
    let live = true
    window.canvas.app
      .connection()
      .then((s) => live && useStore.getState().setConn(s))
      .catch((err) => {
        if (live) useStore.getState().setConn({ state: 'failed', error: ipcError(err).message || 'Falha ao consultar a conexão.' })
      })
    const off = window.canvas.app.onConnection((s) => useStore.getState().setConn(s))
    return () => {
      live = false
      off()
    }
  }, [])

  // Pasta do projeto alterada pela CLI (colmeia workspace root <path>)
  useEffect(
    () =>
      window.canvas.app.onRootChanged((root) => {
        if (root !== useStore.getState().cwd) useStore.getState().set({ cwd: root })
      }),
    []
  )

  // Menus (ex.: duplicar agente) pedem para trazer um card novo para a área visível
  useEffect(() => {
    const onReveal = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id
      if (!id) return
      const n = useStore.getState().nodes.find((x) => x.id === id)
      if (!n) return
      const w = n.width ?? n.measured?.width ?? (n.type === 'note' ? NOTE_W : CARD_W)
      const h = n.height ?? n.measured?.height ?? (n.type === 'note' ? NOTE_H : CARD_H)
      reveal(n.position, w, h)
    }
    window.addEventListener('colmeia:reveal-node', onReveal)
    return () => window.removeEventListener('colmeia:reveal-node', onReveal)
  }, [reveal])

  // Sincroniza os pares de links com o main (permissões da CLI).
  useEffect(() => {
    let last = ''
    const send = (edges: Edge[]) => {
      const list = edges.map((e) => ({ source: e.source, target: e.target, mode: edgeMode(e) }))
      // dedupe: applyEdgeChanges devolve array novo até em select/measure
      const sig = list.map((e) => `${e.source}>${e.target}:${e.mode}`).sort().join('|')
      if (sig === last) return
      last = sig
      window.canvas.links.set(list)
    }
    send(useStore.getState().edges)
    return useStore.subscribe((s, prev) => {
      if (s.edges !== prev.edges) send(s.edges)
    })
  }, [])

  /** Salva o workspace agora, sem debounce (flush do quit e beforeunload). */
  const flushSave = useCallback(() => {
    clearTimeout(saveTimer.current)
    if (saveBlocked.current) return
    const s = useStore.getState()
    if (s.ready) window.canvas.ws.save(toWorkspace(s, rfRef.current.getViewport()))
  }, [])

  // O main pede flush no quit; responder sempre para não depender da trava de 600ms.
  useEffect(() => {
    const off = window.canvas.app.onFlush(() => {
      flushSave()
      window.canvas.app.flushed()
    })
    const onBeforeUnload = () => flushSave()
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      off()
      window.removeEventListener('beforeunload', onBeforeUnload)
    }
  }, [flushSave])

  // Eventos vindos da API local (CLI colmeia). Enfileira até o workspace terminar de carregar,
  // senão o set({ nodes }) do loadWorkspace apagaria cards criados nesse meio tempo.
  const pendingEvents = useRef<CanvasEvent[]>([])
  const handleEvent = useCallback(
    (ev: CanvasEvent) => {
        const st = useStore.getState()
        const pe = ev as unknown as { type: string; list?: Preset[] }
        if (pe.type === 'presets' && pe.list) {
          st.set({ presets: pe.list })
          return
        }
        switch (ev.type) {
          case 'addCard': {
            const pos = suggested(ev.card, ev.card.width, ev.card.height) ?? freeSpot(ev.near)
            st.addCard(ev.card, pos, ev.card)
            reveal(pos, ev.card.width || CARD_W, ev.card.height || CARD_H)
            break
          }
          case 'addNote': {
            const pos = suggested(ev.note, ev.note.width, ev.note.height) ?? freeSpot(ev.near, ev.note.width || NOTE_W, ev.note.height || NOTE_H)
            st.addNote(ev.note, pos)
            reveal(pos, ev.note.width || NOTE_W, ev.note.height || NOTE_H)
            break
          }
          case 'sent':
            st.pulseEdge(ev.from, ev.to)
            break
          case 'layout':
            st.applyLayout(ev.cards ?? [], ev.notes ?? [])
            break
          case 'removeCard':
            st.removeCard(ev.id)
            break
          case 'removeNote':
            st.removeNote(ev.id)
            break
          case 'link':
            st.connect(ev.source, ev.target, undefined, undefined, ev.mode)
            break
          case 'unlink':
            st.unlink(ev.source, ev.target)
            break
          case 'focusCard': {
            const n = st.nodes.find((x) => x.id === ev.id)
            if (n)
              rfRef.current.setCenter(n.position.x + (n.width ?? CARD_W) / 2, n.position.y + (n.height ?? CARD_H) / 2, {
                zoom: 1,
                duration: 300
              })
            break
          }
        }
    },
    [freeSpot, suggested, reveal]
  )
  useEffect(
    () =>
      window.canvas.app.onCanvasEvent((ev) => {
        if (useStore.getState().ready) handleEvent(ev)
        else pendingEvents.current.push(ev)
      }),
    [handleEvent]
  )
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.ready && !prev.ready && pendingEvents.current.length) {
          const queued = pendingEvents.current.splice(0)
          requestAnimationFrame(() => queued.forEach(handleEvent))
        }
      }),
    [handleEvent]
  )

  // Modo Chat: "Ver no canvas" volta ao canvas e centraliza o card
  const openTerminal = useCallback(
    (id: string) => {
      const st = useStore.getState()
      st.set({ nodes: st.nodes.map((n) => (n.selected === (n.id === id) ? n : { ...n, selected: n.id === id })) })
      st.setViewMode('canvas')
      // espera o canvas voltar a ter tamanho antes de centralizar
      clearTimeout(openTermTimer.current)
      openTermTimer.current = setTimeout(() => handleEvent({ type: 'focusCard', id }), 80)
    },
    [handleEvent]
  )

  const newCard = useCallback(
    async (presetId: string, opts?: { linkTo?: string }) => {
      const st = useStore.getState()
      const preset = st.presets.find((p) => p.id === presetId)
      try {
        const id = await window.canvas.app.newId()
        const cur = useStore.getState()
        if (!cur.ready) return
        const titles = cur.nodes.map((n) => n.data.title)
        const pp = pendingPos.current
        pendingPos.current = null
        const pos = pp && Date.now() - pp.at < 60_000 ? { x: pp.x, y: pp.y } : freeSpot()
        cur.addCard({ id, preset: presetId, title: uniqueTitle(preset?.label ?? presetId, titles), cwd: cur.cwd }, pos)
        if (opts?.linkTo) {
          const now = useStore.getState()
          if (opts.linkTo !== id && now.nodes.some((n) => n.id === opts.linkTo)) {
            now.connect(opts.linkTo, id, undefined, undefined, 'control')
          }
        }
        reveal(pos)
      } catch (err) {
        toast.erro(`Não consegui criar o agente: ${ipcError(err).message}`)
      }
    },
    [freeSpot, reveal]
  )

  const newNote = useCallback(
    async (at?: { x: number; y: number }) => {
      const st = useStore.getState()
      const api = notesApi()
      if (!api) {
        toast.erro('Notas indisponíveis: reinicie o Colmeia para carregar a versão nova.')
        return
      }
      try {
        const note = await api.create(st.workspace, 'Nota')
        const w = note.width || NOTE_W
        const h = note.height || NOTE_H
        const pos = at ?? freeSpot(undefined, w, h)
        st.addNote(note, pos)
        reveal(pos, w, h)
      } catch (err) {
        toast.erro(`Não consegui criar a nota: ${ipcError(err).message}`)
      }
    },
    [freeSpot, reveal]
  )

  // Nota reaberta pelo menu Notas (Toolbar): entra no canvas no próximo espaço livre
  useEffect(() => {
    const onReopen = (e: Event) => {
      const note = (e as CustomEvent<NoteCard>).detail
      if (!note || !note.file) return
      const st = useStore.getState()
      if (st.nodes.some((n) => n.id === note.id)) return
      const w = note.width || NOTE_W
      const h = note.height || NOTE_H
      const pos = freeSpot(undefined, w, h)
      st.addNote(note, pos)
      reveal(pos, w, h)
    }
    window.addEventListener('colmeia:reopen-note', onReopen)
    return () => window.removeEventListener('colmeia:reopen-note', onReopen)
  }, [freeSpot, reveal])

  const duplicateNote = useCallback(
    async (id: string) => {
      const st = useStore.getState()
      const node = st.nodes.find((n) => n.id === id)
      if (!node || node.type !== 'note') return
      const api = notesApi()
      if (!api) {
        toast.erro('Notas indisponíveis: reinicie o Colmeia para carregar a versão nova.')
        return
      }
      try {
        const title = uniqueTitle(
          `${node.data.title} (cópia)`,
          st.nodes.map((n) => n.data.title)
        )
        const created = await api.create(st.workspace, title)
        try {
          const orig = await api.read(st.workspace, id)
          if (orig.body) {
            const blank = await api.read(st.workspace, created.id)
            await api.write(st.workspace, created.id, orig.body, blank.mtime)
          }
        } catch (err) {
          toast.erro(`A nota foi duplicada, mas não consegui copiar o texto: ${ipcError(err).message}`)
        }
        const w = created.width || node.width || node.measured?.width || NOTE_W
        const h = created.height || node.height || node.measured?.height || NOTE_H
        const pos = freeSpot(id, w, h)
        useStore.getState().addNote({ ...created, width: w, height: h }, pos)
        reveal(pos, w, h)
      } catch (err) {
        toast.erro(`Não consegui duplicar a nota: ${ipcError(err).message}`)
      }
    },
    [freeSpot, reveal]
  )

  const switchWorkspace = useCallback(
    async (name: string) => {
      const s = useStore.getState()
      if (name === s.workspace) return
      const op = ++wsOp.current
      clearTimeout(saveTimer.current)
      window.canvas.ws.save(toWorkspace(s, rfRef.current.getViewport()))
      // detach: sessões persistentes sobrevivem
      window.canvas.pty.detachAll()
      useStore.getState().set({ ready: false, nodes: [], edges: [] })
      setBootError('')
      try {
        await loadWorkspace(name)
      } catch (err) {
        if (op !== wsOp.current) return
        // falhou: volta ao workspace anterior
        console.error(err)
        toast.erro(`Falha ao abrir "${name}": ${ipcError(err).message}`)
        try {
          await loadWorkspace(s.workspace)
        } catch (e2) {
          if (op === wsOp.current) setBootError(ipcError(e2).message || 'Erro desconhecido')
          toast.erro(`Não consegui voltar para "${s.workspace}": ${ipcError(e2).message}`)
        }
      }
    },
    [loadWorkspace]
  )

  const refreshWorkspaces = useCallback(async () => {
    try {
      const list = await window.canvas.ws.list()
      const s = useStore.getState()
      s.set({ workspaces: list.includes(s.workspace) ? list : [...list, s.workspace].sort() })
    } catch (err) {
      toast.erro(`Não consegui atualizar a lista de espaços de trabalho: ${ipcError(err).message}`)
    }
  }, [])

  /** Cria (ou reabre) um workspace e passa a trabalhar nele. */
  const createWorkspace = useCallback(
    async (name: string) => {
      const before = useStore.getState()
      const isNew = !before.workspaces.includes(name)
      const prevCwd = before.cwd
      await switchWorkspace(name)
      // workspace novo herda a pasta atual (não volta para a pasta padrão)
      const after = useStore.getState()
      if (isNew && prevCwd && after.workspace === name && after.cwd !== prevCwd) after.set({ cwd: prevCwd })
      await refreshWorkspaces()
    },
    [switchWorkspace, refreshWorkspaces]
  )

  /** Renomeia sem reiniciar os terminais: só o arquivo e o nome em memória mudam. */
  const renameWorkspace = useCallback(
    async (from: string, to: string) => {
      const s = useStore.getState()
      saveBlocked.current = true
      clearTimeout(saveTimer.current)
      try {
        window.canvas.ws.save(toWorkspace(s, rfRef.current.getViewport()))
        const name = await window.canvas.ws.rename(from, to).catch((e) => {
          throw ipcError(e)
        })
        if (from === s.workspace) {
          useStore.getState().set({ workspace: name })
          // salva já sob o novo nome (o save anterior foi com o nome antigo)
          window.canvas.ws.save(toWorkspace(useStore.getState(), rfRef.current.getViewport()))
        }
        await refreshWorkspaces()
      } finally {
        saveBlocked.current = false
      }
    },
    [refreshWorkspaces]
  )

  const deleteWorkspace = useCallback(
    async (name: string) => {
      const current = useStore.getState().workspace
      // cancela o autosave pendente, senão ele recria o arquivo que acabamos de apagar
      saveBlocked.current = true
      clearTimeout(saveTimer.current)
      try {
        await deleteInner(name, current)
      } finally {
        saveBlocked.current = false
      }
    },
    [loadWorkspace, refreshWorkspaces]
  )
  const deleteInner = useCallback(
    async (name: string, current: string) => {
      const op = ++wsOp.current
      await window.canvas.ws.remove(name).catch((e) => {
        throw ipcError(e)
      })
      if (op !== wsOp.current) return
      const list = await window.canvas.ws.list()
      if (op !== wsOp.current) return
      if (name !== current) {
        useStore.getState().set({ workspaces: list })
        return
      }
      // O serviço já encerrou os agentes do espaço excluído e trocou o espaço atual;
      // killAll aqui mataria os agentes vivos do próximo espaço.
      useStore.getState().set({ ready: false, nodes: [], edges: [] })
      setBootError('')
      try {
        await loadWorkspace(list.find((w) => w !== name) ?? 'default')
      } catch (err) {
        if (op !== wsOp.current) return
        toast.erro(`Falha ao abrir o espaço de trabalho: ${ipcError(err).message}`)
        try {
          await loadWorkspace('default')
        } catch (e2) {
          if (op === wsOp.current) setBootError(ipcError(e2).message || 'Erro desconhecido')
          toast.erro(`Não consegui abrir "default": ${ipcError(e2).message}`)
        }
      }
      if (op === wsOp.current) await refreshWorkspaces()
    },
    [loadWorkspace, refreshWorkspaces]
  )

  const linkFrom = useStore((s) => s.linkFrom)
  const [nodeMenu, setNodeMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const menuNodeType = useStore((s) => (nodeMenu ? s.nodes.find((n) => n.id === nodeMenu.id)?.type : undefined))
  const exitLink = useCallback(() => useStore.getState().set({ linkFrom: null }), [])
  const openEdgeMenu = useCallback((id: string, x: number, y: number) => setMenu({ id, x, y }), [])
  const openNodeMenu = useCallback((id: string, x: number, y: number) => setNodeMenu({ id, x, y }), [])
  const closeEdgeMenu = useCallback(() => setMenu(null), [])
  const closeNodeMenu = useCallback(() => setNodeMenu(null), [])
  const closePaneMenu = useCallback(() => setPaneMenu(null), [])
  const openPaneMenu = useCallback((clientX: number, clientY: number) => {
    const flow = rfRef.current.screenToFlowPosition({ x: clientX, y: clientY })
    setMenu(null)
    setNodeMenu(null)
    setPaneMenu({ x: clientX, y: clientY, flow })
  }, [])
  const onPaneClick = useCallback(() => {
    setMenu(null)
    setNodeMenu(null)
    setPaneMenu(null)
    exitLink()
  }, [exitLink])
  const onMoveStart = useCallback(() => {
    setMenu(null)
    setPaneMenu(null)
  }, [])
  useEffect(() => {
    if (!linkFrom) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      exitLink()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [linkFrom, exitLink])
  // vigia agentes Claude (estado, não lidas, avisos) mesmo fora do Modo Chat
  useChatMonitor(ready)

  // atalhos: Ctrl+1 Canvas, Ctrl+2 Chat, Ctrl+K busca de agente (só no chat: no terminal é "apagar linha"), ? atalhos
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const mod = e.ctrlKey || e.metaKey
      if (mod && !e.shiftKey && !e.altKey && (e.key === '1' || e.key === '2' || e.key === 'k' || e.key === 'K')) {
        if (isMenuOrDialogOpen()) return
        const st = useStore.getState()
        if (e.key === '1' || e.key === '2') {
          // Ctrl+1/2 são globais: funcionam mesmo com o terminal focado (o xterm não recebe)
          e.preventDefault()
          e.stopPropagation()
          st.setViewMode(e.key === '1' ? 'canvas' : 'chat')
        } else if (st.viewMode === 'chat') {
          // Ctrl+K só no Modo Chat (no terminal é "apagar linha"); no chat funciona até digitando a mensagem
          if (isInsideXterm(e.target)) return
          e.preventDefault()
          e.stopPropagation()
          window.dispatchEvent(new CustomEvent('colmeia:focus-filter'))
        }
        return
      }
      if (!mod && !e.altKey && e.key === 'F2') {
        if (shouldIgnoreShortcut(e)) return
        const st = useStore.getState()
        if (st.viewMode !== 'canvas') return
        const sel = st.nodes.filter((n) => n.selected)
        if (sel.length !== 1) return
        e.preventDefault()
        e.stopPropagation()
        startCanvasRename(sel[0].id)
        return
      }
      if (!mod && !e.altKey && e.key === 'Escape') {
        if (useStore.getState().linkFrom || isMenuOrDialogOpen()) return
        if (shouldIgnoreShortcut(e)) return
        const st = useStore.getState()
        if (st.viewMode !== 'canvas') return
        const ids = st.nodes.filter((n) => n.selected && n.type === 'terminal').map((n) => n.id)
        if (!ids.length) return
        const stopped = stopCards(ids)
        if (stopped) {
          e.preventDefault()
          e.stopPropagation()
          toast.ok(stopped === 1 ? 'Pedido de parada enviado.' : `Pedido de parada enviado para ${stopped} agentes.`)
        }
        return
      }
      if (!mod && !e.altKey && e.key === '?') {
        if (shouldIgnoreShortcut(e)) return
        e.preventDefault()
        e.stopPropagation()
        setShortcutsOpen(true)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  return (
    <div className={`app${viewMode === 'chat' ? ' chat-mode' : ''}`}>
      <Toolbar
        onNewCard={newCard}
        onNewNote={newNote}
        onSwitchWorkspace={switchWorkspace}
        onCreateWorkspace={createWorkspace}
        onRenameWorkspace={renameWorkspace}
        onDeleteWorkspace={deleteWorkspace}
        onShowShortcuts={openShortcuts}
      />
      {conn.state !== 'online' && (
        <div className={`conn-banner ${conn.state}`} role={conn.state === 'failed' ? 'alert' : 'status'}>
          {conn.state === 'reconnecting' ? (
            <>
              <Loader2 size={15} className="spin" aria-hidden="true" />
              <span>Reconectando ao serviço do Colmeia…</span>
            </>
          ) : (
            <>
              <AlertTriangle size={15} aria-hidden="true" />
              <span>Sem conexão com o serviço do Colmeia{conn.error ? `: ${conn.error}` : ''}</span>
              <button
                className="primary conn-retry"
                onClick={() => {
                  useStore.getState().setConn({ state: 'reconnecting' })
                  void window.canvas.app.retryConnection().catch((err) => {
                    useStore.getState().setConn({ state: 'failed', error: ipcError(err).message || 'Não consegui reconectar ao serviço do Colmeia.' })
                  })
                }}
              >
                Tentar de novo
              </button>
            </>
          )}
        </div>
      )}
      <div className={`canvas${viewMode === 'chat' ? ' chat-on' : ''}`}>
        {ready && (
          <FlowCanvas
            scheduleSave={scheduleSave}
            onEdgeMenu={openEdgeMenu}
            onNodeMenu={openNodeMenu}
            onPaneMenu={openPaneMenu}
            onPaneClick={onPaneClick}
            onMoveStart={onMoveStart}
          />
        )}
        {!ready && (
          <div className={`boot${bootError ? ' boot-error' : ''}`} role={bootError ? 'alert' : 'status'}>
            {bootError ? (
              <>
                <h2>Não consegui carregar o espaço de trabalho</h2>
                <p>{bootError}</p>
                <button className="primary" onClick={() => void boot()}>
                  Tentar de novo
                </button>
              </>
            ) : (
              <>
                <span className="boot-spin spin" aria-hidden="true" />
                <span>Carregando…</span>
              </>
            )}
          </div>
        )}
        {ready && !hasCards && (
          <div className={`empty${hasNotes ? ' has-notes' : ''}`}>
            <div className="empty-logo">
              <Logo size={46} />
            </div>
            <h2>Crie seu primeiro agente</h2>
            <p>Comece com um <b>Gerente</b> e deixe que ele chame as operárias.</p>
            <div className="empty-actions">
              <button className="primary empty-cta" onClick={() => void newCard('claude-manager')}>
                <Plus size={16} /> Criar Gerente
              </button>
              <button className="empty-cta secondary" onClick={() => window.dispatchEvent(new CustomEvent('colmeia:open-agents'))}>
                <Plus size={15} /> Criar agente comum
              </button>
            </div>
            <p className="hint">
              Botão do meio arrasta o quadro · Ctrl + roda dá zoom · botão esquerdo seleciona vários
            </p>
            <p className="hint empty-shortcut-hint">
              Pressione <kbd>?</kbd> para ver os atalhos de teclado
            </p>
          </div>
        )}
        {viewMode === 'chat' && ready && <ChatView onOpenTerminal={openTerminal} />}
      </div>
      {linkFrom && <div className="link-banner">Clique nos cartões para ligar · Esc para sair</div>}
      {nodeMenu && menuNodeType === 'terminal' && (
        <CardMenu
          id={nodeMenu.id}
          x={nodeMenu.x}
          y={nodeMenu.y}
          onClose={closeNodeMenu}
          onRename={() => startCanvasRename(nodeMenu.id)}
        />
      )}
      {nodeMenu && menuNodeType === 'note' && (
        <NoteMenu
          id={nodeMenu.id}
          x={nodeMenu.x}
          y={nodeMenu.y}
          workspace={useStore.getState().workspace}
          file={(useStore.getState().nodes.find((n) => n.id === nodeMenu.id && n.type === 'note') as NoteNodeModel | undefined)?.data.file ?? ''}
          onClose={closeNodeMenu}
          onRename={() => startCanvasRename(nodeMenu.id)}
          onDuplicate={() => void duplicateNote(nodeMenu.id)}
          onLink={() => useStore.getState().set({ linkFrom: nodeMenu.id })}
          onDelete={() => deleteCard(nodeMenu.id)}
        />
      )}
      {paneMenu && (
        <PaneMenu
          x={paneMenu.x}
          y={paneMenu.y}
          onClose={closePaneMenu}
          onNewAgent={() => {
            pendingPos.current = { x: paneMenu.flow.x - CARD_W / 2, y: paneMenu.flow.y - CARD_H / 2, at: Date.now() }
            window.dispatchEvent(new CustomEvent('colmeia:open-agents'))
          }}
          onNewNote={() => void newNote({ x: paneMenu.flow.x - NOTE_W / 2, y: paneMenu.flow.y - NOTE_H / 2 })}
          onTidy={() => {
            void window.canvas.ws
              .tidy()
              .then((r) => toast.ok(`Quadro organizado: ${r?.cards ?? 0} cartões, ${r?.notes ?? 0} notas.`))
              .catch((err) => toast.erro(`Não consegui organizar: ${errorText(err)}`))
          }}
          onFit={() => rfRef.current.fitView({ padding: 0.2, duration: 250 })}
        />
      )}
      {menu && <EdgeMenu {...menu} onClose={closeEdgeMenu} />}
      <BroadcastBar />
      {shortcutsOpen && <ShortcutsPanel onClose={closeShortcuts} />}
      <ModelPickerHost />
      <Toasts />
      <ConfirmHost />
    </div>
  )
}

export type { Workspace }
