// Shared bits for vendor catalog requests (department → Office → vendor):
// Kelly's Meat Requests (source_type 'meat_catalog') and other vendor
// catalogs such as Imperial Dade ('vendor_catalog'). Both share the same
// Office workflow. Mirrors the backend's MEAT_OFFICE_STATUSES /
// MEAT_OFFICE_EDITABLE_STATUSES / canProcessMeatRequest.

export const MEAT_OFFICE_STATUSES = [
  { value: 'draft', label: 'Draft', badge: 'badge-pending' },
  { value: 'submitted', label: 'Submitted', badge: 'badge-pending' },
  { value: 'office_reviewing', label: 'Office Reviewing', badge: 'badge-progress' },
  { value: 'ready_to_email', label: 'Ready to Email Vendor', badge: 'badge-progress' },
  { value: 'email_sent', label: 'Email Sent', badge: 'badge-progress' },
  { value: 'partially_ordered', label: 'Partially Ordered', badge: 'badge-progress' },
  { value: 'ordered', label: 'Ordered', badge: 'badge-progress' },
  { value: 'completed', label: 'Completed', badge: 'badge-fulfilled' },
  { value: 'rejected', label: 'Rejected', badge: 'badge-urgent' },
  { value: 'cancelled', label: 'Cancelled', badge: 'badge-done' },
]
const STATUS_BY_VALUE = Object.fromEntries(MEAT_OFFICE_STATUSES.map(s => [s.value, s]))

export const MEAT_EDITABLE_STATUSES = new Set(['draft', 'submitted', 'office_reviewing', 'ready_to_email', 'partially_ordered'])
export const MEAT_EMAILED_STATUSES = new Set(['email_sent', 'partially_ordered', 'ordered', 'completed'])
export const MEAT_CLOSED_STATUSES = new Set(['completed', 'rejected', 'cancelled'])

export const MEAT_UNITS = [
  { value: 'case', label: 'Case' },
  { value: 'box', label: 'Box' },
  { value: 'pcs', label: 'Piece' },
  { value: 'lb', label: 'lb' },
  { value: 'pack', label: 'Pack' },
  { value: 'other', label: 'Other' },
]
const UNIT_LABEL = Object.fromEntries(MEAT_UNITS.map(u => [u.value, u.label]))
export const meatUnitLabel = unit => UNIT_LABEL[unit] || unit || ''

// Any vendor catalog request (Kelly's Meat Request or e.g. Imperial Dade).
export const isMeatRequest = req => req?.source_type === 'meat_catalog' || req?.source_type === 'vendor_catalog'
export const isKellysMeatRequest = req => req?.source_type === 'meat_catalog'

// "IMPERIAL DADE" → "Imperial Dade"; mixed-case names ("Kelly's") unchanged.
export function vendorDisplayName(name) {
  const text = String(name || '').trim()
  if (!text || text !== text.toUpperCase()) return text
  return text.toLowerCase().replace(/(^|[\s/&(-])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase())
}
// Short label + icon for a vendor catalog request (tags, banners, emails).
export function vendorRequestKind(req) {
  return isKellysMeatRequest(req)
    ? { icon: '🥩', label: 'Meat Request', banner: 'MEAT REQUEST', orderNoun: 'Meat Order Request' }
    : { icon: '📦', label: 'Vendor Request', banner: `${vendorDisplayName(req?.vendor_name).toUpperCase() || 'VENDOR'} REQUEST`, orderNoun: 'Order Request' }
}
export const meatOfficeStatus = req => STATUS_BY_VALUE[req?.office_status || 'submitted'] || STATUS_BY_VALUE.submitted

// REQ-000123 style used in the Email Vendor link.
export const meatRequestNumber = id => `REQ-${String(id).padStart(6, '0')}`
export const parseRequestNumber = value => {
  const digits = String(value || '').replace(/\D/g, '')
  return digits ? String(Number(digits)) : ''
}

// Office / Owner / Admin only (mirrors backend canProcessMeatRequest +
// VENDOR_REQUEST_ADMIN_ROLES). With `req`, the requesting department can
// never process its own request.
const VENDOR_REQUEST_ADMIN_ROLES = ['admin_manager', 'office_admin']
export function canProcessMeatRequests(dept, access, req = null) {
  if (access?.has('*')) return true
  if (dept?.id === 'meat') return false
  if (req && dept?.id && dept.id === req.from_dept) return false
  return dept?.id === 'office' || VENDOR_REQUEST_ADMIN_ROLES.includes(access?.role?.id)
}

export function requestLineKey(line, index) {
  return String(line.line_id || line.requisition_item_id || `line_${index}`)
}

// Requested values always come from request_items; the order values come
// from vendor_order when Office changed them, otherwise they equal requested.
export function meatOrderLines(req) {
  const lines = Array.isArray(req?.request_items) ? req.request_items : []
  const orderLines = req?.vendor_order?.lines || {}
  return lines.map((line, index) => {
    const key = requestLineKey(line, index)
    const order = orderLines[key]
    return {
      key,
      name: line.name,
      itemCode: line.item_code || '',
      custom: line.custom === true, // typed by the department, not in the vendor catalog
      requestedQuantity: String(line.quantity ?? ''),
      requestedUnit: line.unit || '',
      notes: line.notes || '',
      orderQuantity: order ? String(order.order_quantity) : String(line.quantity ?? ''),
      orderUnit: order ? order.order_unit : (line.unit || ''),
      vendorNotes: order?.vendor_notes || '',
      unitPrice: order?.unit_price ?? '', // per order unit, entered by Office; '' = no price
      adjusted: !!order && (Number(order.order_quantity) !== Number(line.quantity) || order.order_unit !== line.unit),
      adjustedBy: order?.updated_by || '',
    }
  })
}

// ── Vendor email draft (Requisitions → Email Vendor) ────────────────────────
// One requisition → one email listing every line at its ORDER quantity
// (Office's adjustment when there is one; otherwise the requested amount).
// Lines Office set to 0 are left out of the email but stay on the request.

const UNIT_PLURAL = { case: ['Case', 'Cases'], box: ['Box', 'Boxes'], pcs: ['Piece', 'Pieces'], lb: ['lb', 'lb'], pack: ['Pack', 'Packs'], other: ['', ''] }

function formatQty(value) {
  const n = Number(value)
  return Number.isFinite(n) ? String(Number(n.toFixed(3))) : String(value || '')
}

export function quantityPhrase(quantity, unit) {
  const [one, many] = UNIT_PLURAL[unit] || [unit || '', unit || '']
  const qty = formatQty(quantity)
  const word = Number(qty) === 1 ? one : many
  return word ? `${qty} ${word}` : qty
}

export function formatLongDate(value) {
  if (!value) return ''
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? new Date(`${value}T00:00:00`) : new Date(value)
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
}

export const vendorEmailLines = req => meatOrderLines(req).filter(line => Number(line.orderQuantity) > 0)

// Kelly's: "… - Meat Order Request - REQ-…" (unchanged). Other vendor
// catalogs name the vendor: "… - Imperial Dade Order Request - REQ-…".
export function buildVendorEmailSubject(req, business) {
  const noun = isKellysMeatRequest(req) ? vendorRequestKind(req).orderNoun : `${vendorDisplayName(req.vendor_name) || 'Vendor'} Order Request`
  return `${business?.name || 'International Food Market'} - ${noun} - ${meatRequestNumber(req.id)}`
}

export function buildVendorEmailBody(req, business) {
  return isKellysMeatRequest(req) ? buildKellysEmailBody(req, business) : buildCatalogVendorEmailBody(req, business)
}

// Non-Kelly's vendor catalogs (Imperial Dade, …): each item lists the vendor's
// Item Code (only when the catalog has one — never invented) above the ORDER
// quantity Office approved.
function buildCatalogVendorEmailBody(req, business) {
  const businessName = business?.name || 'International Food Market'
  const out = [
    `Hello ${vendorDisplayName(req.vendor_name) || 'Vendor'} Team,`,
    '',
    `Please see our order request from ${businessName} below.`,
    '',
    `Request #: ${meatRequestNumber(req.id)}`,
  ]
  if (req.needed_by) out.push(`Needed By: ${formatLongDate(req.needed_by)}`)
  out.push('', 'Items:', '')
  vendorEmailLines(req).forEach((line, index) => {
    out.push(`${index + 1}. ${line.name}`)
    if (line.itemCode) out.push(`   Item Code: ${line.itemCode}`)
    out.push(`   Quantity: ${quantityPhrase(line.orderQuantity, line.orderUnit)}`)
    if (line.vendorNotes) out.push(`   Note: ${line.vendorNotes}`)
    out.push('')
  })
  out.push('Please confirm availability and expected delivery.', '', 'Thank you,', '', businessName)
  if (business?.address) out.push(business.address)
  if (business?.phone) out.push(business.phone)
  return out.join('\n')
}

// Kelly's Meat Request email. The item code is listed once the catalog has one.
function buildKellysEmailBody(req, business) {
  const businessName = business?.name || 'International Food Market'
  const out = [
    `Hello ${vendorDisplayName(req.vendor_name) || 'Vendor'} Team,`,
    '',
    `Please see our ${vendorRequestKind(req).orderNoun.toLowerCase()} from ${businessName} below.`,
    '',
    `Request #: ${meatRequestNumber(req.id)}`,
  ]
  if (req.needed_by) out.push(`Needed By: ${formatLongDate(req.needed_by)}`)
  out.push('', 'Items Requested:', '')
  vendorEmailLines(req).forEach((line, index) => {
    out.push(`${index + 1}. ${line.name}`)
    if (line.itemCode) out.push(`   Item Code: ${line.itemCode}`)
    out.push(`   Quantity: ${quantityPhrase(line.orderQuantity, line.orderUnit)}`)
    if (line.vendorNotes) out.push(`   Note: ${line.vendorNotes}`)
    out.push('')
  })
  out.push('Notes:', 'Please confirm availability and expected delivery.', '', 'Thank you,', '', businessName)
  if (business?.address) out.push(business.address)
  if (business?.phone) out.push(business.phone)
  return out.join('\n')
}

export function parseEmailList(value) {
  return String(value || '').split(/[,;\s]+/).map(s => s.trim()).filter(Boolean)
}
export const isValidEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
