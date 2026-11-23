// Invoice numbers on a vendor credit memo.
//
// Two places hold them: the memo's own optional "Original Invoice #" (`invoice_ref`),
// and — because returned items often come from different invoices — an optional
// `invoiceNumber` on each item. Items are stored as JSON exactly as sent, so the
// per-item number needs no database change and comes back with the memo in History.

export function cleanInvoiceNumber(value) {
  return String(value ?? '').trim()
}

// Every distinct invoice number on a memo, in the order it first appears (the memo's
// own reference first, then the items). "35489" and "35489 " count as the same.
// `memoRef` may itself list several numbers separated by commas / semicolons.
export function distinctInvoiceNumbers(memoRef, items) {
  const seen = new Set()
  const result = []
  const add = raw => {
    const value = cleanInvoiceNumber(raw)
    const key = value.toLowerCase()
    if (value && !seen.has(key)) { seen.add(key); result.push(value) }
  }
  String(memoRef ?? '').split(/[,;\n]+/).forEach(add)
  ;(Array.isArray(items) ? items : []).forEach(item => add(item?.invoiceNumber))
  return result
}

// Trims each item's invoice number and drops it entirely when it is blank, so an
// item that had "+ Invoice #" clicked but never filled in is saved without the field.
export function withCleanInvoiceNumbers(items) {
  return items.map(item => {
    const { invoiceNumber, ...rest } = item
    const cleaned = cleanInvoiceNumber(invoiceNumber)
    return cleaned ? { ...rest, invoiceNumber: cleaned } : rest
  })
}
