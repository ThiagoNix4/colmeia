import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { ProviderModel, ProviderStatus } from '../../electron/types'
import { INSTALL, LOGIN_HINT } from './providerInfo'
import { ChevronLeft, Loader2, Search, TerminalSquare } from './icons'
import { ProviderIcon } from './ProviderIcon'
import { ModelRow, buildModelLayout, providerShortName } from './modelUi'

interface Props {
  onNewCard: (presetId: string) => void
  onBack: () => void
  onAdvanced: () => void
}

// tira o prefixo de erro do IPC (mesmo formato de AgentsMenu.persist)
const cleanErr = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')

const statusText = (status: ProviderStatus['status']) => {
  switch (status) {
    case 'ok':
      return 'conectado'
    case 'auth':
      return 'sem login'
    case 'missing':
      return 'não instalado'
    case 'error':
      return 'erro'
    default:
      return 'sem verificação'
  }
}

const statusTone = (status: ProviderStatus['status']) => {
  switch (status) {
    case 'ok':
      return 'ok'
    case 'auth':
      return 'warn'
    case 'missing':
      return 'muted'
    case 'error':
      return 'bad'
    default:
      return 'muted'
  }
}

// lista vazia estável (evita recriar array em cada render)
const EMPTY_MODELS: ProviderModel[] = []

export default function AgentPicker({ onNewCard, onBack, onAdvanced }: Props) {
  const [providers, setProviders] = useState<ProviderStatus[] | null>(null)
  const [selected, setSelected] = useState('')
  const [models, setModels] = useState<Record<string, ProviderModel[]>>({})
  const [loading, setLoading] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [opening, setOpening] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [highlight, setHighlight] = useState<string | null>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // contador de requisição: resposta velha (list/refresh) não sobrescreve uma lista mais nova
  const reqSeq = useRef(0)
  const appliedSeq = useRef(0)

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
    const apply = (list: ProviderStatus[], seq: number) => {
      if (!live || !Array.isArray(list)) return
      if (seq < appliedSeq.current) return
      appliedSeq.current = seq
      got = true
      setLoadErr('')
      setProviders(list)
      setSelected((cur) => (cur && list.some((p) => p.id === cur) ? cur : pick(list)))
    }
    const fail = (e: unknown) => {
      if (live && !got) setLoadErr(cleanErr(e))
    }
    setLoadErr('')
    const off = window.canvas.providers.onChange((list) => apply(list, ++reqSeq.current))
    const seqList = ++reqSeq.current
    window.canvas.providers
      .list()
      .then((r) => apply(r.providers, seqList))
      .catch(fail)
    const seqRefresh = ++reqSeq.current
    window.canvas.providers
      .refresh()
      .then((r) => apply(r.providers, seqRefresh))
      .catch(fail)
    return () => {
      live = false
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  const list = models[selected] ?? EMPTY_MODELS
  const layout = useMemo(() => buildModelLayout(list, selected, filter), [list, selected, filter])

  // mantém o destaque dentro da lista visível (volta ao primeiro quando troca provider/filtro)
  useEffect(() => {
    const ids = new Set(layout.nav.map((m) => m.id))
    setHighlight((h) => (h && ids.has(h) ? h : layout.nav[0]?.id ?? null))
  }, [layout])

  // rola a linha destacada para dentro da área visível
  useEffect(() => {
    if (!highlight) return
    const el = listRef.current?.querySelector(`[data-id="${highlight}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [highlight, layout])

  const selectProvider = (id: string) => {
    setSelected(id)
    setFilter('')
    setError('')
  }

  const choose = async (provider: string, model: string) => {
    if (opening !== null) return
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

  const move = (dir: number) => {
    const nav = layout.nav
    if (!nav.length) return
    const idx = highlight ? nav.findIndex((m) => m.id === highlight) : -1
    const next = Math.min(nav.length - 1, Math.max(0, idx + dir))
    setHighlight(nav[next].id)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      move(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      move(-1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (highlight && opening === null) void choose(selected, highlight)
    }
  }

  const rowProps = (m: ProviderModel) => ({
    model: m,
    dataId: m.id,
    active: highlight === m.id,
    opening: opening === m.id,
    disabled: opening !== null,
    title: opening !== null && opening !== m.id ? 'Espere o modelo atual abrir' : `${m.name || m.id}\n${m.id}`,
    onClick: () => void choose(selected, m.id),
    onMouseEnter: () => setHighlight(m.id)
  })

  return (
    <div className="ap-picker">
      <div className="ap-head">
        <button className="icon" onClick={onBack} title="Voltar" aria-label="Voltar">
          <ChevronLeft size={16} />
        </button>
        <span>Novo agente</span>
      </div>
      <div className="ap-body">
        <div className="ap-rail" role="tablist" aria-label="Provedores">
          {!providers && !loadErr && <Loader2 size={16} className="spin ap-rail-loading" />}
          {!providers && loadErr && (
            <div className="ap-rail-error" title={loadErr}>
              <span className="ap-dot bad" />
            </div>
          )}
          {providers?.map((p) => (
            <button
              key={p.id}
              role="tab"
              aria-selected={selected === p.id}
              className={`ap-rail-btn${selected === p.id ? ' on' : ''}`}
              onClick={() => selectProvider(p.id)}
              title={`${p.label} · ${statusText(p.status)}`}
              aria-label={`${p.label} · ${statusText(p.status)}`}
            >
              <span className="ap-rail-icon">
                <ProviderIcon id={p.id} size={22} />
                <span className={`ap-dot ${statusTone(p.status)}`} />
              </span>
              <span className="ap-rail-label">{providerShortName(p.id, p.label)}</span>
            </button>
          ))}
        </div>
        <div className="ap-main">
          {!providers && !loadErr && <div className="ap-loading">Carregando…</div>}
          {!providers && loadErr && (
            <div className="ap-loading">
              Não consegui ler os provedores: {loadErr}
              <button className="ghost" onClick={() => setAttempt((n) => n + 1)}>
                Tentar de novo
              </button>
            </div>
          )}
          {providers && selected && current && (
            <>
              <div className="ap-provider-head">
                <span className="ap-provider-title">{current.label}</span>
                {current.version && <span className="ap-provider-version">{current.version}</span>}
                {current.status !== 'ok' && <span className={`ap-status ${statusTone(current.status)}`}>{statusText(current.status)}</span>}
              </div>
              {current.status === 'missing' ? (
                <div className="ap-hint">{INSTALL[selected]}</div>
              ) : (
                <>
                  {current.status === 'auth' && (
                    <div className="ap-hint">
                      Faça login no terminal: <code>{LOGIN_HINT[selected]}</code>
                    </div>
                  )}
                  <div className="ap-search">
                    <Search size={14} />
                    <input
                      ref={filterRef}
                      placeholder="Pesquisar modelos"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                      onKeyDown={onKeyDown}
                      autoFocus
                    />
                  </div>
                  {loading === selected ? (
                    <div className="ap-models-list">
                      {Array.from({ length: 6 }).map((_, i) => (
                        <div key={i} className="ap-skeleton" />
                      ))}
                    </div>
                  ) : (
                    <div className="ap-models-list" ref={listRef}>
                      {layout.recommended.length > 0 && (
                        <>
                          <div className="ap-group ap-group-rec">
                            <span className="ap-group-title">Recomendados</span>
                            <span className="ap-group-line" />
                          </div>
                          {layout.recommended.map(({ model: m, reason }) => (
                            <ModelRow
                              key={`rec-${m.id}`}
                              {...rowProps(m)}
                              description={reason}
                              showFree={false}
                              className="ap-rec"
                            />
                          ))}
                        </>
                      )}
                      {layout.groups.map((g) => (
                        <Fragment key={`g-${g.key}`}>
                          <div className="ap-group">
                            <span className="ap-group-title">
                              {g.label}
                              {g.allFree ? ' · grátis' : ''}
                            </span>
                            <span className="ap-group-count">
                              {g.models.length} {g.models.length === 1 ? 'modelo' : 'modelos'}
                            </span>
                            <span className="ap-group-line" />
                          </div>
                          {g.models.map((m) => (
                            <ModelRow key={m.id} {...rowProps(m)} showFree={!g.allFree} />
                          ))}
                        </Fragment>
                      ))}
                      {layout.nav.length === 0 && <div className="ap-loading">Nenhum modelo encontrado</div>}
                    </div>
                  )}
                </>
              )}
            </>
          )}
          {providers && !selected && <div className="ap-loading">Escolha um provedor</div>}
          {error && <div className="agent-error">{error}</div>}
        </div>
      </div>
      <div className="ap-footer">
        <button className="link" onClick={onAdvanced}>
          <TerminalSquare size={14} /> Comando personalizado
        </button>
      </div>
    </div>
  )
}
