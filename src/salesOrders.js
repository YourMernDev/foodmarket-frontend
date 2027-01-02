// Purchase orders (department request → Office → outside vendor). Mirrors the
// API's salesOrder.service: a purchase belongs to the inventory page that takes
// the department's orders, a service request is typed in by hand.
import { MEAT_CLOSED_STATUSES, isMeatRequest, meatOfficeStatus, meatOrderLines } from './meatRequest.js'

const DEFAULT_ORDER_DEPTS = ['meat']

// Departments whose purchase orders go to an inventory page. Only Inventory 2 can
// record a purchase order's invoice today, so it is the only page that takes them.
export const workspaceOrderDepts = workspace => workspace?.id !== 'inventory2' ? []
  : Array.isArray(workspace.orderDepts) ? workspace.orderDepts : DEFAULT_ORDER_DEPTS

export function orderWorkspace(config, deptId) {
  const pages = config?.inventoryWorkspaces?.length ? config.inventoryWorkspaces : [{ id: 'inventory2', name: 'Inventory 2' }]
  return pages.find(page => workspaceOrderDepts(page).includes(deptId)) || null
}
export const workspaceName = (config, id) => config?.inventoryWorkspaces?.find(page => page.id === id)?.name || (id === 'inventory2' ? 'Inventory 2' : id || '')

// Same rule as adding a meat invoice in Inventory 2.
export const canRecordOrderInvoice = (dept, access) =>
  !!access && (access.has('*') || access.has('inventory.invoices.create') || access.has('settings.salesApi') || (!access.frontEnd && dept?.id === 'manager'))

const INVOICE_STATUSES = new Set(['partially_ordered', 'ordered', 'completed'])
export const orderHasInvoice = order => !!(order.meat_invoice_id || order.invoice_number || order.invoice_amount != null || order.attachment_id)
// `row` carries the request's own status fields (a request, or a purchase order from the list).
export const orderNeedsInvoice = (order, row) => order.kind === 'purchase' && !order.meat_invoice_id && INVOICE_STATUSES.has(row.office_status)
export const orderIsClosed = row => isMeatRequest(row)
  ? MEAT_CLOSED_STATUSES.has(meatOfficeStatus(row).value) : ['fulfilled', 'declined', 'archived'].includes(row.status)

const SERVICE_STATUS = { pending: ['Open', 'badge-pending'], progress: ['Open', 'badge-progress'], fulfilled: ['Completed', 'badge-fulfilled'], declined: ['Declined', 'badge-urgent'], archived: ['Archived', 'badge-done'] }
export function orderStatus(row) {
  if (isMeatRequest(row)) return meatOfficeStatus(row)
  const [label, badge] = SERVICE_STATUS[row.status] || [row.status, 'badge-pending']
  return { label, badge }
}

export const orderedLines = row => meatOrderLines(row).filter(line => Number(line.orderQuantity) > 0)
// { total, complete }: total is null without any price; complete is false while some items have none.
export function orderTotal(row) {
  const lines = orderedLines(row)
  const priced = lines.filter(line => line.unitPrice !== '')
  return {
    total: priced.length ? priced.reduce((sum, line) => sum + Math.round(Number(line.orderQuantity) * Number(line.unitPrice) * 100) / 100, 0) : null,
    complete: priced.length === lines.length,
  }
}
