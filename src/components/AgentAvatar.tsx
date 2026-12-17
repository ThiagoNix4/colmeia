import type { Preset } from '../../electron/types'
import Logo from './Logo'
import { ProviderIcon, User } from './icons'

/** Avatar redondo do agente: abelha para o Gerente, ícone do provedor para os demais. */
export function AgentAvatar({ preset, presetId, size = 30 }: { preset?: Preset; presetId: string; size?: number }) {
  if (presetId === 'claude-manager') {
    return (
      <span className="avatar avatar-bee" style={{ width: size, height: size }} aria-hidden="true">
        <Logo size={Math.round(size * 0.62)} />
      </span>
    )
  }
  return (
    <span className="avatar" style={{ width: size, height: size }} aria-hidden="true">
      <ProviderIcon id={preset?.tool || presetId} size={size} />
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
