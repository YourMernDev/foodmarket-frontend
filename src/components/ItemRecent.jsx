import { useEffect, useState } from 'react'
import { fetchItemHistory } from '../api.js'

// One item's last 14 days, newest first: what changed (quantity, price, cost, pack),
// the invoices it came in on and what the portal sent to Markt POS.

const money = v => (v === null || v === undefined ? '—' : `$${Number(v).toFixed(2)}`)
const num = v => (v === null || v === undefined ? '—' : String(Math.round(Number(v) * 1000) / 1000))
const when = s => { const d = new Date(String(s).replace(' ', 'T')); return isNaN(d) ? s : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }
const FIELDS = [['qoh', 'Quantity', num], ['retail', 'Price', money], ['cost', 'Cost', money], ['pack', 'Pack', num]]

function describe(row, hideCost) {
  if (row.kind === 'change') {
    const parts = FIELDS
      .filter(([key]) => !(hideCost && key === 'cost'))
      .filter(([key]) => row[`${key}_old`] !== row[`${key}_new`])
      .map(([key, label, show]) => `${label} ${show(row[`${key}_old`])} → ${show(row[`${key}_new`])}`)
    return { title: parts.join(' · '), sub: row.note === 'sync' ? 'Markt POS sync' : 'Changed in the portal' }
  }
  const qty = row.qoh_old === null && row.qoh_new === null ? '' : `Quantity ${num(row.qoh_old)} → ${num(row.qoh_new)}`
  if (row.kind === 'received') return { title: `Received: ${row.note}`, sub: qty }
  return { title: qty || 'Markt POS', sub: row.note }
}

export default function ItemRecent({ token, upc, hideCost = false }) {
  const [state, setState] = useState(null) // null = loading

  useEffect(() => {
    let live = true
    setState(null)
    fetchItemHistory(token, upc).then(res => { if (live) setState(res) })
    return () => { live = false }
  }, [token, upc])

  if (!state) return <div className="irc-note">Loading history…</div>
  if (!state.ok) return <div className="irc-note">⚠ {state.error}</div>
  // A change to cost alone leaves nothing to show when cost is hidden.
  const rows = (state.recent || []).map(row => ({ row, ...describe(row, hideCost) })).filter(x => x.title)
  if (!rows.length) return <div className="irc-note">Nothing recorded in the last 14 days.</div>
  return (
    <ul className="irc-list">
      {rows.map(({ row, title, sub }, i) => (
        <li key={i}>
          <span className="irc-when">{when(row.at)}</span>
          <span><b>{title}</b>{(sub || row.who) && <small>{[sub, row.who].filter(Boolean).join(' · ')}</small>}</span>
        </li>
      ))}
    </ul>
  )
}
