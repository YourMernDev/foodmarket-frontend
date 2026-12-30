import { cutInstructions, isWeightLine, packedLine, trayRange as parseTrayLimits, weightPlan } from '../packedPrices.js'
import { appPath } from '../frontEnd.js'
import DateRangePicker from './DateRangePicker.jsx'
import { useState, useCallback, useRef, useEffect } from 'react'
import {
  API_BASE, updateOrderStatus, updateFulfillmentStatus, sendOrderPrices, fetchOrderNotes, postOrderNote, deleteOrderNote, editOrderNote,
  fetchOrderSubstitutions, markOrderItemSubstitution, fetchSubstitutionSuggestions, selectOrderSubstitute, fetchInventoryProducts,
  fetchAllSubstitutions, completeOrderSubstitution, cancelOrderSubstitution,
} from '../api.js'
import ConfirmModal from './ConfirmModal.jsx'
import BarcodeScanner from './BarcodeScanner.jsx'
import PricePopup from './PricePopup.jsx'
import RowActionsMenu from './RowActionsMenu.jsx'
import { useToast } from './Toast.jsx'
import { parseBarcode, matchBarcodeToItem, useHardwareScanBuffer } from '../barcode.js'

function parseTrayRange(selections) {
  if (!selections?.length) return null
  for (const s of selections) {
    const text = `${s.label || ''} ${s.value || ''}`
    const match = text.match(/(\d+\.?\d*)\s*[-–]\s*(\d+\.?\d*)\s*lb/i)
    if (match) return { min: parseFloat(match[1]), max: parseFloat(match[2]) }
  }
  return null
}

const FULFILL_NEXT = { pending: 'in-progress', 'in-progress': 'ready', ready: 'done' }
const FULFILL_LABELS = { pending: 'Start Fulfillment', 'in-progress': 'Mark Ready', ready: 'Complete' }
const FULFILL_BADGE = { pending: 'badge-new', 'in-progress': 'badge-progress', ready: 'badge-ready', done: 'badge-done' }
const FULFILL_STATUS = { pending: 'Pending', 'in-progress': 'In Progress', ready: 'Ready', done: 'Done' }

const WC_BADGE = { 'on-hold': 'badge-new', processing: 'badge-progress', completed: 'badge-done', cancelled: 'badge-done', refunded: 'badge-done', failed: 'badge-done', pending: 'badge-new', 'checkout-draft': 'badge-new' }
const WC_STATUS = { 'on-hold': 'On Hold', processing: 'Processing', completed: 'Completed', cancelled: 'Cancelled', refunded: 'Refunded', failed: 'Failed', pending: 'Pending Payment', 'checkout-draft': 'Draft' }

const BADGE = { ...WC_BADGE, ...FULFILL_BADGE, new: 'badge-new', progress: 'badge-progress', archived: 'badge-done', trash: 'badge-done' }
const STATUS = { ...WC_STATUS, ...FULFILL_STATUS, new: 'New Order', progress: 'In Progress', archived: 'Archived', trash: 'Trash' }
const PARTIAL_REASONS = ['Out of Stock', 'Damaged', 'Not Available', 'Other']
const MEAT_KEYWORDS = ['beef', 'chicken', 'lamb', 'goat', 'veal', 'mutton', 'shawarma', 'steak', 'tenderloin', 'chops', 'kabab']

function isToday(value) {
  if (!value) return false
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return false
  const now = new Date()
  return date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
}

function completedAt(order) {
  return order.completed_at || order.fulfillment_data?.fulfilled_at_local || order.local_status_updated_at || order.date_modified || order.date_created
}

function formatOrderDate(value) {
  if (!value) return 'N/A'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'N/A'
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
}

function orderMeta(order, keys) {
  const meta = Array.isArray(order.meta_data) ? order.meta_data : []
  const normalized = keys.map(key => key.toLowerCase())
  const found = meta.find(item => {
    const key = String(item.key || '').toLowerCase()
    const display = String(item.display_key || '').toLowerCase()
    return normalized.some(wanted => key.includes(wanted) || display.includes(wanted))
  })
  return found?.display_value || found?.value || ''
}

function deliverySummary(order) {
  const date = orderMeta(order, ['delivery_date', 'delivery date', 'pickup_date', 'pickup date', 'local delivery'])
  const time = orderMeta(order, ['delivery_time', 'delivery time', 'pickup_time', 'pickup time', 'select delivery time'])
  const method = order.shipping_lines?.[0]?.method_title || order.shipping_method_title || orderMeta(order, ['delivery_type', 'delivery type', 'pickup', 'delivery'])
  return [method, date, time].filter(Boolean).join(' | ') || 'Not set'
}

function money(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return value ? `$${value}` : '-'
  return `$${n.toFixed(2)}`
}

// Authoritative classification comes from the server (enrichCachedOrder /
// resolvePricingModeForSkus in index.php), resolved against the Markt POS
// product record's canonical 02-prefix scale barcode + portal override —
// plus items with no SKU that are sold by the tray ("2-3 lb"). See item.weight_based.
function isWeightBasedOrderItem(order, item) {
  return isWeightLine(item)
}

function itemKey(item, index) {
  return `${item.id || item.product_id || item.name}_${index}`
}

function getFulfilledQty(order, key) {
  const packages = order.fulfillment_data?.packages?.[key] || []
  return packages.reduce((sum, pkg) => sum + (Number(pkg.weight) || 0), 0)
}

function downloadOrdersCsv(orders, cols) {
  const header = []
  if (cols.order) header.push('Order #', 'Customer')
  if (cols.date) header.push('Date')
  if (cols.status) header.push('Status')
  if (cols.delivery) header.push('Delivery / Pickup')
  if (cols.items) header.push('Items')
  if (cols.total) header.push('Total')
  if (cols.origin) header.push('Origin')
  header.push('Customer Note', 'Phone', 'Email', 'Shipping Address', 'Line Items')

  const csvRows = [header, ...orders.map(o => {
    const row = []
    if (cols.order) { row.push(o.number || o.id, o.customerName || 'Guest') }
    if (cols.date) row.push(o.date_created ? new Date(o.date_created).toLocaleDateString() : '')
    if (cols.status) row.push(o.status || '')
    if (cols.delivery) row.push(deliverySummary(o))
    if (cols.items) row.push(Math.round((o.line_items || []).reduce((s, i) => s + (i.quantity || 1), 0)))
    if (cols.total) row.push(o.total || '')
    if (cols.origin) row.push(o.created_via || o.source || '')
    row.push(o.customer_note || '', o.customer_phone || '', o.customer_email || '', o.shipping_address || '')
    row.push((o.line_items || []).map(i => {
      let s = `${i.name} ×${i.quantity}`
      if (i.selections?.length) s += ` [${i.selections.map(sel => `${sel.label}: ${sel.value}`).join(', ')}]`
      return s
    }).join('; '))
    return row
  })]

  const csv = csvRows.map(row => row.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `orders-export-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

async function loadLogoForPdf() {
  try {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.src = appPath('/logo.png')
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject })
    const canvas = document.createElement('canvas')
    canvas.width = img.width; canvas.height = img.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    return canvas.toDataURL('image/png')
  } catch { return null }
}

async function downloadOrdersPdf(orders, cols) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const margin = 14
  const usableW = pageW - margin * 2
  const logoData = await loadLogoForPdf()

  const allCols = [
    { key: 'order', label: 'ORDER', w: 30 },
    { key: 'customer', label: 'CUSTOMER', w: 45 },
    { key: 'date', label: 'DATE', w: 30 },
    { key: 'status', label: 'STATUS', w: 28 },
    { key: 'delivery', label: 'DELIVERY / PICKUP', w: 55 },
    { key: 'items', label: 'ITEMS', w: 18 },
    { key: 'total', label: 'TOTAL', w: 24 },
    { key: 'origin', label: 'ORIGIN', w: 26 },
  ]
  const visCols = allCols.filter(c => c.key === 'customer' ? cols.order : cols[c.key])
  const totalBase = visCols.reduce((s, c) => s + c.w, 0)
  const scale = usableW / totalBase
  visCols.forEach(c => { c.w = c.w * scale })

  function drawWatermark() {
    doc.saveGraphicsState()
    doc.setGState(new doc.GState({ opacity: 0.06 }))
    doc.setFont('times', 'bold')
    doc.setFontSize(60)
    doc.setTextColor(4, 75, 84)
    const cx = pageW / 2
    const cy = pageH / 2
    doc.text('INTERNATIONAL FOOD MARKET', cx, cy, { align: 'center', angle: 35 })
    doc.restoreGraphicsState()
  }

  function drawHeader() {
    // White logo strip
    if (logoData) {
      doc.setFillColor(255, 255, 255)
      doc.rect(0, 0, pageW, 18, 'F')
      try { doc.addImage(logoData, 'PNG', margin, 2, 35, 14) } catch {}
      doc.setFont('times', 'normal')
      doc.setFontSize(9)
      doc.setTextColor(100, 100, 100)
      doc.text(`Exported ${new Date().toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })}`, pageW - margin, 11, { align: 'right' })
    }
    // Dark header bar
    const headerY = logoData ? 18 : 0
    doc.setFillColor(4, 75, 84)
    doc.rect(0, headerY, pageW, 22, 'F')
    doc.setFillColor(22, 194, 163)
    doc.rect(0, headerY + 22, pageW, 3, 'F')
    doc.setFont('times', 'bold')
    doc.setFontSize(18)
    doc.setTextColor(255, 255, 255)
    doc.text('Online Orders', margin, headerY + 15)
    if (!logoData) {
      doc.setFont('times', 'normal')
      doc.setFontSize(10)
      doc.setTextColor(194, 228, 222)
      doc.text(`Exported ${new Date().toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })}`, pageW - margin, headerY + 15, { align: 'right' })
    }
  }

  drawHeader()
  let y = logoData ? 50 : 36

  // Table header
  doc.setFillColor(4, 75, 84)
  doc.rect(margin, y, usableW, 10, 'F')
  doc.setFont('times', 'bold')
  doc.setFontSize(8)
  doc.setTextColor(255, 255, 255)
  let x = margin
  visCols.forEach(c => { doc.text(c.label, x + 2, y + 7); x += c.w })
  y += 10

  doc.setFont('times', 'normal')
  doc.setFontSize(8)

  orders.forEach((o, idx) => {
    if (y + 8 > pageH - 12) {
      doc.addPage()
      drawWatermark()
      drawHeader()
      y = 36
      doc.setFillColor(4, 75, 84)
      doc.rect(margin, y, usableW, 10, 'F')
      doc.setFont('times', 'bold')
      doc.setFontSize(8)
      doc.setTextColor(255, 255, 255)
      x = margin
      visCols.forEach(c => { doc.text(c.label, x + 2, y + 7); x += c.w })
      y += 10
      doc.setFont('times', 'normal')
    }

    if (idx % 2 === 0) {
      doc.setFillColor(245, 247, 250)
      doc.rect(margin, y, usableW, 8, 'F')
    }

    doc.setTextColor(30, 30, 30)
    x = margin
    const itemCount = Math.round((o.line_items || []).reduce((s, i) => s + (i.quantity || 1), 0))
    const vals = {
      order: `#${o.number || o.id}`,
      customer: o.customerName || 'Guest',
      date: o.date_created ? new Date(o.date_created).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '',
      status: o.status || '',
      delivery: deliverySummary(o),
      items: String(itemCount),
      total: `$${Number(o.total || 0).toFixed(2)}`,
      origin: o.created_via || o.source || '',
    }
    visCols.forEach(c => {
      const text = String(vals[c.key] || '').slice(0, 40)
      doc.text(text, x + 2, y + 5.5)
      x += c.w
    })
    y += 8
  })

  doc.save(`orders-export-${new Date().toISOString().slice(0, 10)}.pdf`)
}

// Local date: toISOString() is UTC, so evening "Today" / week ranges were a day ahead.
function toDateStr(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
function quickDates() {
  const today = new Date()
  const dow = today.getDay()
  const thisWeekStart = new Date(today); thisWeekStart.setDate(today.getDate() - dow)
  const thisWeekEnd = new Date(thisWeekStart); thisWeekEnd.setDate(thisWeekStart.getDate() + 6)
  const lastWeekStart = new Date(thisWeekStart); lastWeekStart.setDate(thisWeekStart.getDate() - 7)
  const lastWeekEnd = new Date(thisWeekStart); lastWeekEnd.setDate(thisWeekStart.getDate() - 1)
  const thisMonthStart = new Date(today.getFullYear(), today.getMonth(), 1)
  const lastMonthStart = new Date(today.getFullYear(), today.getMonth() - 1, 1)
  const lastMonthEnd = new Date(today.getFullYear(), today.getMonth(), 0)
  const last2Weeks = new Date(today); last2Weeks.setDate(today.getDate() - 13)
  return [
    { label: 'Today', from: toDateStr(today), to: toDateStr(today) },
    { label: 'This Week', from: toDateStr(thisWeekStart), to: toDateStr(thisWeekEnd) },
    { label: 'Last Week', from: toDateStr(lastWeekStart), to: toDateStr(lastWeekEnd) },
    { label: 'Last 2 Weeks', from: toDateStr(last2Weeks), to: toDateStr(today) },
    { label: 'This Month', from: toDateStr(thisMonthStart), to: toDateStr(today) },
    { label: 'Last Month', from: toDateStr(lastMonthStart), to: toDateStr(lastMonthEnd) },
  ]
}

export default function OrdersTab({ orders, dept, access, token, loading, onRefresh, allWooOrders, allWooLoading, allWooProgress, onLoadAllWoo, jumpSignal }) {
  const toast = useToast()
  const [updating, setUpdating] = useState({})
  const [view, setView] = useState('active')
  const [selected, setSelected] = useState(() => new Set())
  const [bulkStatus, setBulkStatus] = useState('')
  const [confirm, setConfirm] = useState(null)
  const [search, setSearch] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [activeQuick, setActiveQuick] = useState('')
  const [page, setPage] = useState(1)
  const perPage = 30
  const [typeFilter, setTypeFilter] = useState('all')
  const [showScanner, setShowScanner] = useState(false)
  const [globalScanToast, setGlobalScanToast] = useState(null)
  const [colMenu, setColMenu] = useState(false)
  const [cols, setCols] = useState({ order: true, date: true, status: true, delivery: true, items: true, total: true, origin: true, wcStatus: true })
  const [selectedOrderId, setSelectedOrderId] = useState(null)
  const [fulfillProgress, setFulfillProgress] = useState({})
  const [filtersOpen, setFiltersOpen] = useState(() => localStorage.getItem('orvion_orders_filters_open') !== 'false')
  useEffect(() => { localStorage.setItem('orvion_orders_filters_open', String(filtersOpen)) }, [filtersOpen])
  function toggleCol(key) { setCols(prev => ({ ...prev, [key]: !prev[key] })) }

  const [subFeed, setSubFeed] = useState([])
  const refreshSubFeed = useCallback(() => {
    fetchAllSubstitutions(token).then(rows => setSubFeed(Array.isArray(rows) ? rows : []))
  }, [token])
  useEffect(() => { refreshSubFeed() }, [refreshSubFeed])
  const subActiveCount = subFeed.filter(s => s.status === 'pending' || s.status === 'selected').length

  // "Out of Stock" no longer opens a drawer — it hands the full substitution
  // record (order id, WC order id, order number, line item id, product id,
  // sku, upc, name, quantity, price, department id/name — everything already
  // on the record) to the existing Substitutions tab and switches to it.
  const [focusedSubstitution, setFocusedSubstitution] = useState(null)
  function navigateToSubstitution(context) {
    setFocusedSubstitution(context)
    setView('substitutions')
    setPage(1)
    refreshSubFeed()
  }

  useEffect(() => {
    if (!jumpSignal) return
    if (jumpSignal.view) { setView(jumpSignal.view); setPage(1) }
    if (jumpSignal.typeFilter) { setTypeFilter(jumpSignal.typeFilter); setPage(1) }
  }, [jumpSignal])

  function handleGlobalScan(code) {
    const parsed = parseBarcode(code)
    if (!parsed) return

    // If an order is open in the side panel, check it first
    if (selectedOrderId) {
      const openOrder = visibleOrders.find(o => o.id === selectedOrderId)
      if (openOrder) {
        const match = matchBarcodeToItem(parsed, openOrder.line_items || [])
        if (match) {
          setSelectedOrderId(openOrder.id)
          return
        }
      }
    }

    // Otherwise search all orders
    for (const o of visibleOrders) {
      const match = matchBarcodeToItem(parsed, o.line_items || [])
      if (match) {
        setGlobalScanToast({ type: 'match', message: `✓ ${match.item.name} — Order #${o.number || o.id}`, key: Date.now() })
        setTimeout(() => setGlobalScanToast(null), 4000)
        return
      }
    }
    setGlobalScanToast({ type: 'mismatch', message: `No match for barcode ${code}`, key: Date.now() })
    setTimeout(() => setGlobalScanToast(null), 4000)
  }

  const showConfirm = useCallback((message, onConfirm, danger = false) => {
    setConfirm({ message, onConfirm, danger })
  }, [])
  const canViewHistory = access?.has('onlineOrders.viewHistory') || access?.has('*')
  const canArchive = access?.has('onlineOrders.archive')
  const canTrash = access?.has('onlineOrders.trash')
  const canPermanentDelete = access?.has('onlineOrders.permanentDelete') || access?.has('*')
  const canDelete = canArchive || canTrash || canPermanentDelete
  const canFulfillOrders = access?.has('onlineOrders.fulfill') || access?.has('*')
  const canUpdateStatus = access?.has('onlineOrders.updateStatus') || access?.has('*')
  // The server needs onlineOrders.fulfill for any fulfilment step, so Make Active
  // and the bulk steps (both change status AND fulfilment) need the two together.
  const canChangeSteps = canUpdateStatus && canFulfillOrders
  const canViewTotal = access?.has('onlineOrders.viewTotal') || access?.has('*')
  // Per-item prices show independently of the order grand total. Anyone who can
  // see the total can still see item prices (no regression); the dedicated
  // permission lets staff see item prices WITHOUT seeing the order total.
  const canViewItemPrice = canViewTotal || access?.has('onlineOrders.viewItemPrice')
  const canViewCustomer = access?.has('onlineOrders.viewCustomer') || access?.has('*')
  const canViewAllTypes = access?.has('onlineOrders.viewAll') || access?.has('*')
  const canViewDelivery = canViewAllTypes || access?.has('onlineOrders.viewDelivery')
  const canViewPickup = canViewAllTypes || access?.has('onlineOrders.viewPickup')
  const canViewShipping = canViewAllTypes || access?.has('onlineOrders.viewShipping')
  const visibleTypes = [
    canViewDelivery || canViewPickup || canViewShipping || canViewAllTypes ? ['all', 'All Orders'] : null,
    canViewDelivery ? ['delivery', 'Delivery'] : null,
    canViewPickup ? ['pickup', 'Pickup'] : null,
    canViewShipping ? ['shipping', 'Shipping'] : null,
  ].filter(Boolean)

  function saveProgress(orderId, checkedItems, packages, scanCounts, manualPrices) {
    setFulfillProgress(prev => ({ ...prev, [orderId]: { checkedItems: [...checkedItems], packages, scanCounts, manualPrices } }))
  }

  // All Woo is its own list in Dashboard, so reload it too or the ticket keeps its old state.
  function refreshAfterChange() {
    onRefresh()
    if (view === 'all-woo') onLoadAllWoo()
  }

  async function advanceFulfillment(order, details = {}) {
    const nextStatus = details.fulfillment_status || FULFILL_NEXT[order.fulfillment_status || 'pending']
    if (!nextStatus) return
    setUpdating(u => ({ ...u, [order.id]: true }))
    const res = await updateFulfillmentStatus(token, order.id, nextStatus, details)
    if (!res.ok) toast?.error(`Couldn't update order ${order.number || order.id}. Your access level may not allow it.`)
    refreshAfterChange()
    setUpdating(u => ({ ...u, [order.id]: false }))
  }

  function moveOrder(order, status, label) {
    showConfirm(`${label} Order ${order.number || order.id}?`, async () => {
      setConfirm(null)
      setUpdating(u => ({ ...u, [order.id]: true }))
      const res = await updateOrderStatus(token, order.id, status)
      if (!res.ok) toast?.error(`Couldn't update order ${order.number || order.id}. Your access level may not allow it.`)
      refreshAfterChange()
      setUpdating(u => ({ ...u, [order.id]: false }))
    }, status === 'permanent_deleted')
  }

  const lastSelectedRef = useRef(null)

  function toggleSelected(id, e) {
    if (e?.shiftKey && lastSelectedRef.current !== null && lastSelectedRef.current !== id) {
      const ids = pagedOrders.map(o => o.id)
      const from = ids.indexOf(lastSelectedRef.current)
      const to = ids.indexOf(id)
      if (from !== -1 && to !== -1) {
        const start = Math.min(from, to)
        const end = Math.max(from, to)
        const wasSelected = selected.has(lastSelectedRef.current)
        setSelected(prev => {
          const next = new Set(prev)
          for (let i = start; i <= end; i++) {
            wasSelected ? next.add(ids[i]) : next.delete(ids[i])
          }
          return next
        })
        lastSelectedRef.current = id
        return
      }
    }
    lastSelectedRef.current = id
    setSelected(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  function toggleVisibleSelection(items) {
    setSelected(prev => {
      const next = new Set(prev)
      const allVisibleSelected = items.every(order => next.has(order.id))
      items.forEach(order => allVisibleSelected ? next.delete(order.id) : next.add(order.id))
      return next
    })
  }

  function applyBulkStatus() {
    if (!bulkStatus || selected.size === 0) return
    const selectedOrders = (view === 'all-woo' ? allWoo : availableOrders).filter(order => selected.has(order.id))
    showConfirm(`Update ${selectedOrders.length} selected order${selectedOrders.length === 1 ? '' : 's'}?`, async () => {
      setConfirm(null)
      setUpdating(u => ({ ...u, bulk: true }))
      // Board lanes follow the fulfilment step; archive/trash/delete are order statuses.
      const results = await Promise.all(selectedOrders.map(order => bulkStatus in BULK_FULFILLMENT
        ? updateFulfillmentStatus(token, order.id, BULK_FULFILLMENT[bulkStatus])
        : updateOrderStatus(token, order.id, bulkStatus)))
      const failed = results.filter(r => !r.ok).length
      if (failed) toast?.error(`${failed} of ${results.length} orders couldn't be updated. Your access level may not allow it.`)
      setSelected(new Set())
      setBulkStatus('')
      refreshAfterChange()
      setUpdating(u => ({ ...u, bulk: false }))
    })
  }

  const availableOrders = orders.filter(o => o.status !== 'permanent_deleted')
  function isActiveOrder(o) {
    const fs = o.fulfillment_status
    if (fs === 'done' || isClosedOrder(o)) return false
    // on-hold: everyone; processing: managers/owners only
    if (o.wc_status === 'on-hold' && fs !== 'done') return true
    if (o.wc_status === 'processing' && fs !== 'done' && (canViewAllTypes || canUpdateStatus)) return true
    // Manually activated: has a DB row with pending/in-progress/ready
    if (fs && ['pending', 'in-progress', 'ready'].includes(fs)) return true
    return false
  }
  const active = availableOrders.filter(isActiveOrder)
  const fulfilledToday = availableOrders.filter(o => o.fulfillment_status === 'done' && !isClosedOrder(o) && isToday(completedAt(o)))
  const history = availableOrders.filter(o => o.fulfillment_status === 'done' && !isClosedOrder(o) && !isToday(completedAt(o)))
  const allWoo = canUpdateStatus ? (allWooOrders || availableOrders) : []
  const archived = availableOrders.filter(o => o.status === 'archived')
  const trash = availableOrders.filter(o => o.status === 'trash' || o.status === 'deleted')

  function openOrderFromSubstitution(orderId) {
    // Only views this access level has on the rail; Archived/Trash/History stay closed otherwise.
    const targets = [
      ['active', active],
      ['today', fulfilledToday],
      canViewHistory && ['history', history],
      canArchive && ['archived', archived],
      (canTrash || canPermanentDelete) && ['trash', trash],
      canUpdateStatus && ['all-woo', allWoo],
    ].filter(Boolean)
    const target = targets.find(([, list]) => list.some(o => String(o.id) === String(orderId)))
    if (!target) {
      toast?.error('This order isn\'t available to your access level.')
      return
    }
    setView(target[0])
    setSelectedOrderId(orderId)
    setPage(1)
    setSearch('')
    setDateFrom('')
    setDateTo('')
    setActiveQuick('')
    setTypeFilter('all')
  }

  const baseOrders = view === 'active' ? active : view === 'today' ? fulfilledToday : view === 'history' ? history : view === 'all-woo' ? allWoo : view === 'archived' ? archived : view === 'substitutions' ? [] : trash
  const typeCounts = { all: baseOrders.length, delivery: 0, pickup: 0, shipping: 0 }
  baseOrders.forEach(o => { if (typeCounts[o._orderType] !== undefined) typeCounts[o._orderType]++ })
  let visibleOrders = baseOrders

  if (typeFilter !== 'all') visibleOrders = visibleOrders.filter(o => o._orderType === typeFilter)
  if (dateFrom) visibleOrders = visibleOrders.filter(o => (o.date_created || '').slice(0, 10) >= dateFrom)
  if (dateTo) visibleOrders = visibleOrders.filter(o => (o.date_created || '').slice(0, 10) <= dateTo)
  if (search.trim()) {
    const q = search.trim().toLowerCase()
    visibleOrders = visibleOrders.filter(o =>
      (o.customerName || '').toLowerCase().includes(q) ||
      String(o.number || o.id).includes(q) ||
      (o.itemsSummary || '').toLowerCase().includes(q)
    )
  }

  const totalFiltered = visibleOrders.length
  const totalPages = Math.max(1, Math.ceil(totalFiltered / perPage))
  const safePage = Math.min(page, totalPages)
  const pagedOrders = visibleOrders.slice((safePage - 1) * perPage, safePage * perPage)

  if (!availableOrders.length && loading) return (
    <div className="empty-state">
      <div className="empty-icon"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="spin"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg></div>
      <div className="empty-title">Loading orders...</div>
      <div className="empty-sub">Fetching from WooCommerce</div>
    </div>
  )

  if (!availableOrders.length && !loading) return (
    <div className="empty-state">
      <div className="empty-icon"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg></div>
      <div className="empty-title">No orders right now</div>
      <div className="empty-sub">New orders will appear here automatically</div>
    </div>
  )

  const selectedOrder = visibleOrders.find(o => o.id === selectedOrderId) || null

  function changeView(next) {
    setView(next)
    setPage(1)
    if (next === 'all-woo' && !allWooOrders && !allWooLoading) onLoadAllWoo()
    if (next === 'substitutions') refreshSubFeed()
  }

  const railIcon = d => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
  const railTiles = [
    { id: 'active', label: 'Current', count: active.length, big: true },
    canUpdateStatus && { id: 'all-woo', label: 'All Woo', count: allWoo.length, icon: railIcon(<><path d="M3 7h18M3 12h18M3 17h18" /></>) },
    (canFulfillOrders || canUpdateStatus) && { id: 'substitutions', label: 'Subs', count: subActiveCount, icon: railIcon(<><path d="M7 4L3 8l4 4" /><path d="M3 8h13a4 4 0 0 1 0 8h-2" /><path d="M17 20l4-4-4-4" /></>) },
    { id: 'today', label: 'Today', count: fulfilledToday.length, icon: railIcon(<><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.5 2.5L16 9.5" /></>) },
    canViewHistory && { id: 'history', label: 'History', count: history.length, icon: railIcon(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>) },
    canArchive && { id: 'archived', label: 'Archived', count: archived.length, icon: railIcon(<><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4" /></>) },
    (canTrash || canPermanentDelete) && { id: 'trash', label: 'Trash', count: trash.length, icon: railIcon(<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />) },
  ].filter(Boolean)

  // Current orders are split into lanes by fulfilment step; every other view
  // is one lane. Lane colour matches the ticket headers inside it.
  const viewTitle = view === 'active' ? 'Current Orders' : view === 'today' ? 'Fulfilled Today' : view === 'history' ? 'Order History' : view === 'all-woo' ? 'All WooCommerce Orders' : view === 'archived' ? 'Archived Orders' : 'Trash'
  const lanes = view === 'active'
    ? [
        { label: 'Pending', tone: 'new', items: pagedOrders.filter(o => orderTone(o) === 'new') },
        { label: 'In Progress', tone: 'progress', items: pagedOrders.filter(o => orderTone(o) === 'progress') },
        { label: 'Ready', tone: 'ready', items: pagedOrders.filter(o => orderTone(o) === 'ready') },
      ]
    : [{ label: viewTitle, tone: view === 'all-woo' ? 'new' : 'done', items: pagedOrders }]

  return (
    <div className={`orders-kds-page${selectedOrder ? ' has-order-drawer' : ''}`}>
      {confirm && (
        <ConfirmModal
          message={confirm.message}
          danger={confirm.danger}
          confirmLabel={confirm.danger ? 'Delete' : 'Yes, proceed'}
          onConfirm={confirm.onConfirm}
          onCancel={() => setConfirm(null)}
        />
      )}
      {showScanner && <BarcodeScanner onScan={handleGlobalScan} onClose={() => setShowScanner(false)} allowUpload />}
      {globalScanToast && <div key={globalScanToast.key} className={`scan-result ${globalScanToast.type}`}>{globalScanToast.message}</div>}
      <div className="req-kds-shell">
      <nav className="req-rail orders-rail" aria-label="Order views">
        {railTiles.map(t => (
          <button key={t.id} type="button" className={`req-rail-tile${view === t.id ? ' active' : ''}`} onClick={() => changeView(t.id)} aria-pressed={view === t.id}>
            {t.big
              ? <span className="req-rail-big">{t.count}</span>
              : <span className="req-rail-icon">{t.icon}{t.count > 0 && <span className="req-rail-badge">{t.count}{t.id === 'all-woo' && allWooLoading ? '+' : ''}</span>}</span>}
            <span className="req-rail-label">{t.label}</span>
          </button>
        ))}
      </nav>
      <div className="req-kds-main">
      <div className="orders-kds-toolbar">
        <button type="button" className="btn btn-secondary" onClick={() => setFiltersOpen(v => !v)} aria-expanded={filtersOpen}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ transform: filtersOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}><path d="M6 9l6 6 6-6"/></svg>
          {filtersOpen ? 'Hide filters' : 'Filters'}
        </button>
        {canFulfillOrders && <button type="button" className="btn btn-secondary" onClick={() => setShowScanner(true)}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 8v8M9 8v8M12 8v8M15 8v8M17 8v8"/></svg>
          Scan
        </button>}
        <span className="orders-kds-toolbar-spacer" />
        <button type="button" className="btn btn-secondary" onClick={() => { const data = selected.size > 0 ? visibleOrders.filter(o => selected.has(o.id)) : visibleOrders; downloadOrdersCsv(data, cols) }}>
          Export CSV {selected.size > 0 ? `(${selected.size})` : ''}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => { const data = selected.size > 0 ? visibleOrders.filter(o => selected.has(o.id)) : visibleOrders; downloadOrdersPdf(data, cols) }}>
          Export PDF {selected.size > 0 ? `(${selected.size})` : ''}
        </button>
      </div>

      {filtersOpen && view !== 'substitutions' && (
        <>
          <div className="orders-filter-bar">
            <div className="tc-tabs" style={{ border: 'none', padding: 0, boxShadow: 'none', background: 'transparent' }}>
              {visibleTypes.map(([key, label]) => (
                <button key={key} className={typeFilter === key ? 'active' : ''} onClick={() => { setTypeFilter(key); setPage(1) }}>
                  {label} {typeCounts[key] > 0 && <span className="orders-tab-count">{typeCounts[key]}</span>}
                </button>
              ))}
            </div>
            <div className="tc-quick-dates">
              {quickDates().map(p => (
                <button key={p.label} type="button"
                  className={`tc-quick-date-btn${activeQuick === p.label ? ' active' : ''}`}
                  onClick={() => { setDateFrom(p.from); setDateTo(p.to); setActiveQuick(p.label); setPage(1) }}
                >{p.label}</button>
              ))}
              {(dateFrom || dateTo) && (
                <button type="button" className="tc-quick-date-btn" onClick={() => { setDateFrom(''); setDateTo(''); setActiveQuick(''); setPage(1) }}>Clear</button>
              )}
            </div>
            <div className="orders-filter-row">
              <div className="drp-field"><span>Dates</span><DateRangePicker from={dateFrom} to={dateTo} onChange={(f, t) => { setDateFrom(f); setDateTo(t); setActiveQuick(''); setPage(1) }} /></div>
              <div className="orders-search-wrap">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
                <input type="text" className="form-input orders-search-input" placeholder="Search by name or order #..." value={search} onChange={e => { setSearch(e.target.value); setPage(1) }} />
                {search && <button type="button" className="orders-search-clear" onClick={() => setSearch('')}>✕</button>}
              </div>
            </div>
          </div>

          {(canChangeSteps || canDelete) && <div className="req-toolbar">
            <div className="request-summary-strip" style={{ margin: 0 }}>
              <label className="bulk-select-label">
                <input
                  type="checkbox"
                  checked={pagedOrders.length > 0 && pagedOrders.every(order => selected.has(order.id))}
                  onChange={() => toggleVisibleSelection(pagedOrders)}
                />
                Select visible
              </label>
              <span>{selected.size} selected</span>
              <select className="form-select" style={{ maxWidth: 250 }} value={bulkStatus} onChange={e => setBulkStatus(e.target.value)}>
                <option value="">Bulk status/action...</option>
                {canChangeSteps && <>
                  <option value="new">New Order</option>
                  <option value="progress">In Progress</option>
                  <option value="ready">Ready for Pickup</option>
                  <option value="done">Done</option>
                </>}
                {canArchive && <option value="archived">Archive</option>}
                {canTrash && <option value="trash">Move to Trash</option>}
                {canPermanentDelete && <option value="permanent_deleted">Permanent Delete</option>}
              </select>
              <button className="btn btn-primary" onClick={applyBulkStatus} disabled={!bulkStatus || selected.size === 0 || updating.bulk}>Apply</button>
            </div>
          </div>}
        </>
      )}

      {view === 'substitutions' ? (
        <SubstitutionsView
          subFeed={subFeed}
          orders={orders}
          allWooOrders={allWooOrders}
          canViewItemPrice={canViewItemPrice}
          token={token}
          onOpenOrder={openOrderFromSubstitution}
          onRefresh={refreshSubFeed}
          focusedSubstitution={focusedSubstitution}
          onFocusHandled={() => setFocusedSubstitution(null)}
        />
      ) : visibleOrders.length > 0 ? (
        <>
          {lanes.filter(l => l.items.length > 0).map(lane => (
            <div key={lane.label} className="kds-board" style={{ marginTop: 14 }}>
              <div className={`kds-lane-bar kds-lane-bar-${lane.tone}`}>
                <i className={`kds-lane-swatch kds-tone-${lane.tone}`} aria-hidden="true" />
                {lane.label}
                <span className="kds-lane-count">{view === 'active' ? lane.items.length : totalFiltered}</span>
              </div>
              <div className="kds-lane-cards">
                {lane.items.map(o => (
                  <OrderBoardCard
                    key={o.id}
                    order={o}
                    canViewTotal={canViewTotal}
                    showSelect={canChangeSteps || canDelete}
                    selected={selectedOrderId === o.id}
                    isSelectedForBulk={selected.has(o.id)}
                    onToggleSelected={(e) => toggleSelected(o.id, e)}
                    onClick={() => setSelectedOrderId(id => id === o.id ? null : o.id)}
                    showWooStatus={view === 'all-woo'}
                    onMakeActive={canChangeSteps ? () => advanceFulfillment(o, { fulfillment_status: 'pending' }) : null}
                    busy={!!updating[o.id]}
                  />
                ))}
              </div>
            </div>
          ))}
            {selectedOrder && (
              <>
                <div className="drawer-backdrop" onClick={() => setSelectedOrderId(null)} />
                <div className="drawer-panel req-drawer-panel orders-drawer-panel">
                  <div className="drawer-header req-drawer-header">
                    <button className="drawer-back-btn" onClick={() => setSelectedOrderId(null)}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M19 12H5M12 5l-7 7 7 7" /></svg>
                      Back
                    </button>
                    <div className="req-drawer-title">
                      <strong>#{selectedOrder.number || selectedOrder.id}</strong>
                      <span>
                        {selectedOrder.customerName || 'Online order'}
                        <span className="req-drawer-arrow" aria-hidden="true">·</span>
                        {[orderTypeLabel(selectedOrder).label, orderTypeLabel(selectedOrder).dateTime].filter(Boolean).join(' | ')}
                      </span>
                    </div>
                    <button className="drawer-close-btn" onClick={() => setSelectedOrderId(null)} aria-label="Close">×</button>
                  </div>
                  <OrderCard
                    key={selectedOrder.id}
                    order={selectedOrder}
                    dept={dept}
                    view={view}
                    token={token}
                    canViewTotal={canViewTotal}
                    canViewItemPrice={canViewItemPrice}
                    canViewCustomer={canViewCustomer}
                    canFulfillOrders={canFulfillOrders}
                    canUpdateStatus={canUpdateStatus}
                    onAdvance={advanceFulfillment}
                    onArchive={() => moveOrder(selectedOrder, 'archived', 'Archive')}
                    onTrash={() => moveOrder(selectedOrder, 'trash', 'Move to Trash')}
                    onPermanentDelete={() => moveOrder(selectedOrder, 'permanent_deleted', 'Permanently delete')}
                    canDelete={canDelete}
                    canArchive={canArchive}
                    canTrash={canTrash}
                    canPermanentDelete={canPermanentDelete}
                    selected={selected.has(selectedOrder.id)}
                    onToggleSelected={(e) => toggleSelected(selectedOrder.id, e)}
                    busy={!!updating[selectedOrder.id]}
                    savedProgress={fulfillProgress[selectedOrder.id]}
                    onProgressChange={(checkedItems, packages, scanCounts, manualPrices) => saveProgress(selectedOrder.id, checkedItems, packages, scanCounts, manualPrices)}
                    onSubstitutionChange={refreshSubFeed}
                    onPriceUpdated={onRefresh}
                    onNavigateToSubstitution={navigateToSubstitution}
                  />
                </div>
              </>
            )}
          {totalPages > 1 && (
            <div className="orders-pagination">
              <button className="orders-page-btn" disabled={safePage <= 1} onClick={() => setPage(1)}>«</button>
              <button className="orders-page-btn" disabled={safePage <= 1} onClick={() => setPage(p => p - 1)}>‹</button>
              {Array.from({ length: totalPages }, (_, i) => i + 1)
                .filter(p => p === 1 || p === totalPages || Math.abs(p - safePage) <= 2)
                .reduce((acc, p, i, arr) => {
                  if (i > 0 && p - arr[i - 1] > 1) acc.push('...')
                  acc.push(p)
                  return acc
                }, [])
                .map((p, i) => p === '...'
                  ? <span key={`dot-${i}`} className="orders-page-dots">…</span>
                  : <button key={p} className={`orders-page-btn ${p === safePage ? 'active' : ''}`} onClick={() => setPage(p)}>{p}</button>
                )}
              <button className="orders-page-btn" disabled={safePage >= totalPages} onClick={() => setPage(p => p + 1)}>›</button>
              <button className="orders-page-btn" disabled={safePage >= totalPages} onClick={() => setPage(totalPages)}>»</button>
              <span className="orders-page-info">Showing {(safePage - 1) * perPage + 1}–{Math.min(safePage * perPage, totalFiltered)} of {totalFiltered}</span>
            </div>
          )}
        </>
      ) : view === 'all-woo' && allWooLoading ? (
        <div className="empty-state">
          <div className="empty-title">Loading all orders...</div>
          <div className="empty-sub">{allWooProgress || 'Fetching from WooCommerce...'}</div>
        </div>
      ) : (
        <div className="empty-state">
          <div className="empty-title">{view === 'active' ? 'No current orders' : view === 'today' ? 'No fulfilled orders today' : view === 'history' ? 'No older order history' : view === 'all-woo' ? 'No orders found' : view === 'archived' ? 'No archived orders' : 'Trash is empty'}</div>
          <div className="empty-sub">{view === 'today' ? 'Orders completed today will stay here until tomorrow.' : view === 'history' ? 'Fulfilled orders move here after one day.' : 'Pick another view on the left to see other orders.'}</div>
        </div>
      )}
      </div>
      </div>
    </div>
  )
}

function SubstituteForm({ onSave }) {
  const [name, setName] = useState('')
  const [reason, setReason] = useState('')
  return (
    <div className="sub-form">
      <input className="sub-form-input" placeholder="Substitute item name or SKU" value={name} onChange={e => setName(e.target.value)} autoFocus />
      <input className="sub-form-input" placeholder="Reason (optional)" value={reason} onChange={e => setReason(e.target.value)} />
      <button type="button" className="sub-form-save" onClick={() => onSave(name, reason)} disabled={!name.trim()}>Save Substitute</button>
    </div>
  )
}

function PackingPanel({ order, token, canViewTotal, onClose, onAdvance, onRefresh }) {
  const lineItems = order.line_items || []
  const [packages, setPackages] = useState(order.fulfillment_data?.packages || {})
  const [checkedItems, setCheckedItems] = useState(() => new Set())
  const [scanCounts, setScanCounts] = useState({})
  const [scanToast, setScanToast] = useState(null)
  const [pricePopup, setPricePopup] = useState(null)
  const [substitutes, setSubstitutes] = useState({})
  const [subOpen, setSubOpen] = useState({})
  const scannerRef = useRef(null)
  const handleScanRef = useRef(null)
  const checkedItemsRef = useRef(checkedItems)
  checkedItemsRef.current = checkedItems
  const scanCountsRef = useRef(scanCounts)
  scanCountsRef.current = scanCounts

  function toggleSubForm(key) {
    setSubOpen(prev => ({ ...prev, [key]: !prev[key] }))
  }
  function saveSubstitute(key, name, reason) {
    if (!name.trim()) return
    setSubstitutes(prev => ({ ...prev, [key]: { name: name.trim(), reason: reason.trim() } }))
    setSubOpen(prev => ({ ...prev, [key]: false }))
    setCheckedItems(prev => { const n = new Set(prev); n.add(key); return n })
  }

  useEffect(() => {
    if (scannerRef.current) scannerRef.current.focus()
  }, [])

  useHardwareScanBuffer({
    enabled: !pricePopup,
    focusRef: scannerRef,
    onScan: code => handleScanRef.current(code),
  })

  function itemKey(item, index) { return `${item.product_id || item.id || index}_${index}` }
  function getPkgs(key) { return packages[key] || [] }
  function getTotal(key) { return getPkgs(key).reduce((sum, p) => sum + (Number(p.weight) || 0), 0) }

  function handleScan(code) {
    const parsed = parseBarcode(code)
    if (!parsed) return

    const match = matchBarcodeToItem(parsed, lineItems)
    if (!match) {
      setScanToast({ type: 'error', message: `No match for barcode: ${code}` })
      setTimeout(() => setScanToast(null), 3000)
      return
    }

    const key = itemKey(match.item, match.index)
    const item = match.item
    const weightBased = isWeightBasedOrderItem(order, item)

    if (weightBased && parsed.type === 'meat' && parsed.price) {
      const pricePerLb = parseFloat(item.price) || 0
      const weight = pricePerLb > 0 ? +(parsed.price / pricePerLb).toFixed(3) : null
      setPackages(prev => ({
        ...prev,
        [key]: [...(prev[key] || []), { weight, price: parsed.price, notes: `Scanned: ${code}`, timestamp: new Date().toISOString() }]
      }))
      setScanToast({ type: 'success', message: `${item.name} — ${weight?.toFixed(3) || '?'} lbs — $${parsed.price.toFixed(2)}` })
    } else {
      const ordered = Math.max(1, Math.round(parseFloat(item.quantity) || 1))
      const current = scanCountsRef.current[key] || 0

      if (ordered === 1) {
        if (checkedItemsRef.current.has(key)) {
          setScanToast({ type: 'error', message: `Already scanned — ordered qty satisfied: ${item.name}` })
        } else {
          setCheckedItems(prev => { const n = new Set(prev); n.add(key); return n })
          setScanCounts(prev => ({ ...prev, [key]: 1 }))
          setScanToast({ type: 'success', message: `✓ ${item.name}` })
        }
      } else {
        if (scanCountsRef.current[key] >= ordered) {
          setScanToast({ type: 'error', message: `Already scanned ${ordered}/${ordered} — ordered qty satisfied: ${item.name}` })
        } else {
          const next = current + 1
          setScanCounts(prev => ({ ...prev, [key]: next }))
          if (next === ordered) {
            setCheckedItems(prev => { const n = new Set(prev); n.add(key); return n })
            setScanToast({ type: 'success', message: `✓ ${item.name} — all ${ordered} scanned` })
          } else {
            setScanToast({ type: 'info', message: `${item.name} — ${next} of ${ordered} scanned` })
          }
        }
      }
    }
    setTimeout(() => setScanToast(null), 3000)
  }
  handleScanRef.current = handleScan

  function removePackage(key, i) {
    setPackages(prev => ({ ...prev, [key]: (prev[key] || []).filter((_, idx) => idx !== i) }))
  }

  const allDone = lineItems.every((item, index) => {
    const key = itemKey(item, index)
    const weightBased = isWeightBasedOrderItem(order, item)
    if (weightBased) return getPkgs(key).length > 0
    return checkedItems.has(key)
  })

  return (
    <div className="packing-panel-overlay" onClick={onClose}>
      <div className="packing-panel" onClick={e => e.stopPropagation()}>
        <div className="packing-panel-header">
          <div>
            <strong>Order #{order.number || order.id}</strong>
            <span className="packing-panel-customer">{order.customerName || 'Guest'}</span>
          </div>
          <div className="packing-panel-header-right">
            <div className={`packing-scanner-status ${scanToast ? scanToast.type : ''}`}>
              {scanToast ? scanToast.message : 'Ready to scan...'}
            </div>
            <button className="packing-panel-close" onClick={onClose}>✕</button>
          </div>
        </div>

        <input ref={scannerRef} className="packing-scanner-input" placeholder="Scanner active..." autoFocus />

        <div className="packing-panel-items">
          {['meat', 'grocery'].map(dept => {
            const deptItems = lineItems.map((item, index) => ({ item, index })).filter(({ item }) => dept === 'meat' ? isWeightBasedOrderItem(order, item) : !isWeightBasedOrderItem(order, item))
            if (!deptItems.length) return null
            return (
              <div key={dept}>
                <div className="packing-dept-header">
                  {dept === 'meat' ? '🥩 Meat Counter' : '🛒 Grocery'}
                </div>
                {deptItems.map(({ item, index }) => {
            const key = itemKey(item, index)
            const weightBased = isWeightBasedOrderItem(order, item)
            const pkgs = getPkgs(key)
            const total = getTotal(key)
            const requested = parseFloat(item.quantity) || 0
            const fulfilled = weightBased ? pkgs.length > 0 : checkedItems.has(key)
            const trayRange = parseTrayRange(item.selections)
            const expectedMin = trayRange ? trayRange.min * requested : null
            const expectedMax = trayRange ? trayRange.max * requested * 1.15 : null
            const totalPrice = pkgs.reduce((s, p) => s + (Number(p.price) || 0), 0)

            return (
              <div key={key} className={`packing-panel-item ${fulfilled ? 'done' : ''}`}>
                <div className="packing-panel-item-top">
                  {item.image?.src && <img src={item.image.src} alt="" className="packing-panel-img" />}
                  <div className="packing-panel-item-info">
                    <strong>{item.name}</strong>
                    <div className="packing-panel-item-meta">
                      <span>×{item.quantity}</span>
                      {canViewTotal && <span>${parseFloat(item.price || 0).toFixed(2)}/ea</span>}
                      {canViewTotal && <strong>= ${((parseFloat(item.price) || 0) * requested).toFixed(2)}</strong>}
                      {item.sku && <span>SKU: {item.sku}</span>}
                      {trayRange && <span className="fulfill-expected">{(trayRange.min * requested).toFixed(1)}–{(trayRange.max * requested).toFixed(1)} lbs</span>}
                    </div>
                    {(item.selections || []).length > 0 && (
                      <div className="packing-selections" style={{ marginTop: 4 }}>
                        {item.selections.map((s, si) => <span key={si} className="packing-selection-chip">{s.label}: {s.value}</span>)}
                      </div>
                    )}
                  </div>
                  <div className="packing-panel-item-status">
                    {fulfilled && !weightBased && (
                      <button type="button" className="fulfill-badge fulfill-badge-done fulfill-badge-btn" title="Click to uncheck"
                        onClick={() => {
                          setCheckedItems(prev => { const n = new Set(prev); n.delete(key); return n })
                          setScanCounts(prev => { const n = { ...prev }; delete n[key]; return n })
                        }}>
                        ✓ Done
                      </button>
                    )}
                    {fulfilled && weightBased && <span className="fulfill-badge fulfill-badge-done">Done</span>}
                    {!weightBased && !fulfilled && (scanCounts[key] || 0) > 0 && (
                      <span className="fulfill-badge fulfill-badge-partial">{scanCounts[key]}/{Math.max(1, Math.round(parseFloat(item.quantity) || 1))}</span>
                    )}
                  </div>
                </div>

                {pkgs.length > 0 && (
                  <div className="fulfill-packages" style={{ marginTop: 8 }}>
                    {pkgs.map((pkg, i) => (
                      <div key={i} className="fulfill-pkg">
                        <span className="fulfill-pkg-num">Tray {i + 1}</span>
                        {pkg.weight && <span>{Number(pkg.weight).toFixed(3)} lbs</span>}
                        {pkg.price && <span>${Number(pkg.price).toFixed(2)}</span>}
                        <button type="button" className="fulfill-pkg-remove" onClick={() => removePackage(key, i)}>×</button>
                      </div>
                    ))}
                    <div className="fulfill-pkg-total">
                      <span>{pkgs.length}/{requested} trays</span>
                      <span> · <strong>{total.toFixed(3)} lbs</strong></span>
                      <span> · <strong>${totalPrice.toFixed(2)}</strong></span>
                      {expectedMin != null && (
                        <span className={`fulfill-range ${total >= expectedMin && total <= expectedMax ? 'in-range' : total < expectedMin ? 'under-range' : 'over-range'}`}>
                          {total < expectedMin ? `Need ${(expectedMin - total).toFixed(2)} more` : total > expectedMax ? 'Over' : 'In range'}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {!fulfilled && (
                  <button type="button" className="fulfill-manual-btn" style={{ marginTop: 6 }} onClick={() => setPricePopup({ key, item, price: parseFloat(item.price) || 0, weight: null, mode: 'manual', weightBased })}>
                    {weightBased ? 'Enter total price' : 'Enter manually'}
                  </button>
                )}
                {substitutes[key] && (
                  <div className="sub-chip">
                    ↔ <strong>{substitutes[key].name}</strong>
                    {substitutes[key].reason && <span> — {substitutes[key].reason}</span>}
                    <button type="button" onClick={() => { setSubstitutes(prev => { const n = {...prev}; delete n[key]; return n }); setCheckedItems(prev => { const n = new Set(prev); n.delete(key); return n }) }}>✕</button>
                  </div>
                )}
                {!substitutes[key] && (
                  <button type="button" className="sub-toggle-btn" onClick={() => toggleSubForm(key)}>
                    {subOpen[key] ? 'Cancel' : '↔ Substitute'}
                  </button>
                )}
                {subOpen[key] && !substitutes[key] && (
                  <SubstituteForm onSave={(name, reason) => saveSubstitute(key, name, reason)} />
                )}
              </div>
            )
          })}
            </div>
          )
          })}
        </div>

        <div className="packing-panel-footer">
          {allDone && <button className="btn btn-primary" style={{ width: '100%' }} onClick={() => { onAdvance(order, { fulfillment_status: 'ready', packages, checkedItems: [...checkedItems], substitutes }); onClose() }}>Mark Order Ready</button>}
        </div>

        {pricePopup && <PricePopup
          {...pricePopup}
          onConfirm={(finalPrice) => {
            const { key, item, weightBased } = pricePopup
            const p = finalPrice
            const w = parseFloat(item.price) > 0 ? +(p / parseFloat(item.price)).toFixed(3) : null
            if (weightBased) {
              setPackages(prev => ({ ...prev, [key]: [...(prev[key] || []), { weight: w, price: p, notes: 'Manual entry', timestamp: new Date().toISOString() }] }))
            } else {
              setCheckedItems(prev => { const n = new Set(prev); n.add(key); return n })
            }
            setPricePopup(null)
            scannerRef.current?.focus()
          }}
          onCancel={() => { setPricePopup(null); scannerRef.current?.focus() }}
        />}
      </div>
    </div>
  )
}

// Set when the order's delivery task (Tasks → Delivery) was completed. Portal only.
function fulfillStatusText(order) {
  if (order.fulfillment_status === 'done' && order.delivered_at) return 'Delivered'
  return FULFILL_STATUS[order.fulfillment_status] || 'Pending'
}

function orderTypeLabel(order) {
  const type = order._orderType
  const dateTime = [
    orderMeta(order, ['delivery_date', 'delivery date', 'pickup_date', 'pickup date', 'local delivery']),
    orderMeta(order, ['delivery_time', 'delivery time', 'pickup_time', 'pickup time', 'select delivery time']),
  ].filter(Boolean).join(' | ')
  if (type === 'pickup') return { label: 'Pickup', color: 'var(--accent)', bold: true, dateTime }
  return { label: 'Delivery', color: 'var(--info)', bold: false, dateTime }
}

// Board view (same kitchen-display tickets as Requisitions): live "time since
// ordered" counter.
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
  return <span title="Time since ordered">{formatElapsed(now - start)}</span>
}

function formatClock(value) {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

const BOARD_ITEM_LIMIT = 4

// Icons for the order panel's Items / Notes / Customer switch.
const ORDER_TAB_ICONS = {
  items: <><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4 6h.01M4 12h.01M4 18h.01" strokeWidth="3" /></>,
  notes: <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />,
  customer: <><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></>,
}

// Item row Actions menu (RowActionsMenu) icons.
const ITEM_ACTION_ICONS = {
  outOfStock: <><circle cx="12" cy="12" r="9" /><path d="M5.6 5.6l12.8 12.8" /></>,
  price: <><path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z" /><path d="M7.5 7.5h.01" strokeWidth="3" /></>,
  email: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>,
  revert: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></>,
  substitute: <><path d="M7 4L3 8l4 4" /><path d="M3 8h13a4 4 0 0 1 4 4" /><path d="M17 20l4-4-4-4" /><path d="M21 16H8a4 4 0 0 1-4-4" /></>,
}

// Header/lane colour for an order: pending → new, in-progress, ready, done.
const BULK_FULFILLMENT = { new: 'pending', progress: 'in-progress', ready: 'ready', done: 'done' }

function isClosedOrder(order) {
  return ['archived', 'trash', 'deleted'].includes(order.status)
}

function orderTone(order) {
  const fs = order.fulfillment_status
  if (fs === 'done' || isClosedOrder(order)) return 'done'
  if (fs === 'ready') return 'ready'
  if (fs === 'in-progress') return 'progress'
  return 'new'
}

function orderLinesDone(order) {
  const checked = new Set(order.fulfillment_data?.checked_items || [])
  const packages = order.fulfillment_data?.packages || {}
  return (order.line_items || []).filter((item, i) => {
    const key = itemKey(item, i)
    return checked.has(key) || (packages[key] || []).length > 0
  }).length
}

function OrderBoardCard({ order, canViewTotal, showSelect, selected, isSelectedForBulk, onToggleSelected, onClick, showWooStatus, onMakeActive, busy }) {
  const isActive = order.wc_status === 'on-hold' || ['pending', 'in-progress', 'ready'].includes(order.fulfillment_status)
  const tone = orderTone(order)
  const closed = tone === 'done'
  const lines = order.line_items || []
  const shownLines = lines.slice(0, BOARD_ITEM_LIMIT)
  const hiddenCount = lines.length - shownLines.length
  const done = order.fulfillment_status === 'in-progress' || order.fulfillment_status === 'ready' ? orderLinesDone(order) : null
  const { dateTime } = orderTypeLabel(order)
  const type = order._orderType === 'pickup' ? 'pickup' : order._orderType === 'shipping' ? 'shipping' : 'delivery'
  const typeLabel = type === 'pickup' ? 'Pickup' : type === 'shipping' ? 'Shipping' : 'Delivery'
  return (
    <div className={`kds-card${selected ? ' selected' : ''}`} onClick={onClick} role="button" tabIndex={0} onKeyDown={e => e.key === 'Enter' && onClick()}>
      <div className={`kds-card-head kds-tone-${tone}${closed ? '' : ' kds-head-pulse'}`}>
        <div className="kds-card-row">
          <strong className="kds-card-name">{order.customerName || 'Online order'}</strong>
          <span className="kds-card-num">#{order.number || order.id}</span>
        </div>
        <div className="kds-card-row kds-card-times">
          <span>{formatClock(order.date_created)}</span>
          {closed ? <span>{order.relTime}</span> : <ElapsedTimer from={order.date_created} />}
        </div>
      </div>
      <div className="kds-card-actions">
        {showSelect
          ? <label className="kds-more kds-select" onClick={e => e.stopPropagation()}><input type="checkbox" className="item-fulfill-check" checked={isSelectedForBulk} onChange={e => onToggleSelected(e.nativeEvent)} /></label>
          : <button type="button" className="kds-more" onClick={e => { e.stopPropagation(); onClick() }} aria-label="Open order">•••</button>}
        <span className={`kds-type kds-type-order-${type}`}>
          {order.delivered_at ? '✓ Delivered' : typeLabel}
          {dateTime && <small>{dateTime}</small>}
        </span>
      </div>
      {showWooStatus && (
        <div onClick={e => e.stopPropagation()} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 12px 8px' }}>
          <span className={`badge ${WC_BADGE[order.wc_status]}`} style={{ fontSize: 10 }}>{WC_STATUS[order.wc_status] || order.wc_status}</span>
          {isClosedOrder(order) ? null : isActive
            ? <span style={{ fontSize: 11, color: 'var(--success)', fontWeight: 700 }}>Active</span>
            : onMakeActive && <button type="button" className="btn btn-primary" style={{ padding: '4px 10px', fontSize: 11, marginLeft: 'auto' }} onClick={onMakeActive} disabled={busy}>Make Active</button>}
        </div>
      )}
      {done != null && lines.length > 0 && (
        <div className="kds-progress">
          <span>{done} of {lines.length} done</span>
          <div className="req-progress"><div style={{ width: `${Math.round((done / lines.length) * 100)}%` }} /></div>
        </div>
      )}
      <ul className="kds-items">
        {shownLines.map((item, i) => (
          <li key={i}>
            <div className="kds-item-line">
              <span className="kds-qty">{item.quantity || 1}</span>
              <span className="kds-item-name">{i + 1}. {item.name}</span>
            </div>
          </li>
        ))}
      </ul>
      {hiddenCount > 0 && <div className="kds-more-items">+{hiddenCount} more item{hiddenCount === 1 ? '' : 's'}</div>}
      {canViewTotal && <div className="kds-order-total"><span>Total</span><strong>{money(order.total)}</strong></div>}
    </div>
  )
}

function OrderRow({ order, dept, cols, view, token, canViewTotal, canViewCustomer, canFulfillOrders, canUpdateStatus, onAdvance, onArchive, onTrash, onPermanentDelete, canDelete, canArchive, canTrash, canPermanentDelete, selected, onToggleSelected, busy, onOpenPacking }) {
  const [expanded, setExpanded] = useState(false)
  const origin = order.created_via || order.source || order.payment_method_title || 'Unknown'
  const itemCount = Math.round((order.line_items || []).reduce((s, i) => s + (i.quantity || 1), 0))
  const isActive = order.wc_status === 'on-hold' || (order.fulfillment_status && ['pending', 'in-progress', 'ready'].includes(order.fulfillment_status))
  return (
    <div className={`orders-admin-row-wrap ${expanded ? 'expanded' : ''}`}>
      <button className="orders-admin-row" type="button" onClick={() => setExpanded(e => !e)}>
        <span className="orders-admin-select" onClick={e => { e.stopPropagation(); onToggleSelected(e) }}>
          <input type="checkbox" className="item-fulfill-check" checked={selected} readOnly />
        </span>
        {cols.order && <span className="orders-admin-order">
          <strong>#{order.number || order.id}</strong>
        </span>}
        {cols.order && <span className="orders-admin-customer">{order.customerName || 'Guest'}</span>}
        {cols.date && <span>{formatOrderDate(order.date_created)}</span>}
        {cols.status && <span>
          <span className={`badge ${FULFILL_BADGE[order.fulfillment_status] || 'badge-new'}`}>{fulfillStatusText(order)}</span>
          {canUpdateStatus && order.wc_status && <small style={{ display: 'block', fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>{WC_STATUS[order.wc_status] || order.wc_status}</small>}
        </span>}
        {cols.delivery && <span className="orders-admin-delivery">{deliverySummary(order)}</span>}
        {cols.items && <span>{itemCount} item{itemCount !== 1 ? 's' : ''}</span>}
        {cols.total && canViewTotal && <span>{money(order.total)}</span>}
        {cols.origin && <span className="orders-admin-origin">{origin}</span>}
        {onOpenPacking && canFulfillOrders && <span className="orders-pack-btn" onClick={e => { e.stopPropagation(); onOpenPacking() }}>Pack</span>}
        {view === 'all-woo' && cols.wcStatus && canUpdateStatus && (
          <span onClick={e => e.stopPropagation()} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className={`badge ${WC_BADGE[order.wc_status]}`} style={{ fontSize: 10 }}>{WC_STATUS[order.wc_status] || order.wc_status}</span>
            {!isActive && <button className="btn btn-primary" style={{ padding: '4px 10px', fontSize: 11 }} onClick={() => onAdvance(order, { fulfillment_status: 'pending' })} disabled={busy}>Make Active</button>}
            {isActive && <span style={{ fontSize: 11, color: 'var(--success)', fontWeight: 700 }}>Active</span>}
          </span>
        )}
      </button>
      {expanded && (
        <OrderCard
          order={order}
          dept={dept}
          view={view}
          token={token}
          canViewTotal={canViewTotal}
          canViewCustomer={canViewCustomer}
          canFulfillOrders={canFulfillOrders}
          canUpdateStatus={canUpdateStatus}
          onAdvance={onAdvance}
          onArchive={onArchive}
          onTrash={onTrash}
          onPermanentDelete={onPermanentDelete}
          canDelete={canDelete}
          canArchive={canArchive}
          canTrash={canTrash}
          canPermanentDelete={canPermanentDelete}
          selected={selected}
          onToggleSelected={onToggleSelected}
          busy={busy}
        />
      )}
    </div>
  )
}

function OrderCard({ order, dept, view, token, canViewTotal, canViewItemPrice, canViewCustomer, canFulfillOrders, canUpdateStatus, onAdvance, onArchive, onTrash, onPermanentDelete, canDelete, canArchive, canTrash, canPermanentDelete, selected, onToggleSelected, busy, savedProgress, onProgressChange, onSubstitutionChange, onNavigateToSubstitution, onPriceUpdated }) {
  const fStatus = order.fulfillment_status || (order.wc_status === 'on-hold' ? 'pending' : null)
  const next = fStatus ? FULFILL_NEXT[fStatus] : null
  const toast = useToast()
  const [emailConfirm, setEmailConfirm] = useState(null)
  const [pickerKey, setPickerKey] = useState(null)
  const [checkedItems, setCheckedItems] = useState(() => new Set(savedProgress?.checkedItems || order.fulfillment_data?.checked_items || []))
  const [packages, setPackages] = useState(savedProgress?.packages || order.fulfillment_data?.packages || {})
  const [weightInputs, setWeightInputs] = useState({})
  const [weightNotes, setWeightNotes] = useState({})
  const [fulfillNote, setFulfillNote] = useState(order.fulfillment_note || '')
  const [partialWarning, setPartialWarning] = useState(null)
  const [showScanner, setShowScanner] = useState(false)
  const [scanResults, setScanResults] = useState({})
  const [scanToast, setScanToast] = useState(null)
  // Partial grocery scans ("2 of 3") — saved with the order as fulfillment_data.scan_counts.
  const [scanCounts, setScanCounts] = useState(() => savedProgress?.scanCounts || order.fulfillment_data?.scan_counts || {})
  // Prices typed with Actions → "Put price manually" for counted items — saved as fulfillment_data.manual_prices.
  const [manualPrices, setManualPrices] = useState(() => savedProgress?.manualPrices || order.fulfillment_data?.manual_prices || {})
  const checkedItemsRef2 = useRef(checkedItems)
  checkedItemsRef2.current = checkedItems
  const scanCountsRef2 = useRef(scanCounts)
  scanCountsRef2.current = scanCounts
  const [notes, setNotes] = useState([])
  const [newNote, setNewNote] = useState('')
  const [notesLoaded, setNotesLoaded] = useState(false)
  const [postingNote, setPostingNote] = useState(false)
  const [editingNote, setEditingNote] = useState(null)
  const [editText, setEditText] = useState('')
  const [pricePopup, setPricePopup] = useState(null)
  const [autoSaveStatus, setAutoSaveStatus] = useState(null)
  const [substitutions, setSubstitutions] = useState([])
  const [subBusy, setSubBusy] = useState({})
  const [revertKey, setRevertKey] = useState(null)
  const [priceConfirm, setPriceConfirm] = useState(false)
  const [sendingPrices, setSendingPrices] = useState(false)
  const [sentPrices, setSentPrices] = useState({})
  const [tab, setTab] = useState('items')
  const [openKey, setOpenKey] = useState(null)
  const [remainingOnly, setRemainingOnly] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const saveTimerRef = useRef(null)
  const cardScannerRef = useRef(null)
  const handleBarcodeScanRef = useRef(null)
  // Items with a CONFIRMED (status: selected) substitution are transparently
  // overlaid with the substitute's sku/price/quantity/weight_based here, so
  // every existing piece of scanning/weight/price logic below (matchBarcodeToItem,
  // isWeightBasedOrderItem, tray-range math, checked-qty math) keeps working
  // completely unchanged — it just now operates on the substitute's real data
  // instead of the original's. id/product_id/name are deliberately left
  // untouched so itemKey() (and therefore fulfillment_data / substitution
  // lookups keyed by it) never shifts. Items with no confirmed substitution
  // are returned as the exact same object reference — zero behavior change.
  const lineItems = (order.line_items || []).map((item, index) => {
    const sub = subRecordForKey(itemKey(item, index))
    if (sub?.status !== 'selected') return item
    return {
      ...item,
      sku: sub.substitute_sku || item.sku,
      price: sub.substitute_unit_price != null ? sub.substitute_unit_price : item.price,
      quantity: sub.substitute_quantity != null ? sub.substitute_quantity : item.quantity,
      weight_based: sub.substitute_weight_based === true,
      substitution: sub,
    }
  })

  // Signature of what was last saved (starts as what the order opened with), so
  // simply opening an order doesn't save it. Autosave sends only the packing
  // data — never the status — so it can't undo a status change made elsewhere.
  const sortedEntries = o => Object.keys(o || {}).sort().map(k => [k, o[k]])
  const progressSignature = (c, p, s, m) => JSON.stringify([[...c].sort(), sortedEntries(p), sortedEntries(s), sortedEntries(m)])
  const lastSavedRef = useRef(null)
  if (lastSavedRef.current === null) lastSavedRef.current = progressSignature(checkedItems, packages, scanCounts, manualPrices)
  const pendingSaveRef = useRef(null)
  const tokenRef = useRef(token)
  tokenRef.current = token
  useEffect(() => {
    const flush = () => {
      const body = pendingSaveRef.current
      if (!body) return
      pendingSaveRef.current = null
      clearTimeout(saveTimerRef.current)
      fetch(`${API_BASE}/orders/${encodeURIComponent(order.id)}`, {
        method: 'PATCH', keepalive: true,
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${tokenRef.current}` },
        body: JSON.stringify(body),
      }).catch(() => {})
    }
    window.addEventListener('pagehide', flush)
    return () => { window.removeEventListener('pagehide', flush); flush() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (onProgressChange) onProgressChange(checkedItems, packages, scanCounts, manualPrices)
    clearTimeout(saveTimerRef.current)
    const signature = progressSignature(checkedItems, packages, scanCounts, manualPrices)
    if (signature === lastSavedRef.current) { pendingSaveRef.current = null; return }
    // Sent straight away if the panel closes or the page is left before the timer fires.
    pendingSaveRef.current = { fulfillment_data: { checked_items: [...checkedItems], packages, scan_counts: scanCounts, manual_prices: manualPrices, fulfilled_by: dept?.id || '', auto_saved: true } }
    saveTimerRef.current = setTimeout(async () => {
      pendingSaveRef.current = null
      setAutoSaveStatus('saving')
      const doSave = async (mergedChecked, mergedPackages) => {
        const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(order.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
          body: JSON.stringify({
            fulfillment_data: { checked_items: [...mergedChecked], packages: mergedPackages, scan_counts: scanCounts, manual_prices: manualPrices, fulfilled_by: dept?.id || '', auto_saved: true }
          })
        })
        if (res.status === 409) {
          // conflict — fetch latest, merge, retry once
          try {
            const latest = await fetch(`${API_BASE}/orders/${order.id}`, {
              headers: { 'Authorization': `Bearer ${token}`, 'Cache-Control': 'no-cache' }
            })
            if (latest.ok) {
              const data = await latest.json()
              const remote = data?.fulfillment_data || {}
              const mergedC = new Set([...(remote.checked_items || []), ...mergedChecked])
              const mergedP = { ...(remote.packages || {}), ...mergedPackages }
              setCheckedItems(mergedC)
              setPackages(mergedP)
              const retryRes = await fetch(`${API_BASE}/orders/${encodeURIComponent(order.id)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({
                  fulfillment_data: { checked_items: [...mergedC], packages: mergedP, scan_counts: { ...(remote.scan_counts || {}), ...scanCounts }, manual_prices: { ...(remote.manual_prices || {}), ...manualPrices }, fulfilled_by: dept?.id || '', auto_saved: true }
                })
              })
              if (!retryRes.ok) { setAutoSaveStatus('error'); return false }
            } else {
              setAutoSaveStatus('error'); return false
            }
          } catch { setAutoSaveStatus('error'); return false }
        } else if (!res.ok) {
          setAutoSaveStatus('error'); return false
        }
        return true
      }
      // A failed save keeps "Save failed" showing and is retried on the next change.
      if (!(await doSave(checkedItems, packages))) return
      lastSavedRef.current = signature
      setAutoSaveStatus('saved')
      setTimeout(() => setAutoSaveStatus(null), 2000)
    }, 1000)
    return () => clearTimeout(saveTimerRef.current)
  }, [checkedItems, packages, scanCounts, manualPrices])

  useEffect(() => {
    const interval = setInterval(async () => {
      if (document.hidden) return // no point syncing a packing panel nobody is looking at
      const res = await fetch(`${API_BASE}/orders/${order.id}`, {
        headers: { 'Authorization': `Bearer ${token}`, 'Cache-Control': 'no-cache' }
      })
      if (!res.ok) return
      const data = await res.json()
      const remote = data?.fulfillment_data
      if (!remote) return
      if (remote.checked_items) setCheckedItems(prev => {
        const merged = new Set([...prev, ...remote.checked_items])
        return merged.size !== prev.size ? merged : prev
      })
      if (remote.packages) setPackages(prev => ({ ...remote.packages, ...prev }))
      if (remote.scan_counts) setScanCounts(prev => {
        const merged = { ...prev }
        let changed = false
        for (const [k, v] of Object.entries(remote.scan_counts)) {
          if ((Number(v) || 0) > (merged[k] || 0)) { merged[k] = Number(v); changed = true }
        }
        return changed ? merged : prev
      })
      if (remote.manual_prices) setManualPrices(prev => {
        const missing = Object.keys(remote.manual_prices).filter(k => !(k in prev))
        return missing.length ? { ...remote.manual_prices, ...prev } : prev
      })
    }, 10000)
    return () => clearInterval(interval)
  }, [order.id, token])

  function loadNotes() {
    if (notesLoaded) return
    setNotesLoaded(true)
    fetchOrderNotes(token, order.id).then(setNotes)
  }
  // Notes are their own tab now, so load them up front for the tab count.
  useEffect(() => { loadNotes() }, [])

  async function submitNote() {
    if (!newNote.trim() || postingNote) return
    setPostingNote(true)
    const result = await postOrderNote(token, order.id, newNote.trim())
    if (result) setNotes(prev => [...prev, result])
    setNewNote('')
    setPostingNote(false)
  }

  async function handleDeleteNote(noteId) {
    const ok = await deleteOrderNote(token, order.id, noteId)
    if (ok) setNotes(prev => prev.filter(n => n.id !== noteId))
  }

  async function handleEditNote(noteId) {
    if (!editText.trim()) return
    const updated = await editOrderNote(token, order.id, noteId, editText.trim())
    if (updated) setNotes(prev => prev.map(n => n.id === noteId ? updated : n))
    setEditingNote(null)
    setEditText('')
  }

  useEffect(() => {
    let cancelled = false
    fetchOrderSubstitutions(token, order.id).then(rows => { if (!cancelled) setSubstitutions(Array.isArray(rows) ? rows : []) })
    return () => { cancelled = true }
  }, [order.id, token])

  function subRecordForKey(key) {
    const rows = substitutions.filter(s => s.order_item_key === key)
    if (!rows.length) return null
    return rows.find(r => r.status === 'selected') || rows.find(r => r.status === 'pending') || rows[0]
  }

  function upsertSubstitution(record) {
    setSubstitutions(prev => [...prev.filter(s => s.id !== record.id), record])
  }

  // Packing-completion side of the substitution audit trail. Called only at
  // the moment this order actually advances in-progress -> ready, which the
  // UI already gates on allItemsDone — so every "selected" substitution on
  // this order is, by construction, for an item that was just fully packed.
  // Fire-and-forget: a failure here never blocks the real advance below.
  function markSubstitutionsCompleted() {
    substitutions.filter(s => s.status === 'selected').forEach(s => {
      completeOrderSubstitution(token, order.id, s.id).then(res => {
        if (res.ok) { upsertSubstitution(res.record); onSubstitutionChange?.() }
      })
    })
  }

  // "Out of Stock" no longer opens a drawer here — it marks the item (if not
  // already marked) and hands full context off to the Substitutions tab via
  // onNavigateToSubstitution, which the top-level OrdersTab owns (setView).
  function substitutionNavContext(record) {
    return { ...record, order_number: order.number, wc_order_id: order.id }
  }

  // Undo a mistaken "Out of Stock": cancel the substitution record so the item
  // is a normal line again (subRecordForKey then resolves to the cancelled row,
  // which the item card treats as not substituted).
  async function handleRevertSubstitution(record, key) {
    setRevertKey(null)
    setPickerKey(null)
    setSubBusy(b => ({ ...b, [key]: true }))
    const res = await cancelOrderSubstitution(token, order.id, record.id)
    setSubBusy(b => ({ ...b, [key]: false }))
    if (res.ok) {
      upsertSubstitution(res.record)
      onSubstitutionChange?.()
      // A picked substitute was packed/priced as the substitute — drop that so the
      // original item starts clean.
      if (record.status === 'selected') {
        const drop = prev => { if (!(key in prev)) return prev; const n = { ...prev }; delete n[key]; return n }
        setManualPrices(drop)
        setScanCounts(drop)
        setPackages(drop)
        setScanResults(drop)
        setCheckedItems(prev => { if (!prev.has(key)) return prev; const n = new Set(prev); n.delete(key); return n })
      }
      toast?.success('Put back to normal')
    }
  }

  // notifyCustomer: item Actions → "Mark as out of stock and email customer".
  // The server marks the item (or reuses the active record) and emails the
  // billing address; the result comes back as record.customer_email_result.
  // Marking stays on the order: the row then reads "Marked as out of stock" and
  // its Actions menu offers "Put substitution" (inline picker, pickerKey).
  async function handleOutOfStockClick(item, index, { notifyCustomer = false } = {}) {
    const key = itemKey(item, index)
    setSubBusy(b => ({ ...b, [key]: true }))
    const res = await markOrderItemSubstitution(token, order.id, { orderItemKey: key, reason: 'Out of Stock', notifyCustomer })
    setSubBusy(b => ({ ...b, [key]: false }))
    if (!res.ok) {
      toast?.error(`Couldn't mark ${item.name} out of stock: ${res.error}`)
      return
    }
    const { customer_email_result: emailResult, ...record } = res.record
    upsertSubstitution(record)
    onSubstitutionChange?.()
    if (notifyCustomer) {
      if (emailResult?.sent) toast?.success(`Out-of-stock email sent to ${canViewCustomer ? emailResult.to : 'the customer'}`)
      else toast?.error(`Marked out of stock, but the email wasn't sent: ${emailResult?.error || 'unknown error'}`, 8000)
    } else {
      toast?.success(`${item.name} marked as out of stock`)
    }
  }
  const canFulfill = fStatus === 'in-progress' && canFulfillOrders

  function handleBarcodeScan(code) {
    const parsed = parseBarcode(code)
    if (!parsed) return
    const match = matchBarcodeToItem(parsed, lineItems)

    if (match) {
      const key = itemKey(match.item, match.index)
      setScanResults(prev => ({ ...prev, [key]: { verified: true, barcode: code, parsed } }))
      // Jump to the scanned line, like the Requisitions checklist.
      setTab('items')
      setOpenKey(key)
      setTimeout(() => document.getElementById(`order-line-${order.id}-${key}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60)
      const weightBased = isWeightBasedOrderItem(order, match.item)

      if (weightBased && parsed.type === 'meat' && parsed.price) {
        const pricePerLb = weightPlan(match.item).perLb
        const weight = pricePerLb > 0 ? parsed.price / pricePerLb : null
        setPackages(prev => ({
          ...prev,
          [key]: [...(prev[key] || []), { weight: weight ? +weight.toFixed(3) : null, price: parsed.price, notes: `Scanned: ${code}`, timestamp: new Date().toISOString() }]
        }))
        const scanPrice = canViewItemPrice ? `$${parsed.price.toFixed(2)}` : ''
        const msg = weight ? `${match.item.name} — ${weight.toFixed(3)} lbs${scanPrice && ` (${scanPrice})`}` : `${match.item.name}${scanPrice && ` — ${scanPrice}`}`
        setScanToast({ type: 'weight', message: msg, key: Date.now() })
      } else {
        const ordered = Math.max(1, Math.round(parseFloat(match.item.quantity) || 1))
        const current = scanCountsRef2.current[key] || 0
        if (ordered === 1) {
          if (checkedItemsRef2.current.has(key)) {
            setScanToast({ type: 'mismatch', message: `Already scanned — ordered qty satisfied: ${match.item.name}`, key: Date.now() })
          } else {
            setCheckedItems(prev => { const n = new Set(prev); n.add(key); return n })
            setScanCounts(prev => ({ ...prev, [key]: 1 }))
            setScanToast({ type: 'match', message: `✓ ${match.item.name}`, key: Date.now() })
          }
        } else {
          if (scanCountsRef2.current[key] >= ordered) {
            setScanToast({ type: 'mismatch', message: `Already scanned ${ordered}/${ordered} — ordered qty satisfied: ${match.item.name}`, key: Date.now() })
          } else {
            const next = current + 1
            setScanCounts(prev => ({ ...prev, [key]: next }))
            if (next === ordered) {
              setCheckedItems(prev => { const n = new Set(prev); n.add(key); return n })
              setScanToast({ type: 'match', message: `✓ ${match.item.name} — all ${ordered} scanned`, key: Date.now() })
            } else {
              setScanToast({ type: 'no-sku', message: `${match.item.name} — ${next} of ${ordered} scanned`, key: Date.now() })
            }
          }
        }
      }
    } else {
      const hasAnySku = lineItems.some(li => li.sku)
      if (hasAnySku) {
        setScanToast({ type: 'mismatch', message: `No match for barcode ${code}`, key: Date.now() })
      } else {
        setScanToast({ type: 'no-sku', message: `Scanned: ${code} — No SKUs to match against`, key: Date.now() })
      }
    }

    setTimeout(() => setScanToast(null), 3000)
  }
  handleBarcodeScanRef.current = handleBarcodeScan

  useEffect(() => {
    if (cardScannerRef.current) cardScannerRef.current.focus()
  }, [])

  useHardwareScanBuffer({
    enabled: !showScanner && canFulfillOrders,
    focusRef: cardScannerRef,
    onScan: code => handleBarcodeScanRef.current(code),
  })

  function getPkgs(key) { return packages[key] || [] }
  function getTotal(key) { return getPkgs(key).reduce((sum, pkg) => sum + (Number(pkg.weight) || 0), 0) }

  function addPackage(key) {
    const weight = parseFloat(weightInputs[key])
    if (!weight || weight <= 0) return
    setPackages(prev => ({
      ...prev,
      [key]: [...(prev[key] || []), { weight, notes: weightNotes[key] || '', timestamp: new Date().toISOString() }]
    }))
    setWeightInputs(prev => ({ ...prev, [key]: '' }))
    setWeightNotes(prev => ({ ...prev, [key]: '' }))
  }

  function removePackage(key, index) {
    setPackages(prev => ({ ...prev, [key]: (prev[key] || []).filter((_, i) => i !== index) }))
  }

  function toggleItem(key) {
    // Unticking starts that item's scan count again from 0 and drops its manual price.
    if (checkedItems.has(key)) {
      setScanCounts(prev => { const n = { ...prev }; delete n[key]; return n })
      setManualPrices(prev => { if (!(key in prev)) return prev; const n = { ...prev }; delete n[key]; return n })
    }
    setCheckedItems(prev => {
      const nextSet = new Set(prev)
      nextSet.has(key) ? nextSet.delete(key) : nextSet.add(key)
      return nextSet
    })
  }

  const allItemsDone = !canFulfill || lineItems.every((item, index) => {
    const key = itemKey(item, index)
    return isWeightBasedOrderItem(order, item) ? getPkgs(key).length > 0 : checkedItems.has(key)
  })

  // Same "done" rule the old item cards used for their Done badge.
  function isLineDone(item, index) {
    const key = itemKey(item, index)
    if (!isWeightBasedOrderItem(order, item)) return checkedItems.has(key)
    const requested = parseFloat(item.quantity) || 0
    return getPkgs(key).length > 0 && (!requested || getTotal(key) >= weightPlan(item).minLbs)
  }
  const doneCount = lineItems.filter(isLineDone).length
  // The first tray line still being packed opens by itself.
  const firstOpenWeightIndex = lineItems.findIndex((item, index) => isWeightBasedOrderItem(order, item) && !isLineDone(item, index))
  const firstOpenWeightKey = firstOpenWeightIndex >= 0 ? itemKey(lineItems[firstOpenWeightIndex], firstOpenWeightIndex) : null
  const packedFor = (item, index) => packedLine(item, index, { subStatus: subRecordForKey(itemKey(item, index))?.status, checkedItems, packages, manualPrices })

  // Packed prices that differ from what the online order says now. A weighed
  // line counts once it's full, or once the order is marked ready short.
  const priceChanges = []
  const priceNotReady = []
  const priceNotHandled = []
  const canSendPrices = canFulfillOrders && canViewTotal && order.wc_status === 'on-hold' && order.status === 'on-hold'
  if (canSendPrices) (order.line_items || []).forEach((ordered, index) => {
    const key = itemKey(ordered, index)
    if (['pending', 'selected', 'completed'].includes(subRecordForKey(key)?.status)) return priceNotHandled.push(ordered.name)
    const qty = parseFloat(ordered.quantity) || 1
    let amount = null
    if (isWeightBasedOrderItem(order, ordered)) {
      const trays = getPkgs(key)
      if (!trays.length) return
      const ready = isLineDone(lineItems[index], index) || fStatus === 'ready' || fStatus === 'done'
      if (!ready || trays.some(t => !(Number(t.price) > 0))) return priceNotReady.push(ordered.name)
      amount = trays.reduce((sum, t) => sum + Number(t.price), 0)
    } else if (manualPrices[key] != null && checkedItems.has(key)) {
      amount = manualPrices[key] * Math.max(1, Math.round(qty))
    }
    if (amount == null) return
    const now = sentPrices[ordered.id] ?? ordered.weighed_total ?? Number(ordered.subtotal ?? (parseFloat(ordered.price) || 0) * qty)
    if (Math.abs(amount - now) >= 0.005) priceChanges.push({ id: ordered.id, name: ordered.name, now: Number(now), amount: Math.round(amount * 100) / 100 })
  })
  const priceExtra = priceChanges.reduce((sum, c) => sum + c.amount - c.now, 0)
  const priceGoesUp = priceExtra > 0.005

  async function handleSendPrices() {
    setPriceConfirm(false)
    setSendingPrices(true)
    const res = await sendOrderPrices(token, order.id, priceChanges.map(({ id, amount }) => ({ id, amount })))
    setSendingPrices(false)
    if (!res.ok) return toast?.error(res.error)
    setSentPrices(prev => ({ ...prev, ...Object.fromEntries(priceChanges.map(c => [c.id, c.amount])) }))
    toast?.success(`Order total is now ${money(res.total)}. The order is still On hold.`)
    onPriceUpdated?.()
  }

  function buildFulfillmentData() {
    return {
      fulfillment_note: fulfillNote.trim(),
      fulfillment_data: {
        checked_items: Array.from(checkedItems),
        packages,
        scan_counts: scanCounts,
        manual_prices: manualPrices,
        fulfilled_by: dept?.id || '',
        fulfilled_at_local: new Date().toISOString(),
      }
    }
  }

  function handleAdvance() {
    if (fStatus !== 'in-progress') {
      onAdvance(order)
      return
    }

    const underFilled = []
    lineItems.forEach((item, index) => {
      if (!isWeightBasedOrderItem(order, item)) return
      const key = itemKey(item, index)
      const requested = parseFloat(item.quantity) || 0
      const total = getTotal(key)
      if (requested > 0 && total < weightPlan(item).minLbs) underFilled.push({ item, key, total, requested: weightPlan(item).lbs })
    })

    if (underFilled.length > 0) {
      setPartialWarning({
        items: underFilled,
        reasons: Object.fromEntries(underFilled.map(u => [u.key, { reason: '', note: '' }]))
      })
      return
    }

    clearTimeout(saveTimerRef.current); pendingSaveRef.current = null
    onAdvance(order, buildFulfillmentData())
    markSubstitutionsCompleted()
  }

  function updateReason(key, field, value) {
    setPartialWarning(w => ({ ...w, reasons: { ...w.reasons, [key]: { ...w.reasons[key], [field]: value } } }))
  }

  function confirmPartial() {
    clearTimeout(saveTimerRef.current); pendingSaveRef.current = null
    const partialNotes = partialWarning.items.map(u => {
      const r = partialWarning.reasons[u.key]
      return `${u.item.name}: ${r.reason} (${u.total.toFixed(2)} of ${u.requested} fulfilled)${r.note ? ` - ${r.note}` : ''}`
    }).join(' | ')
    const note = [fulfillNote.trim(), partialNotes].filter(Boolean).join(' | ')
    setPartialWarning(null)
    onAdvance(order, { ...buildFulfillmentData(), fulfillment_note: note })
    markSubstitutionsCompleted()
  }

  return (
    <div className="req-fb orders-fb">
      <input ref={cardScannerRef} className="packing-scanner-input" placeholder="Scanner active..." autoFocus />
      {showScanner && <BarcodeScanner onScan={handleBarcodeScan} onClose={() => setShowScanner(false)} allowUpload />}
      {scanToast && <div key={scanToast.key} className={`scan-result ${scanToast.type}`}>{scanToast.message}</div>}
      {emailConfirm && (
        <ConfirmModal
          message={`Mark "${emailConfirm.item.name}" as out of stock and email ${canViewCustomer ? order.customer_email : 'the customer'} about it?`}
          confirmLabel="Yes, send email"
          onConfirm={() => { const c = emailConfirm; setEmailConfirm(null); handleOutOfStockClick(c.item, c.index, { notifyCustomer: true }) }}
          onCancel={() => setEmailConfirm(null)}
        />
      )}
      {pricePopup && <PricePopup
        {...pricePopup}
        // The popup shows price ÷ item.price as pounds: give it the per-pound price for
        // weighed lines, and none for counted ones.
        item={{ name: pricePopup.item.name, price: canViewItemPrice && isWeightBasedOrderItem(order, pricePopup.item) ? weightPlan(pricePopup.item).perLb : 0 }}
        onConfirm={(finalPrice) => {
          const { key, item, weightBased, mode } = pricePopup
          const p = finalPrice
          const w = weightPlan(item).perLb > 0 ? +(p / weightPlan(item).perLb).toFixed(3) : null
          if (mode === 'manual') {
            setScanResults(prev => ({ ...prev, [key]: { verified: true, barcode: 'manual', parsed: { type: weightBased ? 'meat' : 'grocery', price: p } } }))
          } else if (mode === 'edit') {
            setScanResults(prev => ({ ...prev, [key]: { ...prev[key], parsed: { ...prev[key].parsed, price: p } } }))
          }
          if (weightBased) {
            // "Put price manually" = the item's total price, so it replaces any trays already
            // there; a scanned/confirmed price still adds a tray.
            const entry = { weight: w, price: p, notes: mode === 'manual' ? 'Manual entry' : 'Scanned', timestamp: new Date().toISOString() }
            setPackages(prev => ({ ...prev, [key]: mode === 'manual' ? [entry] : [...(prev[key] || []), entry] }))
          }
          if (!weightBased) {
            if (mode === 'manual') setManualPrices(prev => ({ ...prev, [key]: p }))
            setCheckedItems(prev => { const n = new Set(prev); n.add(key); return n })
          }
          setPricePopup(null)
        }}
        onCancel={() => setPricePopup(null)}
      />}
      {priceConfirm && (
        <ConfirmModal
          message={[
            'Change the price in the online store?',
            '',
            ...priceChanges.map(c => `${c.name}: ${money(c.now)} → ${money(c.amount)}`),
            '',
            'Tax is recalculated by the store. The order stays On hold, so no payment is taken.',
            priceGoesUp && order.payment_method !== 'cod' ? `\n⚠ The new price is ${money(priceExtra)} HIGHER (before tax). The extra will NOT be captured from the card.` : null,
            priceNotReady.length ? `\nNot included yet (still packing): ${priceNotReady.join(', ')}` : null,
            priceNotHandled.length ? `\nNot changed (out of stock or substituted, edit in WooCommerce): ${priceNotHandled.join(', ')}` : null,
          ].filter(line => line !== null).join('\n')}
          confirmLabel="Yes, change price"
          danger={priceGoesUp}
          onConfirm={handleSendPrices}
          onCancel={() => setPriceConfirm(false)}
        />
      )}
      <div className="req-drawer-top">
        <div className="req-meta-line">
          <span className={`req-meta-status req-meta-${fStatus === 'done' ? 'fulfilled' : fStatus === 'in-progress' ? 'progress' : fStatus === 'ready' ? 'done' : 'new'}`}>{fulfillStatusText({ ...order, fulfillment_status: fStatus })}</span>
          <span className="req-meta-text">
            {orderTypeLabel(order).label} · {lineItems.length} item{lineItems.length === 1 ? '' : 's'}
            {canUpdateStatus && order.wc_status && <> · {WC_STATUS[order.wc_status] || order.wc_status}</>}
            {canViewTotal && <> · <b>{money(order.total)}</b></>}
          </span>
          <span className="req-meta-time">
            {autoSaveStatus === 'saving' ? 'Saving…' : autoSaveStatus === 'saved' ? '✓ Saved' : autoSaveStatus === 'error' ? '⚠ Save failed' : order.relTime}
          </span>
        </div>
      </div>
      <div className="req-drawer-tabs" role="tablist">
        {[['items', 'Items', lineItems.length > 1 ? lineItems.length : null], ['notes', 'Notes', notes.length || null], ['customer', 'Customer', null]].map(([id, label, count]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
            <svg className="req-tab-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {ORDER_TAB_ICONS[id]}
            </svg>
            <em>{label}</em>
            {count != null && <span>{count}</span>}
          </button>
        ))}
      </div>

      <div className="req-fb-scroll">
        {tab === 'items' && (
          <div className="req-lines">
            {order.customer_note && (
              <div className="order-customer-note">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                <span><strong>Customer Note:</strong> {order.customer_note}</span>
              </div>
            )}
            <div className="req-lines-progress">
              <div className="req-lines-progress-row">
                <strong>{lineItems.length > 1 ? `${doneCount} of ${lineItems.length} done` : doneCount ? 'Done' : '1 item'}</strong>
                {lineItems.length > 1 && (
                  <label className="req-lines-toggle">
                    <input type="checkbox" checked={remainingOnly} onChange={e => setRemainingOnly(e.target.checked)} />
                    Show remaining only
                  </label>
                )}
                {canFulfillOrders && (
                  <button type="button" className="btn btn-secondary req-scan-btn" onClick={() => setShowScanner(true)}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2" /><path d="M7 8v8M9 8v8M12 8v8M15 8v8M17 8v8" /></svg>
                    Scan
                  </button>
                )}
              </div>
              {lineItems.length > 1 && <div className="req-progress"><div style={{ width: `${Math.round((doneCount / lineItems.length) * 100)}%` }} /></div>}
            </div>
            <div className="req-lines-head"><span /><span>Qty</span><span>Item</span><span /></div>
            {remainingOnly && doneCount === lineItems.length && <div className="req-fb-empty">All items are done.</div>}
            {lineItems.map((item, index) => {
              const key = itemKey(item, index)
              const weightBased = isWeightBasedOrderItem(order, item)
              const pkgs = getPkgs(key)
              const total = getTotal(key)
              const requested = parseFloat(item.quantity) || 0
              const fulfilled = isLineDone(item, index)
              const partial = weightBased && pkgs.length > 0 && !fulfilled
              if (remainingOnly && fulfilled) return null

              const scan = scanResults[key]
              const scannedPrice = scan?.parsed?.price
              // Manual price (Actions → Put price manually): counted items store a per-unit
              // price; weighed items store one "Manual entry" tray holding the total.
              const manualLineTotal = !weightBased
                ? (manualPrices[key] != null ? manualPrices[key] * Math.max(1, Math.round(requested || 1)) : null)
                : (pkgs.some(pk => pk.notes === 'Manual entry') ? pkgs.reduce((s, pk) => s + (Number(pk.price) || 0), 0) : null)
              const plan = weightPlan(item)
              const scannedWeight = scan?.parsed?.type === 'meat' && scannedPrice && plan.perLb > 0
                ? +(scannedPrice / plan.perLb).toFixed(3) : null
              const trayLimits = parseTrayLimits(item.selections)
              const expectedMin = trayLimits && requested ? plan.minLbs : null
              const expectedMax = trayLimits && requested ? plan.maxLbs : null
              const trayText = trayLimits ? (trayLimits.min === trayLimits.max ? `${trayLimits.max} lb` : `${trayLimits.min}–${trayLimits.max} lb`) : null
              const unitWord = plan.trays ? 'tray' : 'lb'
              const cuts = weightBased ? cutInstructions(item.selections) : []
              const totalPrice = pkgs.reduce((s, p) => s + (Number(p.price) || 0), 0)
              const subRecord = subRecordForKey(key)
              const isSubstituted = subRecord?.status === 'selected'
              const isOpen = openKey === key || (openKey === null && key === firstOpenWeightKey)
              const toggleOpen = () => setOpenKey(isOpen ? '' : key)
              // Tick box: a counted item goes through the same price check as
              // "Enter manually"; a ticked one can be unticked; weighed items open.
              const tick = () => {
                if (!canFulfill) return toggleOpen()
                if (!weightBased && (checkedItems.has(key) || !canViewItemPrice)) return toggleItem(key)
                if (!weightBased) return setPricePopup({ key, item, price: parseFloat(item.price) || 0, weight: null, mode: 'manual', weightBased })
                setOpenKey(key)
              }

              return (
                <div key={key} id={`order-line-${order.id}-${key}`} className={`req-line${weightBased ? ' meat' : ''}${isOpen ? ' open' : ''}${subRecord?.status === 'pending' ? ' oos' : fulfilled ? ' done' : partial ? ' partial' : isSubstituted ? ' substituted' : ''}`}>
                  {weightBased ? (
                  <div className="meat-head" onClick={toggleOpen} role="button" tabIndex={0} aria-expanded={isOpen} onKeyDown={e => { if (e.key === 'Enter') toggleOpen() }}>
                    {item.image?.src && <img src={item.image.src} alt="" className="meat-img" loading="lazy" />}
                    <div className="meat-title">
                      <span className="meat-name">{fulfilled && <span className="meat-done-mark">✓ </span>}{index + 1}. {item.name}</span>
                      {item.substitution && <span className="fulfill-sub-inline-tag">→ {(item.substitution.substitute_product_name || '').trim()}</span>}
                      {!isOpen && <span className="meat-amount">Give {plan.lbs} lb{partial ? <small> · {total.toFixed(2)} lb packed</small> : null}</span>}
                      {!isOpen && trayText && (
                        <span className="meat-each">{plan.trays ? `${plan.trays} ${plan.trays === 1 ? 'tray' : 'trays'} · ${trayText}${plan.trays > 1 ? ' each' : ''}` : `Each tray ${trayText}`}</span>
                      )}
                      {canViewItemPrice && (sentPrices[item.id] ?? item.weighed_total) != null && <span className="meat-sub">Price in store: {money(sentPrices[item.id] ?? item.weighed_total)}</span>}
                    </div>
                    {!isOpen && cuts.length > 0 && <span className="meat-pill">{cuts.join(' · ')}</span>}
                    {canViewItemPrice && (() => {
                      const packed = packedFor(item, index)
                      return packed.amount == null
                        ? <div className="meat-packed waiting"><span>{packed.note}</span><small>ordered {money(packed.ordered)}</small></div>
                        : <div className="meat-packed"><span>{packed.more ? 'Packed so far' : 'Packed price'}<small>{packed.detail} · ordered {money(packed.ordered)}</small></span><strong>{money(packed.amount)}</strong></div>
                    })()}
                  </div>
                  ) : (
                  <div className="req-line-row clickable" onClick={toggleOpen} role="button" tabIndex={0} aria-expanded={isOpen} onKeyDown={e => { if (e.key === 'Enter') toggleOpen() }}>
                    <button
                      type="button"
                      className="req-line-check"
                      title={!canFulfill ? (fulfilled ? 'Done' : 'Open item') : fulfilled && !weightBased ? 'Untick' : weightBased ? 'Scan or enter the tray price' : 'Mark packed'}
                      aria-label={fulfilled ? `${item.name} done` : `Mark ${item.name} packed`}
                      onClick={e => { e.stopPropagation(); tick() }}
                    >
                      {fulfilled ? '✓' : partial ? '◐' : ''}
                    </button>
                    <span className="req-line-qty">{item.quantity} <small>{weightBased ? (requested === 1 ? 'tray' : 'trays') : ''}</small></span>
                    <span className="req-line-name order-line-name">
                      {!isOpen && item.image?.src && <img src={item.image.src} alt="" className="order-line-thumb" loading="lazy" />}
                      <span className="order-line-text">
                      {index + 1}. {item.name}
                      {item.substitution && (
                        <span className="fulfill-sub-inline-tag" title="Scan/check the substitute, not the original UPC">
                          → {(item.substitution.substitute_product_name || '').trim()}
                        </span>
                      )}
                      {(item.selections || []).length > 0 && <small className="req-line-note">{item.selections.map(s => `${s.label}: ${s.value}`).join(' · ')}</small>}
                      {subRecord?.status === 'pending' && <small className="req-line-note order-line-sub">Marked as out of stock</small>}
                      </span>
                    </span>
                    <span className="req-line-meta">
                      {partial ? `${pkgs.length}/${requested}`
                        : !weightBased && !fulfilled && (scanCounts[key] || 0) > 0 ? `${scanCounts[key]}/${Math.max(1, Math.round(requested || 1))} scanned`
                        : scan?.verified && !fulfilled ? 'Scanned' : ''}
                      {/* "View item prices": price in the row itself, not only once the row is opened. */}
                      {canViewItemPrice && ((sentPrices[item.id] ?? item.weighed_total) != null ? (
                        <span className="order-line-price is-manual" title="Price sent to the online store">
                          <strong>{money(sentPrices[item.id] ?? item.weighed_total)}</strong>
                          <small>in store</small>
                        </span>
                      ) : manualLineTotal != null ? (
                        <span className="order-line-price is-manual" title="Price put in manually">
                          <strong>{money(manualLineTotal)}</strong>
                          <small>manual</small>
                        </span>
                      ) : (
                        <span className="order-line-price">
                          <strong>{money((parseFloat(item.price) || 0) * requested)}</strong>
                          {requested > 1 && <small>{money(item.price)}/{weightBased ? 'tray' : 'ea'}</small>}
                        </span>
                      ))}
                      <svg className="req-line-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M6 9l6 6 6-6" /></svg>
                    </span>
                  </div>
                  )}
                  {isOpen && (
                    <div className="req-line-detail">
                      {weightBased && (
                        <>
                          <div className="meat-tiles">
                            <div className="meat-tile amount"><span>Give</span><strong>{plan.lbs} lb</strong></div>
                            {trayText && <div className="meat-tile each"><span>{plan.trays ? (plan.trays === 1 ? '1 tray' : `${plan.trays} trays, each`) : 'Each tray'}</span><strong>{trayText}</strong></div>}
                            {canViewItemPrice && <div className="meat-tile"><span>Ordered</span><strong>{money((parseFloat(item.price) || 0) * requested)}</strong><small>{money(item.price)}/{unitWord}</small></div>}
                          </div>
                          {cuts.length > 0 && (
                            <div className="meat-prep">
                              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12" /></svg>
                              <div><span>How to cut instructions</span>{cuts.map((cut, i) => <strong key={i}>{cut}</strong>)}</div>
                            </div>
                          )}
                          {canFulfill && !fulfilled && (
                            <button type="button" className="meat-scan-btn" onClick={() => setShowScanner(true)}>
                              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2" /><path d="M7 8v8M9 8v8M12 8v8M15 8v8M17 8v8" /></svg>
                              Scan tray {pkgs.length + 1}
                            </button>
                          )}
                        </>
                      )}
                      {!weightBased && (
                      <div className="order-line-facts">
                        {item.image?.src && <img src={item.image.src} alt="" className="packing-item-img" />}
                        <div className="fulfill-item-meta">
                          {item.sku && <span className="packing-sku">SKU: {item.sku}</span>}
                          {canViewItemPrice && <span className="packing-unit-price">{money(item.price)}/{weightBased ? 'tray' : 'ea'}</span>}
                          {canViewItemPrice && <span className="packing-line-total">= {money((parseFloat(item.price) || 0) * requested)}</span>}
                          {scan?.verified && (
                            <span className={`fulfill-badge ${scan.barcode === 'manual' ? 'fulfill-badge-manual' : 'fulfill-badge-scanned'}`}>
                              {scan.barcode === 'manual' ? 'Manual entry' : 'Scanned'}
                            </span>
                          )}
                        </div>
                      </div>
                      )}

                      {scan?.verified && scannedPrice != null && (
                        <div className="fulfill-scan-result">
                          {scannedWeight && <span className="fulfill-scan-weight">{scannedWeight.toFixed(3)} lbs</span>}
                          {canViewItemPrice && <span className="fulfill-scan-price" onClick={() => canFulfillOrders && setPricePopup({ key, item, price: scannedPrice, weight: scannedWeight, mode: 'edit' })} title={canFulfillOrders ? 'Click to edit price' : undefined}>${scannedPrice.toFixed(2)}</span>}
                        </div>
                      )}

                      {pkgs.length > 0 && (
                        <div className="fulfill-packages">
                          {pkgs.map((pkg, i) => (
                            <div key={i} className="fulfill-pkg">
                              <span className="fulfill-pkg-num">Tray {i + 1}</span>
                              {pkg.weight && <span>{Number(pkg.weight).toFixed(3)} lbs</span>}
                              {canViewItemPrice && pkg.price && <span>${Number(pkg.price).toFixed(2)}</span>}
                              {canFulfillOrders && <button type="button" className="fulfill-pkg-remove" onClick={() => removePackage(key, i)}>×</button>}
                            </div>
                          ))}
                          <div className="fulfill-pkg-total">
                            <span>{pkgs.length} {pkgs.length === 1 ? 'tray' : 'trays'} · of {plan.lbs} lbs</span>
                            <span> · <strong>{total.toFixed(3)} lbs</strong></span>
                            {canViewItemPrice && <span> · <strong>${totalPrice.toFixed(2)}</strong></span>}
                            {expectedMin != null && (
                              <span className={`fulfill-range ${total >= expectedMin && total <= expectedMax ? 'in-range' : total < expectedMin ? 'under-range' : 'over-range'}`}>
                                {total < expectedMin ? `Need ${(plan.lbs - total).toFixed(2)} more lbs` : total > expectedMax ? 'Over weight' : 'In range'}
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {isSubstituted && (
                        <div className="sub-status-block">
                          <span className="fulfill-badge fulfill-badge-substituted">SUBSTITUTED</span>
                          <div className="sub-swap-row">
                            <span className="sub-swap-original">{item.name}</span>
                            <span className="sub-swap-arrow">↓</span>
                            <span className="sub-swap-new">{(subRecord.substitute_product_name || '').trim()}</span>
                          </div>
                        </div>
                      )}

                      {!canFulfill && !fulfilled && fStatus === 'pending' && canFulfillOrders && (
                        <div className="req-line-hint">Press <strong>Start Fulfillment</strong> below to pack this order.</div>
                      )}

                      {(canFulfill && !fulfilled) || canFulfillOrders ? (
                        <div className="fulfill-item-actions">
                          {canFulfillOrders && (subBusy[key] ? (
                            <span className="req-line-hint">Working…</span>
                          ) : (
                            <RowActionsMenu
                              label={`Actions for ${item.name}`}
                              align="left"
                              items={[
                                // Not marked yet → "Mark as out of stock"; once marked → "Put substitution";
                                // once a substitute is picked → "Change substitution".
                                !subRecord || !['pending', 'selected'].includes(subRecord.status)
                                  ? { key: 'oos', icon: ITEM_ACTION_ICONS.outOfStock, title: 'Mark as out of stock', hint: 'Then put a substitution',
                                      run: () => handleOutOfStockClick(item, index) }
                                  : { key: 'sub', icon: ITEM_ACTION_ICONS.substitute, title: isSubstituted ? 'Change substitution' : 'Put substitution', hint: isSubstituted ? 'Pick a different product' : 'Pick a product to send instead',
                                      run: () => { setOpenKey(key); setPickerKey(key) } },
                                { key: 'price', icon: ITEM_ACTION_ICONS.price, title: 'Put price manually', hint: weightBased ? 'Enter the total price' : 'Enter the price for each',
                                  run: () => setPricePopup({ key, item, price: !canViewItemPrice ? null : weightBased ? manualLineTotal : (manualPrices[key] ?? (parseFloat(item.price) || 0)), weight: null, mode: 'manual', weightBased }) },
                                // Without "View customer contact info" the address isn't sent to this browser;
                                // the server looks it up and reports back if the order has none.
                                !isSubstituted && { key: 'oos-email', icon: ITEM_ACTION_ICONS.email, title: subRecord?.status === 'pending' ? 'Email customer it\'s out of stock' : 'Mark as out of stock and email customer', hint: order.customer_email || !canViewCustomer ? 'Sends the customer an email now' : 'No customer email on this order',
                                  run: () => order.customer_email || !canViewCustomer ? setEmailConfirm({ item, index }) : toast?.error('This order has no customer email address') },
                              ].filter(Boolean)}
                            />
                          ))}
                          {canFulfill && !weightBased && scan?.verified && !checkedItems.has(key) && (
                            <button type="button" className="fulfill-confirm-btn" onClick={() => setPricePopup({ key, item, price: scannedPrice, weight: scannedWeight, mode: 'confirm', weightBased })}>Mark Complete</button>
                          )}
                          {canFulfillOrders && (subRecord?.status === 'pending' || subRecord?.status === 'selected') && (
                            <button type="button" className="order-put-back-btn" disabled={!!subBusy[key]} onClick={() => setRevertKey(key)}
                              title={isSubstituted ? 'Remove the substitute and go back to the original item' : 'No longer out of stock'}>
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ITEM_ACTION_ICONS.revert}</svg>
                              Put back to normal
                            </button>
                          )}
                        </div>
                      ) : null}
                      {pickerKey === key && (subRecord?.status === 'pending' || subRecord?.status === 'selected') && (
                        <div className="sub-inline-picker">
                          <SubstitutePickerBody
                            orderId={order.id}
                            record={subRecord}
                            token={token}
                            canViewItemPrice={canViewItemPrice}
                            onCancel={() => setPickerKey(null)}
                            onConfirmed={rec => {
                              setPickerKey(null)
                              if (rec) upsertSubstitution(rec)
                              onSubstitutionChange?.()
                              toast?.success('Substitution saved')
                            }}
                          />
                        </div>
                      )}
                      {revertKey === key && subRecord && (
                        <ConfirmModal
                          message={`Put "${item.name}" back to normal? ${isSubstituted ? 'The chosen substitute will be removed and the original item restored.' : 'It will no longer be marked as out of stock.'}`}
                          confirmLabel="Yes, put back"
                          onConfirm={() => handleRevertSubstitution(subRecord, key)}
                          onCancel={() => setRevertKey(null)}
                        />
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {tab === 'notes' && (
          <div className="order-notes-body order-notes-tab">
            {notes.length === 0 && <div className="req-fb-empty">No notes yet. Notes are shared with everyone working on this order.</div>}
            {notes.map(n => (
              <div key={n.id} className="order-note">
                <div className="order-note-header">
                  <strong>{n.author_name}</strong>
                  {n.author_dept && <span className="order-note-dept">{n.author_dept}</span>}
                  <span className="order-note-time">{new Date(n.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                  <button className="order-note-action" title="Edit" onClick={() => { setEditingNote(n.id); setEditText(n.note) }}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                  </button>
                  <button className="order-note-action order-note-delete" title="Delete" onClick={() => handleDeleteNote(n.id)}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                  </button>
                </div>
                {editingNote === n.id ? (
                  <div className="order-note-edit">
                    <input className="form-input" value={editText} onChange={e => setEditText(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleEditNote(n.id)} autoFocus />
                    <button className="btn btn-primary" onClick={() => handleEditNote(n.id)} style={{ padding: '4px 10px', fontSize: 12 }}>Save</button>
                    <button className="btn btn-secondary" onClick={() => setEditingNote(null)} style={{ padding: '4px 10px', fontSize: 12 }}>Cancel</button>
                  </div>
                ) : (
                  <div className="order-note-text">{n.note}</div>
                )}
              </div>
            ))}
            <div className="order-note-input">
              <input className="form-input" value={newNote} onChange={e => setNewNote(e.target.value)} placeholder="Add a note..." onKeyDown={e => e.key === 'Enter' && submitNote()} />
              <button className="btn btn-primary" onClick={submitNote} disabled={!newNote.trim() || postingNote}>{postingNote ? '...' : 'Post'}</button>
            </div>
          </div>
        )}

        {tab === 'customer' && (
          <div className="packing-slip-info order-customer-tab">
            <div className="order-customer">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
              {order.customerName || 'No name on the order'}
            </div>
            <div className="order-detail-row">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>
              <span>{[orderTypeLabel(order).label, orderTypeLabel(order).dateTime].filter(Boolean).join(' | ')}</span>
            </div>
            {canViewCustomer && order.customer_phone && (
              <div className="order-detail-row">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.362 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.338 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
                <span>{order.customer_phone}</span>
              </div>
            )}
            {canViewCustomer && order.customer_email && (
              <div className="order-detail-row">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
                <span>{order.customer_email}</span>
              </div>
            )}
            {canViewCustomer && order.shipping_address && (
              <div className="order-detail-row">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
                <span>{order.shipping_address}</span>
              </div>
            )}
            {order.customer_note && (
              <div className="order-customer-note">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                <span><strong>Customer Note:</strong> {order.customer_note}</span>
              </div>
            )}
            {!canViewCustomer && <div className="req-fb-empty">Phone, email and address are only shown to roles allowed to see customer details.</div>}
          </div>
        )}
      </div>

      {/* ── Footer actions (pinned below the scroll area) ── */}
      <div className="req-footer req-footer-pinned req-footer-v2">
        {partialWarning && (
          <div className="partial-warning">
            <div className="partial-warning-title">Some ordered weight was not fully fulfilled</div>
            <div className="partial-warning-sub">Choose a reason for each partial item before marking this order ready.</div>
            {partialWarning.items.map(u => (
              <div key={u.key} className="partial-warning-item">
                <div className="partial-item-name">
                  <strong>{u.item.name}</strong>
                  <span>{u.total.toFixed(2)} of {u.requested} fulfilled</span>
                </div>
                <select className="form-select" value={partialWarning.reasons[u.key]?.reason || ''} onChange={e => updateReason(u.key, 'reason', e.target.value)}>
                  <option value="">Select reason...</option>
                  {PARTIAL_REASONS.map(reason => <option key={reason} value={reason}>{reason}</option>)}
                </select>
                {partialWarning.reasons[u.key]?.reason === 'Other' && (
                  <input className="form-input" placeholder="Describe the issue..." value={partialWarning.reasons[u.key]?.note || ''} onChange={e => updateReason(u.key, 'note', e.target.value)} />
                )}
              </div>
            ))}
            <div className="partial-warning-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setPartialWarning(null)}>Go Back</button>
              <button type="button" className="btn btn-primary btn-ml" onClick={confirmPartial} disabled={partialWarning.items.some(u => !partialWarning.reasons[u.key]?.reason)}>
                Confirm & Mark Ready
              </button>
            </div>
          </div>
        )}
        {order.fulfillment_note && fStatus !== 'in-progress' && (
          <div className="req-footer-done"><span>Note: {order.fulfillment_note}</span></div>
        )}
        {canFulfill && !partialWarning && (
          <input className="form-input req-footer-note" value={fulfillNote} onChange={e => setFulfillNote(e.target.value)} placeholder="Fulfillment note (optional)" />
        )}
        {priceChanges.length > 0 && (
          <button type="button" className="btn btn-secondary" style={{ width: '100%', marginBottom: 8 }} onClick={() => setPriceConfirm(true)} disabled={sendingPrices}>
            {sendingPrices ? 'Updating price…' : `Update order price (${priceChanges.length} item${priceChanges.length === 1 ? '' : 's'})`}
          </button>
        )}
        <div className="req-footer-row">
          {(() => {
            const more = []
            if (fStatus === 'done' && canUpdateStatus && canFulfillOrders) more.push({ id: 'reopen', label: 'Make Active', run: () => onAdvance({ ...order, fulfillment_status: 'done' }, { fulfillment_status: 'pending' }) })
            const notClosed = !['archived', 'trash', 'deleted'].includes(order.status)
            if (notClosed && canArchive) more.push({ id: 'archive', label: 'Archive', run: onArchive })
            if (notClosed && canTrash) more.push({ id: 'trash', label: 'Move to Trash', danger: true, run: onTrash })
            if (order.status === 'archived' && canTrash) more.push({ id: 'trash2', label: 'Move to Trash', danger: true, run: onTrash })
            if (order.status === 'trash' || order.status === 'deleted') {
              if (canArchive) more.push({ id: 'archive2', label: 'Archive', run: onArchive })
              if (canPermanentDelete) more.push({ id: 'delete', label: 'Permanently delete', danger: true, run: onPermanentDelete })
            }
            if (!more.length) return null
            return (
              <div className="req-actions-menu req-more-menu">
                <button type="button" className="btn btn-secondary req-action-btn" aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => setMoreOpen(o => !o)} disabled={busy}>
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
          {fStatus === 'pending' && canFulfillOrders && <span className="req-footer-hint">Start to scan or tick items</span>}
          {canFulfill && !allItemsDone && <span className="req-footer-hint">{doneCount} of {lineItems.length} packed</span>}
          {next && canFulfillOrders && !partialWarning ? (
            <button
              className={`btn ${next === 'done' ? 'btn-success' : 'btn-primary'} btn-ml`}
              onClick={handleAdvance}
              disabled={busy || (canFulfill && !allItemsDone)}
              title={canFulfill && !allItemsDone ? 'Check off items or add package weights first' : ''}
            >
              {busy ? 'Updating...' : canFulfill && !allItemsDone ? 'Pack every item first' : FULFILL_LABELS[fStatus] || 'Start'}
            </button>
          ) : fStatus === 'done' ? (
            <span className="req-footer-hint">✓ {order.delivered_at ? 'Delivered' : 'Fulfilled'}</span>
          ) : !fStatus && canUpdateStatus && canFulfillOrders ? (
            <button className="btn btn-primary btn-ml" onClick={() => onAdvance(order, { fulfillment_status: 'pending' })} disabled={busy}>
              {busy ? 'Updating...' : 'Make Active'}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function productStock(p) {
  const qty = p.portal_qoh ?? p.pos_qoh
  if (qty === null || qty === undefined) return null
  return Math.round(Number(qty) * 100) / 100
}

function productPrice(p) {
  const v = p.special_price ?? p.normal_price
  return v != null ? parseFloat(v) : null
}

function productName(p) {
  return (p.description || p.name || '').trim() || 'Unnamed product'
}

function productSku(p) {
  return p.item_code || p.plu || p.sku || ''
}

function SubstituteProductCard({ product, canViewItemPrice, onSelect }) {
  const stock = productStock(product)
  const price = productPrice(product)
  const initial = productName(product).charAt(0).toUpperCase() || '?'
  return (
    <div className="sub-product-card">
      <div className="sub-product-img-fallback">{initial}</div>
      <div className="sub-product-info">
        <strong className="sub-product-name">{productName(product)}</strong>
        <div className="sub-product-meta">
          {productSku(product) && <span>SKU: {productSku(product)}</span>}
          {product.upc && <span>UPC: {product.upc}</span>}
          {product.department_name && <span>{product.department_name}</span>}
        </div>
        <div className="sub-product-meta">
          {canViewItemPrice && price != null && <span className="sub-product-price">{money(price)}</span>}
          <span className={`sub-product-stock ${stock != null && stock <= 0 ? 'out' : ''}`}>
            {stock != null ? `${stock} in stock` : 'Stock unknown'}
          </span>
        </div>
      </div>
      <button type="button" className="btn btn-primary sub-select-btn" onClick={() => onSelect(product)}>Select Substitute</button>
    </div>
  )
}

// The pick-a-substitute + confirm logic, rendered inline on the Substitutions
// page (no drawer). Kept as its own component — not folded into
// SubstitutionsView — so the search/suggestions/confirm state resets cleanly
// per row without fighting the queue list's own state.
function SubstitutePickerBody({ orderId, record, token, canViewItemPrice, onConfirmed, onCancel }) {
  const alreadySelected = record.status === 'selected'
  const [phase, setPhase] = useState(alreadySelected ? 'confirm' : 'browse')
  const [filter, setFilter] = useState('same')
  const [search, setSearch] = useState('')
  const [products, setProducts] = useState([])
  const [loading, setLoading] = useState(true)
  const [deptResolved, setDeptResolved] = useState(false)
  const [deptName, setDeptName] = useState(record.original_department_name || '')
  const [selectedProduct, setSelectedProduct] = useState(alreadySelected ? {
    id: record.substitute_product_id,
    description: record.substitute_product_name,
    item_code: record.substitute_sku,
    upc: record.substitute_upc,
    department_name: record.substitute_department_name,
    normal_price: record.substitute_unit_price,
  } : null)
  const [subQty, setSubQty] = useState(alreadySelected ? record.substitute_quantity : (record.original_quantity || 1))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function runSearch(mode, term) {
    setLoading(true)
    setError('')
    if (mode === 'same') {
      const data = await fetchSubstitutionSuggestions(token, orderId, { itemKey: record.order_item_key, search: term })
      if (data.ok) {
        setProducts(data.products || [])
        setDeptResolved(!!data.department_resolved)
        if (data.department_name) setDeptName(data.department_name)
      } else {
        setError(data.error || 'Could not load suggestions')
      }
    } else {
      const data = await fetchInventoryProducts(token, { search: term, limit: 60 })
      if (data.ok) {
        const excludeUpc = record.original_upc
        const excludeSku = record.original_sku
        const filtered = (data.products || []).filter(p => {
          if (excludeUpc && p.upc === excludeUpc) return false
          if (excludeSku && p.item_code === excludeSku) return false
          const stock = productStock(p)
          if (stock != null && stock <= 0) return false
          return true
        })
        setProducts(filtered)
      } else {
        setError(data.error || 'Could not search inventory')
      }
    }
    setLoading(false)
  }

  useEffect(() => {
    if (phase !== 'browse') return
    runSearch(filter, search)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, phase])

  function handleSearchSubmit(e) {
    e.preventDefault()
    if (phase !== 'browse') return
    runSearch(filter, search)
  }

  function pickProduct(p) {
    setSelectedProduct(p)
    setSubQty(record.original_quantity || 1)
    setPhase('confirm')
  }

  async function confirmSubstitute() {
    setSaving(true)
    setError('')
    const res = await selectOrderSubstitute(token, orderId, record.id, {
      substituteProductId: selectedProduct.id,
      substituteQuantity: subQty,
    })
    setSaving(false)
    if (res.ok) onConfirmed(res.record)
    else setError(res.error || 'Could not save substitution')
  }

  const originalPrice = record.original_unit_price != null ? parseFloat(record.original_unit_price) : null
  const substitutePrice = phase === 'confirm' && selectedProduct
    ? (alreadySelected && selectedProduct.id === record.substitute_product_id ? parseFloat(record.substitute_unit_price) : productPrice(selectedProduct))
    : null
  const priceDiff = originalPrice != null && substitutePrice != null ? substitutePrice - originalPrice : null

  return (
    <>
      <div className="sub-original-box">
        <div className="sub-original-label">Original Item</div>
        <div className="sub-original-name">{record.original_product_name}</div>
        <div className="sub-original-meta">
          <span>Qty: {record.original_quantity}</span>
          {(record.original_sku || record.original_upc) && (
            <span>{record.original_sku ? `SKU: ${record.original_sku}` : `UPC: ${record.original_upc}`}</span>
          )}
          {record.original_department_name && <span>{record.original_department_name}</span>}
          {originalPrice != null && canViewItemPrice && <span>{money(originalPrice)}</span>}
        </div>
      </div>

      {phase === 'browse' && (
        <>
          <form className="sub-search-row" onSubmit={handleSearchSubmit}>
            <input
              className="form-input sub-search-input"
              placeholder="Search substitute by product, SKU or UPC..."
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            <button type="submit" className="btn btn-secondary sub-search-btn">Search</button>
          </form>

          <div className="sub-filter-row">
            <button type="button" className={`sub-filter-btn ${filter === 'same' ? 'active' : ''}`}
              disabled={!deptResolved && filter !== 'same'}
              onClick={() => setFilter('same')}>
              Same Department
            </button>
            <button type="button" className={`sub-filter-btn ${filter === 'all' ? 'active' : ''}`}
              onClick={() => setFilter('all')}>
              All Products
            </button>
          </div>

          <div className="sub-results-heading">
            {filter === 'same'
              ? (deptResolved ? `Suggested from ${deptName}` : search.trim() ? 'Search results' : 'Department not detected')
              : 'All Products'}
          </div>

          {error && <div className="sub-drawer-error">{error}</div>}

          <div className="sub-results-list">
            {loading && <div className="sub-results-empty">Loading products…</div>}
            {!loading && filter === 'same' && !deptResolved && !search.trim() && (
              <div className="sub-results-empty">
                Couldn't match this item to an inventory department. Try <strong>All Products</strong> or search by name/SKU/UPC above.
              </div>
            )}
            {!loading && !(filter === 'same' && !deptResolved && !search.trim()) && products.length === 0 && (
              <div className="sub-results-empty">No matching products found.</div>
            )}
            {!loading && products.map(p => (
              <SubstituteProductCard key={p.id} product={p} canViewItemPrice={canViewItemPrice} onSelect={pickProduct} />
            ))}
          </div>
        </>
      )}

      {phase === 'confirm' && selectedProduct && (
        <div className="sub-confirm-box">
          <div className="sub-confirm-row">
            <div className="sub-confirm-label">Original</div>
            <div className="sub-confirm-value">{record.original_product_name}</div>
          </div>
          <div className="sub-confirm-arrow">↓</div>
          <div className="sub-confirm-row">
            <div className="sub-confirm-label">Replace With</div>
            <div className="sub-confirm-value">{productName(selectedProduct)}</div>
          </div>

          <div className="sub-confirm-grid">
            <div>
              <div className="sub-confirm-label">Original Qty</div>
              <div className="sub-confirm-value">{record.original_quantity}</div>
            </div>
            <div>
              <div className="sub-confirm-label">Substitute Qty</div>
              <input
                type="number" min="0" step="any" className="form-input sub-qty-input"
                value={subQty}
                onChange={e => setSubQty(e.target.value)}
              />
            </div>
          </div>

          {canViewItemPrice && (
            <div className="sub-confirm-grid">
              <div>
                <div className="sub-confirm-label">Original Price</div>
                <div className="sub-confirm-value">{originalPrice != null ? money(originalPrice) : '—'}</div>
              </div>
              <div>
                <div className="sub-confirm-label">Substitute Price</div>
                <div className="sub-confirm-value">{substitutePrice != null ? money(substitutePrice) : '—'}</div>
              </div>
            </div>
          )}

          {canViewItemPrice && priceDiff != null && (
            <div className={`sub-price-diff ${priceDiff > 0 ? 'up' : priceDiff < 0 ? 'down' : ''}`}>
              Price Difference: {priceDiff > 0 ? '+' : ''}{money(priceDiff)}
            </div>
          )}

          {error && <div className="sub-drawer-error">{error}</div>}

          <div className="sub-confirm-actions">
            <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => { setPhase('browse'); setSelectedProduct(null) }}>Back</button>
            <button type="button" className="btn btn-secondary" disabled={saving} onClick={onCancel}>Cancel</button>
            <button type="button" className="btn btn-primary" disabled={saving} onClick={confirmSubstitute}>
              {saving ? 'Saving…' : 'Confirm Substitute'}
            </button>
          </div>
        </div>
      )}
    </>
  )
}

function subStatusLabel(status) {
  return { pending: 'Needs Substitute', selected: 'SUBSTITUTED', cancelled: 'Cancelled', completed: 'Completed' }[status] || status
}
function subStatusBadgeClass(status) {
  return { pending: 'fulfill-badge-sub-pending', selected: 'fulfill-badge-substituted', completed: 'fulfill-badge-done', cancelled: 'fulfill-badge-manual' }[status] || ''
}
function formatSubDateTime(v) {
  if (!v) return ''
  const d = new Date(String(v).replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return v
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

// Substitutions operational queue. Deliberately independent of the order
// views above — an order stays in Current Orders regardless of what shows
// here; this just reads the same order_item_substitutions feed. "Choose
// Substitute" expands SubstitutePickerBody inline on this same page (no
// drawer) — the exact same picking/confirming logic the old overlay drawer
// used, just rendered in a plain container instead of an overlay.
function SubstitutionsView({ subFeed, orders, allWooOrders, canViewItemPrice, token, onOpenOrder, onRefresh, focusedSubstitution, onFocusHandled }) {
  const [subTab, setSubTab] = useState('pending')
  const [search, setSearch] = useState('')
  const [deptFilter, setDeptFilter] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [expandedId, setExpandedId] = useState(null)
  const [revertRow, setRevertRow] = useState(null)
  const [revertBusy, setRevertBusy] = useState(false)
  const [revertError, setRevertError] = useState('')

  // Undo a mistaken "Out of Stock" / substitute pick: cancels the substitution
  // record so the item goes back to a normal, un-substituted line on the order.
  async function confirmRevert() {
    if (!revertRow) return
    setRevertBusy(true)
    const res = await cancelOrderSubstitution(token, revertRow.order_id, revertRow.id)
    setRevertBusy(false)
    if (res.ok) {
      setRevertRow(null)
      setRevertError('')
      if (expandedId === revertRow.id) setExpandedId(null)
      onRefresh?.()
    } else {
      setRevertError(res.error || 'Could not put this item back to normal')
    }
  }

  // Arrived here via "Out of Stock" on a specific item — surface it with the
  // existing queue UI (no new product-list UI): jump to the status it's
  // actually in and pre-fill the search with its order number so it's the
  // only row showing. Consumed once, then cleared by the parent.
  useEffect(() => {
    if (!focusedSubstitution) return
    setSubTab(focusedSubstitution.status === 'selected' ? 'selected' : 'pending')
    setSearch(focusedSubstitution.order_number || String(focusedSubstitution.order_id || ''))
    setDeptFilter('')
    setTypeFilter('all')
    setDateFrom('')
    setDateTo('')
    onFocusHandled?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedSubstitution])

  const orderLookup = {}
  ;[...(orders || []), ...(allWooOrders || [])].forEach(o => { orderLookup[String(o.id)] = o })

  const enriched = subFeed.map(row => {
    const ord = orderLookup[String(row.order_id)]
    return {
      ...row,
      customerName: ord?.customerName || '',
      orderType: ord?._orderType || '',
      orderNumberDisplay: row.order_number || ord?.number || row.order_id,
    }
  })

  const counts = {
    pending: enriched.filter(r => r.status === 'pending').length,
    selected: enriched.filter(r => r.status === 'selected').length,
    completed: enriched.filter(r => r.status === 'completed').length,
  }

  const byTab = enriched.filter(r => r.status === subTab)
  const departments = Array.from(new Set(byTab.map(r => r.original_department_name).filter(Boolean))).sort()

  let filtered = byTab
  if (deptFilter) filtered = filtered.filter(r => r.original_department_name === deptFilter)
  if (typeFilter !== 'all') filtered = filtered.filter(r => r.orderType === typeFilter)
  if (dateFrom) filtered = filtered.filter(r => (r.created_at || '').slice(0, 10) >= dateFrom)
  if (dateTo) filtered = filtered.filter(r => (r.created_at || '').slice(0, 10) <= dateTo)
  if (search.trim()) {
    const q = search.trim().toLowerCase()
    filtered = filtered.filter(r =>
      String(r.orderNumberDisplay).toLowerCase().includes(q) ||
      (r.customerName || '').toLowerCase().includes(q) ||
      (r.original_product_name || '').toLowerCase().includes(q) ||
      (r.substitute_product_name || '').toLowerCase().includes(q)
    )
  }

  return (
    <div className="sub-view">
      <div className="tc-tabs" style={{ marginBottom: 12 }}>
        <button className={subTab === 'pending' ? 'active' : ''} onClick={() => setSubTab('pending')}>Needs Substitute <span className="orders-tab-count">{counts.pending}</span></button>
        <button className={subTab === 'selected' ? 'active' : ''} onClick={() => setSubTab('selected')}>Selected <span className="orders-tab-count">{counts.selected}</span></button>
        <button className={subTab === 'completed' ? 'active' : ''} onClick={() => setSubTab('completed')}>Completed <span className="orders-tab-count">{counts.completed}</span></button>
      </div>

      <div className="orders-filter-bar">
        <div className="orders-filter-row">
          <div className="orders-search-wrap">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
            <input type="text" className="form-input orders-search-input" placeholder="Search order #, customer or item..." value={search} onChange={e => setSearch(e.target.value)} />
            {search && <button type="button" className="orders-search-clear" onClick={() => setSearch('')}>✕</button>}
          </div>
          <select className="form-select" value={deptFilter} onChange={e => setDeptFilter(e.target.value)}>
            <option value="">All Departments</option>
            {departments.map(d => <option key={d} value={d}>{d}</option>)}
          </select>
          <select className="form-select" value={typeFilter} onChange={e => setTypeFilter(e.target.value)}>
            <option value="all">All Order Types</option>
            <option value="delivery">Delivery</option>
            <option value="pickup">Pickup</option>
            <option value="shipping">Shipping</option>
          </select>
          <div className="drp-field"><span>Dates</span><DateRangePicker from={dateFrom} to={dateTo} onChange={(f, t) => { setDateFrom(f); setDateTo(t) }} /></div>
        </div>
      </div>

      <div className="sec-label">
        {subTab === 'pending' ? 'Needs Substitute' : subTab === 'selected' ? 'Selected' : 'Completed'}
        <span className="sec-label-count">{filtered.length}</span>
      </div>

      {filtered.length === 0 ? (
        <div className="empty-state">
          <div className="empty-title">
            {subTab === 'pending' ? 'No items need a substitute' : subTab === 'selected' ? 'No selected substitutions' : 'No completed substitutions'}
          </div>
          <div className="empty-sub">Substitution activity will appear here.</div>
        </div>
      ) : (
        <div className="sub-queue-list">
          {filtered.map(row => (
            <div key={row.id} className="sub-queue-card">
              <div className="sub-queue-top">
                <span className="sub-queue-order">Order #{row.orderNumberDisplay}</span>
                <span className={`fulfill-badge ${subStatusBadgeClass(row.status)}`}>{subStatusLabel(row.status)}</span>
              </div>
              <div className="sub-queue-meta">
                {row.customerName && <span>{row.customerName}</span>}
                {row.orderType && <span className="sub-queue-type">{row.orderType}</span>}
                <span>{formatSubDateTime(row.created_at)}</span>
              </div>

              {row.status === 'selected' ? (
                <>
                  <div className="sub-swap-row" style={{ marginTop: 6 }}>
                    <span className="sub-swap-original">{row.original_product_name}</span>
                    <span className="sub-swap-arrow">→</span>
                    <span className="sub-swap-new">{(row.substitute_product_name || '').trim()}</span>
                  </div>
                  <div className="sub-queue-meta">
                    <span>Employee: {row.updated_by_name || row.created_by_name || '—'}</span>
                    <span>{formatSubDateTime(row.updated_at)}</span>
                  </div>
                </>
              ) : (
                <div className="sub-queue-item">
                  <strong>{row.original_product_name}</strong> ×{row.original_quantity}
                </div>
              )}
              {row.original_department_name && <div className="sub-queue-meta"><span>{row.original_department_name}</span></div>}

              <div className="sub-queue-actions">
                <button type="button" className="btn btn-secondary" onClick={() => onOpenOrder(row.order_id)}>Open Order</button>
                {row.status === 'pending' && (
                  <button type="button" className="fulfill-sub-btn" onClick={() => setExpandedId(id => id === row.id ? null : row.id)}>
                    {expandedId === row.id ? 'Close' : 'Choose Substitute'}
                  </button>
                )}
                {(row.status === 'pending' || row.status === 'selected') && (
                  <button type="button" className="btn btn-secondary" onClick={() => { setRevertError(''); setRevertRow(row) }}>
                    Put Back to Normal
                  </button>
                )}
              </div>

              {expandedId === row.id && (
                <div className="sub-inline-picker">
                  <SubstitutePickerBody
                    orderId={row.order_id}
                    record={row}
                    token={token}
                    canViewItemPrice={canViewItemPrice}
                    onCancel={() => setExpandedId(null)}
                    onConfirmed={() => { setExpandedId(null); onRefresh?.() }}
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {revertRow && (
        <ConfirmModal
          message={
            <>
              Put <strong>{revertRow.original_product_name}</strong> on Order #{revertRow.orderNumberDisplay} back to normal?
              {revertRow.status === 'selected' ? ' The chosen substitute will be removed and the original item restored.' : ' It will no longer be marked as needing a substitute.'}
              {revertError && <span style={{ display: 'block', color: 'var(--danger, #c0392b)', marginTop: 8 }}>{revertError}</span>}
            </>
          }
          confirmLabel={revertBusy ? 'Saving…' : 'Yes, put back'}
          onConfirm={() => { if (!revertBusy) confirmRevert() }}
          onCancel={() => { if (!revertBusy) { setRevertRow(null); setRevertError('') } }}
        />
      )}
    </div>
  )
}
