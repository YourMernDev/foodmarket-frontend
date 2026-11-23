// Vendor payment terms ("Net 30" = pay within 30 days of the invoice date).
// Stored as plain text in inventory_vendors_pos.payment_terms so older free-text
// values keep working; the Vendors screen writes the standard forms below.

// How a vendor gets paid — same list as Invoice Tracker's "Paid by".
export const PAYMENT_METHODS = ['Check', 'ACH', 'Zelle', 'Wire', 'Cash', 'Card', 'Other']

export const TERM_PRESETS = ['Due on receipt', 'Net 7', 'Net 10', 'Net 14', 'Net 15', 'Net 20', 'Net 30', 'Net 45', 'Net 60', 'Net 90']

// "Net 30", "30 days", "NET30" → 30; "Due on receipt" / "COD" → 0. Anything else → null.
export function termsDays(terms) {
  const t = String(terms || '')
  if (/due on receipt|\bcod\b|cash on delivery|upon receipt/i.test(t)) return 0
  const m = /(\d{1,3})/.exec(t)
  return m && /net|day/i.test(t) ? Number(m[1]) : null
}

// Due date (YYYY-MM-DD) = invoice date + the terms' days; '' when either is unknown.
export function dueFromTerms(invoiceDate, terms) {
  const days = termsDays(terms)
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(invoiceDate || ''))
  if (days == null || !m) return ''
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Plain-English line for under the field, e.g. "Pay within 30 days of the invoice date".
export function termsSentence(terms) {
  const days = termsDays(terms)
  if (days === 0) return 'Pay as soon as the invoice comes in'
  if (days != null) return `Pay within ${days} day${days === 1 ? '' : 's'} of the invoice date`
  return ''
}
