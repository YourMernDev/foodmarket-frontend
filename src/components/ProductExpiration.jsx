import { useEffect, useState } from 'react'
import { fetchProductExpiration, createExpirationRecord, updateExpirationRecord, setExpirationRecordClosed } from '../api.js'
import { StatusBadge, batchLeftText } from './InventoryExpiration.jsx'

// Expiration batches inside the Inventory → Products detail panel. Same data as
// Inventory 1 → Expiration (inventory_expiration_records), shown for just this
// product across all its vendors. Add a date, fix a date typed wrong (Edit — the
// old values go to history) and close a batch here; full history stays on the
// Expiration tab.

const DANGER = { background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }

function fmtDate(iso) {
  if (!iso) return '—'
  const [y, m, d] = iso.split('-')
  return `${m}/${d}/${y}`
}
const fmtQty = q => (q == null || q === '' ? '' : String(Number(q)))

// POS is the truth for quantity: a new batch starts from whatever on-hand the
// open batches don't already cover — undatedQty from the server, which counts
// what each batch has LEFT (blank when nothing is left over).
function suggestedQty(data, lots) {
  const onHand = Number(data?.posQoh)
  if (data?.posQoh == null || !(onHand > 0)) return ''
  const left = data.undatedQty != null ? Number(data.undatedQty) : onHand - lots.reduce((s, l) => s + Number(l.quantity || 0), 0)
  return left > 0 ? fmtQty(+left.toFixed(3)) : ''
}

const vendorKey = v => (v == null ? '' : String(v))

export default function ProductExpiration({ token, productId }) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  // { expiration_date, quantity, vendor, lot_number } for a new date;
  // { editId, expiration_date, quantity, lot_number, notes } when fixing a batch
  const [form, setForm] = useState(null)
  const [closing, setClosing] = useState(null) // lot id being closed
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  async function load(alive = { current: true }) {
    setLoading(true)
    const res = await fetchProductExpiration(token, productId)
    if (!alive.current) return
    setLoading(false)
    if (res.ok) { setData(res); setError('') } else { setData(null); setError(res.error || 'Could not load expiration dates') }
  }

  useEffect(() => {
    setForm(null); setClosing(null); setNote(''); setError('')
    if (!token || !productId) { setData(null); return }
    const alive = { current: true }
    load(alive)
    return () => { alive.current = false }
  }, [productId, token]) // eslint-disable-line react-hooks/exhaustive-deps

  const lots = data?.lots || []
  const vendors = data?.vendors || []
  const showVendor = vendors.length > 1 || lots.some(l => vendorKey(l.vendor_pos_id) !== vendorKey(vendors[0]?.vendor_pos_id))

  function startAdd() {
    setNote(''); setError(''); setClosing(null)
    setForm({ expiration_date: '', quantity: suggestedQty(data, lots), vendor: vendorKey(vendors[0]?.vendor_pos_id), lot_number: '' })
  }

  // Fix a batch that was typed wrong — same batch, corrected values.
  function startEdit(lot) {
    setNote(''); setError(''); setClosing(null)
    setForm({ editId: lot.id, expiration_date: lot.expiration_date || '', quantity: fmtQty(lot.quantity), lot_number: lot.lot_number || '', notes: lot.notes || '' })
  }

  async function save(e) {
    e.preventDefault()
    if (busy) return
    if (!form.expiration_date) { setError('Pick the expiration date first.'); return }
    setBusy(true); setError('')
    const res = form.editId
      ? await updateExpirationRecord(token, form.editId, {
        expiration_date: form.expiration_date, quantity: form.quantity, lot_number: form.lot_number, notes: form.notes,
      })
      : await createExpirationRecord(token, {
        product_id: productId, vendor_pos_id: form.vendor === '' ? null : Number(form.vendor),
        expiration_date: form.expiration_date, quantity: form.quantity, lot_number: form.lot_number, notes: '',
      })
    setBusy(false)
    if (!res.ok) { setError(res.error || 'Could not save the date'); return }
    setForm(null)
    setNote(form.editId
      ? (res.unchanged ? 'Nothing changed.' : `Fixed — now ${fmtDate(form.expiration_date)}. The old date is kept in history.`)
      : 'Expiration date added.')
    load()
  }

  async function close(lot, reason) {
    if (busy) return
    setBusy(true); setError('')
    const res = await setExpirationRecordClosed(token, lot.id, 'close', reason)
    setBusy(false)
    if (!res.ok) { setError(res.error || 'Could not close this batch'); return }
    setClosing(null); setNote(`Batch ${fmtDate(lot.expiration_date)} closed — ${reason.toLowerCase()}.`)
    load()
  }

  // Worst status first for the heading summary
  const worst = ['expired', 'near', 'good'].find(s => lots.some(l => l.status === s))

  function renderForm() {
    const editing = !!form.editId
    return (
      <form className="inv-loc-form" onSubmit={save}>
        <div className="inv-loc-form-grid">
          <label className="inv-field">
            <span>{editing ? 'Correct expiration date *' : 'Expiration date *'}</span>
            <input className="inv-input" type="date" required autoFocus value={form.expiration_date} onChange={e => setForm(f => ({ ...f, expiration_date: e.target.value }))} />
          </label>
          <label className="inv-field">
            <span>Quantity</span>
            <input className="inv-input" inputMode="decimal" value={form.quantity} placeholder="Optional" onChange={e => setForm(f => ({ ...f, quantity: e.target.value }))} />
          </label>
          {!editing && vendors.length > 1 && (
            <label className="inv-field">
              <span>Vendor</span>
              <select className="inv-input" value={form.vendor} onChange={e => setForm(f => ({ ...f, vendor: e.target.value }))}>
                {vendors.map(v => <option key={vendorKey(v.vendor_pos_id)} value={vendorKey(v.vendor_pos_id)}>{v.vendor_name || 'No Vendor'}{Number(v.is_pos_vendor) ? ' (POS)' : ''}</option>)}
              </select>
            </label>
          )}
          <label className="inv-field">
            <span>Lot number</span>
            <input className="inv-input" maxLength={100} value={form.lot_number} placeholder="Optional" onChange={e => setForm(f => ({ ...f, lot_number: e.target.value }))} />
          </label>
        </div>
        <div className="inv-loc-line muted" style={{ marginTop: 6 }}>
          {editing
            ? 'Fixes this batch. The old date stays in history (Inventory 1 → Expiration → View History).'
            : `${suggestedQty(data, lots) ? 'Quantity starts at the POS stock that has no date yet. ' : ''}Today's date and your name are saved automatically.`}
        </div>
        <div className="inv-loc-form-actions">
          <button type="button" className="inv-btn" disabled={busy} onClick={() => { setForm(null); setError('') }}>Cancel</button>
          <button type="submit" className="inv-btn primary" disabled={busy || !form.expiration_date}>{busy ? 'Saving…' : editing ? 'Save fix' : 'Add date'}</button>
        </div>
      </form>
    )
  }

  return (
    <div className="inv-vendor-section">
      <div className="inv-subtitle" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        Expiration
        {worst && <StatusBadge status={worst} />}
        {data?.canEdit && !form && (
          <button type="button" className="inv-btn" style={{ marginLeft: 'auto', padding: '4px 10px', fontSize: 12 }} onClick={startAdd}>+ Add date</button>
        )}
      </div>

      {loading && !data && <div className="inv-empty">Loading expiration dates…</div>}

      {data && !data.tracked && !lots.length && (
        <div className="inv-empty">Not tracked — {data.department ? `the ${data.department} department isn't` : "this product's department isn't"} on the Expiration list.</div>
      )}

      {data && data.tracked && !lots.length && !form && (
        <div className="inv-empty">No expiration date yet.{data.canEdit ? ' Press + Add date when you check the shelf.' : ''}</div>
      )}

      {lots.length > 0 && (
        <div className="inv-vendor-list">
          {lots.map(l => (
            <div className="inv-vendor-card" key={l.id}>
              <div className="inv-vendor-card-head">
                <StatusBadge status={l.status} />
                <span className="inv-vendor-name">{fmtDate(l.expiration_date)}</span>
                {batchLeftText(l) && <span style={{ opacity: 0.75 }}>· {batchLeftText(l)}</span>}
                {data.canEdit && closing !== l.id && form?.editId !== l.id && (
                  <span className="inv-loc-actions">
                    <button type="button" className="inv-btn" disabled={busy} onClick={() => startEdit(l)}>Edit</button>
                    <button type="button" className="inv-btn" disabled={busy} onClick={() => { setClosing(l.id); setForm(null); setNote('') }}>Close</button>
                  </span>
                )}
              </div>
              {(showVendor || l.lot_number || l.invoice_number) && (
                <div className="inv-loc-line">
                  {[showVendor && (l.vendor_name || 'No Vendor'), l.lot_number && `Lot ${l.lot_number}`, l.invoice_number && `Invoice ${l.invoice_number}`].filter(Boolean).join(' · ')}
                </div>
              )}
              {l.created_by && <div className="inv-loc-line muted">Added by {l.created_by}{l.updated_by && l.updated_by !== l.created_by ? ` · fixed by ${l.updated_by}` : ''}</div>}
              {form?.editId === l.id && renderForm()}
              {closing === l.id && (
                <div className="inv-loc-form-actions">
                  <span style={{ fontSize: 13 }}>Gone from the shelf?</span>
                  <button type="button" className="inv-btn primary" disabled={busy} onClick={() => close(l, 'Sold out')}>Sold out</button>
                  <button type="button" className="inv-btn" disabled={busy} onClick={() => close(l, 'Pulled from shelf')}>Pulled / thrown away</button>
                  <button type="button" className="inv-btn" disabled={busy} onClick={() => setClosing(null)}>Cancel</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {lots.length > 0 && Number(data?.undatedQty) > 0 && (
        <div className="inv-loc-line" style={{ marginTop: 6, color: '#d97706' }}>
          ⚠ {fmtQty(data.undatedQty)} of {fmtQty(data.posQoh)} on hand in POS have no expiration date yet{data.canEdit && !form ? ' — + Add date when you check the shelf.' : '.'}
        </div>
      )}

      {form && !form.editId && renderForm()}

      {data?.closedCount > 0 && (
        <small style={{ display: 'block', marginTop: 6, opacity: 0.65 }}>
          {data.closedCount} closed batch{data.closedCount === 1 ? '' : 'es'} — full history in Inventory 1 → Expiration.
        </small>
      )}
      {note && <div className="inv-loc-line" style={{ marginTop: 6, color: 'var(--inv-accent)' }}>✓ {note}</div>}
      {error && <div className="inv-alert" style={{ marginTop: 8, ...DANGER }}>⚠ {error}</div>}
    </div>
  )
}
