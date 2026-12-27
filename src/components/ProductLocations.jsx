import { useEffect, useRef, useState } from 'react'
import { fetchProductLocations, saveProductLocation, deleteProductLocation, fetchAisles } from '../api.js'
import { aisleLabel, resolveAisleScan, sectionText } from '../aisles.js'
import { shelfCountFor, shelfLabel, shelfOptions } from '../aisleMap.js'
import BarcodeScanner from './BarcodeScanner.jsx'

// Where a product physically sits — any number of STORE and WAREHOUSE spots
// (e.g. regular aisle + endcap in the store, one rack in the warehouse).
// Stored in inventory_product_locations; never touches Markt POS data.
// Staff never type a location: they pick or scan one of the aisles defined in
// Inventory → Aisles, then that aisle's own section/shelf lists. Older rows
// saved as free text (no aisle_id) are shown as they were typed.

const TYPES = [
  { id: 'STORE', title: 'Store', addLabel: '+ Add store location', one: 'aisle', anOne: 'an aisle', fields: { aisle: 'Aisle', section: 'Section', shelf: 'Shelf', position: 'Position' } },
  { id: 'WAREHOUSE', title: 'Warehouse', addLabel: '+ Add warehouse location', one: 'rack', anOne: 'a rack', fields: { aisle: 'Rack / Aisle', section: 'Bay', shelf: 'Level', position: 'Bin' } },
]
const typeOf = id => TYPES.find(t => t.id === id) || TYPES[0]
const EMPTY = { aisle_id: '', section: '', shelf: '', notes: '', is_primary: false }

export function describeLocation(loc) {
  const f = typeOf(loc.location_type).fields
  return ['aisle', 'section', 'shelf', 'position']
    .filter(k => loc[k])
    .map(k => `${f[k]} ${loc[k]}`)
    .join(' · ')
}

const isLegacy = loc => !loc.aisle_id

function locationTitle(loc) {
  if (isLegacy(loc)) return loc.label || describeLocation(loc) || '—'
  const f = typeOf(loc.location_type).fields
  return [
    loc.aisle_name ? `${loc.aisle} — ${loc.aisle_name}` : `${f.aisle} ${loc.aisle}`,
    loc.section ? (sectionText(loc.section) !== loc.section ? sectionText(loc.section) : `${f.section} ${loc.section}`) : '',
    shelfLabel(loc, loc.section, loc.shelf),
  ].filter(Boolean).join(' · ')
}

export default function ProductLocations({ token, upc, canEdit, onCountsChange }) {
  const [locations, setLocations] = useState([])
  const [inherited, setInherited] = useState([])
  const [guide, setGuide] = useState([])
  const [aisles, setAisles] = useState(null) // null = not loaded yet
  const [aisleError, setAisleError] = useState('')
  const [aislesLoading, setAislesLoading] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [form, setForm] = useState(null) // { id?, location_type, aisle_id, section, shelf, notes, is_primary, legacy? }
  const [saving, setSaving] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanNote, setScanNote] = useState('')
  const aislesReq = useRef(null) // the latest aisle-list fetch, so a scan that lands before it finishes can wait for it

  function apply(list) {
    setLocations(list)
    onCountsChange?.(
      list.filter(l => l.location_type === 'STORE').length,
      list.filter(l => l.location_type === 'WAREHOUSE').length,
    )
  }

  useEffect(() => {
    setForm(null)
    setError('')
    setInherited([])
    setGuide([])
    if (!upc || !token) { setLocations([]); return }
    let alive = true
    setLoading(true)
    fetchProductLocations(token, upc).then(res => {
      if (!alive) return
      setLoading(false)
      if (res.ok) { setLocations(res.locations || []); setInherited(res.inherited || []); setGuide(res.guide || []) }
      else { setLocations([]); setError(res.error || 'Could not load locations') }
    })
    return () => { alive = false }
  }, [upc, token])

  // The aisle list only matters once someone starts adding/editing.
  // Re-fetched each time a form opens so aisles added meanwhile show up.
  function loadAisles() {
    setAislesLoading(true)
    aislesReq.current = fetchAisles(token).then(res => {
      setAislesLoading(false)
      if (res.ok) { setAisles(res.aisles || []); setAisleError(''); return res.aisles || [] }
      setAisleError(res.error || 'Could not load the aisle list')
      return null
    })
  }

  function startAdd(type) {
    setError(''); setScanNote('')
    loadAisles()
    setForm({ ...EMPTY, location_type: type, is_primary: !locations.some(l => l.location_type === type) })
    // Opens straight into the scanner (handheld on a computer, camera on a phone);
    // closing it leaves the aisle dropdown to pick from instead.
    setScanning(true)
  }

  function startEdit(loc) {
    setError(''); setScanNote('')
    loadAisles()
    setForm({
      id: loc.id, location_type: loc.location_type,
      aisle_id: loc.aisle_id ? String(loc.aisle_id) : '',
      section: isLegacy(loc) ? '' : loc.section || '', shelf: isLegacy(loc) ? '' : loc.shelf || '',
      notes: loc.notes || '', is_primary: Number(loc.is_primary) === 1,
      legacy: isLegacy(loc) ? (loc.label ? `${loc.label} · ` : '') + describeLocation(loc) : '',
    })
  }

  const typeAisles = form && aisles ? aisles.filter(a => a.location_type === form.location_type) : []
  // Active aisles are pickable; the row's own (possibly retired) aisle stays visible so editing doesn't blank it.
  const pickable = typeAisles.filter(a => Number(a.active) === 1 || String(a.id) === form?.aisle_id)
  const chosen = form && aisles ? aisles.find(a => String(a.id) === form.aisle_id) : null

  function chooseAisle(id) {
    setForm(f => ({ ...f, aisle_id: id, section: '', shelf: '' }))
  }

  async function handleScan(code) {
    setScanning(false)
    const list = (await aislesReq.current) || aisles || []
    const r = resolveAisleScan(list, code, form.location_type)
    if (r.error) { setScanNote(''); setError(r.error); return }
    setError('')
    setScanNote(`Scanned ${aisleLabel(r.aisle)}${r.section ? ` · ${sectionText(r.section)}` : ''}`)
    chooseAisle(String(r.aisle.id))
    if (r.section) setForm(f => ({ ...f, section: r.section }))
  }

  async function submit(e) {
    e.preventDefault()
    if (saving) return
    if (!form.aisle_id) { setError(`Pick or scan ${typeOf(form.location_type).anOne} first.`); return }
    setSaving(true)
    setError('')
    const payload = { aisle_id: Number(form.aisle_id), section: form.section, shelf: form.shelf, notes: form.notes, is_primary: form.is_primary }
    const res = await saveProductLocation(token, form.id ? { id: form.id, ...payload } : { ...payload, upc })
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not save location'); return }
    apply(res.locations || [])
    setForm(null)
    setScanNote('')
  }

  async function remove(loc) {
    if (!window.confirm(`Remove this ${typeOf(loc.location_type).title.toLowerCase()} location?`)) return
    setError('')
    const res = await deleteProductLocation(token, loc.id)
    if (!res.ok) { setError(res.error || 'Could not remove location'); return }
    apply(res.locations || [])
    if (form?.id === loc.id) setForm(null)
  }

  function renderForm() {
    const t = typeOf(form.location_type)
    const set = (k, v) => setForm(f => ({ ...f, [k]: v }))
    const noAisles = aisles !== null && !aislesLoading && !typeAisles.some(a => Number(a.active) === 1)
    return (
      <form className="inv-loc-form" onSubmit={submit}>
        <div className="inv-subtitle" style={{ marginBottom: 8 }}>{form.id ? 'Edit' : 'Add'} {t.title.toLowerCase()} location</div>
        {form.legacy && (
          <div className="inv-loc-line muted" style={{ marginBottom: 8 }}>
            Old typed location: <strong>{form.legacy}</strong> — saving replaces it with the {t.one} you pick.
          </div>
        )}
        {aisleError && <div className="inv-loc-line" style={{ color: 'var(--danger)', marginBottom: 8 }}>⚠ {aisleError}</div>}
        {noAisles && (
          <div className="inv-loc-line" style={{ color: 'var(--danger)', marginBottom: 8 }}>
            No {t.title.toLowerCase()} {t.one}s are defined yet — a manager adds them in Inventory → Aisles.
          </div>
        )}
        <div className="inv-loc-form-grid">
          <label className="inv-field inv-loc-notes">
            <span>{t.fields.aisle}</span>
            <span className="inv-loc-aisle-pick">
              <select className="inv-input" value={form.aisle_id} onChange={e => { setScanNote(''); chooseAisle(e.target.value) }} disabled={aisles === null || !pickable.length}>
                <option value="">{aisles === null && aislesLoading ? 'Loading…' : `— pick ${t.anOne} —`}</option>
                {pickable.map(a => (
                  <option key={a.id} value={String(a.id)}>{aisleLabel(a)}{Number(a.active) === 1 ? '' : ' (retired)'}</option>
                ))}
              </select>
              <button type="button" className="inv-btn" onClick={() => { setError(''); setScanning(true) }} disabled={!typeAisles.length}>📷 Scan</button>
            </span>
          </label>
          {chosen && chosen.sections.length > 0 && (
            <label className="inv-field">
              <span>{t.fields.section}</span>
              <select className="inv-input" value={form.section} onChange={e => set('section', e.target.value)}>
                <option value="">—</option>
                {chosen.sections.map(s => <option key={s} value={s}>{sectionText(s)}</option>)}
              </select>
            </label>
          )}
          {chosen && shelfCountFor(chosen, form.section) > 0 && (
            <label className="inv-field">
              <span>{t.fields.shelf}</span>
              <select className="inv-input" value={form.shelf} onChange={e => set('shelf', e.target.value)}>
                <option value="">—</option>
                {shelfOptions(chosen, form.section).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
          )}
          <label className="inv-field inv-loc-notes">
            <span>Notes (optional)</span>
            <input className="inv-input" value={form.notes} maxLength={255} onChange={e => set('notes', e.target.value)} />
          </label>
        </div>
        {scanNote && <div className="inv-loc-line" style={{ marginTop: 6, color: 'var(--inv-accent)' }}>✓ {scanNote}</div>}
        <div className="inv-loc-form-actions">
          <label className="inv-loc-check">
            <input type="checkbox" checked={form.is_primary} onChange={e => set('is_primary', e.target.checked)} />
            Main {t.title.toLowerCase()} location
          </label>
          <button type="button" className="inv-btn" onClick={() => { setForm(null); setError(''); setScanNote('') }} disabled={saving}>Cancel</button>
          <button type="submit" className="inv-btn primary" disabled={saving || !form.aisle_id}>{saving ? 'Saving…' : form.id ? 'Save changes' : 'Add location'}</button>
        </div>
        {scanning && <BarcodeScanner onScan={handleScan} onClose={() => setScanning(false)} allowUpload />}
      </form>
    )
  }

  return (
    <div className="inv-vendor-section">
      <div className="inv-subtitle">Product Locations</div>
      {guide.map(note => (
        <div className="inv-vendor-card" key={note.from}>
          <div className="inv-vendor-name">{note.from}</div>
          {note.todo && <div className="inv-loc-line">✅ {note.todo}</div>}
          {note.why && <div className="inv-loc-line muted">Why: {note.why}</div>}
        </div>
      ))}
      {loading && <div className="inv-empty">Loading locations…</div>}
      {!loading && (
        <div className="inv-loc-columns">
          {TYPES.map(t => {
            const list = locations.filter(l => l.location_type === t.id)
            return (
              <div className="inv-loc-column" key={t.id}>
                <div className="inv-vendor-subhead">{t.title} · {list.length}</div>
                {!list.length && !inherited.some(loc => loc.location_type === t.id) && <div className="inv-empty">No {t.title.toLowerCase()} location yet.</div>}
                {!list.length && inherited.filter(loc => loc.location_type === t.id).map(loc => (
                  <div className="inv-vendor-card" key={`in-${loc.id}`}>
                    <div className="inv-vendor-card-head">
                      <span className="inv-vendor-badge">From {loc.inherited}</span>
                      <span className="inv-vendor-name">{locationTitle(loc)}</span>
                    </div>
                    <div className="inv-loc-line muted">{loc.from} · change it in Inventory → Families</div>
                  </div>
                ))}
                {list.map(loc => (
                  <div className={`inv-vendor-card${Number(loc.is_primary) === 1 ? ' is-primary' : ''}`} key={loc.id}>
                    <div className="inv-vendor-card-head">
                      {Number(loc.is_primary) === 1 && <span className="inv-vendor-badge">★ Main</span>}
                      <span className="inv-vendor-name">{locationTitle(loc)}</span>
                      {canEdit && (
                        <span className="inv-loc-actions">
                          <button type="button" className="inv-btn" onClick={() => startEdit(loc)}>Edit</button>
                          <button type="button" className="inv-btn" onClick={() => remove(loc)}>Remove</button>
                        </span>
                      )}
                    </div>
                    {isLegacy(loc) && loc.label && describeLocation(loc) && <div className="inv-loc-line">{describeLocation(loc)}</div>}
                    {isLegacy(loc) && <div className="inv-loc-line muted">Typed before the aisle list — edit to link it to a defined {t.one}</div>}
                    {!isLegacy(loc) && loc.aisle_active !== undefined && Number(loc.aisle_active) === 0 && <div className="inv-loc-line muted">{t.fields.aisle} {loc.aisle} is retired</div>}
                    {loc.notes && <div className="inv-loc-line muted">{loc.notes}</div>}
                    {loc.updated_by && <div className="inv-loc-line muted">Updated by {loc.updated_by} · {loc.updated_at}</div>}
                  </div>
                ))}
                {canEdit && !form && (
                  <button type="button" className="inv-btn" onClick={() => startAdd(t.id)}>{t.addLabel}</button>
                )}
              </div>
            )
          })}
        </div>
      )}
      {form && renderForm()}
      {error && <div className="inv-alert" style={{ marginTop: 8, background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}>⚠ {error}</div>}
    </div>
  )
}
