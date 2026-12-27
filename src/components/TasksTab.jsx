import DateRangePicker from './DateRangePicker.jsx'
import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { useDismiss } from '../useDismiss.js'
import { API_BASE, fetchOrders, fetchJobs as fetchTasks, createJob as apiCreateTask, updateJob as apiUpdateTask, deleteJob as apiDeleteTask, fetchJobActivity, fetchJobSessions, selfStartJob, fetchBundles, createBundle, updateBundle, deleteBundle, assignBundle, unassignBundle, uploadRequestPhoto, floorWorkRequest, teamsRequest } from '../api.js'
import ConfirmModal from './ConfirmModal.jsx'
import DailyChecklist from './DailyChecklist.jsx'
import { HelpingOthersCard, PersonPicker, QuestionsCard, ReportingGroups, TaskTeamActions, WaitingRequestsCard } from './TaskTeams.jsx'
import { loadPdfLogo, drawPdfLogo } from '../pdfLogo.js'
import { usePersistedView } from '../persistedView.js'

const TASKS_KEY = 'orvion_tasks'
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// Config for the note/reason modal shown before each Start Task action.
// Start and Resume both send workStatus 'in_progress' but are different
// prompts — the server tells them apart by the task's current work_status.
const WORK_ACTION_MODALS = {
  start:  { targetStatus: 'in_progress', title: 'Start Task', question: 'What will you be working on?', placeholder: 'e.g. Updating margins on Invoice #2451', required: true, confirmLabel: 'Start Task' },
  pause:  { targetStatus: 'paused', title: 'Pause Task', question: 'Why are you pausing this task?', placeholder: 'e.g. Waiting for manager confirmation', required: true, confirmLabel: 'Pause Task' },
  resume: { targetStatus: 'in_progress', title: 'Resume Task', question: 'Resume note (optional)', placeholder: 'e.g. Manager confirmed the margin, continuing.', required: false, confirmLabel: 'Resume Task' },
  stop:   { targetStatus: 'stopped', title: 'Stop Task', question: 'Why are you stopping this task?', placeholder: 'e.g. Shift ended, need to continue tomorrow', required: true, confirmLabel: 'Stop Task' },
  cancel: { targetStatus: 'cancelled', title: 'Cancel Task', question: 'Why are you cancelling this task?', placeholder: 'e.g. No longer required', required: true, confirmLabel: 'Cancel Task' },
  // A previously stopped session is being picked back up. The task was never
  // completed, so this is a fresh session (new employee, new timer from
  // 00:00:00) — the old stopped session stays in history untouched.
  continue: { targetStatus: 'in_progress', title: 'Continue Task', question: 'What will you be working on?', placeholder: 'e.g. Continuing biryani preparation from where it was stopped.', required: true, confirmLabel: 'Continue Task' },
}

// Shown when the person is already working on another task.
function SwitchReasonField({ running, value, onChange }) {
  return (
    <div style={{ marginTop: 12, textAlign: 'left' }}>
      <p style={{ margin: '0 0 4px', fontSize: 13 }}>
        <strong>{running.length ? `“${running.join('”, “')}”` : 'Another task'}</strong> is running and will be paused.
      </p>
      <p style={{ fontWeight: 600, margin: '8px 0 4px' }}>Why are you switching? *</p>
      <textarea
        style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--surface2)', color: 'var(--text1)', font: 'inherit', resize: 'vertical', boxSizing: 'border-box' }}
        placeholder="e.g. Manager asked me to unload the truck"
        value={value}
        onChange={e => onChange(e.target.value)}
        rows={2}
      />
    </div>
  )
}

const ACTIVITY_ACTION_LABELS = {
  STARTED: 'Started',
  PAUSED: 'Paused',
  RESUMED: 'Resumed',
  CONTINUED: 'Continued',
  STOPPED: 'Stopped',
  CANCELLED: 'Cancelled',
  COMPLETED: 'Completed',
  REASSIGNED: 'Reassigned',
}

function readJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) || fallback } catch { return fallback }
}
function writeJson(key, data) {
  localStorage.setItem(key, JSON.stringify(data))
}

function emptyForm() {
  return {
    title: '',
    description: '',
    assignTo: 'department',
    employeeId: '',
    departmentId: '',
    dueDate: '',
    dueTime: '',
    priority: 'normal',
    type: 'once',
    recurringDays: [],
    imageFile: null,
    imagePreview: '',
  }
}

function isPastDue(task) {
  if (!task.dueDate) return false
  const now = new Date()
  const due = task.dueTime
    ? new Date(`${task.dueDate}T${task.dueTime}`)
    : new Date(`${task.dueDate}T23:59:59`)
  return now > due
}

function formatDue(task) {
  if (!task.dueDate) return null
  return task.dueTime ? `${task.dueDate} at ${task.dueTime}` : task.dueDate
}

// Finished delivery tasks only: compares when it was completed against the
// delivery date/time it was due. Returns null if there is nothing to compare.
function deliveryResult(task) {
  if (task.type !== 'delivery' || !task.completedAt || !task.dueDate) return null
  const due = new Date(`${task.dueDate}T${task.dueTime || '23:59:59'}`)
  const lateMinutes = Math.ceil((new Date(task.completedAt) - due) / 60000)
  if (lateMinutes <= 0) return { late: false, label: 'On time' }
  const hours = Math.floor(lateMinutes / 60)
  const minutes = lateMinutes % 60
  return { late: true, label: `Late by ${hours ? `${hours}h ` : ''}${minutes}m` }
}

// Online orders keep the customer's delivery date/time in free-form meta, with
// the same keys the Online Orders screen reads.
const ORDER_DATE_KEYS = ['delivery_date', 'delivery date', 'local delivery']
const ORDER_TIME_KEYS = ['delivery_time', 'delivery time', 'select delivery time']
const CLOSED_ORDER_STATUSES = ['cancelled', 'refunded', 'failed', 'archived', 'trash', 'deleted', 'permanent_deleted']

function orderMetaValue(order, keys) {
  const found = (order.meta_data || []).find(item => {
    const key = String(item.key || '').toLowerCase()
    const display = String(item.display_key || '').toLowerCase()
    return keys.some(wanted => key.includes(wanted) || display.includes(wanted))
  })
  return String(found?.display_value || found?.value || '')
}

// Best effort for pre-filling the date input; blank if it can't be read.
function orderDateInput(value) {
  const iso = value.match(/\d{4}-\d{2}-\d{2}/)
  if (iso) return iso[0]
  const d = new Date(value)
  if (!value || Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// For a window like "2:00 PM - 4:00 PM" this takes the end, since it's a deliver-by time.
function orderTimeInput(value) {
  const times = [...value.matchAll(/(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m/gi)]
  const last = times[times.length - 1]
  if (last) {
    const hour = (Number(last[1]) % 12) + (last[3].toLowerCase() === 'p' ? 12 : 0)
    return `${String(hour).padStart(2, '0')}:${last[2] || '00'}`
  }
  const plain = [...value.matchAll(/\b(\d{1,2}):(\d{2})\b/g)].pop()
  return plain ? `${plain[1].padStart(2, '0')}:${plain[2]}` : ''
}

function orderDeliveryWhen(order) {
  return [orderMetaValue(order, ORDER_DATE_KEYS), orderMetaValue(order, ORDER_TIME_KEYS)].filter(Boolean).join(' | ')
}

// Live timer for the Start Task tab: elapsed time is always derived from
// server timestamps (accumulatedSeconds + runningSince), never from a
// browser-only counter — a refresh or a different device recomputes the
// same value from the same source.
function computeElapsedSeconds(task, nowMs) {
  const acc = task.accumulatedSeconds || 0
  if (task.workStatus === 'in_progress' && task.runningSince) {
    const running = Math.floor((nowMs - new Date(task.runningSince).getTime()) / 1000)
    return acc + Math.max(0, running)
  }
  if (task.workStatus === 'stopped') {
    return task.finalDurationSeconds != null ? task.finalDurationSeconds : acc
  }
  return acc
}

function formatHMS(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds || 0))
  const hh = String(Math.floor(s / 3600)).padStart(2, '0')
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

// Task timestamps come from the server as absolute UTC instants (ISO strings
// with a real offset). Leaving `timeZone` unset makes the browser render them
// in whatever timezone the current device is set to — no manual selection,
// and two viewers in different countries see the same instant converted to
// their own clock automatically. `timeZoneName: 'short'` gives an
// abbreviation (EDT, PKT) where the browser has one, or a GMT offset otherwise.
function formatFullTimestamp(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleString([], {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true,
    timeZoneName: 'short',
  })
}

// Office "All Task Sessions" date filter: boundaries are computed from the
// *viewer's* local clock (same convention as formatFullTimestamp above), then
// compared against each session's startedAt instant — so "Today" means today
// in whoever is looking at the screen, not the server's timezone.
function startOfLocalDay(d) {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}
function endOfLocalDay(d) {
  const x = new Date(d)
  x.setHours(23, 59, 59, 999)
  return x
}

// Chronological Start/Pause/Resume/Stop/Cancel/Complete history for one task.
// Read-only — notes are entered once through the action modals and persisted
// server-side; this just renders what's already stored.
function TaskActivityList({ entries, loading }) {
  if (loading && !entries) return <div style={{ color: 'var(--text3)', fontSize: 13, padding: '8px 0' }}>Loading…</div>
  if (!entries || entries.length === 0) return <div style={{ color: 'var(--text3)', fontSize: 13, padding: '8px 0' }}>No activity yet.</div>
  return (
    <div className="task-activity-list">
      {entries.map(e => (
        <div key={e.id} className="task-activity-item">
          <div className="task-activity-line">
            <strong>{formatFullTimestamp(e.createdAt)}</strong> — {ACTIVITY_ACTION_LABELS[e.action] || e.action} by {e.employeeName || '—'}
          </div>
          {e.note && <div className="task-activity-note">{e.note}</div>}
        </div>
      ))}
    </div>
  )
}

function TaskCard({ task, deptName, empName, canManage, onComplete, onDelete, onReopen, onEdit, onReassign, done }) {
  const isUrgent = task.priority === 'urgent'
  const overdue = !done && isPastDue(task)
  const assignLabel = task.assignTo === 'employee' && task.employeeId
    ? empName(task.employeeId)
    : `${deptName(task.departmentId)} (whole dept)`
  const due = formatDue(task)
  const isDelivery = task.type === 'delivery'
  const delivery = done ? deliveryResult(task) : null
  const timeTaken = isDelivery && done ? computeElapsedSeconds(task, Date.now()) : 0

  return (
    <div className={`task-card${isUrgent ? ' task-urgent' : ''}${overdue ? ' task-overdue' : ''}${done ? ' task-done' : ''}`}>
      <div className="task-card-header">
        <div className="task-card-left">
          <div className="task-card-title">
            {task.title}
          </div>
          <div className="task-card-pills">
            {done && <span className="task-pill completed">✓ Completed</span>}
            {isUrgent && <span className="task-pill urgent">URGENT</span>}
            {overdue && <span className="task-pill overdue">OVERDUE</span>}
            {task.type === 'recurring' && <span className="task-pill recurring">↻ Recurring</span>}
            {isDelivery && <span className="task-pill delivery">🚚 Delivery</span>}
            {delivery && <span className={`task-pill ${delivery.late ? 'delivery-late' : 'delivery-ontime'}`}>{delivery.label}</span>}
          </div>
        </div>
        <div className="task-card-tags">
          <span className="task-tag">{deptName(task.departmentId)}</span>
          {due && <span className={`task-tag${overdue ? ' red' : ''}`}>{isDelivery ? `Deliver by ${due}` : due}</span>}
        </div>
      </div>

      {task.description && <p className="task-card-desc" style={isDelivery ? { whiteSpace: 'pre-line' } : undefined}>{task.description}</p>}

      {task.imagePath && (
        <a href={`${API_BASE}/${task.imagePath}`} target="_blank" rel="noreferrer" className="task-card-image">
          <img src={`${API_BASE}/${task.imagePath}`} alt="Task attachment" loading="lazy" />
        </a>
      )}

      <div className="task-card-meta">
        <span className="task-assigned-to">
          Assigned to <strong>{assignLabel}</strong>
        </span>
        {done && task.completedAt && (
          <span className="task-completed-info">
            Completed by <strong>{task.completedBy ? empName(task.completedBy) : '—'}</strong> · {formatFullTimestamp(task.completedAt)}
          </span>
        )}
        {timeTaken > 0 && (
          <span className="task-completed-info">Time taken: <strong>{formatHMS(timeTaken)}</strong></span>
        )}
      </div>

      {done && task.completedNote && (
        <p className="task-completed-note">“{task.completedNote}”</p>
      )}

      <div className="task-card-actions">
        {!done && canManage && onEdit && (
          <button className="task-btn task-btn-edit" onClick={onEdit}>Edit</button>
        )}
        {!done && onComplete && (
          <button className="task-btn task-btn-complete" onClick={onComplete}>Mark Complete</button>
        )}
        {done && onReopen && canManage && (
          <button className="task-btn task-btn-reopen" onClick={onReopen}>Reopen</button>
        )}
        {!done && canManage && onReassign && (
          <button className="task-btn task-btn-reassign" onClick={onReassign}>Reassign</button>
        )}
        {canManage && onDelete && (
          <button className="task-btn task-btn-delete" onClick={onDelete}>Delete</button>
        )}
      </div>
    </div>
  )
}

// Small card on the Task Board. Click opens the full task (TaskCard) in a pop-up.
function friendlyDue(task) {
  if (!task.dueDate) return ''
  const today = new Date(); const d = new Date(`${task.dueDate}T12:00:00`)
  const dayDiff = Math.round((new Date(d.toDateString()) - new Date(today.toDateString())) / 86400000)
  const day = dayDiff === 0 ? 'Today' : dayDiff === 1 ? 'Tomorrow' : dayDiff === -1 ? 'Yesterday'
    : Math.abs(dayDiff) < 7 ? d.toLocaleDateString('en-US', { weekday: 'short' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  if (!task.dueTime) return day
  const [h, m] = task.dueTime.split(':').map(Number)
  return `${day} ${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h >= 12 ? 'PM' : 'AM'}`
}

function BoardCard({ task, assignLabel, deptLabel, done, onOpen }) {
  const overdue = !done && isPastDue(task)
  const due = friendlyDue(task)
  const paused = task.workStatus === 'paused'
  return (
    <button type="button" className={`tb-card${task.priority === 'urgent' ? ' urgent' : ''}${overdue ? ' overdue' : ''}${done ? ' done' : ''}`} onClick={onOpen}>
      <span className="tb-card-title">{done && <span className="tb-check">✓</span>}{task.title}</span>
      <span className="tb-card-meta">
        <span className="tb-card-who">{assignLabel}</span>
        {deptLabel && <span className="tb-card-dept">{deptLabel}</span>}
      </span>
      <span className="tb-card-tags">
        {task.priority === 'urgent' && <span className="tb-tag urgent">Urgent</span>}
        {overdue && <span className="tb-tag overdue">Overdue</span>}
        {paused && <span className="tb-tag paused">Paused</span>}
        {due && !done && <span className={`tb-tag due${overdue ? ' red' : ''}`}>⏱ {due}</span>}
        {done && task.completedAt && <span className="tb-tag due">{new Date(task.completedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span>}
        {task.type === 'recurring' && <span className="tb-tag" title="Repeats">↻</span>}
        {task.imagePath && <span className="tb-tag" title="Has a photo">📷</span>}
      </span>
    </button>
  )
}

export default function TasksTab({ config, dept, session, access, adminOverride = false, toast }) {
  const [tasks, setTasks] = useState(() => readJson(TASKS_KEY, []))
  const [active, setActive] = usePersistedView('tasks', 'active')
  const [form, setForm] = useState(emptyForm)
  const [jobNames, setJobNames] = useState([])
  const [jobSuggestOpen, setJobSuggestOpen] = useState(false)

  useEffect(() => {
    if (active !== 'create' || !session?.token) return
    floorWorkRequest(session.token, 'GET', '/joblist')
      .then(data => setJobNames(data.jobs || []))
      .catch(() => {})
  }, [active, session?.token])

  const deptJobNames = jobNames.filter((job, index) =>
    (!form.departmentId || job.dept === form.departmentId) &&
    jobNames.findIndex(other => other.name === job.name && (!form.departmentId || other.dept === form.departmentId)) === index
  )
  const jobSuggestions = deptJobNames
    .filter(job => job.name !== form.title && job.name.toLowerCase().includes(form.title.trim().toLowerCase()))
    .slice(0, 40)

  function pickJobName(title) {
    const job = deptJobNames.find(option => option.name === title)
    setForm(current => ({
      ...current,
      title,
      departmentId: current.departmentId || (job && assignableDepts.some(option => option.id === job.dept) ? job.dept : ''),
      description: current.description || job?.details || '',
    }))
  }

  // Task Board: the task opened in the pop-up, the search box, the ⋮ More menu.
  const [openTaskId, setOpenTaskId] = useState(null)
  const [boardSearch, setBoardSearch] = useState('')
  const [moreMenu, setMoreMenu] = useState(false)
  const [formNotice, setFormNotice] = useState('')
  const [completeModal, setCompleteModal] = useState(null)
  const [editingTask, setEditingTask] = useState(null)
  const [filterDept, setFilterDept] = useState('all')
  const [filterEmployee, setFilterEmployee] = useState('all')
  const [confirmDialog, setConfirmDialog] = useState(null)
  const hasBackend = Boolean(API_BASE)

  const [bundles, setBundles] = useState([])
  const [bundleTab, setBundleTab] = useState('list')
  const [bundleForm, setBundleForm] = useState({ name: '', description: '', departmentId: '', items: [{ title: '', description: '', priority: 'normal', type: 'recurring', recurringDays: [], dueTime: '' }] })
  const [bundleNotice, setBundleNotice] = useState('')
  const [editingBundle, setEditingBundle] = useState(null)
  const [assignModal, setAssignModal] = useState(null)
  const [assignEmployees, setAssignEmployees] = useState([])
  const [selectedRecurring, setSelectedRecurring] = useState(new Set())
  const [bundleNameModal, setBundleNameModal] = useState(false)
  const [newBundleName, setNewBundleName] = useState('')
  const [recurringDeptFilter, setRecurringDeptFilter] = useState('all')
  const [recurringSearch, setRecurringSearch] = useState('')
  const [recurringAssignModal, setRecurringAssignModal] = useState(null)
  const [recurringAssignTarget, setRecurringAssignTarget] = useState({ assignTo: 'department', departmentId: '', employeeId: '' })
  const [recurringCols, setRecurringCols] = useState({ title: true, department: true, priority: true, days: true, dueTime: true, actions: true })
  const [recurringColMenu, setRecurringColMenu] = useState(false)
  const recurringColMenuRef = useRef(null)
  useDismiss(recurringColMenuRef, recurringColMenu, () => setRecurringColMenu(false))
  const [reassignModal, setReassignModal] = useState(null) // { taskId, assignTo, departmentId, employeeId }
  const [reassignNotice, setReassignNotice] = useState('')
  const [deliveryOrders, setDeliveryOrders] = useState([])
  const [deliveryOrdersLoading, setDeliveryOrdersLoading] = useState(false)
  const [assignDelivery, setAssignDelivery] = useState(null) // { order, assignTo, departmentId, employeeId, dueDate, dueTime, notice, submitting }
  const [trashedTasks, setTrashedTasks] = useState([])
  const [trashLoading, setTrashLoading] = useState(false)
  const [nowTick, setNowTick] = useState(() => Date.now())
  const [workActionModal, setWorkActionModal] = useState(null) // { kind, taskId, note, error, submitting }
  const [taskActivity, setTaskActivity] = useState({}) // { [taskId]: [ {action, note, employeeName, createdAt} ] }
  const [activityLoading, setActivityLoading] = useState(false)
  const [activityViewTaskId, setActivityViewTaskId] = useState(null) // Office table "View Activity" modal
  const [jobSessions, setJobSessions] = useState([]) // historical session snapshots (job_sessions), from reassignment
  const [quickStartModal, setQuickStartModal] = useState(null) // { title, tag, customTag, note, error, submitting } — "Start My Own Task"

  // Office "All Task Sessions" search + filter bar — read-only, client-side
  // filtering over the already-loaded `officeSessions` list below.
  const [sessionSearch, setSessionSearch] = useState('')
  const [sessionStatusFilter, setSessionStatusFilter] = useState('all')
  const [sessionDateFrom, setSessionDateFrom] = useState('')
  const [sessionDateTo, setSessionDateTo] = useState('')

  const isUnrestricted = access.has('*') || adminOverride
  const canManageAll = isUnrestricted || access.has('jobs.manage')
  const canManageDept = canManageAll || access.has('jobs.manageDept')
  const canManageOtherDept = canManageAll || access.has('jobs.manageOtherDept')
  const [team, setTeam] = useState(null)
  const myMembers = team?.myMembers || []
  const canSeeTeamTasks = canManageDept || myMembers.length > 0
  const dailyOnly = !isUnrestricted && !access.has('jobs.viewSection')
  const [startTaskId, setStartTaskId] = useState(null)
  const myDeptId = session?.dept || dept?.id || ''
  // The session object nests the employee under `session.employee` (see
  // handleLogin in App.jsx / Dashboard.jsx's own use of session.employee?.id)
  // — there is no top-level session.employeeId. Reading the wrong field here
  // silently broke every "this task belongs to me specifically" match (self-
  // started tasks, and any task Office assigns to one named employee rather
  // than a whole department), even though dept-wide and Owner-wildcard
  // matches happened to still work and masked it.
  const myEmployeeId = session?.employee?.id || session?.employeeId || ''

  const reloadTeam = () => teamsRequest(session.token, 'GET').then(setTeam).catch(() => {})
  const teamChanged = () => reloadTeam().then(() => window.dispatchEvent(new Event('tasks-changed')))
  const view = dailyOnly ? 'daily' : active

  useEffect(() => {
    if (!hasBackend || !session?.token) return
    const onTaskNew = () => {
      reloadTasks()
      reloadTeam()
    }
    window.addEventListener('orv-task-new', onTaskNew)
    return () => window.removeEventListener('orv-task-new', onTaskNew)
  }, [session?.token])

  useEffect(() => {
    if (!hasBackend || !session?.token) return
    reloadTasks()
    reloadTeam()
    if (canManageDept || canManageOtherDept) {
      fetchBundles(session.token).then(data => {
        if (Array.isArray(data)) setBundles(data)
      }).catch(() => {})
      loadJobSessions()
    }
  }, [hasBackend, session?.token])

  // Online delivery orders for managers to assign, reloaded on opening the tab.
  useEffect(() => {
    if (active !== 'delivery' || !canManageDept || !hasBackend || !session?.token) return
    let cancelled = false
    setDeliveryOrdersLoading(true)
    fetchOrders(session.token).then(list => {
      if (cancelled) return
      setDeliveryOrders(list.filter(o => o._orderType === 'delivery' && !CLOSED_ORDER_STATUSES.includes(o.status)))
      setDeliveryOrdersLoading(false)
    })
    return () => { cancelled = true }
  }, [active, canManageDept, hasBackend, session?.token])

  // Drives the live "00:00:00" display on the Start Task tab. Purely visual —
  // it only re-renders the ticking number from server timestamps already in
  // state, it never writes anything to the backend.
  useEffect(() => {
    if (active !== 'startTask') return
    const id = setInterval(() => setNowTick(Date.now()), 1000)
    return () => clearInterval(id)
  }, [active])

  const allEmployees = (config.employees || []).filter(e => e.active !== false)
  const deptEmployees = allEmployees.filter(e => e.departmentId === myDeptId)
  const assignableEmployees = canManageAll ? allEmployees : deptEmployees
  const assignableDepts = canManageAll
    ? (config.departments || [])
    : (config.departments || []).filter(d => d.id === myDeptId)

  function syncTasks(next) {
    setTasks(next)
    writeJson(TASKS_KEY, next)
  }

  function pickTaskImage(file) {
    if (!file) return
    if (form.imagePreview) URL.revokeObjectURL(form.imagePreview)
    setForm(f => ({ ...f, imageFile: file, imagePreview: URL.createObjectURL(file) }))
  }

  function clearTaskImage() {
    if (form.imagePreview) URL.revokeObjectURL(form.imagePreview)
    setForm(f => ({ ...f, imageFile: null, imagePreview: '' }))
  }

  async function handleCreate(e) {
    e.preventDefault()
    setFormNotice('')
    if (!form.title.trim()) { setFormNotice('Task title is required.'); return }
    if (!form.departmentId) { setFormNotice('Please select a department.'); return }
    if (form.assignTo === 'employee' && !form.employeeId) { setFormNotice('Please select an employee.'); return }
    if (form.type === 'recurring' && form.recurringDays.length === 0) { setFormNotice('Select at least one repeat day.'); return }

    // Upload the attached image first (if any) so we can store its path with the task
    let imagePath = null
    if (form.imageFile && hasBackend && session?.token) {
      setFormNotice('Uploading image…')
      const up = await uploadRequestPhoto(session.token, form.imageFile)
      if (up.ok && up.url) { imagePath = up.url }
      else { setFormNotice(up.error || 'Could not upload image.'); return }
      setFormNotice('')
    }

    const payload = {
      imagePath,
      title: form.title.trim(),
      description: form.description.trim(),
      assignTo: form.assignTo,
      employeeId: form.assignTo === 'employee' ? form.employeeId : null,
      departmentId: form.departmentId,
      dueDate: form.dueDate || null,
      dueTime: form.dueTime || null,
      priority: form.priority,
      type: form.type,
      recurringDays: form.type === 'recurring' ? [...form.recurringDays] : [],
    }

    if (hasBackend && session?.token) {
      try {
        const saved = await apiCreateTask(session.token, payload)
        if (saved?.job) syncTasks([saved.job, ...tasks])
      } catch (err) {
        setFormNotice(err.message || 'Could not save task.')
        return
      }
    } else {
      const task = { ...payload, id: `task_${Date.now()}`, status: 'pending', createdByDept: myDeptId, createdAt: new Date().toISOString(), completedAt: null, completedBy: null, completedNote: '' }
      syncTasks([task, ...tasks])
    }
    setForm(emptyForm())
    setFormNotice('Task created successfully.')
    setActive('active')
  }

  function openAssignDelivery(order) {
    const meta = orderDeliveryWhen(order)
    setAssignDelivery({
      order,
      when: meta,
      assignTo: 'employee',
      departmentId: assignableDepts.length === 1 ? assignableDepts[0].id : '',
      employeeId: '',
      dueDate: orderDateInput(orderMetaValue(order, ORDER_DATE_KEYS)),
      dueTime: orderTimeInput(orderMetaValue(order, ORDER_TIME_KEYS)),
      notice: '',
      submitting: false,
    })
  }

  async function submitAssignDelivery(e) {
    e.preventDefault()
    const { order, when, assignTo, departmentId, employeeId, dueDate, dueTime } = assignDelivery
    const fail = notice => setAssignDelivery(a => ({ ...a, notice, submitting: false }))
    if (!departmentId) return fail('Please select a department.')
    if (assignTo === 'employee' && !employeeId) return fail('Please select an employee.')
    if (!dueDate || !dueTime) return fail('Please set the delivery date and time.')
    const name = order.customerName
    const description = [
      order.shipping_address && `Address: ${order.shipping_address}`,
      order.customer_phone && `Phone: ${order.customer_phone}`,
      when && `Customer asked for: ${when}`,
      order.itemsSummary && `Items: ${order.itemsSummary}`,
      order.customer_note && `Customer note: ${order.customer_note}`,
    ].filter(Boolean).join('\n')
    setAssignDelivery(a => ({ ...a, notice: '', submitting: true }))
    try {
      const saved = await apiCreateTask(session.token, {
        title: `Deliver order #${order.number || order.id}${name ? ` — ${name}` : ''}`,
        description,
        assignTo,
        employeeId: assignTo === 'employee' ? employeeId : null,
        departmentId,
        dueDate,
        dueTime,
        priority: 'normal',
        type: 'delivery',
        recurringDays: [],
        orderId: String(order.id),
      })
      if (saved?.job) syncTasks([saved.job, ...tasks])
      setAssignDelivery(null)
    } catch (err) {
      fail(err.message || 'Could not assign this delivery.')
    }
  }

  async function submitComplete() {
    const { taskId, note, remainingNote, requireSummary } = completeModal
    if (requireSummary !== false && !note.trim()) {
      setCompleteModal(m => ({ ...m, error: 'Please describe what you completed.' }))
      return
    }
    if (hasBackend && session?.token) {
      setCompleteModal(m => ({ ...m, submitting: true, error: '' }))
      try {
        const saved = await apiUpdateTask(session.token, taskId, { status: 'done', completedNote: note.trim(), remainingNote: (remainingNote || '').trim() })
        if (saved?.job) syncTasks(tasks.map(t => t.id === taskId ? saved.job : t))
        setCompleteModal(null)
        loadTaskActivity(taskId)
      } catch (err) {
        setCompleteModal(m => ({ ...m, submitting: false, error: err.message || 'Could not save.' }))
      }
    } else {
      syncTasks(tasks.map(t => t.id === taskId
        ? { ...t, status: 'done', completedAt: new Date().toISOString(), completedBy: myEmployeeId || myDeptId, completedNote: note.trim(), remainingNote: (remainingNote || '').trim() }
        : t
      ))
      setCompleteModal(null)
    }
  }

  async function reopenTask(taskId) {
    if (hasBackend && session?.token) {
      try {
        const saved = await apiUpdateTask(session.token, taskId, { status: 'pending' })
        if (saved?.job) syncTasks(tasks.map(t => t.id === taskId ? saved.job : t))
      } catch {}
    } else {
      syncTasks(tasks.map(t => t.id === taskId
        ? { ...t, status: 'pending', completedAt: null, completedBy: null, completedNote: '' }
        : t
      ))
    }
  }

  async function handleReassign(e) {
    e.preventDefault()
    setReassignNotice('')
    const { taskId, assignTo, departmentId, employeeId } = reassignModal
    if (!departmentId) { setReassignNotice('Please select a department.'); return }
    if (assignTo === 'employee' && !employeeId) { setReassignNotice('Please select an employee.'); return }
    const payload = { assignTo, departmentId, employeeId: assignTo === 'employee' ? employeeId : null }
    if (hasBackend && session?.token) {
      try {
        const saved = await apiUpdateTask(session.token, taskId, payload)
        if (saved?.job) syncTasks(tasks.map(t => t.id === taskId ? saved.job : t))
        loadJobSessions()
      } catch (err) {
        setReassignNotice(err.message || 'Could not reassign task.')
        return
      }
    } else {
      syncTasks(tasks.map(t => t.id === taskId ? { ...t, ...payload } : t))
    }
    setReassignModal(null)
  }

  function deleteTask(taskId) {
    setConfirmDialog({
      message: 'Move this task to Trash? You can restore it later.',
      danger: true,
      onConfirm: async () => {
        setConfirmDialog(null)
        if (hasBackend && session?.token) {
          try { await apiDeleteTask(session.token, taskId) } catch {}
        }
        syncTasks(tasks.filter(t => t.id !== taskId))
      }
    })
  }

  async function loadTrash() {
    if (!hasBackend || !session?.token) return
    setTrashLoading(true)
    try {
      const r = await fetch(`${API_BASE}/jobs/trash`, { headers: { Authorization: `Bearer ${session.token}` } })
      if (r.ok) setTrashedTasks(await r.json())
    } catch {}
    setTrashLoading(false)
  }

  async function restoreTask(taskId) {
    if (!hasBackend || !session?.token) return
    await fetch(`${API_BASE}/jobs/${taskId}/restore`, { method: 'POST', headers: { Authorization: `Bearer ${session.token}` } })
    setTrashedTasks(prev => prev.filter(t => t.id !== taskId))
    // Re-fetch the board so the restored task shows again (was a call to an
    // undefined loadTasks(), which threw after the restore had saved).
    fetchTasks(session.token).then(data => {
      if (Array.isArray(data)) { setTasks(data); writeJson(TASKS_KEY, data) }
    }).catch(() => {})
  }

  function startEdit(task) {
    setEditingTask({
      id: task.id,
      title: task.title || '',
      description: task.description || '',
      assignTo: task.assignTo || 'department',
      employeeId: task.employeeId || '',
      departmentId: task.departmentId || '',
      dueDate: task.dueDate || '',
      dueTime: task.dueTime || '',
      priority: task.priority || 'normal',
      type: task.type || 'once',
      recurringDays: task.recurringDays || [],
    })
    setActive(task.type === 'delivery' ? 'delivery' : 'active')
  }

  async function handleEditSave(e) {
    e.preventDefault()
    if (!editingTask) return
    const payload = {
      title: editingTask.title.trim(),
      description: editingTask.description.trim(),
      assignTo: editingTask.assignTo,
      employeeId: editingTask.assignTo === 'employee' ? editingTask.employeeId : null,
      departmentId: editingTask.departmentId,
      dueDate: editingTask.dueDate || null,
      dueTime: editingTask.dueTime || null,
      priority: editingTask.priority,
      type: editingTask.type,
      recurringDays: editingTask.type === 'recurring' ? [...editingTask.recurringDays] : [],
    }
    if (!payload.title) return
    if (hasBackend && session?.token) {
      try {
        const saved = await apiUpdateTask(session.token, editingTask.id, payload)
        if (saved?.job) syncTasks(tasks.map(t => t.id === editingTask.id ? saved.job : t))
      } catch {}
    } else {
      syncTasks(tasks.map(t => t.id === editingTask.id ? { ...t, ...payload } : t))
    }
    setEditingTask(null)
  }

  function exportCSV(list, filePrefix = 'completed-tasks') {
    const sorted = [...list].sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt))
    const headers = ['Title', 'Department', 'Assigned To', 'Priority', 'Type', 'Due Date', 'Completed Date', 'Completion Note', 'Description']
    const rows = sorted.map(t => {
      const assignee = t.assignTo === 'employee' && t.employeeId ? empName(t.employeeId) : `${deptName(t.departmentId)} (whole dept)`
      return [
        t.title,
        deptName(t.departmentId),
        assignee,
        t.priority,
        t.type === 'recurring' ? 'Recurring' : t.type === 'delivery' ? `Delivery (${deliveryResult(t)?.label || 'no due time'})` : 'One-time',
        t.dueDate ? (t.dueTime ? `${t.dueDate} ${t.dueTime}` : t.dueDate) : '',
        t.completedAt ? new Date(t.completedAt).toLocaleDateString() : '',
        t.completedNote || '',
        t.description || '',
      ]
    })
    const escape = v => `"${String(v).replace(/"/g, '""')}"`
    const csv = [headers.join(','), ...rows.map(r => r.map(escape).join(','))].join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${filePrefix}-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  async function exportPDF() {
    const { jsPDF } = await import('jspdf')
    const logo = await loadPdfLogo()
    const sorted = [...regularDone].sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt))
    const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
    const pageW = doc.internal.pageSize.getWidth()
    const pageH = doc.internal.pageSize.getHeight()
    const margin = 16
    const usableW = pageW - margin * 2
    const rowH = 10
    const headerH = 12

    const cols = [
      { label: 'TITLE', w: 70 },
      { label: 'DEPARTMENT', w: 40 },
      { label: 'ASSIGNED TO', w: 50 },
      { label: 'PRIORITY', w: 25 },
      { label: 'DUE DATE', w: 35 },
      { label: 'COMPLETED', w: 30 },
      { label: 'NOTE', w: 45 },
    ]
    const totalBase = cols.reduce((s, c) => s + c.w, 0)
    const scale = usableW / totalBase
    cols.forEach(c => { c.w = c.w * scale })

    function drawPageHeader() {
      doc.setFillColor(4, 75, 84)
      doc.rect(0, 0, pageW, 26, 'F')
      doc.setFillColor(22, 194, 163)
      doc.rect(0, 26, pageW, 3, 'F')
      doc.setFont('times', 'bold')
      doc.setFontSize(18)
      doc.setTextColor(255, 255, 255)
      doc.text(`${config.businessName || 'Staff Portal'} — Completed Tasks`, margin, 17)
      doc.setFont('times', 'normal')
      doc.setFontSize(10)
      doc.setTextColor(194, 228, 222)
      doc.text(`Exported ${new Date().toLocaleDateString()} · ${sorted.length} task${sorted.length !== 1 ? 's' : ''}`, pageW - margin, 17, { align: 'right' })
      drawPdfLogo(doc, logo, { pageW, bandH: 26 })
    }

    function drawTableHeader(y) {
      doc.setFillColor(4, 75, 84)
      doc.rect(margin, y, usableW, headerH, 'F')
      doc.setFont('times', 'bold')
      doc.setFontSize(8)
      doc.setTextColor(255, 255, 255)
      let cx = margin
      cols.forEach(col => {
        doc.text(col.label, cx + 3, y + 8)
        cx += col.w
      })
      return y + headerH
    }

    function truncate(str, maxW) {
      if (!str) return ''
      while (doc.getTextWidth(str) > maxW - 6 && str.length > 1) str = str.slice(0, -1)
      return str
    }

    function drawRow(y, task, idx) {
      const bg = idx % 2 === 0 ? [243, 245, 249] : [255, 255, 255]
      doc.setFillColor(...bg)
      doc.rect(margin, y, usableW, rowH, 'F')
      doc.setDrawColor(220, 220, 220)
      doc.setLineWidth(0.2)
      doc.line(margin, y + rowH, margin + usableW, y + rowH)

      const assignee = task.assignTo === 'employee' && task.employeeId
        ? empName(task.employeeId)
        : `${deptName(task.departmentId)} (dept)`
      const values = [
        task.title || '',
        deptName(task.departmentId),
        assignee,
        task.priority === 'urgent' ? 'URGENT' : 'Normal',
        task.dueDate || '—',
        task.completedAt ? new Date(task.completedAt).toLocaleDateString() : '',
        task.completedNote || '',
      ]

      doc.setFont('times', 'normal')
      doc.setFontSize(9)
      let cx = margin
      values.forEach((val, i) => {
        if (i === 3 && task.priority === 'urgent') {
          doc.setTextColor(220, 38, 38)
          doc.setFont('times', 'bold')
        } else {
          doc.setTextColor(30, 30, 30)
          doc.setFont('times', 'normal')
        }
        doc.text(truncate(val, cols[i].w), cx + 3, y + 7)
        cx += cols[i].w
      })
      return y + rowH
    }

    drawPageHeader()
    let y = drawTableHeader(34)

    sorted.forEach((task, idx) => {
      if (y + rowH > pageH - 12) {
        doc.addPage()
        drawPageHeader()
        y = drawTableHeader(34)
      }
      y = drawRow(y, task, idx)
    })

    doc.save(`completed-tasks-${new Date().toISOString().slice(0, 10)}.pdf`)
  }

  function canManageTask(task) {
    if (canManageAll) return true
    if (canManageDept && task.departmentId === myDeptId) return true
    return task.assignTo === 'employee' && myMembers.includes(task.employeeId)
  }

  // Tasks of the same person that are running now and would be paused by starting this one.
  function runningFor(taskId) {
    const task = tasks.find(t => t.id === taskId)
    const personId = task?.assignTo === 'employee' ? task.employeeId : myEmployeeId
    if (!personId) return []
    return tasks.filter(t =>
      t.id !== taskId && t.status !== 'done' && t.workStatus === 'in_progress' &&
      (t.assignTo === 'employee' ? t.employeeId === personId : t.startedBy === personId)
    )
  }

  // Used only by the standalone "Start Task" tab — independent of the
  // Active Tasks cards and the existing Mark Complete workflow. Throws on
  // failure (e.g. the backend rejecting a missing required note) so callers
  // can show the error inline instead of silently doing nothing.
  async function setWorkStatus(taskId, workStatus, note = '', switchReason = '') {
    if (hasBackend && session?.token) {
      const saved = await apiUpdateTask(session.token, taskId, { workStatus, note, ...(switchReason ? { switchReason } : {}) })
      if (saved?.job) syncTasks(withPaused(tasks.map(t => t.id === taskId ? saved.job : t), saved.paused))
    } else {
      const nowIso = new Date().toISOString()
      syncTasks(tasks.map(t => {
        if (t.id !== taskId) return t
        const prev = t.workStatus || 'not_started'
        const next = { ...t, workStatus }
        if (workStatus === 'in_progress' && prev === 'not_started') {
          next.startedBy = myEmployeeId || myDeptId
          next.startedAt = nowIso
        }
        if (workStatus === 'in_progress' && prev === 'paused') next.pausedAt = null
        if (workStatus === 'paused') next.pausedAt = nowIso
        if (workStatus === 'stopped') next.stoppedAt = nowIso
        if (workStatus === 'cancelled') next.cancelledAt = nowIso
        return next
      }))
    }
  }

  // Tasks the server paused because another one was started (one running task per person).
  function withPaused(list, paused) {
    if (!Array.isArray(paused) || !paused.length) return list
    const byId = new Map(paused.map(p => [p.id, p]))
    return list.map(t => byId.get(t.id) || t)
  }

  function reloadTasks() {
    if (!hasBackend || !session?.token) return Promise.resolve()
    return fetchTasks(session.token).then(data => {
      if (Array.isArray(data)) { setTasks(data); writeJson(TASKS_KEY, data) }
    }).catch(() => {})
  }

  // A refused start: "already working on X" asks why we switch; any other 409 means the screen was behind.
  function startProblem(err) {
    if (err?.data?.needsSwitchReason) return { needsSwitch: err.data.running || [], error: '' }
    if (err?.status === 409) reloadTasks()
    return { error: err?.message || 'Could not save.' }
  }

  function openWorkActionModal(kind, taskId) {
    const switching = WORK_ACTION_MODALS[kind].targetStatus === 'in_progress' ? runningFor(taskId).map(t => t.title) : []
    setStartTaskId(taskId)
    setWorkActionModal({ kind, taskId, note: '', switchReason: '', needsSwitch: switching.length ? switching : null, helper: '', error: '', submitting: false })
  }

  async function askHelperAfterPause(taskId, helperId) {
    try {
      await teamsRequest(session.token, 'POST', '/helpers', { jobId: taskId, employeeId: helperId })
      window.dispatchEvent(new Event('orv-helpers-changed'))
      toast?.success('Paused, and they were asked to help.')
    } catch (err) {
      toast?.warning(`Paused, but the help request was not sent: ${err.message}`)
    }
  }

  async function submitWorkActionModal() {
    const cfg = WORK_ACTION_MODALS[workActionModal.kind]
    const note = workActionModal.note.trim()
    const switchReason = (workActionModal.switchReason || '').trim()
    if (cfg.required && !note) {
      setWorkActionModal(m => ({ ...m, error: 'This field is required.' }))
      return
    }
    if (workActionModal.needsSwitch && !switchReason) {
      setWorkActionModal(m => ({ ...m, error: 'Please say why you are switching.' }))
      return
    }
    setWorkActionModal(m => ({ ...m, submitting: true, error: '' }))
    try {
      await setWorkStatus(workActionModal.taskId, cfg.targetStatus, note, switchReason)
      if (workActionModal.kind === 'pause' && workActionModal.helper) await askHelperAfterPause(workActionModal.taskId, workActionModal.helper)
      setWorkActionModal(null)
      loadTaskActivity(workActionModal.taskId)
    } catch (err) {
      setWorkActionModal(m => ({ ...m, submitting: false, ...startProblem(err) }))
    }
  }

  async function loadTaskActivity(taskId) {
    if (!hasBackend || !session?.token || !taskId) return
    setActivityLoading(true)
    try {
      const rows = await fetchJobActivity(session.token, taskId)
      setTaskActivity(prev => ({ ...prev, [taskId]: rows }))
    } catch {}
    setActivityLoading(false)
  }

  // Historical work-session snapshots created when a stopped/completed/
  // cancelled task gets reassigned — see PATCH /jobs/:id on the backend.
  async function loadJobSessions() {
    if (!hasBackend || !session?.token) return
    try {
      const rows = await fetchJobSessions(session.token)
      setJobSessions(rows)
    } catch {}
  }

  function openSelfStartModal() {
    const switching = myEmployeeId
      ? tasks.filter(t =>
          t.status !== 'done' && t.workStatus === 'in_progress' &&
          (t.assignTo === 'employee' ? t.employeeId === myEmployeeId : t.startedBy === myEmployeeId)
        ).map(t => t.title)
      : []
    setQuickStartModal({ title: '', note: '', switchReason: '', needsSwitch: switching.length ? switching : null, error: '', submitting: false })
  }

  async function submitQuickStart() {
    const m = quickStartModal
    const title = m.title.trim()
    const note = m.note.trim()
    if (!title) {
      setQuickStartModal(x => ({ ...x, error: 'Task name is required.' }))
      return
    }
    if (!note) {
      setQuickStartModal(x => ({ ...x, error: 'Please describe what you will be working on.' }))
      return
    }
    const switchReason = (m.switchReason || '').trim()
    if (m.needsSwitch && !switchReason) {
      setQuickStartModal(x => ({ ...x, error: 'Please say why you are switching.' }))
      return
    }
    setQuickStartModal(x => ({ ...x, submitting: true, error: '' }))
    try {
      const saved = await selfStartJob(session.token, { title, note, ...(switchReason ? { switchReason } : {}) })
      if (saved?.job) syncTasks(withPaused([saved.job, ...tasks], saved.paused))
      setQuickStartModal(null)
      if (saved?.job) setStartTaskId(saved.job.id)
      if (saved?.job) loadTaskActivity(saved.job.id)
    } catch (err) {
      setQuickStartModal(x => ({ ...x, submitting: false, ...startProblem(err) }))
    }
  }

  const visibleTasks = useMemo(() => tasks.filter(task => {
    if (task.help?.status === 'waiting' && task.employeeId === myEmployeeId) return false
    if (task.assignTo === 'employee' && (team?.myMembers || []).includes(task.employeeId)) return true
    if (canManageAll) return true
    if (canManageDept && task.departmentId === myDeptId) return true
    if (task.assignTo === 'employee' && task.employeeId === myEmployeeId) return true
    if (task.assignTo === 'department' && task.departmentId === myDeptId) return true
    return false
  }), [tasks, team, canManageAll, canManageDept, myDeptId, myEmployeeId])

  const activeTasks = visibleTasks.filter(t => t.status !== 'done')
  const doneTasks = visibleTasks.filter(t => t.status === 'done')
  // Delivery tasks live in their own Delivery tab, not the Active/Completed
  // lists. activeTasks/doneTasks still include them so Start Task keeps working.
  const regularActive = activeTasks.filter(t => t.type !== 'delivery')
  const regularDone = doneTasks.filter(t => t.type !== 'delivery')
  const urgentCount = regularActive.filter(t => t.priority === 'urgent').length

  // Start Task tab: my running task first, then paused ones, then the rest of mine, then ones I manage.
  const isMine = t => (t.assignTo === 'employee' && t.employeeId === myEmployeeId) || (t.assignTo === 'department' && t.departmentId === myDeptId)
  const startOrder = t => {
    if (!isMine(t)) return 3
    if (t.workStatus === 'in_progress' && (t.assignTo === 'employee' || t.startedBy === myEmployeeId)) return 0
    return t.workStatus === 'paused' ? 1 : 2
  }
  const startTaskChoices = activeTasks.filter(t => isMine(t) || canManageTask(t)).sort((a, b) => startOrder(a) - startOrder(b))
  const startTaskCandidate = startTaskChoices.find(t => t.id === startTaskId) || startTaskChoices[0] || null

  const deptName = id => (config.departments || []).find(d => d.id === id)?.name || id
  const empName = id => {
    const e = allEmployees.find(e => e.id === id)
    if (e) return e.displayName || `${e.firstName} ${e.lastName}`.trim()
    return team?.people.find(person => person.id === id)?.name || id
  }

  const pickablePeople = team ? (canManageDept ? team.people : team.people.filter(person => myMembers.includes(person.id) || person.id === myEmployeeId)) : []

  function assigneePicker(departmentId, employeeId, onPick) {
    const chosen = team?.people.find(person => person.id === employeeId)
    const needsAccept = chosen && departmentId && chosen.dept !== departmentId && !myMembers.includes(chosen.id) && chosen.id !== myEmployeeId
    return (
      <>
        <PersonPicker
          key={departmentId}
          people={pickablePeople}
          departments={team?.departments || []}
          value={employeeId}
          startDept={canManageDept ? departmentId : ''}
          onChange={id => onPick(id, team.people.find(person => person.id === id)?.dept)}
        />
        {chosen && !chosen.seesTasks && (
          <div style={{ fontSize: 12.5, color: 'var(--danger)', marginTop: 4 }}>
            {chosen.name} does not have the Tasks section turned on, so they will not see this.
          </div>
        )}
        {needsAccept && (
          <div style={{ fontSize: 12.5, color: 'var(--text3)', marginTop: 4 }}>
            {chosen.name} is from another department and has to accept the task first.
          </div>
        )}
      </>
    )
  }

  // Office "All Task Sessions" table: every task that has an actual work
  // session (workStatus !== 'not_started'), regardless of the task's own
  // pending/done status — `activeTasks` excludes status === 'done', which is
  // why a Completed session used to disappear. Merged with historical
  // session snapshots (job_sessions) so a reassigned task's PREVIOUS session
  // keeps showing up here even after the live jobs row is reset to a fresh
  // "not_started" assignment for the new employee/department.
  const officeSessions = [
    ...tasks.filter(t => canManageTask(t) && t.workStatus && t.workStatus !== 'not_started'),
    ...jobSessions.filter(canManageTask),
  ].sort((a, b) => new Date(b.startedAt || 0) - new Date(a.startedAt || 0))

  // { from, to } Date bounds for the Office session date filter, derived
  // straight from the Start Date / End Date inputs — null (no boundary)
  // when both are empty, and either side can be left open.
  const sessionDateRange = useMemo(() => {
    if (!sessionDateFrom && !sessionDateTo) return null
    return {
      from: sessionDateFrom ? startOfLocalDay(new Date(`${sessionDateFrom}T00:00:00`)) : null,
      to: sessionDateTo ? endOfLocalDay(new Date(`${sessionDateTo}T00:00:00`)) : null,
    }
  }, [sessionDateFrom, sessionDateTo])

  const filteredOfficeSessions = useMemo(() => {
    const q = sessionSearch.trim().toLowerCase()
    return officeSessions.filter(t => {
      if (sessionStatusFilter !== 'all') {
        const ws = t.workStatus || 'not_started'
        const statusKey = t.status === 'done' ? 'completed' : ws
        if (statusKey !== sessionStatusFilter) return false
      }
      if (sessionDateRange) {
        if (!t.startedAt) return false
        const started = new Date(t.startedAt)
        if (sessionDateRange.from && started < sessionDateRange.from) return false
        if (sessionDateRange.to && started > sessionDateRange.to) return false
      }
      if (q) {
        const assignee = t.assignTo === 'employee' && t.employeeId
          ? empName(t.employeeId)
          : `${deptName(t.departmentId)} (whole dept)`
        const haystack = `${t.title || ''} ${assignee} ${deptName(t.departmentId) || ''}`.toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    })
  }, [officeSessions, sessionSearch, sessionStatusFilter, sessionDateRange])

  function clearSessionFilters() {
    setSessionSearch('')
    setSessionStatusFilter('all')
    setSessionDateFrom('')
    setSessionDateTo('')
  }

  useEffect(() => {
    if (active === 'startTask' && startTaskCandidate) loadTaskActivity(startTaskCandidate.id)
  }, [active, startTaskCandidate?.id])

  useEffect(() => {
    if (activityViewTaskId) loadTaskActivity(activityViewTaskId)
  }, [activityViewTaskId])

  const matchesTaskFilters = t => {
    if (filterDept !== 'all' && t.departmentId !== filterDept) return false
    if (filterEmployee !== 'all' && t.employeeId !== filterEmployee) return false
    return true
  }
  const filteredActive = regularActive.filter(matchesTaskFilters)
  const taskOrderIds = new Set(visibleTasks.filter(t => t.orderId).map(t => String(t.orderId)))
  const ordersToAssign = deliveryOrders.filter(o => !taskOrderIds.has(String(o.id)))
  const openDeliveries = activeTasks.filter(t => t.type === 'delivery')
  const filteredOpenDeliveries = openDeliveries.filter(matchesTaskFilters)
    .sort((a, b) => `${a.dueDate} ${a.dueTime}`.localeCompare(`${b.dueDate} ${b.dueTime}`))
  const filteredDoneDeliveries = doneTasks.filter(t => t.type === 'delivery').filter(matchesTaskFilters)
    .sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt))

  const recurringTasks = useMemo(() => {
    return visibleTasks.filter(t => t.type === 'recurring' && t.status !== 'done').filter(t => {
      if (recurringDeptFilter !== 'all' && t.departmentId !== recurringDeptFilter) return false
      if (recurringSearch.trim()) {
        const q = recurringSearch.toLowerCase()
        if (!t.title?.toLowerCase().includes(q) && !t.description?.toLowerCase().includes(q)) return false
      }
      return true
    })
  }, [visibleTasks, recurringDeptFilter, recurringSearch])

  async function handleCreateBundleFromSelection() {
    if (!newBundleName.trim()) return
    const items = [...selectedRecurring].map(id => {
      const task = tasks.find(t => t.id === id)
      if (!task) return null
      return {
        title: task.title,
        description: task.description || '',
        priority: task.priority || 'normal',
        type: 'recurring',
        recurringDays: task.recurringDays || [],
        dueTime: task.dueTime || '',
      }
    }).filter(Boolean)
    if (!items.length) return
    try {
      await createBundle(session?.token, { name: newBundleName.trim(), description: '', departmentId: '', items })
      const updated = await fetchBundles(session?.token)
      setBundles(updated)
      setSelectedRecurring(new Set())
      setBundleNameModal(false)
      setNewBundleName('')
      setBundleNotice(`Bundle "${newBundleName.trim()}" created with ${items.length} task${items.length > 1 ? 's' : ''}.`)
    } catch (err) { setBundleNotice(err.message) }
  }

  async function handleRecurringAssign() {
    const task = recurringAssignModal
    if (!task) return
    const target = recurringAssignTarget
    if (!target.departmentId) return
    const payload = {
      title: task.title,
      description: task.description || '',
      assignTo: target.assignTo,
      employeeId: target.assignTo === 'employee' ? target.employeeId : null,
      departmentId: target.departmentId,
      dueDate: null,
      dueTime: task.dueTime || null,
      priority: task.priority || 'normal',
      type: 'recurring',
      recurringDays: task.recurringDays || [],
    }
    try {
      const saved = await apiCreateTask(session.token, payload)
      if (saved?.job) syncTasks([saved.job, ...tasks])
      setBundleNotice(`"${task.title}" assigned to ${target.assignTo === 'employee' ? empName(target.employeeId) : deptName(target.departmentId)}.`)
    } catch (err) { setBundleNotice(err.message || 'Could not assign task.') }
    setRecurringAssignModal(null)
    setRecurringAssignTarget({ assignTo: 'department', departmentId: '', employeeId: '' })
  }

  const filterableEmployees = filterDept === 'all'
    ? (canManageAll ? allEmployees : deptEmployees)
    : allEmployees.filter(e => e.departmentId === filterDept)

  function emptyBundleForm() {
    return { name: '', description: '', departmentId: '', items: [{ title: '', description: '', priority: 'normal', type: 'recurring', recurringDays: [], dueTime: '' }] }
  }

  function addBundleItem() {
    setBundleForm(f => ({ ...f, items: [...f.items, { title: '', description: '', priority: 'normal', type: 'recurring', recurringDays: [], dueTime: '' }] }))
  }

  function updateBundleItem(idx, field, value) {
    setBundleForm(f => ({ ...f, items: f.items.map((item, i) => i === idx ? { ...item, [field]: value } : item) }))
  }

  function removeBundleItem(idx) {
    setBundleForm(f => ({ ...f, items: f.items.filter((_, i) => i !== idx) }))
  }

  function toggleBundleDay(idx, day) {
    setBundleForm(f => ({
      ...f, items: f.items.map((item, i) => {
        if (i !== idx) return item
        const days = item.recurringDays.includes(day) ? item.recurringDays.filter(d => d !== day) : [...item.recurringDays, day]
        return { ...item, recurringDays: days }
      })
    }))
  }

  async function handleCreateBundle(e) {
    e.preventDefault()
    setBundleNotice('')
    if (!bundleForm.name.trim()) { setBundleNotice('Bundle name is required.'); return }
    if (bundleForm.items.some(i => !i.title.trim())) { setBundleNotice('All tasks need a title.'); return }
    try {
      const result = await createBundle(session.token, bundleForm)
      if (result.bundle) setBundles(prev => [...prev, result.bundle])
      setBundleForm(emptyBundleForm())
      setBundleTab('list')
    } catch (err) { setBundleNotice(err.message) }
  }

  async function handleUpdateBundle(e) {
    e.preventDefault()
    setBundleNotice('')
    if (!bundleForm.name.trim()) { setBundleNotice('Bundle name is required.'); return }
    try {
      const result = await updateBundle(session.token, editingBundle.id, bundleForm)
      if (result.bundle) setBundles(prev => prev.map(b => b.id === editingBundle.id ? result.bundle : b))
      setEditingBundle(null)
      setBundleForm(emptyBundleForm())
      setBundleTab('list')
    } catch (err) { setBundleNotice(err.message) }
  }

  async function handleDeleteBundle(id) {
    try {
      await deleteBundle(session.token, id)
      setBundles(prev => prev.filter(b => b.id !== id))
    } catch {}
  }

  async function handleAssignBundle() {
    if (!assignModal || assignEmployees.length === 0) return
    try {
      const result = await assignBundle(session.token, assignModal.id, assignEmployees)
      if (result.assignments) {
        setBundles(prev => prev.map(b => b.id === assignModal.id ? { ...b, assignments: result.assignments } : b))
      }
      setAssignModal(null)
      setAssignEmployees([])
    } catch {}
  }

  async function handleUnassign(bundleId, employeeId) {
    try {
      await unassignBundle(session.token, bundleId, employeeId)
      setBundles(prev => prev.map(b => b.id === bundleId ? { ...b, assignments: b.assignments.filter(a => a.employeeId !== employeeId) } : b))
    } catch {}
  }

  function startEditBundle(bundle) {
    setEditingBundle(bundle)
    setBundleForm({
      name: bundle.name,
      description: bundle.description,
      departmentId: bundle.departmentId || '',
      items: bundle.items.length > 0 ? bundle.items.map(i => ({
        title: i.title, description: i.description, priority: i.priority,
        type: i.type, recurringDays: i.recurringDays || [], dueTime: i.dueTime || ''
      })) : [{ title: '', description: '', priority: 'normal', type: 'recurring', recurringDays: [], dueTime: '' }]
    })
    setBundleTab('create')
  }

  return (
    <div className="timeclock-wrap tasks-tab-wrap">

      {confirmDialog && (
        <ConfirmModal
          message={confirmDialog.message}
          danger={confirmDialog.danger}
          confirmLabel={confirmDialog.danger ? 'Delete' : 'Confirm'}
          onConfirm={confirmDialog.onConfirm}
          onCancel={() => setConfirmDialog(null)}
        />
      )}

      {/* Complete modal */}
      {completeModal && (
        <div className="tc-confirm-overlay">
          <div className="tc-confirm-box">
            {completeModal.requireSummary !== false && (
              <>
                <p style={{ fontWeight: 600, marginBottom: 4 }}>What did you complete? *</p>
                <textarea
                  style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--surface2)', color: 'var(--text1)', font: 'inherit', resize: 'vertical', boxSizing: 'border-box', marginTop: 4 }}
                  placeholder="e.g. Updated margins for all 14 invoices and corrected the missing product costs."
                  value={completeModal.note}
                  onChange={e => setCompleteModal({ ...completeModal, note: e.target.value })}
                  rows={3}
                />
              </>
            )}
            <p style={{ fontWeight: 600, marginTop: completeModal.requireSummary !== false ? 12 : 0, marginBottom: 4 }}>Anything remaining or that management should know?</p>
            <textarea
              style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--surface2)', color: 'var(--text1)', font: 'inherit', resize: 'vertical', boxSizing: 'border-box', marginTop: 4 }}
              placeholder="Optional — e.g. Invoice #2460 still needs manager approval."
              value={completeModal.remainingNote || ''}
              onChange={e => setCompleteModal({ ...completeModal, remainingNote: e.target.value })}
              rows={2}
            />
            {completeModal.error && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 6 }}>{completeModal.error}</div>}
            <div className="tc-confirm-btns">
              <button className="tc-confirm-ok" disabled={completeModal.submitting} onClick={submitComplete}>{completeModal.submitting ? 'Saving…' : 'Complete Task'}</button>
              <button className="tc-confirm-cancel" onClick={() => setCompleteModal(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* Start Task action modal — Start/Pause/Resume/Stop/Cancel note or reason */}
      {workActionModal && (
        <div className="tc-confirm-overlay">
          <div className="tc-confirm-box">
            <p style={{ fontWeight: 600, marginBottom: 8 }}>
              {WORK_ACTION_MODALS[workActionModal.kind].question}
              {WORK_ACTION_MODALS[workActionModal.kind].required ? ' *' : ''}
            </p>
            <textarea
              style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--surface2)', color: 'var(--text1)', font: 'inherit', resize: 'vertical', boxSizing: 'border-box' }}
              placeholder={WORK_ACTION_MODALS[workActionModal.kind].placeholder}
              value={workActionModal.note}
              onChange={e => setWorkActionModal({ ...workActionModal, note: e.target.value })}
              rows={3}
              autoFocus
            />
            {workActionModal.needsSwitch && (
              <SwitchReasonField
                running={workActionModal.needsSwitch}
                value={workActionModal.switchReason}
                onChange={value => setWorkActionModal(m => ({ ...m, switchReason: value }))}
              />
            )}
            {workActionModal.kind === 'pause' && team && myEmployeeId && (
              <div style={{ margin: '12px 0 16px', textAlign: 'left' }}>
                <div style={{ fontWeight: 600, marginBottom: 6 }}>
                  Add someone to help? <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(optional)</span>
                </div>
                <PersonPicker
                  people={team.people.filter(person => person.id !== myEmployeeId)}
                  departments={team.departments}
                  value={workActionModal.helper || ''}
                  onChange={helper => setWorkActionModal(m => ({ ...m, helper }))}
                  placeholder="No, just pause"
                />
                {workActionModal.helper && (
                  <button type="button" className="helper-remove" onClick={() => setWorkActionModal(m => ({ ...m, helper: '' }))}>
                    Don't add anyone
                  </button>
                )}
              </div>
            )}
            {workActionModal.error && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 6 }}>{workActionModal.error}</div>}
            <div className="tc-confirm-btns">
              <button className="tc-confirm-ok" disabled={workActionModal.submitting} onClick={submitWorkActionModal}>
                {workActionModal.submitting ? 'Saving…' : WORK_ACTION_MODALS[workActionModal.kind].confirmLabel}
              </button>
              <button className="tc-confirm-cancel" onClick={() => setWorkActionModal(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* Start Task: view another task's full activity history (Office table) */}
      {activityViewTaskId && (
        <div className="tc-confirm-overlay" onClick={e => { if (e.target === e.currentTarget) setActivityViewTaskId(null) }}>
          <div className="tc-confirm-box" style={{ maxWidth: 480 }}>
            <p style={{ fontWeight: 600, marginBottom: 8 }}>Task Activity</p>
            <TaskActivityList entries={taskActivity[activityViewTaskId]} loading={activityLoading} />
            <div className="tc-confirm-btns">
              <button className="tc-confirm-cancel" onClick={() => setActivityViewTaskId(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {/* Edit modal */}
      {editingTask && (
        <div className="tc-confirm-overlay" onClick={e => { if (e.target === e.currentTarget) setEditingTask(null) }}>
          <div className="task-edit-modal">
            <div className="task-edit-modal-head">
              <h3>Edit Task</h3>
              <button className="task-edit-close" onClick={() => setEditingTask(null)}>✕</button>
            </div>
            <form className="task-edit-form" onSubmit={handleEditSave}>
              <label>Task Title
                <input value={editingTask.title} onChange={e => setEditingTask({ ...editingTask, title: e.target.value })} />
              </label>
              <div className="task-edit-row">
                <label>Priority
                  <select value={editingTask.priority} onChange={e => setEditingTask({ ...editingTask, priority: e.target.value })}>
                    <option value="normal">Normal</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </label>
                <label>Task Type
                  <select value={editingTask.type} onChange={e => setEditingTask({ ...editingTask, type: e.target.value, recurringDays: [] })}>
                    <option value="once">One-time</option>
                    <option value="recurring">Recurring</option>
                    {editingTask.type === 'delivery' && <option value="delivery">Delivery</option>}
                  </select>
                </label>
              </div>
              <label>Description
                <textarea value={editingTask.description} onChange={e => setEditingTask({ ...editingTask, description: e.target.value })} placeholder="Optional details..." rows={3} />
              </label>
              <div className="task-edit-row">
                <label>Assign To
                  <select value={editingTask.assignTo} onChange={e => setEditingTask({ ...editingTask, assignTo: e.target.value, employeeId: '' })}>
                    <option value="department">Whole Department</option>
                    <option value="employee">Specific Employee</option>
                  </select>
                </label>
                <label>Department
                  <select value={editingTask.departmentId} onChange={e => setEditingTask({ ...editingTask, departmentId: e.target.value, employeeId: '' })}>
                    <option value="">Select...</option>
                    {assignableDepts.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </label>
              </div>
              {editingTask.assignTo === 'employee' && (
                <div>Employee
                  {assigneePicker(editingTask.departmentId, editingTask.employeeId, (employeeId, personDept) =>
                    setEditingTask(current => ({ ...current, employeeId, departmentId: current.departmentId || personDept })))}
                </div>
              )}
              <div className="task-edit-row">
                <label>{editingTask.type === 'delivery' ? 'Delivery Date *' : 'Due Date'}
                  <input type="date" required={editingTask.type === 'delivery'} value={editingTask.dueDate} onChange={e => setEditingTask({ ...editingTask, dueDate: e.target.value })} />
                </label>
                <label>{editingTask.type === 'delivery' ? 'Delivery Time *' : 'Due Time'}
                  <input type="time" required={editingTask.type === 'delivery'} value={editingTask.dueTime} onChange={e => setEditingTask({ ...editingTask, dueTime: e.target.value })} />
                </label>
              </div>
              {editingTask.type === 'recurring' && (
                <label>Repeat On
                  <div className="tasks-days-row">
                    {DAYS.map(day => (
                      <label key={day} className={`tasks-day-chip${editingTask.recurringDays.includes(day) ? ' on' : ''}`}>
                        <input type="checkbox" checked={editingTask.recurringDays.includes(day)}
                          onChange={e => setEditingTask({
                            ...editingTask,
                            recurringDays: e.target.checked
                              ? [...editingTask.recurringDays, day]
                              : editingTask.recurringDays.filter(d => d !== day),
                          })} />
                        {day}
                      </label>
                    ))}
                  </div>
                </label>
              )}
              <div className="task-edit-actions">
                <button type="submit" className="task-btn task-btn-complete">Save Changes</button>
                <button type="button" className="task-btn task-btn-reopen" onClick={() => setEditingTask(null)}>Cancel</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {team && (
        <WaitingRequestsCard
          session={session}
          team={team}
          onAnswered={() => Promise.all([reloadTasks(), reloadTeam()]).then(() => window.dispatchEvent(new Event('tasks-changed')))}
        />
      )}
      {team && <HelpingOthersCard session={session} team={team} onChanged={teamChanged} />}
      {team && <QuestionsCard session={session} team={team} onChanged={teamChanged} />}

      {!dailyOnly && (
      <div className="tc-tabs tb-tabs">
        <button className={`tc-tab ${active === 'active' || active === 'create' ? 'active' : ''}`} onClick={() => setActive('active')}>
          Board
          {regularActive.length > 0 && <span className="nav-badge" style={{ marginLeft: 6 }}>{regularActive.length}</span>}
        </button>
        <button className={`tc-tab${active === 'daily' ? ' active' : ''}`} onClick={() => setActive('daily')}>
          Daily
        </button>
        <button className={`tc-tab${active === 'delivery' ? ' active' : ''}`} onClick={() => setActive('delivery')}>
          🚚 Delivery
          {openDeliveries.length > 0 && <span className="nav-badge" style={{ marginLeft: 6 }}>{openDeliveries.length}</span>}
        </button>
        {canManageDept && (
          <button className={`tc-tab${active === 'bundles' ? ' active' : ''}`} onClick={() => setActive('bundles')}>
            Bundles
            {bundles.length > 0 && <span className="nav-badge" style={{ marginLeft: 6, background: '#8b5cf6' }}>{bundles.length}</span>}
          </button>
        )}
        <button className={`tc-tab${active === 'startTask' ? ' active' : ''}`} onClick={() => setActive('startTask')}>
          ▶ Start Task
        </button>
        {(team?.canEdit || team?.groups.length > 0) && (
          <button className={`tc-tab${active === 'groups' ? ' active' : ''}`} onClick={() => { setActive('groups'); reloadTeam() }}>
            Groups
          </button>
        )}
        {/* Completed + Trash live in ⋮ More to keep the tab row short. */}
        <div className="tb-more">
          <button className={`tc-tab${active === 'done' || active === 'trash' ? ' active' : ''}`} aria-haspopup="menu" aria-expanded={moreMenu}
            onClick={() => setMoreMenu(v => !v)}>
            {active === 'done' ? '✓ Completed' : active === 'trash' ? '🗑 Trash' : '⋮ More'}
          </button>
          {moreMenu && (
            <>
              <div className="tb-menu-backdrop" onClick={() => setMoreMenu(false)} />
              <div className="tb-menu" role="menu">
                <button type="button" role="menuitem" onClick={() => { setActive('done'); setMoreMenu(false) }}>
                  ✓ Completed {regularDone.length > 0 && <span className="tb-menu-count">{regularDone.length}</span>}
                </button>
                {canManageDept && (
                  <button type="button" role="menuitem" onClick={() => { setActive('trash'); loadTrash(); setMoreMenu(false) }}>
                    🗑 Trash {trashedTasks.length > 0 && <span className="tb-menu-count">{trashedTasks.length}</span>}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      )}

      {view === 'daily' && (
        <DailyChecklist
          session={session}
          toast={toast}
          departments={canManageAll ? config.departments || [] : []}
          startDept={myDeptId}
        />
      )}

      {view === 'groups' && team && <ReportingGroups session={session} team={team} reload={reloadTeam} />}

      {/* ── Active Tasks ───────────────────────────── */}
      {(view === 'active' || view === 'create') && (
        <section className="timeclock-card tb-section">
          <div className="tb-toolbar">
            <div className="tb-title">
              <h3>Task Board</h3>
              {urgentCount > 0 && <span className="tb-urgent-note">{urgentCount} urgent</span>}
            </div>
            <input type="search" className="tb-search" placeholder="Search tasks…" value={boardSearch} onChange={e => setBoardSearch(e.target.value)} />
            {canManageDept && (
            <div className="tc-filters tb-filters">
              {canManageAll && (
                <label>Department
                  <select value={filterDept} onChange={e => { setFilterDept(e.target.value); setFilterEmployee('all') }}>
                    <option value="all">All departments</option>
                    {(config.departments || []).map(d => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>Assigned to
                <select value={filterEmployee} onChange={e => setFilterEmployee(e.target.value)}>
                  <option value="all">All employees</option>
                  {filterableEmployees.map(e => (
                    <option key={e.id} value={e.id}>{e.displayName || `${e.firstName} ${e.lastName}`.trim()}</option>
                  ))}
                </select>
              </label>
            </div>
            )}
            {canSeeTeamTasks && (
              <button
                type="button"
                className="tb-new-btn"
                onClick={() => {
                  if (!canManageDept) setForm(current => ({ ...current, assignTo: 'employee', departmentId: myDeptId }))
                  setActive('create')
                }}
              >
                ＋ New task
              </button>
            )}
          </div>

          {(() => {
            // To do · In progress · Done today. Same filters as before, plus search.
            const q = boardSearch.trim().toLowerCase()
            const matchQ = t => !q || [t.title, t.description, deptName(t.departmentId), t.assignTo === 'employee' ? empName(t.employeeId) : ''].some(v => String(v || '').toLowerCase().includes(q))
            const working = t => t.workStatus === 'in_progress' || t.workStatus === 'paused'
            const dueKey = t => (t.dueDate ? `${t.dueDate} ${t.dueTime || '23:59'}` : '9999')
            const sortOpen = (a, b) => (Number(b.priority === 'urgent') - Number(a.priority === 'urgent'))
              || (Number(isPastDue(b)) - Number(isPastDue(a))) || dueKey(a).localeCompare(dueKey(b)) || (new Date(b.createdAt) - new Date(a.createdAt))
            const todayStr = new Date().toDateString()
            const columns = [
              { key: 'todo', label: 'To do', tasks: filteredActive.filter(t => !working(t)).filter(matchQ).sort(sortOpen) },
              { key: 'doing', label: 'In progress', tasks: filteredActive.filter(working).filter(matchQ).sort(sortOpen) },
              { key: 'done', label: 'Done today', tasks: regularDone.filter(matchesTaskFilters).filter(matchQ)
                .filter(t => t.completedAt && new Date(t.completedAt).toDateString() === todayStr)
                .sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt)) },
            ]
            const assignLabel = t => (t.assignTo === 'employee' && t.employeeId ? empName(t.employeeId) : 'Whole department')
            return (
              <div className="tb-board">
                {columns.map(col => (
                  <div key={col.key} className={`tb-col tb-col-${col.key}`}>
                    <div className="tb-col-head"><span>{col.label}</span><span className="tb-col-count">{col.tasks.length}</span></div>
                    <div className="tb-col-body">
                      {col.tasks.map(t => (
                        <BoardCard key={t.id} task={t} done={col.key === 'done'} assignLabel={assignLabel(t)}
                          deptLabel={deptName(t.departmentId)} onOpen={() => setOpenTaskId(t.id)} />
                      ))}
                      {col.tasks.length === 0 && (
                        <div className="tb-empty">
                          {col.key === 'todo' ? (q ? 'Nothing matches.' : <>Nothing to do.{canSeeTeamTasks && <> <button type="button" className="tb-link" onClick={() => setActive('create')}>Add a task</button></>}</>)
                            : col.key === 'doing' ? 'Nobody is working on a task right now.' : 'Nothing finished yet today.'}
                        </div>
                      )}
                      {col.key === 'done' && regularDone.length > col.tasks.length && (
                        <button type="button" className="tb-link tb-all-done" onClick={() => setActive('done')}>See all completed ({regularDone.length})</button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )
          })()}
        </section>
      )}

      {/* Task pop-up from the board: the full card with all its buttons. */}
      {openTaskId && (() => {
        const task = visibleTasks.find(t => t.id === openTaskId)
        if (!task) return null
        const isDone = task.status === 'done'
        const close = () => setOpenTaskId(null)
        const then = fn => () => { close(); fn() }
        return (
          <div className="tb-modal-overlay" onClick={close}>
            <div className="tb-modal" onClick={e => e.stopPropagation()}>
              <button type="button" className="tb-modal-close" onClick={close} aria-label="Close">✕</button>
              <TaskCard
                task={task}
                deptName={deptName}
                empName={empName}
                canManage={canManageTask(task)}
                done={isDone}
                onComplete={isDone ? undefined : then(() => setCompleteModal({ taskId: task.id, note: '', remainingNote: '', error: '', submitting: false, requireSummary: !canManageTask(task) }))}
                onEdit={isDone ? undefined : then(() => startEdit(task))}
                onReassign={isDone ? undefined : then(() => setReassignModal({ taskId: task.id, assignTo: task.assignTo || 'department', departmentId: task.departmentId || '', employeeId: task.employeeId || '' }))}
                onReopen={isDone ? then(() => reopenTask(task.id)) : undefined}
                onDelete={then(() => deleteTask(task.id))}
              />
              {team && (
                <TaskTeamActions
                  key={task.id}
                  session={session}
                  team={team}
                  taskId={task.id}
                  onChanged={() => window.dispatchEvent(new Event('tasks-changed'))}
                />
              )}
            </div>
          </div>
        )
      })()}

      {/* ── Delivery ───────────────────────────────── */}
      {view === 'delivery' && (
        <section className="timeclock-card">
          <div className="timeclock-card-head">
            <div>
              <div className="sec-label">Delivery</div>
              <h3>Delivery Tasks</h3>
            </div>
            {filteredDoneDeliveries.length > 0 && (
              <div className="task-export-btns">
                <button className="btn-primary-sm" onClick={() => exportCSV(filteredDoneDeliveries, 'completed-deliveries')}>Export CSV</button>
              </div>
            )}
          </div>

          {canManageDept && (
            <>
              <div className="sec-label" style={{ margin: '12px 20px 8px' }}>Online Orders to Assign ({ordersToAssign.length})</div>
              {ordersToAssign.length === 0 ? (
                <div className="tc-empty">{deliveryOrdersLoading ? 'Loading orders…' : 'No online delivery orders waiting.'}</div>
              ) : (
                <div className="tasks-list">
                  {ordersToAssign.map(order => (
                    <div key={order.id} className="task-card">
                      <div className="task-card-header">
                        <div className="task-card-left">
                          <div className="task-card-title">Order #{order.number || order.id}{order.customerName ? ` — ${order.customerName}` : ''}</div>
                          <div className="task-card-pills">
                            <span className="task-pill delivery">🚚 Delivery</span>
                            <span className={`task-pill ${order.fulfillment_status === 'done' ? 'delivery-ontime' : 'overdue'}`}>{order.fulfillment_status === 'done' ? 'Packed' : 'Not packed yet'}</span>
                          </div>
                        </div>
                        <div className="task-card-tags">
                          <span className="task-tag">{orderDeliveryWhen(order) || 'No delivery time set'}</span>
                        </div>
                      </div>
                      <p className="task-card-desc" style={{ whiteSpace: 'pre-line' }}>
                        {[order.shipping_address, order.customer_phone, order.itemsSummary].filter(Boolean).join('\n')}
                      </p>
                      <div className="task-card-actions">
                        <button className="task-btn task-btn-complete" onClick={() => openAssignDelivery(order)}>Assign Delivery</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {canManageDept && (
            <div className="tc-filters">
              {canManageAll && (
                <label>Department
                  <select value={filterDept} onChange={e => { setFilterDept(e.target.value); setFilterEmployee('all') }}>
                    <option value="all">All departments</option>
                    {(config.departments || []).map(d => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>Assigned to
                <select value={filterEmployee} onChange={e => setFilterEmployee(e.target.value)}>
                  <option value="all">All employees</option>
                  {filterableEmployees.map(e => (
                    <option key={e.id} value={e.id}>{e.displayName || `${e.firstName} ${e.lastName}`.trim()}</option>
                  ))}
                </select>
              </label>
            </div>
          )}

          <div className="sec-label" style={{ margin: '12px 20px 8px' }}>To Deliver ({filteredOpenDeliveries.length})</div>
          {filteredOpenDeliveries.length === 0 ? (
            <div className="tc-empty">No deliveries waiting.</div>
          ) : (
            <div className="tasks-list">
              {filteredOpenDeliveries.map(task => (
                <TaskCard
                  key={task.id}
                  task={task}
                  deptName={deptName}
                  empName={empName}
                  canManage={canManageTask(task)}
                  onComplete={() => setCompleteModal({ taskId: task.id, note: '', remainingNote: '', error: '', submitting: false, requireSummary: !canManageTask(task) })}
                  onEdit={() => startEdit(task)}
                  onReassign={() => setReassignModal({ taskId: task.id, assignTo: task.assignTo || 'department', departmentId: task.departmentId || '', employeeId: task.employeeId || '' })}
                  onDelete={() => deleteTask(task.id)}
                />
              ))}
            </div>
          )}

          <div className="sec-label" style={{ margin: '20px 20px 8px' }}>Delivered ({filteredDoneDeliveries.length})</div>
          {filteredDoneDeliveries.length === 0 ? (
            <div className="tc-empty">No completed deliveries yet.</div>
          ) : (
            <div className="tasks-list tasks-list-completed">
              {filteredDoneDeliveries.map(task => (
                <TaskCard
                  key={task.id}
                  task={task}
                  deptName={deptName}
                  empName={empName}
                  canManage={canManageTask(task)}
                  onReopen={() => reopenTask(task.id)}
                  onDelete={() => deleteTask(task.id)}
                  done
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* ── Create Task ────────────────────────────── */}
      {view === 'create' && canSeeTeamTasks && (
        <div className="tb-modal-overlay" onClick={() => setActive('active')}>
        <section className="timeclock-card tb-create-modal" onClick={e => e.stopPropagation()}>
          <div className="timeclock-card-head">
            <div>
              <div className="sec-label">New Task</div>
              <h3>Create Task</h3>
            </div>
            <button type="button" className="tb-modal-close" onClick={() => setActive('active')} aria-label="Close">✕</button>
          </div>

          {formNotice && (
            <div className={`timeclock-notice${formNotice.includes('successfully') ? '' : ' tc-notice-err'}`}>
              {formNotice}
            </div>
          )}

          <form className="tc-admin-form tc-task-form" onSubmit={handleCreate}>
            <div
              className="jobpick"
              onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setJobSuggestOpen(false) }}
              onKeyDown={e => { if (e.key === 'Escape') setJobSuggestOpen(false) }}
            >
              <label>Task Title *
                <input
                  value={form.title}
                  onChange={e => { pickJobName(e.target.value); setJobSuggestOpen(true) }}
                  onFocus={() => setJobSuggestOpen(true)}
                  placeholder="Search jobs…"
                  autoComplete="off"
                />
              </label>
              {jobSuggestOpen && jobSuggestions.length > 0 && (
                <div className="jobpick-list">
                  {jobSuggestions.map(job => (
                    <button key={job.dept + job.name} type="button" onClick={() => { pickJobName(job.name); setJobSuggestOpen(false) }}>
                      <span>{job.name}</span>
                      <small>{deptName(job.dept)}</small>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <label>Priority
              <select value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })}>
                <option value="normal">Normal</option>
                <option value="urgent">Urgent</option>
              </select>
            </label>
            <label>Task Type
              <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value, recurringDays: [] })}>
                <option value="once">One-time</option>
                <option value="recurring">Recurring</option>
              </select>
            </label>
            <div />

            <label style={{ gridColumn: '1 / -1' }}>Description
              <textarea
                value={form.description}
                onChange={e => setForm({ ...form, description: e.target.value })}
                placeholder="Optional details or instructions..."
              />
            </label>

            <label>Assign To
              <select value={form.assignTo} onChange={e => setForm({ ...form, assignTo: e.target.value, employeeId: '' })}>
                {canManageDept && <option value="department">Whole Department</option>}
                <option value="employee">Specific Employee</option>
              </select>
            </label>
            <label>Department *
              <select value={form.departmentId} onChange={e => setForm({ ...form, departmentId: e.target.value, employeeId: '' })}>
                <option value="">Select department...</option>
                {assignableDepts.map(d => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </label>
            {form.assignTo === 'employee' ? (
              <div style={{ gridColumn: '1 / -1' }}>Employee *
                {assigneePicker(form.departmentId, form.employeeId, (employeeId, personDept) =>
                  setForm(current => ({ ...current, employeeId, departmentId: current.departmentId || personDept })))}
              </div>
            ) : <><div /><div /></>}

            <label>Due Date
              <input type="date" value={form.dueDate} onChange={e => setForm({ ...form, dueDate: e.target.value })} />
            </label>
            <label>Due Time
              <input type="time" value={form.dueTime} onChange={e => setForm({ ...form, dueTime: e.target.value })} />
            </label>
            <label className="task-upload-box">
              <span className="task-upload-icon">📷</span>
              <span>Take Photo</span>
              <input type="file" accept="image/*" capture="environment" onChange={e => pickTaskImage(e.target.files?.[0])} />
            </label>
            <label className="task-upload-box">
              <span className="task-upload-icon">🖼️</span>
              <span>Upload from Gallery</span>
              <input type="file" accept="image/*" onChange={e => pickTaskImage(e.target.files?.[0])} />
            </label>

            {form.imagePreview && (
              <div className="task-image-preview">
                <img src={form.imagePreview} alt="Selected" />
                <span>{form.imageFile?.name}</span>
                <button type="button" className="settings-secondary-btn" onClick={clearTaskImage}>Remove</button>
              </div>
            )}

            {form.type === 'recurring' && (
              <label style={{ gridColumn: '1 / -1' }}>Repeat On
                <div className="tasks-days-row">
                  {DAYS.map(day => (
                    <label key={day} className={`tasks-day-chip${form.recurringDays.includes(day) ? ' on' : ''}`}>
                      <input
                        type="checkbox"
                        checked={form.recurringDays.includes(day)}
                        onChange={e => setForm({
                          ...form,
                          recurringDays: e.target.checked
                            ? [...form.recurringDays, day]
                            : form.recurringDays.filter(d => d !== day),
                        })}
                      />
                      {day}
                    </label>
                  ))}
                </div>
              </label>
            )}

            <div className="tc-form-actions tc-form-actions-row">
              <button type="submit" className="settings-primary-btn">Create Task</button>
              <button type="button" className="settings-secondary-btn" onClick={() => { setForm(emptyForm()); setFormNotice('') }}>
                Clear
              </button>
            </div>
          </form>
        </section>
        </div>
      )}

      {/* ── Completed Tasks ────────────────────────── */}
      {view === 'done' && (
        <section className="timeclock-card completed-section">
          <div className="timeclock-card-head">
            <div>
              <div className="sec-label">Completed</div>
              <h3>Completed Tasks</h3>
            </div>
            {regularDone.length > 0 && (
              <div className="task-export-btns">
                <button className="btn-primary-sm" onClick={() => exportCSV(regularDone)}>Export CSV</button>
                <button className="btn-primary-sm" onClick={exportPDF}>Export PDF</button>
              </div>
            )}
          </div>
          {regularDone.length === 0 ? (
            <div className="tc-empty">No completed tasks yet.</div>
          ) : (
            <div className="tasks-list tasks-list-completed">
              {regularDone
                .sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt))
                .map(task => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    deptName={deptName}
                    empName={empName}
                    canManage={canManageTask(task)}
                    onReopen={() => reopenTask(task.id)}
                    onDelete={() => deleteTask(task.id)}
                    done
                  />
                ))}
            </div>
          )}
        </section>
      )}

      {/* ── Task Bundles ────────────────────────────── */}
      {view === 'bundles' && canManageDept && (
        <section className="timeclock-card">
          <div className="timeclock-card-head">
            <div>
              <div className="sec-label">Task Bundles</div>
              <h3>{bundleTab === 'create' ? (editingBundle ? 'Edit Bundle' : 'Create Bundle') : 'All Bundles'}</h3>
            </div>
            {bundleTab === 'list' && canManageAll && (
              <button className="settings-primary-btn" onClick={() => { setBundleForm(emptyBundleForm()); setEditingBundle(null); setBundleTab('create') }}>+ New Bundle</button>
            )}
            {bundleTab === 'create' && (
              <button className="settings-secondary-btn" onClick={() => { setBundleTab('list'); setEditingBundle(null); setBundleForm(emptyBundleForm()); setBundleNotice('') }}>Back to List</button>
            )}
          </div>

          {bundleTab === 'list' && (
            <div style={{ padding: '16px 20px' }}>
              {bundles.length === 0 && <p style={{ color: 'var(--text3)' }}>No task bundles yet.{canManageAll && ' Click "+ New Bundle" to create one.'}</p>}
              {bundles.map(bundle => (
                <div key={bundle.id} className="settings-card" style={{ marginBottom: 16, padding: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <strong style={{ fontSize: 16 }}>{bundle.name}</strong>
                      {bundle.departmentId && <span className="badge badge-new" style={{ marginLeft: 8 }}>{deptName(bundle.departmentId)}</span>}
                      {bundle.description && <p style={{ margin: '4px 0 0', color: 'var(--text3)', fontSize: 13 }}>{bundle.description}</p>}
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button className="settings-primary-btn" style={{ padding: '6px 14px', fontSize: 12 }} onClick={() => { setAssignModal(bundle); setAssignEmployees([]) }}>Assign</button>
                      {canManageAll && <button className="settings-secondary-btn" style={{ padding: '6px 14px', fontSize: 12 }} onClick={() => startEditBundle(bundle)}>Edit</button>}
                      {canManageAll && <button className="settings-danger-btn" style={{ padding: '6px 14px', fontSize: 12 }} onClick={() => setConfirmDialog({ message: `Delete bundle "${bundle.name}"?`, danger: true, onConfirm: () => { handleDeleteBundle(bundle.id); setConfirmDialog(null) } })}>Delete</button>}
                    </div>
                  </div>

                  <div style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 8 }}>
                    <strong>{bundle.items.length}</strong> task{bundle.items.length !== 1 ? 's' : ''} in this bundle:
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
                    {bundle.items.map(item => (
                      <span key={item.id} className={`badge ${item.priority === 'urgent' ? 'badge-new' : 'badge-progress'}`} style={{ fontSize: 11 }}>
                        {item.title}
                        {item.recurringDays?.length > 0 && <span style={{ marginLeft: 4, opacity: 0.7 }}>({item.recurringDays.join(', ')})</span>}
                      </span>
                    ))}
                  </div>

                  {bundle.assignments.length > 0 && (
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text3)', marginBottom: 4 }}>ASSIGNED TO:</div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {bundle.assignments.map(a => (
                          <span key={a.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', background: 'var(--surface2)', borderRadius: 999, fontSize: 12, fontWeight: 600 }}>
                            {a.employeeName || a.employeeId}
                            {a.assignedByName && <span style={{ opacity: 0.6, fontSize: 10 }}>(by {a.assignedByName})</span>}
                            {(canManageDept || canManageAll) && (
                              <button onClick={() => handleUnassign(bundle.id, a.employeeId)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ef4444', fontWeight: 800, fontSize: 14, padding: '0 2px' }}>×</button>
                            )}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {bundleTab === 'create' && (
            <form onSubmit={editingBundle ? handleUpdateBundle : handleCreateBundle} style={{ padding: '16px 20px' }}>
              {bundleNotice && <div className="timeclock-notice">{bundleNotice}</div>}
              <div className="tc-schedule-form" style={{ marginBottom: 16 }}>
                <label className="form-label">Bundle Name
                  <input className="form-input" value={bundleForm.name} onChange={e => setBundleForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Kitchen Closer" required />
                </label>
                <label className="form-label">Department
                  <select className="form-select" value={bundleForm.departmentId} onChange={e => setBundleForm(f => ({ ...f, departmentId: e.target.value }))}>
                    <option value="">All departments</option>
                    {(config.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </label>
                <label className="form-label" style={{ gridColumn: '1/-1' }}>Description
                  <input className="form-input" value={bundleForm.description} onChange={e => setBundleForm(f => ({ ...f, description: e.target.value }))} placeholder="Optional description..." />
                </label>
              </div>

              <div className="sec-label" style={{ marginBottom: 8 }}>Tasks in this Bundle</div>
              {bundleForm.items.map((item, idx) => (
                <div key={idx} className="settings-card" style={{ padding: 12, marginBottom: 10, position: 'relative' }}>
                  {bundleForm.items.length > 1 && (
                    <button type="button" onClick={() => removeBundleItem(idx)} style={{ position: 'absolute', top: 8, right: 8, background: 'none', border: 'none', color: '#ef4444', fontWeight: 800, fontSize: 16, cursor: 'pointer' }}>×</button>
                  )}
                  <div className="tc-schedule-form">
                    <label className="form-label">Task Title
                      <input className="form-input" value={item.title} onChange={e => updateBundleItem(idx, 'title', e.target.value)} placeholder="e.g. Clean grill" required />
                    </label>
                    <label className="form-label">Priority
                      <select className="form-select" value={item.priority} onChange={e => updateBundleItem(idx, 'priority', e.target.value)}>
                        <option value="normal">Normal</option>
                        <option value="urgent">Urgent</option>
                      </select>
                    </label>
                    <label className="form-label">Due Time
                      <input className="form-input" type="time" value={item.dueTime} onChange={e => updateBundleItem(idx, 'dueTime', e.target.value)} />
                    </label>
                  </div>
                  <label className="form-label" style={{ marginTop: 8 }}>Description
                    <input className="form-input" value={item.description} onChange={e => updateBundleItem(idx, 'description', e.target.value)} placeholder="Optional..." />
                  </label>
                  <div style={{ marginTop: 8 }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text3)' }}>Repeat Days:</span>
                    <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                      {DAYS.map(day => (
                        <button key={day} type="button"
                          className={`tc-quick-date-btn${item.recurringDays.includes(day) ? ' active' : ''}`}
                          onClick={() => toggleBundleDay(idx, day)}
                          style={{ padding: '4px 10px', fontSize: 12 }}
                        >{day}</button>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
              <button type="button" className="settings-secondary-btn" style={{ marginBottom: 16 }} onClick={addBundleItem}>+ Add Another Task</button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="submit" className="settings-primary-btn">{editingBundle ? 'Save Changes' : 'Create Bundle'}</button>
                <button type="button" className="settings-secondary-btn" onClick={() => { setBundleTab('list'); setEditingBundle(null); setBundleForm(emptyBundleForm()); setBundleNotice('') }}>Cancel</button>
              </div>
            </form>
          )}

          {bundleNotice && bundleTab === 'list' && (
            <div className="timeclock-notice" style={{ margin: '0 20px 16px' }}>{bundleNotice}</div>
          )}

          {/* Recurring Tasks Section */}
          {bundleTab === 'list' && (
            <section className="timeclock-card" style={{ marginTop: 20 }}>
              <div className="timeclock-card-head">
                <div>
                  <div className="sec-label" style={{ color: 'var(--accent)' }}>Recurring Tasks</div>
                  <h3>Select Tasks to Create Bundle</h3>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, color: 'var(--text3)' }}>{recurringTasks.length} recurring task{recurringTasks.length !== 1 ? 's' : ''}</span>
                  <div ref={recurringColMenuRef} style={{ position: 'relative' }}>
                    <button className="tc-col-menu-btn" type="button" onClick={() => setRecurringColMenu(v => !v)} title="Columns">⋮</button>
                    {recurringColMenu && <>
                      <div className="tc-col-menu">
                        <div className="tc-col-menu-title">Columns</div>
                        {[['title','Title'],['department','Department'],['priority','Priority'],['days','Days'],['dueTime','Due Time'],['actions','Actions']].map(([key, label]) => (
                          <label key={key} className="tc-col-menu-item">
                            <input type="checkbox" checked={recurringCols[key]} onChange={() => setRecurringCols(c => ({ ...c, [key]: !c[key] }))} />
                            {label}
                          </label>
                        ))}
                      </div>
                    </>}
                  </div>
                </div>
              </div>

              <div className="tc-filters" style={{ padding: '12px 20px' }}>
                <label>Department
                  <select value={recurringDeptFilter} onChange={e => setRecurringDeptFilter(e.target.value)}>
                    <option value="all">All departments</option>
                    {(config.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </label>
                <label>Search
                  <input className="form-input" placeholder="Search tasks..." value={recurringSearch} onChange={e => setRecurringSearch(e.target.value)} />
                </label>
              </div>

              {selectedRecurring.size > 0 && (
                <div className="tc-bulk-bar" style={{ margin: '0 20px 12px', background: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn)' }}>
                  <span>{selectedRecurring.size} selected</span>
                  <button className="settings-primary-btn" style={{ fontSize: 13, padding: '6px 16px' }} onClick={() => { setNewBundleName(''); setBundleNameModal(true) }}>
                    Create Bundle
                  </button>
                  <button className="settings-secondary-btn" style={{ fontSize: 13 }} onClick={() => setSelectedRecurring(new Set())}>Clear</button>
                </div>
              )}

              <div style={{ padding: '0 20px 16px' }}>
                {recurringTasks.length === 0 && <p style={{ color: 'var(--text3)', padding: '16px 0' }}>No recurring tasks found. Create recurring tasks in the "+ Create Task" tab.</p>}
                {recurringTasks.length > 0 && (
                  <div className="tc-table-wrap">
                    <table className="tc-table">
                      <thead>
                        <tr>
                          <th style={{ width: 36 }}>
                            <input type="checkbox"
                              checked={recurringTasks.length > 0 && recurringTasks.every(t => selectedRecurring.has(t.id))}
                              onChange={() => {
                                const allSelected = recurringTasks.every(t => selectedRecurring.has(t.id))
                                setSelectedRecurring(prev => {
                                  const next = new Set(prev)
                                  recurringTasks.forEach(t => allSelected ? next.delete(t.id) : next.add(t.id))
                                  return next
                                })
                              }}
                            />
                          </th>
                          {recurringCols.title && <th>Title</th>}
                          {recurringCols.department && <th>Department</th>}
                          {recurringCols.priority && <th>Priority</th>}
                          {recurringCols.days && <th>Days</th>}
                          {recurringCols.dueTime && <th>Due Time</th>}
                          {recurringCols.actions && <th>Actions</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {recurringTasks.map(task => (
                          <tr key={task.id} style={selectedRecurring.has(task.id) ? { background: 'var(--warn-bg)' } : undefined}>
                            <td data-label="Select"><input type="checkbox" checked={selectedRecurring.has(task.id)} onChange={() => {
                              setSelectedRecurring(prev => {
                                const next = new Set(prev)
                                if (next.has(task.id)) next.delete(task.id)
                                else next.add(task.id)
                                return next
                              })
                            }} /></td>
                            {recurringCols.title && <td data-label="Title" style={{ fontWeight: 600 }}>{task.title}</td>}
                            {recurringCols.department && <td data-label="Department">{deptName(task.departmentId)}</td>}
                            {recurringCols.priority && <td data-label="Priority">
                              <span className={`badge ${task.priority === 'urgent' ? 'badge-new' : 'badge-progress'}`} style={{ fontSize: 11 }}>
                                {task.priority === 'urgent' ? 'Urgent' : 'Normal'}
                              </span>
                            </td>}
                            {recurringCols.days && <td data-label="Days">
                              <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                {(task.recurringDays || []).map(d => (
                                  <span key={d} style={{ padding: '2px 6px', background: 'var(--surface2)', borderRadius: 4, fontSize: 11, fontWeight: 600 }}>{d}</span>
                                ))}
                              </div>
                            </td>}
                            {recurringCols.dueTime && <td data-label="Due Time">{task.dueTime || '—'}</td>}
                            {recurringCols.actions && <td data-label="Actions">
                              <button className="settings-primary-btn" style={{ padding: '4px 12px', fontSize: 11 }}
                                onClick={() => setRecurringAssignModal(task)}>Assign</button>
                            </td>}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Recurring Assign Modal */}
          {recurringAssignModal && (
            <div className="cm-backdrop" onClick={() => setRecurringAssignModal(null)}>
              <div className="cm-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 420 }}>
                <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Assign Recurring Task</div>
                <p style={{ fontSize: 13, color: 'var(--text3)', marginBottom: 16 }}>
                  Assign "<strong>{recurringAssignModal.title}</strong>" to a department or employee.
                </p>
                <label className="form-label">Assign To
                  <select className="form-select" value={recurringAssignTarget.assignTo} onChange={e => setRecurringAssignTarget(t => ({ ...t, assignTo: e.target.value, employeeId: '' }))}>
                    <option value="department">Department (whole dept)</option>
                    <option value="employee">Specific Employee</option>
                  </select>
                </label>
                <label className="form-label" style={{ marginTop: 10 }}>Department
                  <select className="form-select" value={recurringAssignTarget.departmentId} onChange={e => setRecurringAssignTarget(t => ({ ...t, departmentId: e.target.value, employeeId: '' }))}>
                    <option value="">Select department...</option>
                    {(config.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </label>
                {recurringAssignTarget.assignTo === 'employee' && recurringAssignTarget.departmentId && (
                  <label className="form-label" style={{ marginTop: 10 }}>Employee
                    <select className="form-select" value={recurringAssignTarget.employeeId} onChange={e => setRecurringAssignTarget(t => ({ ...t, employeeId: e.target.value }))}>
                      <option value="">Select employee...</option>
                      {allEmployees.filter(e => e.departmentId === recurringAssignTarget.departmentId).map(e => (
                        <option key={e.id} value={e.id}>{e.displayName || `${e.firstName} ${e.lastName}`.trim()}</option>
                      ))}
                    </select>
                  </label>
                )}
                <div className="cm-actions" style={{ marginTop: 16 }}>
                  <button className="cm-btn-cancel" onClick={() => setRecurringAssignModal(null)}>Cancel</button>
                  <button className="cm-btn-confirm"
                    disabled={!recurringAssignTarget.departmentId || (recurringAssignTarget.assignTo === 'employee' && !recurringAssignTarget.employeeId)}
                    onClick={handleRecurringAssign}>
                    Assign Task
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Bundle Name Modal */}
          {bundleNameModal && (
            <div className="cm-backdrop" onClick={() => setBundleNameModal(false)}>
              <div className="cm-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 400 }}>
                <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Create Bundle from Selection</div>
                <p style={{ fontSize: 13, color: 'var(--text3)', marginBottom: 16 }}>
                  {selectedRecurring.size} recurring task{selectedRecurring.size > 1 ? 's' : ''} will be added to this bundle.
                </p>
                <label className="form-label">Bundle Name
                  <input className="form-input" value={newBundleName} onChange={e => setNewBundleName(e.target.value)} placeholder="e.g. Cashier Daily Duties" autoFocus />
                </label>
                <div className="cm-actions" style={{ marginTop: 16 }}>
                  <button className="cm-btn-cancel" onClick={() => setBundleNameModal(false)}>Cancel</button>
                  <button className="cm-btn-confirm" disabled={!newBundleName.trim()} onClick={handleCreateBundleFromSelection}>Create Bundle</button>
                </div>
              </div>
            </div>
          )}

          {/* Assign Modal */}
          {assignModal && (
            <div className="cm-backdrop" onClick={() => setAssignModal(null)}>
              <div className="cm-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 420 }}>
                <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 12 }}>Assign "{assignModal.name}"</div>
                <div style={{ maxHeight: 300, overflowY: 'auto' }}>
                  {(canManageAll || canManageOtherDept ? allEmployees : deptEmployees).map(emp => {
                    const alreadyAssigned = assignModal.assignments?.some(a => a.employeeId === emp.id)
                    return (
                      <label key={emp.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0', borderBottom: '1px solid var(--border)', opacity: alreadyAssigned ? 0.5 : 1 }}>
                        <input
                          type="checkbox"
                          disabled={alreadyAssigned}
                          checked={alreadyAssigned || assignEmployees.includes(emp.id)}
                          onChange={e => {
                            if (alreadyAssigned) return
                            setAssignEmployees(prev => e.target.checked ? [...prev, emp.id] : prev.filter(id => id !== emp.id))
                          }}
                        />
                        <span style={{ fontWeight: 600 }}>{emp.displayName || `${emp.firstName} ${emp.lastName}`}</span>
                        <span style={{ fontSize: 11, color: 'var(--text3)' }}>{deptName(emp.departmentId)}</span>
                      </label>
                    )
                  })}
                </div>
                <div className="cm-actions" style={{ marginTop: 12 }}>
                  <button className="cm-btn-cancel" onClick={() => setAssignModal(null)}>Cancel</button>
                  <button className="cm-btn-confirm" onClick={handleAssignBundle} disabled={assignEmployees.length === 0}>
                    Assign ({assignEmployees.length})
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* ── Reassign Modal ─────────────────────────── */}
      {/* ── Trash ─────────────────────────────────── */}
      {view === 'trash' && canManageDept && (
        <section className="timeclock-card">
          <div className="timeclock-card-head">
            <h3>Deleted Tasks</h3>
            <span style={{ fontSize: 12, color: 'var(--text3)' }}>Deleted tasks can be restored at any time.</span>
          </div>
          {trashLoading && <div style={{ padding: 20, color: 'var(--text3)', textAlign: 'center' }}>Loading…</div>}
          {!trashLoading && trashedTasks.length === 0 && (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>Trash is empty.</div>
          )}
          {!trashLoading && trashedTasks.map(task => (
            <div key={task.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text2)', textDecoration: 'line-through' }}>{task.title}</div>
                <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>
                  {task.departmentId} {task.dueDate ? `• Due ${task.dueDate}` : ''} • Deleted {task.deletedAt ? new Date(task.deletedAt).toLocaleDateString() : ''}
                </div>
              </div>
              <button
                className="btn btn-secondary"
                style={{ fontSize: 12, padding: '5px 12px', whiteSpace: 'nowrap' }}
                onClick={() => restoreTask(task.id)}
              >
                ↩ Restore
              </button>
            </div>
          ))}
        </section>
      )}

      {/* ── Start Task ──────────────────────────────── */}
      {view === 'startTask' && (
        <section className="timeclock-card">
          <div className="timeclock-card-head">
            <div>
              <div className="sec-label">Work Session</div>
              <h3>Start Task</h3>
            </div>
          </div>

          {!startTaskCandidate ? (
            <div className="tc-empty">No task available to start right now.</div>
          ) : (
            <div style={{ padding: '16px 20px' }}>
              <div className="task-card" style={{ marginBottom: 0 }}>
                <div className="task-card-header">
                  <div className="task-card-left">
                    <div className="task-card-title">{startTaskCandidate.title}</div>
                  </div>
                  <div className="task-card-tags">
                    <span className="task-tag">{deptName(startTaskCandidate.departmentId)}</span>
                  </div>
                </div>

                {startTaskCandidate.description && (
                  <p className="task-card-desc">{startTaskCandidate.description}</p>
                )}

                <div className="task-card-meta">
                  <span className="task-assigned-to">
                    Assigned to <strong>
                      {startTaskCandidate.assignTo === 'employee' && startTaskCandidate.employeeId
                        ? empName(startTaskCandidate.employeeId)
                        : `${deptName(startTaskCandidate.departmentId)} (whole dept)`}
                    </strong>
                  </span>
                </div>

                {(() => {
                  const ws = startTaskCandidate.workStatus || 'not_started'
                  const isDone = startTaskCandidate.status === 'done'
                  // A stopped session does NOT mean the task is finished — the
                  // task itself stays pending until someone explicitly
                  // completes it. Show "Pending" (not "Stopped") here so it
                  // doesn't read as done, while the Office table still shows
                  // each individual session's real "Stopped" outcome.
                  const pendingButNotDone = ws === 'stopped' && !isDone
                  const startedByName = startTaskCandidate.startedBy ? empName(startTaskCandidate.startedBy) : ''
                  const elapsed = computeElapsedSeconds(startTaskCandidate, nowTick)
                  const statusLabel = isDone ? 'Completed'
                    : pendingButNotDone ? 'Pending'
                    : {
                      not_started: 'Not Started',
                      in_progress: 'In Progress',
                      paused: 'Paused',
                      cancelled: 'Cancelled',
                    }[ws]
                  const statusKey = isDone ? 'completed' : (pendingButNotDone ? 'pending' : ws)

                  return (
                    <>
                      <div className="task-card-meta" style={{ marginTop: 4 }}>
                        <span className={`task-work-status task-work-status-${statusKey}`}>{statusLabel}</span>
                        {pendingButNotDone && <span className="task-completed-info">Previous session: Stopped</span>}
                        {startedByName && <span className="task-completed-info">Started by <strong>{startedByName}</strong></span>}
                      </div>
                      {startTaskCandidate.startedAt && (
                        <div className="task-card-meta" style={{ marginTop: 2 }}>
                          <span className="task-completed-info">Started: {formatFullTimestamp(startTaskCandidate.startedAt)}</span>
                        </div>
                      )}
                      {ws === 'paused' && startTaskCandidate.pausedAt && (
                        <div className="task-card-meta" style={{ marginTop: 2 }}>
                          <span className="task-completed-info">Paused: {formatFullTimestamp(startTaskCandidate.pausedAt)}</span>
                        </div>
                      )}
                      {ws === 'stopped' && startTaskCandidate.stoppedAt && (
                        <div className="task-card-meta" style={{ marginTop: 2 }}>
                          <span className="task-completed-info">{pendingButNotDone ? 'Session ended' : 'Ended'}: {formatFullTimestamp(startTaskCandidate.stoppedAt)}</span>
                        </div>
                      )}
                      {ws === 'cancelled' && startTaskCandidate.cancelledAt && (
                        <div className="task-card-meta" style={{ marginTop: 2 }}>
                          <span className="task-completed-info">Cancelled: {formatFullTimestamp(startTaskCandidate.cancelledAt)}</span>
                        </div>
                      )}

                      {ws !== 'not_started' && ws !== 'cancelled' && (
                        <div className="task-timer-block">
                          <div className="task-timer-display">{formatHMS(elapsed)}</div>
                          <div className="task-timer-caption">
                            {ws === 'in_progress' && 'Time Working'}
                            {ws === 'paused' && 'Time Worked (Paused)'}
                            {ws === 'stopped' && (pendingButNotDone ? 'Previous Session Time' : 'Total Time')}
                          </div>
                        </div>
                      )}

                      <div className="task-card-actions task-work-actions">
                        {ws === 'not_started' && (
                          <button className="task-btn task-btn-start" onClick={() => openWorkActionModal('start', startTaskCandidate.id)}>▶ Start</button>
                        )}
                        {pendingButNotDone && (
                          <button className="task-btn task-btn-start" onClick={() => openWorkActionModal('continue', startTaskCandidate.id)}>▶ Continue Task</button>
                        )}
                        {ws === 'in_progress' && (
                          <button className="task-btn task-btn-pause" onClick={() => openWorkActionModal('pause', startTaskCandidate.id)}>⏸ Pause</button>
                        )}
                        {ws === 'paused' && (
                          <button className="task-btn task-btn-start" onClick={() => openWorkActionModal('resume', startTaskCandidate.id)}>▶ Resume</button>
                        )}
                        {(ws === 'in_progress' || ws === 'paused') && (
                          <button className="task-btn task-btn-stop" onClick={() => openWorkActionModal('stop', startTaskCandidate.id)}>■ Stop</button>
                        )}
                        {(ws === 'not_started' || ws === 'in_progress' || ws === 'paused' || pendingButNotDone) && (
                          <button className="task-btn task-btn-cancel" onClick={() => openWorkActionModal('cancel', startTaskCandidate.id)}>✕ Cancel</button>
                        )}
                        {(ws === 'in_progress' || ws === 'paused') && (
                          <button className="task-btn task-btn-complete" onClick={() => setCompleteModal({ taskId: startTaskCandidate.id, note: '', remainingNote: '', error: '', submitting: false, requireSummary: true })}>✓ Complete</button>
                        )}
                      </div>

                      {team && (
                        <TaskTeamActions
                          key={startTaskCandidate.id}
                          session={session}
                          team={team}
                          taskId={startTaskCandidate.id}
                          onChanged={() => window.dispatchEvent(new Event('tasks-changed'))}
                        />
                      )}
                      <TaskActivityList entries={taskActivity[startTaskCandidate.id]} loading={activityLoading} />
                    </>
                  )
                })()}
              </div>
            </div>
          )}
          {startTaskCandidate && startTaskChoices.length > 1 && (
            <div style={{ padding: '0 20px 16px' }}>
              <div className="sec-label" style={{ marginBottom: 6 }}>Other tasks ({startTaskChoices.length - 1})</div>
              <div style={{ maxHeight: 320, overflowY: 'auto' }}>
                {startTaskChoices.filter(t => t.id !== startTaskCandidate.id).map(t => (
                  <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderTop: '1px solid var(--border)' }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{t.title}</div>
                      <div style={{ fontSize: 12, color: 'var(--text3)' }}>
                        {t.assignTo === 'employee' && t.employeeId ? empName(t.employeeId) : `${deptName(t.departmentId)} (whole dept)`}
                        {' · '}
                        {{ in_progress: 'Running', paused: 'Paused', stopped: 'Stopped', cancelled: 'Cancelled' }[t.workStatus] || 'Not started'}
                      </div>
                    </div>
                    <button type="button" className="settings-secondary-btn" style={{ padding: '6px 14px', fontSize: 12 }} onClick={() => setStartTaskId(t.id)}>
                      Open
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* ── Start Task: Start My Own Task ─────────────── */}
      {view === 'startTask' && (
        <section className="timeclock-card" style={{ marginTop: 16 }}>
          <div className="timeclock-card-head">
            <div>
              <div className="sec-label">Not Assigned By Office?</div>
              <h3>Start My Own Task</h3>
            </div>
          </div>
          <div style={{ padding: '16px 20px' }}>
            <button className="settings-primary-btn" onClick={openSelfStartModal}>+ Start My Own Task</button>
          </div>
        </section>
      )}

      {/* Start Task: "Start My Own Task" modal */}
      {quickStartModal && (
        <div className="tc-confirm-overlay">
          <div className="tc-confirm-box">
            <p style={{ fontWeight: 600, marginBottom: 4 }}>Task Name *</p>
            <input
              className="form-input"
              style={{ width: '100%', marginBottom: 12, boxSizing: 'border-box' }}
              value={quickStartModal.title}
              onChange={e => setQuickStartModal({ ...quickStartModal, title: e.target.value })}
              autoFocus
            />
            <p style={{ fontWeight: 600, marginBottom: 4 }}>What will you be working on? *</p>
            <textarea
              style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--surface2)', color: 'var(--text1)', font: 'inherit', resize: 'vertical', boxSizing: 'border-box' }}
              value={quickStartModal.note}
              onChange={e => setQuickStartModal({ ...quickStartModal, note: e.target.value })}
              rows={3}
            />
            {quickStartModal.needsSwitch && (
              <SwitchReasonField
                running={quickStartModal.needsSwitch}
                value={quickStartModal.switchReason || ''}
                onChange={value => setQuickStartModal(m => ({ ...m, switchReason: value }))}
              />
            )}
            {quickStartModal.error && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 6 }}>{quickStartModal.error}</div>}
            <div className="tc-confirm-btns">
              <button className="tc-confirm-ok" disabled={quickStartModal.submitting} onClick={submitQuickStart}>
                {quickStartModal.submitting ? 'Starting…' : 'Start Task'}
              </button>
              <button className="tc-confirm-cancel" onClick={() => setQuickStartModal(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Start Task: Office View ──────────────────── */}
      {view === 'startTask' && canManageDept && (
        <section className="timeclock-card" style={{ marginTop: 16 }}>
          <div className="timeclock-card-head">
            <div>
              <div className="sec-label">Office</div>
              <h3>All Task Sessions</h3>
            </div>
          </div>
          {officeSessions.length > 0 && (
            <>
              <div className="tc-filters tasks-session-filters">
                <label>Search
                  <input
                    className="form-input"
                    placeholder="Search task or employee..."
                    value={sessionSearch}
                    onChange={e => setSessionSearch(e.target.value)}
                  />
                </label>
                <label>Status
                  <select value={sessionStatusFilter} onChange={e => setSessionStatusFilter(e.target.value)}>
                    <option value="all">All Statuses</option>
                    <option value="in_progress">In Progress</option>
                    <option value="paused">Paused</option>
                    <option value="stopped">Stopped</option>
                    <option value="completed">Completed</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                </label>
                <div className="drp-field"><span>Dates</span><DateRangePicker from={sessionDateFrom} to={sessionDateTo} onChange={(f, t) => { setSessionDateFrom(f); setSessionDateTo(t) }} /></div>
                <div className="tasks-session-clear-wrap">
                  <button type="button" className="settings-secondary-btn" onClick={clearSessionFilters}>Clear Filters</button>
                </div>
              </div>
              <div className="tasks-session-count">
                Showing {filteredOfficeSessions.length} session{filteredOfficeSessions.length !== 1 ? 's' : ''}
              </div>
            </>
          )}
          {officeSessions.length === 0 ? (
            <div className="tc-empty">No task sessions yet.</div>
          ) : filteredOfficeSessions.length === 0 ? (
            <div className="tc-empty">No task sessions found for the selected filters.</div>
          ) : (
            <div className="tc-table-wrap">
              <table className="tc-table">
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Assigned To</th>
                    <th>Status</th>
                    <th>Started</th>
                    <th>Ended</th>
                    <th>Timer</th>
                    <th>Activity</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOfficeSessions.map(t => {
                    const ws = t.workStatus || 'not_started'
                    // A task finished via the Complete workflow gets status
                    // 'done' regardless of what its work_status happens to be
                    // internally — show that as its own distinct status
                    // rather than folding it into "Stopped".
                    const statusKey = t.status === 'done' ? 'completed' : ws
                    const statusLabel = {
                      not_started: 'Not Started',
                      in_progress: 'In Progress',
                      paused: 'Paused',
                      stopped: 'Stopped',
                      cancelled: 'Cancelled',
                      completed: 'Completed',
                    }[statusKey]
                    const endedAt = (t.status === 'done' && t.completedAt) ? t.completedAt : (t.stoppedAt || t.cancelledAt || null)
                    const elapsed = computeElapsedSeconds(t, nowTick)
                    const assignee = t.assignTo === 'employee' && t.employeeId
                      ? empName(t.employeeId)
                      : `${deptName(t.departmentId)} (whole dept)`
                    return (
                      <tr key={t.id}>
                        <td data-label="Task">{t.title}</td>
                        <td data-label="Assigned To">{assignee}</td>
                        <td data-label="Status"><span className={`task-work-status task-work-status-${statusKey}`}>{statusLabel}</span></td>
                        <td data-label="Started">{t.startedAt ? formatFullTimestamp(t.startedAt) : '—'}</td>
                        <td data-label="Ended">{endedAt ? formatFullTimestamp(endedAt) : '—'}</td>
                        <td data-label="Timer">{ws === 'not_started' ? '—' : formatHMS(elapsed)}</td>
                        <td data-label="Activity">
                          {ws === 'not_started'
                            ? '—'
                            : <button type="button" className="task-activity-link" onClick={() => setActivityViewTaskId(t.jobId || t.id)}>View</button>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {assignDelivery && (
        <div className="cm-backdrop" onClick={() => setAssignDelivery(null)}>
          <div className="cm-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 420 }}>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Assign Delivery</div>
            <div style={{ fontSize: 13, color: 'var(--text2)', marginBottom: 16 }}>
              Order #{assignDelivery.order.number || assignDelivery.order.id}{assignDelivery.when ? ` · Customer asked for: ${assignDelivery.when}` : ''}
            </div>
            <form onSubmit={submitAssignDelivery}>
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>Assign To</label>
                <div style={{ display: 'flex', gap: 16 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input type="radio" name="dAssignTo" value="employee" checked={assignDelivery.assignTo === 'employee'} onChange={() => setAssignDelivery(p => ({ ...p, assignTo: 'employee' }))} />
                    Specific Employee
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input type="radio" name="dAssignTo" value="department" checked={assignDelivery.assignTo === 'department'} onChange={() => setAssignDelivery(p => ({ ...p, assignTo: 'department', employeeId: '' }))} />
                    Whole Department
                  </label>
                </div>
              </div>
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>Department</label>
                <select className="form-input" value={assignDelivery.departmentId} onChange={e => setAssignDelivery(p => ({ ...p, departmentId: e.target.value, employeeId: '' }))}>
                  <option value="">Select department…</option>
                  {assignableDepts.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </div>
              {assignDelivery.assignTo === 'employee' && (
                <div style={{ marginBottom: 12 }}>
                  <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>Employee</label>
                  <select className="form-input" value={assignDelivery.employeeId} onChange={e => setAssignDelivery(p => ({ ...p, employeeId: e.target.value }))}>
                    <option value="">Select employee…</option>
                    {(assignDelivery.departmentId
                      ? assignableEmployees.filter(e => e.departmentId === assignDelivery.departmentId)
                      : assignableEmployees
                    ).map(e => <option key={e.id} value={e.id}>{e.displayName || `${e.firstName} ${e.lastName}`}</option>)}
                  </select>
                </div>
              )}
              <div style={{ display: 'flex', gap: 12, marginBottom: 12 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>Delivery Date</label>
                  <input className="form-input" type="date" value={assignDelivery.dueDate} onChange={e => setAssignDelivery(p => ({ ...p, dueDate: e.target.value }))} />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>Deliver By</label>
                  <input className="form-input" type="time" value={assignDelivery.dueTime} onChange={e => setAssignDelivery(p => ({ ...p, dueTime: e.target.value }))} />
                </div>
              </div>
              {assignDelivery.notice && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{assignDelivery.notice}</div>}
              <div className="cm-actions" style={{ marginTop: 16 }}>
                <button type="button" className="cm-btn-cancel" onClick={() => setAssignDelivery(null)}>Cancel</button>
                <button type="submit" className="cm-btn-confirm" disabled={assignDelivery.submitting}>{assignDelivery.submitting ? 'Assigning…' : 'Assign'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {reassignModal && (
        <div className="cm-backdrop" onClick={() => setReassignModal(null)}>
          <div className="cm-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 420 }}>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 16 }}>Reassign Task</div>
            <form onSubmit={handleReassign}>
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>Assign To</label>
                <div style={{ display: 'flex', gap: 16 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input type="radio" name="rAssignTo" value="department" checked={reassignModal.assignTo === 'department'} onChange={() => setReassignModal(p => ({ ...p, assignTo: 'department', employeeId: '' }))} />
                    Whole Department
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input type="radio" name="rAssignTo" value="employee" checked={reassignModal.assignTo === 'employee'} onChange={() => setReassignModal(p => ({ ...p, assignTo: 'employee' }))} />
                    Specific Employee
                  </label>
                </div>
              </div>
              <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>Department</label>
                <select className="form-input" value={reassignModal.departmentId} onChange={e => setReassignModal(p => ({ ...p, departmentId: e.target.value, employeeId: '' }))}>
                  <option value="">Select department…</option>
                  {assignableDepts.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </div>
              {reassignModal.assignTo === 'employee' && (
                <div style={{ marginBottom: 12 }}>
                  <label style={{ fontSize: 12, fontWeight: 600, display: 'block', marginBottom: 4 }}>Employee</label>
                  {assigneePicker(reassignModal.departmentId, reassignModal.employeeId, (employeeId, personDept) =>
                    setReassignModal(current => ({ ...current, employeeId, departmentId: current.departmentId || personDept })))}
                </div>
              )}
              {reassignNotice && <div style={{ color: 'var(--danger)', fontSize: 13, marginBottom: 8 }}>{reassignNotice}</div>}
              <div className="cm-actions" style={{ marginTop: 16 }}>
                <button type="button" className="cm-btn-cancel" onClick={() => setReassignModal(null)}>Cancel</button>
                <button type="submit" className="cm-btn-confirm">Reassign</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
