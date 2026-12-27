import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { fetchProductMeasurements, unskipProductMeasurements } from '../api.js'
import MeasureForm from './MeasureForm.jsx'
import WebsitePreview from './WebsitePreview.jsx'
import { CopyShippingModal, describeShipping } from './ProductShipping.jsx'

// Inventory 1 → Measurements. Like Expiration's "Needs a date": products in stock
// (not sold by weight) that still have no shipping weight + L × W × H, so staff know
// which items to measure. Counters are also asked during Inventory Count's scan.
// API: staff-api/product-measurements.php.

const VIEWS = [['todo', 'To measure'], ['done', 'Measured'], ['skipped', "Doesn't need it"]]
const SORTS = [['aisle', 'Aisle (walk order)'], ['dept', 'Department'], ['name', 'Name'], ['stock', 'Most in stock'], ['recent', 'Recently measured']]
const DANGER = { background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }
const num = v => (v === null || v === undefined ? '' : String(+Number(v).toFixed(3)))
const fmtCount = n => Number(n || 0).toLocaleString('en-US')
function fmtStamp(ts) {
  if (!ts) return ''
  const m = String(ts).match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/)
  if (!m) return String(ts)
  const h = Number(m[4])
  return `${m[2]}/${m[3]}/${m[1]} ${((h + 11) % 12) + 1}:${m[5]} ${h < 12 ? 'AM' : 'PM'}`
}

export default function InventoryMeasurements({ session }) {
  const token = session?.token
  const [view, setView] = useState('todo')
  const [checkingWebsite, setCheckingWebsite] = useState(false)
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [dept, setDept] = useState('')
  const [aisle, setAisle] = useState('')
  const [sort, setSort] = useState('aisle')
  const [data, setData] = useState(null)
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(null) // { text, product? } — product = offer "Copy to similar"
  const [openId, setOpenId] = useState(null)
  const [copyFrom, setCopyFrom] = useState(null)
  const reqRef = useRef(0)

  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t) }, [search])

  // countsOnly: refresh the cards/filters after a save without jumping back to the top of the list.
  const load = useCallback(async (offset = 0, countsOnly = false) => {
    const id = countsOnly ? reqRef.current : ++reqRef.current
    if (!countsOnly) setLoading(true)
    const r = await fetchProductMeasurements(token, { view, search: q, dept, aisle, sort, offset })
    if (id !== reqRef.current) return
    if (!countsOnly) setLoading(false)
    if (!r.ok) { setError(r.error || 'Could not load the list'); return }
    setError('')
    setData(r)
    const rows = r.items.map(it => ({ ...it, description: String(it.description || it.upc).trim() }))
    if (!countsOnly) setItems(prev => (offset ? [...prev, ...rows] : rows))
  }, [token, view, q, dept, aisle, sort])

  useEffect(() => { if (token) load(0) }, [load, token])

  function flash(text, product = null) {
    setNotice({ text, product })
    if (!product) setTimeout(() => setNotice(n => (n?.text === text ? null : n)), 4000)
  }
  function go(v) { setView(v); setOpenId(null); setNotice(null); setAisle(''); setDept('') }

  function onSaved(row, res) {
    setOpenId(null)
    const updated = { ...row, ...res }
    if (res.missing?.length) {
      setItems(list => list.map(it => (it.id === row.id ? updated : it)))
      flash(`${row.description}: saved. Still missing ${res.missing.join(', ')}.`)
    } else {
      if (view !== 'done') setItems(list => list.filter(it => it.id !== row.id))
      else setItems(list => list.map(it => (it.id === row.id ? updated : it)))
      flash(`${row.description} measured.`, data?.canCopy ? updated : null)
    }
    load(0, true)
  }
  function onSkipped(row, reason) {
    setOpenId(null)
    setItems(list => list.filter(it => it.id !== row.id))
    flash(`${row.description}: ${reason.toLowerCase()} — taken off the list.`)
    load(0, true)
  }
  async function unskip(row) {
    const r = await unskipProductMeasurements(token, row.id)
    if (!r.ok) { setError(r.error || 'Could not undo'); return }
    setItems(list => list.filter(it => it.id !== row.id))
    flash(`${row.description} is back on the To measure list.`)
    load(0, true)
  }

  const c = data?.counts || {}
  const totalNeeded = (c.todo || 0) + (c.done || 0)
  const pct = totalNeeded ? Math.round(((c.done || 0) / totalNeeded) * 1000) / 10 : 0
  const canEdit = !!data?.canEdit
  const cols = canEdit ? 5 : 4

  return (
    <div className="inv-catalog exp-page pm-page">
      <div className="exp-head">
        <div className="exp-head-text">
          <h2>Measurements</h2>
          <p>Products in stock that still need their shipping weight and size (L × W × H). Measure them (for small items, tick "Weight is enough"), or say they don't need it. Items sold by weight aren't on the list.</p>
          {data?.canCopy && !checkingWebsite && <button type="button" className="inv-btn" onClick={() => setCheckingWebsite(true)}>Check against website</button>}
          {data && !canEdit && <p className="exp-viewonly">View only — ask a manager for access to enter measurements.</p>}
        </div>
        <div className="exp-switch" role="tablist" aria-label="Measurements view">
          {VIEWS.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? 'active' : ''} onClick={() => go(id)}>
              {label}{id === 'todo' && c.todo ? <span className="exp-switch-count">{fmtCount(c.todo)}</span> : id !== 'todo' && data ? <span className="pm-switch-n">{fmtCount(c[id])}</span> : null}
            </button>
          ))}
        </div>
      </div>

      {data && (
        <div className="pm-progress" title={`${fmtCount(c.done)} of ${fmtCount(totalNeeded)} measured`}>
          <div className="pm-progress-text">
            <b>{fmtCount(c.done)}</b> of {fmtCount(totalNeeded)} products measured ({pct}%)
            {c.partial ? <span> · {fmtCount(c.partial)} partly measured</span> : null}
            {c.skipped ? <span> · {fmtCount(c.skipped)} don't need it</span> : null}
          </div>
          <div className="pm-bar"><div style={{ width: `${Math.min(100, pct)}%` }} /></div>
        </div>
      )}

      {checkingWebsite ? (
        <section className="inv-panel">
          <div className="inv-panel-head">
            <h3>Website check</h3>
            <button type="button" className="inv-btn" onClick={() => setCheckingWebsite(false)}>Back to measurements</button>
          </div>
          <WebsitePreview session={session} />
        </section>
      ) : (
      <section className="inv-panel exp-panel">
        <div className="exp-filters">
          <div className="exp-filter-row">
            <input className="inv-input exp-search" type="search" placeholder="Search name, UPC or item code…" value={search} onChange={e => setSearch(e.target.value)} />
            <select className="inv-input exp-select" value={dept} onChange={e => setDept(e.target.value)} aria-label="Department">
              <option value="">All departments</option>
              {(data?.departments || []).map(d => <option key={d.id ?? 'none'} value={d.id ?? 'none'}>{d.name} ({fmtCount(d.n)})</option>)}
            </select>
            <select className="inv-input exp-select" value={aisle} onChange={e => setAisle(e.target.value)} aria-label="Aisle">
              <option value="">All aisles</option>
              {(data?.aisles || []).map(a => <option key={a.aisle} value={a.aisle}>{a.type === 'WAREHOUSE' ? 'Warehouse' : 'Aisle'} {a.aisle} ({fmtCount(a.n)})</option>)}
            </select>
            <label className="exp-sort">
              <span>Sort by</span>
              <select className="inv-input exp-select" value={sort} onChange={e => setSort(e.target.value)}>
                {SORTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
          </div>
        </div>

        {notice && (
          <div className="inv-alert pm-notice">
            <span>✓ {notice.text}</span>
            {notice.product && <>
              <button type="button" className="inv-btn" onClick={() => setCopyFrom(notice.product)}>⧉ Same size for other products…</button>
              <button type="button" className="inv-btn" onClick={() => setNotice(null)} aria-label="Dismiss">✕</button>
            </>}
          </div>
        )}
        {error && <div className="inv-alert" style={{ margin: '10px 0', ...DANGER }}>⚠ {error}</div>}

        <div className="orv-table-wrap">
          <table className="orv-table pm-table">
            <colgroup>
              <col />
              <col className="pm-c-where" />
              <col className="pm-c-qoh" />
              <col className="pm-c-has" />
              {canEdit && <col className="pm-c-act" />}
            </colgroup>
            <thead>
              <tr>
                <th>Item</th>
                <th>Where</th>
                <th className="is-num">In stock</th>
                <th>{view === 'skipped' ? 'Why' : 'Measurements'}</th>
                {canEdit && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {loading && !items.length && <tr><td colSpan={cols} className="inv-empty">Loading…</td></tr>}
              {!loading && !items.length && (
                <tr><td colSpan={cols} className="inv-empty">
                  {view === 'todo' ? (q || dept || aisle ? 'Nothing to measure with these filters.' : 'Every product in stock has its measurements. 🎉') : view === 'done' ? 'Nothing measured yet with these filters.' : 'Nothing skipped.'}
                </td></tr>
              )}
              {items.map(r => {
                const isOpen = openId === r.id
                const has = describeShipping(r)
                return (
                  <Fragment key={r.id}>
                    <tr className={isOpen ? 'pm-row-open' : ''}>
                      <td data-label="Item"><strong>{r.description}</strong><small>{[r.upc, /^(false|true|0)?$/i.test(String(r.size ?? '').trim()) ? '' : r.size, r.department].filter(Boolean).join(' · ')}</small></td>
                      <td data-label="Where">{r.locations || <span className="muted">No aisle yet</span>}</td>
                      <td data-label="In stock" className="is-num">{num(r.pos_qoh)}</td>
                      <td data-label={view === 'skipped' ? 'Why' : 'Measurements'}>
                        {view === 'skipped' ? (
                          <>{r.skip_reason}<small>{[r.skipped_by, fmtStamp(r.skipped_at)].filter(Boolean).join(' · ')}</small></>
                        ) : (
                          <>
                            {has || <span className="muted">None yet</span>}
                            {view === 'todo' && r.missing?.length > 0 && r.missing.length < 4 && <small className="pm-missing">Missing: {r.missing.join(', ')}</small>}
                            {view === 'done' && r.shipping_updated_by && <small>{r.shipping_updated_by} · {fmtStamp(r.shipping_updated_at)}</small>}
                          </>
                        )}
                      </td>
                      {canEdit && (
                        <td className="is-nowrap">
                          {view === 'skipped'
                            ? <button type="button" className="inv-btn" onClick={() => unskip(r)}>Undo</button>
                            : !isOpen && <button type="button" className={`inv-btn${view === 'todo' ? ' primary' : ''}`} onClick={() => { setOpenId(r.id); setNotice(null) }}>{view === 'todo' ? (r.missing?.length < 4 ? 'Finish' : 'Measure') : 'Edit'}</button>}
                        </td>
                      )}
                    </tr>
                    {isOpen && (
                      <tr className="pm-form-row">
                        <td colSpan={cols}>
                          <MeasureForm token={token} productId={r.id} have={r} skipReasons={view === 'todo' ? data?.skipReasons || [] : []}
                            onSaved={res => onSaved(r, res)} onSkipped={reason => onSkipped(r, reason)} onCancel={() => setOpenId(null)} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
        {data && items.length < data.total && (
          <div className="pm-more">
            <span className="muted">Showing {fmtCount(items.length)} of {fmtCount(data.total)}</span>
            <button type="button" className="inv-btn" disabled={loading} onClick={() => load(items.length)}>{loading ? 'Loading…' : 'Show more'}</button>
          </div>
        )}
      </section>
      )}

      {copyFrom && (
        <CopyShippingModal token={token} product={copyFrom} onClose={() => setCopyFrom(null)}
          onApplied={ids => { setCopyFrom(null); flash(`Same size copied to ${ids.length} product${ids.length === 1 ? '' : 's'}.`); load(0) }} />
      )}
    </div>
  )
}
