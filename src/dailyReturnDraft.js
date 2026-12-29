// Daily Return → Vendor Credit draft in one tap. Only saves a draft: nothing is issued
// and the Daily Return item stays Available until the credit memo itself is saved.
import { fetchCreditMemoDrafts, fetchCreditMemoDraft, saveCreditMemoDraft } from './api.js'

// Same order as Credit Memo → Daily Return: a cost staff chose, then the imported sheet cost,
// the vendor's Inventory / invoice cost, then the cost saved on the entry.
export function draftUnitCost(row) {
  if (Number(row.chosen_cost) > 0) return Number(row.chosen_cost)
  const saved = Number(row.unit_price) > 0 ? Number(row.unit_price) : null
  if (row.import_details && saved !== null) return saved
  if (row.inventory_cost_status === 'FOUND' && Number(row.inventory_cost_per_unit) > 0) return Number(row.inventory_cost_per_unit)
  return saved
}

const invoiceOf = row => ((row.import_details ? row.import_details.invoice : row.receiving_source?.invoice_number) || '').trim()

export async function addToVendorCreditDraft(token, row) {
  // The server only credits items marked "Send back" (when a decision exists).
  if (row.return_decision && row.return_decision !== 'SEND_BACK') {
    throw new Error(`Mark ${row.item_name} "Send back" in Credit Memo → Daily Return first.`)
  }
  const list = await fetchCreditMemoDrafts(token)
  if (!list.ok) throw new Error(list.error || 'Could not load drafts.')
  // Every Daily Return draft is read: the item may sit in another vendor's from before an edit.
  const drafts = []
  for (const d of (list.drafts || []).filter(d => d.source === 'daily_return')) {
    const found = await fetchCreditMemoDraft(token, d.id)
    if (!found.ok) throw new Error(found.error || 'Could not open the existing draft.')
    drafts.push(found.draft)
  }
  const isVendor = d => d.vendorName === row.vendor_name && String(d.vendorId) === String(row.vendor_id || '')
  const holding = drafts.find(d => (d.payload?.dailyReturnIds || []).includes(row.id))
  if (holding && !isVendor(holding)) {
    throw new Error(`${row.item_name} is still in the ${holding.vendorName} draft. Remove it there first (Credit Memo → Drafts).`)
  }
  // One Daily Return draft per vendor: later items are added to it.
  const draft = holding || drafts.find(isVendor)
  const invoice = invoiceOf(row)
  const item = {
    description: row.item_name,
    quantity: String(Number(row.quantity)),
    unit: row.inventory_unit || 'pcs',
    unitPrice: String(draftUnitCost(row)),
    productId: row.matched_inventory_product_id || row.item_id || null,
    upc: row.barcode || null,
    itemCode: row.inventory_item_code || null,
    source: Number(row.is_other) === 1 ? 'MANUAL' : 'INVENTORY_PRODUCT',
    priceSource: row.inventory_cost_status === 'FOUND' ? row.inventory_cost_source : 'MANUAL_COST',
    invoiceNumber: invoice || null,
    _returnId: row.id,
  }
  const items = [...(draft?.payload?.items || [])]
  const at = items.findIndex(i => String(i._returnId) === String(row.id))
  if (holding && at >= 0) {
    // Edited since it was drafted: bring the line up to date.
    if (Number(items[at].quantity) === Number(item.quantity) && Number(items[at].unitPrice) === Number(item.unitPrice)
      && (items[at].invoiceNumber || null) === item.invoiceNumber) {
      return `${row.item_name} is already in the ${row.vendor_name} draft.`
    }
    items[at] = { ...items[at], quantity: item.quantity, unitPrice: item.unitPrice, priceSource: item.priceSource, invoiceNumber: item.invoiceNumber }
  } else {
    items.push(item)
  }
  // Invoice reference: every invoice listed; blank if any item has none (never guess).
  let invoiceRef = invoice
  if (holding) {
    const refs = items.map(i => i.invoiceNumber)
    const moved = (draft.payload.items[at]?.invoiceNumber || null) !== item.invoiceNumber
    invoiceRef = !moved ? draft.invoiceRef || '' : refs.every(Boolean) ? [...new Set(refs)].join(', ').slice(0, 100) : ''
  } else if (draft) {
    const refs = (draft.invoiceRef || '').split(',').map(s => s.trim()).filter(Boolean)
    invoiceRef = refs.length && invoice ? [...new Set([...refs, invoice])].join(', ').slice(0, 100) : ''
  }
  const res = await saveCreditMemoDraft(token, {
    id: draft?.id,
    vendorId: row.vendor_id || '',
    vendorName: row.vendor_name,
    invoiceId: draft?.invoiceId || null,
    invoiceRef,
    reason: draft?.reason || '',
    notes: draft?.notes || '',
    memoDate: draft?.memoDate || null,
    source: 'daily_return',
    dailyReturnIds: [...new Set([...(draft?.payload?.dailyReturnIds || []), row.id])],
    items,
  })
  if (!res.ok) throw new Error(res.error || 'Could not save the draft.')
  return holding
    ? `${row.item_name} updated in the ${row.vendor_name} draft: ${item.quantity} × $${Number(item.unitPrice).toFixed(2)}.`
    : `${row.item_name} added to the ${row.vendor_name} credit draft (Credit Memo → Drafts).`
}
