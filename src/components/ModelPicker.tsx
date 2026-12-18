import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAgentStatus, useStore } from '../store'
import { CLAUDE_MODELS, KIND_LABEL, cardKind, claudeModelId, modelName } from './chatUtil'
import { loadProviderModels, type EffortLevel, type ModelOption } from './modelSwitch'
import { applyClaudeEffort, applyClaudeFast, applyClaudeModel, applyRestartWithModel, duplicateWithModel } from './modelApply'
import { ProviderIcon } from './ProviderIcon'
import { Check, ChevronDown, Loader2, Search } from './icons'
import { askConfirm } from '../confirm'
import { toast } from '../toast'
import { errorText } from '../errors'
import { sendErrorText } from '../sendErrors'
import './ModelPicker.css'

type PickKind = 'claude' | 'opencode' | 'codex' | 'gemini'

const PICK_KINDS: PickKind[] = ['claude', 'opencode', 'codex', 'gemini']
const PICK_LABEL: Record<PickKind, string> = {
  claude: 'Claude',
  opencode: 'opencode',
  codex: 'Codex',
  gemini: 'Gemini'
}

const EFFORT_IDS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max']
const EFFORT_LABELS: Record<EffortLevel, string> = {
  low: 'Baixo',
  medium: 'Médio',
  high: 'Alto',
  xhigh: 'Muito alto',
  max: 'Máximo'
}
const CODEX_EFFORTS: EffortLevel[] = ['low', 'medium', 'high']

const CLAUDE_META: Record<string, { desc: string; intel: number; speed: number }> = {
  fable: { desc: 'para os problemas mais difíceis', intel: 5, speed: 2 },
  opus: { desc: 'mais inteligente', intel: 4, speed: 3 },
  sonnet: { desc: 'equilibrado', intel: 3, speed: 4 },
  haiku: { desc: 'rápido e barato', intel: 2, speed: 5 },
  default: { desc: 'escolha padrão do Claude', intel: 3, speed: 3 }
}

function pickKindOf(id: string): PickKind | null {
  if (id.startsWith('claude')) return 'claude'
  if (id.startsWith('opencode')) return 'opencode'
  if (id.startsWith('codex')) return 'codex'
  if (id.startsWith('gemini')) return 'gemini'
  return null
}

function asEffort(v: string | undefined): EffortLevel | '' {
  return v && (EFFORT_IDS as string[]).includes(v) ? (v as EffortLevel) : ''
}

function splitVariant(model: string): { base: string; variant: string } {
  const i = model.indexOf('#')
  return i >= 0 ? { base: model.slice(0, i), variant: model.slice(i + 1) } : { base: model, variant: '' }
}

function parseClaudeEffort(cmd?: string): EffortLevel | '' {
  const m = /--effort\s+(low|medium|high|xhigh|max)\b/.exec(cmd ?? '')
  return m ? (m[1] as EffortLevel) : ''
}

function parseCodexEffort(cmd?: string): EffortLevel | '' {
  const m = /model_reasoning_effort=["']?(low|medium|high)\b/.exec(cmd ?? '')
  return m ? (m[1] as EffortLevel) : ''
}

function claudeName(id: string): string {
  const m = CLAUDE_MODELS.find((x) => x.id === id)
  if (!m) return modelName(id) || id
  return m.id === 'default' ? 'Claude Padrão' : m.name
}

function prettyModelId(id: string): string {
  const base = splitVariant(id).base
  const last = base.split('/').pop() || base
  return last.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

function cleanModelName(m: ModelOption): string {
  const n = (m.name || m.id).replace(/\s*[(-]?\s*free\s*\)?$/i, '').trim()
  return n || prettyModelId(m.id)
}

function providerLabel(m: ModelOption): string {
  const provider = splitVariant(m.id).base.split('/')[0]
  if (provider === 'opencode-go') return 'opencode go'
  return provider.replace(/[-_]+/g, ' ')
}

function modelOrigin(m: ModelOption): string {
  return m.free ? 'grátis' : providerLabel(m)
}

function otherMeta(provider: PickKind, m: ModelOption): { desc: string; intel: number; speed: number } {
  const text = `${m.id} ${m.name}`.toLowerCase()
  let intel = 3
  let speed = 3
  let desc = ''
  if (/haiku|flash|mini|fast|light|nano|tiny/.test(text)) {
    intel = 2
    speed = 5
    desc = m.free ? 'grátis e rápido' : 'rápido e leve'
  } else if (/fable|opus|max|pro|ultra|reason|gpt-5|big|k3\.1|super/.test(text)) {
    intel = 4
    speed = 3
    desc = 'mais inteligente'
  } else if (/codex|deepseek|gemini|gpt|kimi|glm|qwen/.test(text)) {
    intel = 3
    speed = 4
    desc = 'equilibrado para código'
  }
  if (!desc) desc = m.hint || (provider === 'codex' ? 'foco em código' : provider === 'gemini' ? 'modelo do Gemini' : 'modelo do provedor')
  if (m.free && !desc.includes('grátis')) desc = `${desc} · grátis`
  return { desc, intel, speed }
}

function modelMeta(provider: PickKind, m: ModelOption): { desc: string; intel: number; speed: number } {
  if (provider === 'claude') return CLAUDE_META[m.id] ?? { desc: 'modelo do Claude', intel: 3, speed: 3 }
  return otherMeta(provider, m)
}

function AttrBars({ intel, speed }: { intel: number; speed: number }) {
  const row = (label: string, value: number) => (
    <span className="mp-attr">
      <span className="mp-attr-lbl">{label}</span>
      <span className="mp-cells" aria-hidden="true">
        {Array.from({ length: 5 }, (_, i) => (
          <i key={i} className={i < value ? 'on' : ''} />
        ))}
      </span>
    </span>
  )
  return (
    <span className="mp-attrs">
      {row('Inteligência', intel)}
      {row('Velocidade', speed)}
    </span>
  )
}

interface Props {
  cardId: string
  /** Modelo ativo informado pelo chat (ex.: alias vindo da última resposta do Claude). */
  activeModel?: string
  /** Modo controlado (ex.: aberto pelo menu do cartão pelo ModelPickerHost). */
  open?: boolean
  anchor?: { x: number; y: number } | null
  hideTrigger?: boolean
  onClose?: () => void
  disabled?: boolean
  title?: string
  ariaLabel?: string
}

/** Seletor de modelo, esforço e velocidade (gatilho + popover). Reutilizado no chat e no menu do cartão. */
export function ModelPicker({ cardId, activeModel, open: openProp, anchor, hideTrigger = false, onClose, disabled: disabledProp, title, ariaLabel }: Props) {
  const node = useStore((s) => s.nodes.find((n) => n.id === cardId))
  const preset = useStore((s) => {
    const n = s.nodes.find((x) => x.id === cardId)
    return n?.type === 'terminal' ? s.presets.find((p) => p.id === n.data.preset) : undefined
  })
  const status = useAgentStatus(cardId)
  const kind = node?.type === 'terminal' ? cardKind(preset, node.data.preset) : 'shell'
  const currentKind = (PICK_KINDS as string[]).includes(kind) ? (kind as PickKind) : null

  const controlled = openProp !== undefined
  const [openState, setOpenState] = useState(false)
  const isOpen = controlled ? !!openProp : openState
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  const [viewKind, setViewKind] = useState<PickKind>(currentKind ?? 'claude')
  const [query, setQuery] = useState('')
  const [modelsBy, setModelsBy] = useState<Partial<Record<PickKind, ModelOption[]>>>({ gemini: [] })
  const [loading, setLoading] = useState<PickKind | null>(null)
  const [modelErrs, setModelErrs] = useState<Partial<Record<PickKind, string>>>({})
  const [retryP, setRetryP] = useState<PickKind | null>(null)
  const [availableKinds, setAvailableKinds] = useState<PickKind[] | null>(null)
  const [draftEffort, setDraftEffort] = useState<EffortLevel>('medium')
  const [manualModel, setManualModel] = useState('')
  const [applying, setApplying] = useState(false)

  const busy = status === 'working' || status === 'waiting' || status === 'waking'
  const isDisabled = !!disabledProp || status === 'exited' || busy

  // provedores instalados/disponíveis (mesma fonte do AgentPicker/ProvidersPanel)
  useEffect(() => {
    let live = true
    window.canvas.providers
      .list()
      .then((r) => {
        if (!live) return
        const ks = (r.providers ?? [])
          .filter((p) => p.status !== 'missing')
          .map((p) => pickKindOf(p.id))
          .filter((k): k is PickKind => !!k)
        setAvailableKinds(Array.from(new Set(ks)))
      })
      .catch(() => {
        if (live) setAvailableKinds(PICK_KINDS)
      })
    return () => {
      live = false
    }
  }, [])

  // aquece a lista do provedor atual para o gatilho mostrar o nome amigável do modelo
  useEffect(() => {
    if (currentKind !== 'opencode' && currentKind !== 'codex') return
    let live = true
    loadProviderModels(currentKind)
      .then((list) => {
        if (live) setModelsBy((m) => ({ ...m, [currentKind]: list }))
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [currentKind])

  const providerTabs = useMemo(() => {
    const base = availableKinds ?? []
    const keep = new Set<PickKind>(base)
    if (currentKind) keep.add(currentKind)
    return PICK_KINDS.filter((k) => keep.has(k))
  }, [availableKinds, currentKind])

  // valores ativos do cartão
  const cardModel = node?.type === 'terminal' ? node.data.model ?? '' : ''
  const presetModel = preset?.model ?? ''
  const rawClaude = activeModel ?? cardModel ?? presetModel ?? ''
  const activeClaude = currentKind === 'claude' ? claudeModelId(rawClaude) || rawClaude.trim() || 'default' : 'default'
  const presetClaudeEffort = parseClaudeEffort(preset?.command)
  const activeClaudeEffort: EffortLevel =
    currentKind === 'claude' ? asEffort(node?.type === 'terminal' ? node.data.effort : '') || presetClaudeEffort || 'medium' : 'medium'
  const activeFast = node?.type === 'terminal' ? !!node.data.fast : false
  const activeOther = cardModel || presetModel
  const { base: ocBase, variant: ocVariant } = splitVariant(activeOther)
  const activeOcVariant = asEffort(ocVariant)
  const presetCodexEffort = parseCodexEffort(preset?.command)
  const activeCodexEffort: EffortLevel = (() => {
    if (currentKind !== 'codex') return 'medium'
    const e = asEffort(node?.type === 'terminal' ? node.data.effort : '')
    if (e && CODEX_EFFORTS.includes(e)) return e
    if (presetCodexEffort) return presetCodexEffort
    return 'medium'
  })()

  // carrega modelos do provedor em foco quando o popover abre
  useEffect(() => {
    if (!isOpen || viewKind === 'claude' || viewKind === 'gemini') return
    if (modelsBy[viewKind] && retryP !== viewKind) return
    let live = true
    setLoading(viewKind)
    setModelErrs((e) => ({ ...e, [viewKind]: '' }))
    loadProviderModels(viewKind, retryP === viewKind)
      .then((list) => {
        if (live) setModelsBy((m) => ({ ...m, [viewKind]: list }))
      })
      .catch(() => {
        if (live) setModelErrs((e) => ({ ...e, [viewKind]: 'Não consegui carregar os modelos.' }))
      })
      .finally(() => {
        if (!live) return
        setLoading((cur) => (cur === viewKind ? null : cur))
        setRetryP((cur) => (cur === viewKind ? null : cur))
      })
    return () => {
      live = false
    }
  }, [isOpen, viewKind, modelsBy, retryP])

  // abre no provedor atual e limpa a busca ao fechar
  useEffect(() => {
    if (!isOpen) {
      setQuery('')
      setManualModel('')
      setPos(null)
      return
    }
    if (currentKind) setViewKind(currentKind)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, cardId])

  useEffect(() => {
    setDraftEffort('medium')
    setQuery('')
  }, [viewKind])

  const close = useCallback(() => {
    if (controlled) {
      onClose?.()
      setPos(null)
    } else {
      setOpenState(false)
    }
    if (!hideTrigger) requestAnimationFrame(() => triggerRef.current?.focus())
  }, [controlled, onClose, hideTrigger])

  // fecha em clique fora e Esc
  useEffect(() => {
    if (!isOpen) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (popRef.current?.contains(t) || triggerRef.current?.contains(t)) return
      if (document.querySelector('.confirm-back')) return
      close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (useStore.getState().confirmAsk) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [isOpen, close])

  const rawModels: ModelOption[] = useMemo(() => {
    const uniqueById = (models: ModelOption[]) => {
      const seen = new Set<string>()
      return models.filter((m) => {
        if (seen.has(m.id)) return false
        seen.add(m.id)
        return true
      })
    }
    if (viewKind === 'claude') {
      const out: ModelOption[] = CLAUDE_MODELS.filter((m) => m.id !== 'default').map((m) => ({ id: m.id, name: m.name }))
      if (currentKind === 'claude' && activeClaude && activeClaude !== 'default' && !out.some((m) => m.id === activeClaude)) {
        out.unshift({ id: activeClaude, name: claudeName(activeClaude) })
      }
      return uniqueById(out)
    }
    const list = modelsBy[viewKind] ?? []
    const cur = currentKind === viewKind ? activeOther : ''
    return uniqueById(cur && !list.some((m) => m.id === cur) ? [{ id: cur, name: prettyModelId(cur) }, ...list] : list)
  }, [viewKind, modelsBy, currentKind, activeClaude, activeOther])

  const duplicateNames = useMemo(() => {
    const names = new Map<string, number>()
    const origins = new Map<string, number>()
    for (const m of rawModels) {
      const name = cleanModelName(m).toLocaleLowerCase()
      const origin = modelOrigin(m)
      const originKey = `${name}\0${origin}`
      names.set(name, (names.get(name) ?? 0) + 1)
      origins.set(originKey, (origins.get(originKey) ?? 0) + 1)
    }
    return { names, origins }
  }, [rawModels])

  const showSearch = rawModels.length > 8
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return rawModels
    return rawModels.filter((m) =>
      [m.name, m.id, m.hint ?? '', m.groupLabel ?? '', m.group ?? ''].some((v) => v.toLowerCase().includes(q))
    )
  }, [rawModels, query])

  const isCurrentModel = useCallback(
    (m: ModelOption) => {
      if (viewKind === 'claude') return m.id === activeClaude
      return m.id === activeOther
    },
    [viewKind, activeClaude, activeOther]
  )

  // posiciona o popover (fixo, em portal no body) perto do gatilho ou do ponto âncora
  useLayoutEffect(() => {
    if (!isOpen) return
    const margin = 8
    const place = () => {
      const pop = popRef.current
      if (!pop) return
      const W = pop.offsetWidth || Math.min(520, window.innerWidth - margin * 2)
      const H = pop.offsetHeight || 420
      let left: number
      let top: number
      const tr = triggerRef.current?.getBoundingClientRect()
      if (tr) {
        // alinha a borda direita do popover com a borda direita do botão gatilho
        left = tr.right - W
        top = tr.bottom + 6
        if (top + H > window.innerHeight - margin && tr.top - H - 6 >= margin) top = tr.top - H - 6
      } else {
        left = anchor?.x ?? 120
        top = anchor?.y ?? 120
      }
      const maxLeft = Math.max(margin, window.innerWidth - W - margin)
      left = Math.max(margin, Math.min(left, maxLeft))
      top = Math.max(margin, Math.min(top, Math.max(margin, window.innerHeight - H - margin)))
      setPos((cur) => (cur && cur.left === left && cur.top === top ? cur : { left, top }))
    }
    place()
    const pop = popRef.current
    let ro: ResizeObserver | null = null
    if (pop && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(place)
      ro.observe(pop)
    }
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [isOpen, anchor?.x, anchor?.y, viewKind, loading, filtered.length, modelsBy])

  // foco inicial: modelo ativo (ou primeiro), senão o primeiro botão do popover
  useEffect(() => {
    if (!isOpen) return
    const t = setTimeout(() => {
      const root = popRef.current
      if (!root) return
      const target =
        root.querySelector<HTMLElement>('.mp-model.on') ||
        root.querySelector<HTMLElement>('.mp-model') ||
        root.querySelector<HTMLElement>('.mp-hive-btn.on') ||
        root.querySelector<HTMLElement>('.mp-hive-btn') ||
        root.querySelector<HTMLElement>('button, input')
      target?.focus()
    }, 0)
    return () => clearTimeout(t)
  }, [isOpen, viewKind, loading])

  if (!node || node.type !== 'terminal' || !currentKind) return null

  const displayTriggerModel = (): { name: string; iconModel?: string } => {
    if (currentKind === 'claude') return { name: claudeName(activeClaude) }
    const list = modelsBy[currentKind] ?? []
    const hit = activeOther ? list.find((m) => m.id === activeOther) : undefined
    const name = activeOther ? (hit ? cleanModelName(hit) : prettyModelId(activeOther)) : KIND_LABEL[currentKind]
    return { name, iconModel: activeOther }
  }
  const triggerModel = displayTriggerModel()

  const effortTriggerLabel = (): string => {
    if (currentKind === 'claude') return EFFORT_LABELS[activeClaudeEffort]
    if (currentKind === 'codex') return EFFORT_LABELS[activeCodexEffort]
    if (currentKind === 'opencode' && ocVariant) {
      const lvl = asEffort(ocVariant)
      return lvl ? `Esforço ${EFFORT_LABELS[lvl]}` : ocVariant
    }
    return ''
  }
  const effortMeta = effortTriggerLabel()

  const withApplying = async (fn: () => Promise<void>) => {
    if (applying) return
    setApplying(true)
    try {
      await fn()
    } finally {
      setApplying(false)
    }
  }

  const applyChoice = async (targetProvider: PickKind, modelId: string) => {
    if (!modelId || isDisabled) return
    if (targetProvider === currentKind) {
      if (targetProvider === 'claude') {
        if (modelId === activeClaude) {
          close()
          return
        }
        await withApplying(async () => {
          try {
            await applyClaudeModel(cardId, modelId)
            close()
          } catch (err) {
            toast.erro(`Não consegui trocar o modelo: ${sendErrorText(err)}`)
          }
        })
        return
      }
      if (modelId === activeOther) {
        close()
        return
      }
      const ok = await askConfirm({
        title: `Reiniciar com ${prettyModelId(modelId)}?`,
        body: 'O agente vai reiniciar com o novo modelo. A conversa continua.',
        confirmLabel: 'Reiniciar'
      })
      if (!ok) return
      await withApplying(async () => {
        try {
          const opts: { model: string; effort?: string } = { model: modelId }
          if (targetProvider === 'codex') {
            const saved = node.data.effort && CODEX_EFFORTS.includes(node.data.effort as EffortLevel) ? node.data.effort : undefined
            if (saved) opts.effort = saved
          }
          await applyRestartWithModel(cardId, opts)
          toast.ok('Agente reiniciado com o novo modelo.')
          close()
        } catch (err) {
          toast.erro(`Não consegui reiniciar com o novo modelo: ${errorText(err)}`)
        }
      })
      return
    }
    // trocar de provedor: cria um novo cartão e mantém o atual
    const ok = await askConfirm({
      title: 'Criar um cartão com outro provedor?',
      body: 'Trocar de provedor cria um novo cartão. O agente atual continua como está.',
      confirmLabel: 'Criar novo cartão'
    })
    if (!ok) return
    await withApplying(async () => {
      try {
        const extra: { effort?: string } = {}
        if (targetProvider === 'claude' || targetProvider === 'codex') {
          extra.effort = draftEffort
        }
        await duplicateWithModel(cardId, targetProvider, modelId, extra)
        toast.ok(`Novo cartão criado com ${PICK_LABEL[targetProvider]}.`)
        close()
      } catch (err) {
        toast.erro(`Não consegui criar o cartão com outro modelo: ${errorText(err)}`)
      }
    })
  }

  const selectVersionEffort = async (level: EffortLevel) => {
    if (viewKind !== currentKind) {
      setDraftEffort(level)
      return
    }
    if (viewKind === 'claude') {
      if (level === activeClaudeEffort) return
      await withApplying(async () => {
        try {
          await applyClaudeEffort(cardId, level)
        } catch (err) {
          toast.erro(`Não consegui mudar o esforço: ${sendErrorText(err)}`)
        }
      })
      return
    }
    if (viewKind === 'codex') {
      if (level === activeCodexEffort || !CODEX_EFFORTS.includes(level)) return
      const ok = await askConfirm({
        title: `Aplicar esforço ${EFFORT_LABELS[level]}?`,
        body: 'O agente vai reiniciar com o novo modelo. A conversa continua.',
        confirmLabel: 'Reiniciar'
      })
      if (!ok) return
      await withApplying(async () => {
        try {
          await applyRestartWithModel(cardId, {
            ...(activeOther ? { model: activeOther } : {}),
            effort: level
          })
          toast.ok('Agente reiniciado com o novo esforço.')
        } catch (err) {
          toast.erro(`Não consegui mudar o esforço: ${errorText(err)}`)
        }
      })
      return
    }
    if (viewKind === 'opencode' && ocVariant) {
      if (level === activeOcVariant) return
      const newModel = `${ocBase}#${level}`
      const ok = await askConfirm({
        title: `Reiniciar com esforço ${EFFORT_LABELS[level]}?`,
        body: 'O agente vai reiniciar com o novo modelo. A conversa continua.',
        confirmLabel: 'Reiniciar'
      })
      if (!ok) return
      await withApplying(async () => {
        try {
          await applyRestartWithModel(cardId, { model: newModel })
          toast.ok('Agente reiniciado com o novo esforço.')
        } catch (err) {
          toast.erro(`Não consegui mudar o esforço: ${errorText(err)}`)
        }
      })
    }
  }

  const selectFast = async (on: boolean) => {
    if (viewKind !== currentKind || viewKind !== 'claude' || on === activeFast) return
    await withApplying(async () => {
      try {
        await applyClaudeFast(cardId, on)
      } catch (err) {
        toast.erro(`Não consegui mudar a velocidade: ${sendErrorText(err)}`)
      }
    })
  }

  const submitManual = (e: React.FormEvent) => {
    e.preventDefault()
    const m = manualModel.trim()
    if (!m) return
    void applyChoice(viewKind, m)
  }

  const focusModelByDelta = (from: HTMLElement, delta: number, absolute?: 'first' | 'last') => {
    const root = popRef.current
    if (!root) return
    const els = Array.from(root.querySelectorAll<HTMLElement>('.mp-model:not([disabled])'))
    if (!els.length) return
    let idx = els.indexOf(from)
    if (absolute === 'first') idx = 0
    else if (absolute === 'last') idx = els.length - 1
    else idx = idx < 0 ? (delta > 0 ? 0 : els.length - 1) : (idx + delta + els.length) % els.length
    els[idx]?.focus()
  }

  const onPopKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
      return
    }
    if (el.closest('.mp-model')) {
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault()
        focusModelByDelta(el, 1)
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault()
        focusModelByDelta(el, -1)
      } else if (e.key === 'Home') {
        e.preventDefault()
        focusModelByDelta(el, 0, 'first')
      } else if (e.key === 'End') {
        e.preventDefault()
        focusModelByDelta(el, 0, 'last')
      }
      return
    }
    if (el.closest('.mp-hive')) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        const btns = Array.from(popRef.current?.querySelectorAll<HTMLElement>('.mp-hive-btn') ?? [])
        if (!btns.length) return
        const idx = btns.indexOf(el.closest('.mp-hive-btn') as HTMLElement)
        const dir = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1
        const next = btns[(idx + dir + btns.length) % btns.length]
        next?.focus()
        next?.click()
      }
      return
    }
    if (el.closest('.mp-seg')) {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault()
        const btns = Array.from(el.closest('.mp-seg')?.querySelectorAll<HTMLElement>('.mp-seg-btn:not([disabled])') ?? [])
        if (!btns.length) return
        const idx = btns.indexOf(el.closest('.mp-seg-btn') as HTMLElement)
        const dir = e.key === 'ArrowRight' ? 1 : -1
        btns[(idx + dir + btns.length) % btns.length]?.focus()
      }
    }
  }

  // rodapé: controles suportados pelo provedor em foco
  const showFooterEffort = viewKind === 'claude' || viewKind === 'codex' || (viewKind === 'opencode' && currentKind === 'opencode' && !!ocVariant)
  // Modo rápido é só da sessão atual: não há como já criar um cartão novo com ele ligado.
  const showFooterFast = viewKind === 'claude' && currentKind === 'claude'
  const footerEfforts = viewKind === 'codex' ? CODEX_EFFORTS : EFFORT_IDS
  const effortValue: EffortLevel | '' =
    viewKind === currentKind
      ? viewKind === 'claude'
        ? activeClaudeEffort
        : viewKind === 'codex'
          ? activeCodexEffort
          : viewKind === 'opencode'
            ? activeOcVariant
            : ''
      : draftEffort
  const fastValue = activeFast

  const providerIconId = (k: PickKind) => k
  const triggerIconModel = currentKind === 'opencode' ? activeOther : undefined

  const popover = isOpen ? (
    createPortal(
      <div
        ref={popRef}
        className="mp-pop"
      role="dialog"
      aria-modal="false"
      aria-label="Escolher modelo"
      style={{ left: pos?.left ?? 8, top: pos?.top ?? 8, visibility: pos ? 'visible' : 'hidden' }}
      onKeyDown={onPopKeyDown}
    >
      <div className="mp-body">
        <div className="mp-hive" role="tablist" aria-label="Provedores" aria-orientation="vertical">
          {providerTabs.map((p) => (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={viewKind === p}
              className={`mp-hive-btn${viewKind === p ? ' on' : ''}${p === currentKind ? ' cur' : ''}`}
              onClick={() => {
                setViewKind(p)
                setQuery('')
                setManualModel('')
              }}
              title={`${PICK_LABEL[p]}${p === currentKind ? ' (atual)' : ''}`}
            >
              <span className="mp-hex">
                <ProviderIcon id={providerIconId(p)} size={36} bare />
              </span>
              <span className="mp-hive-lbl">{PICK_LABEL[p]}</span>
            </button>
          ))}
        </div>
        <div className="mp-main">
          <div className="mp-main-head">
            <span className="mp-main-title">{PICK_LABEL[viewKind]}</span>
            {viewKind === currentKind ? (
              <span className="mp-tag mp-tag-cur">atual</span>
            ) : (
              <span className="mp-tag mp-tag-new">novo cartão</span>
            )}
          </div>
          {showSearch && (
            <div className="mp-search">
              <Search size={14} />
              <input
                ref={searchRef}
                value={query}
                placeholder="Buscar modelo"
                aria-label="Buscar modelo"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    const first = popRef.current?.querySelector<HTMLElement>('.mp-model:not([disabled])')
                    if (first) first.focus()
                  }
                }}
              />
            </div>
          )}
          {loading === viewKind ? (
            <div className="mp-state">
              <Loader2 size={14} className="spin" /> Carregando modelos…
            </div>
          ) : modelErrs[viewKind] ? (
            <div className="mp-state">
              <span>{modelErrs[viewKind]}</span>
              <button type="button" className="mp-retry" onClick={() => setRetryP(viewKind)}>
                Tentar de novo
              </button>
            </div>
          ) : (
            <>
              {filtered.length > 0 ? (
                <div className="mp-models" role="listbox" aria-label={`Modelos de ${PICK_LABEL[viewKind]}`}>
                  {filtered.map((m, idx) => {
                    const selected = isCurrentModel(m)
                    const meta = modelMeta(viewKind, m)
                    const nameKey = cleanModelName(m).toLocaleLowerCase()
                    const origin = modelOrigin(m)
                    const originKey = `${nameKey}\0${origin}`
                    const distinguishById = (duplicateNames.origins.get(originKey) ?? 0) > 1
                    const showOrigin = (duplicateNames.names.get(nameKey) ?? 0) > 1
                    // nomes repetidos: mostra só a diferença curta (provedor e/ou grátis), cabe numa linha
                    const desc = showOrigin
                      ? distinguishById
                        ? m.free
                          ? `${providerLabel(m)} · grátis`
                          : m.id.slice(m.id.lastIndexOf('/') + 1)
                        : origin
                      : meta.desc
                    return (
                      <button
                        key={m.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        tabIndex={selected || (!filtered.some(isCurrentModel) && idx === 0) ? 0 : -1}
                        className={`mp-model${selected ? ' on' : ''}`}
                        disabled={applying || isDisabled}
                        title={m.id}
                        onClick={() => void applyChoice(viewKind, m.id)}
                      >
                        <span className="mp-model-head">
                          <span className="mp-model-name">{viewKind === 'claude' ? claudeName(m.id) : cleanModelName(m)}</span>
                          {selected && <Check size={13} className="mp-model-check" />}
                        </span>
                        <span className="mp-model-desc">{desc}</span>
                        <AttrBars intel={meta.intel} speed={meta.speed} />
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div className="mp-state">Nenhum modelo encontrado.</div>
              )}
              {viewKind === 'gemini' && (
                <form className="mp-manual" onSubmit={submitManual}>
                  <input
                    value={manualModel}
                    placeholder="Digite o modelo (ex.: gemini-2.5-pro)"
                    aria-label="Modelo do Gemini"
                    onChange={(e) => setManualModel(e.target.value)}
                  />
                  <button type="submit" className="mp-btn-ghost" disabled={!manualModel.trim() || applying || isDisabled}>
                    Usar
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      </div>
      {(showFooterEffort || showFooterFast) && (
        <div className="mp-foot">
          {showFooterEffort && (
            <div className="mp-foot-row">
              <span className="mp-foot-lbl">Esforço</span>
              <div className="mp-seg" role="group" aria-label="Esforço">
                {footerEfforts.map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className={`mp-seg-btn${effortValue === lvl ? ' on' : ''}`}
                    aria-pressed={effortValue === lvl}
                    disabled={applying || isDisabled || (viewKind === 'opencode' && currentKind !== 'opencode')}
                    onClick={() => void selectVersionEffort(lvl)}
                  >
                    {EFFORT_LABELS[lvl]}
                  </button>
                ))}
              </div>
            </div>
          )}
          {showFooterFast && (
            <div className="mp-foot-row">
              <span className="mp-foot-lbl">Velocidade</span>
              <div className="mp-seg" role="group" aria-label="Velocidade">
                <button
                  type="button"
                  className={`mp-seg-btn${!fastValue ? ' on' : ''}`}
                  aria-pressed={!fastValue}
                  disabled={applying || isDisabled}
                  onClick={() => void selectFast(false)}
                >
                  Padrão
                </button>
                <button
                  type="button"
                  className={`mp-seg-btn${fastValue ? ' on' : ''}`}
                  aria-pressed={fastValue}
                  disabled={applying || isDisabled}
                  onClick={() => void selectFast(true)}
                >
                  Rápido
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      </div>,
      document.body
    )
  ) : null

  return (
    <>
      {!hideTrigger && (
        <button
          ref={triggerRef}
          type="button"
          className={`mp-trigger${isOpen ? ' open' : ''}`}
          disabled={isDisabled}
          title={title ?? 'Modelo, esforço e velocidade do agente'}
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-label={ariaLabel ?? 'Modelo do agente'}
          onClick={() => {
            if (controlled) {
              if (isOpen) onClose?.()
            } else setOpenState((o) => !o)
          }}
        >
          <ProviderIcon id={providerIconId(currentKind)} model={triggerIconModel} size={20} bare />
          <span className="mp-trigger-name">{triggerModel.name}</span>
          {effortMeta && <span className="mp-trigger-meta">· {effortMeta.startsWith('Esforço') ? effortMeta : `Esforço ${effortMeta}`}</span>}
          {currentKind === 'claude' && activeFast && <span className="mp-trigger-meta">· Rápido</span>}
          <ChevronDown size={13} className="mp-trigger-caret" />
        </button>
      )}
      {popover}
    </>
  )
}

/** Host global: abre o seletor pelo menu do cartão (fora do menu para não herdar a navegação dele). */
export function ModelPickerHost() {
  const [ask, setAsk] = useState<{ id: string; x: number; y: number } | null>(null)
  useEffect(() => {
    const onAsk = (e: Event) => {
      const d = (e as CustomEvent<{ id?: string; x?: number; y?: number }>).detail
      if (!d?.id) return
      setAsk({ id: d.id, x: d.x ?? 140, y: d.y ?? 140 })
    }
    window.addEventListener('colmeia:open-model-picker', onAsk)
    return () => window.removeEventListener('colmeia:open-model-picker', onAsk)
  }, [])
  const exists = useStore((s) => (ask ? s.nodes.some((n) => n.id === ask.id) : false))
  useEffect(() => {
    if (ask && !exists) setAsk(null)
  }, [ask, exists])
  if (!ask) return null
  return (
    <ModelPicker
      key={`${ask.id}:${ask.x}:${ask.y}`}
      cardId={ask.id}
      open
      hideTrigger
      anchor={{ x: ask.x, y: ask.y }}
      onClose={() => setAsk(null)}
    />
  )
}

export default ModelPicker
