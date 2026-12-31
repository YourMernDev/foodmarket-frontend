import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import DataTable, { useTableColumns } from './DataTable.jsx'
import { fetchReceipts, fetchReceipt, fetchReceiptCustomerEmail, emailReceipt, loadReceiptTexts, refreshReceipts, fetchReceiptProducts } from '../api.js'
import TimeSelect from './TimeSelect.jsx'
import { formatMoney } from '../format.js'
import { useDismiss } from '../useDismiss.js'
import ReceiptProductFilter from './ReceiptProductFilter.jsx'
import DateRangePicker from './DateRangePicker.jsx'

// Receipts — a read-only copy of Markt POS's Balancing → Electronic Journal
// (staff-api/pos-receipts.php). Times are the store's own clock, as the POS gives them.

const money = v => (v < 0 ? `-${formatMoney(-v)}` : formatMoney(v))
// Markt POS gives 601101XXXXXX1354. Older saved rows were cut to the first 6 digits.
const cardText = c => {
  if (!c) return ''
  const last = /X(\d{4})$/i.exec(String(c))
  return last ? `Card •••• ${last[1]}` : `Card ${String(c).replace(/X+$/i, '')}…`
}

function ymd(d) {
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
function addDays(s, n) {
  const [y, m, d] = s.split('-').map(Number)
  return ymd(new Date(y, m - 1, d + n))
}
const todayYmd = () => ymd(new Date())

const RANGES = [
  { id: 'today', label: 'Today', get: () => [todayYmd(), todayYmd()] },
  { id: 'yesterday', label: 'Yesterday', get: () => { const y = addDays(todayYmd(), -1); return [y, y] } },
  { id: 'week', label: 'Last 7 days', get: () => [addDays(todayYmd(), -6), todayYmd()] },
  { id: 'month', label: 'This month', get: () => [todayYmd().slice(0, 8) + '01', todayYmd()] },
]

// "2026-12-06 10:02:54" (store time) → "10:02 AM" / "Dec 6, 10:02 AM"
export function fmtTime(s, withDate) {
  if (!s) return '—'
  const [date, time = '00:00'] = s.replace('T', ' ').split(' ')
  let [h, mi] = time.split(':').map(Number)
  const ap = h >= 12 ? 'PM' : 'AM'
  h = h % 12 || 12
  const t = `${h}:${String(mi).padStart(2, '0')} ${ap}`
  if (!withDate) return t
  const [y, m, d] = date.split('-').map(Number)
  return `${new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${t}`
}
function fmtDay(s) {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
}
function ago(iso) {
  if (!iso) return null
  const sec = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (sec < 60) return 'just now'
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`
  if (sec < 86400) return `${Math.round(sec / 3600)} hr ago`
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export function TenderList({ tenders, last4 }) {
  if (!tenders?.length) return <span className="rcp-muted">—</span>
  return (
    <span className="rcp-tenders">
      {tenders.map(t => <span key={t.code} className={`rcp-tender rcp-t-${t.code.toLowerCase()}`} title={t.code}>{t.name}</span>)}
      {last4 && <span className="rcp-last4" title="Card number as Markt POS keeps it">{cardText(last4)}</span>}
    </span>
  )
}

function StatusBadge({ r }) {
  if (r.canceled) return <span className="rcp-badge rcp-badge-void">Canceled</span>
  if (r.total < 0) return <span className="rcp-badge rcp-badge-return">Return</span>
  return null
}

// The printed receipt, with lines that match the search highlighted.
function ReceiptPaper({ text, words }) {
  const lines = (text || '').split('\n')
  const hit = line => words.length > 0 && words.some(w => line.toLowerCase().includes(w))
  return (
    <pre className="rcp-paper">
      {lines.map((line, i) => <span key={i} className={hit(line) ? 'rcp-hit' : undefined}>{line || ' '}{'\n'}</span>)}
    </pre>
  )
}

// The branded receipt (server-made html, the same one the customer gets by email),
// in an iframe sized to its content.
export function BrandedReceipt({ html, frameRef }) {
  const [height, setHeight] = useState(600)
  function fit() {
    const doc = frameRef.current?.contentDocument
    if (doc?.body) setHeight(doc.documentElement.scrollHeight + 4)
  }
  return <iframe ref={frameRef} title="Receipt" className="rcp-frame" srcDoc={html} style={{ height }} onLoad={() => { fit(); setTimeout(fit, 300) }} />
}

const newKey = () => (crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`).replace(/[^A-Za-z0-9-]/g, '')

// "Email to customer": prefilled from the POS customer's email when the sale has a customer.
function EmailReceipt({ session, receipt, history, toast, onSent }) {
  const [open, setOpen] = useState(false)
  const [to, setTo] = useState('')
  const [message, setMessage] = useState('')
  const [lookup, setLookup] = useState(null) // { loading, matches, error }
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const keyRef = useRef(newKey())
  function start() {
    setOpen(true); setError(''); keyRef.current = newKey()
    if (receipt.customer_name && !lookup) {
      setLookup({ loading: true })
      fetchReceiptCustomerEmail(session.token, receipt.id).then(res => {
        const matches = res.ok ? res.matches : []
        setLookup({ loading: false, matches, error: res.ok ? '' : res.error })
        if (matches.length === 1) setTo(t => t || matches[0])
      })
    }
  }
  async function send(e) {
    e.preventDefault()
    if (sending) return
    setSending(true); setError('')
    const res = await emailReceipt(session.token, receipt.id, { to: to.trim(), message: message.trim(), key: keyRef.current })
    setSending(false)
    if (!res.ok) { setError(res.error); return }
    toast?.success?.(`Receipt emailed to ${to.trim()}`)
    setOpen(false); setTo(''); setMessage('')
    onSent()
  }
  const sentList = (history || []).filter(h => h.status === 'sent')
  return (
    <div className="rcp-email">
      {sentList.length > 0 && (
        <div className="rcp-email-history">
          {sentList.slice(0, 3).map((h, i) => <div key={i}>✓ Emailed to <b>{h.to_email}</b> · {new Date(h.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}{h.sent_by ? ` by ${h.sent_by}` : ''}</div>)}
        </div>
      )}
      {!open ? (
        <button type="button" className="rcp-btn rcp-btn-primary" onClick={start}>✉ Email to customer</button>
      ) : (
        <form className="rcp-email-form" onSubmit={send}>
          <label>
            <span>Customer email</span>
            <input type="email" required autoFocus value={to} onChange={e => setTo(e.target.value)} placeholder="name@example.com" />
          </label>
          {lookup?.loading && <small className="rcp-muted">Looking up {receipt.customer_name} in Markt POS…</small>}
          {lookup && !lookup.loading && receipt.customer_name && (
            lookup.matches?.length > 1
              ? <div className="rcp-email-picks">{lookup.matches.map(m => <button key={m} type="button" className="rcp-chip" onClick={() => setTo(m)}>{m}</button>)}</div>
              : !lookup.matches?.length && <small className="rcp-muted">{lookup.error || `No email saved for ${receipt.customer_name} in Markt POS — type it in.`}</small>
          )}
          <label>
            <span>Message (optional)</span>
            <textarea rows={2} maxLength={600} value={message} onChange={e => setMessage(e.target.value)} placeholder="Thank you for shopping with us! Here is your receipt." />
          </label>
          {error && <div className="rcp-alert">⚠ {error}</div>}
          <div className="rcp-email-actions">
            <button type="submit" className="rcp-btn rcp-btn-primary" disabled={sending || !to.trim()}>{sending ? 'Sending…' : 'Send receipt'}</button>
            <button type="button" className="rcp-btn" onClick={() => setOpen(false)} disabled={sending}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  )
}

const NO_WORDS = []
export function ReceiptDrawer({ session, id, words = NO_WORDS, onClose, toast }) {
  const [state, setState] = useState({ loading: true })
  const [view, setView] = useState('receipt') // receipt | text
  const [reloadKey, setReloadKey] = useState(0)
  const frameRef = useRef(null)
  useEffect(() => {
    let live = true
    if (!reloadKey) setState({ loading: true })
    fetchReceipt(session.token, id, words.join('|')).then(res => { if (live) setState({ loading: false, ...res }) })
    return () => { live = false }
  }, [session.token, id, words, reloadKey])
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const r = state.receipt
  return createPortal(
    <div className="inv-drawer-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="inv-drawer rcp-drawer" role="dialog" aria-label="Receipt">
        <div className="inv-drawer-header">
          <div>
            <h3 style={{ margin: 0 }}>{r ? money(r.total) : 'Receipt'} {r && <StatusBadge r={r} />}</h3>
            {r && <div className="rcp-drawer-sub">{fmtTime(r.receipt_at, true)} · Cashier {r.employee_name || '—'}</div>}
          </div>
          <button type="button" className="inv-drawer-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="rcp-drawer-body">
          {state.loading && <div className="rcp-muted">Loading receipt…</div>}
          {!state.loading && !state.ok && <div className="rcp-alert">⚠ {state.error}</div>}
          {r && (
            <>
              <dl className="rcp-facts">
                <div><dt>Payment</dt><dd><TenderList tenders={r.tenders} last4={r.card_last4} /></dd></div>
                <div><dt>Customer</dt><dd>{r.customer_name || <span className="rcp-muted">No customer on this sale</span>}</dd></div>
                {r.item_count !== null && <div><dt>Items</dt><dd>{r.item_count}</dd></div>}
                {r.entry_method && <div><dt>Card read</dt><dd>{r.entry_method}</dd></div>}
                {r.auth_code && <div><dt>Approval code</dt><dd>{r.auth_code}</dd></div>}
              </dl>
              {state.warning && <div className="rcp-alert">⚠ {state.warning}</div>}
              {r.text && (
                <div className="rcp-view-switch" role="tablist" aria-label="Receipt view">
                  <button type="button" role="tab" aria-selected={view === 'receipt'} className={view === 'receipt' ? 'active' : ''} onClick={() => setView('receipt')}>Receipt</button>
                  <button type="button" role="tab" aria-selected={view === 'text'} className={view === 'text' ? 'active' : ''} onClick={() => setView('text')}>POS printout</button>
                </div>
              )}
              {r.text && view === 'receipt' && state.html && <BrandedReceipt html={state.html} frameRef={frameRef} />}
              {r.text && view === 'text' && <ReceiptPaper text={r.text} words={words} />}
              {!r.text && !state.warning && <div className="rcp-muted">Markt POS has no printed receipt for this sale.</div>}
              {r.text && (
                <div className="rcp-drawer-actions">
                  <button type="button" className="rcp-btn" onClick={() => { setView('receipt'); setTimeout(() => frameRef.current?.contentWindow?.print(), 50) }}>🖨 Print</button>
                  <span className="rcp-muted rcp-small">POS receipt id {r.id}</span>
                </div>
              )}
              {r.text && state.canEmail && !r.canceled && (
                <EmailReceipt session={session} receipt={r} history={state.emails} toast={toast} onSent={() => setReloadKey(k => k + 1)} />
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}

function MoreFilters({ data, filters, setFilters }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useDismiss(ref, open, () => setOpen(false))
  const count = ['min', 'max'].filter(k => filters[k] !== '').length
  return (
    <div className="rcp-more" ref={ref}>
      <button type="button" className={`rcp-btn ${count ? 'rcp-btn-on' : ''}`} onClick={() => setOpen(o => !o)}>Amount{count ? ` · ${count}` : ''} ▾</button>
      {open && (
        <div className="rcp-more-pop">
          <label>From $<input type="number" step="0.01" inputMode="decimal" value={filters.min} onChange={e => setFilters(f => ({ ...f, min: e.target.value }))} /></label>
          <label>To $<input type="number" step="0.01" inputMode="decimal" value={filters.max} onChange={e => setFilters(f => ({ ...f, max: e.target.value }))} /></label>
          {count > 0 && <button type="button" className="rcp-link" onClick={() => setFilters(f => ({ ...f, min: '', max: '' }))}>Clear amount</button>}
          {data?.tenders?.length > 0 && <small className="rcp-muted">Tip: type a total like 24.95 in the search box to find one sale.</small>}
        </div>
      )}
    </div>
  )
}

export default function ReceiptsTab({ session, toast }) {
  const [range, setRange] = useState(() => RANGES[0].get())
  const [rangeId, setRangeId] = useState('today')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [filters, setFilters] = useState({ employee: '', tender: '', status: 'all', min: '', max: '', sort: '' })
  const [data, setData] = useState(null)
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [openId, setOpenId] = useState(null)
  const [products, setProducts] = useState([])
  const [card, setCard] = useState('')
  const [times, setTimes] = useState({ tfrom: '', tto: '' })
  const [textJob, setTextJob] = useState(null) // { left, done } while loading receipt text
  const [refreshing, setRefreshing] = useState(false)
  const jobStop = useRef(false)
  const reqId = useRef(0)
  const [from, to] = range

  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t) }, [search])

  const params = useMemo(() => ({ from, to, q, ...filters, ...times, card: card.length === 4 ? card : '', upcs: products.map(p => p.upc).join(',') }), [from, to, q, filters, times, card, products])
  const searchProducts = useCallback(text => fetchReceiptProducts(session.token, text), [session.token])
  const load = useCallback(async (offset = 0) => {
    const my = ++reqId.current
    if (!offset) setLoading(true)
    const res = await fetchReceipts(session.token, { ...params, offset })
    if (my !== reqId.current) return
    setLoading(false)
    if (!res.ok) { setError(res.error); if (!offset) { setData(null); setItems([]) } return }
    setError('')
    setData(res)
    setItems(prev => (offset ? [...prev, ...res.items] : res.items))
  }, [session.token, params])
  useEffect(() => { load(0) }, [load])
  useEffect(() => () => { jobStop.current = true }, [])

  function pickRange(r) { setRangeId(r.id); setRange(r.get()) }
  function setFrom(v) { if (!v) return; setRangeId(''); setRange(([, t]) => (v > t ? [v, v] : [v, t])) }
  function setTo(v) { if (!v) return; setRangeId(''); setRange(([f]) => (v < f ? [v, v] : [f, v])) }

  async function doRefresh() {
    setRefreshing(true)
    const res = await refreshReceipts(session.token, from, to)
    setRefreshing(false)
    if (!res.ok) { toast?.error?.(res.error || 'Could not reach Markt POS'); return }
    toast?.success?.('Updated from Markt POS')
    load(0)
  }

  async function loadTexts() {
    jobStop.current = false
    let left = (data?.chips?.n || 0) - (data?.chips?.with_text || 0)
    let done = 0
    let waits = 0
    setTextJob({ left, done })
    while (!jobStop.current && left > 0) {
      const res = await loadReceiptTexts(session.token, from, to)
      if (!res.ok) { toast?.error?.(res.error); break }
      done += res.done
      left = res.remaining
      setTextJob({ left, done, waiting: !!res.waitSec })
      if (res.waitSec) {
        if (++waits > 4) { toast?.error?.('Markt POS is busy — try “Load receipt text” again in a few minutes.'); break }
        await new Promise(r => setTimeout(r, res.waitSec * 1000))
      } else waits = 0
    }
    setTextJob(null)
    load(0)
  }

  const multiDay = from !== to
  // Lines to highlight on an opened receipt (printed names are cut short, so match the start).
  const words = useMemo(() => [...q.toLowerCase().split(/\s+/), ...products.map(p => (p.description || '').toLowerCase().slice(0, 18).trim())].filter(w => w.length > 1), [q, products])
  const cols = useTableColumns('pos-receipts', [
    { id: 'time', label: multiDay ? 'Date & time' : 'Time', locked: true, width: multiDay ? 150 : 100, nowrap: true, render: r => fmtTime(r.receipt_at, multiDay) },
    { id: 'total', label: 'Total', width: 100, align: 'right', nowrap: true, render: r => <strong className={r.canceled ? 'rcp-struck' : r.total < 0 ? 'rcp-neg' : ''}>{money(r.total)}</strong> },
    { id: 'payment', label: 'Payment', width: 210, render: r => <TenderList tenders={r.tenders} last4={r.card_last4} /> },
    { id: 'cashier', label: 'Cashier', width: 150, nowrap: true, render: r => r.employee_name || '—' },
    { id: 'customer', label: 'Customer', render: r => r.customer_name || <span className="rcp-muted">—</span> },
    { id: 'items', label: 'Items', width: 70, align: 'right', render: r => (r.item_count ?? <span className="rcp-muted" title="Open the receipt or load receipt text to see the item count">·</span>) },
    { id: 'status', label: 'Status', width: 100, render: r => <StatusBadge r={r} /> },
  ])

  const s = data?.summary
  const chips = data?.chips || {}
  const missingText = (chips.n || 0) - (chips.with_text || 0)
  const statusChips = [
    { id: 'all', label: 'All' },
    { id: 'customer', label: 'With a customer', n: chips.customer },
    { id: 'returns', label: 'Returns', n: chips.returns },
    { id: 'canceled', label: 'Canceled', n: chips.canceled },
  ]
  const filtered = filters.employee || filters.tender || filters.status !== 'all' || filters.min !== '' || filters.max !== '' || q || card || times.tfrom || times.tto || products.length > 0

  return (
    <div className="rcp-page">
      <div className="exp-head">
        <div className="exp-head-text">
          <h2>Receipts</h2>
          <p>Every sale from Markt POS (Balancing → Electronic Journal). Read only — nothing here changes the POS.</p>
        </div>
        <div className="rcp-sync">
          {data?.lastSync && <span className="rcp-muted rcp-small">Updated from Markt POS {ago(data.lastSync)}</span>}
          <button type="button" className="rcp-btn" onClick={doRefresh} disabled={refreshing}>{refreshing ? 'Checking…' : '↻ Check POS now'}</button>
        </div>
      </div>

      <div className="exp-filters rcp-panel">
        <div className="exp-filter-row rcp-when-row">
          <label className="drp-field"><span>Period</span>
            <select className="rcp-period" value={rangeId} onChange={e => pickRange(RANGES.find(r => r.id === e.target.value))}>
              {!rangeId && <option value="">Custom dates</option>}
              {RANGES.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          </label>
          <div className="drp-field"><span>Dates</span><DateRangePicker from={from} to={to} max={todayYmd()} presets={false} onChange={(f, t) => { if (!f) return pickRange(RANGES[0]); setRangeId(''); setRange([f, t || f]) }} /></div>
          <div className="drp-field rcp-time-field"><span>Time</span>
            <div className="rcp-times">
              <TimeSelect value={times.tfrom} onChange={v => setTimes(t => ({ ...t, tfrom: v }))} placeholder="Time from" />
              <em>-</em>
              <TimeSelect value={times.tto} onChange={v => setTimes(t => ({ ...t, tto: v }))} placeholder="Time to" />
            </div>
          </div>
          <label className="drp-field rcp-card-field"><span>Card last 4</span><input type="text" inputMode="numeric" maxLength={4} className="rcp-card4" value={card} onChange={e => setCard(e.target.value.replace(/\D/g, ''))} placeholder="1354" /></label>
        </div>
        <div className="exp-filter-row rcp-find-row">
          <div className="drp-field rcp-grow"><span>Product bought</span>
            <ReceiptProductFilter search={searchProducts} picked={products} onChange={setProducts} />
          </div>
          <label className="drp-field rcp-grow"><span>Search</span>
            <span className="rcp-search"><input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Customer, cashier, total, or item text" aria-label="Search receipts" /></span>
          </label>
        </div>
        <div className="exp-filter-row rcp-pick-row">
          <select value={filters.employee} onChange={e => setFilters(f => ({ ...f, employee: e.target.value }))} aria-label="Cashier">
            <option value="">All cashiers</option>
            {(data?.employees || []).map(e => <option key={e.name} value={e.name}>{e.name} ({e.n})</option>)}
          </select>
          <select value={filters.tender} onChange={e => setFilters(f => ({ ...f, tender: e.target.value }))} aria-label="Payment type">
            <option value="">All payment types</option>
            {(data?.tenders || []).map(t => <option key={t.code} value={t.code}>{t.name} ({t.n})</option>)}
          </select>
          <MoreFilters data={data} filters={filters} setFilters={setFilters} />
          <select value={filters.sort} onChange={e => setFilters(f => ({ ...f, sort: e.target.value }))} aria-label="Sort">
            <option value="">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="total">Highest total</option>
            <option value="total_asc">Lowest total</option>
          </select>
          {cols.menu}
        </div>
        <div className="exp-filter-row rcp-chips">
          {statusChips.map(c => (
            <button key={c.id} type="button" className={`rcp-chip ${filters.status === c.id ? 'active' : ''}`} onClick={() => setFilters(f => ({ ...f, status: c.id }))}>
              {c.label}{c.n !== undefined && <span>{c.n}</span>}
            </button>
          ))}
          {filtered && <button type="button" className="rcp-link" onClick={() => { setSearch(''); setQ(''); setProducts([]); setCard(''); setTimes({ tfrom: '', tto: '' }); setFilters({ employee: '', tender: '', status: 'all', min: '', max: '', sort: '' }) }}>Clear filters</button>}
        </div>
      </div>

      {s && (
        <div className="rcp-cards">
          {/* No sales total, average or receipt count here (user's choice). */}
          <div className={`rcp-card ${s.canceled ? 'rcp-card-warn' : ''}`}><span>Canceled</span><b>{s.canceled}</b><small>voided at the register</small></div>
        </div>
      )}

      {data?.warning && <div className="rcp-alert">⚠ {data.warning}</div>}
      {error && <div className="rcp-alert">⚠ {error}</div>}
      {loading && <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> {products.length ? 'Asking Markt POS which sales have that product (a long date range takes up to 30 seconds)' : 'Getting receipts'}{!products.length && to >= todayYmd() ? ' — checking Markt POS for new sales' : ''}…</div>}

      {(textJob || (missingText > 0 && (q || (!products.length && chips.n <= 3000)))) && (
        <div className={`rcp-textbar ${q && missingText > 0 ? 'rcp-textbar-warn' : ''}`}>
          {textJob ? (
            <>
              <span className="rcp-spinner" aria-hidden="true" />
              <span>{textJob.waiting ? 'Markt POS asked us to slow down — waiting a moment…' : 'Getting printed receipts from Markt POS…'} <b>{textJob.left.toLocaleString()}</b> left{textJob.done ? ` · ${textJob.done.toLocaleString()} done` : ''}</span>
              <button type="button" className="rcp-link" onClick={() => { jobStop.current = true }}>Stop</button>
            </>
          ) : (
            <>
              <span>
                {q ? <><b>Item search only looks inside receipts the portal has the printed text for</b> — some here don’t have it yet.</>
                  : <>Some receipts here don’t have their printed text saved yet (only needed for the item text box; “Product bought” works without it).</>}
                {' '}Takes about {Math.max(1, Math.round(missingText / 180))} min.
              </span>
              <button type="button" className="rcp-btn rcp-btn-primary" onClick={loadTexts}>Load receipt text</button>
            </>
          )}
        </div>
      )}

      <DataTable
        columns={cols.columns}
        rows={items}
        rowKey="id"
        selectedKey={openId}
        onRowClick={r => setOpenId(r.id)}
        rowClassName={r => (r.canceled ? 'is-inactive' : r.total < 0 ? 'is-warn' : '')}
        loading={loading && !items.length}
        className="orv-fixed"
        emptyMessage={filtered ? 'No receipts match that search.' : 'No receipts for these dates.'}
      />
      {data && items.length < data.total && (
        <div className="rcp-more-rows">
          <button type="button" className="rcp-btn" onClick={() => load(items.length)}>Show more</button>
        </div>
      )}

      {openId && <ReceiptDrawer session={session} id={openId} words={words} toast={toast} onClose={() => setOpenId(null)} />}
    </div>
  )
}
