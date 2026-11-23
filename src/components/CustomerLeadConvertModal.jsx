import { useEffect, useState } from 'react'
import { saveCustomerLead } from '../api.js'
import { CUSTOMER_CATEGORIES, findLabel } from './CustomerCaseShared.jsx'
import { LEAD_STATUSES } from './CustomerLeadShared.jsx'

export default function CustomerLeadConvertModal({ token, caseData, departments, onClose, onCreated }) {
  const [form, setForm] = useState({ lead_status: 'new', follow_up_date: '', estimated_value: '', notes: '' })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = event => { if (event.key === 'Escape' && !saving) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])

  const set = (key, value) => setForm(current => ({ ...current, [key]: value }))
  async function submit(event) {
    event.preventDefault()
    if (saving) return
    if (form.estimated_value !== '' && (!Number.isFinite(Number(form.estimated_value)) || Number(form.estimated_value) < 0)) {
      setError('Enter a valid estimated value')
      return
    }
    setSaving(true)
    setError('')
    const res = await saveCustomerLead(token, null, { case_number: caseData.case_number, ...form })
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not create the lead'); return }
    onCreated(res.lead)
  }

  return (
    <>
      <div className="drawer-backdrop ci-backdrop" onClick={() => !saving && onClose()} />
      <div className="drawer-panel ci-drawer-panel ci-lead-convert" role="dialog" aria-modal="true" aria-label={`Convert ${caseData.case_number} to lead`}>
        <div className="drawer-header ci-drawer-header">
          <span className="ci-drawer-title">Convert to Lead</span>
          <button type="button" className="drawer-close-btn" onClick={onClose} disabled={saving} aria-label="Close">×</button>
        </div>
        <div className="drawer-body ci-drawer-body">
          <p className="ci-form-note">A separate lead will be linked to this case. The original case and its conversation will remain unchanged.</p>
          {error && <div className="inv-alert ci-error">⚠ {error}</div>}
          <dl className="ci-dl ci-lead-prefill">
            <div><dt>Original Case</dt><dd><strong className="ci-case-no">{caseData.case_number}</strong></dd></div>
            <div><dt>Customer</dt><dd>{caseData.customer_name}</dd></div>
            <div><dt>Email</dt><dd>{caseData.customer_email}</dd></div>
            <div><dt>Phone</dt><dd>{caseData.customer_phone || '—'}</dd></div>
            <div><dt>Category</dt><dd>{findLabel(CUSTOMER_CATEGORIES, caseData.category)}</dd></div>
            <div><dt>Assigned Department</dt><dd>{departments.find(item => item.id === caseData.assigned_department)?.name || caseData.assigned_department || '—'}</dd></div>
            <div><dt>Assigned Staff</dt><dd>{caseData.assigned_employee_name || '—'}</dd></div>
            <div className="ci-lead-prefill-wide"><dt>Subject</dt><dd>{caseData.subject}</dd></div>
          </dl>
          <form id="ci-convert-lead-form" className="ci-form" onSubmit={submit}>
            <div className="inv-form-grid two">
              <label className="inv-field">
                <span>Lead Status</span>
                <select value={form.lead_status} onChange={event => set('lead_status', event.target.value)}>
                  {LEAD_STATUSES.map(status => <option key={status.id} value={status.id}>{status.label}</option>)}
                </select>
              </label>
              <label className="inv-field">
                <span>Follow-Up Date</span>
                <input type="date" value={form.follow_up_date} onChange={event => set('follow_up_date', event.target.value)} />
              </label>
              <label className="inv-field">
                <span>Estimated Value (optional)</span>
                <input type="number" min="0" step="0.01" value={form.estimated_value} onChange={event => set('estimated_value', event.target.value)} placeholder="0.00" />
              </label>
            </div>
            <label className="inv-field">
              <span>Lead Notes</span>
              <textarea rows={5} maxLength={10000} value={form.notes} onChange={event => set('notes', event.target.value)} placeholder="Add lead-specific notes…" />
            </label>
          </form>
        </div>
        <div className="ci-drawer-footer">
          <button type="button" className="inv-btn" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="submit" form="ci-convert-lead-form" className="inv-btn primary" disabled={saving}>{saving ? 'Creating…' : 'Create Lead'}</button>
        </div>
      </div>
    </>
  )
}
