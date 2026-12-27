import { useState } from 'react'
import { saveProductMeasurements, skipProductMeasurements } from '../api.js'
import { PACKAGE_TYPES } from './ProductShipping.jsx'

// Measure one product: package type, packed weight (lb) and box L × W × H (in).
// Used on Inventory → Measurements and in Inventory Count's scan screen (staff-api
// product-measurements.php). "Done" needs weight + all three sizes, or just the weight when "Weight is enough".

const FIELDS = [
  ['ship_weight_lb', 'Weight', 'lb'],
  ['ship_length_in', 'Length', 'in'],
  ['ship_width_in', 'Width', 'in'],
  ['ship_height_in', 'Height', 'in'],
]
const val = v => (v === null || v === undefined || Number(v) <= 0 ? '' : String(Number(v)))

export default function MeasureForm({ token, productId, have = {}, skipReasons = [], from = '', onSaved, onSkipped, onCancel, cancelLabel = 'Cancel', autoFocus = true }) {
  const [form, setForm] = useState(() => ({
    ...Object.fromEntries(FIELDS.map(([k]) => [k, val(have[k])])),
    ship_package_type: have.ship_package_type || '',
    ship_weight_only: Number(have.ship_weight_only) === 1,
  }))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [skipping, setSkipping] = useState(false)

  const needed = form.ship_weight_only ? FIELDS.slice(0, 1) : FIELDS
  const missing = needed.filter(([k]) => !(Number(form[k]) > 0)).map(([, label]) => label.toLowerCase())
  const nothingTyped = FIELDS.every(([k]) => !(Number(form[k]) > 0))

  async function save(e) {
    e.preventDefault()
    if (busy) return
    for (const [k, label] of FIELDS) {
      const v = form[k].trim()
      if (v !== '' && (isNaN(Number(v)) || Number(v) < 0)) { setErr(`${label} must be a number.`); return }
    }
    if (nothingTyped) { setErr('Type the measurements first.'); return }
    setBusy(true); setErr('')
    const r = await saveProductMeasurements(token, productId, { ...form, from })
    setBusy(false)
    if (!r.ok) { setErr(r.error || 'Could not save'); return }
    onSaved?.(r)
  }
  async function skip(reason) {
    if (busy) return
    setBusy(true); setErr('')
    const r = await skipProductMeasurements(token, productId, reason)
    setBusy(false)
    if (!r.ok) { setErr(r.error || 'Could not skip'); return }
    onSkipped?.(reason)
  }

  return (
    <form className="pm-form" onSubmit={save}>
      <div className="pm-grid">
        {FIELDS.map(([k, label, unit], i) => (
          <label key={k} className="pm-field">
            <span>{label} <em>({unit})</em></span>
            <input type="number" inputMode="decimal" min="0" step="any" value={form[k]} autoFocus={autoFocus && i === 0}
              onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))} />
          </label>
        ))}
        <label className="pm-field pm-pkg">
          <span>Packed in <em>(optional)</em></span>
          <select value={form.ship_package_type} onChange={e => setForm(f => ({ ...f, ship_package_type: e.target.value }))}>
            <option value="">—</option>
            {PACKAGE_TYPES.map(([k, label, fragile]) => <option key={k} value={k}>{label}{fragile ? ' (fragile)' : ''}</option>)}
          </select>
        </label>
      </div>
      <label className="pm-weight-only">
        <input type="checkbox" checked={form.ship_weight_only} onChange={e => setForm(f => ({ ...f, ship_weight_only: e.target.checked }))} />
        <span><b>Weight is enough</b> — small item (jar, can, small pack), no sizes needed</span>
      </label>
      <div className="pm-hint">
        Weigh it as it is (packed), sizes of the item or its box in inches.
        {missing.length > 0 && missing.length < needed.length && <> Still missing: <b>{missing.join(', ')}</b> (you can save part and finish later).</>}
      </div>
      {err && <div className="pe-err">{err}</div>}
      {skipping ? (
        <div className="pm-actions">
          <span className="pm-skip-q">Doesn't need measurements because…</span>
          {skipReasons.map(r => <button key={r} type="button" className="inv-btn" disabled={busy} onClick={() => skip(r)}>{r}</button>)}
          <button type="button" className="inv-btn" disabled={busy} onClick={() => setSkipping(false)}>Back</button>
        </div>
      ) : (
        <div className="pm-actions">
          <button className="inv-btn primary" disabled={busy || nothingTyped}>{busy ? 'Saving…' : 'Save measurements'}</button>
          {onCancel && <button type="button" className="inv-btn" disabled={busy} onClick={onCancel}>{cancelLabel}</button>}
          {skipReasons.length > 0 && onSkipped && <button type="button" className="inv-btn pm-skip-btn" disabled={busy} onClick={() => setSkipping(true)}>Doesn't need it…</button>}
        </div>
      )}
    </form>
  )
}
