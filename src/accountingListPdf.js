import { wrapText } from './pdfText.js'
import { loadBusinessLogo } from './requisitionPdf.js'

// Requisitions Accounting — "Export PDF" of the table currently on screen
// (same rows, same filters). Landscape A4 so every column fits, in the same
// plain "Credit Request" style as the other portal PDFs.

const W = 297
const H = 210
const MARGIN = 14
const CONTENT_W = W - MARGIN * 2
const RIGHT = W - MARGIN
const FOOTER_TOP = H - 18

const DARK = [26, 26, 26]
const GRAY = [110, 110, 110]
const LINE = [214, 214, 214]
const ROW_ALT = [247, 247, 248]
// Table drawn like the on-screen table: deep-green header and total bands,
// white / light-green alternating rows and a light grid around every cell.
const DEEP = [5, 71, 55]
const ZEBRA = [220, 235, 217]
const GRID = [179, 207, 174]
const HEAD_H = 8.5

function money(v) {
  if (v === null || v === undefined || v === '') return '—'
  const n = Number(v)
  return Number.isFinite(n) ? n.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : '—'
}

/**
 * rows: [{ sn, date, entry, request, from, to, gross, discount, final, status }]
 * (already formatted strings, except gross/discount/final which are numbers or null)
 * columns: ids of the columns shown on screen, in screen order (hidden ones are
 * left out of the PDF). Omitted = every column.
 */
export async function buildAccountingListPdf({ config = {}, title, subtitle, rows, columns }) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
  let y

  const logo = await loadBusinessLogo(config)
  const nameText = (config.businessName || 'Business').toUpperCase()
  doc.setFont('times', 'normal')
  let nameSize = 22
  doc.setFontSize(nameSize)
  while (nameSize > 13 && doc.getTextWidth(nameText) > CONTENT_W - (logo ? 50 : 0)) { nameSize -= 0.5; doc.setFontSize(nameSize) }
  doc.setTextColor(...DARK)
  doc.text(nameText, MARGIN, 18)
  if (logo) {
    let lh = 13, lw = lh * logo.ratio
    if (lw > 42) { lw = 42; lh = lw / logo.ratio }
    try { doc.addImage(logo.dataUrl, 'PNG', RIGHT - lw, 18 - lh / 2 - 2, lw, lh) } catch { /* fine without logo */ }
  }
  y = 28
  doc.setFont('times', 'italic'); doc.setFontSize(14)
  doc.text(title || 'Requisitions Accounting', MARGIN, y)
  y += 6
  doc.setFont('times', 'normal'); doc.setFontSize(10); doc.setTextColor(...GRAY)
  doc.text(`${subtitle ? `${subtitle}   ·   ` : ''}${rows.length} entr${rows.length === 1 ? 'y' : 'ies'}`, MARGIN, y)
  y += 5
  doc.setDrawColor(...LINE); doc.setLineWidth(0.3)
  doc.line(MARGIN, y, RIGHT, y)
  y += 8

  const ALL_COLS = [
    { key: 'sn', label: '#', w: 9 },
    { key: 'date', label: 'DATE', w: 24 },
    { key: 'entry', label: 'ENTRY', w: 27 },
    { key: 'request', label: 'REQUEST', w: 20 },
    { key: 'from', label: 'CHARGED TO', w: 30 },
    { key: 'to', label: 'SUPPLIED BY', w: 30 },
    { key: 'gross', label: 'GROSS', w: 22, align: 'right', money: true },
    { key: 'discount', label: 'DISCOUNT', w: 22, align: 'right', money: true },
    { key: 'final', label: 'FINAL', w: 24, align: 'right', money: true },
    { key: 'status', label: 'STATUS', w: 30 },
  ]
  const cols = columns?.length
    ? columns.map(id => ALL_COLS.find(c => c.key === id)).filter(Boolean)
    : ALL_COLS
  // Columns are stretched in proportion so the table always spans the page.
  const fixed = cols.reduce((s, c) => s + (c.w || 0), 0)
  const flex = cols.some(c => !c.w)
  const scale = flex ? 1 : CONTENT_W / fixed
  let cx = MARGIN
  cols.forEach(c => { c.w = c.w ? c.w * scale : CONTENT_W - fixed; c.x = cx; cx += c.w })
  const tx = c => (c.align === 'right' ? c.x + c.w - 1.5 : c.x + 1.5)
  const LH = 4.4

  // y is the text baseline of the current row; each row's box starts 4.8mm above it.
  const header = () => {
    const top = y - 4.8
    doc.setFillColor(...DEEP)
    doc.rect(MARGIN, top, CONTENT_W, HEAD_H, 'F')
    doc.setFont('times', 'bold'); doc.setFontSize(8.5); doc.setTextColor(255, 255, 255)
    cols.forEach(c => doc.text(c.label, tx(c), top + 5.6, { align: c.align || 'left' }))
    y = top + HEAD_H + 4.8
  }
  header()

  if (!rows.length) {
    doc.setFont('times', 'italic'); doc.setFontSize(10)
    doc.text('No entries match this view.', MARGIN + 1.5, y + 1)
    y += 8
  }
  const totals = { gross: 0, discount: 0, final: 0 }
  rows.forEach((r, idx) => {
    doc.setFont('times', 'normal'); doc.setFontSize(9.5)
    const cells = cols.map(c => wrapText(doc, c.money ? money(r[c.key]) : String(r[c.key] ?? '—'), c.w - 3))
    const rowH = Math.max(8, Math.max(...cells.map(l => l.length)) * LH + 3.4)
    if (y - 5 + rowH > FOOTER_TOP - 14) {
      doc.addPage(); y = MARGIN + 4
      doc.setFont('times', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GRAY)
      doc.text(`${title || 'Requisitions Accounting'} (continued)`, MARGIN, y)
      y += 8
      header()
      doc.setFont('times', 'normal'); doc.setFontSize(9.5)
    }
    const top = y - 4.8
    if (idx % 2 === 1) { doc.setFillColor(...ZEBRA); doc.rect(MARGIN, top, CONTENT_W, rowH, 'F') }
    doc.setDrawColor(...GRID); doc.setLineWidth(0.25)
    cols.forEach(c => doc.rect(c.x, top, c.w, rowH, 'S'))
    doc.setTextColor(...DARK)
    cols.forEach((c, i) => {
      doc.setFont('times', c.key === 'entry' || c.key === 'final' ? 'bold' : 'normal')
      cells[i].forEach((ln, k) => doc.text(ln, tx(c), y + k * LH, { align: c.align || 'left' }))
    })
    for (const k of ['gross', 'discount', 'final']) totals[k] += Number(r[k]) || 0
    y += rowH
  })

  if (rows.length) {
    if (y - 4.8 + HEAD_H > FOOTER_TOP - 4) { doc.addPage(); y = MARGIN + 8 }
    const top = y - 4.8
    doc.setFillColor(...DEEP)
    doc.rect(MARGIN, top, CONTENT_W, HEAD_H + 1, 'F')
    doc.setFont('times', 'bold'); doc.setFontSize(10); doc.setTextColor(255, 255, 255)
    doc.text(`TOTAL · ${rows.length} entr${rows.length === 1 ? 'y' : 'ies'}`, MARGIN + 2, top + 6)
    cols.filter(c => c.money).forEach(c => doc.text(money(totals[c.key]), tx(c), top + 6, { align: 'right' }))
  }

  const contact = [config.businessEmail, config.businessAddress, config.businessPhone].filter(Boolean).join('     ')
  const generated = `Generated ${new Date().toLocaleString('en-US', { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
  const pages = doc.internal.getNumberOfPages()
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p)
    doc.setDrawColor(...LINE); doc.setLineWidth(0.3)
    doc.line(MARGIN, H - 14, RIGHT, H - 14)
    doc.setFont('times', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GRAY)
    doc.text(generated, MARGIN, H - 9)
    if (contact) doc.text(contact, W / 2, H - 9, { align: 'center' })
    doc.text(`Page ${p} of ${pages}`, RIGHT, H - 9, { align: 'right' })
  }

  const stamp = new Date().toISOString().slice(0, 10)
  const slug = String(title || 'accounting').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const filename = `${slug}_${stamp}.pdf`
  doc.setProperties({ title: filename.replace(/\.pdf$/, '') })
  return { doc, filename }
}
