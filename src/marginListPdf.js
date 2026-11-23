import { drawPdfLogo } from './pdfLogo.js'
import { formatQuantity } from './format.js'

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

// One entry per column. `w` is in mm; the single column without one takes whatever
// width is left. `align` applies to both the header label and the values.
const COLUMNS = [
  { key: 'n',           label: '#',            w: 10, align: 'center', value: (_l, i) => String(i + 1) },
  { key: 'upc',         label: 'UPC',          w: 34, align: 'left',   value: l => text(l.product_upc) },
  { key: 'description', label: 'DESCRIPTION',          align: 'left',   value: l => text(l.description), wrap: true },
  { key: 'count',       label: 'COUNT',        w: 20, align: 'right',  value: l => formatQuantity(l.case_count) },
  { key: 'caseCost',    label: 'CASE COST',    w: 27, align: 'right',  value: l => money(l.case_cost) },
  { key: 'unitCost',    label: 'UNIT COST',    w: 27, align: 'right',  value: l => money(l.cost_per_unit) },
  { key: 'retail',      label: 'RETAIL PRICE', w: 29, align: 'right',  value: l => money(l.retail_price) },
  { key: 'margin',      label: 'MARGIN',       w: 23, align: 'right',  value: l => percent(l.margin_pct) },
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
function wrapText(doc, str, maxW) {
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

// ── main entry ─────────────────────────────────────────────────────────────────
// Returns { doc, filename } — the caller decides what to do with the PDF (save, preview…).
export async function buildMarginListPdf({ invoice, lines, logo }) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const usableW = pageW - MARGIN * 2
  const pageLimit = pageH - FOOTER_RESERVE

  // Resolve column widths: fixed ones as given, the flexible one gets the rest.
  const fixedW = COLUMNS.reduce((sum, c) => sum + (c.w || 0), 0)
  const cols = COLUMNS.map(c => ({ ...c, w: c.w || usableW - fixedW }))
  let cursor = MARGIN
  cols.forEach(c => { c.x = cursor; cursor += c.w })
  const innerW = c => c.w - CELL_PAD_X * 2

  const vendor = text(invoice.vendor_name)
  const invoiceNo = text(invoice.invoice_number)

  // First-page header band + invoice details.
  doc.setFillColor(...TEAL); doc.rect(0, 0, pageW, BAND_H, 'F')
  doc.setFillColor(...ACCENT); doc.rect(0, BAND_H, pageW, 2.5, 'F')
  doc.setFont('times', 'bold'); doc.setFontSize(17); doc.setTextColor(255, 255, 255)
  doc.text('MARGIN LIST', MARGIN, 16)
  drawPdfLogo(doc, logo, { pageW, bandH: BAND_H, maxH: 14 })

  let y = 34
  doc.setFont('times', 'bold'); doc.setFontSize(12); doc.setTextColor(20, 20, 20)
  doc.text(wrapText(doc, vendor, usableW * 0.7)[0], MARGIN, y)
  y += 6
  doc.setFont('times', 'normal'); doc.setFontSize(10); doc.setTextColor(60, 60, 60)
  doc.text(`Invoice #${invoiceNo}`, MARGIN, y)
  y += 5.5
  doc.text(`Receiving Date: ${dateUS(invoice.receiving_date)}`, MARGIN, y)
  doc.text(`${lines.length} item${lines.length === 1 ? '' : 's'}`, pageW - MARGIN, y, { align: 'right' })
  y += 8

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
    doc.text(`Margin List — ${vendor} — Invoice #${invoiceNo}`, MARGIN, 10)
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

  if (lines.length === 0) {
    drawGridRow(ROW_MIN_H + 2, null)
    doc.setFont('times', 'italic'); doc.setFontSize(BODY_SIZE); doc.setTextColor(...MUTED)
    doc.text('No line items on this invoice.', MARGIN + CELL_PAD_X, y + (ROW_MIN_H + 2) / 2, { baseline: 'middle' })
    y += ROW_MIN_H + 2
  }

  lines.forEach((line, idx) => {
    const cells = cols.map(c => layoutCell(doc, c.value(line, idx), innerW(c), { wrap: c.wrap }))
    const rowH = Math.max(ROW_MIN_H, ...cells.map(cell => cell.lines.length * lineHeight(cell.size) + CELL_PAD_Y * 2))
    if (y + rowH > pageLimit) startNewPage()
    drawGridRow(rowH, idx % 2 === 0 ? ZEBRA : null)
    doc.setFont('times', 'normal')
    cols.forEach((c, i) => drawCellText(doc, cells[i], c, c.x, y, c.w, rowH, INK))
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
  doc.setProperties({ title: `Margin List - ${vendor} - Invoice ${invoiceNo}` })

  const filename = `Margin-List_${filenamePart(invoice.vendor_name)}_INV-${filenamePart(invoice.invoice_number)}_${new Date().toISOString().slice(0, 10)}.pdf`
  return { doc, filename }
}
