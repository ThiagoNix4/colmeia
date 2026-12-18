import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useStore } from '../store'
import type { AgentTool, Preset, ProviderModel } from '../../electron/types'
import AgentPicker from './AgentPicker'
import { ChevronDown, Pencil, Plus, Search, Trash2 } from './icons'
import { ProviderIcon } from './ProviderIcon'
import { ModelRow, buildModelLayout, modelDescription, shortModelName, supportsModelList } from './modelUi'
import { toast } from '../toast'
import { errorText } from '../errors'
import { askConfirm } from '../confirm'
import './AgentStatus.css'

interface Props {
  onNewCard: (presetId: string, opts?: { linkTo?: string }) => void
}

const TOOLS: { id: AgentTool; label: string; bin: string; flag: string; example: string; help?: string }[] = [
  { id: 'claude', label: 'Claude Code', bin: 'claude', flag: '--model', example: 'fable, opus, sonnet, haiku' },
  { id: 'opencode', label: 'opencode', bin: 'opencode', flag: '-m', example: 'opencode/big-pickle',
    help: 'Formato provedor/modelo. Ex.: opencode/big-pickle (grátis) ou opencode-go/kimi-k3.' },
  { id: 'codex', label: 'Codex', bin: 'codex', flag: '-m', example: 'gpt-5-codex' },
  { id: 'gemini', label: 'Gemini', bin: 'gemini', flag: '-m', example: 'gemini-2.5-pro' },
  { id: 'custom', label: 'Personalizado', bin: '', flag: '', example: '' }
]
const COLORS = ['#e8b04a', '#98c379', '#61afef', '#c678dd', '#e06c75', '#56b6c2', '#d19a66', '#abb2bf']

// monta o comando a partir de ferramenta + modelo
const RULES_MARK = '{docs}/WORKER.md'
const RULES_FLAG = `--append-system-prompt "$(cat '${RULES_MARK}')"`
const buildCommand = (tool: AgentTool, model: string, rules = false) => {
  const t = TOOLS.find((x) => x.id === tool)
  if (!t || !t.bin) return ''
  const m = model.trim()
  // opencode 2.x: TUI com modelo = `opencode mini -m <modelo>` (`opencode -m` dá "Unrecognized flag")
  const base = m ? (tool === 'opencode' ? `opencode mini -m ${m}` : `${t.bin} ${t.flag} ${m}`) : t.bin
  return tool === 'claude' && rules ? `${base} ${RULES_FLAG}` : base
}

interface Draft {
  id: string | null
  label: string
  tool: AgentTool
  model: string
  command: string
  color: string
  keepShell: boolean
  rules: boolean // regras do Colmeia (só Claude Code)
  manual: boolean // usuário editou o comando à mão
  manager?: boolean // editando o Gerente: comando gerenciado pelo daemon
  builtin?: boolean // Gerente/Revisor: editável, com restaurar padrão
  args: string
}

// comando do Gerente (espelha managerCommand em electron/store.ts)
const managerPreview = (tool: AgentTool, model: string) => {
  const O = `"$(cat '{docs}/ORCHESTRATOR.md')"`
  const m = model.trim()
  // opencode: ORCHESTRATOR.md vai como instrução de sistema (sem mensagem inicial, sem gastar tokens)
  if (tool === 'opencode') return m ? `opencode mini -m ${m}` : 'opencode'
  if (tool === 'codex') return `codex${m ? ` -m ${m}` : ''} ${O}`
  if (tool === 'gemini') return `gemini${m ? ` -m ${m}` : ''} -i ${O}`
  return `claude${m ? ` --model ${m}` : ''} --effort medium --append-system-prompt ${O}`
}

// opencode só aceita provider/modelo[#variante] (vazio = padrão do opencode)
const validOcModel = (m: string) => !m.trim() || /^[^/\s#]+\/[^\s#]+(#\S+)?$/.test(m.trim())
const OC_MODEL_MSG = 'No opencode, escolha um modelo da lista (ou use o formato provedor/modelo, ex.: opencode-go/gpt-6-luna).'

const emptyDraft = (): Draft => ({
  id: null, label: '', tool: 'claude', model: '', command: buildCommand('claude', '', true), color: COLORS[0], keepShell: true, rules: true, manual: false, args: ''
})

const toolLabel = (tool: AgentTool) => TOOLS.find((t) => t.id === tool)?.label ?? tool
// nome padrão quando o usuário deixa o campo vazio (ex.: "Claude Code sonnet").
const defaultName = (tool: AgentTool, model: string) => {
  const m = model.trim()
  return m ? `${toolLabel(tool)} ${m}` : toolLabel(tool)
}

// Nome amigável do provider (só os três principais; demais caem no label da ferramenta).
const PROVIDER_NAME: Record<string, string> = { claude: 'Claude', opencode: 'opencode', codex: 'Codex' }

/** Subtítulo amigável (nunca o comando cru, que fica só no diálogo de edição). */
function subtitle(p: Preset): string {
  if (p.id === 'shell') return 'Terminal simples'
  if (p.id === 'claude-manager') return 'Gerente · coordena os outros cartões'
  if (p.id === 'claude-reviewer') return 'Revisor · revisa o trabalho'
  if (p.hub) {
    const m = p.model ?? ''
    if (m.startsWith('opencode/')) return 'OpenCode Zen'
    if (m.startsWith('opencode-go/')) return 'OpenCode Go'
    if (p.tool === 'claude' || m.startsWith('claude')) return 'Claude Code'
    return p.tool ? PROVIDER_NAME[p.tool] ?? toolLabel(p.tool) : 'Hub'
  }
  if (p.tool && p.model) return `${PROVIDER_NAME[p.tool] ?? toolLabel(p.tool)} · ${p.model}`
  if (p.tool) return PROVIDER_NAME[p.tool] ?? toolLabel(p.tool)
  return 'Terminal simples'
}

/** Tooltip amigável do preset: descrição + ferramenta + modelo (nunca o comando cru). */
function friendlyTip(p: Preset): string {
  const desc =
    p.id === 'shell'
      ? 'Terminal simples'
      : p.id === 'claude-manager'
        ? 'Gerente · coordena os outros cartões'
        : p.id === 'claude-reviewer'
          ? 'Revisor · revisa o trabalho'
          : p.hub
            ? `Agente pronto · ${subtitle(p)}`
            : p.label
  const lines = [desc]
  if (p.tool && p.tool !== 'custom') {
    lines.push(`Ferramenta: ${toolLabel(p.tool)}`)
    lines.push(`Modelo: ${p.model?.trim() || 'padrão'}`)
  }
  return lines.join('\n')
}

export default function AgentsMenu({ onNewCard }: Props) {
  const presets = useStore((s) => s.presets)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [picker, setPicker] = useState(false)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [ctxMenu, setCtxMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  // seletor de modelo do formulário
  const [modelsBy, setModelsBy] = useState<Record<string, ProviderModel[]>>({})
  const [modelAttempt, setModelAttempt] = useState(0)
  const [modelErr, setModelErr] = useState('')
  const [modelOpen, setModelOpen] = useState(false)
  const [modelQuery, setModelQuery] = useState('')
  const [modelOther, setModelOther] = useState(false)
  const [modelPanelPos, setModelPanelPos] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null)
  const [error, setError] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const modelBtnRef = useRef<HTMLButtonElement>(null)
  const modelPanelRef = useRef<HTMLDivElement>(null)
  const hasDraft = draft !== null
  // Gerente selecionado no canvas: oferece ligar o novo agente a ele
  const managerId = useStore((s) => {
    const n = s.nodes.find((x) => x.type === 'terminal' && x.selected && x.data.preset === 'claude-manager')
    return n?.id ?? ''
  })
  const managerTitle = useStore((s) => s.nodes.find((x) => x.id === managerId)?.data.title ?? 'Gerente')
  const [linkMgr, setLinkMgr] = useState(true)

  // o estado vazio do canvas abre este menu
  useEffect(() => {
    const h = () => setOpen(true)
    window.addEventListener('colmeia:open-agents', h)
    return () => window.removeEventListener('colmeia:open-agents', h)
  }, [])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      // menus em portal (fora do popup no DOM) não fecham o menu inteiro
      if (t instanceof Element && t.closest('.mpick-panel, .agent-ctx')) return
      if (root.current && !root.current.contains(t)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (ctxMenu) { setCtxMenu(null); return }
      if (modelOpen) { setModelOpen(false); return }
      if (hasDraft) { setDraft(null); setError('') }
      else if (picker) { setPicker(false); setError('') }
      else close()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, hasDraft, picker, ctxMenu, modelOpen])

  // fecha o menu de botão direito ao clicar fora
  useEffect(() => {
    if (!ctxMenu) return
    const onDown = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.('.agent-ctx')) return
      setCtxMenu(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [ctxMenu])

  const close = (launched = false) => {
    setOpen(false)
    setDraft(null)
    setPicker(false)
    setConfirmId(null)
    setCtxMenu(null)
    setModelOpen(false)
    setModelQuery('')
    setModelOther(false)
    setError('')
    window.dispatchEvent(new CustomEvent('colmeia:agents-closed', { detail: { launched } }))
  }

  const builtins = presets.filter((p) => p.builtin && p.id !== 'shell')
  const overrides = (p: Preset): Preset[] => presets.filter((x) => x.builtin && x.configurable).map((x) => (x.id === p.id ? p : x))
  const mine = presets.filter((p) => !p.builtin)
  const cfg = presets.filter((p) => p.builtin && p.configurable)

  const persist = async (list: Preset[]) => {
    try {
      const full = await window.canvas.presets.save(list)
      useStore.getState().set({ presets: full })
      return true
    } catch (err) {
      const msg = String(err instanceof Error ? err.message : err)
      setError(msg.replace(/^Error invoking remote method '[^']*': (Error: )?/, ''))
      return false
    }
  }

  const edit = (p: Preset) => {
    setCtxMenu(null)
    if (p.configurable) {
      const t = p.tool && p.tool !== 'custom' ? p.tool : 'claude'
      const manager = p.id === 'claude-manager'
      setConfirmId(null)
      setError('')
      setDraft({
        id: p.id, label: p.label, tool: t, model: p.model ?? '', color: p.color, args: p.args ?? '',
        command: manager ? managerPreview(t, p.model ?? '') : p.command,
        keepShell: true, rules: false, manual: false, manager, builtin: true
      })
      return
    }
    const tool = p.tool ?? 'custom'
    setConfirmId(null)
    setError('')
    const rules = tool === 'claude' && p.command.includes(RULES_MARK)
    // presets antigos `opencode -m X` migram para `opencode mini -m X`
    const cmd = tool === 'opencode' ? p.command.replace(/^(\s*opencode)\s+(?:-m|--model)(?:\s+|=)/, '$1 mini -m ') : p.command
    setDraft({
      id: p.id, label: p.label, tool, model: p.model ?? '', command: cmd, color: p.color,
      keepShell: p.keepShell ?? true, rules, args: '',
      manual: tool === 'custom' || cmd !== buildCommand(tool, p.model ?? '', rules)
    })
  }

  const patch = (changes: Partial<Draft>) =>
    setDraft((d) => {
      if (!d) return d
      const next = { ...d, ...changes }
      if (next.manager) next.command = managerPreview(next.tool, next.model)
      else if (next.builtin) next.command = buildCommand(next.tool, next.model, next.tool === 'claude')
      else if (!next.manual && ('tool' in changes || 'model' in changes || 'rules' in changes) && next.tool !== 'custom') {
        next.command = buildCommand(next.tool, next.model, next.rules)
      }
      return next
    })

  // Menu do card ("Editar agente") abre o formulário deste preset
  useEffect(() => {
    const h = (e: Event) => {
      const presetId = (e as CustomEvent<{ preset?: string }>).detail?.preset
      if (!presetId) return
      const p = useStore.getState().presets.find((x) => x.id === presetId)
      if (!p) return
      setOpen(true)
      setConfirmId(null)
      setError('')
      if (!p.builtin || p.configurable) edit(p)
      else {
        setDraft(null)
        setPicker(false)
      }
    }
    window.addEventListener('colmeia:edit-agent', h)
    return () => window.removeEventListener('colmeia:edit-agent', h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const save = async () => {
    if (!draft) return
    if (draft.builtin) {
      const g = presets.find((p) => p.id === draft.id)
      if (!g) return
      const label = draft.label.trim()
      if (!label) return setError('Dê um nome ao agente.')
      if (draft.tool === 'opencode' && !validOcModel(draft.model)) return setError(OC_MODEL_MSG)
      const item: Preset = {
        ...g, label, color: draft.color, tool: draft.tool, model: draft.model.trim() || undefined, args: draft.args.trim() || undefined
      }
      const rest = presets.filter((p) => !p.builtin)
      if (await persist([...overrides(item), ...rest])) {
        setDraft(null)
        setError('')
        toast.ok('Agente salvo')
      }
      return
    }
    const label = draft.label.trim() || defaultName(draft.tool, draft.model)
    if (draft.tool === 'opencode' && !validOcModel(draft.model)) return setError(OC_MODEL_MSG)
    const id = draft.id ?? `agent-${Date.now().toString(36)}`
    const item: Preset = {
      id, label, command: draft.command.trim(), color: draft.color, keepShell: draft.keepShell,
      tool: draft.tool, model: draft.tool === 'custom' ? undefined : draft.model.trim() || undefined
    }
    const list = draft.id ? mine.map((p) => (p.id === id ? item : p)) : [...mine, item]
    if (await persist([...cfg, ...list])) {
      setDraft(null)
      setError('')
      toast.ok('Agente salvo')
    }
  }

  const resetBuiltin = async () => {
    const g = draft && presets.find((p) => p.id === draft.id)
    if (!g) return
    const rest = presets.filter((p) => !p.builtin)
    if (await persist([...overrides({ ...g, reset: true }), ...rest])) {
      setDraft(null)
      setError('')
      toast.ok('Agente salvo')
    }
  }

  const remove = async (id: string) => {
    setConfirmId(null)
    setError('')
    const using = useStore
      .getState()
      .nodes.filter((n) => n.type === 'terminal' && n.data.preset === id)
      .map((n) => n.data.title)
    if (using.length) {
      const ok = await askConfirm({
        title: 'Excluir agente em uso?',
        body: `Estes cartões usam este agente: ${using.join(', ')}.\n\nEle será removido dos agentes salvos. Os cartões continuam com o último comando salvo, mas não aparecem mais como agentes salvos.`,
        confirmLabel: 'Excluir',
        danger: true
      })
      if (!ok) return
    }
    await persist([...cfg, ...mine.filter((p) => p.id !== id)])
  }

  const launch = (id: string) => {
    if (id !== 'claude-manager' && linkMgr && managerId) onNewCard(id, { linkTo: managerId })
    else onNewCard(id)
    close(true)
  }

  const openCtx = (e: React.MouseEvent, p: Preset, editable: boolean) => {
    if (!editable && !p.configurable) return
    e.preventDefault()
    setConfirmId(null)
    setCtxMenu({
      id: p.id,
      x: Math.min(e.clientX, window.innerWidth - 150),
      y: Math.min(e.clientY, window.innerHeight - 110)
    })
  }

  const row = (p: Preset, editable: boolean) => (
    <div
      key={p.id}
      className="agent-row"
      style={{ ['--accent' as string]: p.color }}
      onContextMenu={(e) => openCtx(e, p, editable)}
    >
      {confirmId === p.id ? (
        <div className="agent-confirm">
          <span>Excluir "{p.label}"?</span>
          <button className="danger-btn" onClick={() => remove(p.id)}>Excluir</button>
          <button className="ghost" onClick={() => setConfirmId(null)}>Cancelar</button>
        </div>
      ) : (
        <>
          <button className="agent-main" onClick={() => launch(p.id)} title={friendlyTip(p)}>
            <ProviderIcon id={p.tool ?? 'shell'} model={p.model} size={20} />
            <span className="agent-text">
              <span className="agent-name">{p.label}</span>
              <span className="agent-sub">{subtitle(p)}</span>
            </span>
          </button>
          {(editable || p.configurable) && (
            <span className="agent-actions">
              <button className="icon agent-edit" title="Editar" aria-label="Editar" onClick={() => edit(p)}><Pencil size={14} /></button>
              {editable && <button className="icon danger agent-del" title="Excluir" aria-label="Excluir" onClick={() => { setCtxMenu(null); setConfirmId(p.id) }}><Trash2 size={14} /></button>}
            </span>
          )}
        </>
      )}
    </div>
  )

  const tool = TOOLS.find((t) => t.id === draft?.tool)
  // a lista vem do daemon só para claude/opencode/codex (os ids de provedor aceitos lá)
  const modelFromList = !!draft && supportsModelList(draft.tool)
  const modelProvider = draft?.tool ?? ''
  const modelList = modelFromList ? modelsBy[modelProvider] ?? [] : []
  const modelLoading = modelFromList && !modelsBy[modelProvider] && !modelErr
  const modelLayout = buildModelLayout(modelList, modelProvider, modelQuery)
  const selectedModel = draft?.model ? modelList.find((m) => m.id === draft.model) : undefined
  const currentUnknown = !!draft?.model && !selectedModel && !modelLoading && !modelErr

  // reseta o seletor ao trocar de agente/ferramenta
  useEffect(() => {
    setModelOther(false)
    setModelOpen(false)
    setModelQuery('')
    setModelErr('')
  }, [draft?.id, draft?.tool])

  // busca a lista uma vez por provedor (guarda em cache para reabrir instantâneo)
  useEffect(() => {
    if (!draft || !supportsModelList(draft.tool)) return
    const t = draft.tool
    if (modelsBy[t]) return
    let live = true
    setModelErr('')
    window.canvas.providers
      .models(t)
      .then((r) => {
        if (!live) return
        setModelsBy((m) => ({ ...m, [t]: r.models ?? [] }))
      })
      .catch((e) => {
        if (!live) return
        setModelErr(errorText(e))
        toast.erro(`Não consegui carregar os modelos de ${t}: ${errorText(e)}`)
      })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.id, draft?.tool, modelAttempt])

  // fecha a lista de modelos ao clicar fora dela
  useEffect(() => {
    if (!modelOpen) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      const el = root.current?.querySelector('.mpick')
      if (el?.contains(t) || modelPanelRef.current?.contains(t)) return
      setModelOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [modelOpen])

  // posiciona a lista flutuante logo abaixo do campo (ou acima, se não couber embaixo)
  useLayoutEffect(() => {
    if (!modelOpen) {
      setModelPanelPos(null)
      return
    }
    const margin = 8
    const gap = 4
    const place = () => {
      const btn = modelBtnRef.current
      const panel = modelPanelRef.current
      if (!btn || !panel) return
      const r = btn.getBoundingClientRect()
      const W = r.width
      const H = Math.max(0, Math.min(panel.offsetHeight || 320, 320))
      const below = window.innerHeight - r.bottom - gap - margin
      const above = r.top - gap - margin
      const up = below < H && above > below
      let top = up ? r.top - gap - H : r.bottom + gap
      top = Math.max(margin, Math.min(top, Math.max(margin, window.innerHeight - H - margin)))
      const maxLeft = Math.max(margin, window.innerWidth - W - margin)
      const left = Math.max(margin, Math.min(r.left, maxLeft))
      setModelPanelPos((cur) =>
        cur && cur.left === left && cur.top === top && cur.width === W && cur.up === up ? cur : { left, top, width: W, up }
      )
    }
    place()
    const panel = modelPanelRef.current
    let ro: ResizeObserver | null = null
    if (panel && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(place)
      ro.observe(panel)
    }
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [modelOpen, modelQuery, modelLoading, modelErr, modelLayout.groups.length, modelLayout.recommended.length, modelLayout.nav.length])

  const pickModel = (id: string) => {
    patch({ model: id })
    setModelOpen(false)
    setModelQuery('')
  }

  const ctxPreset = ctxMenu ? presets.find((p) => p.id === ctxMenu.id) : null

  return (
    <div className="agents" ref={root}>
      <button className="tool-btn primary" onClick={() => (open ? close() : setOpen(true))} title="Seus agentes" aria-haspopup="dialog" aria-expanded={open}>
        <Plus size={16} />
        <span className="lbl">Agente</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className={`pop agents-pop${picker ? ' ap-pop' : ''}`}>
          {managerId && !draft && (
            <label className="agents-link-mgr" title="O novo agente vai receber comandos deste Gerente">
              <input type="checkbox" checked={linkMgr} onChange={(e) => setLinkMgr(e.target.checked)} />
              <span>Ligar ao Gerente «{managerTitle}»</span>
            </label>
          )}
          {picker ? (
            <AgentPicker
              onNewCard={launch}
              onBack={() => {
                setPicker(false)
                setError('')
              }}
              onAdvanced={() => {
                setPicker(false)
                setError('')
                setDraft(emptyDraft())
              }}
            />
          ) : draft ? (
            <form className="agent-form" onSubmit={(e) => { e.preventDefault(); void save() }}>
              <div className="agent-form-title">
                {draft.id ? `Editar «${draft.label || 'agente'}»` : 'Novo agente'}
              </div>
              {(!draft.manager || draft.builtin) && (
                <label>Nome
                  <input autoFocus value={draft.label} placeholder={defaultName(draft.tool, draft.model)} onChange={(e) => patch({ label: e.target.value })} />
                </label>
              )}
              <label>Ferramenta
                <select value={draft.tool} onChange={(e) => patch({ tool: e.target.value as AgentTool, manual: e.target.value === 'custom' })}>
                  {TOOLS.filter((t) => !draft.manager || t.id !== 'custom').map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </select>
              </label>
              {draft.tool !== 'custom' && (
                <div className="agent-field">
                  <span className="agent-field-label">Modelo</span>
                  {modelFromList && !modelOther ? (
                    <div className="mpick">
                      <button
                        type="button"
                        ref={modelBtnRef}
                        className={`mpick-btn${modelOpen ? ' open' : ''}`}
                        aria-haspopup="listbox"
                        aria-expanded={modelOpen}
                        onClick={() => { setModelOpen((o) => !o); setModelQuery('') }}
                      >
                        <span className="mpick-val">
                          <span className={`mpick-name${draft.model ? '' : ' mpick-name-empty'}`}>
                            {draft.model
                              ? selectedModel
                                ? shortModelName(selectedModel)
                                : draft.model
                              : 'Sem modelo'}
                          </span>
                          <span className="mpick-sub">
                            {draft.model
                              ? selectedModel
                                ? modelDescription(selectedModel)
                                : modelLoading
                                  ? 'carregando…'
                                  : modelErr
                                    ? 'não consegui carregar a lista'
                                    : 'fora da lista'
                              : 'usar o padrão da ferramenta'}
                          </span>
                        </span>
                        <ChevronDown size={14} className="mpick-caret" />
                      </button>
                      {modelOpen && createPortal(
                        <div
                          ref={modelPanelRef}
                          className={`mpick-panel${modelPanelPos?.up ? ' up' : ''}`}
                          style={{
                            left: modelPanelPos?.left ?? 0,
                            top: modelPanelPos?.top ?? 0,
                            width: modelPanelPos?.width ?? undefined,
                            visibility: modelPanelPos ? 'visible' : 'hidden'
                          }}
                          role="listbox"
                        >
                          <div className="ap-search mpick-search">
                            <Search size={14} />
                            <input
                              autoFocus
                              placeholder="Pesquisar modelos"
                              value={modelQuery}
                              onChange={(e) => setModelQuery(e.target.value)}
                              onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }}
                            />
                          </div>
                          {modelLoading ? (
                            <div className="ap-models-list mpick-list">
                              {Array.from({ length: 5 }).map((_, i) => (
                                <div key={i} className="ap-skeleton" />
                              ))}
                            </div>
                          ) : modelErr ? (
                            <div className="ap-loading mpick-msg">
                              Não consegui carregar os modelos: {modelErr}
                              <button
                                type="button"
                                className="ghost"
                                onClick={() => { setModelErr(''); setModelAttempt((n) => n + 1) }}
                              >
                                Tentar de novo
                              </button>
                            </div>
                          ) : (
                            <div className="ap-models-list mpick-list">
                              {currentUnknown && draft.model && (
                                <>
                                  <div className="ap-group">
                                    <span className="ap-group-title">Modelo atual</span>
                                    <span className="ap-group-line" />
                                  </div>
                                  <ModelRow
                                    model={{ id: draft.model, name: draft.model, group: '', groupLabel: '', free: false, selected: false }}
                                    description="fora da lista"
                                    active
                                    showFree={false}
                                    onClick={() => pickModel(draft.model)}
                                  />
                                </>
                              )}
                              {modelLayout.recommended.length > 0 && (
                                <>
                                  <div className="ap-group ap-group-rec">
                                    <span className="ap-group-title">Recomendados</span>
                                    <span className="ap-group-line" />
                                  </div>
                                  {modelLayout.recommended.map(({ model: m, reason }) => (
                                    <ModelRow
                                      key={`rec-${m.id}`}
                                      model={m}
                                      description={reason}
                                      active={draft.model === m.id}
                                      showFree={false}
                                      className="ap-rec"
                                      onClick={() => pickModel(m.id)}
                                    />
                                  ))}
                                </>
                              )}
                              {!modelQuery.trim() && (
                                <button
                                  type="button"
                                  className={`ap-model mpick-none${!draft.model ? ' on' : ''}`}
                                  onClick={() => pickModel('')}
                                >
                                  <span className="radio" />
                                  <span className="ap-model-body">
                                    <span className="ap-model-name">Sem modelo</span>
                                    <span className="ap-model-desc">usar o padrão da ferramenta</span>
                                  </span>
                                </button>
                              )}
                              {modelLayout.groups.map((g) => (
                                <Fragment key={`g-${g.key}`}>
                                  <div className="ap-group">
                                    <span className="ap-group-title">
                                      {g.label}
                                      {g.allFree ? ' · grátis' : ''}
                                    </span>
                                    <span className="ap-group-count">
                                      {g.models.length} {g.models.length === 1 ? 'modelo' : 'modelos'}
                                    </span>
                                    <span className="ap-group-line" />
                                  </div>
                                  {g.models.map((m) => (
                                    <ModelRow
                                      key={m.id}
                                      model={m}
                                      active={draft.model === m.id}
                                      showFree={!g.allFree}
                                      onClick={() => pickModel(m.id)}
                                    />
                                  ))}
                                </Fragment>
                              ))}
                              {modelLayout.nav.length === 0 && <div className="ap-loading">Nenhum modelo encontrado</div>}
                            </div>
                          )}
                          <button
                            type="button"
                            className="mpick-other"
                            onClick={() => { setModelOther(true); setModelOpen(false); setModelQuery('') }}
                          >
                            <Pencil size={14} /> Outro (digitar o nome)
                          </button>
                        </div>,
                        document.body
                      )}
                    </div>
                  ) : (
                    <div className="mpick-free">
                      <input
                        value={draft.model}
                        placeholder={tool?.example}
                        onChange={(e) => patch({ model: e.target.value })}
                      />
                      {modelFromList && (
                        <button
                          type="button"
                          className="link mpick-back"
                          onClick={() => { setModelOther(false); setModelOpen(true) }}
                        >
                          Escolher da lista
                        </button>
                      )}
                    </div>
                  )}
                  {tool?.help && <small className="hint">{tool.help}</small>}
                </div>
              )}
              {draft.tool === 'claude' && !draft.builtin && (
                <label className="check">
                  <input type="checkbox" checked={draft.rules} onChange={(e) => patch({ rules: e.target.checked })} />
                  Regras do Colmeia (economiza créditos)
                </label>
              )}
              {(!draft.manager || draft.builtin) && <div className="agent-colors">
                {COLORS.map((c) => (
                  <button key={c} type="button" className={`swatch${draft.color === c ? ' on' : ''}`} style={{ background: c }} aria-label={`Cor ${c}`} onClick={() => patch({ color: c })} />
                ))}
                <input type="color" value={draft.color} onChange={(e) => patch({ color: e.target.value })} />
              </div>}
              {!draft.builtin && <label className="check">
                <input type="checkbox" checked={draft.keepShell} onChange={(e) => patch({ keepShell: e.target.checked })} />
                manter o terminal aberto ao sair
              </label>}
              <details className="agent-advanced" key={draft.id ?? 'new'}>
                <summary><ChevronDown size={14} className="agent-adv-caret" /> Avançado</summary>
                <div className="agent-adv-body">
                  {draft.builtin && (
                    <label>Opções extras
                      <input value={draft.args} placeholder="--flag valor" onChange={(e) => patch({ args: e.target.value })} />
                    </label>
                  )}
                  <label>Comando
                    <input value={draft.command} readOnly={draft.manager || draft.builtin} placeholder="comando a executar" onChange={(e) => patch({ command: e.target.value, manual: true })} />
                  </label>
                </div>
              </details>
              {error && <div className="agent-error">{error}</div>}
              <div className="agent-form-actions">
                {draft.builtin && <button type="button" className="ghost" onClick={() => void resetBuiltin()}>Restaurar padrão</button>}
                <button type="button" className="ghost" onClick={() => { setDraft(null); setError('') }}>Cancelar</button>
                <button type="submit" className="primary">Salvar</button>
              </div>
            </form>
          ) : (
            <>
              <div className="agents-head">Agentes</div>
              <button className="agents-new" onClick={() => { setCtxMenu(null); setError(''); setPicker(true) }}>
                <Plus size={15} /> Novo agente
              </button>
              <div className="agent-list">
                {builtins.map((p) => row(p, false))}
                {mine.length === 0 ? <div className="agents-empty">Os agentes que você criar aparecem aqui</div> : mine.map((p) => row(p, true))}
              </div>
              {error && <div className="agent-error">{error}</div>}
            </>
          )}
        </div>
      )}
      {ctxMenu && ctxPreset && createPortal(
        <div
          className="agent-ctx"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          role="menu"
          onContextMenu={(e) => e.preventDefault()}
        >
          {(!ctxPreset.builtin || ctxPreset.configurable) && (
            <button type="button" role="menuitem" onClick={() => { setCtxMenu(null); edit(ctxPreset) }}>
              <Pencil size={14} /> Editar
            </button>
          )}
          {!ctxPreset.builtin && (
            <button
              type="button"
              role="menuitem"
              className="danger"
              onClick={() => { setCtxMenu(null); setConfirmId(ctxPreset.id) }}
            >
              <Trash2 size={14} /> Excluir
            </button>
          )}
        </div>,
        document.body
      )}
    </div>
  )
}
