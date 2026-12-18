import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import type { AgentTool, Preset, ProviderModel } from '../../electron/types'
import AgentPicker from './AgentPicker'
import { ChevronDown, Pencil, Plus, Trash2 } from './icons'
import { ProviderIcon } from './ProviderIcon'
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
    help: 'Nome exato do modelo no formato provedor/modelo. Ex.: opencode/big-pickle (OpenCode Zen, grátis) ou opencode-go/kimi-k3 (plano OpenCode Go).' },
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
  const [error, setError] = useState('')
  const root = useRef<HTMLDivElement>(null)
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
      if (root.current && !root.current.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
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
  }, [open, hasDraft, picker])

  const close = (launched = false) => {
    setOpen(false)
    setDraft(null)
    setPicker(false)
    setConfirmId(null)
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
    }
  }

  const resetBuiltin = async () => {
    const g = draft && presets.find((p) => p.id === draft.id)
    if (!g) return
    const rest = presets.filter((p) => !p.builtin)
    if (await persist([...overrides({ ...g, reset: true }), ...rest])) {
      setDraft(null)
      setError('')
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

  const row = (p: Preset, editable: boolean) => (
    <div key={p.id} className="agent-row" style={{ ['--accent' as string]: p.color }}>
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
              <button className="icon" title="Editar" aria-label="Editar" onClick={() => edit(p)}><Pencil size={14} /></button>
              {editable && <button className="icon danger" title="Excluir" aria-label="Excluir" onClick={() => setConfirmId(p.id)}><Trash2 size={14} /></button>}
            </span>
          )}
        </>
      )}
    </div>
  )

  const tool = TOOLS.find((t) => t.id === draft?.tool)
  // modelo via <select> para claude/opencode/codex; "outro…" volta ao campo livre
  const modelFromList = draft?.tool === 'claude' || draft?.tool === 'opencode' || draft?.tool === 'codex'
  const [toolModels, setToolModels] = useState<{ tool: AgentTool | ''; list: ProviderModel[] }>({ tool: '', list: [] })
  const [modelOther, setModelOther] = useState(false)
  useEffect(() => {
    setModelOther(false)
  }, [draft?.id, draft?.tool])
  useEffect(() => {
    if (!modelFromList || !draft) {
      setToolModels({ tool: '', list: [] })
      return
    }
    let live = true
    const t = draft.tool
    setToolModels({ tool: t, list: [] })
    window.canvas.providers
      .models(t)
      .then((r) => live && setToolModels({ tool: t, list: r.models }))
      .catch((e) => {
        if (!live) return
        setToolModels({ tool: t, list: [] })
        toast.erro(`Não consegui carregar os modelos de ${t}: ${errorText(e)}`)
      })
    return () => {
      live = false
    }
  }, [modelFromList, draft?.tool])
  const modelList = toolModels.tool === draft?.tool ? toolModels.list : []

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
                <label>Modelo
                  {modelFromList && !modelOther ? (
                    <select
                      value={draft.model}
                      onChange={(e) => {
                        if (e.target.value === '__other__') {
                          setModelOther(true)
                        } else {
                          patch({ model: e.target.value })
                        }
                      }}
                    >
                      <option value="">sem modelo</option>
                      {modelList.map((m) => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
                      {draft.model && !modelList.some((m) => m.id === draft.model) && (
                        <option value={draft.model}>{draft.model}</option>
                      )}
                      <option value="__other__">outro…</option>
                    </select>
                  ) : (
                    <input value={draft.model} placeholder={tool?.example} onChange={(e) => patch({ model: e.target.value })} />
                  )}
                  {tool?.help && <small className="hint">{tool.help}</small>}
                </label>
              )}
              {draft.tool === 'claude' && !draft.builtin && (
                <label className="check">
                  <input type="checkbox" checked={draft.rules} onChange={(e) => patch({ rules: e.target.checked })} />
                  Regras do Colmeia (economiza créditos)
                </label>
              )}
              {draft.builtin && (
                <label>Opções extras
                  <input value={draft.args} placeholder="--flag valor" onChange={(e) => patch({ args: e.target.value })} />
                </label>
              )}
              <label>Comando
                <input value={draft.command} readOnly={draft.manager || draft.builtin} placeholder="comando a executar" onChange={(e) => patch({ command: e.target.value, manual: true })} />
              </label>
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
              <button className="agents-new" onClick={() => { setError(''); setPicker(true) }}>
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
    </div>
  )
}
