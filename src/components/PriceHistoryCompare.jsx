import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import DateRangePicker from './DateRangePicker.jsx'
import { fetchItemHistory, fetchPeriodCompare, fetchInventoryProducts } from '../api.js'
import { usePersistedView } from '../persistedView.js'
import { downloadReportPdf } from '../priceReportsPdf.js'

// Inventory → Price Changes → Item history and Compare periods, plus the item
// history pop-up opened by clicking an item name in Low Margin / Price Changes.

function money(v, digits = 2) {
  const n = Number(v)
  return v === null || v === undefined || v === '' || !Number.isFinite(n) ? '—' : `$${n.toFixed(digits)}`
}
function pct(v) {
  const n = Number(v)
  return v === null || v === undefined || v === '' || !Number.isFinite(n) ? '—' : `${n.toFixed(1)}%`
}
function dateUS(v) {
  const m = String(v || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/)
  return m ? `${m[2]}/${m[3]}/${m[1]}` : (v || '—')
}
function qty(v) {
  const n = Number(v)
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '—'
}
function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}
function PdfButton({ busy, disabled, onClick }) {
  return (
    <button type="button" className="inv-btn pc-pdf-btn" disabled={busy || disabled} onClick={onClick} title="Download what is shown as a PDF">
      {busy ? 'Making PDF…' : '⬇ PDF'}
    </button>
  )
}

// ── Item history pop-up (click an item name anywhere in these reports) ─────────
const ItemHistoryContext = createContext(null)

export function ItemHistoryProvider({ session, children }) {
  const [upc, setUpc] = useState(null)
  return (
    <ItemHistoryContext.Provider value={setUpc}>
      {children}
      {upc && createPortal(
        <div className="cm-backdrop" onClick={() => setUpc(null)}>
          <div className="ri-modal pc-history-modal" onClick={e => e.stopPropagation()} role="dialog" aria-label="Item price history">
            <ItemHistoryPanel session={session} upc={upc} onClose={() => setUpc(null)} />
          </div>
        </div>,
        document.body
      )}
    </ItemHistoryContext.Provider>
  )
}

// Item name that opens its price history.
export function ItemLink({ upc, children }) {
  const open = useContext(ItemHistoryContext)
  if (!open || !upc) return <strong>{children}</strong>
  return <button type="button" className="pc-item-link" onClick={() => open(upc)} title="See this item's price history">{children}</button>
}

function ItemHistoryPanel({ session, upc, onClose }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [pdfBusy, setPdfBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    setData(null); setError('')
    fetchItemHistory(session?.token, upc).then(res => {
      if (cancelled) return
      if (!res.ok) { setError(res.error || 'Could not load the history.'); return }
      setData(res)
    })
    return () => { cancelled = true }
  }, [session?.token, upc])

  // One timeline: invoices and Markt POS changes, newest first.
  const timeline = useMemo(() => {
    if (!data) return []
    const rows = [
      ...data.receipts.map(r => ({ kind: 'invoice', date: String(r.received_date || ''), r })),
      ...data.pos_changes.map(r => ({ kind: 'pos', date: String(r.detected_at || ''), r })),
    ]
    return rows.sort((a, b) => b.date.localeCompare(a.date))
  }, [data])

  const p = data?.product
  const title = p?.description || data?.receipts?.[0]?.description || upc

  async function downloadPdf() {
    setPdfBusy(true)
    const res = await downloadReportPdf('itemHistory', { data, upc, timeline })
    setPdfBusy(false)
    if (!res.ok) setError(res.error)
  }

  return (
    <div className="pc-history">
      <div className="ri-head">
        <div>
          <h3>{title}</h3>
          <p>{[p?.item_code, upc].filter(Boolean).join(' · ')}{p?.primary_vendor_name ? ` · Primary vendor: ${p.primary_vendor_name}` : ''}</p>
        </div>
        <div className="pc-history-actions">
          <PdfButton busy={pdfBusy} disabled={!data || !timeline.length} onClick={downloadPdf} />
          {onClose && <button type="button" className="ri-x" aria-label="Close" onClick={onClose}>✕</button>}
        </div>
      </div>
      {error && <div className="inv-alert">{error}</div>}
      {!data && !error && <div className="pc-summary">Loading…</div>}
      {data && (
        <>
          <div className="pc-history-cards">
            <div><span>Retail now (Markt POS)</span><strong>{money(p?.normal_price)}</strong></div>
            <div><span>Cost now (Markt POS)</span><strong>{money(p?.cost)}</strong></div>
            {data.vendors.map(v => (
              <div key={v.vendor_name} className="pc-vendor-card">
                <span>{v.vendor_name}{v.is_primary && <em className="pc-primary">PRIMARY</em>}</span>
                <strong>{money(v.last)}<small> / unit last</small></strong>
                <small>{v.times} invoice{v.times === 1 ? '' : 's'} · low {money(v.low)} · high {money(v.high)}</small>
              </div>
            ))}
          </div>
          <div className="inv-table-wrap">
            <table className="inv-table">
              <thead><tr><th>Date</th><th>What</th><th>Case cost</th><th>Unit price</th><th>Retail</th><th>Margin</th></tr></thead>
              <tbody>
                {timeline.map((t, i) => t.kind === 'invoice' ? (
                  <tr key={`i${t.r.line_id}`}>
                    <td>{dateUS(t.date)}</td>
                    <td><strong>{t.r.vendor_name}</strong>{t.r.is_primary && <span className="pc-primary">PRIMARY</span>}<small>Invoice #{t.r.invoice_number} · {qty(t.r.cases_received)} case{Number(t.r.cases_received) === 1 ? '' : 's'}{Number(t.r.free_cases) > 0 ? ` + ${qty(t.r.free_cases)} free` : ''}</small></td>
                    <td>{money(t.r.case_cost)} <small className="pc-inline">/ {qty(t.r.case_count)}</small></td>
                    <td>{money(t.r.unit_price)}{Number(t.r.free_cases) > 0 && <small className="inv-free-note">{money(t.r.cost_per_unit)} with free</small>}</td>
                    <td>{money(t.r.retail_price)}</td>
                    <td className={Number(t.r.margin_pct) < 30 ? 'inv-margin-low' : undefined}>{pct(t.r.margin_pct)}</td>
                  </tr>
                ) : (
                  <tr key={`p${t.r.id}-${i}`} className="pc-pos-row">
                    <td>{dateUS(t.date)}</td>
                    <td><strong>Markt POS change</strong><small>{[Number(t.r.retail_changed) && 'retail', Number(t.r.cost_changed) && 'cost'].filter(Boolean).join(' and ')} changed</small></td>
                    <td>—</td>
                    <td>{Number(t.r.cost_changed) ? `${money(t.r.old_cost)} → ${money(t.r.new_cost)}` : money(t.r.new_cost)}</td>
                    <td>{Number(t.r.retail_changed) ? `${money(t.r.old_retail)} → ${money(t.r.new_retail)}` : money(t.r.new_retail)}</td>
                    <td>—</td>
                  </tr>
                ))}
                {!timeline.length && <tr><td colSpan="6">This item hasn't been received on an invoice yet, and no Markt POS price change has been recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}

// ── Item history view (search an item) ────────────────────────────────────────
export function ItemHistoryView({ session }) {
  const [text, setText] = useState('')
  const q = useDebounced(text.trim(), 250)
  const [matches, setMatches] = useState([])
  const [searching, setSearching] = useState(false)
  const [upc, setUpc] = useState(null)

  useEffect(() => {
    if (q.length < 2) { setMatches([]); return }
    let cancelled = false
    setSearching(true)
    fetchInventoryProducts(session?.token, { search: q, limit: 10 }).then(res => {
      if (cancelled) return
      setSearching(false)
      setMatches(res.ok ? (res.products || []) : [])
    })
    return () => { cancelled = true }
  }, [session?.token, q])

  return (
    <>
      <p className="pc-intro">Find an item to see every invoice it came in on — vendor, case cost, unit price, retail and margin at the time — and every Markt POS price change, on one timeline.</p>
      <div className="pc-toolbar">
        <label className="drp-field pc-search"><span>Item</span>
          <input type="search" value={text} onChange={e => { setText(e.target.value); setUpc(null) }} placeholder="Name, UPC or item code" autoFocus />
        </label>
      </div>
      {!upc && q.length >= 2 && (
        <div className="inv-list compact pc-item-matches">
          {searching && <div className="pc-summary">Searching…</div>}
          {!searching && matches.map(m => (
            <button key={m.upc} type="button" onClick={() => setUpc(m.upc)}>
              <strong>{m.description}</strong><small>{[m.item_code, m.upc, m.department_name].filter(Boolean).join(' · ')}</small>
            </button>
          ))}
          {!searching && !matches.length && <div className="pc-summary">No item matches “{q}”.</div>}
        </div>
      )}
      {upc && <div className="pc-history-inline"><ItemHistoryPanel session={session} upc={upc} /></div>}
    </>
  )
}

// ── Compare two periods ───────────────────────────────────────────────────────
function monthRange(offset) {
  const t = new Date()
  const first = new Date(t.getFullYear(), t.getMonth() + offset, 1)
  const last = offset === 0 ? t : new Date(t.getFullYear(), t.getMonth() + offset + 1, 0)
  return [ymd(first), ymd(last)]
}
function daysBack(start, len) {
  const t = new Date()
  const end = new Date(t); end.setDate(end.getDate() - start)
  const begin = new Date(end); begin.setDate(begin.getDate() - (len - 1))
  return [ymd(begin), ymd(end)]
}
// Returns [[aFrom, aTo], [bFrom, bTo]] — A is the earlier period, B the later one.
function presetPair(id) {
  const t = new Date()
  switch (id) {
    case 'month_vs_last': return [monthRange(-1), monthRange(0)]
    case 'last_vs_before': return [monthRange(-2), monthRange(-1)]
    case '30_vs_30': return [daysBack(30, 30), daysBack(0, 30)]
    case '90_vs_90': return [daysBack(90, 90), daysBack(0, 90)]
    case 'month_vs_year': {
      const [f, l] = monthRange(-1)
      const back = s => `${Number(s.slice(0, 4)) - 1}${s.slice(4)}`
      return [[back(f), back(l)], [f, l]]
    }
    case 'year_vs_last': return [[`${t.getFullYear() - 1}-01-01`, `${t.getFullYear() - 1}-12-31`], [`${t.getFullYear()}-01-01`, ymd(t)]]
    default: return null
  }
}
const PAIRS = [
  ['month_vs_last', 'Last month → this month'],
  ['last_vs_before', 'Month before → last month'],
  ['30_vs_30', 'Previous 30 days → last 30 days'],
  ['90_vs_90', 'Previous 90 days → last 90 days'],
  ['month_vs_year', 'Last month, a year ago → last month'],
  ['year_vs_last', 'Last year → this year'],
  ['custom', 'Pick both periods…'],
]
const DIR = [['up', 'Went up'], ['down', 'Went down'], ['all', 'All']]
const rangeText = ([f, t]) => (f && t ? (f === t ? dateUS(f) : `${dateUS(f)} – ${dateUS(t)}`) : '—')

export function PeriodCompare({ session }) {
  const [pair, setPair] = usePersistedView('inventory-period-compare-pair', 'month_vs_last')
  const [aCustom, setACustom] = useState(['', ''])
  const [bCustom, setBCustom] = useState(['', ''])
  const [vendor, setVendor] = useState('')
  const [department, setDepartment] = useState('')
  const [text, setText] = useState('')
  const search = useDebounced(text.trim())
  const [direction, setDirection] = usePersistedView('inventory-period-compare-direction', 'all')
  const [both, setBoth] = useState(true)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [pdfBusy, setPdfBusy] = useState(false)

  const [a, b] = pair === 'custom' ? [aCustom, bCustom] : presetPair(pair)
  const ready = a[0] && a[1] && b[0] && b[1]

  useEffect(() => {
    if (!ready) { setData(null); return }
    let cancelled = false
    setLoading(true)
    fetchPeriodCompare(session?.token, { aFrom: a[0], aTo: a[1], bFrom: b[0], bTo: b[1], vendor, department, search, direction, both }).then(res => {
      if (cancelled) return
      setLoading(false)
      if (!res.ok) { setError(res.error || 'Could not compare the periods.'); setData(null); return }
      setError('')
      setData(res)
    })
    return () => { cancelled = true }
  }, [session?.token, a[0], a[1], b[0], b[1], vendor, department, search, direction, both, ready])

  const rows = data?.rows || []
  const changed = rows.filter(r => r.change_unit !== null && Math.abs(r.change_unit) >= 0.005)
  const up = changed.filter(r => r.change_unit > 0).length
  // Spend-weighted overall change: what period B's units would have cost at period A's prices.
  const overall = useMemo(() => {
    let atA = 0, atB = 0
    rows.forEach(r => { if (r.a && r.b && r.a.avg_unit && r.b.avg_unit) { atA += r.a.avg_unit * r.b.units; atB += r.b.avg_unit * r.b.units } })
    return atA > 0 ? ((atB - atA) / atA) * 100 : null
  }, [rows])
  const vendorName = (data?.vendors || []).find(v => String(v.vendor_pos_id) === vendor)?.vendor_name || ''

  async function downloadPdf() {
    setPdfBusy(true)
    const res = await downloadReportPdf('periodCompare', { rows, a, b, vendorName, department, search, overall, directionLabel: DIR.find(([id]) => id === direction)?.[1] })
    setPdfBusy(false)
    if (!res.ok) setError(res.error)
  }

  return (
    <div className="pc-cost">
      <p className="pc-intro">
        Each item's average invoice price per unit in one period against another (paid amount ÷ units, before free cases), and how much it moved.
        Use it to see which vendors raised prices over time.
      </p>
      <div className="pc-toolbar">
        <label className="drp-field"><span>Compare</span>
          <select value={pair} onChange={e => setPair(e.target.value)}>
            {PAIRS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        {pair === 'custom' && <>
          <div className="drp-field"><span>Period A (before)</span><DateRangePicker from={aCustom[0]} to={aCustom[1]} onChange={(f, t) => setACustom([f, t])} /></div>
          <div className="drp-field"><span>Period B (after)</span><DateRangePicker from={bCustom[0]} to={bCustom[1]} onChange={(f, t) => setBCustom([f, t])} /></div>
        </>}
        <label className="drp-field"><span>Vendor</span>
          <select value={vendor} onChange={e => setVendor(e.target.value)}>
            <option value="">All vendors</option>
            {(data?.vendors || []).filter(v => v.vendor_pos_id != null).map(v => <option key={v.vendor_pos_id} value={String(v.vendor_pos_id)}>{v.vendor_name}</option>)}
          </select>
        </label>
        <label className="drp-field"><span>Department</span>
          <select value={department} onChange={e => setDepartment(e.target.value)}>
            <option value="">All departments</option>
            {(data?.departments || []).map(d => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        <label className="drp-field pc-search"><span>Item</span>
          <input type="search" value={text} onChange={e => setText(e.target.value)} placeholder="Name, UPC or item code" />
        </label>
      </div>
      <div className="pc-toolbar pc-toolbar-tight">
        <div className="pc-chips">
          {DIR.map(([id, label]) => <button key={id} type="button" className={direction === id ? 'active' : ''} onClick={() => setDirection(id)}>{label}</button>)}
        </div>
        <label className="pc-check"><input type="checkbox" checked={both} onChange={e => setBoth(e.target.checked)} /> Only items bought in both periods</label>
        <PdfButton busy={pdfBusy} disabled={loading || !rows.length} onClick={downloadPdf} />
      </div>
      {ready && <div className="pc-summary">
        <strong>A:</strong> {rangeText(a)} &nbsp;→&nbsp; <strong>B:</strong> {rangeText(b)}
        {!loading && data && <> · {rows.length} item{rows.length === 1 ? '' : 's'} · <span className="pc-up">{up} up</span> · <span className="pc-down">{changed.length - up} down</span>
          {overall !== null && <> · overall <span className={overall > 0.05 ? 'pc-up' : overall < -0.05 ? 'pc-down' : ''}>{Math.abs(overall) < 0.05 ? '0.0' : `${overall > 0 ? '+' : ''}${overall.toFixed(1)}`}%</span></>}</>}
      </div>}
      {!ready && <div className="pc-summary">Pick both periods.</div>}
      {error && <div className="inv-alert">{error}</div>}
      <div className="inv-table-wrap">
        <table className="inv-table">
          <thead><tr><th>Item</th><th>Period A avg / unit</th><th>Period B avg / unit</th><th>Change</th></tr></thead>
          <tbody>
            {loading && <tr><td colSpan="4">Loading…</td></tr>}
            {!loading && rows.map(r => {
              const c = r.change_unit
              const cls = c === null ? '' : c >= 0.005 ? 'pc-up' : c <= -0.005 ? 'pc-down' : ''
              const side = s => s
                ? <><strong>{money(s.avg_unit)}</strong><small>{qty(s.units)} units · {s.invoices} invoice{s.invoices === 1 ? '' : 's'}{s.low !== s.high ? ` · ${money(s.low)}–${money(s.high)}` : ''}</small><small>{s.vendors}</small></>
                : <span className="pc-muted">not bought</span>
              return (
                <tr key={r.product_upc}>
                  <td><ItemLink upc={r.product_upc}>{r.description || r.product_upc}</ItemLink><small>{[r.item_code, r.product_upc, r.department].filter(Boolean).join(' · ')}</small></td>
                  <td>{side(r.a)}</td>
                  <td>{side(r.b)}</td>
                  <td className={cls}>
                    {c === null ? '—' : cls ? <><strong>{c > 0 ? '+' : '−'}{money(Math.abs(c))}</strong><small>{c > 0 ? '+' : ''}{Number(r.change_pct).toFixed(1)}% a unit</small></> : <strong>Same</strong>}
                  </td>
                </tr>
              )
            })}
            {!loading && ready && data && !rows.length && <tr><td colSpan="4">{both ? 'No item was bought in both periods with these filters.' : 'Nothing was bought in these periods with these filters.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
