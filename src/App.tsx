import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import { deleteCard, startCanvasRename } from './cardActions'
import ConfirmHost from './components/ConfirmHost'
import { useChatMonitor } from './useChatMonitor'
import { Plus } from './components/icons'
import { CARD_H, CARD_W, NOTE_H, NOTE_W, edgeMode, notesApi, toWorkspace, uniqueTitle, useStore, type CanvasNode, type CardNode, type NoteCard, type NoteNode as NoteNodeModel } from './store'
import type { CanvasEvent, Preset, Workspace } from '../electron/types'

const nodeTypes = { terminal: TerminalNode, note: NoteNode }
const edgeTypes = { smart: SmartEdge }
const defaultEdgeOptions = { type: 'smart' }


/** Erros de ipcRenderer.invoke vêm como "Error invoking remote method 'x': Error: msg". */
function ipcError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err)
  return new Error(raw.replace(/^.*?Error invoking remote method '[^']*':\s*(Error:\s*)?/, ''))
}

function EdgeMenu({ id, x, y, onClose }: { id: string; x: number; y: number; onClose: () => void }) {
  const st = useStore.getState()
  const edge = st.edges.find((e) => e.id === id)
  if (!edge) return null
  const mode = edgeMode(edge)
  const bothTerm = ['source', 'target'].every((k) => st.nodes.find((n) => n.id === edge[k as 'source' | 'target'])?.type === 'terminal')
  const act = (fn: () => void) => () => {
    fn()
    onClose()
  }
  return (
    <div className="edge-menu" style={{ left: x, top: y }} onMouseLeave={onClose}>
      <button onClick={act(() => st.removeEdge(id))}>Excluir</button>
      <button onClick={act(() => st.reverseEdge(id))}>Inverter direção</button>
      {bothTerm && (
        <button onClick={act(() => st.setEdgeMode(id, mode === 'pipe' ? 'control' : 'pipe'))}>
          Modo: {mode === 'pipe' ? 'pipe → control' : 'control → pipe'}
        </button>
      )}
    </div>
  )
}

export default function App() {
  const nodes = useStore((s) => s.nodes)
  const edges = useStore((s) => s.edges)
  const ready = useStore((s) => s.ready)
  const viewMode = useStore((s) => s.viewMode)
  const presets = useStore((s) => s.presets)
  const onNodesChange = useStore((s) => s.onNodesChange)
  const onEdgesChange = useStore((s) => s.onEdgesChange)
  const connect = useStore((s) => s.connect)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const rf = useReactFlow()
  const rfRef = useRef(rf)
  rfRef.current = rf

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
    const [ws, list, presets] = await Promise.all([
      window.canvas.ws.load(name),
      window.canvas.ws.list(),
      window.canvas.presets.get()
    ])
    // As notas vêm do índice próprio do main (mesmo store que o CLI e o Obsidian usam)
    const notes = (await notesApi()?.list(ws.name).catch(() => [])) ?? []
    const nodes: CanvasNode[] = [
      ...ws.cards.map(
        (c): CardNode => ({
          id: c.id,
          type: 'terminal',
          position: { x: c.x, y: c.y },
          width: c.width,
          height: c.height,
          dragHandle: '.card-header',
          data: { preset: c.preset, title: c.title, cwd: c.cwd, ...(c.noHibernate ? { noHibernate: true } : {}), ...(c.model ? { model: c.model } : {}), status: 'starting', exitCode: null }
        })
      ),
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
    // trocou de espaço de trabalho: esquece chat/rascunhos/não lidas de quem não está mais aqui
    useStore.getState().pruneChat(new Set(nodes.map((n) => n.id)))
    requestAnimationFrame(() => {
      if (ws.viewport) rfRef.current.setViewport(ws.viewport)
      else if (nodes.length) rfRef.current.fitView({ padding: 0.2, minZoom: 0.4, maxZoom: 1 })
    })
  }, [])

  // Carga inicial
  useEffect(() => {
    loadWorkspace()
  }, [loadWorkspace])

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

  // Informa ao daemon os cards selecionados (focados) → nunca hibernam (debounce 300ms)
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    let last: string | null = null // null: primeiro relatório sai mesmo sem seleção (daemon só hiberna após ele)
    const report = (s: ReturnType<typeof useStore.getState>) => {
      const sel = s.nodes.filter((n) => n.type === 'terminal' && n.selected).map((n) => n.id)
      const key = sel.join(',')
      if (key === last) return
      last = key
      clearTimeout(t)
      t = setTimeout(() => window.canvas.pty.focus(sel[0] ?? '', sel), 300)
    }
    // reenvia a cada 60s (daemon reiniciado/UI reanexada zera o foco)
    const iv = setInterval(() => {
      last = null
      report(useStore.getState())
    }, 60_000)
    const unsub = useStore.subscribe((s, prev) => s.nodes !== prev.nodes && report(s))
    return () => {
      clearInterval(iv)
      clearTimeout(t)
      unsub()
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
      setTimeout(() => handleEvent({ type: 'focusCard', id }), 80)
    },
    [handleEvent]
  )

  const newCard = useCallback(
    async (presetId: string) => {
      const st = useStore.getState()
      const preset = st.presets.find((p) => p.id === presetId)
      const id = await window.canvas.app.newId()
      const titles = useStore.getState().nodes.map((n) => n.data.title)
      const pos = freeSpot()
      st.addCard({ id, preset: presetId, title: uniqueTitle(preset?.label ?? presetId, titles), cwd: '' }, pos)
      reveal(pos)
    },
    [freeSpot, reveal]
  )

  const newNote = useCallback(async () => {
    const st = useStore.getState()
    const api = notesApi()
    if (!api) {
      window.alert('Notas indisponíveis: reinicie o Colmeia para carregar a versão nova.')
      return
    }
    try {
      const note = await api.create(st.workspace, 'Nota')
      const pos = freeSpot(undefined, note.width || NOTE_W, note.height || NOTE_H)
      st.addNote(note, pos)
      reveal(pos, note.width || NOTE_W, note.height || NOTE_H)
    } catch (err) {
      window.alert(ipcError(err).message)
    }
  }, [freeSpot, reveal])

  const switchWorkspace = useCallback(
    async (name: string) => {
      const s = useStore.getState()
      if (name === s.workspace) return
      clearTimeout(saveTimer.current)
      window.canvas.ws.save(toWorkspace(s, rfRef.current.getViewport()))
      // detach: sessões persistentes sobrevivem
      window.canvas.pty.detachAll()
      useStore.getState().set({ ready: false, nodes: [], edges: [] })
      try {
        await loadWorkspace(name)
      } catch (err) {
        // falhou: volta ao workspace anterior
        console.error(err)
        window.alert(`Falha ao abrir "${name}": ${ipcError(err).message}`)
        await loadWorkspace(s.workspace).catch(() => undefined)
      }
    },
    [loadWorkspace]
  )

  const refreshWorkspaces = useCallback(async () => {
    const list = await window.canvas.ws.list()
    const s = useStore.getState()
    s.set({ workspaces: list.includes(s.workspace) ? list : [...list, s.workspace].sort() })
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
      await window.canvas.ws.remove(name).catch((e) => {
        throw ipcError(e)
      })
      const list = await window.canvas.ws.list()
      if (name !== current) {
        useStore.getState().set({ workspaces: list })
        return
      }
      window.canvas.pty.killAll()
      useStore.getState().set({ ready: false, nodes: [], edges: [] })
      try {
        await loadWorkspace(list.find((w) => w !== name) ?? 'default')
      } catch (err) {
        window.alert(`Falha ao abrir o espaço de trabalho: ${ipcError(err).message}`)
        await loadWorkspace('default').catch(() => undefined)
      }
      await refreshWorkspaces()
    },
    [loadWorkspace, refreshWorkspaces]
  )

  const onConnect = useCallback(
    (c: Connection) => connect(c.source, c.target, c.sourceHandle ?? undefined, c.targetHandle ?? undefined),
    [connect]
  )
  const linkFrom = useStore((s) => s.linkFrom)
  const [nodeMenu, setNodeMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const exitLink = useCallback(() => useStore.getState().set({ linkFrom: null }), [])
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
  const shownNodes = useMemo(
    () => (linkFrom ? nodes.map((n) => (n.id === linkFrom ? { ...n, className: 'link-src' } : n)) : nodes),
    [nodes, linkFrom]
  )
  // vigia agentes Claude (estado, não lidas, avisos) mesmo fora do Modo Chat
  useChatMonitor(ready)

  // atalhos: Ctrl+1 Canvas, Ctrl+2 Chat, Ctrl+K busca de agente (só no chat: no terminal é "apagar linha")
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return
      const st = useStore.getState()
      if (e.key === '1' || e.key === '2') {
        e.preventDefault()
        e.stopPropagation()
        st.setViewMode(e.key === '1' ? 'canvas' : 'chat')
      } else if ((e.key === 'k' || e.key === 'K') && st.viewMode === 'chat') {
        e.preventDefault()
        e.stopPropagation()
        window.dispatchEvent(new CustomEvent('colmeia:focus-filter'))
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const minimapColor = useMemo(() => {
    const map = new Map(presets.map((p) => [p.id, p.color]))
    return (n: CanvasNode) => (n.type === 'note' ? '#e8b04a' : map.get(n.data.preset) ?? '#8b93a7')
  }, [presets])

  return (
    <div className={`app${viewMode === 'chat' ? ' chat-mode' : ''}`}>
      <Toolbar
        onNewCard={newCard}
        onNewNote={newNote}
        onSwitchWorkspace={switchWorkspace}
        onCreateWorkspace={createWorkspace}
        onRenameWorkspace={renameWorkspace}
        onDeleteWorkspace={deleteWorkspace}
      />
      <div className={`canvas${viewMode === 'chat' ? ' chat-on' : ''}`}>
        {ready && (
          <ReactFlow<CanvasNode>
            nodes={shownNodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onlyRenderVisibleElements // card fora da tela desmonta o xterm; remonta com replay do daemon (TerminalNode ensure)
            edgeTypes={edgeTypes}
            defaultEdgeOptions={defaultEdgeOptions}
            connectionMode={ConnectionMode.Loose}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onMoveEnd={scheduleSave}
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
                if (window.confirm(`Fechar ${sel.length} card(s) selecionado(s)?`))
                  window.dispatchEvent(new CustomEvent('colmeia:close-nodes', { detail: sel.map((n) => n.id) }))
                return false
              }
              return edges.length ? { nodes: [], edges } : false
            }}
            onEdgeContextMenu={(e, edge) => {
              e.preventDefault()
              setMenu({ id: edge.id, x: e.clientX, y: e.clientY })
            }}
            onPaneClick={() => { setMenu(null); setNodeMenu(null); exitLink() }}
            onNodeClick={(_e, n) => onLinkClick(n.id)}
            onNodeContextMenu={(e, n) => {
              e.preventDefault()
              setNodeMenu({ id: n.id, x: e.clientX, y: e.clientY })
            }}
            onMoveStart={() => setMenu(null)}
            isValidConnection={(c) => {
              const ns = useStore.getState().nodes
              const a = ns.find((n) => n.id === c.source)
              const b = ns.find((n) => n.id === c.target)
              return !!a && !!b && !(a.type === 'note' && b.type === 'note')
            }}
            proOptions={{ hideAttribution: true }}
            colorMode="dark"
          >
            <Background variant={BackgroundVariant.Dots} gap={28} size={1.4} color="#2b3140" />
            <MiniMap<CanvasNode> pannable zoomable nodeColor={minimapColor} maskColor="#0b0d12cc" />
            <Controls showInteractive={false} />
          </ReactFlow>
        )}
        {ready && nodes.length === 0 && (
          <div className="empty">
            <div className="empty-logo">
              <Logo size={46} />
            </div>
            <h2>Crie seu primeiro agente</h2>
            <p>Comece com um <b>Gerente</b> e deixe que ele chame as operárias.</p>
            <button className="primary empty-cta" onClick={() => window.dispatchEvent(new CustomEvent('colmeia:open-agents'))}>
              <Plus size={16} /> Novo agente
            </button>
            <p className="hint">
              Botão do meio arrasta o fundo · Ctrl + roda dá zoom · botão esquerdo seleciona vários
            </p>
          </div>
        )}
        {viewMode === 'chat' && ready && <ChatView onOpenTerminal={openTerminal} />}
      </div>
      {linkFrom && <div className="link-banner">Clique nos cards para ligar · Esc para sair</div>}
      {nodeMenu &&
        (nodes.find((n) => n.id === nodeMenu.id)?.type === 'terminal' ? (
          <CardMenu id={nodeMenu.id} x={nodeMenu.x} y={nodeMenu.y} onClose={() => setNodeMenu(null)} onRename={() => startCanvasRename(nodeMenu.id)} />
        ) : (
          <div className="edge-menu" style={{ left: nodeMenu.x, top: nodeMenu.y }} onMouseLeave={() => setNodeMenu(null)}>
            <button onClick={() => { const rid = nodeMenu.id; setNodeMenu(null); setTimeout(() => startCanvasRename(rid), 80) }}>Renomear</button>
            <button onClick={() => { useStore.getState().set({ linkFrom: nodeMenu.id }); setNodeMenu(null) }}>Criar link</button>
            <div className="menu-sep" />
            <button className="danger" onClick={() => { deleteCard(nodeMenu.id); setNodeMenu(null) }}>Fechar nota</button>
          </div>
        ))}
      {menu && <EdgeMenu {...menu} onClose={() => setMenu(null)} />}
      <BroadcastBar />
      <ConfirmHost />
    </div>
  )
}

export type { Workspace }
