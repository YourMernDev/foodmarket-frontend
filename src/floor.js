// Shared constants/helpers for the Floor Operations module (mirrors the
// catalog.js / barcode.js convention of small shared utility files under src/).

export const PHYSICAL_STATUSES = ['EXPECTED', 'ARRIVED', 'RECEIVING', 'UNLOADING', 'STAGED', 'SHELVING', 'SHELVED', 'PHYSICAL_COMPLETE', 'CANCELLED']
export const MARKT_STATUSES = ['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED', 'NEEDS_CORRECTION']
export const HANDOFF_STATUSES = ['NOT_READY', 'READY', 'SENT', 'ACCEPTED', 'RETURNED_FOR_FLOOR_ACTION', 'FLOOR_RESPONSE_SUBMITTED', 'INVENTORY_COMPLETED']
export const TASK_STATUSES = ['OPEN', 'ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'WAITING', 'COMPLETED', 'CANNOT_COMPLETE', 'CANCELLED']
export const MOVEMENT_STATUSES = ['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANNOT_COMPLETE', 'CANCELLED']
export const REQUEST_STATUSES = ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'RESPONSE_SUBMITTED', 'ACCEPTED', 'RETURNED', 'CANCELLED']
export const ISSUE_STATUSES = ['OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS', 'WAITING', 'RESOLVED', 'CLOSED', 'CANCELLED']

export const TASK_TYPES = [
  ['RECEIVE_DELIVERY', 'Receive Delivery'], ['UNLOAD_DELIVERY', 'Unload Delivery'], ['STAGE_PRODUCTS', 'Stage Products'],
  ['SHELVE_DELIVERY', 'Shelve Delivery'], ['SHELVE_DEPARTMENT', 'Shelve Department/Area'], ['MOVE_PRODUCT', 'Move Product'],
  ['RESTOCK_PRODUCT', 'Restock Product'], ['VERIFY_QUANTITY', 'Verify Quantity'], ['TAKE_PRODUCT_PHOTOS', 'Take Product Photos'],
  ['TAKE_BARCODE_PHOTO', 'Take Barcode Photo'], ['CHECK_CASE_COUNT', 'Check Case Count'], ['LOCATE_PRODUCT', 'Locate Product'],
  ['CHECK_DAMAGE', 'Check Damage'], ['CORRECT_SHELF', 'Correct Shelf'], ['OTHER', 'Other'],
]
export const SHELVING_AREAS = ['Frozen', 'Grocery Aisles', 'Beverages', 'Produce', 'Cooler', 'Freezer', 'Warehouse', 'Back Stock', 'Meat', 'Deli']
export const MOVEMENT_REASONS = ['New Delivery', 'Shelving', 'Restocking', 'Back Stock', 'Department Transfer', 'Shelf Correction', 'Damage Hold', 'Vendor Return Preparation', 'Warehouse Transfer', 'Other']
export const REQUEST_TYPES = [
  ['FRONT_PHOTO', 'Front Product Photo'], ['BACK_LABEL_PHOTO', 'Back Label Photo'], ['RETAIL_BARCODE_PHOTO', 'Retail Barcode Photo'],
  ['CASE_BARCODE_PHOTO', 'Case Barcode Photo'], ['CARTON_LABEL_PHOTO', 'Carton Label Photo'], ['CONFIRM_QUANTITY', 'Confirm Quantity'],
  ['CONFIRM_CASE_COUNT', 'Confirm Case Count'], ['CONFIRM_SIZE', 'Confirm Size'], ['CONFIRM_FLAVOR', 'Confirm Flavor'],
  ['LOCATE_PRODUCT', 'Locate Product'], ['DAMAGE_PHOTO', 'Damage Photo'], ['WRONG_PRODUCT_CONFIRMATION', 'Wrong Product Confirmation'], ['OTHER', 'Other'],
]
export const ISSUE_TYPES = [
  ['MISSING_PRODUCT', 'Missing Product'], ['SHORT_QUANTITY', 'Short Quantity'], ['EXTRA_QUANTITY', 'Extra Quantity'],
  ['DAMAGED_CARTON', 'Damaged Carton'], ['DAMAGED_UNITS', 'Damaged Units'], ['WRONG_PRODUCT', 'Wrong Product'],
  ['WARM_FROZEN_PRODUCT', 'Warm Frozen Product'], ['EXPIRED_PRODUCT', 'Expired Product'], ['SHORT_DATED_PRODUCT', 'Short-Dated Product'],
  ['PRODUCT_NOT_LOCATED', 'Product Cannot Be Located'], ['BARCODE_MISMATCH', 'Barcode Does Not Match'], ['SHELF_FULL', 'Shelf Full'],
  ['WRONG_SHELF', 'Wrong Shelf'], ['MISSING_PRICE_LABEL', 'Missing Price Label'], ['WRONG_PRICE_LABEL', 'Wrong Price Label'], ['OTHER', 'Other'],
]
export const DOCUMENT_CATEGORIES = [
  ['sales_order', 'Sales Order'], ['purchase_order', 'Purchase Order'], ['invoice', 'Invoice'],
  ['packing_slip', 'Packing Slip'], ['delivery_receipt', 'Delivery Receipt'], ['bill_of_lading', 'Bill of Lading'], ['other', 'Other'],
]
export const RESTOCK_FAILURE_REASONS = ['No back stock found', 'Wrong shelf location', 'Product not found', 'Barcode does not match', 'Shelf is full', 'Product damaged', 'Quantity unavailable', 'Other']

const TONE = {
  // physical
  EXPECTED: 'neutral', ARRIVED: 'info', RECEIVING: 'info', UNLOADING: 'info', STAGED: 'warn', SHELVING: 'warn', SHELVED: 'success', PHYSICAL_COMPLETE: 'success', CANCELLED: 'danger',
  // markt
  NOT_STARTED: 'neutral', IN_PROGRESS: 'info', COMPLETED: 'success', NEEDS_CORRECTION: 'danger',
  // handoff
  NOT_READY: 'neutral', READY: 'info', SENT: 'purple', ACCEPTED: 'success', RETURNED_FOR_FLOOR_ACTION: 'danger', FLOOR_RESPONSE_SUBMITTED: 'warn', INVENTORY_COMPLETED: 'success',
  // tasks / movements
  OPEN: 'neutral', ASSIGNED: 'info', WAITING: 'warn', CANNOT_COMPLETE: 'danger',
  // requests
  RESPONSE_SUBMITTED: 'warn', RETURNED: 'danger',
  // issues
  ACKNOWLEDGED: 'info', RESOLVED: 'success', CLOSED: 'neutral',
}
export function floorTone(status) { return TONE[status] || 'neutral' }
export function floorPillClass(status) { return `inv-status-pill floor-pill-${floorTone(status)}` }
export function floorLabel(status) { return String(status || '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) }

export function fmtDateTime(iso) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
export function fmtDate(d) {
  if (!d) return '—'
  return d
}
export function labelFor(list, value) {
  const found = list.find(([v]) => v === value)
  return found ? found[1] : (value || '—')
}
export function employeeOptions(config) {
  return (config?.employees || []).filter(e => e.active !== false).map(e => ({ id: e.id, name: e.displayName || [e.firstName, e.lastName].filter(Boolean).join(' ') || e.id }))
}
export function employeeName(config, id) {
  if (!id) return null
  const e = (config?.employees || []).find(e => String(e.id) === String(id))
  return e ? (e.displayName || [e.firstName, e.lastName].filter(Boolean).join(' ') || e.id) : id
}
