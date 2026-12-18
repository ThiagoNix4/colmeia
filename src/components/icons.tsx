// Ícones compartilhados do app (lucide-react) numa escala única: 14 / 16 / 20 px e traço 1.75.
// As marcas dos provedores ficam em ProviderIcon.tsx.
import * as Lucide from 'lucide-react'

/** Arredonda o tamanho pedido para a escala 14 / 16 / 20 e fixa o traço em 1.75. */
function snapIcon(Base: Lucide.LucideIcon) {
  return function Icon({ size, ...props }: Lucide.LucideProps) {
    const raw = typeof size === 'number' ? size : 16
    const px = raw <= 14 ? 14 : raw <= 16 ? 16 : 20
    return <Base {...props} size={px} strokeWidth={1.75} />
  }
}

export const AlertTriangle = snapIcon(Lucide.AlertTriangle)
export const Bell = snapIcon(Lucide.Bell)
export const BookOpen = snapIcon(Lucide.BookOpen)
export const Check = snapIcon(Lucide.Check)
export const Copy = snapIcon(Lucide.Copy)
export const CopyPlus = snapIcon(Lucide.CopyPlus)
export const ChevronDown = snapIcon(Lucide.ChevronDown)
export const ChevronLeft = snapIcon(Lucide.ChevronLeft)
export const ChevronUp = snapIcon(Lucide.ChevronUp)
export const Crosshair = snapIcon(Lucide.Crosshair)
export const Eraser = snapIcon(Lucide.Eraser)
export const Folder = snapIcon(Lucide.Folder)
export const FolderOpen = snapIcon(Lucide.FolderOpen)
export const Info = snapIcon(Lucide.Info)
export const Keyboard = snapIcon(Lucide.Keyboard)
export const KeyRound = snapIcon(Lucide.KeyRound)
export const LayoutGrid = snapIcon(Lucide.LayoutGrid)
export const Loader2 = snapIcon(Lucide.Loader2)
export const MemoryStick = snapIcon(Lucide.MemoryStick)
export const Moon = snapIcon(Lucide.Moon)
export const Pencil = snapIcon(Lucide.Pencil)
export const Plug = snapIcon(Lucide.Plug)
export const Plus = snapIcon(Lucide.Plus)
export const RefreshCw = snapIcon(Lucide.RefreshCw)
export const RotateCw = snapIcon(Lucide.RotateCw)
export const Search = snapIcon(Lucide.Search)
export const Send = snapIcon(Lucide.Send)
export const Settings2 = snapIcon(Lucide.Settings2)
export const Square = snapIcon(Lucide.Square)
export const SquareTerminal = snapIcon(Lucide.SquareTerminal)
export const Star = snapIcon(Lucide.Star)
export const StickyNote = snapIcon(Lucide.StickyNote)
export const Sun = snapIcon(Lucide.Sun)
export const TerminalSquare = snapIcon(Lucide.TerminalSquare)
export const Trash2 = snapIcon(Lucide.Trash2)
export const Type = snapIcon(Lucide.Type)
export const User = snapIcon(Lucide.User)
export const MessagesSquare = snapIcon(Lucide.MessagesSquare)
export const Ellipsis = snapIcon(Lucide.Ellipsis)
export const Link = snapIcon(Lucide.Link)
export const Sparkles = snapIcon(Lucide.Sparkles)
export const X = snapIcon(Lucide.X)

export { ProviderIcon, providerKey } from './ProviderIcon'
