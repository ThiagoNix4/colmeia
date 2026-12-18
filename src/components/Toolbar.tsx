import { memo, useEffect, useRef, useState } from 'react'
import { agentRunning, agentStatusOf, useStore } from '../store'
import Logo from './Logo'
import AgentsMenu from './AgentsMenu'
import ProvidersPanel from './ProvidersPanel'
import UsageMeter from './UsageMeter'
import MemMeter from './MemMeter'
import NotesMenu from './NotesMenu'
import { Bell, Check, ChevronDown, Folder, Keyboard, LayoutGrid, Moon, Pencil, Plus, Settings2, SquareTerminal, StickyNote, Trash2, Type } from './icons'
import { askConfirm } from '../confirm'
import { toast } from '../toast'
import { errorText } from '../errors'
import { MAX_FONT_SIZE, MIN_FONT_SIZE, setTermFontSize, setTermWebgl, useTermSettings } from '../terminalSettings'
import { setNotificationsEnabled, useNotificationsEnabled } from '../notifySettings'
import './AgentStatus.css'

interface Props {
  onNewCard: (presetId: string) => void
  onNewNote: () => void
  onSwitchWorkspace: (name: string) => void
  onCreateWorkspace: (name: string) => void
  onRenameWorkspace: (from: string, to: string) => Promise<void>
  onDeleteWorkspace: (name: string) => Promise<void>
  onShowShortcuts: () => void
}

const sanitize = (raw: string) => raw.trim().replace(/[^\w.-]+/g, '_')

const isWinPath = (p: string) => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\')
const basename = (p: string) => (isWinPath(p) ? p.split(/[\\/]/) : p.split('/')).filter(Boolean).pop() ?? (isWinPath(p) ? p : '/')

const POLICY_OPTIONS: [string, string][] = [
  ['free', 'Só grátis'],
  ['ask', 'Perguntar antes de pago'],
  ['all', 'Acesso total']
]

/** Seletor de workspace (pill + menu) com criar/renomear/excluir e política de modelos. */
function WorkspaceMenu({ onSwitch, onCreate, onRename, onDelete }: {
  onSwitch: (name: string) => void
  onCreate: (name: string) => void
  onRename: (from: string, to: string) => Promise<void>
  onDelete: (name: string) => Promise<void>
}) {
  const workspace = useStore((s) => s.workspace)
  const workspaces = useStore((s) => s.workspaces)
  const localLive = useStore((s) => s.nodes.filter((n) => n.type === 'terminal' && agentRunning(s, n.id)).length)
  const [liveByWs, setLiveByWs] = useState<Record<string, number>>({})
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'idle' | 'create' | 'rename'>('idle')
  const settled = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const [policy, setPolicy] = useState('ask')

  useEffect(() => {
    let alive = true
    let iv: ReturnType<typeof setInterval> | undefined
    const load = () =>
      window.canvas.ws
        .live()
        .then((m) => alive && setLiveByWs(m ?? {}))
        .catch(() => {})
    // com a janela oculta/minimizada não consulta o daemon; volta ao ficar visível
    const sync = () => {
      if (iv) clearInterval(iv)
      iv = undefined
      if (!alive || document.hidden) return
      void load()
      iv = setInterval(() => void load(), 4000)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      alive = false
      if (iv) clearInterval(iv)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [workspace])

  useEffect(() => {
    let alive = true
    window.canvas.ws.policy(workspace)
      .then((p) => alive && setPolicy(p))
      .catch((e) => {
        if (alive) toast.erro(`Não consegui carregar a política de modelos: ${errorText(e)}`)
      })
    return () => {
      alive = false
    }
  }, [workspace])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const changePolicy = (v: string) => {
    const prev = policy
    setPolicy(v)
    const ws = workspace
    window.canvas.ws.policy(ws, v)
      .then((p) => useStore.getState().workspace === ws && setPolicy(p))
      .catch((e) => {
        if (useStore.getState().workspace === ws) setPolicy(prev)
        toast.erro(`Não consegui salvar a política de modelos: ${errorText(e)}`)
      })
  }

  const switchTo = async (name: string) => {
    if (name === workspace) {
      setOpen(false)
      return
    }
    const liveHere = liveByWs[workspace] ?? localLive
    if (liveHere > 0) {
      const ok = await askConfirm({
        title: 'Trocar de espaço de trabalho?',
        body: `${liveHere} ${liveHere === 1 ? 'agente continua rodando' : 'agentes continuam rodando'} em segundo plano. Ao trocar, os terminais daqui ficam escondidos, mas continuam trabalhando.`,
        confirmLabel: 'Trocar'
      })
      if (!ok) return
    }
    setOpen(false)
    onSwitch(name)
  }

  const openMode = (next: 'create' | 'rename') => {
    settled.current = false
    setMode(next)
  }
  const cancel = () => {
    settled.current = true
    setMode('idle')
  }

  const createWorkspace = (raw: string) => {
    if (settled.current) return
    settled.current = true
    setMode('idle')
    const name = sanitize(raw)
    if (name) {
      setOpen(false)
      onCreate(name)
    }
  }

  const renameWorkspace = async (raw: string) => {
    if (settled.current) return
    settled.current = true
    setMode('idle')
    const name = sanitize(raw)
    if (!name || name === workspace) return
    try {
      await onRename(workspace, name)
    } catch (err) {
      toast.erro(`Não consegui renomear o espaço de trabalho: ${errorText(err)}`)
    }
  }

  const deleteWorkspace = async () => {
    const ok = await askConfirm({
      title: `Excluir o espaço de trabalho "${workspace}"?`,
      body: 'Os terminais dele serão encerrados e os cartões salvos serão perdidos. As notas continuam salvas na sua pasta de notas.',
      confirmLabel: 'Excluir',
      danger: true
    })
    if (!ok) return
    setOpen(false)
    try {
      await onDelete(workspace)
    } catch (err) {
      toast.erro(`Não consegui excluir o espaço de trabalho: ${errorText(err)}`)
    }
  }

  const otherLive = Object.entries(liveByWs).reduce((n, [w, c]) => (w === workspace ? n : n + (c || 0)), 0)
  return (
    <div className="agents ws-menu" ref={root}>
      <button className="ws-pill" onClick={() => setOpen((o) => !o)} title="Espaço de trabalho" aria-haspopup="menu" aria-expanded={open}>
        <LayoutGrid size={16} />
        <span className="ws-pill-name">{workspace}</span>
        {otherLive > 0 && (
          <span className="ws-live-badge" title={`${otherLive} ${otherLive === 1 ? 'agente rodando' : 'agentes rodando'} em outros espaços de trabalho`}>
            {otherLive} em outros
          </span>
        )}
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="pop ws-pop">
          <div className="ws-list">
            {workspaces.map((w) => (
              <button key={w} className={`ws-item${w === workspace ? ' on' : ''}`} onClick={() => void switchTo(w)}>
                <span className="ws-item-name">{w}</span>
                {w !== workspace && (liveByWs[w] ?? 0) > 0 && (
                  <span className="ws-live-badge" title={`${liveByWs[w]} agente(s) rodando neste espaço`}>
                    {liveByWs[w]}
                  </span>
                )}
                {w === workspace && <Check size={14} />}
              </button>
            ))}
          </div>
          <div className="menu-sep" />
          {mode === 'create' ? (
            <input
              className="ws-input"
              autoFocus
              placeholder="nome do espaço de trabalho"
              onBlur={(e) => createWorkspace(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') createWorkspace(e.currentTarget.value)
                if (e.key === 'Escape') cancel()
              }}
            />
          ) : mode === 'rename' ? (
            <input
              className="ws-input"
              autoFocus
              defaultValue={workspace}
              placeholder="novo nome"
              onBlur={(e) => renameWorkspace(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') renameWorkspace(e.currentTarget.value)
                if (e.key === 'Escape') cancel()
              }}
            />
          ) : (
            <>
              <button className="ws-action" onClick={() => openMode('create')}>
                <Plus size={14} /> Novo espaço de trabalho
              </button>
              <button className="ws-action" onClick={() => openMode('rename')}>
                <Pencil size={14} /> Renomear
              </button>
              <button
                className="ws-action danger"
                onClick={() => void deleteWorkspace()}
                disabled={workspaces.length <= 1}
                title={workspaces.length <= 1 ? 'Não dá para excluir o único espaço de trabalho' : undefined}
              >
                <Trash2 size={14} /> Excluir
              </button>
            </>
          )}
          <div className="menu-sep" />
          <div className="menu-title">Modelos que o Gerente pode usar</div>
          {POLICY_OPTIONS.map(([v, label]) => (
            <label key={v} className="radio-row">
              <input type="radio" name="policy" checked={policy === v} onChange={() => changePolicy(v)} />
              <span>{label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

/** Botão de engrenagem com o painel de hibernação e "manter ao fechar". */
function SettingsMenu() {
  const [open, setOpen] = useState(false)
  const [hib, setHib] = useState(0)
  const [keep, setKeep] = useState(false)
  const notifications = useNotificationsEnabled()
  const term = useTermSettings()
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    window.canvas.app.hibernate.get().then((r) => setHib(r.min)).catch((e) => toast.erro(`Não consegui ler a hibernação: ${errorText(e)}`))
    window.canvas.app.keepDaemon.get().then((r) => setKeep(r.keep)).catch((e) => toast.erro(`Não consegui ler "manter ao fechar": ${errorText(e)}`))
  }, [])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="agents settings" ref={root}>
      <button className="icon-btn" onClick={() => setOpen((o) => !o)} title="Configurações" aria-label="Configurações" aria-haspopup="dialog" aria-expanded={open}>
        <Settings2 size={16} />
      </button>
      {open && (
        <div className="pop settings-pop">
          <label className="settings-row">
            <Moon size={14} />
            <span className="lbl">Hibernar agentes ociosos</span>
            <select
              value={hib}
              title="Hibernar agentes ociosos (libera RAM; a conversa é retomada ao voltar)"
              onChange={(e) =>
                window.canvas.app.hibernate
                  .set(Number(e.target.value))
                  .then((r) => setHib(r.min))
                  .catch((err) => toast.erro(`Não consegui salvar a hibernação: ${errorText(err)}`))
              }
            >
              <option value={0}>desligado</option>
              {[1, 5, 15, 30, 60].map((m) => (
                <option key={m} value={m}>
                  {m} min
                </option>
              ))}
            </select>
          </label>
          <label className="radio-row" title="Manter agentes rodando depois de fechar o Colmeia (o serviço do Colmeia continua em segundo plano). Vale para os próximos fechamentos.">
            <input
              type="checkbox"
              checked={keep}
              onChange={(e) => {
                const k = e.target.checked
                setKeep(k)
                window.canvas.app.keepDaemon
                  .set(k)
                  .then((r) => setKeep(r.keep))
                  .catch((err) => {
                    setKeep(!k)
                    toast.erro(`Não consegui salvar "manter ao fechar": ${errorText(err)}`)
                  })
              }}
            />
            <span>Manter agentes rodando ao fechar</span>
          </label>
          <label className="radio-row settings-check" title="Mostra um aviso do sistema quando um agente termina, encerra com erro ou fica esperando uma permissão">
            <input type="checkbox" checked={notifications} onChange={(e) => setNotificationsEnabled(e.target.checked)} />
            <span>Avisar quando um agente terminar ou pedir permissão</span>
          </label>
          <div className="menu-sep" />
          <label className="settings-row" title="Tamanho da fonte do terminal em todos os cartões (aplica na hora)">
            <Type size={14} />
            <span className="lbl">Tamanho da fonte do terminal</span>
            <select value={term.fontSize} onChange={(e) => setTermFontSize(Number(e.target.value))}>
              {Array.from({ length: MAX_FONT_SIZE - MIN_FONT_SIZE + 1 }, (_, i) => MIN_FONT_SIZE + i).map((n) => (
                <option key={n} value={n}>
                  {n} px
                </option>
              ))}
            </select>
          </label>
          <label
            className="radio-row settings-check"
            title="Usa a aceleração de vídeo para desenhar o terminal (mais rápido). Desligue se aparecerem falhas."
          >
            <input type="checkbox" checked={term.webgl} onChange={(e) => setTermWebgl(e.target.checked)} />
            <span>Aceleração de vídeo do terminal</span>
          </label>
        </div>
      )}
    </div>
  )
}

function WaitingIndicator() {
  const waiting = useStore((s) =>
    s.nodes
      .filter((n) => n.type === 'terminal')
      .map((n) => n.id)
      .filter((id) => agentStatusOf(s, id) === 'waiting')
      .join(',')
  )
  const ids = waiting ? waiting.split(',') : []
  if (!ids.length) return null
  const first = ids[0]
  return (
    <button
      className="tb-wait-btn"
      onClick={() => {
        const st = useStore.getState()
        st.set({ chatCard: first })
        st.setViewMode('chat')
      }}
      title={`${ids.length} ${ids.length === 1 ? 'agente está esperando você' : 'agentes estão esperando você'}. Clique para abrir.`}
      aria-label={`${ids.length} esperando você`}
    >
      <Bell size={14} />
      <span>{ids.length} esperando você</span>
    </button>
  )
}

/** Alterna entre o canvas de terminais e o chat com o Gerente. */
function ViewSwitch() {
  const mode = useStore((s) => s.viewMode)
  const setMode = useStore((s) => s.setViewMode)
  return (
    <div className="view-switch" role="tablist" aria-label="Modo de exibição" data-mode={mode}>
      <i className="vs-thumb" />
      <button role="tab" aria-selected={mode === 'canvas'} className={mode === 'canvas' ? 'on' : ''} onClick={() => setMode('canvas')} title="Quadro com os terminais (Ctrl+1)">
        Quadro
      </button>
      <button role="tab" aria-selected={mode === 'chat'} className={mode === 'chat' ? 'on' : ''} onClick={() => setMode('chat')} title="Conversa com os agentes (Ctrl+2)">
        Chat
      </button>
    </div>
  )
}

function Toolbar({ onNewCard, onNewNote, onSwitchWorkspace, onCreateWorkspace, onRenameWorkspace, onDeleteWorkspace, onShowShortcuts }: Props) {
  const cwd = useStore((s) => s.cwd)

  const pickDir = async () => {
    try {
      const dir = await window.canvas.app.pickDir(cwd)
      if (dir) useStore.getState().set({ cwd: dir })
    } catch (err) {
      toast.erro(`Não consegui abrir o seletor de pasta: ${errorText(err)}`)
    }
  }

  return (
    <header className="toolbar">
      <div className="brand">
        <Logo size={20} />
        <span className="brand-name">Colmeia</span>
      </div>

      <ViewSwitch />
      <span className="tb-sep" />

      <WorkspaceMenu onSwitch={onSwitchWorkspace} onCreate={onCreateWorkspace} onRename={onRenameWorkspace} onDelete={onDeleteWorkspace} />

      <AgentsMenu onNewCard={onNewCard} />

      <button className="tool-btn" title="Terminal simples" onClick={() => onNewCard('shell')}>
        <SquareTerminal size={16} />
        <span className="lbl">Terminal</span>
      </button>
      <button className="tool-btn" title="Nova nota em markdown (salva na sua pasta de notas)" onClick={onNewNote}>
        <StickyNote size={16} />
        <span className="lbl">Nota</span>
      </button>
      <NotesMenu />

      <span className="spacer" />

      <WaitingIndicator />
      <MemMeter />
      <UsageMeter />

      <button className="folder-pill" onClick={pickDir} title={cwd || 'Pasta do projeto (vale para cartões novos e reiniciados)'}>
        <Folder size={16} />
        <span className="folder-name">{basename(cwd) || '…'}</span>
      </button>

      <span className="tb-sep" />

      <ProvidersPanel />

      <button className="icon-btn" onClick={onShowShortcuts} title="Atalhos de teclado (?)" aria-label="Atalhos de teclado">
        <Keyboard size={16} />
      </button>

      <SettingsMenu />
    </header>
  )
}

export default memo(Toolbar)
