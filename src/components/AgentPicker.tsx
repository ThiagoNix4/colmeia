import { useEffect, useRef, useState } from 'react'
import type { ProviderModel, ProviderStatus } from '../../electron/types'
import { INSTALL, LOGIN_HINT } from './providerInfo'

interface Props {
  onNewCard: (presetId: string) => void
  onBack: () => void
  onAdvanced: () => void
}

// tira o prefixo de erro do IPC (mesmo formato de AgentsMenu.persist)
const cleanErr = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')

const badge = (p: ProviderStatus) => {
  switch (p.status) {
    case 'ok':
      return <span className="ap-badge ok">conectado</span>
    case 'auth':
      return <span className="ap-badge warn">sem login</span>
    case 'missing':
      return <span className="ap-badge muted">não instalado</span>
    case 'error':
      return <span className="ap-badge bad">erro</span>
    default:
      return <span className="ap-badge muted">sem verificação</span>
  }
}

export default function AgentPicker({ onNewCard, onBack, onAdvanced }: Props) {
  const [providers, setProviders] = useState<ProviderStatus[] | null>(null)
  const [selected, setSelected] = useState('')
  const [models, setModels] = useState<Record<string, ProviderModel[]>>({})
  const [loading, setLoading] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [opening, setOpening] = useState<string | null>(null)
  const [error, setError] = useState('')
  const filterRef = useRef<HTMLInputElement>(null)

  const [loadErr, setLoadErr] = useState('')
  const [attempt, setAttempt] = useState(0)

  // cache imediato no open, refresh em background (como ProvidersPanel). O evento
  // providers.changed também preenche a lista: chega mesmo se a resposta da chamada atrasar.
  useEffect(() => {
    let live = true
    let got = false
    const pick = (list: ProviderStatus[]) => {
      const ok = list.find((p) => p.status === 'ok')
      return ok ? ok.id : list[0]?.id ?? ''
    }
    const apply = (list: ProviderStatus[]) => {
      if (!live || !Array.isArray(list)) return
      got = true
      setLoadErr('')
      setProviders(list)
      setSelected((cur) => (cur && list.some((p) => p.id === cur) ? cur : pick(list)))
    }
    const fail = (e: unknown) => {
      if (live && !got) setLoadErr(cleanErr(e))
    }
    setLoadErr('')
    const off = window.canvas.providers.onChange(apply)
    window.canvas.providers
      .list()
      .then((r) => apply(r.providers))
      .catch(fail)
    window.canvas.providers
      .refresh()
      .then((r) => apply(r.providers))
      .catch(fail)
    return () => {
      live = false
      off()
    }
  }, [attempt])

  // modelos do provider selecionado (cache por provider)
  useEffect(() => {
    if (!selected || models[selected]) return
    let live = true
    setLoading(selected)
    setError('')
    window.canvas.providers
      .models(selected)
      .then((r) => {
        if (!live) return
        setModels((m) => ({ ...m, [selected]: r.models }))
      })
      .catch((e) => {
        if (!live) return
        setError(cleanErr(e))
      })
      .finally(() => {
        if (live) setLoading(null)
      })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected])

  const current = providers?.find((p) => p.id === selected)
  const list = models[selected] ?? []
  const showFilter = list.length > 8
  const filtered = showFilter && filter ? list.filter((m) => m.id.toLowerCase().includes(filter.toLowerCase())) : list

  const selectProvider = (id: string) => {
    setSelected(id)
    setFilter('')
    setError('')
  }

  const choose = async (provider: string, model: string) => {
    setOpening(model)
    setError('')
    try {
      const r = await window.canvas.providers.addPreset(provider, model)
      onNewCard(r.preset)
    } catch (e) {
      setError(cleanErr(e))
      setOpening(null)
    }
  }

  return (
    <div className="ap-picker">
      <div className="ap-head">
        <span>Novo agente</span>
        <button className="ghost" onClick={onBack}>
          ← Voltar
        </button>
      </div>
      <div className="ap-body">
        <div className="ap-providers">
          {!providers && !loadErr && <div className="agents-empty">carregando…</div>}
          {!providers && loadErr && (
            <div className="agents-empty">
              Não consegui ler os provedores: {loadErr}
              <button className="ghost" onClick={() => setAttempt((n) => n + 1)}>
                tentar de novo
              </button>
            </div>
          )}
          {providers?.map((p) => (
            <button
              key={p.id}
              className={`ap-provider${selected === p.id ? ' on' : ''}`}
              onClick={() => selectProvider(p.id)}
            >
              <span className="ap-provider-label">{p.label}</span>
              {badge(p)}
            </button>
          ))}
        </div>
        <div className="ap-models">
          {selected && current?.status === 'missing' ? (
            <>
              <div className="ap-empty">Não instalado</div>
              <div className="ap-hint">{INSTALL[selected]}</div>
            </>
          ) : loading === selected ? (
            <div className="agents-empty">carregando…</div>
          ) : selected ? (
            <>
              {current?.status === 'auth' && (
                <div className="ap-hint">
                  faça login no terminal: <code>{LOGIN_HINT[selected]}</code>
                </div>
              )}
              {showFilter && (
                <input
                  ref={filterRef}
                  className="pv-filter"
                  placeholder="filtrar modelos…"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  autoFocus
                />
              )}
              <div className="ap-models-list">
                {filtered.map((m) => (
                  <button
                    key={m.id}
                    className="ap-model"
                    disabled={opening !== null}
                    onClick={() => void choose(selected, m.id)}
                  >
                    <span className="ap-model-id">{m.id}</span>
                    {opening === m.id ? (
                      <span className="ap-opening">abrindo…</span>
                    ) : (
                      <>
                        <span className={`pv-tag ${m.free ? 'free' : 'paid'}`}>{m.free ? 'grátis' : 'pago'}</span>
                        {m.selected && <span className="ap-saved">★ salvo</span>}
                      </>
                    )}
                  </button>
                ))}
                {filtered.length === 0 && <div className="agents-empty">Sem modelos</div>}
              </div>
            </>
          ) : null}
        </div>
      </div>
      {error && <div className="agent-error">{error}</div>}
      <div className="ap-footer">
        <button className="ghost" onClick={onAdvanced}>
          Avançado: comando personalizado
        </button>
      </div>
    </div>
  )
}
