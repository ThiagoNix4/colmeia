import type { CardKind } from './chatUtil'

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type ModelOption = {
  id: string
  name: string
  hint?: string
  group?: string
  groupLabel?: string
  free?: boolean
}

/** Provedores cuja lista de modelos vem do daemon (`providers.models`). */
export function modelProviderId(kind: CardKind): 'opencode' | 'codex' | 'gemini' | null {
  if (kind === 'opencode' || kind === 'codex' || kind === 'gemini') return kind
  return null
}

/** Só o Claude Code tem comando confiável de troca de modelo com o agente rodando. */
export function canSwitchModel(kind: CardKind): boolean {
  return kind === 'claude'
}

export function modelSwitchUnavailableReason(kind: CardKind): string {
  if (kind === 'opencode') {
    return 'Não dá para trocar o modelo do opencode com o agente aberto. Crie um agente novo com outro modelo.'
  }
  if (kind === 'codex') {
    return 'Não dá para trocar o modelo do Codex com o agente aberto. Crie um agente novo com outro modelo.'
  }
  if (kind === 'gemini') {
    return 'Não dá para trocar o modelo do Gemini com o agente aberto. Crie um agente novo com outro modelo.'
  }
  return 'A troca de modelo só está disponível para agentes Claude Code por enquanto.'
}

const cache = new Map<CardKind, Promise<ModelOption[]>>()

async function fetchModels(kind: CardKind): Promise<ModelOption[]> {
  const id = modelProviderId(kind)
  if (!id || id === 'gemini') return []
  const r = await window.canvas.providers.models(id)
  return (r.models ?? []).map((m) => ({
    id: m.id,
    name: m.name || m.id,
    ...(m.hint ? { hint: m.hint } : {}),
    ...(m.group ? { group: m.group } : {}),
    ...(m.groupLabel ? { groupLabel: m.groupLabel } : {}),
    ...(m.free ? { free: true } : {})
  }))
}

/** Lista de modelos do provedor (cacheada por sessão); erro vira lista vazia. */
export function loadProviderModels(kind: CardKind, force = false): Promise<ModelOption[]> {
  if (!modelProviderId(kind)) return Promise.resolve([])
  if (force) cache.delete(kind)
  const hit = cache.get(kind)
  if (hit) return hit
  const p = fetchModels(kind).catch((err) => {
    cache.delete(kind)
    throw err
  })
  cache.set(kind, p)
  return p
}
