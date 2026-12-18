import type { CardKind } from './chatUtil'

export type ModelOption = { id: string; name: string }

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
    return 'O opencode não tem comando confiável para trocar o modelo com o agente rodando. Crie um agente novo com outro modelo.'
  }
  if (kind === 'codex') {
    return 'O Codex não tem comando confiável para trocar o modelo com o agente rodando. Crie um agente novo com outro modelo.'
  }
  if (kind === 'gemini') {
    return 'O Gemini não tem comando confiável para trocar o modelo com o agente rodando. Crie um agente novo com outro modelo.'
  }
  return 'Troca de modelo só está disponível para agentes Claude Code por enquanto.'
}

const cache = new Map<CardKind, Promise<ModelOption[]>>()

async function fetchModels(kind: CardKind): Promise<ModelOption[]> {
  const id = modelProviderId(kind)
  if (!id || id === 'gemini') return []
  const r = await window.canvas.providers.models(id)
  return (r.models ?? []).map((m) => ({ id: m.id, name: m.name || m.id }))
}

/** Lista de modelos do provedor (cacheada por sessão); erro vira lista vazia. */
export function loadProviderModels(kind: CardKind): Promise<ModelOption[]> {
  if (!modelProviderId(kind)) return Promise.resolve([])
  const hit = cache.get(kind)
  if (hit) return hit
  const p = fetchModels(kind).catch((err) => {
    cache.delete(kind)
    throw err
  })
  cache.set(kind, p)
  return p
}
