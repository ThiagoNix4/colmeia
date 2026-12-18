import { useEffect, useMemo, useRef, useState } from 'react'
import type { ProviderModel, ProviderStatus } from '../../electron/types'
import { INSTALL, LOGIN_HINT } from './providerInfo'
import { ChevronLeft, Loader2, Search, Star, TerminalSquare } from './icons'
import { ProviderIcon } from './ProviderIcon'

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

// o selo "Grátis" já diz isso: tira o "Free"/"(free)" do fim do nome
const shortName = (m: ProviderModel) => {
  const name = m.name || m.id
  if (!m.free) return name
  return name.replace(/\s*[(-]?\s*free\s*\)?$/i, '') || name
}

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
  const list = models[selected] ?? []
  const filtered = useMemo(() => {
    const f = filter.trim().toLowerCase()
    if (!f) return list
    return list.filter(
      (m) =>
        (m.name || '').toLowerCase().includes(f) ||
        m.id.toLowerCase().includes(f) ||
        (m.groupLabel || '').toLowerCase().includes(f)
    )
  }, [list, filter])

  // mantém o destaque dentro da lista visível (volta ao primeiro quando troca provider/filtro)
  useEffect(() => {
    const ids = new Set(filtered.map((m) => m.id))
    setHighlight((h) => (h && ids.has(h) ? h : filtered[0]?.id ?? null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, filter, models])

  // rola a linha destacada para dentro da área visível
  useEffect(() => {
    if (!highlight) return
    const el = listRef.current?.querySelector(`[data-id="${highlight}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [highlight])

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
    if (!filtered.length) return
    const idx = highlight ? filtered.findIndex((m) => m.id === highlight) : -1
    const next = Math.min(filtered.length - 1, Math.max(0, idx + dir))
    setHighlight(filtered[next].id)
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

  // mostra o id como segunda linha só quando agrega (sempre p/ opencode, nunca p/ claude)
  const showId = (m: ProviderModel) => {
    if (selected.startsWith('claude')) return false
    if (selected.startsWith('opencode')) return true
    return (m.name || m.id) !== m.id
  }

  // agrupa as linhas por `group`, inserindo o cabeçalho de seção a cada mudança
  const rows: React.ReactNode[] = []
  let lastGroup = ''
  for (const m of filtered) {
    if (m.group !== lastGroup) {
      lastGroup = m.group
      rows.push(
        <div key={`g-${m.group}`} className="ap-group">
          {m.groupLabel || m.group}
        </div>
      )
    }
    rows.push(
      <button
        key={m.id}
        data-id={m.id}
        className={`ap-model${highlight === m.id ? ' on' : ''}`}
        disabled={opening !== null}
        title={opening !== null && opening !== m.id ? 'Espere o modelo atual abrir' : undefined}
        onClick={() => void choose(selected, m.id)}
        onMouseEnter={() => setHighlight(m.id)}
      >
        <span className="radio" />
        <span className="ap-model-body">
          <span className="ap-model-top">
            <span className="ap-model-name">{shortName(m)}</span>
            {m.hint && <span className="ap-model-hint">{m.hint}</span>}
          </span>
          {showId(m) && <span className="ap-model-id">{m.id}</span>}
        </span>
        {opening === m.id ? (
          <span className="ap-opening">
            <Loader2 size={13} className="spin" /> abrindo…
          </span>
        ) : (
          <>
            {m.free && <span className="ap-tag-free">Grátis</span>}
            {m.selected && <Star size={13} className="ap-star" />}
          </>
        )}
      </button>
    )
  }

  return (
    <div className="ap-picker">
      <div className="ap-head">
        <button className="icon" onClick={onBack} title="Voltar" aria-label="Voltar">
          <ChevronLeft size={16} />
        </button>
        <span>Novo agente</span>
      </div>
      <div className="ap-body">
        <div className="ap-rail">
          {!providers && !loadErr && <Loader2 size={16} className="spin ap-rail-loading" />}
          {!providers && loadErr && (
            <div className="ap-rail-error" title={loadErr}>
              <span className="ap-dot bad" />
            </div>
          )}
          {providers?.map((p) => (
            <button
              key={p.id}
              className={`ap-rail-btn${selected === p.id ? ' on' : ''}`}
              onClick={() => selectProvider(p.id)}
              title={`${p.label} · ${statusText(p.status)}`}
              aria-label={`${p.label} · ${statusText(p.status)}`}
            >
              <ProviderIcon id={p.id} size={20} />
              <span className={`ap-dot ${statusTone(p.status)}`} />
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
                      {rows}
                      {filtered.length === 0 && <div className="ap-loading">Nenhum modelo encontrado</div>}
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
