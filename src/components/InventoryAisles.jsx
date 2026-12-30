import { useEffect, useMemo, useState } from 'react'
import { fetchAisles, saveAisle, deleteAisle, fetchStoreMap } from '../api.js'
import { AISLE_TYPES, aisleTypeOf, normalizeAisleCode, printAisleLabels, printSectionStrips } from '../aisles.js'
import { sanitizeFullMapDocument } from '../storeLocations.js'
import LocationLabelPrint from './LocationLabelPrint.jsx'
import { mapFixtureOptions, walkwayBetween, suggestWalkways, sideSections, isAreaCode, areaGeometry, suggestAreas, numberSections, aisleLinkWarnings } from '../aisleMap.js'

// Inventory → Aisles: the fixed list of store aisles and warehouse racks.
// Product Locations can only pick (or scan) one of these — nobody types a
// location freely. Each aisle defines its own sections/bays and shelf count.

const EMPTY = { location_type: 'STORE', code: '', name: '', sections: '', shelf_count: 0, sort_order: 0, map_a: '', map_b: '', per_side: 10 }

export default function InventoryAisles({ session, canManage }) {
  const token = session?.token
  const [aisles, setAisles] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [form, setForm] = useState(null)
  const [saving, setSaving] = useState(false)
  const [picked, setPicked] = useState(() => new Set())
  const [showRetired, setShowRetired] = useState(false)
  const [storeMap, setStoreMap] = useState(null) // the Store Map layout, to link aisles to its shelves
  const [labelFor, setLabelFor] = useState(null) // aisles being printed on the Zebra label printer

  useEffect(() => {
    let alive = true
    fetchAisles(token).then(res => {
      if (!alive) return
      setLoading(false)
      if (res.ok) setAisles(res.aisles || [])
      else setError(res.error || 'Could not load aisles')
    })
    fetchStoreMap(token).then(r => { if (alive && r.ok && r.map) setStoreMap(sanitizeFullMapDocument(r.map)) })
    return () => { alive = false }
  }, [token])
  const fixtures = useMemo(() => (storeMap ? mapFixtureOptions(storeMap) : []), [storeMap])
  const linkWarnings = useMemo(() => aisleLinkWarnings(storeMap, aisles), [storeMap, aisles])
  const fixtureName = id => fixtures.find(x => x.id === id)?.name || id

  function startAdd(type) {
    setError('')
    const sameType = aisles.filter(a => a.location_type === type)
    setForm({ ...EMPTY, location_type: type, sort_order: sameType.length ? Math.max(...sameType.map(a => a.sort_order)) + 1 : 1 })
  }

  function startEdit(a) {
    setError('')
    const perSide = isAreaCode(a.code) ? (a.sections.length || 1) : (a.sections.filter(x => /^L\d+$/i.test(x)).length || 10)
    setForm({ id: a.id, location_type: a.location_type, code: a.code, name: a.name || '', sections: a.sections.join(', '), shelf_count: a.shelf_count, sort_order: a.sort_order, map_a: a.map_left || '', map_b: a.map_right || '', per_side: perSide })
  }

  async function submit(e) {
    e.preventDefault()
    if (saving) return
    if (!normalizeAisleCode(form.code)) { setError('Enter a code, e.g. A01'); return }
    setSaving(true)
    setError('')
    // Left / Right are worked out from the map: walking in from the end nearest the registers.
    const area = isAreaCode(form.code)
    const walk = !area && form.location_type === 'STORE' && storeMap && (form.map_a || form.map_b) ? walkwayBetween(storeMap, form.map_a || null, form.map_b || null) : null
    const { map_a, map_b, per_side, ...rest } = form // eslint-disable-line no-unused-vars
    const res = await saveAisle(token, {
      ...rest,
      // A lettered area keeps the fixtures as picked; a walkway stores them as Left / Right.
      map_left: form.location_type !== 'STORE' ? '' : area ? form.map_a || form.map_b || '' : walk ? walk.leftId || '' : '',
      map_right: form.location_type !== 'STORE' ? '' : area ? (form.map_a && form.map_b ? form.map_b : '') : walk ? walk.rightId || '' : '',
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

  // Creates what the map suggests and isn't set up yet: numbered walkways (aisles) and lettered areas
  // (wall runs, freezers, counters), each after a confirm list. Anything can be edited or deleted afterwards.
  async function suggestFromMap() {
    if (!storeMap) return
    const store = aisles.filter(a => a.location_type === 'STORE')
    const linked = new Set(store.map(a => [a.map_left, a.map_right].filter(Boolean).sort().join('|')))
    const fresh = suggestWalkways(storeMap).filter(w => !linked.has([w.leftId, w.rightId].filter(Boolean).sort().join('|')))
    const areas = suggestAreas(storeMap, store, fresh)
    if (!fresh.length && !areas.length) { setError('Everything the map suggests is already set up.'); return }
    let next = Math.max(0, ...store.map(a => Number(a.code)).filter(Number.isFinite)) + 1
    const plan = fresh.map(w => ({ w, code: String(next++) }))
    const lines = [
      ...(plan.length ? ['AISLES (walkways):', ...plan.map(p => `  Aisle ${p.code}: Left = ${fixtureName(p.w.leftId)}, Right = ${fixtureName(p.w.rightId)} (${p.w.sections} sections a side)`)] : []),
      ...(areas.length ? ['', 'AREAS (wall runs, freezers, counters):', ...areas.map(a => `  ${a.code} = ${a.name} (${a.sections} section${a.sections === 1 ? '' : 's'})`)] : []),
    ]
    if (!window.confirm(`Add these from the store map?\n\n${lines.join('\n')}\n\nSection 1 is the end nearest the registers. You can rename, change or delete any of them afterwards.`)) return
    setSaving(true); setError('')
    let latest = null
    // Each new aisle takes the next free pair of side letters.
    const usedSections = aisles.filter(a => a.active).flatMap(a => a.sections || [])
    const nextSides = count => { const sides = sideSections(count, usedSections); usedSections.push(...sides); return sides }
    const jobs = [
      ...plan.map(p => ({ label: `aisle ${p.code}`, body: { location_type: 'STORE', code: p.code, name: `Aisle ${p.code}`, sections: nextSides(p.w.sections), shelf_count: 5, sort_order: Number(p.code), map_left: p.w.leftId || '', map_right: p.w.rightId || '' } })),
      ...areas.map((a, i) => ({ label: `area ${a.code}`, body: { location_type: 'STORE', code: a.code, name: a.name, sections: numberSections(a.sections), shelf_count: 5, sort_order: 100 + i, map_left: a.ids[0] || '', map_right: a.ids[1] || '' } })),
    ]
    for (const j of jobs) {
      const res = await saveAisle(token, j.body)
      if (!res.ok) { setError(res.error || `Could not add ${j.label}`); break }
      latest = res.aisles
    }
    setSaving(false)
    if (latest) setAisles(latest)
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
            <input className="inv-input inv-aisle-code-input" value={form.code} maxLength={30} placeholder={form.location_type === 'STORE' ? '4 (aisle) or D (area)' : 'W-R1'} onChange={e => set('code', e.target.value.toUpperCase())} autoFocus />
          </label>
          <label className="inv-field inv-loc-notes">
            <span>Name (optional)</span>
            <input className="inv-input" value={form.name} maxLength={100} placeholder={form.location_type === 'STORE' ? 'Grocery aisle 1' : 'Frozen warehouse rack 1'} onChange={e => set('name', e.target.value)} />
          </label>
          {form.location_type === 'STORE' && fixtures.length > 0 && (() => {
            const area = isAreaCode(form.code)
            const walk = !area && storeMap && (form.map_a || form.map_b) ? walkwayBetween(storeMap, form.map_a || null, form.map_b || null) : null
            const geo = area && storeMap && (form.map_a || form.map_b) ? areaGeometry(storeMap, { map_left: form.map_a || form.map_b, map_right: form.map_a && form.map_b ? form.map_b : null }) : null
            return (
              <div className="inv-field inv-loc-notes inv-aisle-mapbox">
                <span>{area ? 'On the store map: the shelves in this area (up to two)' : 'On the store map: the shelves on each side of this walkway'}</span>
                <div className="inv-aisle-mappick">
                  <select className="inv-input" value={form.map_a} onChange={e => set('map_a', e.target.value)}>
                    <option value="">none</option>
                    {fixtures.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                  <span className="inv-aisle-and">and</span>
                  <select className="inv-input" value={form.map_b} onChange={e => set('map_b', e.target.value)}>
                    <option value="">none (one side only)</option>
                    {fixtures.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                </div>
                {geo && <small className="inv-aisle-mapinfo">Lettered area · Section 1 is the end nearest the registers · about {geo.sections} section{geo.sections === 1 ? '' : 's'} (4 ft)</small>}
                {walk && <small className="inv-aisle-mapinfo">Walking in from the register end: <b>Left</b> = {walk.leftId ? fixtureName(walk.leftId) : 'nothing'} · <b>Right</b> = {walk.rightId ? fixtureName(walk.rightId) : 'nothing'} · about {walk.sections} sections (4 ft) a side</small>}
              </div>
            )
          })()}
          {form.location_type === 'STORE' && (
            <div className="inv-field inv-loc-notes">
              <span>{isAreaCode(form.code) ? 'Area sections' : 'Left / Right sections'}</span>
              <div className="inv-aisle-mappick">
                <input className="inv-input" type="number" min={1} max={40} value={form.per_side} onChange={e => set('per_side', e.target.value)} style={{ maxWidth: 90 }} />
                <span className="inv-aisle-and">{isAreaCode(form.code) ? 'sections' : 'sections a side'}</span>
                {isAreaCode(form.code)
                  ? <button type="button" className="inv-btn" onClick={() => set('sections', numberSections(Math.min(40, Math.max(1, Number(form.per_side) || 1))).join(', '))}>Fill 1, 2, 3…</button>
                  : <button type="button" className="inv-btn" onClick={() => set('sections', sideSections(Math.min(20, Math.max(1, Number(form.per_side) || 1)), aisles.filter(a => a.id !== form.id && a.active).flatMap(a => a.sections || [])).join(', '))}>Fill side letters</button>}
              </div>
            </div>
          )}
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
          {canManage && storeMap && <button type="button" className="inv-btn" disabled={saving} onClick={suggestFromMap}>🗺 Suggest aisles &amp; areas from the map</button>}
          <button type="button" className="inv-btn" disabled={!toPrint.length} title="Aisle + section labels for the ticked aisles on the Zebra label printer" onClick={() => setLabelFor(toPrint)}>🏷 Label printer{toPrint.length ? ` (${toPrint.length})` : ''}</button>
          <button type="button" className="inv-btn" disabled={!toPrint.length} onClick={() => printAisleLabels(toPrint)}>
            🖨 Paper labels{toPrint.length ? ` (${toPrint.length})` : ''}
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
                          {a.active && <button type="button" className="inv-btn" title="Aisle + section labels on the Zebra label printer" onClick={() => setLabelFor([a])}>🏷 Labels</button>}
                          {a.active && a.sections.length > 0 && <button type="button" className="inv-btn" title="Print one barcode strip per section on regular paper (8 per page)" onClick={() => printSectionStrips(a)}>Paper strips</button>}
                          <button type="button" className="inv-btn" onClick={() => startEdit(a)}>Edit</button>
                          {a.active
                            ? <button type="button" className="inv-btn" onClick={() => setActive(a, 0)}>Retire</button>
                            : <button type="button" className="inv-btn" onClick={() => setActive(a, 1)}>Restore</button>}
                          {!a.used_count && <button type="button" className="inv-btn" onClick={() => remove(a)}>Delete</button>}
                        </span>
                      )}
                    </div>
                    {(a.map_left || a.map_right) && (
                      <div className="inv-loc-line inv-aisle-mapline">{isAreaCode(a.code)
                        ? <>🗺 Area: {[a.map_left, a.map_right].filter(Boolean).map(fixtureName).join(' + ')}</>
                        : <>🗺 Left: {a.map_left ? fixtureName(a.map_left) : 'nothing'} · Right: {a.map_right ? fixtureName(a.map_right) : 'nothing'}</>}</div>
                    )}
                    {linkWarnings.has(a.id) && <div className="inv-loc-line" style={{ color: 'var(--danger)', fontWeight: 600 }}>⚠ {linkWarnings.get(a.id)}</div>}
                    <div className="inv-loc-line muted">
                      {[
                        a.sections.length ? `${t.section}s: ${a.sections.length > 6 && a.sections.every(x => /^[LR]\d+$/i.test(x)) ? `L1–L${a.sections.filter(x => x[0].toUpperCase() === 'L').length} / R1–R${a.sections.filter(x => x[0].toUpperCase() === 'R').length}` : a.sections.length > 4 && a.sections.every((x, i) => x === String(i + 1)) ? `1–${a.sections.length}` : a.sections.join(', ')}` : `No ${t.section.toLowerCase()}s`,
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
      {labelFor && <LocationLabelPrint token={token} aisles={labelFor} onClose={() => setLabelFor(null)} />}
    </section>
  )
}
