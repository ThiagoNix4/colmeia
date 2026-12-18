import { useCallback, useEffect, useRef, useState } from 'react'
import type { UsageProvider, UsageReport, UsageWindow } from '../../electron/types'
import { Check } from './icons'
import { ProviderIcon } from './ProviderIcon'
import { toast } from '../toast'
import { errorText } from '../errors'
import './UsageMeter.css'

const LS_KEY = 'colmeia.usage.provider'
const ALERT_KEY = 'colmeia.usage.alerts'
const readPick = () => {
  try { return localStorage.getItem(LS_KEY) } catch { return null }
}

const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
const fmtReset = (ms?: number) => {
  if (!ms) return ''
  const diff = ms - Date.now()
  if (diff <= 0) return ''
  if (diff > 24 * 3600e3) return `renova ${new Date(ms).toLocaleDateString('pt-BR', { weekday: 'short' })} ${fmtTime(ms)}`
  const m = Math.round(diff / 60000)
  const h = Math.floor(m / 60)
  return `renova às ${fmtTime(ms)} · em ${h > 0 ? `${h}h ` : ''}${m % 60}m`
}

// janela mais crítica (maior pct)
const critical = (p: UsageProvider): UsageWindow | undefined =>
  p.windows.reduce<UsageWindow | undefined>((a, w) => (w.pct != null && (!a || a.pct == null || w.pct > a.pct) ? w : a), undefined)

const tone = (status: UsageProvider['status'], pct: number | null | undefined) =>
  status === 'exhausted' || (pct ?? 0) >= 100
    ? 'bad'
    : status === 'warn' || (pct ?? 0) >= 70
      ? 'warn'
      : status === 'unknown' || pct == null
        ? 'off'
        : 'ok'

const Bar = ({ pct, t }: { pct: number | null | undefined; t: string }) => (
  <span className={`usage-bar ${t}`}><i style={{ width: `${Math.min(100, Math.max(0, pct ?? 0))}%` }} /></span>
)

/** Avisa uma vez por janela/reset ao cruzar 70% e 100% (ou quando o provedor marca esgotado). */
function checkUsageAlerts(rep: UsageReport) {
  if (rep.providers.some((p) => p.id === 'claude' || p.id === 'opencode')) {
    const hasAny = rep.providers.some((p) => p.status !== 'unknown' && p.windows.some((w) => w.pct != null))
    if (!hasAny) return
  }
  let saved: Record<string, number> = {}
  try {
    saved = JSON.parse(localStorage.getItem(ALERT_KEY) || '{}') as Record<string, number>
  } catch {
    saved = {}
  }
  let changed = false
  const today = new Date().toISOString().slice(0, 10)
  for (const p of rep.providers) {
    for (const w of p.windows) {
      if (w.pct == null && p.status !== 'exhausted') continue
      const pct = p.status === 'exhausted' ? 100 : Math.max(0, w.pct ?? 0)
      const bucket = w.resetsAt ? String(Math.floor(w.resetsAt / 60000)) : today
      const key = `${p.id}|${w.label}|${bucket}`
      const level = pct >= 100 || p.status === 'exhausted' ? 2 : pct >= 70 ? 1 : 0
      const prev = saved[key] ?? 0
      if (level > prev) {
        saved[key] = level
        changed = true
        if (level === 2) {
          toast.erro(
            `${p.label}: limite atingido (${Math.round(pct)}%).${w.resetsAt && fmtReset(w.resetsAt) ? ` ${fmtReset(w.resetsAt)}.` : ''}`
          )
        } else {
          toast.info(
            `${p.label}: ${Math.round(pct)}% do limite usado (${w.label}).${w.resetsAt && fmtReset(w.resetsAt) ? ` ${fmtReset(w.resetsAt)}.` : ''}`
          )
        }
      }
    }
  }
  if (changed) {
    const keys = Object.keys(saved)
    const keep = keys.slice(-60)
    const trimmed: Record<string, number> = {}
    for (const k of keep) trimmed[k] = saved[k]
    try {
      localStorage.setItem(ALERT_KEY, JSON.stringify(trimmed))
    } catch {
      /* sem localStorage: avisos valem nesta sessão */
    }
  }
}

export default function UsageMeter() {
  const [report, setReport] = useState<UsageReport | null>(null)
  const [open, setOpen] = useState(false)
  const [pick, setPick] = useState<string | null>(readPick)
  const [limit, setLimit] = useState('')
  const [saving, setSaving] = useState(false)
  const dirty = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const savedLimit = report?.opencodeDailyLimit ?? 0

  const refresh = useCallback(async () => {
    try {
      setReport(await window.canvas.usage.get())
    } catch (e) {
      toast.erro(`Não consegui ler o uso do agente: ${errorText(e)}`)
    }
  }, [])

  useEffect(() => {
    refresh()
    // push do main (fs.watch) — sem polling no renderer
    return window.canvas.usage.onChange((r) => {
      setReport(r)
    })
  }, [refresh])

  useEffect(() => {
    if (report) checkUsageAlerts(report)
  }, [report])

  // mostra sempre o valor salvo no campo (a menos que o usuário esteja digitando)
  useEffect(() => {
    if (!dirty.current) setLimit(savedLimit > 0 ? String(savedLimit) : '')
  }, [savedLimit, open])

  useEffect(() => {
    if (!open) return
    refresh()
    const onDown = (e: MouseEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, refresh])

  const providers = report?.providers ?? []
  const cur = providers.find((p) => p.id === pick) ?? providers[0]
  if (!cur) {
    return (
      <div className="usage" ref={root}>
        <button
          type="button"
          className="chip usage-chip chip-placeholder usage-retry"
          title="Uso do agente de IA (clique para tentar de novo)"
          aria-label="Uso do agente de IA (tentar de novo)"
          onClick={() => void refresh()}
        >
          <ProviderIcon id="shell" size={16} />
          <span className="chip-bar"><i /></span>
          <span className="chip-val off">…</span>
        </button>
      </div>
    )
  }
  const w = critical(cur)
  const t = tone(cur.status, w?.pct)
  const hasData = cur.status === 'exhausted' || w?.pct != null
  const pct = cur.status === 'exhausted' ? 100 : w?.pct ?? 0
  const text = cur.status === 'exhausted' ? 'esgotado' : w?.pct != null ? `${Math.round(w.pct)}%` : 'sem dados'

  const choose = (id: string) => {
    setPick(id)
    dirty.current = false
    try { localStorage.setItem(LS_KEY, id) } catch { /* ignora */ }
  }

  const saveLimit = async () => {
    if (saving) return
    const raw = limit.trim()
    const n = raw === '' ? 0 : parseInt(raw, 10)
    if (!Number.isFinite(n) || n < 0 || String(n) !== raw.replace(/^0+(?=\d)/, '')) {
      toast.erro('Digite um número inteiro de respostas por dia (ou deixe vazio para não ter limite).')
      return
    }
    setSaving(true)
    try {
      const r = await window.canvas.usage.setSettings({ opencodeDailyLimit: n > 0 ? n : undefined })
      setReport(r)
      dirty.current = false
      setLimit(n > 0 ? String(n) : '')
      toast.ok(n > 0 ? `Limite diário salvo: ${n} respostas por dia.` : 'Limite diário removido.')
    } catch (e) {
      toast.erro(`Não consegui salvar o limite diário: ${errorText(e)}`)
    } finally {
      setSaving(false)
    }
  }

  const curPct = cur.status === 'exhausted' ? 100 : w?.pct ?? 0
  const limitDirty = limit !== (savedLimit > 0 ? String(savedLimit) : '')

  return (
    <div className="usage" ref={root}>
      <button
        className="chip usage-chip"
        onClick={() => setOpen((o) => !o)}
        title="Uso do agente de IA"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <ProviderIcon id={cur.id} size={16} />
        {hasData ? (
          <>
            <span className={`chip-bar ${t}`}><i style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></span>
            <span className={`chip-val ${t}`}>{text}</span>
          </>
        ) : (
          <span className="chip-val off">{text}</span>
        )}
      </button>
      {open && (
        <div className="usage-pop" role="dialog" aria-label="Uso do agente de IA">
          <div className="usage-tabs">
            {providers.map((p) => (
              <button key={p.id} className={p.id === cur.id ? 'active' : ''} onClick={() => choose(p.id)}>
                {p.id === cur.id && <Check size={13} />}{p.label}
              </button>
            ))}
          </div>
          {cur.windows.length === 0 && <div className="usage-sub">Sem dados ainda.</div>}
          {cur.windows.map((x) => {
            const wt = tone(cur.status, x.pct)
            return (
              <div className="usage-win" key={x.label}>
                <div className="usage-win-head">
                  <span>{x.label}</span>
                  <span className={`usage-pct ${wt}`}>
                    {x.pct != null ? `${Math.round(x.pct)}%` : 'sem dados'}
                    {x.used != null ? ` · ${x.used}${x.limit ? `/${x.limit}` : ''}` : ''}
                  </span>
                </div>
                {x.pct != null && <Bar pct={x.pct} t={wt} />}
                {fmtReset(x.resetsAt) && <div className="usage-sub">{fmtReset(x.resetsAt)}</div>}
              </div>
            )
          })}
          {curPct >= 70 && (
            <div className={`usage-alert ${curPct >= 100 || cur.status === 'exhausted' ? 'bad' : 'warn'}`} role="status">
              {curPct >= 100 || cur.status === 'exhausted'
                ? 'Limite atingido (100%). O agente pode recusar novas mensagens até renovar.'
                : `Atenção: ${Math.round(curPct)}% do limite já foi usado. Perto de esgotar.`}
            </div>
          )}
          {cur.detail && <div className="usage-sub">{cur.detail}</div>}
          {cur.updatedAt && <div className="usage-sub">atualizado às {fmtTime(cur.updatedAt)}</div>}
          {cur.id === 'opencode' && (
            <div className="usage-limit">
              <label htmlFor="opencode-daily-limit">Limite diário de respostas</label>
              <div className="usage-limit-row">
                <input
                  id="opencode-daily-limit"
                  type="number"
                  min={0}
                  step={1}
                  placeholder="sem limite"
                  value={limit}
                  onChange={(e) => {
                    dirty.current = true
                    setLimit(e.target.value)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void saveLimit()
                    }
                  }}
                />
                <button type="button" className="primary" disabled={saving || !limitDirty} onClick={() => void saveLimit()}>
                  {saving ? 'Salvando…' : 'Salvar'}
                </button>
              </div>
              <div className="usage-sub">
                Valor salvo: {savedLimit > 0 ? `${savedLimit} respostas por dia` : 'sem limite'} (aperte Enter ou Salvar para gravar)
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
