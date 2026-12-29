import { useCallback, useEffect, useState } from 'react'
import DataTable, { useTableColumns } from './DataTable.jsx'
import ReceiptProductFilter from './ReceiptProductFilter.jsx'
import { fmtDate } from './CustomerCaseShared.jsx'
import { productRequestsCall } from '../api.js'

// Customer Inbox → Product Requests: "email me when it's back". The server emails
// the customer when the attached product is received; staff see it under Arrived.

const VIEWS = [
  { id: 'waiting', label: 'Waiting' },
  { id: 'arrived', label: 'Arrived' },
  { id: 'closed', label: 'Closed' },
]
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// The menu badge listens for this, so it updates as soon as a request is cleared.
const changed = () => window.dispatchEvent(new Event('orv-product-requests-changed'))

export default function ProductRequestsPanel({ token, toast, Drawer }) {
  const [view, setView] = useState('waiting')
  const [rows, setRows] = useState([])
  const [counts, setCounts] = useState({})
  const [configured, setConfigured] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(0)
  const [adding, setAdding] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await productRequestsCall(token, `?view=${view}`)
    setLoading(false)
    if (!res.ok) { setError(res.error || 'Could not load product requests'); return }
    setError('')
    setRows(res.requests || [])
    setCounts(res.counts || {})
    setConfigured(res.smtpConfigured !== false)
  }, [token, view])
  useEffect(() => { load() }, [load])

  async function act(row, action, question) {
    if (busy || (question && !window.confirm(question))) return
    setBusy(row.id)
    const res = await productRequestsCall(token, `/${row.id}/${action}`, {})
    setBusy(0)
    if (!res.ok) toast?.show?.(res.error || 'Could not save', 'error')
    else if (action === 'arrived') {
      if (res.emailed) toast?.show?.(`Emailed ${row.customer_email}`, 'success')
      else toast?.show?.(`Marked arrived, but the email did not send. ${res.emailError || ''}`, 'error')
    }
    changed()
    load()
  }

  const button = (row, label, action, question, primary) => (
    <button type="button" className={`inv-btn${primary ? ' primary' : ''}`} disabled={busy === row.id} onClick={() => act(row, action, question)}>{label}</button>
  )

  const columnDefs = [
    { id: 'product', label: 'Product', render: r => (
      <div className="ci-customer"><span>{r.product_name}</span><small>{r.product_upc}</small></div>
    ) },
    { id: 'customer', label: 'Customer', render: r => (
      <div className="ci-customer"><span>{r.customer_name || r.customer_email}</span><small>{[r.customer_name ? r.customer_email : '', r.customer_phone].filter(Boolean).join(' · ')}</small></div>
    ) },
    { id: 'note', label: 'Note', render: r => <span className="ci-subject">{r.note || '—'}</span> },
    { id: 'added', label: 'Added', nowrap: true, render: r => <div className="ci-customer"><span>{fmtDate(r.created_at)}</span><small>{r.created_by}</small></div> },
    ...(view === 'waiting' ? [] : [{ id: 'arrived', label: 'Arrived', nowrap: true, render: r => (
      r.arrived_at ? <div className="ci-customer"><span>{fmtDate(r.arrived_at)}</span><small>{r.arrived_from}</small></div> : '—'
    ) }]),
    ...(view === 'waiting' ? [] : [{ id: 'email', label: 'Email', nowrap: true, render: r => (
      r.emailed_at ? <span className="ci-badge ci-email-sent">Sent</span>
        : r.status === 'cancelled' ? '—'
          : <span className="ci-badge ci-email-failed" title={r.email_error || ''}>Not sent</span>
    ) }]),
    { id: 'actions', label: '', locked: true, align: 'right', width: 240, render: r => (
      <div className="ci-pr-actions">
        {r.status === 'waiting' && button(r, "It's here", 'arrived', `Email ${r.customer_email} now that "${r.product_name}" is here?`, true)}
        {r.status === 'waiting' && button(r, 'Cancel', 'cancel', `Cancel the request from ${r.customer_email}?`)}
        {r.status === 'arrived' && !r.emailed_at && button(r, 'Send email', 'arrived', '', true)}
        {r.status === 'arrived' && button(r, 'Done', 'done')}
      </div>
    ) },
  ]
  const columns = useTableColumns('customer-inbox-product-requests', columnDefs)

  return (
    <section className="inv-panel">
      <div className="inv-panel-head">
        <h3>Product Requests</h3>
        <div className="orv-panel-corner">
          <span style={{ fontSize: 13, opacity: 0.7 }}>{loading ? 'Loading…' : `${rows.length} request${rows.length === 1 ? '' : 's'}`}</span>
          {columns.menu}
        </div>
      </div>
      {!configured && (
        <div className="inv-alert ci-warn" style={{ margin: '0 0 10px' }}>
          This server has no email login yet (Settings → Email (SMTP)), so customers can't be emailed.
        </div>
      )}
      {error && <div className="inv-alert ci-error" style={{ margin: '0 0 10px' }}>⚠ {error}</div>}
      <div className="ci-pr-toolbar">
        <div className="inv-tabs">
          {VIEWS.map(v => (
            <button key={v.id} type="button" className={view === v.id ? 'active' : ''} onClick={() => setView(v.id)}>
              {v.label}{counts[v.id] ? ` (${counts[v.id]})` : ''}
            </button>
          ))}
        </div>
        <button type="button" className="inv-btn primary" onClick={() => setAdding(true)}>+ Product Request</button>
      </div>
      <DataTable
        columns={columns.columns}
        rows={rows}
        rowKey="id"
        loading={loading && !rows.length}
        minWidth={900}
        emptyMessage={view === 'waiting' ? 'Nobody is waiting for a product.' : view === 'arrived' ? 'Nothing has arrived yet.' : 'Nothing here yet.'}
      />
      {adding && (
        <NewRequestDrawer token={token} toast={toast} Drawer={Drawer} onClose={() => setAdding(false)}
          onSaved={() => { setAdding(false); setView('waiting'); load() }} />
      )}
    </section>
  )
}

function NewRequestDrawer({ token, toast, Drawer, onClose, onSaved }) {
  const [form, setForm] = useState({ customer_email: '', customer_name: '', customer_phone: '', note: '' })
  const [products, setProducts] = useState([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const set = key => e => setForm(f => ({ ...f, [key]: e.target.value }))
  const search = useCallback(q => productRequestsCall(token, `/products?q=${encodeURIComponent(q)}`), [token])

  async function submit(e) {
    e.preventDefault()
    if (saving) return
    if (!EMAIL_RE.test(form.customer_email.trim())) { setError('Enter a valid email address'); return }
    if (!products.length) { setError('Search and attach a product'); return }
    setSaving(true)
    setError('')
    const res = await productRequestsCall(token, '', { ...form, upcs: products.map(p => p.upc) })
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not save'); return }
    toast?.show?.("Saved. We'll email them when it arrives.", 'success')
    onSaved()
  }

  return (
    <Drawer title="New Product Request" onClose={onClose} footer={(
      <>
        <button type="button" className="inv-btn" onClick={onClose} disabled={saving}>Cancel</button>
        <button type="submit" form="ci-pr-form" className="inv-btn primary" disabled={saving}>{saving ? 'Saving…' : 'Save Request'}</button>
      </>
    )}>
      <form id="ci-pr-form" className="ci-form" onSubmit={submit} noValidate>
        <p className="ci-form-note">The customer is emailed when this product is received.</p>
        {error && <div className="inv-alert ci-error">⚠ {error}</div>}
        <label className="inv-field">
          <span>Customer email <b className="ci-req">*</b></span>
          <input type="email" value={form.customer_email} onChange={set('customer_email')} maxLength={255} autoComplete="off" />
        </label>
        <div className="inv-field">
          <span>Product <b className="ci-req">*</b></span>
          <ReceiptProductFilter search={search} picked={products} onChange={setProducts} placeholder="Search by name or scan barcode" label="Search products to attach" />
        </div>
        <div className="inv-form-grid two">
          <label className="inv-field">
            <span>Customer name</span>
            <input value={form.customer_name} onChange={set('customer_name')} maxLength={150} autoComplete="off" />
          </label>
          <label className="inv-field">
            <span>Phone</span>
            <input type="tel" value={form.customer_phone} onChange={set('customer_phone')} maxLength={50} autoComplete="off" />
          </label>
        </div>
        <label className="inv-field">
          <span>Note (staff only)</span>
          <textarea rows={3} value={form.note} onChange={set('note')} maxLength={500} />
        </label>
      </form>
    </Drawer>
  )
}
