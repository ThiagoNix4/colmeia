// Peças compartilhadas da escolha de modelo (tela "Novo agente" e formulário de agente).
import type { ProviderModel } from '../../electron/types'
import { Loader2, Star } from './icons'

/** Provedores cuja lista de modelos vem do daemon (`providers.models` no electron/main e daemon). */
export const MODEL_LIST_PROVIDERS = new Set(['claude', 'opencode', 'codex'])

export function supportsModelList(tool: string | undefined): boolean {
  return !!tool && MODEL_LIST_PROVIDERS.has(tool)
}

/** Tira o "Free"/"(free)" do fim do nome: quem avisa que é grátis é o selo ou o cabeçalho do grupo. */
export function shortModelName(m: ProviderModel): string {
  const name = (m.name || m.id).trim()
  if (!m.free) return name
  return name.replace(/\s*[(-]?\s*free\s*\)?$/i, '').trim() || name
}

/** Nome curto do provedor para o trilho/abas ("Claude", "OpenCode", "Codex", "Gemini"). */
export function providerShortName(id: string, label = ''): string {
  switch (id) {
    case 'claude':
      return 'Claude'
    case 'opencode':
      return 'OpenCode'
    case 'codex':
      return 'Codex'
    case 'gemini':
      return 'Gemini'
  }
  return label.replace(/\s+(Code|CLI)$/i, '').trim() || label || id
}

export function modelGroupLabel(m: ProviderModel): string {
  if (m.groupLabel) return m.groupLabel
  if (m.group === 'opencode-go') return 'OpenCode Go'
  if (m.group === 'opencode') return 'OpenCode Zen'
  if (m.group === 'claude') return 'Claude'
  if (m.group === 'codex') return 'Codex'
  return m.group || ''
}

export function isFreeGroup(models: ProviderModel[]): boolean {
  return models.length > 0 && models.every((m) => m.free)
}

/** Descrição curta e humana da linha (sem inventar preço). */
export function modelDescription(m: ProviderModel): string {
  const hint = (m.hint || '').trim()
  if (hint) return hint
  const tokens = `${m.id} ${m.name}`.toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean)
  if (tokens.some((t) => /^(flash|fast|mini|haiku|lightning|nano|tiny|lite)$/.test(t))) return 'rápido'
  if (tokens.some((t) => /^(opus|pro|max|ultra|heavy|advanced)$/.test(t))) return 'mais inteligente'
  if (tokens.some((t) => /^(vision|vl|omni|multimodal)$/.test(t))) return 'entende imagens'
  if (tokens.some((t) => /^(coder|coding)$/.test(t))) return 'bom para código'
  if (m.free) return 'grátis'
  return ''
}

export function filterModels(models: ProviderModel[], query: string): ProviderModel[] {
  const q = query.trim().toLowerCase()
  if (!q) return models
  return models.filter(
    (m) =>
      (m.name || '').toLowerCase().includes(q) ||
      m.id.toLowerCase().includes(q) ||
      (m.groupLabel || '').toLowerCase().includes(q)
  )
}

export interface ModelGroup {
  key: string
  label: string
  models: ProviderModel[]
  allFree: boolean
}

export interface RecommendedPick {
  model: ProviderModel
  reason: string
}

export interface ModelLayout {
  recommended: RecommendedPick[]
  groups: ModelGroup[]
  /** Ordem visível única (recomendados primeiro) para setas/Enter. */
  nav: ProviderModel[]
}

const OPENCODE_GROUP_ORDER = ['opencode-go', 'opencode']

/**
 * Monta a lista visível: recomendados (opencode, só sem busca) no topo, depois os grupos.
 * Os recomendados saem do grupo para não aparecerem duas vezes. "OpenCode Go" vem antes do Zen.
 */
export function buildModelLayout(
  all: ProviderModel[],
  provider: string,
  query: string,
  withRecommended = true
): ModelLayout {
  const list = filterModels(all, query)
  const empty = query.trim() !== ''

  // recomendações só do opencode e só com a busca vazia
  const recommended: RecommendedPick[] = []
  const recIds = new Set<string>()
  if (withRecommended && provider === 'opencode' && !empty && list.length) {
    const wanted: [string, string][] = [
      ['opencode-go/deepseek-v4.1-flash', 'bom para código'],
      ['opencode-go/gpt-6-luna', 'criativo e visual']
    ]
    for (const [id, reason] of wanted) {
      const m = list.find((x) => x.id === id)
      if (m && !recIds.has(m.id)) {
        recIds.add(m.id)
        recommended.push({ model: m, reason })
      }
    }
    const free = list.find((m) => m.free && !recIds.has(m.id))
    if (free && recommended.length < 3) {
      recIds.add(free.id)
      recommended.push({ model: free, reason: 'grátis, para tarefas simples' })
    }
  }

  // "grupo inteiro é grátis" considera a lista inteira do grupo, mesmo com recomendado fora
  const fullFree = new Map<string, boolean>()
  for (const m of list) {
    const key = m.group || ''
    if (!fullFree.has(key)) fullFree.set(key, true)
    if (!m.free) fullFree.set(key, false)
  }

  const map = new Map<string, ProviderModel[]>()
  for (const m of list) {
    if (recIds.has(m.id)) continue
    const key = m.group || ''
    const arr = map.get(key)
    if (arr) arr.push(m)
    else map.set(key, [m])
  }
  const keys = Array.from(map.keys())
  const rank = (k: string) => {
    if (provider !== 'opencode') return -1
    return OPENCODE_GROUP_ORDER.indexOf(k)
  }
  keys.sort((a, b) => {
    const ra = rank(a)
    const rb = rank(b)
    if (ra !== -1 || rb !== -1) {
      if (ra === -1) return 1
      if (rb === -1) return -1
      return ra - rb
    }
    return 0
  })

  const groups: ModelGroup[] = keys.map((key) => {
    const models = map.get(key)!
    return {
      key,
      label: modelGroupLabel(models[0]),
      models,
      allFree: fullFree.get(key) === true && isFreeGroup(models)
    }
  })

  const nav = [...recommended.map((r) => r.model), ...groups.flatMap((g) => g.models)]
  return { recommended, groups, nav }
}

interface ModelRowProps {
  model: ProviderModel
  description?: string
  /** Linha destacada (setas/busca) ou escolhida no seletor. */
  active?: boolean
  showRadio?: boolean
  showFree?: boolean
  opening?: boolean
  disabled?: boolean
  title?: string
  dataId?: string
  className?: string
  onClick: () => void
  onMouseEnter?: () => void
}

/** Linha de modelo no visual da escolha de modelo: nome em destaque, descrição humana e selo discreto. */
export function ModelRow({
  model: m,
  description,
  active = false,
  showRadio = true,
  showFree = true,
  opening = false,
  disabled = false,
  title,
  dataId,
  className = '',
  onClick,
  onMouseEnter
}: ModelRowProps) {
  const desc = description ?? modelDescription(m)
  // nunca repete o título do grupo; com o selo visível, "grátis" também não aparece de novo
  const noRepeat = desc === modelGroupLabel(m) ? '' : desc
  const shown = noRepeat === 'grátis' && m.free && showFree ? '' : noRepeat
  return (
    <button
      type="button"
      data-id={dataId}
      className={`ap-model${active ? ' on' : ''}${className ? ` ${className}` : ''}`}
      disabled={disabled}
      title={title ?? `${shortModelName(m)}\n${m.id}`}
      onClick={onClick}
      onMouseEnter={onMouseEnter}
    >
      {showRadio && <span className="radio" />}
      <span className="ap-model-body">
        <span className="ap-model-top">
          <span className="ap-model-name">{shortModelName(m)}</span>
        </span>
        {shown && <span className="ap-model-desc">{shown}</span>}
      </span>
      {opening ? (
        <span className="ap-opening">
          <Loader2 size={13} className="spin" /> abrindo…
        </span>
      ) : (
        <>
          {m.free && showFree && <span className="ap-tag-free">grátis</span>}
          {m.selected && (
            <span className="ap-star" title="Modelo padrão" aria-label="Modelo padrão">
              <Star size={13} />
            </span>
          )}
        </>
      )}
    </button>
  )
}
