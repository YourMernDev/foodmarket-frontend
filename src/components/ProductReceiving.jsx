import { useEffect, useState } from 'react'
import { fetchProductReceiving } from '../api.js'

// "Received from" — every received invoice line for this product (newest first),
// so you can see which invoice and vendor an item came in on. Read-only.
const money = v => (v == null || v === '' ? '—' : `$${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
const num = v => (v == null || v === '' ? '—' : Number(v))

export default function ProductReceiving({ token, productId }) {
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    setRows(null); setError('')
    if (!token || !productId) return
    let alive = true
    fetchProductReceiving(token, productId).then(res => {
      if (!alive) return
      if (res.ok) setRows(res.rows || []); else setError(res.error || 'Could not load receiving history')
    })
    return () => { alive = false }
  }, [token, productId])

  return (
    <div className="inv-vendor-section">
      <div className="inv-subtitle">Received from (invoices)</div>
      {error && <div className="inv-alert">⚠ {error}</div>}
      {!error && rows === null && <div className="inv-empty">Loading…</div>}
      {rows && !rows.length && <div className="inv-empty">Not received on any invoice yet.</div>}
      {rows && rows.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table className="inv-table" style={{ width: '100%' }}>
            <thead><tr><th>Received</th><th>Invoice #</th><th>Vendor</th><th>Cases</th><th>Units</th><th>Case cost</th></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={`${r.invoice_id}-${i}`}>
                  <td>{r.receiving_date || r.invoice_date || '—'}</td>
                  <td><strong>{r.invoice_number || '—'}</strong></td>
                  <td>{r.vendor_name || '—'}</td>
                  <td>{num(r.cases_received)}{Number(r.free_cases) ? ` +${Number(r.free_cases)} free` : ''}</td>
                  <td>{num(r.units_received)}</td>
                  <td>{money(r.case_cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
