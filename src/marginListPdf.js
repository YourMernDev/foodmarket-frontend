import { drawPdfLogo } from './pdfLogo.js'
import { formatQuantity } from './format.js'
import { LOW_MARGIN_THRESHOLD, isLowMarginLine } from './marginListOpen.js'

// Margin List — printable, read-only report of every item received on an invoice.
// Landscape A4, gridded table. Every cell is measured before it is drawn, so text
// can never run into the neighbouring column: single-line values shrink a little
// if they need to, and anything still too wide (descriptions, odd data) wraps onto
// extra lines while the row grows to fit.

// ── page + table geometry (mm) ─────────────────────────────────────────────────
const MARGIN = 12
const BAND_H = 24
const FOOTER_RESERVE = 16     // bottom space kept free for the footer
const HEADER_H = 9
const ROW_MIN_H = 8
const CELL_PAD_X = 2.5
const CELL_PAD_Y = 2.2
const BODY_SIZE = 8.5
const BODY_MIN_SIZE = 6.5
const HEADER_SIZE = 8
const PT_TO_MM = 0.3528
const LINE_FACTOR = 1.25

// ── colours ────────────────────────────────────────────────────────────────────
const TEAL = [4, 75, 84]
const ACCENT = [22, 194, 163]
const GRID = [166, 196, 190]
const HEADER_GRID = [62, 124, 132]
const ZEBRA = [238, 245, 244]
const INK = [30, 30, 30]
const MUTED = [110, 110, 110]
const DANGER = [180, 30, 30]

// "10 cases + 1 free" — the unit cost column is already the lower, effective cost.
function freeNote(l) {
  const free = Number(l.free_cases)
  return free > 0 ? ` (${formatQuantity(l.cases_received)} + ${formatQuantity(free)} free)` : ''
}

// mm/dd/yy from "YYYY-MM-DD…" without Date parsing (no timezone shift).
function shortDate(v) {
  const m = String(v || '').match(/^\d{2}(\d{2})-(\d{2})-(\d{2})/)
  return m ? `${m[2]}/${m[3]}/${m[1]}` : ''
}
const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) ? null : Number(v)

// LAST COST: what we paid per unit for this item on the previous invoice (any vendor),
// and when. With no earlier invoice, the last Markt POS cost change stands in.
function lastCost(l) {
  if (num(l.last_unit_cost) !== null) return `${money(l.last_unit_cost)}\n${shortDate(l.last_received_date)}`
  const pos = (l.price_changes || []).find(c => Number(c.cost_changed))
  return pos ? `POS ${money(pos.old_cost)}\n${shortDate(pos.detected_at)}` : '—'
}
// Red when this invoice's unit cost is higher than last time.
const costWentUp = l => num(l.last_unit_cost) !== null && num(l.cost_per_unit) !== null && num(l.cost_per_unit) - num(l.last_unit_cost) >= 0.005

// RETAIL: the retail on the invoice, then Markt POS retail changes (from 10 days before
// the invoice until now, newest first) — or "now $X" when POS retail differs and no
// change was recorded.
function retailWithChanges(l) {
  const out = [money(l.retail_price)]
  const changes = (l.price_changes || []).filter(c => Number(c.retail_changed))
  // Changes are recent, so the year is left off to keep each one on a single line.
  changes.forEach(c => out.push(`${shortDate(c.detected_at).slice(0, 5)}: ${money(c.old_retail)} to ${money(c.new_retail)}`))
  const now = num(l.current_retail), was = num(l.retail_price)
  if (!changes.length && now !== null && was !== null && Math.abs(now - was) >= 0.005) out.push(`now ${money(now)}`)
  return out.join('\n')
}

// One entry per column. `w` is in mm; the single column without one takes whatever
// width is left. `align` applies to both the header label and the values.
const COLUMNS = [
  { key: 'n',           label: '#',            w: 10, align: 'center', value: (_l, i) => String(i + 1) },
  { key: 'upc',         label: 'UPC',          w: 32, align: 'left',   value: l => text(l.product_upc) },
  { key: 'description', label: 'DESCRIPTION',          align: 'left',   value: l => text(l.description) + freeNote(l), wrap: true },
  { key: 'count',       label: 'COUNT',        w: 16, align: 'right',  value: l => formatQuantity(l.case_count) },
  { key: 'caseCost',    label: 'CASE COST',    w: 23, align: 'right',  value: l => money(l.case_cost) },
  { key: 'unitCost',    label: 'UNIT COST',    w: 22, align: 'right',  value: l => money(l.cost_per_unit), danger: costWentUp },
  { key: 'lastCost',    label: 'LAST COST',    w: 24, align: 'right',  value: lastCost, wrap: true },
  { key: 'retail',      label: 'RETAIL PRICE', w: 42, align: 'right',  value: retailWithChanges, wrap: true, size: 8 },
  { key: 'margin',      label: 'MARGIN',       w: 19, align: 'right',  value: l => percent(l.margin_pct) },
]

// Low Margin List: only the lines under LOW_MARGIN_THRESHOLD, with the extra columns
// the office's Excel "Low Margin (<30%)" tab had, and an empty NEW PRICE column to
// write in by hand before the price is changed in Markt POS.
const LOW_COLUMNS = [
  { key: 'n',           label: '#',            w: 7,  align: 'center', value: (_l, i) => String(i + 1) },
  { key: 'itemCode',    label: 'ITEM CODE',    w: 18, align: 'left',   value: l => text(l.item_code) },
  { key: 'upc',         label: 'UPC',          w: 26, align: 'left',   value: l => text(l.product_upc) },
  { key: 'description', label: 'DESCRIPTION',          align: 'left',   value: l => text(l.description) + freeNote(l), wrap: true },
  { key: 'department',  label: 'DEPARTMENT',   w: 21, align: 'left',   value: l => text(l.department), wrap: true },
  { key: 'count',       label: 'CASE COUNT',   w: 13, align: 'right',  value: l => formatQuantity(l.case_count) },
  { key: 'caseCost',    label: 'CASE COST',    w: 17, align: 'right',  value: l => money(l.case_cost) },
  { key: 'unitCost',    label: 'UNIT COST',    w: 16, align: 'right',  value: l => money(l.cost_per_unit), danger: costWentUp },
  { key: 'lastCost',    label: 'LAST COST',    w: 18, align: 'right',  value: lastCost, wrap: true },
  { key: 'retail',      label: 'RETAIL',       w: 36, align: 'right',  value: retailWithChanges, wrap: true, size: 8 },
  { key: 'margin',      label: 'MARGIN',       w: 15, align: 'right',  value: l => percent(l.margin_pct), danger: true },
  { key: 'qoh',         label: 'QOH',          w: 12, align: 'right',  value: l => (l.qoh_before === null || l.qoh_before === undefined || l.qoh_before === '') ? '—' : formatQuantity(l.qoh_before) },
  { key: 'newPrice',    label: 'NEW PRICE',    w: 22, align: 'left',   value: () => '' },
]

// ── value guards: missing data always prints as an em dash, never "undefined"/"NaN" ──
function text(v) { return (v === null || v === undefined || v === '') ? '—' : String(v) }
function money(v) {
  const n = Number(v)
  return (v === null || v === undefined || v === '' || !Number.isFinite(n)) ? '—' : `$${n.toFixed(2)}`
}
function percent(v) {
  const n = Number(v)
  return (v === null || v === undefined || v === '' || !Number.isFinite(n)) ? '—' : `${n.toFixed(1)}%`
}
// Stored as plain YYYY-MM-DD — reformatted without Date parsing, which can shift a
// day depending on the browser's timezone.
function dateUS(v) {
  const s = String(v || '').slice(0, 10)
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  return m ? `${m[2]}/${m[3]}/${m[1]}` : (v ? String(v) : '—')
}
function filenamePart(v) {
  return String(v || '').trim().replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'UNKNOWN'
}

// ── text measuring ─────────────────────────────────────────────────────────────
// Word-wraps `str` to `maxW`, also breaking any single word that is itself too wide.
// A "\n" in `str` always starts a new line.
function wrapText(doc, str, maxW) {
  if (String(str).includes('\n')) return String(str).split('\n').flatMap(part => wrapText(doc, part, maxW))
  const lines = []
  let line = ''
  const flush = () => { if (line) { lines.push(line); line = '' } }
  for (const word of String(str).split(/\s+/).filter(Boolean)) {
    let rest = word
    while (doc.getTextWidth(rest) > maxW && rest.length > 1) {
      let cut = rest.length - 1
      while (cut > 1 && doc.getTextWidth(rest.slice(0, cut)) > maxW) cut--
      flush()
      lines.push(rest.slice(0, cut))
      rest = rest.slice(cut)
    }
    const candidate = line ? `${line} ${rest}` : rest
    if (doc.getTextWidth(candidate) <= maxW) line = candidate
    else { flush(); line = rest }
  }
  flush()
  return lines.length ? lines : ['']
}

// Decides how a value is laid out inside a cell `maxW` wide: { lines, size }.
// Wrapping columns wrap at the body size. Others stay on one line, shrinking down to
// BODY_MIN_SIZE if needed, and only wrap if it still doesn't fit.
function layoutCell(doc, str, maxW, { wrap = false, bold = false, size = BODY_SIZE, minSize = BODY_MIN_SIZE } = {}) {
  doc.setFont('times', bold ? 'bold' : 'normal')
  if (!wrap) {
    for (let s = size; s >= minSize; s -= 0.5) {
      doc.setFontSize(s)
      if (doc.getTextWidth(str) <= maxW) return { lines: [str], size: s }
    }
    doc.setFontSize(minSize)
    return { lines: wrapText(doc, str, maxW), size: minSize }
  }
  doc.setFontSize(size)
  return { lines: wrapText(doc, str, maxW), size }
}

const lineHeight = size => size * PT_TO_MM * LINE_FACTOR

// Draws already-laid-out lines vertically centred in a box, aligned per column.
function drawCellText(doc, cell, col, x, y, w, h, color) {
  const lh = lineHeight(cell.size)
  const top = y + (h - cell.lines.length * lh) / 2 + lh / 2
  doc.setFontSize(cell.size)
  doc.setTextColor(...color)
  const tx = col.align === 'right' ? x + w - CELL_PAD_X : col.align === 'center' ? x + w / 2 : x + CELL_PAD_X
  cell.lines.forEach((ln, i) => doc.text(ln, tx, top + i * lh, { align: col.align, baseline: 'middle' }))
}

// ── shared table report ────────────────────────────────────────────────────────
// Any landscape table report in the Margin List style (Low Margin report, price and
// vendor cost changes). Returns { doc, filename }.
//   title       big title in the band
//   heading     bold first line under the band (e.g. vendor name), optional
//   details     smaller lines under it
//   rightNote   right-aligned count line ("12 items")
//   hint        muted line under the details, optional
//   runningHead small title on continuation pages
//   columns     [{ key, label, w?, align, value(row, i), wrap?, danger?(row) | danger: true }]
export async function buildTablePdf({ title, heading = '', details = [], rightNote = '', hint = '', runningHead = '', columns, rows, logo, emptyText = 'Nothing to show.', filename, docTitle }) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const usableW = pageW - MARGIN * 2
  const pageLimit = pageH - FOOTER_RESERVE

  // Resolve column widths: fixed ones as given, the flexible one gets the rest.
  const fixedW = columns.reduce((sum, c) => sum + (c.w || 0), 0)
  const cols = columns.map(c => ({ ...c, w: c.w || usableW - fixedW }))
  let cursor = MARGIN
  cols.forEach(c => { c.x = cursor; cursor += c.w })
  const innerW = c => c.w - CELL_PAD_X * 2

  // First-page header band + details.
  doc.setFillColor(...TEAL); doc.rect(0, 0, pageW, BAND_H, 'F')
  doc.setFillColor(...ACCENT); doc.rect(0, BAND_H, pageW, 2.5, 'F')
  doc.setFont('times', 'bold'); doc.setFontSize(17); doc.setTextColor(255, 255, 255)
  doc.text(title.toUpperCase(), MARGIN, 16)
  drawPdfLogo(doc, logo, { pageW, bandH: BAND_H, maxH: 14 })

  let y = 34
  if (heading) {
    doc.setFont('times', 'bold'); doc.setFontSize(12); doc.setTextColor(20, 20, 20)
    doc.text(wrapText(doc, heading, usableW * 0.7)[0], MARGIN, y)
    y += 6
  }
  doc.setFont('times', 'normal'); doc.setFontSize(10); doc.setTextColor(60, 60, 60)
  const detailLines = details.filter(Boolean)
  detailLines.forEach((d, i) => {
    doc.text(d, MARGIN, y)
    if (i === detailLines.length - 1 && rightNote) doc.text(rightNote, pageW - MARGIN, y, { align: 'right' })
    y += 5.5
  })
  if (!detailLines.length && rightNote) { doc.text(rightNote, pageW - MARGIN, y, { align: 'right' }); y += 5.5 }
  if (hint) {
    doc.setFontSize(9); doc.setTextColor(...MUTED)
    wrapText(doc, hint, usableW).forEach(ln => { doc.text(ln, MARGIN, y); y += 4.5 })
    y += 1
  }
  y += 2.5

  function drawTableHeader() {
    doc.setFillColor(...TEAL)
    doc.rect(MARGIN, y, usableW, HEADER_H, 'F')
    doc.setDrawColor(...HEADER_GRID); doc.setLineWidth(0.2)
    cols.forEach((c, i) => { if (i > 0) doc.line(c.x, y, c.x, y + HEADER_H) })
    doc.setFont('times', 'bold')
    cols.forEach(c => {
      const cell = layoutCell(doc, c.label, innerW(c), { bold: true, size: HEADER_SIZE, minSize: 6 })
      drawCellText(doc, cell, c, c.x, y, c.w, HEADER_H, [255, 255, 255])
    })
    y += HEADER_H
  }

  // Continuation pages get a small running title so a loose page is still identifiable.
  function startNewPage() {
    doc.addPage()
    doc.setFont('times', 'normal'); doc.setFontSize(8); doc.setTextColor(...MUTED)
    doc.text(runningHead || title, MARGIN, 10)
    y = 14
    drawTableHeader()
  }

  function drawGridRow(rowH, fill) {
    if (fill) { doc.setFillColor(...fill); doc.rect(MARGIN, y, usableW, rowH, 'F') }
    doc.setDrawColor(...GRID); doc.setLineWidth(0.2)
    cols.forEach((c, i) => { if (i > 0) doc.line(c.x, y, c.x, y + rowH) })
    doc.line(MARGIN, y, MARGIN, y + rowH)
    doc.line(MARGIN + usableW, y, MARGIN + usableW, y + rowH)
    doc.line(MARGIN, y + rowH, MARGIN + usableW, y + rowH)
  }

  drawTableHeader()

  if (rows.length === 0) {
    drawGridRow(ROW_MIN_H + 2, null)
    doc.setFont('times', 'italic'); doc.setFontSize(BODY_SIZE); doc.setTextColor(...MUTED)
    doc.text(emptyText, MARGIN + CELL_PAD_X, y + (ROW_MIN_H + 2) / 2, { baseline: 'middle' })
    y += ROW_MIN_H + 2
  }

  rows.forEach((row, idx) => {
    const cells = cols.map(c => layoutCell(doc, c.value(row, idx), innerW(c), { wrap: c.wrap, size: c.size || BODY_SIZE }))
    const rowH = Math.max(ROW_MIN_H, ...cells.map(cell => cell.lines.length * lineHeight(cell.size) + CELL_PAD_Y * 2))
    if (y + rowH > pageLimit) startNewPage()
    drawGridRow(rowH, idx % 2 === 0 ? ZEBRA : null)
    doc.setFont('times', 'normal')
    cols.forEach((c, i) => {
      const red = typeof c.danger === 'function' ? c.danger(row) : c.danger
      drawCellText(doc, cells[i], c, c.x, y, c.w, rowH, red ? DANGER : INK)
    })
    y += rowH
  })

  // Footer on every page.
  const pageCount = doc.internal.getNumberOfPages()
  doc.setFont('times', 'normal'); doc.setFontSize(7); doc.setTextColor(150, 150, 150)
  for (let p = 1; p <= pageCount; p++) {
    doc.setPage(p)
    doc.text(`Generated ${new Date().toLocaleString()}`, MARGIN, pageH - 6)
    doc.text(`Page ${p} of ${pageCount}`, pageW - MARGIN, pageH - 6, { align: 'right' })
  }

  // Shown as the tab title in the browser's PDF viewer and offered as the file name when saved.
  doc.setProperties({ title: docTitle || title })
  return { doc, filename }
}

export { text as pdfText, money as pdfMoney, percent as pdfPercent, dateUS as pdfDateUS, filenamePart as pdfFilenamePart }

// ── Margin List / Low Margin List for one invoice ──────────────────────────────
// mode 'low' = Low Margin List: only lines under `threshold`, low-margin columns.
export async function buildMarginListPdf({ invoice, lines: allLines, logo, mode = 'all', threshold }) {
  const low = mode === 'low'
  const lines = low ? (allLines || []).filter(l => isLowMarginLine(l, threshold)) : (allLines || [])
  const title = low ? 'Low Margin List' : 'Margin List'
  const vendor = text(invoice.vendor_name)
  const invoiceNo = text(invoice.invoice_number)
  return buildTablePdf({
    title,
    heading: vendor,
    details: [`Invoice #${invoiceNo}`, `Receiving Date: ${dateUS(invoice.receiving_date)}`],
    rightNote: low
      ? `${lines.length} of ${(allLines || []).length} items under their low-margin line (${LOW_MARGIN_THRESHOLD}%, dairy 25%)`
      : `${lines.length} item${lines.length === 1 ? '' : 's'}`,
    hint: (low ? 'Write the new retail in NEW PRICE, then change it in Markt POS.  ' : '')
      + 'LAST COST = unit cost on the previous invoice (red unit cost = higher than last time). RETAIL lists Markt POS price changes from 10 days before this invoice until now.',
    runningHead: `${title} — ${vendor} — Invoice #${invoiceNo}`,
    columns: low ? LOW_COLUMNS : COLUMNS,
    rows: lines,
    logo,
    emptyText: low ? `No low-margin items on this invoice.` : 'No line items on this invoice.',
    docTitle: `${title} - ${vendor} - Invoice ${invoiceNo}`,
    filename: `${low ? 'Low-Margin-List' : 'Margin-List'}_${filenamePart(invoice.vendor_name)}_INV-${filenamePart(invoice.invoice_number)}_${new Date().toISOString().slice(0, 10)}.pdf`,
  })
}
