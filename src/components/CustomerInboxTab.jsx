import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import DataTable, { useTableColumns } from './DataTable.jsx'
import CustomerCaseWorkspace from './CustomerCaseWorkspace.jsx'
import CustomerIntakeSettings from './CustomerIntakeSettings.jsx'
import CustomerLeadsPanel from './CustomerLeadsPanel.jsx'
import ProductRequestsPanel from './ProductRequestsPanel.jsx'
import CustomerLeadWorkspace from './CustomerLeadWorkspace.jsx'
import { fetchCustomerCases, fetchCustomerCaseEmails, saveCustomerCase } from '../api.js'
import { usePersistedView } from '../persistedView.js'
import {
  CUSTOMER_CATEGORIES, CASE_STATUSES, CASE_PRIORITIES,
  fmtDate, employeeName, assignedLabel, CategoryBadge, StatusBadge, PriorityBadge, AssignmentFields,
} from './CustomerCaseShared.jsx'

// Customer Inbox — one customer_cases table for all six categories. Cases are
// created manually here (source = Staff Portal); website submissions come later.
// /customer-inbox lists cases; /customer-inbox/CASE-000001 opens the case workspace.

// Inbox = every case except closed ones; the other tabs fix the status.
const INBOX_TABS = [
  { id: 'inbox', label: 'Inbox' },
  { id: 'leads', label: 'Leads' },
  { id: 'products', label: 'Product Requests' },
  { id: 'open', label: 'Open', status: 'open' },
  { id: 'waiting', label: 'Waiting', status: 'waiting' },
  { id: 'resolved', label: 'Resolved', status: 'resolved' },
  { id: 'closed', label: 'Closed', status: 'closed' },
]

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Matches /customer-inbox/CASE-000001 (inside the /staff router basename).
const CASE_PATH_RE = /^\/customer-inbox\/(CASE-\d+)\/?$/i
const LEAD_PATH_RE = /^\/customer-inbox\/leads\/(LEAD-\d+)\/?$/i

const SETTINGS_PERMISSIONS = ['settings.departments', 'settings.employees', 'settings.roles', 'settings.woocommerce', 'settings.salesApi', 'settings.appearance']

export default function CustomerInboxTab({ config, session, access, toast }) {
  // Same rule as the backend canManageSettings() (it re-checks on every call).
  const canManageIntake = Boolean(access?.any?.(SETTINGS_PERMISSIONS))
  const [intakeOpen, setIntakeOpen] = useState(false)
  const token = session?.token
  const departments = config?.departments || []
  const employees = useMemo(() => (config?.employees || []).filter(e => e.active !== false), [config])

  const [activeTab, setActiveTab] = usePersistedView('customerinbox', 'inbox')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [status, setStatus] = useState('')
  const [assignee, setAssignee] = useState('')
  const [cases, setCases] = useState([])
  const [counts, setCounts] = useState({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [newCaseOpen, setNewCaseOpen] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const caseRef = CASE_PATH_RE.exec(location.pathname)?.[1]?.toUpperCase() || null
  const leadRef = LEAD_PATH_RE.exec(location.pathname)?.[1]?.toUpperCase() || null
  const openCase = useCallback(row => navigate(`/customer-inbox/${row.case_number}`), [navigate])
  const openLead = useCallback(row => navigate(`/customer-inbox/leads/${row.lead_number}`), [navigate])

  // Debounce search so typing doesn't fire a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])

  const tabStatus = INBOX_TABS.find(t => t.id === activeTab)?.status || ''

  const load = useCallback(async () => {
    setLoading(true)
    const view = ['emails', 'leads', 'products'].includes(activeTab) ? 'inbox' : activeTab
    const res = await fetchCustomerCases(token, { view, status: tabStatus ? '' : status, category, q: query, assigned: assignee })
    setLoading(false)
    if (!res.ok) { setError(res.error || 'Could not load cases'); return }
    setError('')
    setCases(res.cases || [])
    setCounts(res.counts || {})
  }, [token, activeTab, tabStatus, status, category, query, assignee])

  // Filters live here, so they survive opening a case and coming back; the
  // list refreshes whenever it's shown again.
  useEffect(() => { if (!caseRef && !leadRef) load() }, [load, caseRef, leadRef])

  const columnDefs = useMemo(() => [
    { id: 'case_number', label: 'Case #', nowrap: true, width: 130, render: r => (
      <span className="ci-case-cell"><strong className="ci-case-no">{r.case_number}</strong>{r.source === 'website' && <span className="ci-web-tag" title="Received from the website form">Web</span>}</span>
    ) },
    { id: 'customer', label: 'Customer', render: r => (
      <div className="ci-customer"><span>{r.customer_name}</span><small>{r.customer_email}</small></div>
    ) },
    { id: 'category', label: 'Category', nowrap: true, render: r => <CategoryBadge id={r.category} /> },
    { id: 'subject', label: 'Subject', render: r => <span className="ci-subject">{r.subject}</span> },
    { id: 'status', label: 'Status', nowrap: true, render: r => <StatusBadge id={r.status} /> },
    { id: 'priority', label: 'Priority', nowrap: true, render: r => <PriorityBadge id={r.priority} /> },
    { id: 'assigned', label: 'Assigned To', render: r => assignedLabel(r, departments) },
    { id: 'received', label: 'Received', nowrap: true, render: r => fmtDate(r.created_at) },
    { id: 'updated', label: 'Last Updated', nowrap: true, render: r => fmtDate(r.updated_at) },
    { id: 'actions', label: '', locked: true, align: 'right', width: 80, render: r => (
      <button type="button" className="inv-btn ci-view-btn" onClick={e => { e.stopPropagation(); openCase(r) }}>View</button>
    ) },
  ], [departments, openCase])
  const columns = useTableColumns('customer-inbox', columnDefs)

  const filtered = Boolean(query || category || (!tabStatus && status) || assignee)

  function handleCreated(created) {
    setNewCaseOpen(false)
    toast?.show?.(`${created.case_number} created`, 'success')
    load()
  }

  const handleLeadCounts = useCallback(res => {
    setCounts(current => ({ ...current, leads_active: Number(res.activeCount || 0) }))
  }, [])

  if (caseRef) {
    return (
      <CustomerCaseWorkspace
        key={caseRef}
        caseRef={caseRef}
        token={token}
        config={config}
        toast={toast}
        onBack={() => navigate('/customer-inbox')}
        onOpenLead={leadNumber => navigate(`/customer-inbox/leads/${leadNumber}`)}
      />
    )
  }

  if (leadRef) {
    return (
      <CustomerLeadWorkspace
        key={leadRef}
        leadRef={leadRef}
        token={token}
        config={config}
        toast={toast}
        onBack={() => { setActiveTab('leads'); navigate('/customer-inbox') }}
        onOpenCase={caseNumber => navigate(`/customer-inbox/${caseNumber}`)}
      />
    )
  }

  return (
    <div className="inv-wrap ci-wrap">
      <div className="inv-header">
        <div>
          <h2>Customer Inbox</h2>
          <p className="ci-subtext">Manage customer messages, requests, complaints, and inquiries.</p>
        </div>
        <div className="ci-head-actions">
          {canManageIntake && <button type="button" className="inv-btn" onClick={() => setIntakeOpen(true)}>⚙ Website form</button>}
          <button type="button" className="inv-btn primary ci-new-btn" onClick={() => setNewCaseOpen(true)}>+ New Case</button>
        </div>
      </div>

      <div className="inv-stat-row ci-stat-row">
        <div><span>New</span><strong>{counts.new ?? 0}</strong></div>
        <div><span>Open</span><strong>{counts.open ?? 0}</strong></div>
        <div><span>Waiting</span><strong>{counts.waiting ?? 0}</strong></div>
        <div><span>Resolved</span><strong>{counts.resolved ?? 0}</strong></div>
        <div><span>Leads</span><strong>{counts.leads_active ?? 0}</strong></div>
      </div>

      <div className="inv-tabs">
        {INBOX_TABS.map(t => (
          <button key={t.id} type="button" className={activeTab === t.id ? 'active' : ''} onClick={() => setActiveTab(t.id)}>{t.label}</button>
        ))}
        <span className="ci-tabs-sep" aria-hidden="true" />
        <button type="button" className={activeTab === 'emails' ? 'active' : ''} onClick={() => setActiveTab('emails')}>✉ Sent Emails</button>
      </div>

      {error && <div className="inv-alert ci-error">⚠ {error}</div>}

      {activeTab === 'emails' ? (
        <SentEmailsPanel token={token} onOpenCase={openCase} />
      ) : activeTab === 'products' ? (
        <ProductRequestsPanel token={token} toast={toast} Drawer={Drawer} />
      ) : activeTab === 'leads' ? (
        <CustomerLeadsPanel
          token={token}
          departments={departments}
          employees={employees}
          onOpenLead={openLead}
          onCounts={handleLeadCounts}
        />
      ) : (
        <section className="inv-panel">
          <div className="inv-panel-head">
            <h3>{INBOX_TABS.find(t => t.id === activeTab)?.label}</h3>
            <div className="orv-panel-corner">
              <span style={{ fontSize: 13, opacity: 0.7 }}>{loading ? 'Loading…' : `${cases.length} case${cases.length === 1 ? '' : 's'}`}</span>
              {columns.menu}
            </div>
          </div>
  
          <div className="inv-tracker-toolbar">
            <input
              className="inv-input"
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search case #, name, email, phone, subject..."
              aria-label="Search customer cases"
            />
            <select className="inv-input ci-filter" value={category} onChange={e => setCategory(e.target.value)} aria-label="Category">
              <option value="">All Categories</option>
              {CUSTOMER_CATEGORIES.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
            <select
              className="inv-input ci-filter"
              value={tabStatus || status}
              onChange={e => setStatus(e.target.value)}
              disabled={Boolean(tabStatus)}
              title={tabStatus ? 'Status is set by the selected tab' : undefined}
              aria-label="Status"
            >
              <option value="">All</option>
              {CASE_STATUSES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
            <select className="inv-input ci-filter" value={assignee} onChange={e => setAssignee(e.target.value)} aria-label="Assigned To">
              <option value="">Assigned To: Anyone</option>
              <option value="unassigned">Unassigned staff</option>
              {employees.map(e => <option key={e.id} value={String(e.id)}>{employeeName(e)}</option>)}
            </select>
          </div>
  
          <DataTable
            columns={columns.columns}
            rows={cases}
            rowKey="id"
            onRowClick={openCase}
            loading={loading && !cases.length}
            minWidth={1100}
            emptyMessage={filtered ? 'No customer messages match your filters.' : 'No customer messages found.'}
          />
        </section>
        )}

      {intakeOpen && <CustomerIntakeSettings token={token} toast={toast} onClose={() => setIntakeOpen(false)} />}

      {newCaseOpen && (
        <NewCaseDrawer
          token={token}
          departments={departments}
          employees={employees}
          onClose={() => setNewCaseOpen(false)}
          onCreated={handleCreated}
        />
      )}
    </div>
  )
}

function Drawer({ title, onClose, children, footer }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <>
      <div className="drawer-backdrop ci-backdrop" onClick={onClose} />
      <div className="drawer-panel ci-drawer-panel" role="dialog" aria-label={title}>
        <div className="drawer-header ci-drawer-header">
          <span className="ci-drawer-title">{title}</span>
          <button type="button" className="drawer-close-btn" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="drawer-body ci-drawer-body">{children}</div>
        {footer && <div className="ci-drawer-footer">{footer}</div>}
      </div>
    </>
  )
}

const EMPTY_FORM = {
  category: '', customer_name: '', customer_email: '', customer_phone: '', subject: '', message: '',
  priority: 'normal', assigned_department: '', assigned_employee_id: '',
}

function NewCaseDrawer({ token, departments, employees, onClose, onCreated }) {
  const [form, setForm] = useState(EMPTY_FORM)
  const [errors, setErrors] = useState({})
  const [serverError, setServerError] = useState('')
  const [saving, setSaving] = useState(false)
  const set = (key, value) => {
    setForm(f => ({ ...f, [key]: value }))
    if (errors[key]) setErrors(er => ({ ...er, [key]: '' }))
  }

  function validate() {
    const er = {}
    if (!form.category) er.category = 'Choose a category'
    if (!form.customer_name.trim()) er.customer_name = 'Customer name is required'
    if (!form.customer_email.trim()) er.customer_email = 'Email is required'
    else if (!EMAIL_RE.test(form.customer_email.trim())) er.customer_email = 'Enter a valid email address'
    if (!form.subject.trim()) er.subject = 'Subject is required'
    if (!form.message.trim()) er.message = 'Message is required'
    setErrors(er)
    return !Object.keys(er).length
  }

  async function submit(e) {
    e?.preventDefault?.()
    if (saving || !validate()) return
    setSaving(true)
    setServerError('')
    const res = await saveCustomerCase(token, null, form)
    setSaving(false)
    if (!res.ok) { setServerError(res.error || 'Could not save the case'); return }
    onCreated(res.case)
  }

  const Err = ({ k }) => errors[k] ? <small className="ci-field-error">{errors[k]}</small> : null
  const Req = () => <b className="ci-req" aria-hidden="true">*</b>

  return (
    <Drawer
      title="New Case"
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="inv-btn" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" form="ci-new-case-form" className="inv-btn primary" disabled={saving}>{saving ? 'Saving…' : 'Create Case'}</button>
        </>
      )}
    >
      <form id="ci-new-case-form" className="ci-form" onSubmit={submit} noValidate>
        <p className="ci-form-note">Fields marked <b className="ci-req">*</b> are required. The case number is assigned automatically when saved.</p>
        {serverError && <div className="inv-alert ci-error">⚠ {serverError}</div>}

        <label className={`inv-field${errors.category ? ' ci-invalid' : ''}`}>
          <span>Category <Req /></span>
          <select value={form.category} onChange={e => set('category', e.target.value)}>
            <option value="">Select a category…</option>
            {CUSTOMER_CATEGORIES.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
          <Err k="category" />
        </label>

        <div className="inv-form-grid two">
          <label className={`inv-field${errors.customer_name ? ' ci-invalid' : ''}`}>
            <span>Customer Name <Req /></span>
            <input value={form.customer_name} onChange={e => set('customer_name', e.target.value)} maxLength={150} autoComplete="off" />
            <Err k="customer_name" />
          </label>
          <label className={`inv-field${errors.customer_email ? ' ci-invalid' : ''}`}>
            <span>Email <Req /></span>
            <input type="email" value={form.customer_email} onChange={e => set('customer_email', e.target.value)} maxLength={255} autoComplete="off" />
            <Err k="customer_email" />
          </label>
          <label className="inv-field">
            <span>Phone</span>
            <input type="tel" value={form.customer_phone} onChange={e => set('customer_phone', e.target.value)} maxLength={50} autoComplete="off" />
          </label>
          <label className="inv-field">
            <span>Priority</span>
            <select value={form.priority} onChange={e => set('priority', e.target.value)}>
              {CASE_PRIORITIES.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
        </div>

        <label className={`inv-field${errors.subject ? ' ci-invalid' : ''}`}>
          <span>Subject <Req /></span>
          <input value={form.subject} onChange={e => set('subject', e.target.value)} maxLength={255} autoComplete="off" />
          <Err k="subject" />
        </label>

        <label className={`inv-field${errors.message ? ' ci-invalid' : ''}`}>
          <span>Message <Req /></span>
          <textarea rows={6} value={form.message} onChange={e => set('message', e.target.value)} />
          <Err k="message" />
        </label>

        <div className="ci-section-label">Assignment (optional)</div>
        <div className="inv-form-grid two">
          <AssignmentFields
            departments={departments}
            employees={employees}
            dept={form.assigned_department}
            staff={form.assigned_employee_id}
            onDept={v => set('assigned_department', v)}
            onStaff={v => set('assigned_employee_id', v)}
          />
        </div>
      </form>
    </Drawer>
  )
}

const EMAIL_STATUS_LABELS = { sent: 'Sent', failed: 'Failed', sending: 'Sending' }

// Customer Inbox → Sent Emails: every email attempt from any case (newest first).
// Clicking a row opens its case.
function SentEmailsPanel({ token, onOpenCase }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [configured, setConfigured] = useState(true)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])

  useEffect(() => {
    let alive = true
    setLoading(true)
    fetchCustomerCaseEmails(token, { q: query, status }).then(res => {
      if (!alive) return
      setLoading(false)
      if (!res.ok) { setError(res.error || 'Could not load emails'); return }
      setError('')
      setRows(res.emails || [])
      setConfigured(res.smtpConfigured !== false)
    })
    return () => { alive = false }
  }, [token, query, status])

  const columnDefs = useMemo(() => [
    { id: 'sent', label: 'Sent Date', nowrap: true, render: r => fmtDate(r.sent_at || r.updated_at) },
    { id: 'case', label: 'Case #', nowrap: true, width: 120, render: r => <strong className="ci-case-no">{r.case_number}</strong> },
    { id: 'customer', label: 'Customer', render: r => r.customer_name },
    { id: 'to', label: 'To', render: r => <span className="ci-subject">{r.to_emails}{r.cc_emails ? ` (cc ${r.cc_emails})` : ''}</span> },
    { id: 'subject', label: 'Subject', render: r => <span className="ci-subject">{r.subject}</span> },
    { id: 'by', label: 'Sent By', render: r => r.sent_by_name || '—' },
    { id: 'status', label: 'Status', nowrap: true, render: r => (
      <span className={`ci-badge ci-email-${r.status}`} title={r.status === 'failed' ? r.error_message || '' : undefined}>{EMAIL_STATUS_LABELS[r.status] || r.status}</span>
    ) },
  ], [])
  const columns = useTableColumns('customer-inbox-emails', columnDefs)

  return (
    <section className="inv-panel">
      <div className="inv-panel-head">
        <h3>Sent Emails</h3>
        <div className="orv-panel-corner">
          <span style={{ fontSize: 13, opacity: 0.7 }}>{loading ? 'Loading…' : `${rows.length} email${rows.length === 1 ? '' : 's'}`}</span>
          {columns.menu}
        </div>
      </div>
      {!configured && (
        <div className="inv-alert ci-warn" style={{ margin: '0 0 10px' }}>
          Email configuration required — this server has no SMTP login yet (Settings → Email (SMTP)), so replies can't be sent.
        </div>
      )}
      {error && <div className="inv-alert ci-error" style={{ margin: '0 0 10px' }}>⚠ {error}</div>}
      <div className="inv-tracker-toolbar">
        <input className="inv-input" type="search" value={search} onChange={e => setSearch(e.target.value)}
          placeholder="Search case #, customer, recipient, subject..." aria-label="Search sent emails" />
        <select className="inv-input ci-filter" value={status} onChange={e => setStatus(e.target.value)} aria-label="Email status">
          <option value="">All statuses</option>
          <option value="sent">Sent</option>
          <option value="failed">Failed</option>
          <option value="sending">Sending</option>
        </select>
      </div>
      <DataTable
        columns={columns.columns}
        rows={rows}
        rowKey="id"
        onRowClick={onOpenCase}
        loading={loading && !rows.length}
        minWidth={1000}
        emptyMessage={query || status ? 'No emails match your search.' : 'No emails sent yet.'}
      />
    </section>
  )
}
