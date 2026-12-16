import { useEffect, useState } from 'react'
import { fetchVendorPrices, fetchInventoryVendors } from '../api.js'
import { usePersistedView } from '../persistedView.js'
import { ItemHistoryProvider, ItemLink } from './PriceHistoryCompare.jsx'

// Inventory → Vendor Prices: for each item, the latest price every vendor charged on a
// received invoice, cheapest first. Compared per unit (case cost ÷ case count, before free cases).

const money = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? '—' : `$${Number(v).toFixed(2)}`)
const qty = v => String(Math.round(Number(v) * 100) / 100)
function dateUS(v) {
  const m = String(v || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/)
  return m ? `${m[2]}/${m[3]}/${m[1]}` : (v || '—')
}
function ymdAgo(days) {
  const d = new Date(); d.setDate(d.getDate() - days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

const WINDOWS = [['90', 'Last 90 days'], ['180', 'Last 6 months'], ['365', 'Last year'], ['all', 'Any time']]

// Extra cost of one case from vendor v over the cheapest vendor: the real case-cost difference when the
// case sizes match, otherwise the unit gap × v's case size.
function caseGap(v, cheap) {
  if (Number(v.case_count) === Number(cheap.case_count)) return Number(v.case_cost) - Number(cheap.case_cost)
  return (Number(v.unit_price) - Number(cheap.unit_price)) * Number(v.case_count || 1)
}

export default function VendorPriceCompare({ session }) {
  return <ItemHistoryProvider session={session}><Inner session={session} /></ItemHistoryProvider>
}

function Inner({ session }) {
  const [searchText, setSearchText] = useState('')
  const search = useDebounced(searchText.trim())
  const [vendor, setVendor] = useState('')
  const [vendors, setVendors] = useState([])
  const [department, setDepartment] = useState('')
  const [windowDays, setWindowDays] = usePersistedView('inventory-vendor-prices-window', '180')
  const [only, setOnly] = usePersistedView('inventory-vendor-prices-min', '2')
  const [rows, setRows] = useState([])
  const [departments, setDepartments] = useState([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [switchOnly, setSwitchOnly] = useState(false)

  useEffect(() => {
    fetchInventoryVendors(session?.token).then(res => { if (res.ok) setVendors((res.vendors || []).filter(v => !Number(v.pos_deleted))) })
  }, [session?.token])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    fetchVendorPrices(session?.token, { since: windowDays === 'all' ? '' : ymdAgo(Number(windowDays)), vendor, department, search, min: Number(only) }).then(res => {
      if (cancelled) return
      setLoading(false)
      if (!res.ok) { setError(res.error || 'Could not load vendor prices.'); setRows([]); return }
      setError('')
      setRows(res.rows || [])
      setTotal(res.total || 0)
      setDepartments(res.departments || [])
    })
    return () => { cancelled = true }
  }, [session?.token, windowDays, vendor, department, search, only])

  const overpaying = rows.filter(r => r.primary_over).length
  const shown = switchOnly && overpaying > 0 ? rows.filter(r => r.primary_over) : rows

  return (
    <section className="inv-panel">
      <div className="inv-panel-head pc-head"><h3>Vendor Prices</h3></div>
      <p className="pc-intro">
        The latest invoice price from every vendor, cheapest first. The biggest price differences are at the top.
        Price each = case cost ÷ case count, before free cases.
      </p>
      <div className="pc-toolbar">
        <label className="drp-field"><span>Bought from</span>
          <select value={vendor} onChange={e => setVendor(e.target.value)}>
            <option value="">All vendors</option>
            {vendors.map(v => <option key={v.pos_vendor_id} value={String(v.pos_vendor_id)}>{v.name}</option>)}
          </select>
        </label>
        <label className="drp-field"><span>Department</span>
          <select value={department} onChange={e => setDepartment(e.target.value)}>
            <option value="">All departments</option>
            {departments.map(d => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>
        <label className="drp-field"><span>Invoices from</span>
          <select value={windowDays} onChange={e => setWindowDays(e.target.value)}>
            {WINDOWS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label className="drp-field pc-search"><span>Search</span>
          <input type="search" value={searchText} onChange={e => setSearchText(e.target.value)} placeholder="Item, UPC or item code" />
        </label>
        <div className="pc-chips">
          <button type="button" className={only === '2' ? 'active' : ''} onClick={() => setOnly('2')}>2+ vendors</button>
          <button type="button" className={only === '1' ? 'active' : ''} onClick={() => setOnly('1')}>All items</button>
        </div>
      </div>
      {!loading && rows.length > 0 && (
        <div className="pc-summary vp-summary">
          <span>{total} item{total === 1 ? '' : 's'}{total > rows.length ? ` (first ${rows.length})` : ''}</span>
          {overpaying > 0 && (
            <button type="button" className={`vp-switch-btn${switchOnly ? ' active' : ''}`} aria-pressed={switchOnly} onClick={() => setSwitchOnly(v => !v)}>
              {overpaying} cheaper somewhere else than the primary vendor{switchOnly ? ' · show all' : ' · show only these'}
            </button>
          )}
        </div>
      )}
      {error && <div className="inv-alert">{error}</div>}
      <div className="inv-table-wrap">
        <table className="inv-table vp-table">
          <thead>
            <tr>
              <th>Item</th>
              <th><div className="vp-line"><span>Vendor</span><span>Price each</span><span>Case price</span><span>Last invoice</span></div></th>
              <th>What to do</th>
            </tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan="3">Loading…</td></tr>}
            {!loading && shown.map(r => (
              <tr key={r.product_upc}>
                <td className="vp-item">
                  <ItemLink upc={r.product_upc}>{r.description || '—'}</ItemLink>
                  <small>{[r.item_code, r.product_upc, r.department].filter(Boolean).join(' · ')}</small>
                </td>
                <td><VendorLines r={r} /></td>
                <td><Verdict r={r} /></td>
              </tr>
            ))}
            {!loading && !rows.length && <tr><td colSpan="3">{search || vendor || department ? 'Nothing matches these filters.' : 'No items have been received from two vendors in this time yet.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function VendorLines({ r }) {
  const cheap = r.vendors[0]
  const compare = r.vendor_count > 1
  return r.vendors.map(v => {
    const best = compare && Number(v.unit_price) - Number(cheap.unit_price) < 0.005
    return (
      <div key={`${v.vendor_pos_id}-${v.vendor_name}`} className={`vp-line${best ? ' best' : ''}`}>
        <div>
          <strong>{v.vendor_name || '—'}</strong>
          {v.is_primary && <span className="pc-primary" title="Primary vendor for this item in Markt POS">PRIMARY</span>}
        </div>
        <div>
          <strong className="vp-price">{money(v.unit_price)}</strong>
          {best && <span className="vp-tag best">Cheapest</span>}
          {compare && !best && v.over_cheapest_pct != null && <span className="vp-tag more">+{Number(v.over_cheapest_pct).toFixed(1)}%</span>}
        </div>
        <div>{money(v.case_cost)}<small>case of {qty(v.case_count)}</small></div>
        <div>{dateUS(v.received_date)}<small>#{v.invoice_number}</small></div>
      </div>
    )
  })
}

// One plain sentence per item: who to buy from and what it saves.
function Verdict({ r }) {
  if (r.vendor_count < 2) return <span className="vp-muted">Only one vendor</span>
  const cheap = r.vendors[0]
  const dear = r.vendors[r.vendors.length - 1]
  const primary = r.vendors.find(v => v.is_primary)
  if (Number(r.spread) < 0.005) return <span className="vp-muted">Same price from every vendor</span>
  if (r.primary_over && primary) {
    return (
      <div className="vp-verdict switch">
        <strong>Buy from {cheap.vendor_name}</strong>
        <b>Save {money(caseGap(primary, cheap))} a case</b>
        <small>{money(r.primary_over)} each less than your primary vendor</small>
      </div>
    )
  }
  return (
    <div className="vp-verdict">
      <strong>{primary ? 'Keep the primary vendor' : `Buy from ${cheap.vendor_name}`}</strong>
      <b>{primary ? 'It is the cheapest' : `Save ${money(caseGap(dear, cheap))} a case`}</b>
      <small>{dear.vendor_name} costs {money(caseGap(dear, cheap))} more a case</small>
    </div>
  )
}
