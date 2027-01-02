import DateRangePicker from './DateRangePicker.jsx'
import { useMemo, useState, useCallback, useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import ConfirmModal from './ConfirmModal.jsx'
import BarcodeScanner from './BarcodeScanner.jsx'
import PricePopup from './PricePopup.jsx'
import PricingModeConfirmPopup from './PricingModeConfirmPopup.jsx'
import { updateRequisition, deleteRequisitionPhoto, fetchRequisitionFulfillmentPackages, createRequisitionFulfillmentPackage, voidRequisitionFulfillmentPackage, addRequisitionItem, setRequisitionItemRemoved, resolveRequisitionScan, API_BASE, fetchRequisitionAttachments, deleteRequisitionAttachment, viewRequisitionAttachment, uploadRequisitionAttachment, fetchMeatVendorEmailData, fetchInventoryVendors, removeSalesOrder } from '../api.js'
import { prepareDocumentFile } from '../documentUpload.js'
import { canManageRequestCatalog, legacyAdmin } from '../permissions.js'
import { buildRequisitionPdf } from '../requisitionPdf.js'
import { buildVendorOrderPdf } from '../vendorOrderPdf.js'
import { getBarcodeAliases, useHardwareScanBuffer } from '../barcode.js'
import { CATALOG_UNITS, getCatalogFulfillmentType, getCatalogUnit, getCatalogUnitPrice, normalizeCatalog, unitLabel } from '../catalog.js'
import MeatRequestOfficePanel from './MeatRequestOfficePanel.jsx'
import SalesOrdersList, { SalesOrderBox, SalesOrderForm } from './SalesOrders.jsx'
import { canRecordOrderInvoice, orderWorkspace } from '../salesOrders.js'
import { isMeatRequest, meatOfficeStatus, meatOrderLines, meatUnitLabel, vendorEmailLines, quantityPhrase, formatLongDate, canProcessMeatRequests, vendorDisplayName, vendorRequestKind } from '../meatRequest.js'

const BADGE = { pending: 'badge-pending', progress: 'badge-progress', fulfilled: 'badge-fulfilled', declined: 'badge-urgent', archived: 'badge-done', trash: 'badge-done' }
const BADGE_LABEL = { pending: 'Pending', progress: 'In Progress', fulfilled: 'Fulfilled', declined: 'Declined', archived: 'Archived', trash: 'Trash', deleted: 'Trash' }
const ACCT_BADGE = { DRAFT: 'badge-pending', READY_FOR_REVIEW: 'badge-progress', APPROVED: 'badge-progress', POSTED: 'badge-fulfilled', ADJUSTMENT_REQUIRED: 'badge-urgent', VOID: 'badge-done' }
const ACCT_LABEL = { DRAFT: 'Draft', READY_FOR_REVIEW: 'Needs Review', APPROVED: 'Approved', POSTED: 'Posted', ADJUSTMENT_REQUIRED: 'Needs Attention', VOID: 'Void' }
const KIND_LABEL = { item: 'Item Request', service: 'Service Request' }
const KIND_ICON = { item: '📦', service: '🛠️' }
const TYPE_STYLE = {
  imperial_dade: { bg: 'rgba(219,39,119,0.12)', color: '#db2777', border: 'rgba(219,39,119,0.3)' },
  internal:      { bg: 'rgba(249,115,22,0.12)',  color: '#ea580c', border: 'rgba(249,115,22,0.3)' },
  supplies:      { bg: 'rgba(59,130,246,0.12)',  color: '#2563eb', border: 'rgba(59,130,246,0.3)' },
  service:       { bg: 'rgba(22,163,74,0.12)',   color: '#16a34a', border: 'rgba(22,163,74,0.3)' },
}
const TYPE_LABEL = { imperial_dade: 'Imperial Dade', internal: 'Inter-dept', supplies: 'Supplies', service: 'Service' }
const SOURCE_LABEL = { catalog: 'Staff Catalog', woocommerce: 'Online Product', special_request: 'Special Request', mixed: 'Mixed Sources', meat_catalog: 'Meat Request', vendor_catalog: 'Vendor Request' }
const PARTIAL_REASONS = ['Out of Stock', 'Damaged', 'Not Available', 'Other']
// Why an item was taken off a request after it was sent.
const REMOVE_REASONS = ['Requester cancelled', 'Added by mistake', 'Duplicate item', 'Other']

// Board view (kitchen-display style): live "time since requested" counter.
function formatElapsed(ms) {
  if (!(ms > 0)) ms = 0
  const s = Math.floor(ms / 1000)
  const days = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (days > 0) return `${days}d ${h}h ${String(m).padStart(2, '0')}m`
  return [h, m, s % 60].map(n => String(n).padStart(2, '0')).join(':')
}

function ElapsedTimer({ from }) {
  const start = new Date(from).getTime()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  if (!Number.isFinite(start)) return null
  return <span title="Time since requested">{formatElapsed(now - start)}</span>
}

function formatClock(value) {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

// useState whose value also lives in a caller-owned store, so it survives the
// remounts the inline Drawer/FulfillmentBody components go through whenever
// RequisitionsTab re-renders (same reason as voidedPackageIdsRef).
// Icons for the request panel's Items / Comments / Attachments switch.
const DRAWER_TAB_ICONS = {
  items: <><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4 6h.01M4 12h.01M4 18h.01" strokeWidth="3" /></>,
  comments: <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />,
  files: <path d="M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" />,
}

function useStickyState(store, key, initial) {
  const [value, setValue] = useState(() => (key in store ? store[key] : initial))
  const initialRef = useRef(initial)
  // The store is written straight away (not inside a state updater), so a
  // change still sticks when this instance is replaced by a re-render before
  // React gets to apply it — e.g. "Add item" closing while the list reloads.
  const set = useCallback(next => {
    const prev = key in store ? store[key] : initialRef.current
    const resolved = typeof next === 'function' ? next(prev) : next
    store[key] = resolved
    setValue(resolved)
  }, [store, key])
  return [value, set]
}

// Packages with not_available set are "Not available" marks (item deliberately
// not sent). An item carrying only such marks counts as resolved.
function isLineNotAvailable(pkgs) {
  return pkgs.length > 0 && pkgs.every(p => p.not_available)
}

function isRequestLineFulfilled(item, allPkgs) {
  if (isLineNotAvailable(allPkgs)) return true
  const pkgs = allPkgs.filter(p => !p.not_available)
  const requested = parseFloat(item.quantity) || 0
  if (getCatalogFulfillmentType(item) === 'weight') {
    const total = pkgs.reduce((s, p) => s + (Number(p.weight) || 0), 0)
    return pkgs.length > 0 && total >= requested * 0.95
  }
  const quantityTotal = pkgs.reduce((s, p) => s + (Number(p.quantity) || 0), 0)
  return requested <= 0 ? pkgs.length > 0 : quantityTotal >= requested
}

function formatQty(value) {
  const n = parseFloat(value)
  if (!Number.isFinite(n)) return value ?? ''
  return String(Math.round(n * 100) / 100)
}

const BOARD_ITEM_LIMIT = 4

// Mirrors POST /requisitions/:id/attachments: photos, plus these documents.
const ATTACH_DOC_EXTS = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt']
const ATTACH_ACCEPT = 'image/*,' + ATTACH_DOC_EXTS.map(e => '.' + e).join(',')
const ATTACH_MAX_BYTES = 5 * 1024 * 1024

function attachmentIcon(att) {
  const name = String(att.file_name || '').toLowerCase()
  const mime = String(att.mime_type || '')
  if (mime.startsWith('image/') || /\.(jpe?g|png|webp|gif)$/.test(name)) return '🖼️'
  if (mime === 'application/pdf' || name.endsWith('.pdf')) return '📄'
  if (/\.(xlsx?|csv)$/.test(name)) return '📊'
  if (/\.docx?$/.test(name)) return '📝'
  return '📎'
}

function requisitionLineKey(item, index) {
  return String(item.requisition_item_id || item.line_id || `${item.source_type || 'manual'}_${item.name || ''}_${index}`)
}

function savedPackageToUi(row) {
  const amount = Number(row.weight_or_quantity) || 0
  return {
    id: row.id,
    scan_event_id: row.scan_event_id,
    package_number: Number(row.package_number) || null,
    weight: row.fulfillment_type === 'weight' ? amount : null,
    quantity: row.fulfillment_type === 'quantity' ? amount : null,
    price: row.price == null ? null : Number(row.price),
    barcode_scanned: row.barcode_scanned || '',
    notes: row.source === 'not_available' ? '' : row.barcode_scanned ? `Scanned: ${row.barcode_scanned}` : 'Manual entry',
    not_available: row.source === 'not_available',
    timestamp: row.fulfilled_at || row.created_at,
    saved: true,
  }
}

function groupSavedPackages(rows) {
  return (Array.isArray(rows) ? rows : []).reduce((groups, row) => {
    if (row.status && row.status !== 'active') return groups
    const key = String(row.requisition_item_id || '')
    if (!key) return groups
    groups[key] = [...(groups[key] || []), savedPackageToUi(row)]
    return groups
  }, {})
}

// excludeIds guards against a stale background fetch (e.g. the parent's
// requisitions poll, whose response can reflect a DB snapshot taken before
// a void committed) re-inserting a package this session already voided.
// Package ids are globally unique and void is permanent, so once an id is
// in this set it is safe to always filter it out — no pruning needed.
function initialPackages(req, excludeIds) {
  const savedRows = Array.isArray(req.fulfillment_packages) ? req.fulfillment_packages : []
  const base = req.fulfillment_packages_persisted || savedRows.length > 0
    ? groupSavedPackages(savedRows)
    : (req.fulfillment_data?.packages || {})
  if (!excludeIds || excludeIds.size === 0) return base
  const filtered = {}
  for (const [key, pkgs] of Object.entries(base)) {
    const kept = pkgs.filter(p => !excludeIds.has(p.id))
    if (kept.length) filtered[key] = kept
  }
  return filtered
}

function newScanEventId(reqId, lineKey) {
  const uuid = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return `REQ${reqId}-${String(lineKey).slice(0, 45)}-${uuid}`.slice(0, 128)
}

function requisitionDeptIds(deptId) {
  if (deptId === 'kitchen') return ['kitchen', 'manager']
  if (deptId === 'manager') return ['manager', 'kitchen']
  return [deptId]
}

// Service Requests can have multiple "Send To" departments (req.to_depts,
// attached by the backend for request_kind === 'service'). Item Requests
// never carry to_depts and always resolve to their single to_dept, unchanged.
function toDeptIds(req) {
  return Array.isArray(req.to_depts) && req.to_depts.length ? req.to_depts : [req.to_dept]
}

function CommentsThread({ reqId, token, dept, config, itemKey = null, itemName = null, onChanged }) {
  const [comments, setComments] = useState([])
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const bottomRef = useRef(null)

  useEffect(() => {
    setLoading(true)
    setComments([])
    fetch(`${API_BASE}/requisitions/${reqId}/comments`, {
      headers: { Authorization: `Bearer ${token}` }
    }).then(r => r.ok ? r.json() : []).then(data => {
      setComments(Array.isArray(data) ? data : [])
      setLoading(false)
    }).catch(() => setLoading(false))
  }, [reqId, itemKey])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [comments])

  const visibleComments = itemKey ? comments.filter(c => c.requisition_item_id === itemKey) : comments

  async function send() {
    const body = text.trim()
    if (!body || sending) return
    setSending(true)
    setError('')
    try {
    const res = await fetch(`${API_BASE}/requisitions/${reqId}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ body, requisition_item_id: itemKey })
    })
    if (res.ok) {
      const c = await res.json()
      setComments(prev => [...prev, c])
      setText('')
      onChanged?.()
    } else {
      const data = await res.json().catch(() => ({}))
      setError(data.error || 'Could not save comment. Please try again.')
    }
    } catch { setError('Could not save comment. Please try again.') }
    finally { setSending(false) }
  }

  async function deleteComment(commentId) {
    const res = await fetch(`${API_BASE}/requisitions/${reqId}/comments/${commentId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    })
    if (!res.ok) { setError('Could not delete comment.'); return }
    setComments(prev => prev.filter(c => c.id !== commentId))
    onChanged?.()
  }

  function deptColor(dId) {
    const d = (config.departments || []).find(d => d.id === dId)
    return d?.color || '#94a3b8'
  }

  function formatTs(ts) {
    if (!ts) return ''
    const d = new Date(ts.replace(' ', 'T') + 'Z')
    return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }

  const myDeptId = dept?.id || ''

  return (
    <div className="req-comments">
      {(!itemKey || visibleComments.length > 0) && <div className="req-comments-label">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        {itemName ? `Comments · ${itemName}` : 'Comments'}
      </div>}
      <div className="req-comments-list">
        {loading && <div className="req-comments-empty">Loading…</div>}
        {!itemKey && !loading && visibleComments.length === 0 && <div className="req-comments-empty">No comments yet. Be the first to add one.</div>}
        {visibleComments.map(c => (
          <div key={c.id} className={`req-comment ${c.dept_id === myDeptId ? 'req-comment-mine' : ''}`}>
            <div className="req-comment-avatar" style={{ background: deptColor(c.dept_id) }}>
              {(c.author_name || '?')[0].toUpperCase()}
            </div>
            <div className="req-comment-body">
              <div className="req-comment-meta">
                <strong>{c.author_name}</strong>
                <span>{formatTs(c.created_at)}</span>
                {c.dept_id === myDeptId && (
                  <button className="req-comment-del" onClick={() => deleteComment(c.id)} title="Delete">×</button>
                )}
              </div>
              {c.item_name && <small className="req-line-note">Item: {c.item_name}</small>}
              <div className="req-comment-text">{c.body}</div>
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
      {error && <div role="alert" style={{ color: "var(--danger, #b91c1c)" }}>{error}</div>}
      <div className="req-comments-input">
        <textarea
          className="req-comment-textarea"
          placeholder="Add a comment…"
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }}
          rows={2}
        />
        <button className="btn btn-primary req-comment-send" onClick={send} disabled={!text.trim() || sending}>
          {sending ? '…' : 'Send'}
        </button>
      </div>
    </div>
  )
}

const MOVE_DONE_MSG = { archived: 'archived', trash: 'moved to Trash', permanent_deleted: 'permanently deleted', progress: 'reopened' }

export default function RequisitionsTab({ reqs, dept, access, config, token, onRefresh, onPackageVoided, toast, onOpenAccounting }) {
  // Package ids voided during this session, shared (via closure) by every
  // FulfillmentBody instance — the Drawer remounts its FulfillmentBody each
  // time it opens, so this keeps a void from appearing stale/reverted after
  // reopening. See initialPackages()'s excludeIds param.
  const voidedPackageIdsRef = useRef(new Set())
  // Meat Request order edits in progress, keyed by requisition id — same
  // remount-survival reason as voidedPackageIdsRef above.
  const meatOrderDraftsRef = useRef({})
  // Drawer UI (tab, expanded line, "remaining only") per requisition — see useStickyState.
  const drawerUiRef = useRef({})
  // Requisitions already auto-started this session (first scan/tick on a
  // pending request) — stops a second scan from re-sending the status change.
  const autoStartedIdsRef = useRef(new Set())
  // Reason picked when marking an item "Not available" (requisition line key →
  // reason), used to pre-fill the shortage summary when the request is closed.
  const naReasonsRef = useRef({})
  const [updating, setUpdating] = useState({})
  const [filters, setFilters] = useState({ kind: 'all', department: 'all', status: 'all', urgency: 'all', date: 'all', fromDate: '', toDate: '' })
  const [customDates, setCustomDates] = useState({ fromDate: '', toDate: '' })
  const [openReq, setOpenReq] = useState(null)
  const requestPageRef = useRef(null)
  const resizeCleanupRef = useRef(null)
  const [drawerWidth, setDrawerWidth] = useState(() => {
    try { const value = Number(localStorage.getItem('requisition-sidebar-width')); return value >= 360 ? value : null } catch { return null }
  })
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const update = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', update)
    return () => { window.removeEventListener('resize', update); resizeCleanupRef.current?.() }
  }, [])
  const [view, setView] = useState('active')
  const [officeScope, setOfficeScope] = useState('incoming')
  const [selected, setSelected] = useState(() => new Set())
  const [bulkStatus, setBulkStatus] = useState('')
  const [confirm, setConfirm] = useState(null) // { message, onConfirm, danger? }
  const [orderForm, setOrderForm] = useState(null) // { type, req } — see SalesOrderForm

  // Deep link /requisitions?req=<id> (e.g. "Related Requisition" in Email
  // Vendor): switch to the view holding that request, open it in the drawer,
  // and drop the query param.
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    const wanted = new URLSearchParams(location.search).get('req')
    if (!wanted) return
    const target = reqs.find(r => String(r.id) === wanted)
    if (!target) return
    const nextView = target.status === 'fulfilled' ? 'fulfilled'
      : target.status === 'archived' ? 'archived'
      : ['trash', 'deleted'].includes(target.status) ? 'trash'
      : 'active'
    setView(nextView)
    if (dept.id === 'office') setOfficeScope(toDeptIds(target).includes('office') ? 'incoming' : target.from_dept === 'office' ? 'sent' : 'all')
    setFilters({ kind: 'all', department: 'all', status: 'all', urgency: 'all', date: 'all', fromDate: '', toDate: '' })
    setOpenReq(target)
    navigate(location.pathname, { replace: true })
  }, [location.search, reqs])
  const showConfirm = useCallback((message, onConfirm, danger = false) => {
    setConfirm({ message, onConfirm, danger })
  }, [])

  async function fulfill(req, note, fulfillmentData) {
    setUpdating(u => ({ ...u, [req.id]: true }))
    const res = await updateRequisition(token, req.id, {
      status: 'fulfilled',
      ...(note ? { fulfill_note: note } : {}),
      ...(fulfillmentData ? { fulfillment_data: fulfillmentData } : {}),
    })
    onRefresh()
    setUpdating(u => ({ ...u, [req.id]: false }))
    if (openReq?.id === req.id) setOpenReq(null)
    if (res?.ok) toast?.success(`REQ-${req.id} marked fulfilled`)
    else toast?.error(`Could not fulfill REQ-${req.id}`)
  }

  async function reopen(req) {
    setUpdating(u => ({ ...u, [req.id]: true }))
    const res = await updateRequisition(token, req.id, { status: 'progress' })
    onRefresh()
    setUpdating(u => ({ ...u, [req.id]: false }))
    if (res?.ok) toast?.success(`REQ-${req.id} reopened`)
    else toast?.error(`Could not reopen REQ-${req.id}`)
  }

  async function startProgress(req) {
    setUpdating(u => ({ ...u, [req.id]: true }))
    const res = await updateRequisition(token, req.id, { status: 'progress' })
    onRefresh()
    setUpdating(u => ({ ...u, [req.id]: false }))
    if (res?.ok) toast?.success(`REQ-${req.id} started`)
    else toast?.error(`Could not update REQ-${req.id}`)
  }

  function moveRequest(req, status, label) {
    showConfirm(`${label} REQ-${req.id}?`, async () => {
      setConfirm(null)
      setUpdating(u => ({ ...u, [req.id]: true }))
      const res = await updateRequisition(token, req.id, { status })
      onRefresh()
      setUpdating(u => ({ ...u, [req.id]: false }))
      if (openReq?.id === req.id) setOpenReq(null)
      if (res?.ok) toast?.success(`REQ-${req.id} ${MOVE_DONE_MSG[status] || 'updated'}`)
      else toast?.error(`Could not update REQ-${req.id}`)
    }, status === 'permanent_deleted')
  }

  function toggleSelected(id) {
    setSelected(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  function toggleVisibleSelection(items) {
    setSelected(prev => {
      const next = new Set(prev)
      const allVisibleSelected = items.length > 0 && items.every(req => next.has(req.id))
      items.forEach(req => allVisibleSelected ? next.delete(req.id) : next.add(req.id))
      return next
    })
  }

  function applyBulkStatus() {
    if (!bulkStatus || selected.size === 0) return
    const selectedReqs = availableReqs.filter(req => selected.has(req.id))
    showConfirm(`Update ${selectedReqs.length} selected request${selectedReqs.length === 1 ? '' : 's'}?`, async () => {
      setConfirm(null)
      setUpdating(u => ({ ...u, bulk: true }))
      const results = await Promise.all(selectedReqs.map(req => updateRequisition(token, req.id, { status: bulkStatus })))
      setSelected(new Set())
      setBulkStatus('')
      onRefresh()
      setUpdating(u => ({ ...u, bulk: false }))
      const okCount = results.filter(r => r?.ok).length
      if (okCount === selectedReqs.length) toast?.success(`${okCount} request${okCount === 1 ? '' : 's'} updated`)
      else toast?.error(`${okCount}/${selectedReqs.length} updated — some could not be saved`)
    })
  }

  function canAct(req) {
    // Meat Requests (Meat Dept → Office vendor orders) move through their own
    // Office status in MeatRequestOfficePanel, not Start Work / Mark Fulfilled.
    if (isMeatRequest(req)) return null
    const isTrueAdmin = legacyAdmin(dept, access) || access?.has('*')
    const canUpdateAny = access?.has('requisitions.updateStatus') || isTrueAdmin
    // Sender cannot fulfill their own request unless they are a true admin (manager/office/owner)
    const isSender = req.from_dept === dept.id && !isTrueAdmin
    // Item requests used to get a bare 'place' quick-fulfill shortcut here
    // (skipping straight to 'fulfilled' with zero package/price data — the
    // root cause of Accounting having nothing to show for some requests).
    // Every request kind now goes through Start Work -> the real checkoff/
    // price-entry UI, which already requires a package per item before
    // allowing completion.
    if (canUpdateAny && !isSender && req.status === 'pending') return 'start'
    if (canUpdateAny && !isSender && req.status === 'progress') return 'fulfill'
    if (canUpdateAny && !isSender && req.status === 'fulfilled') return 'reopen'
    if (canUpdateAny && !isSender && req.status === 'declined') return 'undecline'
    if (['meat', 'office'].includes(dept.id) && toDeptIds(req).includes(dept.id) && req.status === 'declined') return 'undecline'
    if (dept.id === 'meat' && toDeptIds(req).includes('meat') && req.status === 'pending') return 'start'
    if (dept.id === 'meat' && toDeptIds(req).includes('meat') && req.status === 'progress') return 'fulfill'
    // Reopen is intentionally NOT granted by Meat/Office department
    // membership alone — only requisitions.updateStatus or true admin, to
    // match the backend's authorizeRequisitionTransition().
    if (dept.id === 'office' && toDeptIds(req).includes('office') && req.status === 'pending') return 'fulfill'
    return null
  }

  const getDept = id => (config.departments || []).find(d => d.id === id)
  const deptReqIds = requisitionDeptIds(dept.id)
  const isAdminView = access?.has('requisitions.viewAll') || legacyAdmin(dept, access)
  const isOfficeView = dept.id === 'office'
  const effectiveOfficeScope = officeScope === 'all' && !isAdminView ? 'incoming' : officeScope

  function changeOfficeScope(scope) {
    setOfficeScope(scope)
    setSelected(new Set())
    setBulkStatus('')
    setOpenReq(null)
    setView('active')
    setFilters(f => ({ ...f, department: 'all' }))
  }
  // Department membership alone must not grant archive/trash — matching
  // canPermanentDelete below and the backend's authorizeRequisitionTransition(),
  // neither of which treats Office/Manager dept membership as admin.
  const canArchive = access?.has('requisitions.archive') || access?.has('*')
  const canTrash = access?.has('requisitions.trash') || access?.has('*')
  const canPermanentDelete = access?.has('requisitions.permanentDelete') || access?.has('*')
  const canManageTrash = canArchive || canTrash || canPermanentDelete

  // Requisition PDF in the same plain "Credit Request" style as the vendor
  // credit PDFs — see requisitionPdf.js. Everything is gathered here.
  async function downloadRequestPdf(req) {
    const kind = req.request_kind || 'item'
    const requestItems = getRequestItems(req)
    const pkgsByKey = initialPackages(req, voidedPackageIdsRef.current)
    const anyRecorded = Object.values(pkgsByKey).some(list => list.length > 0)
    let totalCharge = 0
    const items = requestItems.length > 0
      ? requestItems.map((item, index) => {
          if (item.removed) return null
          const pkgs = pkgsByKey[requisitionLineKey(item, index)] || []
          const unit = item.unit && item.unit !== 'each' ? ` ${item.unit}` : ''
          const notSent = isLineNotAvailable(pkgs)
          const real = pkgs.filter(pk => !pk.not_available)
          const weighed = getCatalogFulfillmentType(item) === 'weight'
          const sentAmount = real.reduce((sum, pk) => sum + (Number(weighed ? pk.weight : pk.quantity) || 0), 0)
          const linePrice = real.reduce((sum, pk) => sum + (Number(pk.price) || 0), 0)
          totalCharge += linePrice
          return {
            name: item.name,
            note: item.notes || '',
            code: item.item_code || item.sku || '',
            requested: `${formatQty(item.quantity)}${unit}`,
            sent: notSent ? 'Not sent' : real.length ? `${formatQty(sentAmount)}${unit}` : '—',
            total: notSent ? '—' : real.length ? `$${linePrice.toFixed(2)}` : '—',
            notSent,
          }
        }).filter(Boolean)
      : kind === 'service'
        ? null
        : [{ name: req.item_name || req.items || '—', note: req.notes || '', code: '', requested: [req.quantity, req.unit].filter(Boolean).join(' ') || '—', sent: '—', total: '—' }]
    const title = isMeatRequest(req) ? vendorRequestKind(req).label : (KIND_LABEL[kind] || 'Request')
    const statusLabel = isMeatRequest(req) && !['archived', 'trash', 'deleted'].includes(req.status) ? meatOfficeStatus(req).label : (BADGE_LABEL[req.status] || req.status)
    const done = req.status === 'fulfilled' || req.fulfilled_at || req.fulfill_note
    const { doc, filename } = await buildRequisitionPdf({
      config,
      number: `REQ-${req.id}`,
      title,
      status: statusLabel,
      priority: req.priority ? req.priority.charAt(0).toUpperCase() + req.priority.slice(1) : '',
      createdAt: req.created_at,
      from: getDept(req.from_dept)?.name || req.from_dept,
      to: toDeptIds(req).map(id => getDept(id)?.name || id).join(', '),
      requestedBy: req.requested_by_name || '',
      items,
      vendor: isMeatRequest(req) ? { name: vendorDisplayName(req.vendor_name), lines: meatOrderLines(req).map(line => ({ ...line, requestedUnit: meatUnitLabel(line.requestedUnit), orderUnit: meatUnitLabel(line.orderUnit) })) } : null,
      showFulfillment: anyRecorded,
      totalCharge: anyRecorded ? totalCharge : null,
      service: kind === 'service'
        ? { issue: req.issue_title || req.items, category: req.service_category, location: req.location, description: req.description || req.notes, photo: req.photo_name ? 'Attached in the portal' : '' }
        : null,
      fulfillment: done && !isMeatRequest(req) ? { fulfilledAt: req.fulfilled_at, minutes: Number(req.fulfill_minutes) || 0, note: req.fulfill_note } : null,
    })
    doc.save(filename)
  }

  // The order Office sends to the vendor (vendorOrderPdf.js): order quantities,
  // prices and vendor contact. Lines Office set to 0 are left out, as in the email.
  const canInvoiceOrders = canRecordOrderInvoice(dept, access)
  const canSeeSalesOrders = canProcessMeatRequests(dept, access) || canInvoiceOrders

  // The request's purchase order, or the button that makes one (Office only).
  function salesOrderBox(req) {
    if (!req.sales_order && isMeatRequest(req) && !orderWorkspace(config, req.from_dept)) return null
    return <SalesOrderBox req={req} config={config} canProcess={canProcessMeatRequests(dept, access, req)} canInvoice={canInvoiceOrders} token={token} toast={toast} onAction={type => {
      if (type !== 'remove') { setOrderForm({ type, req }); return }
      setConfirm({
        message: `Remove purchase order ${req.sales_order.number}? REQ-${req.id} stays open, and you can make a new purchase order for it.`,
        confirmLabel: 'Remove',
        onConfirm: async () => {
          const res = await removeSalesOrder(token, req.sales_order.id)
          if (res.ok) toast?.success(`${req.sales_order.number} removed`)
          else toast?.error(res.error)
          onRefresh()
        },
      })
    }} />
  }

  async function downloadVendorOrderPdf(req) {
    const lines = vendorEmailLines(req)
    if (!lines.length) { toast?.error('This order has no items to send'); return }
    // Contact details come from Inventory → Vendors; the PDF still works without them.
    const res = await fetchMeatVendorEmailData(token, req.id)
    const contact = res.ok ? res.data.vendor_contact : null
    const vendors = contact?.pos_vendor_id ? await fetchInventoryVendors(token) : null
    const phone = vendors?.vendors?.find(vendor => String(vendor.pos_vendor_id) === String(contact.pos_vendor_id))?.phone || ''
    try {
      const { doc, filename } = await buildVendorOrderPdf({
        config,
        number: req.sales_order?.number || `REQ-${req.id}`,
        orderDate: formatLongDate(new Date()),
        neededBy: formatLongDate(req.needed_by),
        reference: req.reference_number || '',
        vendor: { name: vendorDisplayName(req.vendor_name), contactName: contact?.contact_name || '', phone, email: contact?.emails?.join(', ') || '' },
        lines: lines.map(line => ({
          name: line.name,
          itemCode: line.itemCode,
          quantity: Number(line.orderQuantity),
          quantityText: quantityPhrase(line.orderQuantity, line.orderUnit),
          unitPrice: line.unitPrice === '' ? null : Number(line.unitPrice),
          notes: line.vendorNotes,
        })),
      })
      doc.save(filename)
    } catch (error) {
      toast?.error(`Could not create the vendor PDF. ${error?.message || ''}`)
    }
  }

  const availableReqs = useMemo(() => reqs.filter(req => req.status !== 'permanent_deleted'), [reqs])

  const filteredReqs = useMemo(() => {
    return availableReqs.filter(req => {
      if (isOfficeView && effectiveOfficeScope === 'incoming' && !toDeptIds(req).includes('office')) return false
      if (isOfficeView && effectiveOfficeScope === 'sent' && req.from_dept !== 'office') return false
      const kind = req.request_kind || 'item'
      const created = req.created_at ? new Date(req.created_at) : null
      const now = new Date()
      if (filters.kind !== 'all' && kind !== filters.kind) return false
      if (filters.department !== 'all' && req.from_dept !== filters.department && !toDeptIds(req).includes(filters.department)) return false
      if (filters.status !== 'all' && (filters.status === 'trash' ? !['trash', 'deleted'].includes(req.status) : req.status !== filters.status)) return false
      if (filters.urgency !== 'all' && req.priority !== filters.urgency) return false
      if (filters.date === 'today' && (!created || created.toDateString() !== now.toDateString())) return false
      if (filters.date === 'week' && (!created || now - created > 7 * 24 * 60 * 60 * 1000)) return false
      if (filters.date === 'custom') {
        if (!created) return false
        if (filters.fromDate) { const from = new Date(`${filters.fromDate}T00:00:00`); if (created < from) return false }
        if (filters.toDate) { const to = new Date(`${filters.toDate}T23:59:59`); if (created > to) return false }
      }
      return true
    })
  }, [availableReqs, filters, isOfficeView, effectiveOfficeScope])

  const mainReqs = isAdminView || isOfficeView ? filteredReqs : filteredReqs.filter(r => deptReqIds.some(id => toDeptIds(r).includes(id)))
  // sentReqs: reqs created by this dept going to another dept (include reqs where to_dept is also this dept for self-requests)
  const sentReqs = isAdminView ? [] : filteredReqs.filter(r => deptReqIds.includes(r.from_dept))
  const current = mainReqs.filter(r => !['fulfilled', 'declined', 'archived', 'trash', 'deleted'].includes(r.status))
  const declinedReqs = mainReqs.filter(r => r.status === 'declined')
  const pending = current.filter(r => r.status === 'pending')
  const active = current.filter(r => r.status === 'progress')
  const done = mainReqs.filter(r => r.status === 'fulfilled')
  const archived = mainReqs.filter(r => r.status === 'archived')
  const trash = mainReqs.filter(r => r.status === 'trash' || r.status === 'deleted')
  const sentCurrent = sentReqs.filter(r => !['fulfilled', 'declined', 'archived', 'trash', 'deleted'].includes(r.status))
  const sentDeclined = sentReqs.filter(r => r.status === 'declined')
  const sentDone = sentReqs.filter(r => r.status === 'fulfilled')
  // Finished vendor orders (Kelly's, Imperial Dade, …). They also stay in Fulfilled,
  // which mixes them with regular, rejected and cancelled requests.
  const finishedOrders = (isAdminView || isOfficeView ? mainReqs : [...new Set([...mainReqs, ...sentReqs])])
    .filter(r => r.status === 'fulfilled' && isMeatRequest(r) && r.office_status === 'completed')
  const visibleReqs = view === 'active' ? current : view === 'finished' ? finishedOrders : view === 'fulfilled' ? done : view === 'archived' ? archived : view === 'sent' ? sentReqs : trash

  function updateFilter(key, value) {
    setFilters(f => ({ ...f, [key]: value, ...(key === 'date' && value !== 'custom' ? { fromDate: '', toDate: '' } : {}) }))
    if (key === 'date' && value !== 'custom') setCustomDates({ fromDate: '', toDate: '' })
  }

  function searchCustomDates() {
    setFilters(f => ({ ...f, date: 'custom', fromDate: customDates.fromDate, toDate: customDates.toDate }))
  }

  function getRequestItems(req) {
    if (Array.isArray(req.request_items)) return req.request_items
    if (typeof req.request_items === 'string' && req.request_items.trim()) {
      try { const parsed = JSON.parse(req.request_items); return Array.isArray(parsed) ? parsed : [] } catch { return [] }
    }
    return []
  }

  function DTag({ id }) {
    const d = getDept(id)
    if (!d) return null
    return <span className="dept-tag" style={{ background: d.color + '20', color: d.color, border: `1px solid ${d.color}40` }}><span style={{ width: 7, height: 7, borderRadius: '50%', background: d.color, display: 'inline-block' }} />{d.name}</span>
  }

  // Renders one or more department tags (Service Requests can have multiple
  // "Send To" departments). `max` truncates with a "+N" overflow chip — omit
  // it to always show the full list (used in the detail drawer).
  function DTagList({ ids, max }) {
    const list = (ids || []).filter(Boolean)
    if (!list.length) return null
    const shown = max ? list.slice(0, max) : list
    const extra = max ? list.length - shown.length : 0
    return (
      <span className="dept-tag-list">
        {shown.map(id => <DTag key={id} id={id} />)}
        {extra > 0 && <span className="dept-tag dept-tag-more">+{extra}</span>}
      </span>
    )
  }

  // Meat Requests show their Office status; archived/trash still show that.
  function StatusBadge({ req }) {
    if (isMeatRequest(req) && !['archived', 'trash', 'deleted'].includes(req.status)) {
      const s = meatOfficeStatus(req)
      return <span className={`badge ${s.badge} vendor-status-badge vendor-status-${s.value}`}>{s.label}</span>
    }
    return <span className={`badge ${BADGE[req.status]}`}>{BADGE_LABEL[req.status] || req.status}</span>
  }

  function TypeTag({ req }) {
    const kind = req.request_kind || 'item'
    if (isMeatRequest(req)) {
      const k = vendorRequestKind(req)
      return <span className={`type-tag ${req.source_type === 'meat_catalog' ? 'meat-request-type-tag' : 'vendor-request-type-tag'}`}>{k.icon} {k.label}{req.vendor_name ? ` · ${vendorDisplayName(req.vendor_name)}` : ''}</span>
    }
    const s = TYPE_STYLE[req.type] || TYPE_STYLE.supplies
    return (
      <span className="type-tag" style={{ background: s.bg, color: s.color, border: `1px solid ${s.border}` }}>
        {KIND_ICON[kind]} {KIND_LABEL[kind] || KIND_LABEL.item} · {TYPE_LABEL[req.type] || req.type}
      </span>
    )
  }

  // Requisition → Accounting back-reference. Uses the entry already saved by
  // Accounting (req.accounting, batched onto GET /requisitions server-side) —
  // never recalculates anything here. Clicking navigates to Accounting and
  // opens that exact entry, so Office never has to search for it manually.
  function AccountingRef({ req, compact }) {
    const acct = req.accounting
    if (!acct) return null
    const label = ACCT_LABEL[acct.accounting_status] || acct.accounting_status
    return (
      <button
        type="button"
        className="acct-ref-link"
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, background: 'none', border: 'none',
          padding: 0, cursor: onOpenAccounting ? 'pointer' : 'default', font: 'inherit', color: 'var(--accent)',
          textDecoration: onOpenAccounting ? 'underline' : 'none', fontSize: compact ? 12 : 13,
        }}
        onClick={() => onOpenAccounting && onOpenAccounting(acct.id)}
        disabled={!onOpenAccounting}
      >
        Accounting: {acct.accounting_number}
        <span className={`badge ${ACCT_BADGE[acct.accounting_status] || 'badge-done'}`} style={{ fontSize: 11, padding: '2px 8px' }}>{label}</span>
        {acct.adjustment_count > 0 && <span style={{ opacity: 0.7 }}>· {acct.adjustment_count} Adjustment{acct.adjustment_count === 1 ? '' : 's'}</span>}
      </button>
    )
  }

  // Item Request attachments (requisition_attachments — separate from the
  // single Service Request photo_name column). Every view/download goes
  // through the authenticated route via viewRequisitionAttachment(), which
  // fetches with the auth header and hands back a local blob URL — never a
  // plain <a href>/<img src> to the API, which the browser would request
  // with no Authorization header at all.
  function AttachmentsSection({ req }) {
    const [attachments, setAttachments] = useState(null)
    const [busyId, setBusyId] = useState(null)
    const canRemove = access?.has('requisitions.updateStatus') || access?.has('*') || legacyAdmin(dept, access)
    // Mirrors the server rule on POST /requisitions/:id/attachments (photos only, 5 MB).
    const canUpload = access?.has('requisitions.create') || access?.has('*')
    const [uploading, setUploading] = useState(0)
    const [uploadError, setUploadError] = useState('')
    const fileInputRef = useRef(null)

    async function handleFiles(fileList) {
      const files = Array.from(fileList || [])
      if (fileInputRef.current) fileInputRef.current.value = ''
      if (!files.length) return
      setUploadError('')
      const errors = []
      for (const original of files) {
        const ext = String(original.name || '').split('.').pop().toLowerCase()
        const isImage = (original.type || '').startsWith('image/')
        if (!isImage && !ATTACH_DOC_EXTS.includes(ext)) { errors.push(`${original.name}: only photos, PDF, Word, Excel, CSV or TXT files can be attached`); continue }
        setUploading(n => n + 1)
        // Photos and PDFs go through the shared prep (photo compression, PDF 5 MB check);
        // other documents can't be shrunk in the browser, so only the size is checked.
        const prepared = isImage || ext === 'pdf'
          ? await prepareDocumentFile(original)
          : original.size > ATTACH_MAX_BYTES
            ? { ok: false, error: `file is ${(original.size / 1024 / 1024).toFixed(1)} MB — the maximum is 5 MB` }
            : { ok: true, file: original }
        const res = prepared.ok ? await uploadRequisitionAttachment(token, req.id, prepared.file) : { ok: false, error: prepared.error }
        setUploading(n => n - 1)
        if (res.ok && res.attachment) setAttachments(prev => [...(prev || []), res.attachment])
        else errors.push(`${original.name}: ${res.error || 'upload failed'}`)
      }
      if (errors.length) setUploadError(errors.join(' · '))
      else toast?.success?.(files.length === 1 ? 'File attached' : `${files.length} files attached`)
    }

    const header = (
      <div className="req-attachments-head">
        <span className="req-attachments-count">{attachments?.length ? `${attachments.length} file${attachments.length === 1 ? '' : 's'}` : ''}</span>
        {canUpload && (
          <>
            <input ref={fileInputRef} type="file" accept={ATTACH_ACCEPT} multiple hidden onChange={e => handleFiles(e.target.files)} />
            <button type="button" className="btn btn-secondary req-attach-btn" onClick={() => fileInputRef.current?.click()} disabled={uploading > 0}>
              {uploading > 0 ? 'Uploading…' : '+ Add file'}
            </button>
          </>
        )}
      </div>
    )
    const uploadNote = (
      <>
        {uploadError && <div className="req-attach-error">{uploadError}</div>}
        {canUpload && <div className="req-attach-hint">Photos, PDF, Word, Excel, CSV or TXT — max 5 MB each. Large photos are compressed automatically.</div>}
      </>
    )

    useEffect(() => {
      let active = true
      fetchRequisitionAttachments(token, req.id).then(res => {
        if (active && res.ok) setAttachments(res.attachments)
      })
      return () => { active = false }
    }, [req.id])

    async function handleView(att) {
      setBusyId(att.id)
      const res = await viewRequisitionAttachment(token, req.id, att.id)
      setBusyId(null)
      if (!res.ok) { toast?.error?.(res.error || 'Could not open attachment'); return }
      const name = String(att.file_name || '')
      const previewable = String(att.mime_type || '').startsWith('image/') || att.mime_type === 'application/pdf' || /\.(pdf|jpe?g|png|webp|gif)$/i.test(name)
      if (previewable) { window.open(res.url, '_blank', 'noopener'); return }
      const link = document.createElement('a')
      link.href = res.url
      link.download = name || 'attachment'
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(res.url), 10000)
    }

    async function handleRemove(att) {
      setBusyId(att.id)
      const res = await deleteRequisitionAttachment(token, req.id, att.id)
      setBusyId(null)
      if (!res.ok) { toast?.error?.(res.error || 'Could not remove attachment'); return }
      setAttachments(prev => prev.filter(a => a.id !== att.id))
    }

    if (attachments === null) return null // still loading — avoid an empty-state flash
    if (attachments.length === 0) return (
      <div className="request-detail-block req-attachments">
        {header}
        <div className="req-attachments-empty">No attachments yet</div>
        {uploadNote}
      </div>
    )
    return (
      <div className="request-detail-block req-attachments">
        {header}
        {uploadNote}
        <div className="req-attachments-list">
          {attachments.map(att => (
            <div key={att.id} className="req-attachment-row">
              <button
                type="button" className="req-attachment-link" onClick={() => handleView(att)} disabled={busyId === att.id}
              >
                {attachmentIcon(att)} {att.file_name}
              </button>
              <span className="req-attachment-meta">{(att.file_size / 1024).toFixed(0)} KB{att.uploaded_by_name ? ` · ${att.uploaded_by_name}` : ''}</span>
              {canRemove && (
                <button type="button" className="req-attachment-remove" onClick={() => handleRemove(att)} disabled={busyId === att.id}>✕ Remove</button>
              )}
            </div>
          ))}
        </div>
      </div>
    )
  }

  // Shared fulfillment UI — used inside the Drawer
  function FulfillmentBody({ req, reloadPackages = false, tab = 'items', commentsSlot = null }) {
    const action = canAct(req)
    const kind = req.request_kind || 'item'
    const requestItems = getRequestItems(req)
    const [fulfillNote, setFulfillNote] = useState('')
    const [packages, setPackages] = useState(() => initialPackages(req, voidedPackageIdsRef.current))
    const [savingKeys, setSavingKeys] = useState(() => new Set())
    const [voidingPackageIds, setVoidingPackageIds] = useState(() => new Set())
    const [partialWarning, setPartialWarning] = useState(null)
    const [partialFinishOpen, setPartialFinishOpen] = useState(false)
    const [partialFinishMode, setPartialFinishMode] = useState('keep_open')
    const [partialFinishReason, setPartialFinishReason] = useState('')
    const [partialFinishBusy, setPartialFinishBusy] = useState(false)

    async function finishPartially() {
      if (partialFinishBusy || savingKeys.size > 0) return
      setPartialFinishBusy(true)
      try {
        const result = await updateRequisition(token, req.id, {
          status: partialFinishMode === 'close' ? 'fulfilled' : 'progress',
          partial_finish: partialFinishMode,
          partial_reason: partialFinishReason.trim(),
        })
        if (!result.ok) { toast?.error?.(result.error || 'Could not finish partially'); return }
        setPartialFinishOpen(false)
        onRefresh()
        toast?.success?.(partialFinishMode === 'close' ? 'Partially fulfilled — remaining items closed' : 'Partial fulfillment saved — remaining items open')
        if (partialFinishMode === 'close') setOpenReq(null)
      } catch { toast?.error?.('Could not finish partially. Please try again.') }
      finally { setPartialFinishBusy(false) }
    }
    const [scanToast, setScanToast] = useState(null)
    const [showScanner, setShowScanner] = useState(false)
    const [pricePopup, setPricePopup] = useState(null)
    const [pendingScanConfirm, setPendingScanConfirm] = useState(null)
    const scannerRef = useRef(null)
    const recentScanRef = useRef({ code: '', at: 0 })
    const handleBarcodeScanRef = useRef(null)
    const [expandedKey, setExpandedKey] = useStickyState(drawerUiRef.current, `${req.id}:open`, null)
    const [remainingOnly, setRemainingOnly] = useStickyState(drawerUiRef.current, `${req.id}:remaining`, false)
    // Per-line "Qty sent" drafts and the open "Not available" reason picker.
    const [qtyDrafts, setQtyDrafts] = useState({})
    const [naDraft, setNaDraft] = useState(null) // { key, reason, note }
    const [actionsOpenKey, setActionsOpenKey] = useState(null)
    const [commentItemKey, setCommentItemKey] = useState(null)
    const [itemComments, setItemComments] = useState([])
    const loadItemComments = () => fetch(API_BASE + '/requisitions/' + req.id + '/comments', { headers: { Authorization: 'Bearer ' + token } })
      .then(r => r.ok ? r.json() : []).then(data => setItemComments(Array.isArray(data) ? data : [])).catch(() => {})
    useEffect(() => { loadItemComments() }, [req.id])
    const [moreOpen, setMoreOpen] = useState(false)
    const [declineOpen, setDeclineOpen] = useState(false)
    const [declineReason, setDeclineReason] = useState('')
    const [declineBusy, setDeclineBusy] = useState(false)
    const canDecline = (action === 'start' || action === 'fulfill') && !isMeatRequest(req)

    async function submitDecline() {
      const reason = declineReason.trim()
      if (!reason) return
      setDeclineBusy(true)
      const res = await updateRequisition(token, req.id, { status: 'declined', decline_reason: reason })
      setDeclineBusy(false)
      if (!res.ok) { toast?.error?.(res.error || `Could not decline REQ-${req.id}`); return }
      toast?.success?.(`REQ-${req.id} declined — the requester can see your reason`)
      setDeclineOpen(false); setDeclineReason('')
      onRefresh()
    }

    async function undoDecline() {
      const res = await updateRequisition(token, req.id, { status: 'pending' })
      if (!res.ok) { toast?.error?.(res.error || `Could not restore REQ-${req.id}`); return }
      toast?.success?.(`REQ-${req.id} is pending again`)
      onRefresh()
    }
    // ── Change the item list (add an item phoned in / take one off) ──
    const activeCount = requestItems.filter(item => !item.removed).length
    const canEditItems = (action === 'start' || action === 'fulfill') && kind === 'item' && !isMeatRequest(req) && ['pending', 'progress'].includes(req.status) && requestItems.length > 0
    const [removeDraft, setRemoveDraft] = useStickyState(drawerUiRef.current, `${req.id}:remove`, null) // { key, reason, note }
    const [addDraft, setAddDraft] = useStickyState(drawerUiRef.current, `${req.id}:add`, null) // { search, pick, name, qty, unit, note }
    const [itemBusy, setItemBusy] = useState(false)

    async function submitRemoveItem() {
      const reason = removeDraft.reason === 'Other' ? removeDraft.note.trim() : removeDraft.reason
      if (!reason) return
      setItemBusy(true)
      const res = await setRequisitionItemRemoved(token, req.id, removeDraft.key, true, reason)
      setItemBusy(false)
      if (!res.ok) { toast?.error?.(res.error || 'Could not remove the item'); return }
      toast?.success?.('Item removed — noted in Comments')
      setRemoveDraft(null); setExpandedKey(null)
      onRefresh()
    }

    async function putBackItem(key) {
      setItemBusy(true)
      const res = await setRequisitionItemRemoved(token, req.id, key, false)
      setItemBusy(false)
      if (!res.ok) { toast?.error?.(res.error || 'Could not put the item back'); return }
      toast?.success?.('Item put back on the request')
      onRefresh()
    }

    async function submitAddItem() {
      const d = addDraft
      const qty = parseFloat(d.qty)
      const pick = d.pick
      const name = pick ? pick.name : d.name.trim()
      if (!name || !(qty > 0)) return
      const item = pick
        ? (() => {
            const unitPrice = getCatalogUnitPrice(pick)
            const type = getCatalogFulfillmentType(pick)
            return {
              source_type: 'catalog', catalog_item_id: pick.id, name: pick.name, category: pick.category,
              sku: pick.sku || '', item_code: pick.sku || '', barcode: pick.barcode || '',
              unit: getCatalogUnit(pick), unit_price: unitPrice, fulfillment_type: type,
              price: pick.price ?? unitPrice ?? '', price_per_lb: pick.pricePerLb ?? pick.price_per_lb ?? (type === 'weight' ? unitPrice : ''),
              quantity: String(qty),
            }
          })()
        : { source_type: 'special_request', name, unit: d.unit || 'each', fulfillment_type: d.unit === 'lb' ? 'weight' : 'quantity', quantity: String(qty) }
      setItemBusy(true)
      const res = await addRequisitionItem(token, req.id, item, d.note.trim())
      setItemBusy(false)
      if (!res.ok) { toast?.error?.(res.error || 'Could not add the item'); return }
      toast?.success?.(`${name} added to REQ-${req.id}`)
      setAddDraft(null)
      onRefresh()
    }

    // Same catalog the requesting department sees on New Request.
    const addCatalog = useMemo(() => normalizeCatalog(config.itemCatalog || []).filter(ci => !(ci.visibleToDepts?.length) || ci.visibleToDepts.includes(req.from_dept)), [req.from_dept])
    const addResults = useMemo(() => {
      const q = (addDraft?.search || '').trim().toLowerCase()
      if (!q || addDraft?.pick) return []
      return addCatalog.filter(ci => `${ci.name} ${ci.category || ''} ${ci.sku || ''}`.toLowerCase().includes(q)).slice(0, 8)
    }, [addCatalog, addDraft?.search, addDraft?.pick])

    const [qtyEditKeys, setQtyEditKeys] = useState(() => new Set())
    function setQtyEdit(key, on) {
      setQtyEditKeys(prev => { const next = new Set(prev); on ? next.add(key) : next.delete(key); return next })
      if (!on) setQtyDrafts(d => { const n = { ...d }; delete n[key]; return n })
    }

    // Pending requests can be worked straight away: the first saved scan/tick
    // starts the request (autoStartIfPending) instead of opening the drawer or
    // requiring Start Work first. Start Work stays as an explicit "claim".
    const canCheckOff = (action === 'fulfill' || action === 'start') && requestItems.length > 0

    async function autoStartIfPending() {
      if (action !== 'start' || req.status !== 'pending' || autoStartedIdsRef.current.has(req.id)) return
      autoStartedIdsRef.current.add(req.id)
      const res = await updateRequisition(token, req.id, { status: 'progress' })
      if (res?.ok) {
        toast?.success(`REQ-${req.id} started — you're working on this`)
        onRefresh()
      } else {
        autoStartedIdsRef.current.delete(req.id)
      }
    }
    // Manual price entry ("+ Enter total price" for weighed items, "Enter price
    // & mark received" for fixed items with no catalog default) bypasses the
    // scale/barcode price capture. Department membership alone is NOT enough
    // (owner's rule): only the owner ('*') or a role granted
    // "requisitions.manualPrice" in Settings → Roles. The backend re-checks
    // this itself; this only controls what's shown here.
    const isPriceAuthority = access?.has('*') || access?.has('requisitions.manualPrice')

    function isWeightBased(item) { return getCatalogFulfillmentType(item) === 'weight' }
    function getPkgs(key) { return packages[key] || [] }
    function getTotal(key) { return getPkgs(key).reduce((s, p) => s + (Number(p.weight) || 0), 0) }
    function getQuantityTotal(key) { return getPkgs(key).reduce((s, p) => s + (Number(p.quantity) || 0), 0) }
    function isLineFulfilled(item, index) {
      return isRequestLineFulfilled(item, getPkgs(requisitionLineKey(item, index)))
    }

    useEffect(() => {
      setPackages(initialPackages(req, voidedPackageIdsRef.current))
    }, [req.id, req.fulfillment_packages, req.fulfillment_data])

    useEffect(() => {
      if (!reloadPackages) return undefined
      let active = true
      fetchRequisitionFulfillmentPackages(token, req.id).then(result => {
        if (!active || !result.ok) return
        const rows = result.data.filter(row => !voidedPackageIdsRef.current.has(row.id))
        if (rows.length > 0) setPackages(groupSavedPackages(rows))
        else if (req.fulfillment_packages_persisted || !req.fulfillment_data?.packages) setPackages({})
      })
      return () => { active = false }
    }, [reloadPackages, req.id])

    // Catalog items with a code and POS price can be fulfilled by scanning.
    // Scale items carry a $/lb rate; fixed items carry a per-unit price.
    const fulfillmentMatches = requestItems.reduce((acc, item, index) => {
      if (item.removed || item.source_type !== 'catalog' || !item.catalog_item_id) return acc
      const catalogItem = (config.itemCatalog || []).find(ci => ci.id === item.catalog_item_id)
      const itemCode = String(item.sku || catalogItem?.sku || '').trim()
      const barcode = String(item.barcode || catalogItem?.barcode || '').trim()
      // The POS scale flag/unit is authoritative. Some 5-digit PLUs are
      // fixed-price products and must not be treated as weight automatically.
      const weightBased = isWeightBased(item)
      // Prefer the immutable requisition-line snapshot. Current catalog data
      // is only a fallback for older open requests that predate unit_price.
      const snapshotPrice = getCatalogUnitPrice(item)
      const catalogPrice = getCatalogUnitPrice(catalogItem)
      const unitPrice = Number.isFinite(snapshotPrice) ? snapshotPrice : catalogPrice
      if (!(unitPrice > 0)) return acc
      // A saved 02/04 scale-label template also contributes its 5-digit PLU,
      // so a newly printed label still matches when its price digits change.
      const scanCodes = getBarcodeAliases(itemCode, barcode)
      acc.push({ key: requisitionLineKey(item, index), index, name: item.name, sku: scanCodes[0] || '', scanCodes, itemCode, barcode, unitPrice, weightBased, requestItem: item })
      return acc
    }, [])

    async function saveFulfillmentPackage({ key, index, item, amount, price, barcode = '', source = 'scan', optionalWeight = null, reason = '', notAvailable = false }) {
      const scanEventId = newScanEventId(req.id, key)
      const payload = {
        scan_event_id: scanEventId,
        requisition_item_id: key,
        requisition_item_index: index,
        barcode_scanned: barcode,
        weight_or_quantity: amount,
        fulfillment_type: isWeightBased(item) ? 'weight' : 'quantity',
        unit: item.unit || 'each',
        price,
        source,
        ...(optionalWeight != null && !Number.isNaN(optionalWeight) ? { optional_weight: optionalWeight } : {}),
        ...(reason ? { reason } : {}),
        ...(notAvailable ? { not_available: true } : {}),
      }
      setSavingKeys(prev => new Set(prev).add(key))
      setScanToast({ type: 'saving', message: 'Saving scan...' })

      let result = await createRequisitionFulfillmentPackage(token, req.id, payload)
      if (!result.ok) {
        setScanToast({ type: 'mismatch', message: '⚠ Scan not saved — retrying...' })
        // The retry deliberately reuses scan_event_id. If the first request
        // committed but its response was lost, the API returns Already saved.
        result = await createRequisitionFulfillmentPackage(token, req.id, payload)
      }
      setSavingKeys(prev => { const next = new Set(prev); next.delete(key); return next })
      if (!result.ok || !result.data?.package) {
        setScanToast({ type: 'mismatch', message: `⚠ Scan not saved — ${result.error || 'please retry'}` })
        return null
      }

      const saved = savedPackageToUi(result.data.package)
      autoStartIfPending()
      setPackages(prev => {
        const current = prev[key] || []
        if (current.some(pkg => String(pkg.id) === String(saved.id) || pkg.scan_event_id === saved.scan_event_id)) return prev
        return { ...prev, [key]: [...current, saved] }
      })
      setScanToast({ type: 'match', message: result.data.already_saved ? '✓ Already saved' : '✓ Saved' })
      setTimeout(() => setScanToast(null), 3000)
      return saved
    }

    async function markReceived(key, match, qtyOverride) {
      const qty = qtyOverride > 0 ? qtyOverride : (parseFloat(match.requestItem?.quantity) || 1)
      const totalPrice = +(match.unitPrice * qty).toFixed(2)
      return saveFulfillmentPackage({ key, index: match.index, item: match.requestItem, amount: qty, price: totalPrice, source: 'manual' })
    }

    // Backend-authoritative scan resolution (staff-api/index.php:
    // resolveRequisitionScanBarcode). The frontend no longer parses/matches
    // barcodes or decides weight-vs-quantity itself — it only sends the raw
    // scan and renders whatever the backend resolves, including asking the
    // employee to confirm classification when the backend can't conclude it.
    async function callResolveScan(eventId, rawCode, staffDecision, confirmDuplicate) {
      const payload = {
        scan_event_id: eventId,
        raw_barcode: rawCode,
        ...(staffDecision ? { staff_decision: staffDecision } : {}),
        ...(confirmDuplicate ? { confirm_duplicate: true } : {}),
      }
      let result = await resolveRequisitionScan(token, req.id, payload)
      if (!result.ok && !result.data?.confirmation_required && !result.data?.duplicate_warning_required && !result.data?.error_code) {
        setScanToast({ type: 'mismatch', message: '⚠ Scan not resolved — retrying...' })
        // The retry deliberately reuses scan_event_id. If the first request
        // committed but its response was lost, the API returns Already saved.
        result = await resolveRequisitionScan(token, req.id, payload)
      }
      return result
    }

    function applyScanResult(result, eventId, code, staffDecision) {
      const data = result.data || {}

      if (data.confirmation_required) {
        setPendingScanConfirm({ eventId, code, conflictReason: data.conflict_reason, itemName: data.requisition_item?.name || '' })
        return
      }
      if (data.cancelled) {
        setScanToast({ type: 'mismatch', message: 'Scan cancelled.' })
        setTimeout(() => setScanToast(null), 2000)
        return
      }
      // Physical duplicate-sticker protection: outside the accidental-double
      // -scan window, the backend asks for an explicit yes/no before adding
      // another package with the same barcode (two trays can legitimately
      // share the same PLU/weight/price, so this must never hard-block).
      // Reuses the same global ConfirmModal already used elsewhere in this
      // file (void/archive/etc.) rather than a separate confirmation system.
      if (data.duplicate_warning_required) {
        const ctx = data.duplicate_context || {}
        const amountLabel = ctx.existing_label_amount != null ? `$${Number(ctx.existing_label_amount).toFixed(2)}` : 'no recorded amount'
        const message = `${ctx.product_name || 'This item'} was already scanned on this requisition — ${ctx.existing_weight_or_quantity || ''} ${ctx.existing_unit || ''} (${amountLabel}), scanned by ${ctx.existing_scanned_by_name || 'someone'} at ${ctx.existing_package_time || 'an earlier time'}. Add another package anyway?`
        showConfirm(message, async () => {
          setScanToast({ type: 'saving', message: 'Saving scan...' })
          const retryResult = await callResolveScan(eventId, code, staffDecision, true)
          applyScanResult(retryResult, eventId, code, staffDecision)
        })
        return
      }
      if (data.duplicate_recent) {
        // Accidental rapid re-scan of the same sticker — nothing new was saved.
        setScanToast({ type: 'mismatch', message: data.message || 'This barcode was just scanned. No duplicate package was added.' })
        setTimeout(() => setScanToast(null), 3000)
        return
      }
      if (!result.ok || data.error_code || (!data.saved_package && !data.already_saved)) {
        setScanToast({ type: 'mismatch', message: `⚠ ${data.message || result.error || 'Scan could not be processed'}` })
        setTimeout(() => setScanToast(null), 3000)
        return
      }

      const pkgRow = data.saved_package || data.package
      const key = data.requisition_item?.requisition_item_id
      if (pkgRow && key) {
        const saved = savedPackageToUi(pkgRow)
        setPackages(prev => {
          const current = prev[key] || []
          if (current.some(pkg => String(pkg.id) === String(saved.id) || pkg.scan_event_id === saved.scan_event_id)) return prev
          return { ...prev, [key]: [...current, saved] }
        })
        autoStartIfPending()
      }
      if (key) {
        setExpandedKey(key)
        setTimeout(() => document.getElementById(`req-line-${req.id}-${key}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60)
      }
      const itemName = data.requisition_item?.name || 'Item'
      const amountText = data.weight_based
        ? `${(data.calculated_weight ?? 0).toFixed?.(3) ?? data.calculated_weight} lb`
        : `${data.fixed_quantity ?? 1}`
      const priceText = pkgRow?.price != null ? ` — $${Number(pkgRow.price).toFixed(2)}` : ''
      setScanToast({ type: 'match', message: data.already_saved ? '✓ Already saved' : `✓ Saved — ${itemName} — ${amountText}${priceText}` })
      setTimeout(() => setScanToast(null), 3000)
    }

    async function handleBarcodeScan(rawCode) {
      const code = String(rawCode || '').trim()
      const now = Date.now()
      if (recentScanRef.current.code === code && now - recentScanRef.current.at < 1500) return
      recentScanRef.current = { code, at: now }
      if (!code) return

      const eventId = newScanEventId(req.id, code)
      setScanToast({ type: 'saving', message: 'Resolving scan...' })
      const result = await callResolveScan(eventId, code, null, false)
      applyScanResult(result, eventId, code, null)
    }
    handleBarcodeScanRef.current = handleBarcodeScan

    async function handlePricingModeDecision(mode) {
      if (!pendingScanConfirm) return
      const { eventId, code } = pendingScanConfirm
      setPendingScanConfirm(null)
      setScanToast({ type: 'saving', message: 'Saving scan...' })
      const result = await callResolveScan(eventId, code, mode, false)
      applyScanResult(result, eventId, code, mode)
    }

    async function handlePricingModeCancel() {
      if (!pendingScanConfirm) { setPendingScanConfirm(null); return }
      const { eventId, code } = pendingScanConfirm
      setPendingScanConfirm(null)
      await callResolveScan(eventId, code, 'cancel', false)
      setScanToast({ type: 'mismatch', message: 'Scan cancelled.' })
      setTimeout(() => setScanToast(null), 2000)
    }


    useEffect(() => {
      // The backend resolver (not this component) decides whether a given
      // scan actually matches an item — the scanner just needs to be active
      // whenever there's anything on this requisition left to fulfill.
      if (requestItems.length === 0 || !canCheckOff || showScanner) return
      scannerRef.current?.focus()
    }, [requestItems.length, canCheckOff, showScanner])

    useHardwareScanBuffer({
      enabled: requestItems.length > 0 && canCheckOff && !showScanner,
      focusRef: scannerRef,
      onScan: code => handleBarcodeScanRef.current(code),
    })

    function removePackage(key, i) {
      const pkg = (packages[key] || [])[i]
      if (!pkg?.id) {
        setScanToast({ type: 'mismatch', message: 'This is a legacy fulfillment entry and cannot be removed from this screen.' })
        return
      }
      // Guards against a double-click firing a second void request for the
      // same package before the first one's response lands.
      if (voidingPackageIds.has(pkg.id)) return
      showConfirm('Remove this saved package? This will keep an audit record and recalculate fulfillment.', async () => {
        setConfirm(null)
        setVoidingPackageIds(prev => new Set(prev).add(pkg.id))
        setSavingKeys(prev => new Set(prev).add(key))
        const result = await voidRequisitionFulfillmentPackage(token, req.id, pkg.id, 'Removed from requisition fulfillment screen')
        setSavingKeys(prev => { const next = new Set(prev); next.delete(key); return next })
        setVoidingPackageIds(prev => { const next = new Set(prev); next.delete(pkg.id); return next })
        if (!result.ok) {
          setScanToast({ type: 'mismatch', message: `⚠ Package not removed — ${result.error || 'please retry'}` })
          return
        }
        // Remember this id for the lifetime of the tab so a background
        // requisitions poll whose response predates this void (in flight
        // when the void committed) can never redraw it as still active —
        // in either this view or a sibling Compact/Detailed instance.
        voidedPackageIdsRef.current.add(pkg.id)
        setPackages(prev => {
          const nextArr = (prev[key] || []).filter(entry => String(entry.id) !== String(pkg.id))
          const next = { ...prev }
          if (nextArr.length) next[key] = nextArr; else delete next[key]
          return next
        })
        setScanToast({ type: 'match', message: '✓ Package removed and audit record saved' })
        // Patches the shared requisitions list directly (rather than relying
        // on the 5-minute background poll) so the OTHER view — Detailed card
        // vs Compact drawer, whichever this wasn't clicked from — reflects
        // the void immediately too, instead of only on its next remount/poll.
        onPackageVoided?.(req.id, pkg.id)
      }, true)
    }

    function markNotAvailable(key, index, item, reason) {
      return saveFulfillmentPackage({ key, index, item, amount: 0, price: 0, source: 'manual', reason, notAvailable: true })
    }

    function isLineUnavailable(item, index) {
      return isLineNotAvailable(getPkgs(requisitionLineKey(item, index)))
    }

    function toggleItem(key) {
      const match = fulfillmentMatches.find(c => c.key === key)
      if (match && getPkgs(key).length === 0) markReceived(key, match)
    }

    const allChecked = requestItems.length === 0 || requestItems.every((item, index) => {
      if (item.removed) return true
      return isLineFulfilled(item, index) && !isLineUnavailable(item, index)
    })
    // The server only lets a request close once every item has something
    // recorded — a received package or a "Not available" mark.
    const allRecorded = requestItems.length === 0 || requestItems.every((item, index) => item.removed || getPkgs(requisitionLineKey(item, index)).length > 0)

    function buildFulfillmentData() {
      const totalCharge = Object.values(packages)
        .flat()
        .reduce((sum, entry) => sum + (Number(entry.price) || 0), 0)
      return {
        checked_items: requestItems.map((item, index) => isLineFulfilled(item, index) ? requisitionLineKey(item, index) : null).filter(Boolean),
        packages,
        total_charge: +totalCharge.toFixed(2),
        charged_department: req.from_dept || '',
        fulfilled_by: dept?.id || '',
        fulfilled_at_local: new Date().toISOString(),
      }
    }

    function handleFulfill() {
      const unfulfilled = []
      requestItems.forEach((item, index) => {
        if (item.removed) return
        const key = requisitionLineKey(item, index)
        const requested = parseFloat(item.quantity) || 0
        if (isLineUnavailable(item, index)) {
          unfulfilled.push({ item, key, total: 0, requested, unavailable: true })
          return
        }
        if (isLineFulfilled(item, index)) return
        const total = isWeightBased(item) ? getTotal(key) : getQuantityTotal(key)
        unfulfilled.push({ item, key, total, requested })
      })
      if (unfulfilled.length > 0) {
        setPartialWarning({
          items: unfulfilled,
          reasons: Object.fromEntries(unfulfilled.map(u => [u.key, { reason: u.unavailable ? (naReasonsRef.current[u.key] || 'Not Available') : '', note: '' }])),
        })
        return
      }
      fulfill(req, fulfillNote.trim() || undefined, buildFulfillmentData())
    }

    function updateReason(key, field, value) {
      setPartialWarning(w => ({ ...w, reasons: { ...w.reasons, [key]: { ...w.reasons[key], [field]: value } } }))
    }

    function confirmPartial() {
      const reasonNotes = partialWarning.items.map(u => {
        const r = partialWarning.reasons[u.key]
        const sent = u.unavailable ? 'not sent' : `${formatQty(u.total)} of ${u.requested} ${u.item.unit} sent`
        return `${u.item.name}: ${r.reason || 'Partial'} (${sent})${r.note ? ` — ${r.note}` : ''}`
      }).join(' | ')
      const combined = [fulfillNote.trim(), reasonNotes].filter(Boolean).join(' | ')
      fulfill(req, combined || undefined, buildFulfillmentData())
    }

    const doneCount = requestItems.filter((item, index) => !item.removed && isLineFulfilled(item, index)).length
    const deliveredCount = requestItems.filter((item, index) => !item.removed && getPkgs(requisitionLineKey(item, index)).some(p => !p.not_available && (Number(p.weight ?? p.quantity) > 0))).length
    const fullyDeliveredCount = requestItems.filter((item, index) => !item.removed && !isLineUnavailable(item, index) && isLineFulfilled(item, index)).length
    const totalItemCount = requestItems.filter(item => !item.removed).length

    return (
      <div className="req-fb">
      <div className="req-fb-scroll">
        {req.fulfillment_data?.partial_completion && <div className="req-notes">Partially fulfilled — {fullyDeliveredCount} of {totalItemCount} items complete · {req.fulfillment_data.partial_completion.mode === 'close' ? 'Remaining items closed' : 'Remaining items open'}</div>}
        {partialFinishOpen && (
          <div className="partial-warning">
            <div className="partial-warning-title">Finish partially</div>
            <p>{fullyDeliveredCount} of {totalItemCount} items complete · {deliveredCount} items have delivered quantities.</p>
            <label style={{ display: 'block', marginBottom: 10 }}><input type="radio" name={`partial-${req.id}`} checked={partialFinishMode === 'keep_open'} onChange={() => setPartialFinishMode('keep_open')} /> Keep remaining items open</label>
            <label style={{ display: 'block', marginBottom: 10 }}><input type="radio" name={`partial-${req.id}`} checked={partialFinishMode === 'close'} onChange={() => setPartialFinishMode('close')} /> Close remaining items</label>
            {partialFinishMode === 'close' ? <label>Reason (required)<textarea className="form-input" value={partialFinishReason} onChange={e => setPartialFinishReason(e.target.value)} placeholder="Unavailable, no longer needed…" /></label> : <p>You can continue fulfillment later. Accounting is created when the request is closed.</p>}
            <p>Only saved delivered quantities are charged. Remaining quantities will not be marked delivered.</p>
            <div className="partial-warning-actions">
              <button type="button" className="btn btn-secondary" disabled={partialFinishBusy} onClick={() => setPartialFinishOpen(false)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={partialFinishBusy || savingKeys.size > 0 || deliveredCount === 0 || (partialFinishMode === 'close' && !partialFinishReason.trim())} onClick={finishPartially}>{partialFinishBusy ? 'Saving…' : 'Finish partially'}</button>
            </div>
          </div>
        )}
        {canCheckOff && requestItems.length > 0 && (
          <>
            <input ref={scannerRef} className="packing-scanner-input" placeholder="Scanner active..." autoFocus />
          </>
        )}
        {showScanner && <BarcodeScanner onScan={handleBarcodeScan} onClose={() => setShowScanner(false)} allowUpload />}
        {scanToast && (
          <div className={`scan-result ${scanToast.type}`}>{scanToast.message}</div>
        )}
        {pricePopup && (
          <PricePopup
            item={pricePopup.item}
            price={pricePopup.price}
            weight={pricePopup.weight}
            mode={pricePopup.mode}
            optionalWeightAllowed={pricePopup.optionalWeightAllowed}
            requireReason={pricePopup.requireReason}
            onConfirm={async (finalPrice, optionalWeight, reason) => {
              const { itemKey: key } = pricePopup
              const match = fulfillmentMatches.find(c => c.key === key)
              const itemIndex = requestItems.findIndex((item, index) => requisitionLineKey(item, index) === key)
              const requestItem = match?.requestItem || requestItems[itemIndex]
              const weight = pricePopup.weight != null
                ? Number(pricePopup.weight)
                : match
                  ? +(finalPrice / match.unitPrice).toFixed(3)
                  : null
              const amount = isWeightBased(requestItem)
                ? (weight || parseFloat(requestItem?.quantity) || 1)
                : (pricePopup.amount > 0 ? pricePopup.amount : (parseFloat(requestItem?.quantity) || 1))
              const saved = await saveFulfillmentPackage({ key, index: itemIndex, item: requestItem, amount, price: finalPrice, source: 'manual', optionalWeight, reason })
              if (saved) setPricePopup(null)
            }}
            onCancel={() => setPricePopup(null)}
          />
        )}
        {pendingScanConfirm && (
          <PricingModeConfirmPopup
            itemName={pendingScanConfirm.itemName}
            conflictReason={pendingScanConfirm.conflictReason}
            onDecision={handlePricingModeDecision}
            onCancel={handlePricingModeCancel}
          />
        )}
        {tab === 'items' && (<>
        {req.status === 'declined' && (
          <div className="req-declined-banner">
            <strong>Declined</strong>
            <span>{String(req.fulfill_note || '').replace(/^Declined:\s*/, '') || 'No reason given.'}</span>
          </div>
        )}
        {/* ── Item / service body ── */}
        {kind === 'service' ? (
          <div className="request-detail-block">
            <div className="req-items">{req.issue_title || req.items}</div>
            <div className="request-meta-grid">
              {req.service_category && <span><strong>Category:</strong> {req.service_category}</span>}
              {req.location && <span><strong>Location:</strong> {req.location}</span>}
              {req.photo_name && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <strong>Photo:</strong>{' '}
                  <a
                    href={`${API_BASE}/uploads/request-photos/${req.photo_name}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: 'var(--accent)', textDecoration: 'underline', cursor: 'pointer' }}
                  >
                    View Photo
                  </a>
                  {(access?.has('requisitions.updateStatus') || access?.has('*') || legacyAdmin(dept, access)) && (
                    <button
                      title="Delete photo"
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ef4444', fontSize: '14px', padding: '0 2px', lineHeight: 1 }}
                      onClick={() => {
                        showConfirm('Delete this photo? This cannot be undone.', async () => {
                          await deleteRequisitionPhoto(token, req.id)
                          onRefresh()
                        }, true)
                      }}
                    >🗑</button>
                  )}
                </span>
              )}
            </div>
            {(req.description || req.notes) && <div className="req-notes">"{req.description || req.notes}"</div>}
            {salesOrderBox(req)}
          </div>
        ) : isMeatRequest(req) ? (
          <MeatRequestOfficePanel
            req={req}
            deptName={getDept(req.from_dept)?.name}
            canProcess={canProcessMeatRequests(dept, access, req)}
            token={token}
            toast={toast}
            onSaved={onRefresh}
            draftStore={meatOrderDraftsRef.current}
            onDownloadOrder={downloadVendorOrderPdf}
            salesOrderBox={salesOrderBox(req)}
          />
        ) : (
          <div className="request-detail-block">
            {requestItems.length > 0 ? (
              <div className="req-lines">
                <div className="req-lines-progress">
                  <div className="req-lines-progress-row">
                    <strong>{activeCount > 1 ? `${doneCount} of ${activeCount} done` : `${doneCount ? 'Done' : '1 item'}`}</strong>
                    {activeCount > 1 && (
                      <label className="req-lines-toggle">
                        <input type="checkbox" checked={remainingOnly} onChange={e => setRemainingOnly(e.target.checked)} />
                        Show remaining only
                      </label>
                    )}
                    {canCheckOff && (
                      <button type="button" className="btn btn-secondary req-scan-btn" onClick={() => setShowScanner(true)}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2" /><path d="M7 8v8M9 8v8M12 8v8M15 8v8M17 8v8" /></svg>
                        Scan
                      </button>
                    )}
                  </div>
                  {activeCount > 1 && <div className="req-progress"><div style={{ width: `${Math.round((doneCount / activeCount) * 100)}%` }} /></div>}
                </div>
                <div className="req-lines-head"><span /><span>Qty</span><span>Item</span><span /></div>
                {remainingOnly && doneCount === activeCount && (
                  <div className="req-fb-empty">All items are done.</div>
                )}
                {requestItems.map((item, index) => {
                  const key = requisitionLineKey(item, index)
                  if (item.removed) {
                    if (remainingOnly) return null
                    return (
                      <div key={key} className="req-line removed">
                        <div className="req-line-row">
                          <span className="req-line-check" aria-hidden="true">–</span>
                          <span className="req-line-qty">{formatQty(item.quantity)} <small>{item.unit && item.unit !== 'each' ? item.unit : ''}</small></span>
                          <span className="req-line-name">
                            <span className="req-line-struck">{item.name}</span>
                            <small className="req-line-note">Removed{item.removed_reason ? ` — ${item.removed_reason}` : ''}{item.removed_by_name ? ` · ${item.removed_by_name}` : ''}</small>
                          </span>
                          <span className="req-line-meta">
                            {canEditItems && <button type="button" className="req-line-putback" disabled={itemBusy} onClick={() => putBackItem(key)}>Put back</button>}
                          </span>
                        </div>
                      </div>
                    )
                  }
                  const weightBased = isWeightBased(item)
                  const catalogMatch = fulfillmentMatches.find(c => c.key === key)
                  const pkgs = getPkgs(key)
                  const total = getTotal(key)
                  const quantityTotal = getQuantityTotal(key)
                  const totalPrice = pkgs.reduce((s, p) => s + (Number(p.price) || 0), 0)
                  const requested = parseFloat(item.quantity) || 0
                  const remaining = Math.max(0, requested - total)
                  const isFulfilled = isLineFulfilled(item, index)
                  const unavailable = isLineNotAvailable(pkgs)
                  const isPartial = pkgs.length > 0 && !isFulfilled
                  const expandable = true
                  const isOpen = expandable && expandedKey === key
                  if (remainingOnly && isFulfilled && !isOpen) return null
                  const saving = savingKeys.has(key)
                  const quickTick = canCheckOff && !weightBased && !!catalogMatch && !isFulfilled && !saving
                  const toggleOpen = () => { if (expandable) setExpandedKey(isOpen ? null : key) }
                  const sku = item.item_code || item.sku || ''
                  const qtyLeft = Math.max(0, requested - quantityTotal) || requested || 1
                  const qtyDraft = qtyDrafts[key] ?? String(formatQty(qtyLeft))
                  const qty = parseFloat(qtyDraft)
                  const qtyOk = qty > 0

                  return (
                    <div key={key} id={`req-line-${req.id}-${key}`} className={`req-line${isOpen ? ' open' : ''}${unavailable ? ' unavailable' : isFulfilled ? ' done' : isPartial ? ' partial' : ''}`}>
                      <div
                        className={`req-line-row${expandable ? ' clickable' : ''}`}
                        onClick={toggleOpen}
                        role={expandable ? 'button' : undefined}
                        tabIndex={expandable ? 0 : undefined}
                        aria-expanded={expandable ? isOpen : undefined}
                        onKeyDown={e => { if (e.key === 'Enter') toggleOpen() }}
                      >
                        <button
                          type="button"
                          className="req-line-check"
                          disabled={!quickTick && !expandable}
                          title={quickTick ? `Mark received — $${(catalogMatch.unitPrice * (requested || 1)).toFixed(2)}` : isFulfilled ? 'Done' : 'Open item'}
                          aria-label={quickTick ? `Mark ${item.name} received` : isFulfilled ? `${item.name} done` : `Open ${item.name}`}
                          onClick={e => { e.stopPropagation(); if (quickTick) toggleItem(key); else toggleOpen() }}
                        >
                          {unavailable ? '✕' : isFulfilled ? '✓' : isPartial ? '◐' : ''}
                        </button>
                        <span className="req-line-qty">{formatQty(item.quantity)} <small>{item.unit && item.unit !== 'each' ? item.unit : ''}</small></span>
                        <span className="req-line-name">
                          {item.name}
                          {item.added_after_submit && (
                            <span className="req-line-added" title={[item.added_by_name && `Added by ${item.added_by_name}`, item.added_note].filter(Boolean).join(' — ')}>Added</span>
                          )}
                          {item.notes && <small className="req-line-note">{item.notes}</small>}
                          {itemComments.some(c => c.requisition_item_id === key) && <button type="button" className="req-na-cancel" onClick={e => { e.stopPropagation(); setExpandedKey(key); setCommentItemKey(commentItemKey === key ? null : key) }}>
                            Comments ({itemComments.filter(c => c.requisition_item_id === key).length})
                          </button>}
                          {item.added_after_submit && item.added_note && <small className="req-line-note">{item.added_note}</small>}
                        </span>
                        <span className="req-line-meta">
                          {saving ? 'Saving…' : unavailable ? 'Not available' : isPartial ? (weightBased ? `${total.toFixed(2)}/${requested}` : `${quantityTotal}/${requested}`) : ''}
                          {expandable && <svg className="req-line-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M6 9l6 6 6-6" /></svg>}
                        </span>
                      </div>
                      {isOpen && (
                        <div className="req-line-detail">
                          {commentItemKey === key && <CommentsThread key={key} reqId={req.id} token={token} dept={dept} config={config} itemKey={key} itemName={item.name} onChanged={loadItemComments} />}
                          {sku && <div className="req-line-sku">SKU {sku}</div>}
                          {pkgs.length > 0 && (
                            <div className="package-list">
                              {pkgs.map((pkg, i) => (
                                <div key={pkg.id || pkg.scan_event_id || i} className="package-entry">
                                  <span className="package-label">{pkg.not_available ? 'Not available' : weightBased ? `Pkg ${pkg.package_number || i + 1}` : `Received ${pkg.package_number || i + 1}`}</span>
                                  {pkg.weight != null && <strong className="package-weight">{Number(pkg.weight).toFixed(2)} {item.unit}</strong>}
                                  {!weightBased && pkg.quantity != null && !pkg.not_available && <strong className="package-weight">{formatQty(pkg.quantity)} {item.unit}</strong>}
                                  {pkg.price != null && !pkg.not_available && <strong className="package-weight">${Number(pkg.price).toFixed(2)}</strong>}
                                  {pkg.notes && <small className="package-note">{pkg.notes}</small>}
                                  {canCheckOff && (
                                    <button
                                      type="button"
                                      className="package-remove-btn"
                                      disabled={voidingPackageIds.has(pkg.id)}
                                      title={voidingPackageIds.has(pkg.id) ? 'Removing…' : pkg.not_available ? 'Undo Not available' : 'Remove this package'}
                                      onClick={() => removePackage(key, i)}
                                    >×</button>
                                  )}
                                </div>
                              ))}
                              {!unavailable && <div className="weight-totals">
                                {weightBased && <span>Total fulfilled: <strong>{total.toFixed(2)} {item.unit}</strong></span>}
                                {!weightBased && <span>Total received: <strong>{quantityTotal} of {requested} {item.unit}</strong></span>}
                                {totalPrice > 0 && <span>Total price: <strong>${totalPrice.toFixed(2)}</strong></span>}
                                {weightBased && remaining > 0.01 && <span className="weight-remaining">Remaining: <strong>{remaining.toFixed(2)} {item.unit}</strong></span>}
                              </div>}
                            </div>
                          )}
                          {canCheckOff && weightBased && pkgs.length === 0 && (
                            <div className="req-line-hint">
                              {catalogMatch?.sku
                                ? (isPriceAuthority ? 'Scan the tray label to record weight and price — or use Actions → Enter price manually.' : 'Scan the tray label to record weight and price.')
                                : (isPriceAuthority ? 'No scan code for this item — use Actions → Enter price manually.' : 'No scan code for this item — ask a manager to enter the price.')}
                            </div>
                          )}
                          {canCheckOff && !weightBased && !unavailable && !isFulfilled && (
                            <div className="req-qty-receive">
                              {qtyEditKeys.has(key) && (
                                <label className="req-qty-label">
                                  Qty sent
                                  <input
                                    type="number" min="0" step="any" inputMode="decimal" autoFocus
                                    className="form-input req-qty-input"
                                    value={qtyDraft}
                                    onChange={e => setQtyDrafts(d => ({ ...d, [key]: e.target.value }))}
                                  />
                                  <span>{item.unit && item.unit !== 'each' ? item.unit : ''}</span>
                                </label>
                              )}
                              {catalogMatch ? (
                                <button type="button" className="btn btn-primary" disabled={saving || !qtyOk} onClick={async () => { if (await markReceived(key, catalogMatch, qty)) setQtyEdit(key, false) }}>
                                  Mark received — {formatQty(qtyOk ? qty : qtyLeft)}{item.unit && item.unit !== 'each' ? ` ${item.unit}` : ''} · ${(catalogMatch.unitPrice * (qtyOk ? qty : 0)).toFixed(2)}
                                </button>
                              ) : !isPriceAuthority && (
                                <div className="price-required-notice" style={{ fontSize: 12, color: 'var(--text2)' }}>
                                  <strong>Price required.</strong> Someone with the "Enter prices manually" permission must enter the price.
                                </div>
                              )}
                              {qtyEditKeys.has(key) && <button type="button" className="req-na-cancel" onClick={() => setQtyEdit(key, false)}>Cancel</button>}
                            </div>
                          )}
                          {/* ── Item actions menu: change quantity · manual price · not available ── */}
                          {canEditItems && removeDraft?.key === key && (
                            <div className="req-na-form">
                              <select className="form-select" value={removeDraft.reason} onChange={e => setRemoveDraft(d => ({ ...d, reason: e.target.value }))}>
                                <option value="">Why remove it?</option>
                                {REMOVE_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                              </select>
                              {removeDraft.reason === 'Other' && (
                                <input className="form-input" placeholder="Describe the reason…" value={removeDraft.note} onChange={e => setRemoveDraft(d => ({ ...d, note: e.target.value }))} />
                              )}
                              <button
                                type="button"
                                className="btn req-action-btn req-action-na"
                                disabled={itemBusy || !removeDraft.reason || (removeDraft.reason === 'Other' && !removeDraft.note.trim())}
                                onClick={submitRemoveItem}
                              >Remove item</button>
                              <button type="button" className="req-na-cancel" onClick={() => setRemoveDraft(null)}>Cancel</button>
                            </div>
                          )}
                          {canCheckOff && !unavailable && removeDraft?.key !== key && (naDraft?.key === key ? (
                            <div className="req-na-form">
                              <select className="form-select" value={naDraft.reason} onChange={e => setNaDraft(d => ({ ...d, reason: e.target.value }))}>
                                <option value="">Why is it not available?</option>
                                {PARTIAL_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                              </select>
                              {naDraft.reason === 'Other' && (
                                <input className="form-input" placeholder="Describe the reason…" value={naDraft.note} onChange={e => setNaDraft(d => ({ ...d, note: e.target.value }))} />
                              )}
                              <button
                                type="button"
                                className="btn req-action-btn req-action-na"
                                disabled={saving || !naDraft.reason || (naDraft.reason === 'Other' && !naDraft.note.trim())}
                                onClick={async () => {
                                  const reason = naDraft.reason === 'Other' ? naDraft.note.trim() : naDraft.reason
                                  if (await markNotAvailable(key, index, item, reason)) { naReasonsRef.current[key] = naDraft.reason; setNaDraft(null) }
                                }}
                              >Confirm not available</button>
                              <button type="button" className="req-na-cancel" onClick={() => setNaDraft(null)}>Cancel</button>
                            </div>
                          ) : (() => {
                            const actions = [{ id: 'comment', label: 'Add comment', hint: 'Discuss this item', run: () => setCommentItemKey(key) }]
                            if (!weightBased && !isFulfilled && catalogMatch && !qtyEditKeys.has(key)) {
                              actions.push({ id: 'qty', label: 'Change quantity', hint: 'Sent more or less than requested', run: () => setQtyEdit(key, true) })
                            }
                            if (isPriceAuthority && (weightBased || !isFulfilled)) {
                              actions.push({
                                id: 'price',
                                label: 'Enter price manually',
                                hint: catalogMatch ? 'Type a price instead of scanning or using the standard one' : 'Type the price from the label or invoice',
                                disabled: !weightBased && !qtyOk,
                                run: () => weightBased
                                  ? setPricePopup({ itemKey: key, item: { name: item.name, price: catalogMatch?.unitPrice || 0, unit: item.unit }, price: 0, weight: requested || null, mode: 'manual' })
                                  : setPricePopup({ itemKey: key, item: { name: item.name, price: catalogMatch ? catalogMatch.unitPrice * qty : 0 }, price: catalogMatch ? +(catalogMatch.unitPrice * qty).toFixed(2) : 0, weight: null, amount: qty, mode: 'manual', markChecked: true, optionalWeightAllowed: true, requireReason: true }),
                              })
                            }
                            if (pkgs.length === 0) {
                              actions.push({ id: 'na', label: 'Not available', hint: 'Out of stock, damaged…', danger: true, run: () => setNaDraft({ key, reason: 'Out of Stock', note: '' }) })
                            }
                            if (canEditItems && pkgs.length === 0 && activeCount > 1) {
                              actions.push({ id: 'remove', label: 'Remove item', hint: 'Requester no longer needs it', danger: true, run: () => setRemoveDraft({ key, reason: 'Requester cancelled', note: '' }) })
                            }
                            if (!actions.length) return null
                            const menuOpen = actionsOpenKey === key
                            return (
                              <div className="req-line-actions">
                                <div className="req-actions-menu">
                                  <button type="button" className="btn btn-secondary req-action-btn" aria-haspopup="menu" aria-expanded={menuOpen} disabled={saving} onClick={() => setActionsOpenKey(menuOpen ? null : key)}>
                                    Actions
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                                  </button>
                                  {menuOpen && (
                                    <>
                                      <div className="req-actions-scrim" onClick={() => setActionsOpenKey(null)} />
                                      <div className="req-actions-list" role="menu">
                                        {actions.map(act => (
                                          <button
                                            key={act.id}
                                            type="button"
                                            role="menuitem"
                                            className={`req-actions-item${act.danger ? ' danger' : ''}`}
                                            disabled={act.disabled}
                                            onClick={() => { setActionsOpenKey(null); act.run() }}
                                          >
                                            <strong>{act.label}</strong>
                                            <small>{act.hint}</small>
                                          </button>
                                        ))}
                                      </div>
                                    </>
                                  )}
                                </div>
                                {saving && <small>Saving…</small>}
                              </div>
                            )
                          })())}
                        </div>
                      )}
                    </div>
                  )
                })}
                {canEditItems && (addDraft ? (
                  <div className="req-add-item">
                    <div className="req-add-item-title">Add an item to this request</div>
                    {addDraft.pick ? (
                      <div className="req-add-item-pick">
                        <strong>{addDraft.pick.name}</strong>
                        <small>{[addDraft.pick.category, addDraft.pick.sku].filter(Boolean).join(' · ')}</small>
                        <button type="button" className="req-na-cancel" onClick={() => setAddDraft(d => ({ ...d, pick: null }))}>Change</button>
                      </div>
                    ) : (
                      <>
                        <input
                          className="form-input"
                          autoFocus
                          placeholder="Search the catalog or type an item name…"
                          value={addDraft.search}
                          onChange={e => setAddDraft(d => ({ ...d, search: e.target.value, name: e.target.value }))}
                        />
                        {addResults.length > 0 && (
                          <div className="req-add-item-results">
                            {addResults.map(ci => (
                              <button key={ci.id} type="button" onClick={() => setAddDraft(d => ({ ...d, pick: ci, unit: getCatalogUnit(ci) }))}>
                                <span>{ci.name}</span>
                                <small>{[ci.category, ci.sku].filter(Boolean).join(' · ')}</small>
                              </button>
                            ))}
                          </div>
                        )}
                        {addDraft.search.trim() && !addResults.length && (
                          <small className="req-add-item-hint">Not in the catalog — it will be added as a special item (price entered by a manager).</small>
                        )}
                      </>
                    )}
                    <div className="req-add-item-row">
                      <label className="req-qty-label">
                        Qty
                        <input type="number" min="0" step="any" inputMode="decimal" className="form-input req-qty-input" value={addDraft.qty} onChange={e => setAddDraft(d => ({ ...d, qty: e.target.value }))} />
                      </label>
                      {addDraft.pick ? (
                        <span className="req-add-item-unit">{unitLabel(getCatalogUnit(addDraft.pick))}</span>
                      ) : (
                        <select className="form-select req-add-item-unitsel" value={addDraft.unit} onChange={e => setAddDraft(d => ({ ...d, unit: e.target.value }))} aria-label="Unit">
                          {CATALOG_UNITS.map(u => <option key={u} value={u}>{unitLabel(u)}</option>)}
                        </select>
                      )}
                    </div>
                    <input className="form-input" placeholder="Who asked? e.g. Maria called at 2:10 pm (optional)" value={addDraft.note} onChange={e => setAddDraft(d => ({ ...d, note: e.target.value }))} />
                    <div className="req-add-item-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={itemBusy || !(parseFloat(addDraft.qty) > 0) || !(addDraft.pick || addDraft.name.trim())}
                        onClick={submitAddItem}
                      >{itemBusy ? 'Adding…' : 'Add to request'}</button>
                      <button type="button" className="req-na-cancel" onClick={() => setAddDraft(null)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className="req-add-item-btn" onClick={() => setAddDraft({ search: '', pick: null, name: '', qty: '', unit: 'each', note: '' })}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                    Add item
                  </button>
                ))}
              </div>
            ) : (
              <>
                <div className="req-items">{req.item_name || req.items}</div>
                <div className="request-meta-grid">
                  {req.source_type && <span><strong>Source:</strong> {SOURCE_LABEL[req.source_type] || req.source_type}</span>}
                  {req.item_category && <span><strong>Category:</strong> {req.item_category}</span>}
                  {(req.quantity || req.unit) && <span><strong>Qty:</strong> {[req.quantity, req.unit].filter(Boolean).join(' ')}</span>}
                </div>
              </>
            )}
            {req.notes && <div className="req-notes">"{req.notes}"</div>}
          </div>
        )}

        {/* ── Accounting back-reference (uses the existing saved entry — never
             recalculated here) ── */}
        {req.accounting && (
          <div className="request-detail-block" style={{ borderTop: '1px solid var(--border)', paddingTop: 10, marginTop: 4 }}>
            <div className="req-charge-box">
              <div className="req-charge-main">
                <span>Charged to {getDept(req.from_dept)?.name || req.from_dept}</span>
                <strong>${(parseFloat(req.accounting.final_charge) || 0).toFixed(2)}</strong>
              </div>
              <div className="req-charge-meta">
                {req.accounting.accounting_number} · {req.accounting.accounting_status === 'POSTED' ? 'Final' : `${ACCT_LABEL[req.accounting.accounting_status] || req.accounting.accounting_status} — not final yet`}
              </div>
              {onOpenAccounting && (
                <button type="button" className="btn btn-secondary" onClick={() => onOpenAccounting(req.accounting.id)}>
                  Open in Accounting
                </button>
              )}
            </div>
          </div>
        )}

        {/* ── Item Request attachments (separate from the single Service
             Request photo above — see requisition_attachments) ── */}
        </>)}

        {tab === 'files' && (req.request_kind !== 'service'
          ? <AttachmentsSection req={req} />
          : <div className="req-fb-empty">Service request photos are shown on the Details tab.</div>)}
        {tab === 'comments' && commentsSlot}

        {/* ── Partial fulfillment warning ── */}
        {partialWarning && (
          <div className="partial-warning">
            <div className="partial-warning-title">⚠ Some items were not fully fulfilled</div>
            <div className="partial-warning-sub">Select a reason for each item below, then confirm to close this request.</div>
            {partialWarning.items.map(u => (
              <div key={u.key} className="partial-warning-item">
                <div className="partial-item-name">
                  <strong>{u.item.name}</strong>
                  <span>{u.unavailable ? 'Not sent' : `${formatQty(u.total)} of ${u.requested} ${u.item.unit} sent`}</span>
                </div>
                <select className="form-select" value={partialWarning.reasons[u.key]?.reason || ''} onChange={e => updateReason(u.key, 'reason', e.target.value)}>
                  <option value="">Select reason...</option>
                  {PARTIAL_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                </select>
                {partialWarning.reasons[u.key]?.reason === 'Other' && (
                  <input className="form-input" placeholder="Describe the issue..." value={partialWarning.reasons[u.key]?.note || ''} onChange={e => updateReason(u.key, 'note', e.target.value)} />
                )}
              </div>
            ))}
            <div className="partial-warning-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setPartialWarning(null)}>Go Back</button>
              <button
                type="button"
                className="btn btn-primary btn-ml"
                onClick={confirmPartial}
                disabled={partialWarning.items.some(u => !partialWarning.reasons[u.key]?.reason)}
              >
                Confirm &amp; Mark Fulfilled
              </button>
            </div>
          </div>
        )}


      </div>

        {/* ── Footer actions (pinned below the scroll area) ── */}
        <div className="req-footer req-footer-pinned req-footer-v2">
          {declineOpen && (
            <div className="req-decline-form">
              <strong>Decline REQ-{req.id}?</strong>
              <textarea
                className="form-input"
                rows={2}
                autoFocus
                value={declineReason}
                onChange={e => setDeclineReason(e.target.value)}
                placeholder="Reason the requester will see, e.g. Out of stock until Friday"
              />
              <div className="req-decline-actions">
                <button type="button" className="btn btn-secondary" onClick={() => { setDeclineOpen(false); setDeclineReason('') }}>Cancel</button>
                <button type="button" className="btn req-decline-btn" disabled={declineBusy || !declineReason.trim()} onClick={submitDecline}>
                  {declineBusy ? 'Declining…' : 'Decline request'}
                </button>
              </div>
            </div>
          )}
          {req.status !== 'declined' && (Number(req.fulfill_minutes) > 0 || req.fulfill_note) && (
            <div className="req-footer-done">
              {Number(req.fulfill_minutes) > 0 && <span>✓ Done in {req.fulfill_minutes}m</span>}
              {req.fulfill_note && <span>Note: {req.fulfill_note}</span>}
            </div>
          )}
          {action === 'fulfill' && !partialWarning && !declineOpen && (
            <input className="form-input req-footer-note" value={fulfillNote} onChange={e => setFulfillNote(e.target.value)} placeholder="Add a note for the requester (optional)" />
          )}
          <div className="req-footer-row">
            {(() => {
              const vendorOrder = isMeatRequest(req)
              const more = [{ id: 'pdf', label: vendorOrder ? 'Download request PDF' : 'Download PDF', run: () => downloadRequestPdf(req) }]
              if (vendorOrder && canProcessMeatRequests(dept, access, req)) more.unshift({ id: 'vendor-pdf', label: 'Download vendor PDF', run: () => downloadVendorOrderPdf(req) })
              if (kind === 'item' && !isMeatRequest(req) && canCheckOff && ['pending', 'progress'].includes(req.status) && deliveredCount > 0 && fullyDeliveredCount < totalItemCount) more.push({ id: 'partial', label: 'Finish partially', run: () => { setPartialFinishOpen(true); setPartialWarning(null); setDeclineOpen(false) } })
              if (canDecline) more.push({ id: 'decline', label: 'Decline request', danger: true, run: () => setDeclineOpen(true) })
              if (action === 'undecline') more.push({ id: 'undecline', label: 'Undo decline', run: undoDecline })
              const notClosed = !['archived', 'trash', 'deleted'].includes(req.status)
              if (canManageTrash && notClosed && canArchive) more.push({ id: 'archive', label: 'Archive', run: () => moveRequest(req, 'archived', 'Archive') })
              if (canManageTrash && notClosed && canTrash) more.push({ id: 'trash', label: 'Move to Trash', danger: true, run: () => moveRequest(req, 'trash', 'Move to Trash') })
              if (canTrash && req.status === 'archived') more.push({ id: 'trash2', label: 'Move to Trash', danger: true, run: () => moveRequest(req, 'trash', 'Move to Trash') })
              if (canManageTrash && (req.status === 'trash' || req.status === 'deleted')) {
                if (canArchive) more.push({ id: 'archive2', label: 'Archive', run: () => moveRequest(req, 'archived', 'Archive') })
                if (canPermanentDelete) more.push({ id: 'delete', label: 'Permanently delete', danger: true, run: () => moveRequest(req, 'permanent_deleted', 'Permanently delete') })
              }
              return (
                <div className="req-actions-menu req-more-menu">
                  <button type="button" className="btn btn-secondary req-action-btn" aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen(o => !o)} disabled={!!updating[req.id]}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>
                    More
                  </button>
                  {moreOpen && (
                    <>
                      <div className="req-actions-scrim" onClick={() => setMoreOpen(false)} />
                      <div className="req-actions-list req-more-list" role="menu">
                        {more.map(m => (
                          <button key={m.id} type="button" role="menuitem" className={`req-actions-item${m.danger ? ' danger' : ''}`} onClick={() => { setMoreOpen(false); m.run() }}>
                            <strong>{m.label}</strong>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )
            })()}
            {action === 'start' && canCheckOff && <span className="req-footer-hint">Scan or tick an item to start</span>}
            {action === 'start' && <button className="btn btn-primary btn-ml" onClick={() => startProgress(req)} disabled={!!updating[req.id]}>Start Work</button>}
            {action === 'reopen' && <button className="btn btn-secondary btn-ml" onClick={() => reopen(req)} disabled={!!updating[req.id]}>Reopen</button>}
            {action === 'fulfill' && !partialWarning && (
              <button
                className={`btn ${allChecked ? 'btn-success' : 'btn-primary'} btn-ml`}
                onClick={handleFulfill}
                disabled={!!updating[req.id] || savingKeys.size > 0 || !allRecorded}
                title={!allRecorded ? 'Receive each item, or mark it Not available' : !allChecked ? 'Some items are short — you will be asked for a reason' : ''}
              >
                {!allRecorded ? 'Record each item first' : allChecked ? 'Mark Fulfilled' : 'Fulfill with shortages'}
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  // Board card — kitchen-display style ticket, tap to open drawer
  function BoardCard({ req }) {
    const kind = req.request_kind || 'item'
    const allItems = getRequestItems(req)
    const requestItems = allItems.filter(i => !i.removed)
    const lines = requestItems.length > 0
      ? requestItems.map(i => ({ name: i.name, qty: i.quantity, unit: i.unit, note: i.notes }))
      : [{ name: req.item_name || req.issue_title || req.items || '—', qty: req.quantity, unit: req.unit, note: req.description || req.notes }]
    const closed = ['fulfilled', 'declined', 'archived', 'trash', 'deleted'].includes(req.status)
    const shownLines = lines.slice(0, BOARD_ITEM_LIMIT)
    const hiddenCount = lines.length - shownLines.length
    const boardPkgs = requestItems.length > 1 && req.status !== 'pending' ? initialPackages(req, voidedPackageIdsRef.current) : null
    const boardDone = boardPkgs ? allItems.filter((item, index) => !item.removed && isRequestLineFulfilled(item, boardPkgs[requisitionLineKey(item, index)] || [])).length : null
    const tone = closed ? 'done' : req.priority === 'urgent' ? 'late' : req.status === 'progress' ? 'progress' : 'new'
    const toNames = toDeptIds(req).map(id => getDept(id)?.name || id).filter(Boolean).join(', ')
    const typeLabel = isMeatRequest(req) ? vendorRequestKind(req).label : kind === 'service' ? 'Service' : (TYPE_LABEL[req.type] || 'Item')
    const typeClass = isMeatRequest(req) ? 'meat' : kind === 'service' ? 'service' : 'item'
    const open = () => setOpenReq(req)
    return (
      <div className={`kds-card${openReq?.id === req.id ? ' selected' : ''}${req.priority === 'soon' && !closed ? ' soon' : ''}`} title={req.priority === 'soon' ? 'Needed soon' : req.priority === 'urgent' ? 'Urgent' : undefined} onClick={open} role="button" tabIndex={0} onKeyDown={e => e.key === 'Enter' && open()}>
        <div className={`kds-card-head kds-tone-${tone}${closed ? '' : ' kds-head-pulse'}`}>
          <div className="kds-card-row">
            <strong className="kds-card-name">{getDept(req.from_dept)?.name || req.from_dept || 'Request'}</strong>
            <span className="kds-card-num">REQ-{req.id}</span>
          </div>
          <div className="kds-card-row kds-card-times">
            <span>{formatClock(req.created_at)}</span>
            {closed ? <span>{req.relTime}</span> : <ElapsedTimer from={req.created_at} />}
          </div>
        </div>
        <div className="kds-card-actions">
          {isAdminView
            ? <label className="kds-more kds-select" onClick={e => e.stopPropagation()}><input type="checkbox" className="item-fulfill-check" checked={selected.has(req.id)} onChange={() => toggleSelected(req.id)} /></label>
            : <button type="button" className="kds-more" onClick={e => { e.stopPropagation(); open() }} aria-label="Open request">•••</button>}
          <span className={`kds-type kds-type-${typeClass}`}>
            {typeLabel}
            {toNames && <small>→ {toNames}</small>}
          </span>
        </div>
        {req.fulfillment_data?.partial_completion && <div className="kds-more-items">Partially fulfilled — {requestItems.filter((item, index) => { const pkgs = initialPackages(req, voidedPackageIdsRef.current)[requisitionLineKey(item, index)] || []; return !isLineNotAvailable(pkgs) && isRequestLineFulfilled(item, pkgs) }).length} of {requestItems.length} items complete</div>}
        {/* Status and urgency are shown by colour (header + "soon" stripe, see the
            board key). Meat/vendor requests keep their Office step as text. */}
        {isMeatRequest(req) && !['archived', 'trash', 'deleted'].includes(req.status) && (
          <div className="kds-card-status"><StatusBadge req={req} /></div>
        )}
        {req.status === 'declined' && (
          <div className="kds-card-status"><span className="badge badge-urgent">Declined</span></div>
        )}
        {boardDone != null && (
          <div className="kds-progress">
            <span>{boardDone} of {requestItems.length} done</span>
            <div className="req-progress"><div style={{ width: `${Math.round((boardDone / requestItems.length) * 100)}%` }} /></div>
          </div>
        )}
        <ul className="kds-items">
          {shownLines.map((l, i) => (
            <li key={i}>
              <div className="kds-item-line">
                {l.qty !== undefined && l.qty !== null && l.qty !== '' && (
                  <span className="kds-qty">{formatQty(l.qty)}{l.unit && l.unit !== 'each' ? <small>{l.unit}</small> : null}</span>
                )}
                <span className="kds-item-name">{l.name}</span>
              </div>
              {l.note && <div className="kds-mod">{l.note}</div>}
            </li>
          ))}
        </ul>
        {hiddenCount > 0 && <div className="kds-more-items">+{hiddenCount} more item{hiddenCount === 1 ? '' : 's'}</div>}
        {req.location && <div className="kds-mod kds-loc">📍 {req.location}</div>}
      </div>
    )
  }

  // Drawer — slides in from right (full screen on mobile)
  function Drawer() {
    const req = openReq ? (reqs.find(r => r.id === openReq.id) || openReq) : null
    const [tab, setTab] = useStickyState(drawerUiRef.current, `${req?.id}:tab`, 'items')
    if (!req) return null
    const itemCount = getRequestItems(req).filter(i => !i.removed).length
    const itemsLabel = req.request_kind === 'service' ? 'Details' : isMeatRequest(req) ? 'Order' : 'Items'
    const tabs = [['items', itemsLabel, itemCount > 1 ? itemCount : null], ['comments', 'Comments', null], ['files', 'Attachments', null]]
    return (
      <>
        <div className="drawer-backdrop" onClick={() => setOpenReq(null)} />
        <div className={`drawer-panel req-drawer-panel${itemCount > 6 ? ' req-drawer-wide' : ''}`}>
          <div className="req-drawer-resizer" role="separator" aria-label="Resize request sidebar" aria-orientation="vertical" tabIndex={0} aria-valuemin={360} aria-valuemax={Math.max(360, Math.floor(viewportWidth * .72))} aria-valuenow={effectiveDrawerWidth} title="Drag to resize; double-click to reset" onPointerDown={beginDrawerResize} onDoubleClick={() => setDrawerWidth(null)} onKeyDown={e => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); saveDrawerWidth(effectiveDrawerWidth + (e.key === 'ArrowLeft' ? 32 : -32)) }
            if (e.key === 'Home') { e.preventDefault(); setDrawerWidth(null) }
          }} />
          <div className="drawer-header req-drawer-header">
            <button className="drawer-back-btn" onClick={() => setOpenReq(null)}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M19 12H5M12 5l-7 7 7 7" /></svg>
              Back
            </button>
            <div className="req-drawer-title">
              <strong>REQ-{req.id}</strong>
              <span>
                {getDept(req.from_dept)?.name || req.from_dept}
                <span className="req-drawer-arrow" aria-label="to">→</span>
                {toDeptIds(req).map(id => getDept(id)?.name || id).join(', ')}
              </span>
            </div>
            <button className="drawer-close-btn" onClick={() => setOpenReq(null)} aria-label="Close">×</button>
          </div>
          <div className="req-drawer-top">
            {(() => {
              const closed = ['fulfilled', 'declined', 'archived', 'trash', 'deleted'].includes(req.status)
              const tone = req.status === 'declined' ? 'late' : req.status === 'fulfilled' ? 'fulfilled' : closed ? 'done' : req.priority === 'urgent' ? 'late' : req.status === 'progress' ? 'progress' : 'new'
              const statusText = isMeatRequest(req) && !['archived', 'trash', 'deleted'].includes(req.status) ? meatOfficeStatus(req).label : (BADGE_LABEL[req.status] || req.status)
              const kindText = isMeatRequest(req)
                ? `${vendorRequestKind(req).label}${req.vendor_name ? ` · ${vendorDisplayName(req.vendor_name)}` : ''}`
                : `${KIND_LABEL[req.request_kind || 'item'] || 'Request'} · ${TYPE_LABEL[req.type] || req.type || ''}`
              return (
                <div className="req-meta-line">
                  <span className={`req-meta-status req-meta-${tone}`}>{statusText}</span>
                  <span className="req-meta-text">
                    {kindText}
                    {req.priority === 'urgent' && <b className="req-meta-urgent"> · Urgent</b>}
                    {req.priority === 'soon' && <b className="req-meta-soon"> · Soon</b>}
                  </span>
                  <span className="req-meta-time">{req.relTime}</span>
                </div>
              )
            })()}
          </div>
          <div className="req-drawer-tabs" role="tablist">
            {tabs.map(([id, label, count]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
                <svg className="req-tab-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {DRAWER_TAB_ICONS[id]}
                </svg>
                <em>{label}</em>
                {count != null && <span>{count}</span>}
              </button>
            ))}
          </div>
          <FulfillmentBody
            req={req}
            reloadPackages
            tab={tab}
            commentsSlot={<CommentsThread key={req.id} reqId={req.id} token={token} dept={dept} config={config} />}
          />
        </div>
      </>
    )
  }

  function StatChip({ variant, label, value }) {
    return (
      <span className={`req-stat-chip ${variant}`} data-zero={value === 0}>
        <span className="req-stat-dot" />
        <span className="req-stat-val">{value}</span>
        <span className="req-stat-label">{label}</span>
      </span>
    )
  }

  function Filters() {
    return (
      <div className="request-filter-bar">
        <select className="form-select" value={filters.kind} onChange={e => updateFilter('kind', e.target.value)}>
          <option value="all">All types</option>
          <option value="item">Item requests</option>
          <option value="service">Service requests</option>
        </select>
        <select className="form-select" value={filters.department} onChange={e => updateFilter('department', e.target.value)}>
          <option value="all">All departments</option>
          {(config.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <select className="form-select" value={filters.status} onChange={e => updateFilter('status', e.target.value)}>
          <option value="all">All statuses</option>
          <option value="pending">Pending</option>
          <option value="progress">In progress</option>
          <option value="fulfilled">Fulfilled</option>
          <option value="declined">Declined</option>
          {canArchive && <option value="archived">Archived</option>}
          {canTrash && <option value="trash">Trash</option>}
        </select>
        <select className="form-select" value={filters.urgency} onChange={e => updateFilter('urgency', e.target.value)}>
          <option value="all">All urgency</option>
          <option value="normal">Normal</option>
          <option value="soon">Soon</option>
          <option value="urgent">Urgent</option>
        </select>
        <select className="form-select" value={filters.date} onChange={e => updateFilter('date', e.target.value)}>
          <option value="all">All dates</option>
          <option value="today">Today</option>
          <option value="week">Last 7 days</option>
          <option value="custom">Custom dates</option>
        </select>
        {filters.date === 'custom' && (
          <>
            <DateRangePicker
              from={customDates.fromDate}
              to={customDates.toDate}
              onChange={(f, t) => { setCustomDates({ fromDate: f, toDate: t }); setFilters(x => ({ ...x, date: 'custom', fromDate: f, toDate: t })) }}
            />
          </>
        )}
      </div>
    )
  }

  function Section({ label, items }) {
    if (!items.length) return null
    // Lane colour matches the ticket header colour of what's inside it.
    const tone = /in progress|still open/i.test(label) ? 'progress' : /pending/i.test(label) ? 'new' : 'done'
    return (
      <div className="kds-board" style={{ marginTop: 20 }}>
        <div className={`kds-lane-bar kds-lane-bar-${tone}`}>
          <i className={`kds-lane-swatch kds-tone-${tone}`} aria-hidden="true" />
          {label}
          <span className="kds-lane-count">{items.length}</span>
        </div>
        <div className="kds-lane-cards">
          {items.map(r => <BoardCard key={r.id} req={r} />)}
        </div>
      </div>
    )
  }

  const railIcon = d => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
  const railTiles = [
    { id: 'active', label: 'Current', count: current.length, big: true },
    { id: 'fulfilled', label: 'Fulfilled', count: done.length, icon: railIcon(<><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.5 2.5L16 9.5" /></>) },
    { id: 'finished', label: 'Finished Orders', count: finishedOrders.length, icon: railIcon(<><path d="M3 7l9-4 9 4v10l-9 4-9-4z" /><path d="M8.5 12l2.5 2.5 4.5-5" /></>) },
    canSeeSalesOrders && { id: 'orders', label: 'Purchase Orders', count: reqs.filter(r => r.sales_order && !['fulfilled', 'declined', 'archived', 'trash', 'deleted', 'permanent_deleted'].includes(r.status)).length, icon: railIcon(<><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6" /></>) },
    !isAdminView && !isOfficeView && { id: 'sent', label: 'Sent', count: sentCurrent.length, icon: railIcon(<path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" />) },
    isAdminView && canArchive && { id: 'archived', label: 'Archived', count: archived.length, icon: railIcon(<><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4" /></>) },
    isAdminView && canTrash && { id: 'trash', label: 'Trash', count: trash.length, icon: railIcon(<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />) },
    canManageRequestCatalog(dept, access) && { id: 'settings', label: 'Settings', run: () => navigate('/requisitions/settings'), icon: railIcon(<><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></>) },
  ].filter(Boolean)

  // On wide screens the drawer is docked beside the board (no backdrop), so
  // the page reserves its width and the board stays scrollable/clickable.
  const drawerWide = openReq ? getRequestItems(reqs.find(r => r.id === openReq.id) || openReq).length > 6 : false
  const clampDrawerWidth = width => Math.round(Math.min(Math.max(360, viewportWidth * .72), Math.max(360, width)))
  const effectiveDrawerWidth = clampDrawerWidth(drawerWidth || (drawerWide ? Math.min(880, viewportWidth * .64) : 560))
  function saveDrawerWidth(width) {
    const next = clampDrawerWidth(width)
    setDrawerWidth(next)
    try { localStorage.setItem('requisition-sidebar-width', String(next)) } catch {}
  }
  useEffect(() => {
    const content = requestPageRef.current?.closest('.content')
    if (!content) return
    content.style.setProperty('--req-drawer-w', `${effectiveDrawerWidth}px`)
    if (drawerWidth === null) { try { localStorage.removeItem('requisition-sidebar-width') } catch {} }
    return () => content.style.removeProperty('--req-drawer-w')
  }, [effectiveDrawerWidth, openReq?.id, drawerWidth])
  function beginDrawerResize(event) {
    if (event.button !== 0 || viewportWidth < 1024) return
    event.preventDefault()
    resizeCleanupRef.current?.()
    const startX = event.clientX
    const startWidth = effectiveDrawerWidth
    let nextWidth = startWidth
    const root = requestPageRef.current
    const content = root?.closest('.content')
    const oldCursor = document.body.style.cursor
    const oldSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    const move = e => {
      nextWidth = clampDrawerWidth(startWidth + startX - e.clientX)
      root?.style.setProperty('--req-drawer-w', `${nextWidth}px`)
      content?.style.setProperty('--req-drawer-w', `${nextWidth}px`)
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      document.body.style.cursor = oldCursor
      document.body.style.userSelect = oldSelect
      resizeCleanupRef.current = null
    }
    const finish = () => { cleanup(); saveDrawerWidth(nextWidth) }
    resizeCleanupRef.current = cleanup
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  return (
    <div
      className={`requisitions-page${openReq ? ' has-req-drawer' : ''}`}
      ref={requestPageRef}
      style={openReq ? { '--req-drawer-w': `${effectiveDrawerWidth}px` } : undefined}
    >
      {confirm && (
        <ConfirmModal
          message={confirm.message}
          danger={confirm.danger}
          confirmLabel={confirm.confirmLabel || (confirm.danger ? 'Delete' : 'Yes, proceed')}
          onConfirm={() => { confirm.onConfirm(); setConfirm(null) }}
          onCancel={() => setConfirm(null)}
        />
      )}
      {orderForm && <SalesOrderForm type={orderForm.type} row={orderForm.req} order={orderForm.req.sales_order || null} config={config} token={token} toast={toast}
        onClose={() => setOrderForm(null)} onDone={() => { setOrderForm(null); onRefresh() }} />}
      <div className="req-kds-shell">
      <nav className="req-rail" aria-label="Request views">
        {railTiles.map(t => (
          <button key={t.id} type="button" className={`req-rail-tile${view === t.id ? ' active' : ''}`} onClick={() => (t.run ? t.run() : setView(t.id))} aria-pressed={view === t.id}>
            {t.big
              ? <span className="req-rail-big">{t.count}</span>
              : <span className="req-rail-icon">{t.icon}{t.count > 0 && <span className="req-rail-badge">{t.count}</span>}</span>}
            <span className="req-rail-label">{t.label}</span>
          </button>
        ))}
      </nav>
      <div className="req-kds-main">
      {view === 'orders' ? (
        <SalesOrdersList token={token} config={config} toast={toast} canInvoice={canInvoiceOrders} refreshKey={reqs} onInvoiced={onRefresh}
          onOpenRequest={id => { const found = reqs.find(r => r.id === id); if (found) setOpenReq(found); else toast?.error(`REQ-${id} is too old to show here`) }} />
      ) : <>
      {isOfficeView && <div className="req-office-views" role="group" aria-label="Office request views">
        <button type="button" className={`btn ${effectiveOfficeScope === 'incoming' ? 'btn-primary' : 'btn-secondary'}`} aria-pressed={effectiveOfficeScope === 'incoming'} onClick={() => changeOfficeScope('incoming')}>Incoming to Office</button>
        <button type="button" className={`btn ${effectiveOfficeScope === 'sent' ? 'btn-primary' : 'btn-secondary'}`} aria-pressed={effectiveOfficeScope === 'sent'} onClick={() => changeOfficeScope('sent')}>Sent by Office</button>
        {isAdminView && <button type="button" className={`btn ${effectiveOfficeScope === 'all' ? 'btn-primary' : 'btn-secondary'}`} aria-pressed={effectiveOfficeScope === 'all'} onClick={() => changeOfficeScope('all')}>All departments</button>}
      </div>}
      {(isAdminView || isOfficeView) && <Filters />}

      {isAdminView && (
      <div className="req-toolbar">
        {isAdminView && (
          <div className="req-stat-strip" style={{ margin: 0 }}>
            <StatChip variant="total" label="Shown" value={filteredReqs.length} />
            <StatChip variant="pending" label="Pending" value={pending.length} />
            <StatChip variant="progress" label="In Progress" value={active.length} />
            <StatChip variant="urgent" label="Urgent" value={filteredReqs.filter(r => r.priority === 'urgent').length} />
            <StatChip variant="item" label="Item" value={filteredReqs.filter(r => (r.request_kind || 'item') === 'item').length} />
            <StatChip variant="service" label="Service" value={filteredReqs.filter(r => r.request_kind === 'service').length} />
          </div>
        )}
      </div>
      )}

      {isAdminView && (
        <div className="req-toolbar">
          <div className="request-summary-strip" style={{ margin: 0 }}>
            <label className="bulk-select-label">
              <input
                type="checkbox"
                checked={visibleReqs.length > 0 && visibleReqs.every(req => selected.has(req.id))}
                onChange={() => toggleVisibleSelection(visibleReqs)}
              />
              Select visible
            </label>
            <span className="req-selected-count">{selected.size} selected</span>
          </div>
          <select className="form-select" value={bulkStatus} onChange={e => setBulkStatus(e.target.value)}>
            <option value="">Bulk status/action...</option>
            <option value="pending">Pending</option>
            <option value="progress">In Progress</option>
            <option value="fulfilled">Fulfilled</option>
            {canArchive && <option value="archived">Archive</option>}
            {canTrash && <option value="trash">Move to Trash</option>}
            {canPermanentDelete && <option value="permanent_deleted">Permanent Delete</option>}
          </select>
          <button className="btn btn-primary" onClick={applyBulkStatus} disabled={!bulkStatus || selected.size === 0 || updating.bulk}>Apply</button>
        </div>
      )}

      {!filteredReqs.length && view !== 'sent' && (
        <div className="empty-state">
          <div className="empty-title">No matching requests</div>
          <div className="empty-sub">Adjust the filters to see more requests</div>
        </div>
      )}
      {view === 'sent' && !sentReqs.length && (
        <div className="empty-state">
          <div className="empty-title">No sent requests</div>
          <div className="empty-sub">Requests created by your department will appear here</div>
        </div>
      )}

      {(!isAdminView || view === 'active') && (
        <>
          {view === 'active' && (
            <>
              <Section label="Pending" items={pending} />
              <Section label="In Progress" items={active} />
            </>
          )}
        </>
      )}
      {view === 'finished' && <Section label="Finished Orders" items={finishedOrders} />}
      {(view === 'fulfilled' || (!isAdminView && view !== 'finished')) && <Section label="Fulfilled" items={done} />}
      {view === 'fulfilled' && <Section label="Declined" items={declinedReqs} />}
      {!isAdminView && view === 'sent' && (
        <>
          <Section label="Sent - Still Open" items={sentCurrent} />
          <Section label="Sent - Fulfilled" items={sentDone} />
          <Section label="Sent - Declined" items={sentDeclined} />
        </>
      )}
      {isAdminView && view === 'archived' && <Section label="Archived" items={archived} />}
      {isAdminView && view === 'trash' && <Section label="Trash" items={trash} />}
      {isAdminView && !visibleReqs.length && filteredReqs.length > 0 && (
        <div className="empty-state">
          <div className="empty-title">{view === 'active' ? 'No current requests' : view === 'finished' ? 'No finished orders' : view === 'fulfilled' ? 'No fulfilled requests' : view === 'archived' ? 'No archived requests' : 'Trash is empty'}</div>
          <div className="empty-sub">Change the view above to see other requests</div>
        </div>
      )}
      {!isAdminView && view !== 'sent' && !visibleReqs.length && filteredReqs.length > 0 && (
        <div className="empty-state">
          <div className="empty-title">{view === 'finished' ? 'No finished orders' : view === 'fulfilled' ? 'No fulfilled incoming requests' : 'No current incoming requests'}</div>
          <div className="empty-sub">Use Sent to track requests your department created</div>
        </div>
      )}

      </>}
      <Drawer />
      </div>
      </div>
    </div>
  )
}
