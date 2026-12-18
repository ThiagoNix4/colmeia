import { memo, useEffect, useRef, useState } from 'react'
import { agentStatusOf, CARD_H, CARD_W, cleanCardTitle, uniqueTitle, useStore } from '../store'
import { hibernateCard, requestDelete, restartCard, wakeCard } from '../cardActions'
import { CLAUDE_MODELS, KIND_LABEL, cardKind } from './chatUtil'
import { loadProviderModels, modelSwitchUnavailableReason, type ModelOption } from './modelSwitch'
import { Check, Copy, CopyPlus, Crosshair, Eraser, Link, MessagesSquare, Moon, Pencil, RotateCw, Settings2, Sparkles, Sun, Trash2 } from './icons'
import { useMenuNav } from './menuNav'
import { askConfirm } from '../confirm'
import { toast } from '../toast'
import { errorText } from '../errors'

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
  const [models, setModels] = useState(false)
  const [providerModels, setProviderModels] = useState<ModelOption[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsError, setModelsError] = useState('')
  const [pos, setPos] = useState({ left: x, top: y })
  useMenuNav(ref, onClose)

  useEffect(() => {
    if (!models || isClaude || !showModelMenu) return
    let live = true
    setModelsLoading(true)
    setModelsError('')
    loadProviderModels(kind)
      .then((list) => {
        if (!live) return
        setProviderModels(list)
        setModelsLoading(false)
      })
      .catch(() => {
        if (!live) return
        setProviderModels([])
        setModelsLoading(false)
        setModelsError('falhou')
      })
    return () => {
      live = false
    }
  }, [models, isClaude, showModelMenu, kind])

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
  }, [x, y, models])

  if (!node || node.type !== 'terminal') return null
  const status = liveStatus
  const noHib = !!node.data.noHibernate
  const act = (fn: () => void) => () => {
    onClose()
    fn()
  }

  const duplicate = async () => {
    const st = useStore.getState()
    const n = st.nodes.find((x) => x.id === id)
    if (!n || n.type !== 'terminal') return
    try {
      const newId = await window.canvas.app.newId()
      const titles = useStore.getState().nodes.map((x) => x.data.title)
      const base = cleanCardTitle(n.data.title, id)
      const title = uniqueTitle(`${base} (cópia)`, titles)
      const w = n.width ?? n.measured?.width ?? CARD_W
      const h = n.height ?? n.measured?.height ?? CARD_H
      const nodes = useStore.getState().nodes
      const overlaps = (p: { x: number; y: number }) =>
        nodes.some((m) => {
          const mw = m.width ?? m.measured?.width ?? CARD_W
          const mh = m.height ?? m.measured?.height ?? CARD_H
          return p.x < m.position.x + mw + 24 && p.x + w + 24 > m.position.x && p.y < m.position.y + mh + 24 && p.y + h + 24 > m.position.y
        })
      let pos = { x: n.position.x + w + 24, y: n.position.y }
      for (let i = 0; overlaps(pos) && i < 20; i++) pos = { x: n.position.x + w + 24, y: pos.y + h + 24 }
      useStore.getState().addCard(
        {
          id: newId,
          preset: n.data.preset,
          title,
          cwd: n.data.cwd,
          ...(n.data.model ? { model: n.data.model } : {}),
          ...(n.data.noHibernate ? { noHibernate: true } : {})
        },
        pos,
        { width: w, height: h }
      )
      window.dispatchEvent(new CustomEvent('colmeia:reveal-node', { detail: { id: newId } }))
    } catch (err) {
      toast.erro(`Não consegui duplicar o agente: ${errorText(err)}`)
    }
  }

  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(id)
      toast.ok('ID copiado')
    } catch (err) {
      toast.erro(`Não consegui copiar o ID: ${errorText(err)}`)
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
      toast.erro(`Não consegui limpar a conversa: ${errorText(err)}`)
    }
  }

  const activeModel = node.data.model ?? preset?.model ?? (isClaude ? 'default' : '')
  const modelOptions = isClaude
    ? CLAUDE_MODELS
    : providerModels.length
      ? providerModels
      : activeModel
        ? [{ id: activeModel, name: activeModel }]
        : []
  const unavailable = isClaude ? '' : modelSwitchUnavailableReason(kind)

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
        <Copy size={14} /> Copiar ID
      </button>
      <div className="menu-sep" role="separator" />
      {showModelMenu && status !== 'exited' && (
        <>
          <button
            role="menuitem"
            onClick={() => setModels((m) => !m)}
            className={models ? 'open' : ''}
            aria-haspopup="menu"
            aria-expanded={models}
            title={!isClaude ? unavailable : undefined}
          >
            <Sparkles size={14} /> Trocar modelo
          </button>
          {models && (
            isClaude ? (
              <div className="menu-sub" role="group" aria-label="Modelos do Claude">
                {CLAUDE_MODELS.map((m) => (
                  <button
                    key={m.id}
                    role="menuitem"
                    onClick={act(() => {
                      void window.canvas.pty
                        .send([id], `/model ${m.id}`)
                        .then((sent) => {
                          if (!Array.isArray(sent) || !sent.includes(id)) {
                            toast.erro('Não consegui trocar o modelo: o agente não está disponível.')
                          }
                        })
                        .catch((err) => {
                          toast.erro(`Não consegui trocar o modelo: ${errorText(err)}`)
                        })
                    })}
                  >
                    <Check size={13} className={activeModel === m.id ? 'menu-ico-on' : 'menu-ico-off'} />
                    {m.name}
                  </button>
                ))}
              </div>
            ) : (
              <div className="menu-sub" role="group" aria-label={`Modelos de ${KIND_LABEL[kind]}`}>
                {modelsLoading && <span className="menu-note">Carregando modelos…</span>}
                {!modelsLoading && modelsError && <span className="menu-note">Não consegui carregar os modelos.</span>}
                {!modelsLoading && !modelsError && modelOptions.length === 0 && (
                  <span className="menu-note">Nenhum modelo listado pelo daemon.</span>
                )}
                {!modelsLoading &&
                  modelOptions.map((m) => (
                    <span key={m.id} className="menu-item-disabled" title={unavailable}>
                      <button role="menuitem" disabled title={unavailable}>
                        <Check size={13} className={activeModel === m.id ? 'menu-ico-on' : 'menu-ico-off'} />
                        {m.name}
                      </button>
                    </span>
                  ))}
                <span className="menu-note menu-note-warn">{unavailable}</span>
              </div>
            )
          )}
        </>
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
          <Crosshair size={14} /> Ver no canvas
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
