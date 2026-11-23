import { useEffect, useState } from 'react'
import { fetchAisles, saveAisle, deleteAisle } from '../api.js'
import { AISLE_TYPES, aisleTypeOf, normalizeAisleCode, printAisleLabels } from '../aisles.js'

// Inventory → Aisles: the fixed list of store aisles and warehouse racks.
// Product Locations can only pick (or scan) one of these — nobody types a
// location freely. Each aisle defines its own sections/bays and shelf count.

const EMPTY = { location_type: 'STORE', code: '', name: '', sections: '', shelf_count: 0, sort_order: 0 }

export default function InventoryAisles({ session, canManage }) {
  const token = session?.token
  const [aisles, setAisles] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [form, setForm] = useState(null)
  const [saving, setSaving] = useState(false)
  const [picked, setPicked] = useState(() => new Set())
  const [showRetired, setShowRetired] = useState(false)

  useEffect(() => {
    let alive = true
    fetchAisles(token).then(res => {
      if (!alive) return
      setLoading(false)
      if (res.ok) setAisles(res.aisles || [])
      else setError(res.error || 'Could not load aisles')
    })
    return () => { alive = false }
  }, [token])

  function startAdd(type) {
    setError('')
    const sameType = aisles.filter(a => a.location_type === type)
    setForm({ ...EMPTY, location_type: type, sort_order: sameType.length ? Math.max(...sameType.map(a => a.sort_order)) + 1 : 1 })
  }

  function startEdit(a) {
    setError('')
    setForm({ id: a.id, location_type: a.location_type, code: a.code, name: a.name || '', sections: a.sections.join(', '), shelf_count: a.shelf_count, sort_order: a.sort_order })
  }

  async function submit(e) {
    e.preventDefault()
    if (saving) return
    if (!normalizeAisleCode(form.code)) { setError('Enter a code, e.g. A01'); return }
    setSaving(true)
    setError('')
    const res = await saveAisle(token, {
      ...form,
      code: normalizeAisleCode(form.code),
      sections: form.sections.split(',').map(s => s.trim()).filter(Boolean),
      shelf_count: Number(form.shelf_count) || 0,
      sort_order: Number(form.sort_order) || 0,
    })
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not save the aisle'); return }
    setAisles(res.aisles || [])
    setForm(null)
  }

  async function setActive(a, active) {
    setError('')
    const res = await saveAisle(token, { id: a.id, active })
    if (!res.ok) { setError(res.error || 'Could not update the aisle'); return }
    setAisles(res.aisles || [])
  }

  async function remove(a) {
    if (!window.confirm(`Delete ${a.code}? This cannot be undone.`)) return
    setError('')
    const res = await deleteAisle(token, a.id)
    if (!res.ok) { setError(res.error || 'Could not delete the aisle'); return }
    setAisles(res.aisles || [])
    setPicked(p => { const n = new Set(p); n.delete(a.id); return n })
  }

  function togglePick(id) {
    setPicked(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n })
  }

  const visible = aisles.filter(a => showRetired || a.active)
  const toPrint = aisles.filter(a => a.active && picked.has(a.id))

  function renderForm() {
    const t = aisleTypeOf(form.location_type)
    const set = (k, v) => setForm(f => ({ ...f, [k]: v }))
    return (
      <form className="inv-loc-form" onSubmit={submit}>
        <div className="inv-subtitle" style={{ marginBottom: 8 }}>{form.id ? `Edit ${form.code}` : `New ${t.one}`}</div>
        <div className="inv-loc-form-grid">
          <label className="inv-field">
            <span>Type</span>
            <select className="inv-input" value={form.location_type} onChange={e => set('location_type', e.target.value)}>
              {AISLE_TYPES.map(x => <option key={x.id} value={x.id}>{x.id === 'STORE' ? 'Store aisle' : 'Warehouse rack'}</option>)}
            </select>
          </label>
          <label className="inv-field">
            <span>Code (on the barcode)</span>
            <input className="inv-input inv-aisle-code-input" value={form.code} maxLength={30} placeholder={form.location_type === 'STORE' ? 'A01' : 'W-R1'} onChange={e => set('code', e.target.value.toUpperCase())} autoFocus />
          </label>
          <label className="inv-field inv-loc-notes">
            <span>Name (optional)</span>
            <input className="inv-input" value={form.name} maxLength={100} placeholder={form.location_type === 'STORE' ? 'Grocery aisle 1' : 'Frozen warehouse rack 1'} onChange={e => set('name', e.target.value)} />
          </label>
          <label className="inv-field inv-loc-notes">
            <span>{t.section}s (comma separated, optional)</span>
            <input className="inv-input" value={form.sections} placeholder={form.location_type === 'STORE' ? 'Left, Right, Endcap' : '1, 2, 3, 4'} onChange={e => set('sections', e.target.value)} />
          </label>
          <label className="inv-field">
            <span>{t.shelf}s</span>
            <input className="inv-input" type="number" min={0} max={30} value={form.shelf_count} onChange={e => set('shelf_count', e.target.value)} />
          </label>
          <label className="inv-field">
            <span>Sort order</span>
            <input className="inv-input" type="number" value={form.sort_order} onChange={e => set('sort_order', e.target.value)} />
          </label>
        </div>
        <div className="inv-loc-form-actions">
          <span className="inv-loc-check" style={{ cursor: 'default', color: 'var(--inv-muted)' }}>
            {Number(form.shelf_count) > 0 ? `Staff pick ${t.shelf.toLowerCase()} 1–${form.shelf_count}` : `No ${t.shelf.toLowerCase()} picker`}
          </span>
          <button type="button" className="inv-btn" onClick={() => { setForm(null); setError('') }} disabled={saving}>Cancel</button>
          <button type="submit" className="inv-btn primary" disabled={saving}>{saving ? 'Saving…' : form.id ? 'Save changes' : 'Add'}</button>
        </div>
      </form>
    )
  }

  return (
    <section className="inv-panel">
      <div className="inv-panel-head">
        <h3>
          Aisles
          <span style={{ fontSize: 11, fontWeight: 400, opacity: 0.65, marginLeft: 8 }}>
            product locations can only be picked or scanned from this list
          </span>
        </h3>
        <span className="inv-aisle-head-actions">
          <label className="inv-loc-check" style={{ marginRight: 0 }}>
            <input type="checkbox" checked={showRetired} onChange={e => setShowRetired(e.target.checked)} /> Show retired
          </label>
          <button type="button" className="inv-btn" disabled={!toPrint.length} onClick={() => printAisleLabels(toPrint)}>
            🖨 Print labels{toPrint.length ? ` (${toPrint.length})` : ''}
          </button>
        </span>
      </div>

      {error && <div className="inv-alert" style={{ background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}>⚠ {error}</div>}
      {loading && <div className="inv-empty">Loading aisles…</div>}

      {!loading && (
        <div className="inv-loc-columns">
          {AISLE_TYPES.map(t => {
            const list = visible.filter(a => a.location_type === t.id)
            const printable = list.filter(a => a.active)
            const allPicked = printable.length > 0 && printable.every(a => picked.has(a.id))
            return (
              <div className="inv-loc-column" key={t.id}>
                <div className="inv-vendor-subhead inv-aisle-subhead">
                  <span>{t.title} · {list.length}</span>
                  {printable.length > 0 && (
                    <label className="inv-loc-check" style={{ margin: 0 }}>
                      <input type="checkbox" checked={allPicked} onChange={() => setPicked(p => {
                        const n = new Set(p)
                        printable.forEach(a => allPicked ? n.delete(a.id) : n.add(a.id))
                        return n
                      })} /> Select all
                    </label>
                  )}
                </div>
                {!list.length && <div className="inv-empty">No {t.title.toLowerCase()} defined yet.</div>}
                {list.map(a => (
                  <div className={`inv-vendor-card inv-aisle-card${a.active ? '' : ' is-retired'}`} key={a.id}>
                    <div className="inv-vendor-card-head">
                      {a.active ? <input type="checkbox" title="Include in label print" checked={picked.has(a.id)} onChange={() => togglePick(a.id)} /> : <span className="inv-vendor-badge">Retired</span>}
                      <span className="inv-aisle-code">{a.code}</span>
                      <span className="inv-vendor-name">{a.name || ''}</span>
                      {canManage && (
                        <span className="inv-loc-actions">
                          <button type="button" className="inv-btn" onClick={() => startEdit(a)}>Edit</button>
                          {a.active
                            ? <button type="button" className="inv-btn" onClick={() => setActive(a, 0)}>Retire</button>
                            : <button type="button" className="inv-btn" onClick={() => setActive(a, 1)}>Restore</button>}
                          {!a.used_count && <button type="button" className="inv-btn" onClick={() => remove(a)}>Delete</button>}
                        </span>
                      )}
                    </div>
                    <div className="inv-loc-line muted">
                      {[
                        a.sections.length ? `${t.section}s: ${a.sections.join(', ')}` : `No ${t.section.toLowerCase()}s`,
                        a.shelf_count ? `${t.shelf}s 1–${a.shelf_count}` : `No ${t.shelf.toLowerCase()}s`,
                        `${a.used_count} product location${a.used_count === 1 ? '' : 's'}`,
                      ].join(' · ')}
                    </div>
                  </div>
                ))}
                {canManage && !form && (
                  <button type="button" className="inv-btn" onClick={() => startAdd(t.id)}>+ Add {t.one}</button>
                )}
              </div>
            )
          })}
        </div>
      )}
      {form && renderForm()}
    </section>
  )
}
