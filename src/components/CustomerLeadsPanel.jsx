import { useEffect, useMemo, useState } from 'react'
import DataTable, { useTableColumns } from './DataTable.jsx'
import { fetchCustomerLeads } from '../api.js'
import { CUSTOMER_CATEGORIES, CategoryBadge, assignedLabel, employeeName, fmtDate } from './CustomerCaseShared.jsx'
import { LEAD_STATUSES, LeadStatusBadge, fmtDateOnly } from './CustomerLeadShared.jsx'

export default function CustomerLeadsPanel({ token, departments, employees, onOpenLead, onCounts }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [assigned, setAssigned] = useState('')
  const [category, setCategory] = useState('')

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300)
    return () => clearTimeout(timer)
  }, [search])

  useEffect(() => {
    let alive = true
    setLoading(true)
    fetchCustomerLeads(token, { q: query, status, assigned, category }).then(res => {
      if (!alive) return
      setLoading(false)
      if (!res.ok) { setError(res.error || 'Could not load leads'); return }
      setError('')
      setRows(res.leads || [])
      onCounts?.(res)
    })
    return () => { alive = false }
  }, [token, query, status, assigned, category, onCounts])

  const columnDefs = useMemo(() => [
    { id: 'lead_number', label: 'Lead #', nowrap: true, width: 130, render: row => <strong className="ci-case-no">{row.lead_number}</strong> },
    { id: 'customer', label: 'Customer', render: row => <div className="ci-customer"><span>{row.customer_name}</span><small>{row.customer_email}</small></div> },
    { id: 'category', label: 'Category', nowrap: true, render: row => <CategoryBadge id={row.category} /> },
    { id: 'subject', label: 'Subject', render: row => <span className="ci-subject">{row.subject}</span> },
    { id: 'status', label: 'Status', nowrap: true, render: row => <LeadStatusBadge id={row.lead_status} /> },
    { id: 'follow_up', label: 'Follow-Up', nowrap: true, render: row => fmtDateOnly(row.follow_up_date) },
    { id: 'assigned', label: 'Assigned To', render: row => assignedLabel(row, departments) },
    { id: 'created', label: 'Created', nowrap: true, render: row => fmtDate(row.created_at) },
    { id: 'updated', label: 'Last Updated', nowrap: true, render: row => fmtDate(row.updated_at) },
  ], [departments])
  const columns = useTableColumns('customer-inbox-leads', columnDefs)
  const filtered = Boolean(query || status || assigned || category)

  return (
    <section className="inv-panel">
      <div className="inv-panel-head">
        <h3>Leads</h3>
        <div className="orv-panel-corner">
          <span style={{ fontSize: 13, opacity: 0.7 }}>{loading ? 'Loading…' : `${rows.length} lead${rows.length === 1 ? '' : 's'}`}</span>
          {columns.menu}
        </div>
      </div>
      {error && <div className="inv-alert ci-error" style={{ margin: '0 0 10px' }}>⚠ {error}</div>}
      <div className="inv-tracker-toolbar ci-lead-toolbar">
        <input className="inv-input" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search leads..." aria-label="Search leads" />
        <select className="inv-input ci-filter" value={status} onChange={event => setStatus(event.target.value)} aria-label="Lead status">
          <option value="">All Lead Statuses</option>
          {LEAD_STATUSES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <select className="inv-input ci-filter" value={assigned} onChange={event => setAssigned(event.target.value)} aria-label="Assigned To">
          <option value="">Assigned To: Anyone</option>
          <option value="unassigned">Unassigned staff</option>
          {employees.map(employee => <option key={employee.id} value={String(employee.id)}>{employeeName(employee)}</option>)}
        </select>
        <select className="inv-input ci-filter" value={category} onChange={event => setCategory(event.target.value)} aria-label="Lead category">
          <option value="">All Categories</option>
          {CUSTOMER_CATEGORIES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </div>
      <DataTable
        columns={columns.columns}
        rows={rows}
        rowKey="id"
        onRowClick={onOpenLead}
        loading={loading && !rows.length}
        minWidth={1120}
        emptyMessage={filtered ? 'No leads match your search or filters.' : 'No leads yet. Convert a customer case when it becomes a business opportunity.'}
      />
    </section>
  )
}
