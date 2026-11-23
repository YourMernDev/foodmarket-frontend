import { useEffect, useMemo, useState } from 'react'
import { fetchCustomerLead, saveCustomerLead } from '../api.js'
import {
  CUSTOMER_CATEGORIES, fmtDate, CategoryBadge, AssignmentFields,
} from './CustomerCaseShared.jsx'
import { LEAD_STATUSES, LeadStatusBadge, fmtDateOnly, fmtLeadValue } from './CustomerLeadShared.jsx'

function leadForm(lead) {
  return {
    customer_name: lead.customer_name || '', customer_email: lead.customer_email || '', customer_phone: lead.customer_phone || '',
    category: lead.category || '', subject: lead.subject || '', lead_status: lead.lead_status || 'new',
    assigned_department: lead.assigned_department || '', assigned_employee_id: lead.assigned_employee_id || '',
    follow_up_date: lead.follow_up_date || '', estimated_value: lead.estimated_value ?? '', notes: lead.notes || '',
  }
}

export default function CustomerLeadWorkspace({ leadRef, token, config, toast, onBack, onOpenCase }) {
  const departments = config?.departments || []
  const employees = useMemo(() => (config?.employees || []).filter(employee => employee.active !== false), [config])
  const [lead, setLead] = useState(null)
  const [edit, setEdit] = useState(null)
  const [editing, setEditing] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    setLoading(true); setError('')
    fetchCustomerLead(token, leadRef).then(res => {
      if (!alive) return
      setLoading(false)
      if (!res.ok) { setError(res.error || 'Could not load the lead'); return }
      setLead(res.lead); setEdit(leadForm(res.lead))
    })
    return () => { alive = false }
  }, [token, leadRef])

  const dirty = lead && edit && Object.keys(edit).some(key => String(edit[key] ?? '') !== String(lead[key] ?? ''))
  const set = (key, value) => setEdit(current => ({ ...current, [key]: value }))

  async function save() {
    if (!dirty || saving) return
    const changes = {}
    for (const key of Object.keys(edit)) if (String(edit[key] ?? '') !== String(lead[key] ?? '')) changes[key] = edit[key]
    setSaving(true)
    const res = await saveCustomerLead(token, lead.lead_number, changes)
    setSaving(false)
    if (!res.ok) { toast?.show?.(res.error || 'Could not update the lead', 'error'); return }
    setLead(res.lead); setEdit(leadForm(res.lead)); setEditing(false)
    toast?.show?.(`${res.lead.lead_number} updated`, 'success')
  }

  if (error) return <div className="inv-wrap ci-wrap"><button type="button" className="ci-back" onClick={onBack}>← Back to Leads</button><div className="inv-alert ci-error">⚠ {error}</div></div>
  if (loading || !lead || !edit) return <div className="inv-wrap ci-wrap"><button type="button" className="ci-back" onClick={onBack}>← Back to Leads</button><div className="ci-muted">Loading lead…</div></div>

  return (
    <div className="inv-wrap ci-wrap ci-case ci-lead-workspace">
      <button type="button" className="ci-back" onClick={onBack}>← Back to Leads</button>
      <header className="ci-case-head">
        <div className="ci-case-head-main">
          <div className="ci-case-title"><h2>{lead.lead_number}</h2><LeadStatusBadge id={lead.lead_status} /></div>
          <div className="ci-case-customer">
            <strong>{lead.customer_name}</strong>
            <a href={`mailto:${lead.customer_email}`}>{lead.customer_email}</a>
            {lead.customer_phone && <a href={`tel:${lead.customer_phone.replace(/[^\d+]/g, '')}`}>{lead.customer_phone}</a>}
          </div>
        </div>
        <div className="ci-case-actions">
          <button type="button" className="inv-btn" onClick={() => onOpenCase(lead.case_number)}>Open Original Case</button>
          <button type="button" className="inv-btn primary" onClick={() => {
            if (editing) setEdit(leadForm(lead))
            setEditing(value => !value)
          }}>{editing ? 'Cancel Edit' : 'Edit Lead'}</button>
        </div>
      </header>

      <div className="ci-case-grid">
        <main className="ci-case-main">
          <section className="ci-card">
            <div className="ci-card-head"><h3>Lead Details</h3>{!editing && <LeadStatusBadge id={lead.lead_status} />}</div>
            {editing ? (
              <div className="ci-form">
                <div className="inv-form-grid two">
                  <label className="inv-field"><span>Customer Name</span><input value={edit.customer_name} onChange={e => set('customer_name', e.target.value)} maxLength={150} /></label>
                  <label className="inv-field"><span>Email</span><input type="email" value={edit.customer_email} onChange={e => set('customer_email', e.target.value)} maxLength={255} /></label>
                  <label className="inv-field"><span>Phone</span><input value={edit.customer_phone} onChange={e => set('customer_phone', e.target.value)} maxLength={50} /></label>
                  <label className="inv-field"><span>Category</span><select value={edit.category} onChange={e => set('category', e.target.value)}>{CUSTOMER_CATEGORIES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
                </div>
                <label className="inv-field"><span>Subject</span><input value={edit.subject} onChange={e => set('subject', e.target.value)} maxLength={255} /></label>
                <div className="inv-form-grid two">
                  <label className="inv-field"><span>Lead Status</span><select value={edit.lead_status} onChange={e => set('lead_status', e.target.value)}>{LEAD_STATUSES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
                  <label className="inv-field"><span>Follow-Up Date</span><input type="date" value={edit.follow_up_date} onChange={e => set('follow_up_date', e.target.value)} /></label>
                  <label className="inv-field"><span>Estimated Value</span><input type="number" min="0" step="0.01" value={edit.estimated_value} onChange={e => set('estimated_value', e.target.value)} /></label>
                  <AssignmentFields departments={departments} employees={employees} dept={edit.assigned_department} staff={edit.assigned_employee_id} currentStaffName={lead.assigned_employee_name} onDept={value => set('assigned_department', value)} onStaff={value => set('assigned_employee_id', value)} />
                </div>
                <label className="inv-field"><span>Lead Notes</span><textarea rows={7} maxLength={10000} value={edit.notes} onChange={e => set('notes', e.target.value)} /></label>
                <div className="ci-details-actions">
                  <button type="button" className="inv-btn" onClick={() => { setEdit(leadForm(lead)); setEditing(false) }} disabled={saving}>Cancel</button>
                  <button type="button" className="inv-btn primary" onClick={save} disabled={!dirty || saving}>{saving ? 'Saving…' : 'Save Lead'}</button>
                </div>
              </div>
            ) : (
              <dl className="ci-dl ci-lead-dl">
                <div><dt>Customer Name</dt><dd>{lead.customer_name}</dd></div>
                <div><dt>Email</dt><dd><a href={`mailto:${lead.customer_email}`}>{lead.customer_email}</a></dd></div>
                <div><dt>Phone</dt><dd>{lead.customer_phone || '—'}</dd></div>
                <div><dt>Category</dt><dd><CategoryBadge id={lead.category} /></dd></div>
                <div className="ci-lead-wide"><dt>Subject</dt><dd>{lead.subject}</dd></div>
                <div><dt>Follow-Up Date</dt><dd>{fmtDateOnly(lead.follow_up_date)}</dd></div>
                <div><dt>Estimated Value</dt><dd>{fmtLeadValue(lead.estimated_value)}</dd></div>
                <div className="ci-lead-wide"><dt>Lead Notes</dt><dd className="ci-lead-notes">{lead.notes || '—'}</dd></div>
              </dl>
            )}
          </section>
        </main>
        <aside className="ci-case-side">
          <section className="ci-card">
            <div className="ci-card-head"><h3>Related Case</h3></div>
            <button type="button" className="ci-lead-case-link" onClick={() => onOpenCase(lead.case_number)}>{lead.case_number}</button>
            <p className="ci-muted">Messages, attachments, internal notes and email replies remain on the original case.</p>
          </section>
          <section className="ci-card">
            <div className="ci-card-head"><h3>Assignment</h3></div>
            <dl className="ci-dl ci-lead-side-dl">
              <div><dt>Department</dt><dd>{departments.find(item => item.id === lead.assigned_department)?.name || lead.assigned_department || '—'}</dd></div>
              <div><dt>Assigned Staff</dt><dd>{lead.assigned_employee_name || '—'}</dd></div>
            </dl>
          </section>
          <section className="ci-card">
            <div className="ci-card-head"><h3>History</h3></div>
            <dl className="ci-dl ci-lead-side-dl">
              <div><dt>Created</dt><dd>{fmtDate(lead.created_at)}</dd></div>
              <div><dt>Last Updated</dt><dd>{fmtDate(lead.updated_at)}</dd></div>
              <div><dt>Created By</dt><dd>{lead.created_by || '—'}</dd></div>
              <div><dt>Updated By</dt><dd>{lead.updated_by || '—'}</dd></div>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  )
}
