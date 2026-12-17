// Ícones compartilhados do app + o tile de provider (ProviderIcon).
//
// Todos os ícones vêm do lucide-react (instalado). Re-exportamos aqui para ter uma
// fonte única de import, e centralizamos as cores/glifos de cada provider no ProviderIcon.
import {
  AlertTriangle,
  Asterisk,
  Braces,
  SquareCode,
  Terminal,
  Check,
  Copy,
  ChevronDown,
  ChevronLeft,
  Crosshair,
  Folder,
  KeyRound,
  LayoutGrid,
  Loader2,
  MemoryStick,
  Moon,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Send,
  Settings2,
  SquareTerminal,
  Star,
  StickyNote,
  TerminalSquare,
  Trash2,
  User,
  MessagesSquare,
  Ellipsis,
  Link,
  Sparkles,
  X,
  type LucideIcon
} from 'lucide-react'

export {
  AlertTriangle,
  Check,
  Copy,
  ChevronDown,
  ChevronLeft,
  Crosshair,
  Folder,
  KeyRound,
  LayoutGrid,
  Loader2,
  MemoryStick,
  Moon,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Send,
  Settings2,
  SquareTerminal,
  Star,
  StickyNote,
  TerminalSquare,
  Trash2,
  User,
  MessagesSquare,
  Ellipsis,
  Link,
  Sparkles,
  X
}

// ---------- ProviderIcon ----------

const PROVIDER_COLORS = {
  claude: '#d97757',
  opencode: '#61afef',
  codex: '#56b6c2',
  shell: '#8b93a7'
} as const

const PROVIDER_GLYPHS: Record<keyof typeof PROVIDER_COLORS, LucideIcon> = {
  claude: Asterisk,
  opencode: SquareCode,
  codex: Braces,
  shell: Terminal
}

/** Normaliza o id do provider ("opencode-go", "claude", "codex", …) para a chave de cor/glifo. */
export function providerKey(id: string): keyof typeof PROVIDER_COLORS {
  if (id.startsWith('claude')) return 'claude'
  if (id.startsWith('opencode')) return 'opencode'
  if (id.startsWith('codex')) return 'codex'
  return 'shell'
}

/** Tile arredondado (raio 6) com a cor do provider ao fundo e o glifo por cima. */
export function ProviderIcon({ id, size = 22 }: { id: string; size?: number }) {
  const key = providerKey(id)
  const color = PROVIDER_COLORS[key]
  const Glyph = PROVIDER_GLYPHS[key]
  return (
    <span
      className="provider-icon"
      style={{ width: size, height: size, color, background: `color-mix(in srgb, ${color} 18%, transparent)` }}
      aria-hidden="true"
    >
      <Glyph size={Math.round(size * 0.62)} strokeWidth={1.75} />
    </span>
  )
}
