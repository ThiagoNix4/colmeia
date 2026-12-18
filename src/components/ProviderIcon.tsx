// Marcas dos provedores de IA em SVG inline (traço simples, mesmo peso visual).
// A marca do Claude é um estouro radial original, não é o logotipo oficial.
import type { CSSProperties, ReactNode } from 'react'

export type ProviderKey = 'claude' | 'opencode' | 'codex' | 'gemini' | 'shell'

export const PROVIDER_COLORS: Record<ProviderKey, string> = {
  claude: '#d97757',
  opencode: '#61afef',
  codex: '#56b6c2',
  gemini: '#8ab4f8',
  shell: '#8b93a7'
}

/** Normaliza o id do provider ("opencode-go", "claude-manager", "codex", …) para a chave de cor/marca. */
export function providerKey(id: string): ProviderKey {
  if (id.startsWith('claude')) return 'claude'
  if (id.startsWith('opencode')) return 'opencode'
  if (id.startsWith('codex')) return 'codex'
  if (id.startsWith('gemini')) return 'gemini'
  return 'shell'
}

const MARKS: Record<ProviderKey, ReactNode> = {
  claude: (
    <g stroke="currentColor" strokeWidth="2.3" strokeLinecap="round">
      <path d="M12 2.5v6" />
      <path d="M12 15.5v6" />
      <path d="M2.5 12h6" />
      <path d="M15.5 12h6" />
      <path d="M6 6l3.4 3.4" />
      <path d="M14.6 14.6L18 18" />
      <path d="M18 6l-3.4 3.4" />
      <path d="M9.4 14.6L6 18" />
    </g>
  ),
  opencode: (
    <g stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3.5" y="5" width="17" height="14" rx="3.5" />
      <path d="M8 9.5l3 2.5-3 2.5" />
      <path d="M12.5 14.5H16" />
    </g>
  ),
  codex: (
    <g stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9.5 4.5c-2 0-2.6 1-2.6 2.7v2.2c0 1.4-.7 2.1-2 2.6 1.3.5 2 1.2 2 2.6v2.2c0 1.7.6 2.7 2.6 2.7" />
      <path d="M14.5 4.5c2 0 2.6 1 2.6 2.7v2.2c0 1.4.7 2.1 2 2.6-1.3.5-2 1.2-2 2.6v2.2c0 1.7-.6 2.7-2.6 2.7" />
    </g>
  ),
  gemini: (
    <path
      d="M12 2.5c.8 4.6 4.9 8.7 9.5 9.5-4.6.8-8.7 4.9-9.5 9.5-.8-4.6-4.9-8.7-9.5-9.5 4.6-.8 8.7-4.9 9.5-9.5Z"
      fill="currentColor"
    />
  ),
  shell: (
    <g stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 7.5l5 4.5-5 4.5" />
      <path d="M12.5 16.5H19" />
    </g>
  )
}

interface Props {
  id: string
  /** Tamanho do tile em px; a escala usual da interface é 14/16/20. */
  size?: number
}

/** Tile arredondado com a cor do provider e a marca em SVG, centralizada com flex. */
export function ProviderIcon({ id, size = 20 }: Props) {
  const key = providerKey(id)
  const color = PROVIDER_COLORS[key]
  const px = Math.round(size)
  const glyph = px <= 14 ? 10 : px <= 16 ? 12 : px <= 20 ? 14 : px <= 26 ? 16 : 20
  return (
    <span
      className="provider-icon"
      style={{ width: px, height: px, color, background: `color-mix(in srgb, ${color} 16%, transparent)` } as CSSProperties}
      aria-hidden="true"
    >
      <svg width={glyph} height={glyph} viewBox="0 0 24 24" fill="none" focusable="false">
        {MARKS[key]}
      </svg>
    </span>
  )
}

export default ProviderIcon
