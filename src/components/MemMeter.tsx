import { useMem, fmtMB } from '../memBus'

// RAM livre do sistema + soma dos cards. Amarelo perto do limite, vermelho abaixo (agentes ociosos hibernam).
export default function MemMeter() {
  const m = useMem()
  if (!m || !m.totalMB) return null
  const cards = Object.values(m.cards).reduce((a, b) => a + b, 0)
  const usedPct = 100 - (m.availMB / m.totalMB) * 100
  const t = m.availMB < m.lowMB ? 'bad' : m.availMB < m.lowMB * 1.5 ? 'warn' : 'ok'
  const tip =
    `RAM livre: ${fmtMB(m.availMB)} de ${fmtMB(m.totalMB)}\nCards: ${fmtMB(cards)}` +
    (t === 'bad' ? '\nRAM apertada: agentes parados há 30 s+ hibernam para liberar memória' : '')
  return (
    <span className="ghost usage-pill mem-pill" title={tip}>
      <span className={`usage-dot ${t}`} />
      <span>RAM</span>
      <span className={`usage-bar ${t}`}><i style={{ width: `${Math.min(100, Math.max(0, usedPct))}%` }} /></span>
      <span className={`usage-pct ${t}`}>{fmtMB(m.availMB)} livre</span>
    </span>
  )
}
