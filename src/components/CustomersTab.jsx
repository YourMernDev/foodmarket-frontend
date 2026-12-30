import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import DataTable, { useTableColumns } from './DataTable.jsx'
import { ReceiptDrawer, TenderList, fmtTime } from './ReceiptsTab.jsx'
import { fetchCustomers, fetchCustomer, refreshCustomers, loadOlderCustomerHistory, addCustomer, setCustomerPoints, fetchSignupLink, fetchPointReceipts, awardCustomerPoints, savePointsLater } from '../api.js'
import PointHistory, { fmtWhen } from './PointHistory.jsx'
import WalletCardTab, { CustomerWalletCard } from './WalletCardTab.jsx'

// Customers — copy of Markt POS customers + what they bought, from the portal's copy
// of POS receipts (/pos-customers). Staff can add a new customer; existing ones are never
// changed. Receipts only carry the customer's name, so purchases are matched by name;
// names shared by two customers are flagged.

const money = v => `${v < 0 ? '-' : ''}$${Math.abs(Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const fmtPhone = p => (p && /^\d{10}$/.test(p) ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : p || '')
function fmtDate(s, opts = { month: 'short', day: 'numeric', year: 'numeric' }) {
  if (!s) return ''
  const [y, m, d] = s.slice(0, 10).split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-US', opts)
}
function ago(iso) {
  if (!iso) return null
  const sec = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (sec < 60) return 'just now'
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`
  if (sec < 86400) return `${Math.round(sec / 3600)} hr ago`
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}
function daysAgo(s) {
  if (!s) return null
  const [y, m, d] = s.slice(0, 10).split('-').map(Number)
  const n = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(y, m - 1, d).getTime()) / 86400000)
  return n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`
}
const SharedName = () => <span className="cus-shared" title="Another customer has the same name, so some receipts under this name may be theirs">shared name</span>

function PointsField({ session, id, points, canEdit, toast, onSaved }) {
  const [value, setValue] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function save(e) {
    e.preventDefault()
    setSaving(true)
    setError('')
    const res = await setCustomerPoints(session.token, id, { points: value, expected: points ?? 0 })
    setSaving(false)
    if (!res.ok) { setError(res.error); return }
    setValue(null)
    if (res.warning) toast?.error?.(res.warning)
    else toast?.success?.('Points saved to Markt POS')
    onSaved()
  }
  if (value === null) {
    return (
      <>
        {points ?? <span className="rcp-muted">—</span>}
        {canEdit && <button type="button" className="rcp-link cus-points-edit" onClick={() => setValue(String(points ?? 0))}>Change</button>}
      </>
    )
  }
  return (
    <form className="cus-points" onSubmit={save}>
      <input className="form-input" type="number" min="0" max="1000000" step="1" required autoFocus value={value} onChange={e => setValue(e.target.value)} aria-label="Loyalty points" />
      <button type="submit" className="rcp-btn rcp-btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
      <button type="button" className="rcp-btn" disabled={saving} onClick={() => { setValue(null); setError('') }}>Cancel</button>
      {error && <div className="rcp-alert" role="alert">⚠ {error}</div>}
    </form>
  )
}

function AwardPoints({ session, id, toast, onSaved, entry, onDone }) {
  const [active, setActive] = useState(false)
  const [receipts, setReceipts] = useState(null)
  const [amount, setAmount] = useState('')
  const [time, setTime] = useState('')
  const [picked, setPicked] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function load() {
    setReceipts(null)
    const res = await fetchPointReceipts(session.token)
    if (!res.ok) { setError(res.error); setReceipts([]); return }
    if (res.warning) setError(res.warning)
    setReceipts(res.receipts)
  }
  // The box opens at once; receipts arrive behind it, so the total can be typed straight away.
  function start(total = '') { setActive(true); setAmount(total); setTime(''); setPicked(null); setError(''); load() }
  const close = () => { setActive(false); setPicked(null); setError(''); onDone?.() }
  useEffect(() => { if (entry) start(entry.amount.toFixed(2)) }, [entry]) // eslint-disable-line react-hooks/exhaustive-deps
  async function save(e) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const res = await awardCustomerPoints(session.token, id, { receipt_id: picked.id, entry_id: entry?.id })
    setBusy(false)
    if (!res.ok) { setError(res.error); return }
    close()
    if (res.warning) toast?.error?.(res.warning)
    else toast?.success?.(`Points added. New total: ${res.points}`)
    onSaved()
  }
  async function later() {
    setBusy(true)
    setError('')
    const res = await savePointsLater(session.token, id, { total: wanted, time })
    setBusy(false)
    if (!res.ok) { setError(res.error); return }
    close()
    toast?.success?.('Saved. The points will be added when the receipt arrives.')
    onSaved()
  }
  const wanted = amount.replace(/[$,\s]/g, '')
  const shown = (receipts || []).filter(r => !wanted || r.total.toFixed(2).startsWith(wanted)).slice(0, 8)
  return (
    <section className="cus-section">
      <h4>Points for a purchase</h4>
      {!active && <button type="button" className="rcp-btn" onClick={() => start()}>Add points for a purchase</button>}
      {active && !picked && (
        <div className="cus-award">
          <input className="form-input" type="text" inputMode="decimal" autoFocus value={amount} onChange={e => setAmount(e.target.value)} placeholder="Type the total they paid, e.g. 24.50" aria-label="Receipt total" />
          {!entry && Number(wanted) >= 1 && (
            <div className="cus-later">
              <b>Receipt not here yet?</b>
              <span className="rcp-muted rcp-small">Save it and let the customer go. The points are added when the receipt arrives.</span>
              <label className="rcp-small">Time of purchase (empty = now) <input className="form-input" type="time" value={time} onChange={e => setTime(e.target.value)} /></label>
              <button type="button" className="rcp-btn rcp-btn-primary" onClick={later} disabled={busy}>{busy ? 'Saving…' : `Save $${Number(wanted).toFixed(2)} and add points later`}</button>
            </div>
          )}
          {receipts === null && <div className="rcp-muted">Getting receipts…</div>}
          <div className="cus-receipts">
            {shown.map(r => (
              <button key={r.id} type="button" className="cus-receipt" onClick={() => setPicked(r)}>
                <span className="cus-r-when">{fmtTime(r.receipt_at)}<small>{fmtDate(r.receipt_at)}</small></span>
                <span className="cus-r-pay">{r.employee_name || ''}</span>
                <span />
                <b>{money(r.total)}</b>
              </button>
            ))}
          </div>
          {receipts && !shown.length && <div className="rcp-muted">No sale without a customer matches, from the last 7 days.</div>}
          <button type="button" className="rcp-link" onClick={close}>Close</button>
        </div>
      )}
      {picked && (
        <form className="cus-award" onSubmit={save}>
          <div>Receipt: <b>{money(picked.total)}</b> on {fmtWhen(picked.receipt_at)}</div>
          <div>Points earned: <b>{picked.points}</b> <span className="rcp-muted">(1 point for each whole dollar)</span></div>
          <div className="cus-points">
            <button type="submit" className="rcp-btn rcp-btn-primary" disabled={busy}>{busy ? 'Adding…' : `Add ${picked.points} points`}</button>
            <button type="button" className="rcp-btn" onClick={() => setPicked(null)} disabled={busy}>Back</button>
          </div>
        </form>
      )}
      {error && <div className="rcp-alert" role="alert">⚠ {error}</div>}
    </section>
  )
}

function CustomerDrawer({ session, id, onClose, toast, onHistory }) {
  const [state, setState] = useState({ loading: true })
  const [openReceipt, setOpenReceipt] = useState(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [reload, setReload] = useState(0)
  const [pickFor, setPickFor] = useState(null)
  const changed = () => { setReload(r => r + 1); onHistory?.() }
  useEffect(() => {
    let live = true
    setState(s => (reload ? s : { loading: true }))
    fetchCustomer(session.token, id).then(res => { if (live) setState({ loading: false, ...res }) })
    return () => { live = false }
  }, [session.token, id, reload])
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !openReceipt) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, openReceipt])
  async function older() {
    setLoadingOlder(true)
    const res = await loadOlderCustomerHistory(session.token)
    setLoadingOlder(false)
    if (!res.ok) { toast?.error?.(res.error); return }
    toast?.success?.(`Brought over ${res.count.toLocaleString()} older receipts`)
    setReload(r => r + 1)
    onHistory?.()
  }
  const c = state.customer
  const x = state.extra
  const receipts = state.receipts || []
  const kept = receipts.filter(r => !r.canceled)
  return createPortal(
    <div className="inv-drawer-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="inv-drawer cus-drawer" role="dialog" aria-label="Customer">
        <div className="inv-drawer-header">
          <div>
            <h3 style={{ margin: 0 }}>{c ? c.name : 'Customer'} {c?.shared_name && <SharedName />}</h3>
            {c && <div className="rcp-drawer-sub">{c.card_no ? `Card ${c.card_no}` : 'No loyalty card number'}{x?.created ? ` · Customer since ${fmtDate(x.created)}` : ''}</div>}
          </div>
          <button type="button" className="inv-drawer-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="rcp-drawer-body">
          {state.loading && <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Loading customer and their receipts…</div>}
          {!state.loading && !state.ok && <div className="rcp-alert">⚠ {state.error}</div>}
          {c && (
            <>
              <dl className="rcp-facts">
                <div><dt>Phone</dt><dd>{c.phone ? <a href={`tel:${c.phone}`}>{fmtPhone(c.phone)}</a> : <span className="rcp-muted">—</span>}</dd></div>
                <div><dt>Email</dt><dd>{c.email ? <a href={`mailto:${c.email}`}>{c.email}</a> : <span className="rcp-muted">—</span>}</dd></div>
                <div><dt>Loyalty points</dt><dd><PointsField session={session} id={c.id} points={c.loyalty_points} canEdit={state.canEditPoints} toast={toast} onSaved={() => { setReload(r => r + 1); onHistory?.() }} /></dd></div>
                <div><dt>Birthday</dt><dd>{c.birth_date ? fmtDate(c.birth_date, { month: 'long', day: 'numeric' }) : <span className="rcp-muted">—</span>}</dd></div>
                {(c.instore_charge || c.balance) ? <div><dt>Store account</dt><dd>{money(c.balance || 0)}{c.balance_limit ? <span className="rcp-muted"> of {money(c.balance_limit)} limit</span> : ''}</dd></div> : null}
                {c.discount ? <div><dt>Customer discount</dt><dd>{c.discount}%</dd></div> : null}
                {x?.address && <div className="cus-wide"><dt>Address</dt><dd>{x.address}</dd></div>}
              </dl>

              <div className="cus-stats">
                <div><b>{c.visits}</b><span>visit{c.visits === 1 ? '' : 's'}</span></div>
                <div><b>{money(c.spent)}</b><span>spent</span></div>
                <div><b>{c.visits ? money(c.spent / c.visits) : '—'}</b><span>per visit</span></div>
                <div><b>{c.last_visit ? daysAgo(c.last_visit) : '—'}</b><span>last visit</span></div>
              </div>
              <div className="cus-history">
                <span className="rcp-muted rcp-small">Purchases from {state.historyFrom ? fmtDate(state.historyFrom) : '—'} to today (the receipts the portal has from Markt POS).</span>
                <button type="button" className="rcp-link" onClick={older} disabled={loadingOlder}>{loadingOlder ? 'Bringing over…' : 'Bring over older receipts'}</button>
              </div>
              {c.shared_name && <div className="rcp-alert">Another customer is also named “{c.name}”. Receipts only show the name, so some of these may be theirs.</div>}

              {state.canEditPoints && <AwardPoints session={session} id={c.id} toast={toast} entry={pickFor} onDone={() => setPickFor(null)} onSaved={changed} />}

              <PointHistory session={session} customerId={c.id} version={reload} toast={toast} onPick={setPickFor} onAdded={changed} />

              <CustomerWalletCard session={session} customerId={c.id} toast={toast} />

              {state.topItems?.length > 0 && (
                <section className="cus-section">
                  <h4>Buys most often</h4>
                  <table className="cus-items">
                    <thead><tr><th>Item</th><th>Times</th><th>Qty</th><th>Spent</th></tr></thead>
                    <tbody>
                      {state.topItems.slice(0, 15).map(it => (
                        <tr key={it.name}><td>{it.name}</td><td>{it.times}</td><td>{Number.isInteger(it.qty) ? it.qty : it.qty.toFixed(2)}</td><td>{money(it.spent)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                  {state.receiptsWithText < kept.length && <small className="rcp-muted">Based on {state.receiptsWithText} of {kept.length} receipts (the rest are still being brought over — open the customer again later).</small>}
                </section>
              )}

              <section className="cus-section">
                <h4>Receipts {receipts.length > 0 && <span className="rcp-muted">({receipts.length})</span>}</h4>
                {!receipts.length && <div className="rcp-muted">No receipts for this customer in the portal yet.</div>}
                <div className="cus-receipts">
                  {receipts.map(r => (
                    <button key={r.id} type="button" className={`cus-receipt ${r.canceled ? 'is-canceled' : ''}`} onClick={() => setOpenReceipt(r.id)}>
                      <span className="cus-r-when">{fmtTime(r.receipt_at, true)}<small>{fmtDate(r.receipt_at, { year: 'numeric' })}</small></span>
                      <span className="cus-r-pay"><TenderList tenders={r.tenders} last4={null} /></span>
                      <span className="cus-r-items">{r.item_count != null ? `${r.item_count} item${r.item_count === 1 ? '' : 's'}` : ''}</span>
                      <b className={r.canceled ? 'rcp-struck' : ''}>{money(r.total)}</b>
                    </button>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </div>
      {openReceipt && <ReceiptDrawer session={session} id={openReceipt} toast={toast} onClose={() => setOpenReceipt(null)} />}
    </div>,
    document.body,
  )
}

const EMPTY_CUSTOMER = { first_name: '', last_name: '', phone: '', email: '', card_no: '', birth_date: '', points: '', purchase: '' }

function AddCustomerDrawer({ session, canGivePoints, toast, onClose, onAdded, onOpen }) {
  const [form, setForm] = useState(EMPTY_CUSTOMER)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [matches, setMatches] = useState(null)
  const set = key => e => { setForm(f => ({ ...f, [key]: e.target.value })); setError(''); setMatches(null) }
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !saving) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])
  async function save(allowDuplicate) {
    setSaving(true)
    setError('')
    const { purchase, ...customer } = form
    const res = await addCustomer(session.token, { ...customer, allow_duplicate: allowDuplicate })
    if (!res.ok) { setSaving(false); setError(res.error); setMatches(res.matches || null); return }
    if (res.warning) toast?.error?.(res.warning)
    else toast?.success?.('Customer added to Markt POS')
    if (purchase.trim()) {
      const saved = await savePointsLater(session.token, res.id, { total: purchase })
      if (saved.ok) toast?.success?.("Purchase saved. The points will be added when the receipt arrives.")
      else toast?.error?.(`The customer was added, but the purchase was not saved: ${saved.error}`)
    }
    setSaving(false)
    onAdded(res.id)
  }
  const field = (key, label, props) => (
    <label><span className="form-label">{label}</span><input className="form-input" value={form[key]} onChange={set(key)} disabled={saving} {...props} /></label>
  )
  return createPortal(
    <div className="inv-drawer-overlay" onClick={e => { if (e.target === e.currentTarget && !saving) onClose() }}>
      <div className="inv-drawer cus-drawer" role="dialog" aria-label="Add customer">
        <div className="inv-drawer-header">
          <div>
            <h3 style={{ margin: 0 }}>Add customer</h3>
            <div className="rcp-drawer-sub">Saved to Markt POS, so the register has them too.</div>
          </div>
          <button type="button" className="inv-drawer-close" onClick={onClose} disabled={saving} aria-label="Close">✕</button>
        </div>
        <form className="rcp-drawer-body cus-add" onSubmit={e => { e.preventDefault(); if (!saving && !matches) save(false) }}>
          {field('first_name', 'First name', { required: true, maxLength: 100, autoFocus: true })}
          {field('last_name', 'Last name', { required: true, maxLength: 100 })}
          {field('phone', 'Phone (optional)', { type: 'tel', inputMode: 'tel', maxLength: 20 })}
          {field('email', 'Email (optional)', { type: 'email', maxLength: 190 })}
          {field('birth_date', 'Birthday (optional)', { type: 'date', min: '1900-01-01' })}
          {field('card_no', 'Card number (optional)', { maxLength: 40, autoComplete: 'off', onKeyDown: e => { if (e.key === 'Enter') e.preventDefault() } })}
          {canGivePoints && field('points', 'Starting points (optional)', { type: 'number', min: 0, max: 1000000, step: 1 })}
          {canGivePoints && field('purchase', 'Bought just now? Total they paid (optional)', { inputMode: 'decimal', placeholder: 'Points are added when the receipt arrives', maxLength: 12 })}
          {error && <div className="rcp-alert" role="alert">⚠ {error}</div>}
          {matches && (
            <>
              <div className="cus-receipts">
                {matches.map(m => (
                  <button key={m.id} type="button" className="rcp-btn" onClick={() => onOpen(m.id)}>
                    Open {m.name}{m.phone ? ` · ${fmtPhone(m.phone)}` : ''}{m.email ? ` · ${m.email}` : ''}
                  </button>
                ))}
              </div>
              <button type="button" className="rcp-btn" onClick={() => save(true)} disabled={saving}>{saving ? 'Adding…' : 'Different person — add anyway'}</button>
            </>
          )}
          {!matches && <button type="submit" className="rcp-btn rcp-btn-primary" disabled={saving}>{saving ? 'Adding…' : 'Add to Markt POS'}</button>}
        </form>
      </div>
    </div>,
    document.body,
  )
}

export default function CustomersTab({ session, toast }) {
  const [view, setView] = useState(() => { try { return sessionStorage.getItem('orv_view_customers') || 'list' } catch { return 'list' } })
  const pickView = v => { setView(v); try { sessionStorage.setItem('orv_view_customers', v) } catch { /* ignore */ } }
  const tabs = (
    <div className="nws-tabs wlt-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={view === 'list'} className={`nws-tab ${view === 'list' ? 'active' : ''}`} onClick={() => pickView('list')}>Customers</button>
      <button type="button" role="tab" aria-selected={view === 'points'} className={`nws-tab ${view === 'points' ? 'active' : ''}`} onClick={() => pickView('points')}>Points history</button>
      <button type="button" role="tab" aria-selected={view === 'wallet'} className={`nws-tab ${view === 'wallet' ? 'active' : ''}`} onClick={() => pickView('wallet')}>💳 Wallet card</button>
    </div>
  )
  if (view === 'wallet') {
    return (
      <div className="rcp-page">
        <div className="exp-head"><div className="exp-head-text"><h2>Customers</h2></div></div>
        {tabs}
        <WalletCardTab session={session} toast={toast} />
      </div>
    )
  }
  if (view === 'points') return <PointsView session={session} toast={toast} tabs={tabs} />
  return <CustomerList session={session} toast={toast} tabs={tabs} />
}

function PointsView({ session, toast, tabs }) {
  const [openId, setOpenId] = useState(null)
  const [version, setVersion] = useState(0)
  return (
    <div className="rcp-page">
      <div className="exp-head"><div className="exp-head-text"><h2>Customers</h2><p>Purchases waiting for their receipt, and every point change made in the portal.</p></div></div>
      {tabs}
      <PointHistory session={session} version={version} toast={toast} onOpen={setOpenId} />
      {openId && <CustomerDrawer session={session} id={openId} toast={toast} onClose={() => { setOpenId(null); setVersion(v => v + 1) }} />}
    </div>
  )
}

function CustomerList({ session, toast, tabs }) {
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('all')
  const [sort, setSort] = useState('')
  const [data, setData] = useState(null)
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [openId, setOpenId] = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  const [adding, setAdding] = useState(false)
  const reqId = useRef(0)

  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t) }, [search])
  const load = useCallback(async (offset = 0) => {
    const my = ++reqId.current
    if (!offset) setLoading(true)
    const res = await fetchCustomers(session.token, { q, filter, sort, offset })
    if (my !== reqId.current) return
    setLoading(false)
    if (!res.ok) { setError(res.error); return }
    setError('')
    setData(res)
    setItems(prev => (offset ? [...prev, ...res.items] : res.items))
  }, [session.token, q, filter, sort])
  useEffect(() => { load(0) }, [load])

  async function copySignupLink() {
    const res = await fetchSignupLink(session.token)
    if (!res.ok) { toast?.error?.(res.error); return }
    if (!res.ready) { toast?.error?.('Set up email (Settings → Email / SMTP) first — sign-up needs it'); return }
    try { await navigator.clipboard.writeText(res.url); toast?.success?.('Sign-up link copied') } catch { window.prompt('Sign-up link', res.url) }
  }

  async function doRefresh() {
    setRefreshing(true)
    const res = await refreshCustomers(session.token)
    setRefreshing(false)
    if (!res.ok) { toast?.error?.(res.error); return }
    toast?.success?.(`Updated ${res.count.toLocaleString()} customers from Markt POS`)
    load(0)
  }

  const cols = useTableColumns('pos-customers', [
    { id: 'name', label: 'Customer', locked: true, render: c => <span className="cus-name">{c.name}{c.shared_name && <SharedName />}</span> },
    { id: 'phone', label: 'Phone', width: 140, nowrap: true, render: c => fmtPhone(c.phone) || <span className="rcp-muted">—</span> },
    { id: 'email', label: 'Email', width: 220, render: c => c.email || <span className="rcp-muted">—</span> },
    { id: 'card', label: 'Card #', width: 120, nowrap: true, render: c => c.card_no || <span className="rcp-muted">—</span> },
    { id: 'points', label: 'Points', width: 80, align: 'right', render: c => c.loyalty_points ?? '—' },
    { id: 'visits', label: 'Visits', width: 70, align: 'right', render: c => c.visits || <span className="rcp-muted">0</span> },
    { id: 'spent', label: 'Spent', width: 110, align: 'right', nowrap: true, render: c => (c.visits ? money(c.spent) : <span className="rcp-muted">—</span>) },
    { id: 'last', label: 'Last visit', width: 120, nowrap: true, render: c => (c.last_visit ? daysAgo(c.last_visit) : <span className="rcp-muted">—</span>) },
    { id: 'balance', label: 'Account', width: 100, align: 'right', nowrap: true, render: c => (c.balance ? money(c.balance) : <span className="rcp-muted">—</span>) },
  ])
  const chips = data?.chips || {}
  const filterChips = [
    { id: 'all', label: 'All', n: chips.n },
    { id: 'recent', label: 'Shopped in last 30 days', n: chips.recent },
    { id: 'email', label: 'Has email', n: chips.email },
    { id: 'phone', label: 'Has phone', n: chips.phone },
    { id: 'balance', label: 'Store account balance', n: chips.balance },
  ]

  return (
    <div className="rcp-page">
      <div className="exp-head">
        <div className="exp-head-text">
          <h2>Customers</h2>
          <p>Loyalty and store-account customers from Markt POS, with what they bought. You can add a new customer; existing ones are not changed here.</p>
        </div>
        <div className="rcp-sync">
          {data?.lastSync && <span className="rcp-muted rcp-small">Updated from Markt POS {ago(data.lastSync)}</span>}
          <button type="button" className="rcp-btn" onClick={doRefresh} disabled={refreshing}>{refreshing ? 'Checking…' : '↻ Check POS now'}</button>
          <button type="button" className="rcp-btn" onClick={copySignupLink}>Copy sign-up link</button>
          <button type="button" className="rcp-btn rcp-btn-primary" onClick={() => setAdding(true)}>+ Add customer</button>
        </div>
      </div>
      {tabs}

      <div className="exp-filters">
        <div className="exp-filter-row">
          <div className="rcp-search">
            <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name, phone, email, or card number" aria-label="Search customers" />
          </div>
          <select value={sort} onChange={e => setSort(e.target.value)} aria-label="Sort">
            <option value="">Last visit (newest)</option>
            <option value="name">Name (A–Z)</option>
            <option value="visits">Most visits</option>
            <option value="spent">Most spent</option>
            <option value="points">Most loyalty points</option>
            <option value="balance">Store account balance</option>
          </select>
          {cols.menu}
        </div>
        <div className="exp-filter-row rcp-chips">
          {filterChips.map(c => (
            <button key={c.id} type="button" className={`rcp-chip ${filter === c.id ? 'active' : ''}`} onClick={() => setFilter(c.id)}>
              {c.label}{c.n !== undefined && <span>{c.n.toLocaleString()}</span>}
            </button>
          ))}
        </div>
      </div>

      {data?.historyFrom && <div className="rcp-muted rcp-small">Visits and spending count receipts from {fmtDate(data.historyFrom)} to today. Open a customer to bring over older receipts.</div>}
      {data?.warning && <div className="rcp-alert">⚠ {data.warning}</div>}
      {error && <div className="rcp-alert">⚠ {error}</div>}
      {loading && <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Getting customers{!data ? ' — the first time brings over the last 30 days of receipts, this can take a minute' : ''}…</div>}

      <DataTable
        columns={cols.columns}
        rows={items}
        rowKey="id"
        selectedKey={openId}
        onRowClick={c => setOpenId(c.id)}
        loading={loading && !items.length}
        className="orv-fixed"
        emptyMessage={q ? 'No customers match that search.' : 'No customers.'}
      />
      {data && items.length < data.total && (
        <div className="rcp-more-rows">
          <span className="rcp-muted">Showing {items.length.toLocaleString()} of {data.total.toLocaleString()}</span>
          <button type="button" className="rcp-btn" onClick={() => load(items.length)}>Show more</button>
        </div>
      )}

      {adding && <AddCustomerDrawer session={session} canGivePoints={data?.canEditPoints} toast={toast} onClose={() => setAdding(false)}
        onOpen={id => { setAdding(false); setOpenId(id) }} onAdded={id => { setAdding(false); setOpenId(id); load(0) }} />}
      {openId && <CustomerDrawer session={session} id={openId} toast={toast} onClose={() => setOpenId(null)} onHistory={() => load(0)} />}
    </div>
  )
}
