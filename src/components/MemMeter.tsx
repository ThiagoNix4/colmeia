import { MemoryStick } from './icons'
import { useMem, fmtMB } from '../memBus'

// RAM livre do sistema + soma dos cards. Amarelo perto do limite, vermelho abaixo (agentes ociosos hibernam).
export default function MemMeter() {
  const m = useMem()
  if (!m || !m.totalMB) {
    return (
      <span className="chip mem-chip chip-placeholder" title="Medindo memória…" aria-hidden="true">
        <MemoryStick size={15} />
        <span className="chip-bar"><i /></span>
        <span className="chip-val">—</span>
      </span>
    )
  }
  const cards = Object.values(m.cards).reduce((a, b) => a + b, 0)
  const usedPct = 100 - (m.availMB / m.totalMB) * 100
  const t = m.availMB < m.lowMB ? 'bad' : m.availMB < m.lowMB * 1.5 ? 'warn' : 'ok'
  const tip =
    `Memória livre: ${fmtMB(m.availMB)} de ${fmtMB(m.totalMB)}\nCartões: ${fmtMB(cards)}` +
    (t === 'bad' ? '\nMemória apertada: agentes parados há 30 s ou mais hibernam para liberar memória' : '')
  return (
    <span className="chip mem-chip" title={tip}>
      <MemoryStick size={15} />
      <span className={`chip-bar ${t}`}><i style={{ width: `${Math.min(100, Math.max(0, usedPct))}%` }} /></span>
      <span className={`chip-val ${t}`}>{fmtMB(m.availMB)}</span>
    </span>
  )
}
