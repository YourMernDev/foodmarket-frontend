import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { fetchPricingReview, decidePricingReview } from '../api.js'
import { useConfirm } from './ConfirmModal.jsx'

// Inventory → Products → Pricing review: products on AUTO pricing whose
// "sold by weight vs fixed price" signals disagree. Each answer is saved as
// that product's override, so it never comes back. The suggestion shown is
// what AUTO already does today until someone decides.

const money = v => (v == null || v === '' ? '—' : `$${Number(v).toFixed(2)}`)

export default function PricingReview({ token, onClose, onChanged }) {
  const [items, setItems] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [dept, setDept] = useState('')
  const { confirm, confirmModal } = useConfirm()

  useEffect(() => {
    let alive = true
    fetchPricingReview(token).then(res => {
      if (!alive) return
      if (res.ok) setItems(res.items)
      else setError(res.error)
    })
    return () => { alive = false }
  }, [token])

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const departments = useMemo(() => [...new Set((items || []).map(i => i.department_name || 'No department'))].sort(), [items])
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (items || []).filter(i =>
      (!dept || (i.department_name || 'No department') === dept)
      && (!q || `${i.description} ${i.upc}`.toLowerCase().includes(q)))
  }, [items, query, dept])

  async function decide(list) {
    setBusy(true)
    setError('')
    const res = await decidePricingReview(token, list)
    setBusy(false)
    if (!res.ok) { setError(res.error || 'Could not save'); return }
    const done = new Set(list.map(d => d.id))
    setItems(prev => prev.filter(i => !done.has(i.id)))
    onChanged?.(list.length)
  }

  async function acceptShown() {
    const n = shown.length
    if (!n) return
    const ok = await confirm(`Accept the suggestion for all ${n} product${n === 1 ? '' : 's'} shown${dept || query ? ' (current filter)' : ''}?`, { confirmLabel: 'Accept all' })
    if (ok) decide(shown.map(i => ({ id: i.id, mode: Number(i.auto_weight_based) === 1 ? 'WEIGHT_PER_LB' : 'FIXED' })))
  }

  return createPortal(
    <div className="cm-backdrop" onClick={onClose}>
      <div className="inv-pr-modal" onClick={e => e.stopPropagation()} role="dialog" aria-label="Pricing review">
        <div className="inv-pr-head">
          <div>
            <h3>Pricing review</h3>
            <p>These products could be sold by weight or at a fixed price — the signals disagree. Pick one; it's saved for good. The highlighted button is what Auto does today.</p>
          </div>
          <button type="button" className="inv-drawer-close" onClick={onClose} aria-label="Close">✕</button>
        </div>

        {items === null && !error && <div className="inv-empty">Checking products…</div>}
        {error && <div className="inv-alert" style={{ margin: '0 0 10px' }}>⚠ {error}</div>}

        {items && (
          <>
            <div className="inv-pr-tools">
              <input className="inv-input" type="search" placeholder="Search name or UPC…" value={query} onChange={e => setQuery(e.target.value)} />
              <select className="inv-input" value={dept} onChange={e => setDept(e.target.value)}>
                <option value="">All departments ({items.length})</option>
                {departments.map(d => <option key={d} value={d}>{d}</option>)}
              </select>
              <button type="button" className="inv-btn" disabled={busy || !shown.length} onClick={acceptShown}>Accept suggestions ({shown.length})</button>
            </div>

            {items.length === 0 ? (
              <div className="inv-empty">All done — nothing left to review.</div>
            ) : (
              <div className="inv-pr-list">
                {shown.map(i => {
                  const weight = Number(i.auto_weight_based) === 1
                  return (
                    <div key={i.id} className="inv-pr-row">
                      <div className="inv-pr-info">
                        <strong>{i.description}</strong>
                        <small>{i.upc} · {i.department_name || 'No department'} · {money(i.normal_price)}</small>
                        <small className="inv-pr-why">{i.auto_weight_reason}</small>
                      </div>
                      <div className="inv-pr-actions">
                        <button type="button" className={`inv-btn${weight ? ' primary' : ''}`} disabled={busy} onClick={() => decide([{ id: i.id, mode: 'WEIGHT_PER_LB' }])}>By weight</button>
                        <button type="button" className={`inv-btn${!weight ? ' primary' : ''}`} disabled={busy} onClick={() => decide([{ id: i.id, mode: 'FIXED' }])}>Fixed price</button>
                      </div>
                    </div>
                  )
                })}
                {!shown.length && <div className="inv-empty">No products match this filter.</div>}
              </div>
            )}
          </>
        )}
      </div>
      {confirmModal}
    </div>,
    document.body
  )
}
