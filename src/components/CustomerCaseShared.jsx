// Customer Inbox — shared constants and small UI pieces used by the inbox list
// (CustomerInboxTab) and the case workspace (CustomerCaseWorkspace).

// The six supported customer categories. Keep this list exact — additional
// categories are only added on explicit request. Ids must match the API.
export const CUSTOMER_CATEGORIES = [
  { id: 'suggestion', label: 'Suggestion', short: 'Suggestion' },
  { id: 'complaint', label: 'Complaint', short: 'Complaint' },
  { id: 'product_request', label: 'Product Request', short: 'Product Request' },
  { id: 'catering', label: 'Catering', short: 'Catering' },
  { id: 'online_order', label: 'Online Order / Website Issue', short: 'Online Order' },
  { id: 'general_question', label: 'General Question', short: 'General Question' },
]

export const CASE_STATUSES = [
  { id: 'new', label: 'New' },
  { id: 'open', label: 'Open' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'closed', label: 'Closed' },
]

export const CASE_PRIORITIES = [
  { id: 'normal', label: 'Normal' },
  { id: 'important', label: 'Important' },
  { id: 'urgent', label: 'Urgent' },
]

export const CASE_SOURCES = { staff_portal: 'Staff Portal', website: 'Website', email: 'Email' }

export const findLabel = (list, id, key = 'label') => list.find(x => x.id === id)?.[key] || id || '—'

// The API stores timestamps in UTC ("YYYY-MM-DD HH:MM:SS"); show them in store time.
export function fmtDate(value, opts = {}) {
  if (!value) return '—'
  const d = new Date(String(value).replace(' ', 'T') + 'Z')
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZone: 'America/New_York', ...opts,
  })
}

export function employeeName(e) {
  return e.displayName || [e.firstName, e.lastName].filter(Boolean).join(' ') || String(e.id)
}

export function assignedLabel(row, departments) {
  if (row.assigned_employee_name) return row.assigned_employee_name
  if (row.assigned_department) return departments.find(d => d.id === row.assigned_department)?.name || row.assigned_department
  return 'Unassigned'
}

export const CategoryBadge = ({ id }) => <span className="ci-badge ci-cat">{findLabel(CUSTOMER_CATEGORIES, id, 'short')}</span>
export const StatusBadge = ({ id }) => <span className={`ci-badge ci-status ci-status-${id}`}>{findLabel(CASE_STATUSES, id)}</span>
export const PriorityBadge = ({ id }) => id === 'normal'
  ? <span className="ci-priority-normal">Normal</span>
  : <span className={`ci-badge ci-priority-${id}`}>{findLabel(CASE_PRIORITIES, id)}</span>

// Staff filtered to the chosen department (all staff when none is chosen).
export function staffOptions(employees, deptId) {
  return deptId ? employees.filter(e => e.departmentId === deptId) : employees
}

// Department + staff pickers over the portal's existing departments/employees.
export function AssignmentFields({ departments, employees, dept, staff, onDept, onStaff, disabled = false, currentStaffName = '' }) {
  const options = staffOptions(employees, dept)
  // Keep a current assignee visible even if they're inactive or in another department.
  const missing = staff && !options.some(x => String(x.id) === staff)
  return (
    <>
      <label className="inv-field">
        <span>Assigned Department</span>
        <select value={dept} disabled={disabled} onChange={e => {
          const next = e.target.value
          onDept(next)
          // Drop a staff pick that isn't in the newly chosen department.
          if (staff && next && !staffOptions(employees, next).some(x => String(x.id) === staff)) onStaff('')
        }}>
          <option value="">— None —</option>
          {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </label>
      <label className="inv-field">
        <span>Assigned Staff</span>
        <select value={staff} disabled={disabled} onChange={e => onStaff(e.target.value)}>
          <option value="">— Unassigned —</option>
          {missing && <option value={staff}>{currentStaffName || staff}</option>}
          {options.map(e => <option key={e.id} value={String(e.id)}>{employeeName(e)}</option>)}
        </select>
      </label>
    </>
  )
}
