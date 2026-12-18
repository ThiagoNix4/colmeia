import { useEffect, useRef, useState } from 'react'
import type { ProviderKeyStatus, ProviderModel, ProviderStatus } from '../../electron/types'
import { INSTALL } from './providerInfo'
import { AlertTriangle, Check, KeyRound, Loader2, Plug, RefreshCw } from './icons'
import { ProviderIcon } from './ProviderIcon'
import { toast } from '../toast'
import { errorText } from '../errors'
import { askConfirm } from '../confirm'
import { useStore } from '../store'

interface TestRes {
  ok: boolean
  text: string
}

export default function ProvidersPanel() {
  const [open, setOpen] = useState(false)
  const [providers, setProviders] = useState<ProviderStatus[] | null>(null)
  const [checking, setChecking] = useState(false)
  const [tests, setTests] = useState<Record<string, TestRes>>({})
  const [testing, setTesting] = useState<string | null>(null)
  const [modelsFor, setModelsFor] = useState<string | null>(null)
  const [models, setModels] = useState<Record<string, ProviderModel[]>>({})
  const [loadingModels, setLoadingModels] = useState<string | null>(null)
  const [checked, setChecked] = useState<Record<string, Record<string, boolean>>>({})
  const [filter, setFilter] = useState('')
  const [msg, setMsg] = useState('')
  const [error, setError] = useState('')
  const [keys, setKeys] = useState<Record<string, ProviderKeyStatus>>({})
  const [keyInput, setKeyInput] = useState<Record<string, string>>({})
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [injectBusy, setInjectBusy] = useState<Record<string, boolean>>({})
  const [keyError, setKeyError] = useState<Record<string, string>>({})
  const root = useRef<HTMLDivElement>(null)

  // fecha no Esc e em clique fora
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // AC6: cache imediato no open, refresh em background
  useEffect(() => {
    if (!open) return
    let live = true
    window.canvas.providers
      .list()
      .then((r) => live && setProviders(r.providers))
      .catch((e) => live && toast.erro(`Não consegui carregar os provedores: ${errorText(e)}`))
    window.canvas.providers
      .refresh()
      .then((r) => live && setProviders(r.providers))
      .catch((e) => live && toast.erro(`Não consegui atualizar os provedores: ${errorText(e)}`))
    return () => {
      live = false
    }
  }, [open])

  // providers.changed → mantém a lista em dia (refresh/test de fora também)
  useEffect(() => window.canvas.providers.onChange((p) => setProviders(p)), [])

  // status da chave de API por provider (claude/codex)
  useEffect(() => {
    if (!open) return
    for (const id of ['claude', 'codex']) {
      window.canvas.providers.key
        .status(id)
        .then((st) => setKeys((k) => ({ ...k, [id]: st })))
        .catch((e) => toast.erro(`Não consegui verificar a chave de ${id}: ${errorText(e)}`))
    }
  }, [open])

  const refresh = async () => {
    setChecking(true)
    try {
      const r = await window.canvas.providers.refresh()
      setProviders(r.providers)
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally {
      setChecking(false)
    }
  }

  const test = async (id: string) => {
    setTesting(id)
    try {
      const p = await window.canvas.providers.test(id)
      if (p.status === 'ok') setTests((t) => ({ ...t, [id]: { ok: true, text: `ok · ${p.version || ''}` } }))
      else setTests((t) => ({ ...t, [id]: { ok: false, text: `erro${p.detail ? ' · ' + p.detail : ''}` } }))
    } catch (e) {
      setTests((t) => ({ ...t, [id]: { ok: false, text: String(e instanceof Error ? e.message : e) } }))
    } finally {
      setTesting(null)
    }
  }

  const toggleModels = async (id: string) => {
    if (modelsFor === id) {
      setModelsFor(null)
      return
    }
    setModelsFor(id)
    setMsg('')
    setFilter('')
    if (models[id]) return
    setLoadingModels(id)
    try {
      const r = await window.canvas.providers.models(id)
      setModels((m) => ({ ...m, [id]: r.models }))
      setChecked((c) => ({ ...c, [id]: Object.fromEntries(r.models.filter((x) => x.selected).map((x) => [x.id, true])) }))
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally {
      setLoadingModels(null)
    }
  }

  const apply = async (id: string) => {
    setMsg('')
    setError('')
    const ids = Object.keys(checked[id] ?? {}).filter((k) => checked[id][k])
    try {
      const r = await window.canvas.providers.setPresets(id, ids)
      let m = `${r.presets.length} agentes ativos, ${r.removed.length} removidos`
      if (r.skipped.length) m += `, ${r.skipped.length} ignorados`
      setMsg(m)
      setModels((mods) => ({ ...mods, [id]: (mods[id] ?? []).map((x) => ({ ...x, selected: ids.includes(x.id) })) }))
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    }
  }

  const saveKey = async (id: string) => {
    const wasInject = !!keys[id]?.inject
    setSavingKey(id)
    setKeyError((e) => ({ ...e, [id]: '' }))
    try {
      const r = await window.canvas.providers.key.set(id, keyInput[id] ?? '')
      if (wasInject) useStore.getState().markKeyStale(id, 'alterada')
      setKeyInput((m) => ({ ...m, [id]: '' }))
      setKeys((k) => (k[id] ? { ...k, [id]: { ...k[id], saved: r.saved, masked: r.masked } } : k))
      const st = await window.canvas.providers.key.status(id).catch(() => null)
      if (st) setKeys((k) => ({ ...k, [id]: st }))
    } catch (e) {
      setKeyError((m) => ({ ...m, [id]: String(e instanceof Error ? e.message : e) }))
    } finally {
      setSavingKey(null)
    }
  }

  const removeKey = async (id: string) => {
    const label = providers?.find((p) => p.id === id)?.label ?? id
    const ok = await askConfirm({
      title: 'Remover a chave de API?',
      body: `A chave salva de ${label} será removida deste computador.`,
      confirmLabel: 'Remover',
      danger: true
    })
    if (!ok) return
    const wasInject = !!keys[id]?.inject
    setKeyError((e) => ({ ...e, [id]: '' }))
    try {
      await window.canvas.providers.key.rm(id)
      if (wasInject) useStore.getState().markKeyStale(id, 'removida')
      setKeys((k) => (k[id] ? { ...k, [id]: { ...k[id], saved: false, masked: '', inject: false } } : k))
      const st = await window.canvas.providers.key.status(id).catch(() => null)
      if (st) setKeys((k) => ({ ...k, [id]: st }))
    } catch (e) {
      setKeyError((m) => ({ ...m, [id]: String(e instanceof Error ? e.message : e) }))
    }
  }

  const toggleInject = async (id: string, on: boolean) => {
    if (injectBusy[id]) return
    const prev = !!keys[id]?.inject
    if (prev === on) return
    setInjectBusy((b) => ({ ...b, [id]: true }))
    setKeyError((e) => ({ ...e, [id]: '' }))
    setKeys((k) => (k[id] ? { ...k, [id]: { ...k[id], inject: on } } : k))
    try {
      await window.canvas.providers.key.inject(id, on)
      if (prev && !on) useStore.getState().markKeyStale(id, 'desligada')
      if (!prev && on) useStore.getState().clearKeyStaleReason(id, 'desligada')
    } catch (e) {
      setKeys((k) => (k[id] ? { ...k, [id]: { ...k[id], inject: prev } } : k))
      setKeyError((m) => ({ ...m, [id]: String(e instanceof Error ? e.message : e) }))
    } finally {
      setInjectBusy((b) => {
        const next = { ...b }
        delete next[id]
        return next
      })
    }
  }

  const badge = (p: ProviderStatus) => {
    switch (p.status) {
      case 'ok':
        return <span className="pv-badge ok"><Check size={12} /> conectado</span>
      case 'missing':
        return <span className="pv-badge bad"><AlertTriangle size={12} /> não encontrado</span>
      case 'auth':
        return <span className="pv-badge warn"><KeyRound size={12} /> precisa login</span>
      case 'error':
        return <span className="pv-badge bad" title={p.detail}><AlertTriangle size={12} /> erro</span>
      default:
        return <span className="pv-badge muted">sem verificação</span>
    }
  }

  return (
    <div className="agents" ref={root}>
      <button className="icon-btn" onClick={() => setOpen((o) => !o)} title="Provedores" aria-label="Provedores" aria-haspopup="dialog" aria-expanded={open}>
        <Plug size={16} />
      </button>
      {open && (
        <div className="pop pv-pop">
          <div className="pv-head">
            <span>Provedores de IA</span>
            <button className="icon" onClick={() => void refresh()} disabled={checking} title="Verificar de novo" aria-label="Verificar de novo">
              <RefreshCw size={14} className={checking ? 'spin' : ''} />
            </button>
          </div>
          {!providers && <div className="agents-empty">Carregando…</div>}
          {providers?.map((p) => (
            <div key={p.id} className="pv-provider">
              <div className="pv-provider-row">
                <ProviderIcon id={p.id} size={20} />
                <span className="pv-label">{p.label}</span>
                {badge(p)}
                {p.version && <span className="pv-version">{p.version}</span>}
                <span className="spacer" />
                <button className="icon" onClick={() => void test(p.id)} disabled={testing === p.id} title="Testar" aria-label="Testar">
                  {testing === p.id ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                </button>
                <button className="ghost" onClick={() => void toggleModels(p.id)}>Modelos</button>
              </div>
              {p.path && (
                <div className="pv-path" title={p.path}>{p.path}</div>
              )}
              {p.status === 'missing' && <div className="pv-hint">{INSTALL[p.id]}</div>}
              {tests[p.id] && (
                <div className={tests[p.id].ok ? 'pv-test ok' : 'pv-test bad'}>{tests[p.id].text}</div>
              )}
              {modelsFor === p.id && (
                <div className="pv-models">
                  {loadingModels === p.id ? (
                    <div className="agents-empty">Carregando modelos…</div>
                  ) : (
                    <>
                      {p.id === 'opencode' && (
                        <input
                          className="pv-filter"
                          placeholder="filtrar modelos…"
                          value={filter}
                          onChange={(e) => setFilter(e.target.value)}
                        />
                      )}
                      {(models[p.id] ?? [])
                        .filter((m) => !filter || m.id.toLowerCase().includes(filter.toLowerCase()) || (m.name || '').toLowerCase().includes(filter.toLowerCase()))
                        .map((m) => (
                          <label key={m.id} className="pv-model">
                            <input
                              type="checkbox"
                              checked={!!checked[p.id]?.[m.id]}
                              onChange={(e) =>
                                setChecked((c) => ({ ...c, [p.id]: { ...c[p.id], [m.id]: e.target.checked } }))
                              }
                            />
                            <span className="pv-model-id">{m.name || m.id}</span>
                            <span className={`pv-tag ${m.free ? 'free' : 'paid'}`}>{m.free ? 'grátis' : 'pago'}</span>
                          </label>
                        ))}
                      {(models[p.id] ?? []).length === 0 && <div className="agents-empty">Sem modelos</div>}
                      <button className="primary" onClick={() => void apply(p.id)}>Aplicar</button>
                    </>
                  )}
                </div>
              )}
              {(p.id === 'claude' || p.id === 'codex') && (
                <div className="pv-key">
                  <div className="pv-key-title"><KeyRound size={12} /> Chave de API</div>
                  {!keys[p.id] && <div className="agents-empty">…</div>}
                  {keys[p.id] && !keys[p.id].available && (
                    <div className="pv-hint">cofre do sistema indisponível neste computador</div>
                  )}
                  {keys[p.id]?.available && !keys[p.id]?.saved && (
                    <div className="pv-key-row">
                      <input
                        className="pv-filter"
                        type="password"
                        autoComplete="off"
                        placeholder="cole a chave…"
                        value={keyInput[p.id] ?? ''}
                        onChange={(e) => setKeyInput((m) => ({ ...m, [p.id]: e.target.value }))}
                      />
                      <button
                        className="primary"
                        onClick={() => void saveKey(p.id)}
                        disabled={savingKey === p.id || !(keyInput[p.id] ?? '').trim()}
                      >
                        {savingKey === p.id ? 'validando…' : 'Validar e salvar'}
                      </button>
                    </div>
                  )}
                  {keys[p.id]?.saved && (
                    <>
                      <div className="pv-key-row">
                        <span className="pv-masked">{keys[p.id].masked}</span>
                        <button className="ghost" onClick={() => void removeKey(p.id)}>Remover</button>
                      </div>
                      <label className="pv-model pv-key-inject">
                        <input
                          type="checkbox"
                          checked={!!keys[p.id]?.inject}
                          disabled={!!injectBusy[p.id]}
                          onChange={(e) => void toggleInject(p.id, e.target.checked)}
                        />
                        <span>Usar esta chave nos cards novos (cobra pela API, não pela assinatura)</span>
                      </label>
                    </>
                  )}
                  {keyError[p.id] && <div className="agent-error">{keyError[p.id]}</div>}
                </div>
              )}
              {p.id === 'opencode' && (
                <div className="pv-hint">
                  use <code>opencode auth login</code> no terminal
                </div>
              )}
            </div>
          ))}
          {msg && <div className="pv-msg">{msg}</div>}
          {error && <div className="agent-error">{error}</div>}
        </div>
      )}
    </div>
  )
}
