import { memo, useEffect, useRef, useState } from 'react'
import { agentStatusOf, useStore } from '../store'
import { duplicateCard, hibernateCard, requestDelete, restartCard, stopCard, wakeCard } from '../cardActions'
import { cardKind } from './chatUtil'
import { Check, Copy, CopyPlus, Crosshair, Eraser, Link, MessagesSquare, Moon, Pencil, RotateCw, Settings2, Sparkles, Square, Sun, Trash2 } from './icons'
import { useMenuNav } from './menuNav'
import { askConfirm } from '../confirm'
import { toast } from '../toast'
import { errorText } from '../errors'
import { sendErrorText } from '../sendErrors'

interface Props {
  id: string
  x: number
  y: number
  onClose: () => void
  onRename: () => void
  /** Só no Modo Chat: volta ao canvas e foca o card. */
  onOpenCanvas?: () => void
}

/** Menu de contexto de um agente (botão direito no canvas e no chat, "⋯" no chat). */
function CardMenu({ id, x, y, onClose, onRename, onOpenCanvas }: Props) {
  const node = useStore((s) => s.nodes.find((n) => n.id === id))
  const presets = useStore((s) => s.presets)
  const liveStatus = useStore((s) => agentStatusOf(s, id))
  const ref = useRef<HTMLDivElement>(null)
  const preset = node?.type === 'terminal' ? presets.find((p) => p.id === node.data.preset) : undefined
  const kind = cardKind(preset, node?.type === 'terminal' ? node.data.preset : '')
  const isClaude = kind === 'claude'
  const resumable = kind === 'claude' || kind === 'opencode'
  const canEditAgent = !!preset && (!preset.builtin || !!preset.configurable)
  const showModelMenu = kind === 'claude' || kind === 'opencode' || kind === 'codex' || kind === 'gemini'
  const [pos, setPos] = useState({ left: x, top: y })
  useMenuNav(ref, onClose)

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [onClose])

  // mantém o menu dentro da janela
  useEffect(() => {
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    setPos({ left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) })
  }, [x, y])

  if (!node || node.type !== 'terminal') return null
  const status = liveStatus
  const noHib = !!node.data.noHibernate
  const act = (fn: () => void) => () => {
    onClose()
    fn()
  }

  const duplicate = async () => {
    try {
      await duplicateCard(id)
    } catch (err) {
      toast.erro(`Não consegui duplicar o agente: ${errorText(err)}`)
    }
  }

  const stop = () => {
    const n = stopCard(id)
    if (n > 0) toast.ok('Pedido de parada enviado.')
    else toast.info('Este agente não está rodando agora.')
  }

  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(id)
      toast.ok('Código copiado')
    } catch (err) {
      toast.erro(`Não consegui copiar o código: ${errorText(err)}`)
    }
  }

  const openChat = () => {
    const st = useStore.getState()
    st.set({ chatCard: id })
    st.setViewMode('chat')
  }

  const clearConversation = async () => {
    const ok = await askConfirm({
      title: `Limpar a conversa de "${node.data.title}"?`,
      body: 'O histórico do chat será apagado. O agente continua rodando.',
      confirmLabel: 'Limpar',
      danger: true
    })
    if (!ok) return
    try {
      const sent = await window.canvas.pty.send([id], '/clear')
      if (!Array.isArray(sent) || !sent.includes(id)) toast.erro('Não consegui limpar a conversa: o agente não está disponível.')
      else toast.ok('Conversa limpa')
    } catch (err) {
      toast.erro(`Não consegui limpar a conversa: ${sendErrorText(err)}`)
    }
  }

  const modelBusy = status === 'working' || status === 'waiting' || status === 'waking'
  const canStop = status === 'alive' || status === 'working' || status === 'waiting'

  return (
    <div
      className="edge-menu card-menu"
      ref={ref}
      role="menu"
      aria-label="Ações do agente"
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button role="menuitem" onClick={act(() => setTimeout(onRename, 80))}>
        <Pencil size={14} /> Renomear <kbd>F2</kbd>
      </button>
      {canEditAgent && (
        <button
          role="menuitem"
          onClick={act(() => window.dispatchEvent(new CustomEvent('colmeia:edit-agent', { detail: { preset: node.data.preset } })))}
        >
          <Settings2 size={14} /> Editar agente
        </button>
      )}
      <button role="menuitem" onClick={act(openChat)}>
        <MessagesSquare size={14} /> Abrir no chat
      </button>
      <button role="menuitem" onClick={act(() => void duplicate())}>
        <CopyPlus size={14} /> Duplicar agente
      </button>
      <button role="menuitem" onClick={act(() => void copyId())}>
        <Copy size={14} /> Copiar código
      </button>
      <div className="menu-sep" role="separator" />
      {canStop && (
        <button role="menuitem" onClick={act(stop)} title="Pedir para o agente parar (Esc ou Ctrl+C conforme o provedor)">
          <Square size={14} /> Parar
        </button>
      )}
      {showModelMenu && status !== 'exited' && (
        <button
          role="menuitem"
          disabled={modelBusy}
          onClick={act(() => {
            const r = ref.current?.getBoundingClientRect()
            window.dispatchEvent(
              new CustomEvent('colmeia:open-model-picker', {
                detail: { id, x: r ? r.left : x, y: r ? r.top : y }
              })
            )
          })}
          title={
            modelBusy
              ? 'Espere o agente terminar para trocar o modelo'
              : 'Modelo, esforço e velocidade (trocar de provedor cria um novo cartão)'
          }
        >
          <Sparkles size={14} /> Modelo e esforço
        </button>
      )}
      {isClaude && status !== 'exited' && (
        <button role="menuitem" onClick={act(() => void clearConversation())}>
          <Eraser size={14} /> Limpar conversa
        </button>
      )}
      {resumable && (status === 'hibernated' || status === 'waking') && (
        <button
          role="menuitem"
          disabled={status === 'waking'}
          onClick={act(() => {
            void wakeCard(id)
              .then((res) => {
                if (!res) toast.erro('Não consegui acordar o agente agora.')
              })
              .catch((err) => toast.erro(`Não consegui acordar o agente: ${errorText(err)}`))
          })}
        >
          <Sun size={14} /> {status === 'waking' ? 'Acordando…' : 'Acordar'}
        </button>
      )}
      {resumable && (status === 'alive' || status === 'working' || status === 'waiting') && (
        <button
          role="menuitem"
          onClick={act(() => {
            void hibernateCard(id).catch((err) => toast.erro(`Não consegui hibernar o agente: ${errorText(err)}`))
          })}
        >
          <Moon size={14} /> Hibernar agora
        </button>
      )}
      <button
        role="menuitemcheckbox"
        aria-checked={noHib}
        onClick={act(() => useStore.getState().patchCard(id, { noHibernate: !noHib }))}
      >
        <Moon size={14} />
        <span>Não hibernar</span>
        {noHib && <Check size={13} className="menu-check" />}
      </button>
      <button
        role="menuitem"
        onClick={act(() => void restartCard(id).catch((err) => toast.erro(`Não consegui reiniciar o agente: ${errorText(err)}`)))}
      >
        <RotateCw size={14} /> Reiniciar
      </button>
      {onOpenCanvas && (
        <button role="menuitem" onClick={act(onOpenCanvas)}>
          <Crosshair size={14} /> Ver no quadro
        </button>
      )}
      <button
        role="menuitem"
        onClick={act(() => {
          const st = useStore.getState()
          st.set({ linkFrom: id })
          if (st.viewMode === 'chat') st.setViewMode('canvas')
        })}
      >
        <Link size={14} /> Criar link
      </button>
      <div className="menu-sep" role="separator" />
      <button role="menuitem" className="danger" onClick={act(() => void requestDelete(id))}>
        <Trash2 size={14} /> Excluir <kbd>Delete</kbd>
      </button>
    </div>
  )
}

export default memo(CardMenu)
