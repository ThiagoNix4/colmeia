import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import Logo from './Logo'
import AgentsMenu from './AgentsMenu'
import ProvidersPanel from './ProvidersPanel'
import UsageMeter from './UsageMeter'
import MemMeter from './MemMeter'
import { Check, ChevronDown, Folder, LayoutGrid, Moon, Pencil, Plus, Settings2, SquareTerminal, StickyNote, Trash2 } from './icons'

interface Props {
  onNewCard: (presetId: string) => void
  onNewNote: () => void
  onSwitchWorkspace: (name: string) => void
  onCreateWorkspace: (name: string) => void
  onRenameWorkspace: (from: string, to: string) => Promise<void>
  onDeleteWorkspace: (name: string) => Promise<void>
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
  const count = useStore((s) => s.nodes.filter((n) => n.type === 'terminal').length)
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'idle' | 'create' | 'rename'>('idle')
  const settled = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const [policy, setPolicy] = useState('ask')

  useEffect(() => {
    let alive = true
    window.canvas.ws.policy(workspace).then((p) => alive && setPolicy(p)).catch(() => {})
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
    setPolicy(v)
    const ws = workspace
    window.canvas.ws.policy(ws, v).then((p) => useStore.getState().workspace === ws && setPolicy(p)).catch(() => {})
  }

  const switchTo = (name: string) => {
    if (name === workspace) {
      setOpen(false)
      return
    }
    if (count === 0 || window.confirm('Trocar de espaço de trabalho desconecta os terminais deste (sessões persistentes continuam em segundo plano). Continuar?')) {
      setOpen(false)
      onSwitch(name)
    }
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
      window.alert(String(err instanceof Error ? err.message : err))
    }
  }

  const deleteWorkspace = async () => {
    if (!window.confirm(`Excluir o espaço de trabalho "${workspace}"? Os terminais dele serão encerrados e os cards salvos perdidos (arquivos .md das notas ficam no vault).`)) return
    setOpen(false)
    try {
      await onDelete(workspace)
    } catch (err) {
      window.alert(String(err instanceof Error ? err.message : err))
    }
  }

  return (
    <div className="agents ws-menu" ref={root}>
      <button className="ws-pill" onClick={() => setOpen((o) => !o)} title="Espaço de trabalho">
        <LayoutGrid size={16} />
        <span className="ws-pill-name">{workspace}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="pop ws-pop">
          <div className="ws-list">
            {workspaces.map((w) => (
              <button key={w} className={`ws-item${w === workspace ? ' on' : ''}`} onClick={() => switchTo(w)}>
                <span className="ws-item-name">{w}</span>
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
                <Plus size={14} /> Novo workspace
              </button>
              <button className="ws-action" onClick={() => openMode('rename')}>
                <Pencil size={14} /> Renomear
              </button>
              <button className="ws-action danger" onClick={() => void deleteWorkspace()} disabled={workspaces.length <= 1}>
                <Trash2 size={14} /> Excluir
              </button>
            </>
          )}
          <div className="menu-sep" />
          <div className="menu-title">Modelos do Gerente</div>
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
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    window.canvas.app.hibernate.get().then((r) => setHib(r.min)).catch(() => {})
    window.canvas.app.keepDaemon.get().then((r) => setKeep(r.keep)).catch(() => {})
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
      <button className="icon-btn" onClick={() => setOpen((o) => !o)} title="Configurações">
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
              onChange={(e) => window.canvas.app.hibernate.set(Number(e.target.value)).then((r) => setHib(r.min)).catch(() => {})}
            >
              <option value={0}>desligado</option>
              {[1, 5, 15, 30, 60].map((m) => (
                <option key={m} value={m}>
                  {m} min
                </option>
              ))}
            </select>
          </label>
          <label className="radio-row" title="Manter agentes rodando depois de fechar o Colmeia (o daemon fica em segundo plano)">
            <input
              type="checkbox"
              checked={keep}
              onChange={(e) => {
                const k = e.target.checked
                setKeep(k)
                window.canvas.app.keepDaemon.set(k).then((r) => setKeep(r.keep)).catch(() => {})
              }}
            />
            <span>Manter agentes rodando ao fechar</span>
          </label>
        </div>
      )}
    </div>
  )
}

/** Alterna entre o canvas de terminais e o chat com o Gerente. */
function ViewSwitch() {
  const mode = useStore((s) => s.viewMode)
  const setMode = useStore((s) => s.setViewMode)
  return (
    <div className="view-switch" role="tablist" aria-label="Modo de exibição" data-mode={mode}>
      <i className="vs-thumb" />
      <button role="tab" aria-selected={mode === 'canvas'} className={mode === 'canvas' ? 'on' : ''} onClick={() => setMode('canvas')} title="Canvas com os terminais (Ctrl+1)">
        Canvas
      </button>
      <button role="tab" aria-selected={mode === 'chat'} className={mode === 'chat' ? 'on' : ''} onClick={() => setMode('chat')} title="Conversa com os agentes (Ctrl+2)">
        Chat
      </button>
    </div>
  )
}

export default function Toolbar({ onNewCard, onNewNote, onSwitchWorkspace, onCreateWorkspace, onRenameWorkspace, onDeleteWorkspace }: Props) {
  const cwd = useStore((s) => s.cwd)

  const pickDir = async () => {
    const dir = await window.canvas.app.pickDir(cwd)
    if (dir) useStore.getState().set({ cwd: dir })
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

      <button className="tool-btn" title="Terminal (shell puro)" onClick={() => onNewCard('shell')}>
        <SquareTerminal size={16} />
        <span className="lbl">Terminal</span>
      </button>
      <button className="tool-btn" title="Nova nota em markdown (salva no vault)" onClick={onNewNote}>
        <StickyNote size={16} />
        <span className="lbl">Nota</span>
      </button>

      <span className="spacer" />

      <MemMeter />
      <UsageMeter />

      <button className="folder-pill" onClick={pickDir} title={cwd || 'Pasta do projeto (vale para cards novos/reiniciados)'}>
        <Folder size={16} />
        <span className="folder-name">{basename(cwd) || '…'}</span>
      </button>

      <span className="tb-sep" />

      <ProvidersPanel />

      <SettingsMenu />
    </header>
  )
}
