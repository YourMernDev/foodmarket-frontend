import { useEffect, useState } from 'react'
import { updateInventoryProductShipping } from '../api.js'

// Shipping size for WooCommerce carrier rates — packed weight (lb) and box
// size (in). Stored on inventory_products (portal-owned); never touches Markt POS.

const FIELDS = [
  ['ship_weight_lb', 'Weight (lb)', '0.001'],
  ['ship_length_in', 'Length (in)', '0.01'],
  ['ship_width_in', 'Width (in)', '0.01'],
  ['ship_height_in', 'Height (in)', '0.01'],
]

const toForm = p => Object.fromEntries(FIELDS.map(([k]) => [k, p?.[k] == null ? '' : String(Number(p[k]))]))

export function describeShipping(p) {
  const n = v => (v == null || v === '' ? null : Number(v))
  const w = n(p.ship_weight_lb)
  const dims = [n(p.ship_length_in), n(p.ship_width_in), n(p.ship_height_in)]
  const parts = []
  if (w !== null) parts.push(`${w} lb`)
  if (dims.some(d => d !== null)) parts.push(`${dims.map(d => (d === null ? '?' : d)).join(' × ')} in`)
  return parts.join(' · ')
}

export default function ProductShipping({ token, product, canEdit, onSaved }) {
  const [form, setForm] = useState(() => toForm(product))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [savedMsg, setSavedMsg] = useState('')

  useEffect(() => {
    setForm(toForm(product))
    setError('')
    setSavedMsg('')
  }, [product?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = FIELDS.some(([k]) => form[k] !== toForm(product)[k])

  async function submit(e) {
    e.preventDefault()
    if (saving || !dirty) return
    for (const [k, label] of FIELDS) {
      const v = form[k].trim()
      if (v !== '' && (isNaN(Number(v)) || Number(v) < 0)) { setError(`${label} must be a positive number.`); return }
    }
    setSaving(true)
    setError('')
    const res = await updateInventoryProductShipping(token, product.id, form)
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not save shipping size'); return }
    const patch = {
      ship_weight_lb: res.ship_weight_lb, ship_length_in: res.ship_length_in,
      ship_width_in: res.ship_width_in, ship_height_in: res.ship_height_in,
      shipping_updated_by: res.shipping_updated_by, shipping_updated_at: res.shipping_updated_at,
    }
    setForm(toForm(patch))
    onSaved?.(patch)
    setSavedMsg('Saved.')
    setTimeout(() => setSavedMsg(''), 3000)
  }

  return (
    <div className="inv-vendor-section">
      <div className="inv-subtitle">Shipping Size</div>
      <form onSubmit={submit}>
        <div className="inv-loc-form-grid">
          {FIELDS.map(([k, label, step]) => (
            <label className="inv-field" key={k}>
              <span>{label}</span>
              {canEdit ? (
                <input className="inv-input" type="number" inputMode="decimal" min="0" step={step}
                  value={form[k]} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))} />
              ) : (
                <div>{form[k] || '—'}</div>
              )}
            </label>
          ))}
        </div>
        {canEdit && (
          <div className="inv-loc-form-actions">
            {savedMsg && <span style={{ fontSize: 13, opacity: 0.75 }}>{savedMsg}</span>}
            <button type="button" className="inv-btn" disabled={saving || !dirty} onClick={() => { setForm(toForm(product)); setError('') }}>Reset</button>
            <button type="submit" className="inv-btn primary" disabled={saving || !dirty}>{saving ? 'Saving…' : 'Save shipping size'}</button>
          </div>
        )}
      </form>
      {product?.shipping_updated_by && (
        <div className="inv-loc-line muted">Updated by {product.shipping_updated_by} · {product.shipping_updated_at}</div>
      )}
      <div className="inv-loc-line muted">Packed weight and box size as it would ship — used for WooCommerce carrier rates. Leave blank if unknown.</div>
      {error && <div className="inv-alert" style={{ marginTop: 8, background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}>⚠ {error}</div>}
    </div>
  )
}
