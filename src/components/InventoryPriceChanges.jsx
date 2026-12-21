import { useEffect, useMemo, useState } from 'react'
import DateRangePicker from './DateRangePicker.jsx'
import DataTable, { useTableColumns, useTableSort } from './DataTable.jsx'
import { fetchPriceChanges, fetchLowMarginFollowup, fetchCostChanges, fetchInventoryVendors, fetchReceivingInvoices, fetchVendorPrices, fetchVendorComparePos } from '../api.js'
import { usePersistedView } from '../persistedView.js'
import { lowMarginLimit } from '../marginListOpen.js'
import { downloadReportPdf } from '../priceReportsPdf.js'
import { ItemHistoryProvider, ItemLink, ItemHistoryView, PeriodCompare } from './PriceHistoryCompare.jsx'

// Inventory → Low Margin and Inventory → Price Changes.
// Prices are changed in Markt POS, not in the portal.
// - Low Margin: every item under 30% margin on a received invoice, searchable by
//   invoice #, vendor or item without opening the invoice, compared with today's POS
//   retail (did the price go up after the low margin list?).
// - Price Changes: vendor cost changes between invoices (what to talk to a company
//   about), and retail/cost changes the Markt POS sync noticed.
// Both download as PDF.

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
function margin(retail, cost) {
  const r = Number(retail), c = Number(cost)
  return r > 0 && Number.isFinite(c) ? ((r - c) / r) * 100 : null
}
function arrow(oldV, newV, digits = 2) {
  const up = Number(newV) > Number(oldV)
  return (
    <span className={up ? 'pc-up' : 'pc-down'}>
      {money(oldV, digits)} → <strong>{money(newV, digits)}</strong> {up ? '▲' : '▼'}
    </span>
  )
}
function qty(v) {
  const n = Number(v)
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '—'
}

// Search box that only reports after typing pauses.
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

const FOLLOWUP_STATUS = {
  not_changed: { label: 'Not changed yet', cls: 'pc-badge warn' },
  raised: { label: 'Price raised', cls: 'pc-badge ok' },
  lowered: { label: 'Price lowered', cls: 'pc-badge bad' },
  unknown: { label: 'Not in POS', cls: 'pc-badge' },
}
// Still low = under 30% on today's POS retail (price not changed, raised but still low, lowered, not in POS).
// Fixed = today's POS retail gives 30% or more. The page shows both lists, still-low first.
const STATUS_CHIPS = [['split', 'Still low + fixed'], ['low', 'Still low'], ['fixed', 'Margin fixed'], ['all', 'All']]
const isFixedLine = l => l.current_margin !== null && l.current_margin !== undefined && Number(l.current_margin) >= lowMarginLimit(l.department)

// ── Low Margin ────────────────────────────────────────────────────────────────
// The server returns every low-margin line in the chosen period; vendor, invoice,
// department, item and status are then filtered here, so the dropdowns only list
// what actually has low-margin items in that period (with counts).

function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function periodRange(id) {
  const t = new Date()
  const ago = n => { const d = new Date(t); d.setDate(d.getDate() - n); return ymd(d) }
  switch (id) {
    case '30': return { from: ago(29), to: ymd(t) }
    case '60': return { from: ago(59), to: ymd(t) }
    case '90': return { from: ago(89), to: ymd(t) }
    case '180': return { from: ago(179), to: ymd(t) }
    case 'month': return { from: ymd(new Date(t.getFullYear(), t.getMonth(), 1)), to: ymd(t) }
    case 'last_month': return { from: ymd(new Date(t.getFullYear(), t.getMonth() - 1, 1)), to: ymd(new Date(t.getFullYear(), t.getMonth(), 0)) }
    case 'year': return { from: ymd(new Date(t.getFullYear(), 0, 1)), to: ymd(t) }
    default: return { from: '', to: '' }   // 'all' and 'custom'
  }
}
const PERIODS = [
  ['30', 'Last 30 days'], ['60', 'Last 60 days'], ['90', 'Last 90 days'], ['180', 'Last 6 months'],
  ['month', 'This month'], ['last_month', 'Last month'], ['year', 'This year'], ['all', 'All time'], ['custom', 'Pick dates…'],
]
const vendorKeyOf = l => (l.vendor_pos_id != null ? `id:${l.vendor_pos_id}` : `n:${String(l.vendor_name || '').trim().toLowerCase()}`)

// Options for a dropdown: [{ value, label, count }] sorted by label.
function optionsFrom(lines, keyOf, labelOf) {
  const m = new Map()
  lines.forEach(l => {
    const k = keyOf(l)
    if (k === null || k === undefined || k === '') return
    const cur = m.get(k) || { value: k, label: labelOf(l), count: 0, sort: l }
    cur.count++
    m.set(k, cur)
  })
  return [...m.values()]
}

const lineStatus = l => isFixedLine(l) ? { label: 'Margin fixed', cls: 'pc-badge ok' } : l.status === 'raised' ? { label: 'Raised, still low', cls: 'pc-badge warn' } : (FOLLOWUP_STATUS[l.status] || FOLLOWUP_STATUS.unknown)
const num = v => (v === null || v === undefined || v === '' ? null : Number(v))
const marginCell = (v, dept) => <span className={num(v) !== null && Number(v) < lowMarginLimit(dept) ? 'pc-low-margin' : undefined}>{pct(v)}</span>

const LOW_COLUMNS = [
  { id: 'received', label: 'Received', width: 112, nowrap: true, sortValue: l => l.received_date, render: l => dateUS(l.received_date) },
  { id: 'invoice', label: 'Invoice', width: 200, sortValue: l => l.invoice_number, render: l => <><strong>#{l.invoice_number || '—'}</strong><small>{l.vendor_name || ''}</small></> },
  { id: 'item', label: 'Item', locked: true, sortValue: l => l.description, render: l => <><ItemLink upc={l.product_upc}>{l.description || '—'}</ItemLink><small>{[l.item_code, l.product_upc, l.department].filter(Boolean).join(' · ')}</small></> },
  { id: 'cost', label: 'Unit cost', align: 'right', width: 112, sortValue: l => num(l.cost_per_unit), render: l => <>{money(l.cost_per_unit)}{Number(l.free_cases) > 0 && <small className="inv-free-note">+ {qty(l.free_cases)} free case{Number(l.free_cases) === 1 ? '' : 's'}</small>}</> },
  { id: 'retailThen', label: 'Retail then', align: 'right', width: 124, sortValue: l => num(l.retail_at_receiving), render: l => money(l.retail_at_receiving) },
  { id: 'marginThen', label: 'Margin then', align: 'right', width: 128, sortValue: l => num(l.margin_at_receiving), render: l => marginCell(l.margin_at_receiving, l.department) },
  { id: 'retailNow', label: 'Retail now', align: 'right', width: 120, sortValue: l => num(l.current_retail), render: l => money(l.current_retail) },
  { id: 'marginNow', label: 'Margin now', align: 'right', width: 124, sortValue: l => num(l.current_margin), render: l => marginCell(l.current_margin, l.department) },
  { id: 'status', label: 'Status', width: 170, sortValue: l => lineStatus(l).label, render: l => { const st = lineStatus(l); return <><span className={st.cls}>{st.label}</span>{l.changed_at && <small>{dateUS(l.changed_at)}</small>}</> } },
]

// Each list sorts on its own; both share the same shown/hidden columns.
function LowTable({ columns, rows, empty }) {
  const sorter = useTableSort(rows, columns)
  return (
    <DataTable columns={columns} rows={sorter.rows} sort={sorter.sort} onSort={sorter.toggle}
      rowKey="line_id" emptyMessage={empty} wrapClassName="pc-low-wrap" className="pc-low-table" />
  )
}

// Item names open their price history (ItemHistoryProvider).
export function LowMarginReport({ session }) {
  return <ItemHistoryProvider session={session}><LowMarginReportInner session={session} /></ItemHistoryProvider>
}

function LowMarginReportInner({ session }) {
  const [period, setPeriod] = usePersistedView('inventory-low-margin-period', '60')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [vendor, setVendor] = useState('')
  const [invoice, setInvoice] = useState('')
  const [department, setDepartment] = useState('')
  const [itemText, setItemText] = useState('')
  const item = useDebounced(itemText.trim().toLowerCase(), 200)
  const [status, setStatus] = usePersistedView('inventory-low-margin-status-v2', 'split')
  const [lines, setLines] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [pdfBusy, setPdfBusy] = useState(false)
  const cols = useTableColumns('inventory-low-margin', LOW_COLUMNS)

  const { from, to } = period === 'custom' ? { from: customFrom, to: customTo } : periodRange(period)
  const allTime = period === 'all' || (period === 'custom' && !customFrom && !customTo)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    fetchLowMarginFollowup(session?.token, { from, to, all: allTime }).then(res => {
      if (cancelled) return
      setLoading(false)
      if (!res.ok) { setError(res.error || 'Could not load the low margin list.'); setLines([]); return }
      setError('')
      setLines(res.lines || [])
    })
    return () => { cancelled = true }
  }, [session?.token, from, to, allTime])

  // Each filter narrows the next: vendor → invoice; department and item apply on top.
  const byVendor = vendor ? lines.filter(l => vendorKeyOf(l) === vendor) : lines
  const byInvoice = invoice ? byVendor.filter(l => String(l.invoice_id) === invoice) : byVendor
  const byDept = department ? byInvoice.filter(l => (l.department || '') === department) : byInvoice
  const filtered = item
    ? byDept.filter(l => [l.description, l.product_upc, l.item_code].some(v => String(v || '').toLowerCase().includes(item)))
    : byDept

  const vendorOptions = useMemo(() => optionsFrom(lines, vendorKeyOf, l => l.vendor_name || '—').sort((a, b) => a.label.localeCompare(b.label)), [lines])
  const invoiceOptions = useMemo(() => optionsFrom(byVendor, l => String(l.invoice_id), l => `#${l.invoice_number || '—'} · ${dateUS(l.received_date)}${vendor ? '' : ` · ${l.vendor_name || ''}`}`)
    .sort((a, b) => String(b.sort.received_date).localeCompare(String(a.sort.received_date))), [byVendor, vendor])
  const deptOptions = useMemo(() => optionsFrom(byInvoice, l => l.department || '', l => l.department).sort((a, b) => a.label.localeCompare(b.label)), [byInvoice])

  // A pick that no longer exists in the new period/vendor is cleared.
  useEffect(() => { if (vendor && !vendorOptions.some(o => o.value === vendor)) setVendor('') }, [vendorOptions, vendor])
  useEffect(() => { if (invoice && !invoiceOptions.some(o => o.value === invoice)) setInvoice('') }, [invoiceOptions, invoice])
  useEffect(() => { if (department && !deptOptions.some(o => o.value === department)) setDepartment('') }, [deptOptions, department])

  const counts = useMemo(() => {
    const fixed = filtered.filter(isFixedLine).length
    return { all: filtered.length, split: filtered.length, low: filtered.length - fixed, fixed }
  }, [filtered])
  const stillLow = filtered.filter(l => !isFixedLine(l))
  const fixedLines = filtered.filter(isFixedLine)
  const shown = status === 'split' ? [...stillLow, ...fixedLines] : status === 'low' ? stillLow : status === 'fixed' ? fixedLines : filtered
  const emptyText = filtered.length ? 'Nothing in this group.' : (vendor || invoice || department || item) ? 'No low-margin items match these filters.' : 'No low-margin items received in this period.'
  const invoiceCount = new Set(shown.map(l => l.invoice_id)).size
  const periodLabel = period === 'custom' ? (from || to ? 'the dates picked' : 'all time') : PERIODS.find(([id]) => id === period)?.[1]?.toLowerCase()
  const anyFilter = vendor || invoice || department || item

  function clearFilters() { setVendor(''); setInvoice(''); setDepartment(''); setItemText('') }

  async function downloadPdf() {
    setPdfBusy(true)
    const vendorLabel = vendorOptions.find(o => o.value === vendor)?.label
    const invoiceLabel = invoiceOptions.find(o => o.value === invoice)?.label
    const res = await downloadReportPdf('lowMargin', {
      rows: shown, from, to,
      filters: [vendorLabel, invoiceLabel && `Invoice ${invoiceLabel}`, department, itemText.trim() && `“${itemText.trim()}”`].filter(Boolean).join(' · '),
      statusLabel: STATUS_CHIPS.find(([id]) => id === status)?.[1],
    })
    setPdfBusy(false)
    if (!res.ok) setError(res.error)
  }

  const lowTable = (list, empty) => loading
    ? <div className="pc-summary">Loading…</div>
    : <LowTable columns={cols.columns} rows={list} empty={empty} />

  return (
    <section className="inv-panel">
      <div className="inv-panel-head pc-head">
        <h3>Low Margin</h3>
        <PdfButton busy={pdfBusy} disabled={loading || !shown.length} onClick={downloadPdf} />
      </div>
      <p className="pc-intro">
        Items under 30% margin (dairy: 25%) on received invoices, compared with today's Markt POS retail. Pick a period, then narrow it by vendor,
        invoice or department. Once the price is changed in the POS and the margin reaches its minimum (30%, dairy 25%), the item moves from <em>Still low margin</em> to <em>Price changed — margin now OK</em> after the next sync.
      </p>
      <div className="pc-toolbar">
        <label className="drp-field"><span>Period</span>
          <select value={period} onChange={e => setPeriod(e.target.value)}>
            {PERIODS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        {period === 'custom' && (
          <div className="drp-field"><span>Received</span><DateRangePicker from={customFrom} to={customTo} onChange={(f, t) => { setCustomFrom(f); setCustomTo(t) }} /></div>
        )}
        <label className="drp-field"><span>Vendor</span>
          <select value={vendor} onChange={e => { setVendor(e.target.value); setInvoice('') }}>
            <option value="">All vendors ({lines.length})</option>
            {vendorOptions.map(o => <option key={o.value} value={o.value}>{o.label} ({o.count})</option>)}
          </select>
        </label>
        <label className="drp-field"><span>Invoice #</span>
          <select value={invoice} onChange={e => setInvoice(e.target.value)} disabled={!invoiceOptions.length}>
            <option value="">All invoices ({invoiceOptions.length})</option>
            {invoiceOptions.map(o => <option key={o.value} value={o.value}>{o.label} ({o.count})</option>)}
          </select>
        </label>
        <label className="drp-field"><span>Department</span>
          <select value={department} onChange={e => setDepartment(e.target.value)} disabled={!deptOptions.length}>
            <option value="">All departments</option>
            {deptOptions.map(o => <option key={o.value} value={o.value}>{o.label} ({o.count})</option>)}
          </select>
        </label>
        <label className="drp-field pc-search"><span>Item</span>
          <input type="search" value={itemText} onChange={e => setItemText(e.target.value)} placeholder="Name, UPC or item code" />
        </label>
        {anyFilter && <button type="button" className="inv-btn pc-clear" onClick={clearFilters}>Clear filters</button>}
      </div>
      <div className="pc-chips pc-status-row">
        {STATUS_CHIPS.map(([id, label]) => (
          <button key={id} type="button" className={status === id ? 'active' : ''} onClick={() => setStatus(id)}>
            {label} <span>{counts[id] || 0}</span>
          </button>
        ))}
        <div className="pc-cols">{cols.menu}</div>
      </div>
      {!loading && <div className="pc-summary">{shown.length} item{shown.length === 1 ? '' : 's'} on {invoiceCount} invoice{invoiceCount === 1 ? '' : 's'} · received {periodLabel}{lines.length >= 5000 ? ' (first 5,000 — pick a shorter period)' : ''}</div>}
      {error && <div className="inv-alert">{error}</div>}
      {status === 'split' ? (
        <>
          <h4 className="pc-subhead">Still low margin <span>{stillLow.length}</span></h4>
          {lowTable(stillLow, 'Nothing is under 30% any more.')}
          <h4 className="pc-subhead">Price changed — margin now OK <span>{fixedLines.length}</span></h4>
          {lowTable(fixedLines, 'No item has reached 30% yet.')}
        </>
      ) : lowTable(shown, emptyText)}
    </section>
  )
}

// ── Price Changes ─────────────────────────────────────────────────────────────
export default function InventoryPriceChanges({ session }) {
  return <ItemHistoryProvider session={session}><PriceChangesInner session={session} /></ItemHistoryProvider>
}

const PRICE_VIEWS = [
  ['invoices', 'Vendor cost'],
  ['vendors', 'Vendor comparison'],
  ['periods', 'Compare periods'],
  ['history', 'Item history'],
  ['pos', 'Markt POS'],
]

function PriceChangesInner({ session }) {
  const [view, setView] = usePersistedView('inventory-price-changes-source', 'invoices')
  return (
    <section className="inv-panel">
      <div className="inv-panel-head pc-head">
        <h3>Price Changes</h3>
        <div className="pc-switch" role="tablist">
          {PRICE_VIEWS.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? 'active' : ''} onClick={() => setView(id)}>{label}</button>
          ))}
        </div>
      </div>
      {view === 'pos' ? <PosPriceHistory session={session} />
        : view === 'vendors' ? <VendorComparison session={session} />
        : view === 'periods' ? <PeriodCompare session={session} />
        : view === 'history' ? <ItemHistoryView session={session} />
        : <VendorCostChanges session={session} />}
    </section>
  )
}

const DIRECTION_CHIPS = [['up', 'Went up'], ['down', 'Went down'], ['all', 'Both']]

function VendorCostChanges({ session }) {
  const [searchText, setSearchText] = useState('')
  const search = useDebounced(searchText.trim())
  const [vendor, setVendor] = useState('')
  const [vendors, setVendors] = useState([])
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [direction, setDirection] = usePersistedView('inventory-cost-changes-direction', 'all')
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [pdfBusy, setPdfBusy] = useState(false)

  useEffect(() => {
    fetchInventoryVendors(session?.token).then(res => { if (res.ok) setVendors((res.vendors || []).filter(v => !Number(v.pos_deleted))) })
  }, [session?.token])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    fetchCostChanges(session?.token, { from, to, search, vendor, direction }).then(res => {
      if (cancelled) return
      setLoading(false)
      if (!res.ok) { setError(res.error || 'Could not load cost changes.'); setRows([]); return }
      setError('')
      setRows(res.changes || [])
    })
    return () => { cancelled = true }
  }, [session?.token, from, to, search, vendor, direction])

  const vendorName = vendors.find(v => String(v.pos_vendor_id) === vendor)?.name || ''
  const ups = rows.filter(r => Number(r.change_unit) > 0).length

  async function downloadPdf() {
    setPdfBusy(true)
    const res = await downloadReportPdf('costChanges', { rows, from, to, search, vendorName, directionLabel: DIRECTION_CHIPS.find(([id]) => id === direction)?.[1] })
    setPdfBusy(false)
    if (!res.ok) setError(res.error)
  }

  return (
    <div className="pc-cost">
      <p className="pc-intro">
        Every item whose invoice price changed from the previous invoice by the same vendor — the list to talk to a company about.
        Prices are compared per unit (case cost ÷ case count) before free cases, so a different pack size doesn't count as a change.
      </p>
      <div className="pc-toolbar">
        <label className="drp-field"><span>Vendor</span>
          <select value={vendor} onChange={e => setVendor(e.target.value)}>
            <option value="">All vendors</option>
            {vendors.map(v => <option key={v.pos_vendor_id} value={String(v.pos_vendor_id)}>{v.name}</option>)}
          </select>
        </label>
        <label className="drp-field pc-search"><span>Search</span>
          <input type="search" value={searchText} onChange={e => setSearchText(e.target.value)} placeholder="Invoice #, item, UPC or item code" />
        </label>
        <div className="drp-field"><span>Received</span><DateRangePicker from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t) }} /></div>
        <div className="pc-chips">
          {DIRECTION_CHIPS.map(([id, label]) => (
            <button key={id} type="button" className={direction === id ? 'active' : ''} onClick={() => setDirection(id)}>{label}</button>
          ))}
        </div>
        <PdfButton busy={pdfBusy} disabled={loading || !rows.length} onClick={downloadPdf} />
      </div>
      {!loading && rows.length > 0 && <div className="pc-summary">{rows.length} change{rows.length === 1 ? '' : 's'} · <span className="pc-up">{ups} up</span> · <span className="pc-down">{rows.length - ups} down</span></div>}
      {error && <div className="inv-alert">{error}</div>}
      <div className="inv-table-wrap">
        <table className="inv-table">
          <thead>
            <tr><th>Item</th><th>Vendor</th><th>Before</th><th>Now</th><th>Unit price</th><th>Change</th></tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan="6">Loading…</td></tr>}
            {!loading && rows.map(r => {
              const up = Number(r.change_unit) > 0
              return (
                <tr key={r.line_id}>
                  <td><ItemLink upc={r.product_upc}>{r.description || '—'}</ItemLink><small>{[r.item_code, r.product_upc, r.department].filter(Boolean).join(' · ')}</small></td>
                  <td>{r.vendor_name || '—'}</td>
                  <td><strong>{money(r.prev_case_cost)}</strong> <small className="pc-inline">/ case of {qty(r.prev_case_count)}</small><small>#{r.prev_invoice_number} · {dateUS(r.prev_received_date)}</small></td>
                  <td><strong>{money(r.case_cost)}</strong> <small className="pc-inline">/ case of {qty(r.case_count)}</small><small>#{r.invoice_number} · {dateUS(r.received_date)}</small></td>
                  <td>{arrow(r.prev_unit_price, r.unit_price)}</td>
                  <td className={up ? 'pc-up' : 'pc-down'}>
                    <strong>{up ? '+' : ''}{r.change_pct == null ? '—' : `${Number(r.change_pct).toFixed(1)}%`}</strong>
                    {r.change_case != null && <small>{up ? '+' : '−'}{money(Math.abs(r.change_case))} a case</small>}
                  </td>
                </tr>
              )
            })}
            {!loading && !rows.length && <tr><td colSpan="6">{search || vendor || from ? 'No cost changes for this search.' : 'No cost changes yet — they show once an item has been received on two invoices from the same vendor at different prices.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ── Vendor comparison: same product, different vendor ─────────────────────────
const COMPARE_CHIPS = [['diff', 'Different price'], ['up', 'Paid more'], ['down', 'Paid less'], ['all', 'All']]

function VendorLabel({ name, primary }) {
  return <>{name || '—'}{primary && <span className="pc-primary" title="Primary vendor for this item in Markt POS">PRIMARY</span>}</>
}

function VendorComparison({ session }) {
  const [searchText, setSearchText] = useState('')
  const search = useDebounced(searchText.trim())
  const [vendor, setVendor] = useState('')
  const [vendorB, setVendorB] = useState('')   // "Compare with": both set = head-to-head
  const [h2hSide, setH2hSide] = useState('all')
  const [h2hSource, setH2hSource] = useState('invoices')   // 'invoices' | 'pos' (Markt POS vendor lists, no invoices)
  const [h2hRows, setH2hRows] = useState([])
  const [vendors, setVendors] = useState([])
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [direction, setDirection] = usePersistedView('inventory-vendor-compare-direction', 'diff')
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [pdfBusy, setPdfBusy] = useState(false)

  useEffect(() => {
    fetchInventoryVendors(session?.token).then(res => { if (res.ok) setVendors((res.vendors || []).filter(v => !Number(v.pos_deleted))) })
  }, [session?.token])

  const h2h = !!(vendor && vendorB && vendor !== vendorB)
  // Head-to-head: every item both vendors have been bought from, each vendor's latest price side by side.
  useEffect(() => {
    if (!h2h) { setH2hRows([]); return }
    let cancelled = false
    setLoading(true)
    const load = h2hSource === 'pos'
      ? fetchVendorComparePos(session?.token, { a: vendor, b: vendorB, search }).then(res => (res.ok ? { ok: true, rows: (res.rows || []).filter(r => r.a.unit_price != null && r.b.unit_price != null) } : res))
      : fetchVendorPrices(session?.token, { since: from, vendor, search, min: 2 })
    load.then(res => {
      if (cancelled) return
      if (res.ok && h2hSource === 'pos') { setLoading(false); setError(''); setH2hRows(res.rows); return }
      setLoading(false)
      if (!res.ok) { setError(res.error || 'Could not load the vendor comparison.'); setH2hRows([]); return }
      setError('')
      const pick = (r, id) => (r.vendors || []).find(v => String(v.vendor_pos_id) === id)
      setH2hRows((res.rows || []).map(r => ({ ...r, a: pick(r, vendor), b: pick(r, vendorB) })).filter(r => r.a && r.b))
    })
    return () => { cancelled = true }
  }, [session?.token, h2h, vendor, vendorB, from, search, h2hSource])

  useEffect(() => {
    if (h2h) return
    let cancelled = false
    setLoading(true)
    fetchCostChanges(session?.token, { from, to, search, vendor, direction, compare: 'vendors' }).then(res => {
      if (cancelled) return
      setLoading(false)
      if (!res.ok) { setError(res.error || 'Could not load the vendor comparison.'); setRows([]); return }
      setError('')
      setRows(res.changes || [])
    })
    return () => { cancelled = true }
  }, [session?.token, from, to, search, vendor, direction])

  const vendorName = vendors.find(v => String(v.pos_vendor_id) === vendor)?.name || ''
  const more = rows.filter(r => Number(r.change_unit) >= 0.005).length
  const less = rows.filter(r => Number(r.change_unit) <= -0.005).length
  const nameB = vendors.find(v => String(v.pos_vendor_id) === vendorB)?.name || 'Vendor B'
  const aName = vendorName || 'Vendor A'
  const h2hShown = h2hRows.filter(r => {
    const d = r.a.unit_price - r.b.unit_price
    return h2hSide === 'a' ? d <= -0.005 : h2hSide === 'b' ? d >= 0.005 : true
  })
  const aCheaper = h2hRows.filter(r => r.a.unit_price - r.b.unit_price <= -0.005).length
  const bCheaper = h2hRows.filter(r => r.a.unit_price - r.b.unit_price >= 0.005).length

  async function downloadPdf() {
    setPdfBusy(true)
    const res = await downloadReportPdf('vendorCompare', { rows, from, to, search, vendorName, directionLabel: COMPARE_CHIPS.find(([id]) => id === direction)?.[1] })
    setPdfBusy(false)
    if (!res.ok) setError(res.error)
  }

  return (
    <div className="pc-cost">
      <p className="pc-intro">
        Items received from one vendor that were last bought from a different vendor — what this vendor charged compared with
        the other one, and which of them is the item's primary vendor in Markt POS. Compared per unit (case cost ÷ case count), before free cases.
      </p>
      <div className="pc-toolbar">
        <label className="drp-field"><span>Received from</span>
          <select value={vendor} onChange={e => setVendor(e.target.value)}>
            <option value="">All vendors</option>
            {vendors.map(v => <option key={v.pos_vendor_id} value={String(v.pos_vendor_id)}>{v.name}</option>)}
          </select>
        </label>
        <label className="drp-field"><span>Compare with</span>
          <select value={vendorB} onChange={e => setVendorB(e.target.value)}>
            <option value="">— pick a second vendor —</option>
            {vendors.filter(v => String(v.pos_vendor_id) !== vendor).map(v => <option key={v.pos_vendor_id} value={String(v.pos_vendor_id)}>{v.name}</option>)}
          </select>
        </label>
        <label className="drp-field pc-search"><span>Search</span>
          <input type="search" value={searchText} onChange={e => setSearchText(e.target.value)} placeholder="Invoice #, item, UPC or item code" />
        </label>
        <div className="drp-field"><span>Received</span><DateRangePicker from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t) }} /></div>
        {h2h && (
          <div className="pc-chips" title="Where the prices come from">
            {[['invoices', 'From invoices'], ['pos', 'Markt POS vendor lists']].map(([id, label]) => (
              <button key={id} type="button" className={h2hSource === id ? 'active' : ''} onClick={() => setH2hSource(id)}>{label}</button>
            ))}
          </div>
        )}
        {h2h ? (
          <div className="pc-chips">
            {[['all', 'All'], ['a', `${aName} cheaper`], ['b', `${nameB} cheaper`]].map(([id, label]) => (
              <button key={id} type="button" className={h2hSide === id ? 'active' : ''} onClick={() => setH2hSide(id)}>{label}</button>
            ))}
          </div>
        ) : (
          <div className="pc-chips">
            {COMPARE_CHIPS.map(([id, label]) => (
              <button key={id} type="button" className={direction === id ? 'active' : ''} onClick={() => setDirection(id)}>{label}</button>
            ))}
          </div>
        )}
        {!h2h && <PdfButton busy={pdfBusy} disabled={loading || !rows.length} onClick={downloadPdf} />}
      </div>
      {h2h && (
        <>
          {!loading && <div className="pc-summary">{h2hRows.length} item{h2hRows.length === 1 ? '' : 's'} {h2hSource === 'pos' ? 'listed by' : 'bought from'} both · <span className="pc-down">{aCheaper} cheaper at {aName}</span> · <span className="pc-down">{bCheaper} cheaper at {nameB}</span> · {h2hSource === 'pos' ? 'cost from each vendor\'s list in Markt POS (no invoices needed), per unit' : 'latest invoice price from each vendor, per unit'}</div>}
          {error && <div className="inv-alert">{error}</div>}
          <div className="inv-table-wrap">
            <table className="inv-table">
              <thead><tr><th>Item</th><th>{aName}</th><th>{nameB}</th><th>Cheaper</th></tr></thead>
              <tbody>
                {loading && <tr><td colSpan="4">Loading…</td></tr>}
                {!loading && h2hShown.map(r => {
                  const d = r.a.unit_price - r.b.unit_price
                  const aWins = d <= -0.005, bWins = d >= 0.005
                  const cell = (v, win) => (
                    <td className={win ? 'pc-down' : ''}>
                      <strong>{money(v.unit_price)} <small className="pc-inline">a unit</small>{v.is_primary && <span className="pc-primary" title="Primary vendor for this item in Markt POS">PRIMARY</span>}</strong>
                      <small>{v.case_cost != null ? `${money(v.case_cost)} / case of ${qty(v.case_count)}` : 'Markt POS vendor list'}</small>
                      {v.invoice_number ? <small>#{v.invoice_number} · {dateUS(v.received_date)}</small> : (v.vendor_code ? <small>vendor code {v.vendor_code}</small> : null)}
                    </td>
                  )
                  return (
                    <tr key={r.product_upc}>
                      <td><ItemLink upc={r.product_upc}>{r.description || '—'}</ItemLink><small>{[r.item_code, r.product_upc, r.department].filter(Boolean).join(' · ')}</small></td>
                      {cell(r.a, aWins)}{cell(r.b, bWins)}
                      <td>{aWins || bWins ? <><strong>{aWins ? aName : nameB}</strong><small>by {money(Math.abs(d))} a unit{(() => { const lo = Math.min(r.a.unit_price, r.b.unit_price); return lo > 0 ? ` (${(Math.abs(d) / lo * 100).toFixed(1)}%)` : '' })()}</small></> : 'Same price'}</td>
                    </tr>
                  )
                })}
                {!loading && !h2hShown.length && <tr><td colSpan="4">{h2hRows.length ? 'Nothing for this filter.' : 'No item has been received from both of these vendors yet.'}</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
      {!h2h && <>
      {!loading && rows.length > 0 && <div className="pc-summary">{rows.length} item{rows.length === 1 ? '' : 's'} · <span className="pc-up">{more} cost more</span> · <span className="pc-down">{less} cost less</span> than the other vendor</div>}
      {error && <div className="inv-alert">{error}</div>}
      <div className="inv-table-wrap">
        <table className="inv-table">
          <thead>
            <tr><th>Item</th><th>This invoice</th><th>Other vendor (last bought)</th><th>Unit price</th><th>Difference</th></tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan="5">Loading…</td></tr>}
            {!loading && rows.map(r => {
              const diff = Number(r.change_unit)
              const cls = diff >= 0.005 ? 'pc-up' : diff <= -0.005 ? 'pc-down' : ''
              return (
                <tr key={r.line_id}>
                  <td><ItemLink upc={r.product_upc}>{r.description || '—'}</ItemLink><small>{[r.item_code, r.product_upc, r.department].filter(Boolean).join(' · ')}</small></td>
                  <td><strong><VendorLabel name={r.vendor_name} primary={r.is_primary} /></strong><small>{money(r.case_cost)} / case of {qty(r.case_count)}</small><small>#{r.invoice_number} · {dateUS(r.received_date)}</small></td>
                  <td><strong><VendorLabel name={r.other_vendor_name} primary={r.other_is_primary} /></strong><small>{money(r.other_case_cost)} / case of {qty(r.other_case_count)}</small><small>#{r.other_invoice_number} · {dateUS(r.other_received_date)}</small></td>
                  <td className={cls}>{money(r.unit_price)} <small className="pc-inline">vs {money(r.other_unit_price)}</small></td>
                  <td className={cls}>
                    <strong>{cls ? `${diff > 0 ? '+' : '−'}${money(Math.abs(diff))}` : 'Same'}</strong>
                    {cls && r.change_pct != null && <small>{diff > 0 ? '+' : ''}{Number(r.change_pct).toFixed(1)}% a unit</small>}
                  </td>
                </tr>
              )
            })}
            {!loading && !rows.length && <tr><td colSpan="5">{search || vendor || from ? 'Nothing for this search.' : 'Nothing yet — items show here once the same item has been received from two different vendors.'}</td></tr>}
          </tbody>
        </table>
      </div>
      </>}
    </div>
  )
}

const KIND_CHIPS = [['retail', 'Retail'], ['cost', 'Cost'], ['all', 'Both']]

function PosPriceHistory({ session }) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [searchText, setSearchText] = useState('')
  const search = useDebounced(searchText.trim(), 250)
  const [kind, setKind] = usePersistedView('inventory-price-history-kind', 'all')
  const [rows, setRows] = useState([])
  const [since, setSince] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [pdfBusy, setPdfBusy] = useState(false)
  const [invoice, setInvoice] = useState('')
  const [invoiceList, setInvoiceList] = useState([])
  useEffect(() => {
    fetchReceivingInvoices(session?.token).then(r => { if (r.ok) setInvoiceList((r.invoices || []).filter(i => !i.deleted_at)) })
  }, [session?.token])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    fetchPriceChanges(session?.token, { from, to: to || (from ? from : ''), search, kind, invoiceId: invoice }).then(res => {
      if (cancelled) return
      setLoading(false)
      if (!res.ok) { setError(res.error || 'Could not load price changes.'); setRows([]); return }
      setError('')
      setRows(res.changes || [])
      setSince(res.trackingSince)
    })
    return () => { cancelled = true }
  }, [session?.token, from, to, search, kind, invoice])

  async function downloadPdf() {
    setPdfBusy(true)
    const res = await downloadReportPdf('posChanges', { rows, from, to: to || from, search, kindLabel: KIND_CHIPS.find(([id]) => id === kind)?.[1] })
    setPdfBusy(false)
    if (!res.ok) setError(res.error)
  }

  return (
    <>
      <p className="pc-intro">
        Every retail or cost change the Markt POS sync has noticed{since ? `, recorded since ${dateUS(since)}` : ''}.
        Changes made before tracking started are not known.
      </p>
      <div className="pc-toolbar">
        <label className="drp-field pc-search"><span>Search</span>
          <input type="search" value={searchText} onChange={e => setSearchText(e.target.value)} placeholder="Item, UPC or item code" />
        </label>
        <label className="drp-field"><span>Invoice #</span>
          <select value={invoice} onChange={e => setInvoice(e.target.value)}>
            <option value="">All invoices</option>
            {invoiceList.map(i => <option key={i.id} value={String(i.id)}>#{i.invoice_number || '—'} · {dateUS(i.receiving_date)} · {i.vendor_name || 'Vendor'}</option>)}
          </select>
        </label>
        <div className="drp-field"><span>Dates</span><DateRangePicker from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t) }} /></div>
        <div className="pc-chips">
          {KIND_CHIPS.map(([id, label]) => (
            <button key={id} type="button" className={kind === id ? 'active' : ''} onClick={() => setKind(id)}>{label}</button>
          ))}
        </div>
        <PdfButton busy={pdfBusy} disabled={loading || !rows.length} onClick={downloadPdf} />
      </div>
      {error && <div className="inv-alert">{error}</div>}
      <div className="inv-table-wrap">
        <table className="inv-table">
          <thead>
            <tr><th>Noticed</th><th>Item</th><th>Retail</th><th>Cost</th><th>Margin</th></tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan="5">Loading…</td></tr>}
            {!loading && rows.map(r => {
              const before = margin(r.old_retail, r.old_cost)
              const after = margin(r.new_retail, r.new_cost)
              return (
                <tr key={r.id}>
                  <td>{dateUS(r.detected_at)}<small>{String(r.detected_at || '').slice(11, 16)}</small></td>
                  <td><ItemLink upc={r.product_upc}>{r.description || '—'}</ItemLink><small>{[r.item_code, r.product_upc, r.department_name].filter(Boolean).join(' · ')}</small></td>
                  <td>{Number(r.retail_changed) ? arrow(r.old_retail, r.new_retail) : money(r.new_retail)}</td>
                  <td>{Number(r.cost_changed) ? arrow(r.old_cost, r.new_cost) : money(r.new_cost)}</td>
                  <td>{pct(before)} → <strong className={after !== null && after < 30 ? 'inv-margin-low' : undefined}>{pct(after)}</strong></td>
                </tr>
              )
            })}
            {!loading && !rows.length && <tr><td colSpan="5">No price changes recorded{from || search ? ' for this filter' : ' yet — they appear after the next Markt POS sync that sees a change'}.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  )
}
