import { wrapText } from './pdfText.js'
import { loadBusinessLogo } from './requisitionPdf.js'

// Department Statement — one PDF per department per month listing every
// requisition charge (one line per accounting entry) with totals. Same plain
// "Credit Request" style as the Vendor Credit and Requisition PDFs.
//
// `rows` are the Monthly Records ledger rows (GET requisition-accounting
// monthly, already filtered to this department as the charged/from side).
// Item rows are per item line, so they are grouped by accounting entry here.

const W = 210
const H = 297
const MARGIN = 20
const CONTENT_W = W - MARGIN * 2
const RIGHT = W - MARGIN
const FOOTER_TOP = H - 24

const DARK = [26, 26, 26]
const GRAY = [110, 110, 110]
const LINE = [214, 214, 214]
const ROW_ALT = [247, 247, 248]

const FINAL_STATUSES = ['APPROVED', 'POSTED']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function money(v) {
  const n = Number(v)
  return (Number.isFinite(n) ? n : 0).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}
function shortDate(v) {
  if (!v) return '—'
  const d = new Date(String(v).replace(' ', 'T'))
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

// One statement line per accounting entry.
export function groupStatementEntries(rows) {
  const byEntry = new Map()
  for (const r of rows) {
    if (r.accounting_status === 'VOID') continue
    const key = r.accounting_number || `REQ-${r.requisition_id}`
    if (!byEntry.has(key)) {
      byEntry.set(key, {
        accountingNumber: r.accounting_number || '—',
        requisitionId: r.requisition_id,
        date: r.posted_at || r.fulfilled_at || r.entry_created_at,
        toDepartment: r.to_department,
        status: r.accounting_status,
        isService: r.row_type === 'MANUAL_SERVICE',
        items: [],
        finalCharge: 0,
        unpriced: false,
      })
    }
    const e = byEntry.get(key)
    const name = r.description || r.item_name
    if (name && !e.items.includes(name)) e.items.push(name)
    if (r.final_charge === null || r.final_charge === undefined || r.final_charge === '') e.unpriced = true
    else e.finalCharge += Number(r.final_charge) || 0
  }
  return [...byEntry.values()].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
}

/**
 * data = { config, deptName, year, month, rows, statusLabel, deptNameOf }
 * Returns { doc, filename }.
 */
export async function buildDepartmentStatementPdf({ config = {}, deptName, year, month, rows, statusLabel = {}, deptNameOf = id => id }) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' })
  const entries = groupStatementEntries(rows)
  const finalTotal = entries.filter(e => FINAL_STATUSES.includes(e.status)).reduce((s, e) => s + e.finalCharge, 0)
  const pending = entries.filter(e => !FINAL_STATUSES.includes(e.status))
  const pendingTotal = pending.reduce((s, e) => s + e.finalCharge, 0)
  const period = `${MONTHS[month - 1]} ${year}`
  let y

  // ── Header ──────────────────────────────────────────────────────────────
  const logo = await loadBusinessLogo(config)
  const nameText = (config.businessName || 'Business').toUpperCase()
  const maxNameW = CONTENT_W - (logo ? 48 : 0)
  doc.setFont('times', 'normal')
  let nameSize = 25
  doc.setFontSize(nameSize)
  while (nameSize > 13 && doc.getTextWidth(nameText) > maxNameW) { nameSize -= 0.5; doc.setFontSize(nameSize) }
  doc.setTextColor(...DARK)
  doc.text(nameText, MARGIN, 22)
  if (logo) {
    let lh = 15, lw = lh * logo.ratio
    if (lw > 42) { lw = 42; lh = lw / logo.ratio }
    try { doc.addImage(logo.dataUrl, 'PNG', RIGHT - lw, 22 - lh / 2 - 2, lw, lh) } catch { /* PDF still works without the logo */ }
  }

  y = 34
  doc.setFont('times', 'italic'); doc.setFontSize(15)
  doc.text('Department Statement', MARGIN, y)
  y += 9
  doc.setFont('times', 'normal'); doc.setFontSize(10.5)
  doc.text(`Department: ${deptName}`, MARGIN, y); y += 5.5
  doc.text(`Period: ${period}`, MARGIN, y); y += 5.5
  doc.text(`Requests charged: ${entries.length}`, MARGIN, y); y += 9
  doc.setDrawColor(...LINE); doc.setLineWidth(0.3)
  doc.line(MARGIN, y, RIGHT, y)
  y += 10

  // ── Table: one line per accounting entry ────────────────────────────────
  const cols = [
    { key: 'date', label: 'DATE', w: 24, align: 'left' },
    { key: 'acc', label: 'ACCOUNTING #', w: 28, align: 'left' },
    { key: 'req', label: 'REQUEST', w: 18, align: 'left' },
    { key: 'items', label: 'ITEMS · SUPPLIED BY', align: 'left' },
    { key: 'status', label: 'STATUS', w: 22, align: 'left' },
    { key: 'amount', label: 'AMOUNT', w: 22, align: 'right' },
  ]
  const fixed = cols.reduce((s, c) => s + (c.w || 0), 0)
  let cx = MARGIN
  cols.forEach(c => { c.w = c.w || CONTENT_W - fixed; c.x = cx; cx += c.w })
  const tx = c => (c.align === 'right' ? c.x + c.w - 1 : c.x + 1)
  const LH = 4.6

  const header = () => {
    doc.setFont('times', 'bold'); doc.setFontSize(8.5); doc.setTextColor(...GRAY)
    cols.forEach(c => doc.text(c.label, tx(c), y, { align: c.align }))
    y += 6
  }
  const newPage = () => {
    doc.addPage()
    y = MARGIN + 4
    doc.setFont('times', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GRAY)
    doc.text(`Department Statement — ${deptName} — ${period} (continued)`, MARGIN, y)
    y += 9
    header()
  }

  header()
  if (!entries.length) {
    doc.setFont('times', 'italic'); doc.setFontSize(10); doc.setTextColor(...GRAY)
    doc.text('No charges for this department in this period.', MARGIN + 1, y + 1)
    y += 10
  }
  entries.forEach((e, idx) => {
    const itemText = e.isService
      ? `Service request${e.items[0] ? ` — ${e.items[0]}` : ''}`
      : e.items.length > 3 ? `${e.items.slice(0, 3).join(', ')} +${e.items.length - 3} more` : e.items.join(', ')
    const cellText = {
      date: shortDate(e.date),
      acc: e.accountingNumber,
      req: `REQ-${e.requisitionId}`,
      items: itemText || '—',
      status: statusLabel[e.status] || e.status || '—',
      amount: e.unpriced && e.finalCharge === 0 ? '—' : money(e.finalCharge),
    }
    doc.setFont('times', 'normal'); doc.setFontSize(9.5)
    const cells = cols.map(c => wrapText(doc, cellText[c.key], c.w - 2))
    doc.setFontSize(8.5)
    const supplied = wrapText(doc, `Supplied by ${deptNameOf(e.toDepartment)}`, cols[3].w - 2)
    const lines = Math.max(cells[3].length + supplied.length, ...cells.filter((_, i) => i !== 3).map(c => c.length))
    const rowH = Math.max(8, lines * LH + 3)
    if (y - 5 + rowH > FOOTER_TOP - 18) newPage()
    if (idx % 2 === 0) { doc.setFillColor(...ROW_ALT); doc.rect(MARGIN - 2, y - 5, CONTENT_W + 4, rowH, 'F') }
    doc.setFont('times', 'normal'); doc.setFontSize(9.5)
    cols.forEach((c, i) => {
      const final = c.key !== 'status' || FINAL_STATUSES.includes(e.status)
      doc.setTextColor(...(final ? DARK : GRAY))
      cells[i].forEach((ln, k) => doc.text(ln, tx(c), y + k * LH, { align: c.align }))
    })
    doc.setFontSize(8.5); doc.setTextColor(...GRAY)
    supplied.forEach((ln, k) => doc.text(ln, tx(cols[3]), y + (cells[3].length + k) * LH))
    y += rowH
  })

  // ── Totals ──────────────────────────────────────────────────────────────
  y += 8
  if (y > FOOTER_TOP - 20) newPage()
  doc.setFont('times', 'bold'); doc.setFontSize(13); doc.setTextColor(...DARK)
  doc.text(`TOTAL CHARGED: ${money(finalTotal)}`, RIGHT, y, { align: 'right' })
  y += 6
  doc.setFont('times', 'normal'); doc.setFontSize(9); doc.setTextColor(...GRAY)
  doc.text('Approved and posted charges only.', RIGHT, y, { align: 'right' })
  if (pending.length) {
    y += 7
    doc.setFontSize(10)
    doc.text(`Still under review: ${pending.length} request${pending.length === 1 ? '' : 's'} · ${money(pendingTotal)} (not final, not included above)`, RIGHT, y, { align: 'right' })
  }

  // ── Footer on every page ────────────────────────────────────────────────
  const contact = [config.businessEmail, config.businessAddress, config.businessPhone].filter(Boolean).join('     ')
  const generated = `Generated ${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}`
  const pages = doc.internal.getNumberOfPages()
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p)
    doc.setDrawColor(...LINE); doc.setLineWidth(0.3)
    doc.line(MARGIN, H - 20, RIGHT, H - 20)
    doc.setFont('times', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GRAY)
    doc.text(generated, MARGIN, H - 14)
    if (pages > 1) doc.text(`Page ${p} of ${pages}`, RIGHT, H - 14, { align: 'right' })
    if (contact) doc.text(contact, W / 2, H - 8.5, { align: 'center' })
  }

  const safeDept = String(deptName || 'Department').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const filename = `STATEMENT_${safeDept}_${year}-${String(month).padStart(2, '0')}.pdf`
  doc.setProperties({ title: filename.replace(/\.pdf$/, '') })
  return { doc, filename }
}
