import type { Preset } from '../../electron/types'
import type { CardNode } from '../store'

export type CardKind = 'claude' | 'opencode' | 'codex' | 'gemini' | 'shell' | 'other'

/** Ferramenta do card (pelo preset: `tool` do formulário, senão o 1º termo do comando). */
export function cardKind(preset: Preset | undefined, presetId: string): CardKind {
  if (preset?.tool && preset.tool !== 'custom') return preset.tool
  const first = (preset?.command ?? '').trim().split(/\s+/)[0]?.split(/[\\/]/).pop()?.replace(/\.(exe|cmd)$/i, '') ?? ''
  if (first === 'claude' || first === 'opencode' || first === 'codex' || first === 'gemini') return first
  if (!first || presetId === 'shell') return 'shell'
  return 'other'
}

// Modelos do Claude Code (mesmos ids do Provider Hub: claudeModels no daemon).
export const CLAUDE_MODELS: { id: string; name: string }[] = [
  { id: 'opus', name: 'Claude Opus' },
  { id: 'sonnet', name: 'Claude Sonnet' },
  { id: 'haiku', name: 'Claude Haiku' }
]

export const KIND_LABEL: Record<CardKind, string> = {
  claude: 'Claude Code',
  opencode: 'opencode',
  codex: 'Codex',
  gemini: 'Gemini',
  shell: 'Terminal',
  other: 'Agente'
}

/** Gerente primeiro; as demais operárias na ordem do canvas. */
export function sortChatCards(cards: CardNode[]): CardNode[] {
  const mgr = cards.filter((c) => c.data.preset === 'claude-manager')
  return [...mgr, ...cards.filter((c) => c.data.preset !== 'claude-manager')]
}

/** Card aberto por padrão: o Gerente; senão o primeiro Claude; senão o primeiro card. */
export function defaultChatCard(cards: CardNode[], presets: Preset[]): CardNode | undefined {
  return (
    cards.find((c) => c.data.preset === 'claude-manager') ??
    cards.find((c) => cardKind(presets.find((p) => p.id === c.data.preset), c.data.preset) === 'claude') ??
    cards[0]
  )
}
