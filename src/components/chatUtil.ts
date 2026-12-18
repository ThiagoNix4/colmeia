import type { Preset } from '../../electron/types'

export type CardKind = 'claude' | 'opencode' | 'codex' | 'gemini' | 'shell' | 'other'

/** Dados mínimos do card usados pelo Modo Chat (evita assinar posição/tamanho no store). */
export type ChatCard = {
  id: string
  data: { preset: string; title: string; cwd: string; model?: string }
}
type PresetCard = { id: string; data: { preset: string } }

/** Ferramenta do card (pelo preset: `tool` do formulário, senão o 1º termo do comando). */
export function cardKind(preset: Preset | undefined, presetId: string): CardKind {
  if (preset?.tool && preset.tool !== 'custom') return preset.tool
  const first = (preset?.command ?? '').trim().split(/\s+/)[0]?.split(/[\\/]/).pop()?.replace(/\.(exe|cmd)$/i, '') ?? ''
  if (first === 'claude' || first === 'opencode' || first === 'codex' || first === 'gemini') return first
  if (!first || presetId === 'shell') return 'shell'
  return 'other'
}

/** Tipos de agente que mostram a conversa completa no Modo Chat (via transcript). */
export function hasFullChat(kind: CardKind): boolean {
  return kind === 'claude' || kind === 'opencode'
}

// Modelos do Claude Code (mesmos ids do Provider Hub: claudeModels no daemon).
export const CLAUDE_MODELS: { id: string; name: string }[] = [
  { id: 'opus', name: 'Claude Opus' },
  { id: 'sonnet', name: 'Claude Sonnet' },
  { id: 'haiku', name: 'Claude Haiku' },
  { id: 'fable', name: 'Claude Fable' },
  { id: 'default', name: 'Padrão' }
]

export const KIND_LABEL: Record<CardKind, string> = {
  claude: 'Claude Code',
  opencode: 'opencode',
  codex: 'Codex',
  gemini: 'Gemini',
  shell: 'Terminal simples',
  other: 'Agente'
}

/** Gerente primeiro; as demais operárias na ordem do canvas. */
export function sortChatCards<T extends PresetCard>(cards: T[]): T[] {
  const mgr = cards.filter((c) => c.data.preset === 'claude-manager')
  return [...mgr, ...cards.filter((c) => c.data.preset !== 'claude-manager')]
}

/** Card aberto por padrão: o Gerente; senão o primeiro Claude; senão o primeiro card. */
export function defaultChatCard<T extends PresetCard>(cards: T[], presets: Preset[]): T | undefined {
  return (
    cards.find((c) => c.data.preset === 'claude-manager') ??
    cards.find((c) => cardKind(presets.find((p) => p.id === c.data.preset), c.data.preset) === 'claude') ??
    cards[0]
  )
}

/** Nome da pasta do caminho (Windows ou Unix). */
export const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p

/** Nome amigável do modelo reportado pelo Claude (claude-opus-5-5 → Claude Opus). */
export function modelName(model: string): string {
  const m = CLAUDE_MODELS.find((x) => x.id !== 'default' && model.toLowerCase().includes(x.id))
  return m ? m.name : model
}

/** Id de alias do Claude a partir de um id/relato (claude-opus-5-5 → opus); "" se desconhecido. */
export function claudeModelId(raw: string): string {
  const s = raw.trim().toLowerCase()
  if (!s) return ''
  const exact = CLAUDE_MODELS.find((m) => m.id === s)
  if (exact) return exact.id
  const hit = CLAUDE_MODELS.find((m) => m.id !== 'default' && s.includes(m.id))
  return hit ? hit.id : ''
}

/** Fichas de ferramenta em português. O nome original continua no detalhe aberto. */
export function toolLabel(name: string): string {
  switch (name) {
    case 'Bash':
    case 'PowerShell':
    case 'BashOutput':
      return 'Rodando comando'
    case 'Read':
    case 'NotebookRead':
      return 'Lendo arquivo'
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return 'Editando arquivo'
    case 'Grep':
    case 'Glob':
    case 'LS':
      return 'Procurando'
    case 'WebFetch':
    case 'WebSearch':
      return 'Pesquisando na web'
    case 'Task':
    case 'Agent':
      return 'Delegando a um ajudante'
    case 'TodoWrite':
      return 'Atualizando lista de tarefas'
    case 'AskUserQuestion':
      return 'Fazendo uma pergunta'
    case 'ExitPlanMode':
      return 'Apresentando o plano'
    default:
      return name
  }
}
