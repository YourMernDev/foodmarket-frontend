// Marks a Daily Return cost that staff changed: higher or lower than it was.
export default function PriceFlag({ row }) {
  const now = Number(row.chosen_cost), before = Number(row.cost_before)
  if (!(now > 0)) return null
  const money = v => `$${Number(v).toFixed(2)}`
  if (!(before > 0) || before === now) return <small style={{ display: 'block', color: 'var(--text3)' }}>Set by hand</small>
  const up = now > before
  return (
    <small style={{ display: 'block', fontWeight: 700, color: up ? 'var(--danger)' : '#d97706', lineHeight: 1.3, whiteSpace: 'normal' }}>
      {up ? '▲ Higher' : '▼ Lower'}, was {money(before)}
    </small>
  )
}
