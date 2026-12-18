import type { Preset } from '../../electron/types'
import Logo from './Logo'
import { User } from './icons'
import { ProviderIcon } from './ProviderIcon'

const KNOWN_TOOL = /^(claude|opencode|codex|gemini|shell)/

/** Avatar redondo do agente: ícone do provedor da ferramenta do card; colmeia se desconhecida. */
export function AgentAvatar({ preset, presetId, size = 30 }: { preset?: Preset; presetId: string; size?: number }) {
  const tool = preset?.tool && preset.tool !== 'custom' ? preset.tool : presetId
  if (!KNOWN_TOOL.test(tool)) {
    return (
      <span className="avatar avatar-bee" style={{ width: size, height: size }} aria-hidden="true">
        <Logo size={Math.round(size * 0.62)} />
      </span>
    )
  }
  return (
    <span className="avatar" style={{ width: size, height: size }} aria-hidden="true">
      <ProviderIcon id={tool} size={size} model={preset?.model} />
    </span>
  )
}

/** Avatar da pessoa que escreve no chat. */
export function UserAvatar({ size = 30 }: { size?: number }) {
  return (
    <span className="avatar avatar-user" style={{ width: size, height: size }} aria-hidden="true">
      <User size={Math.round(size * 0.55)} strokeWidth={1.9} />
    </span>
  )
}
