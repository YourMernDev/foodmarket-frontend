import { wrapText } from './pdfText.js'

// Meat Credit Memo (MCR-…) — vendor-facing PDF for one Inventory 2 meat credit.
//
// Styled after the Vendor Credit Memo "Credit Request" PDF (CreditMemoTab.jsx →
// buildPDF, vendor branch): plain Times serif, black & white, thin grey rules,
// light zebra rows, no colour bands — but more minimal. That generator is left
// untouched; this file only shares its conventions, jsPDF, the shared logo
// loader (pdfLogo.js, passed in as `logo`) and wrapText (pdfText.js).
//
// Every value comes from the `credit` object passed in, which callers fetch
// fresh from the server right before building — nothing is cached here.

const W = 210
const H = 297
const MARGIN = 20
const CONTENT_W = W - MARGIN * 2
const FOOTER_TOP = H - 20          // content never goes below this line

// Same palette as the Vendor Credit Memo PDF
const DARK = [26, 26, 26]
const GRAY = [110, 110, 110]
const LINE = [214, 214, 214]
const ROW_ALT = [247, 247, 248]

// Vendor-facing footer (same details as the Vendor Credit email signature).
const FOOTER_TEXT = 'International Food Market  ·  Orlando, FL  ·  407-866-1180'

const COLUMNS = [
  { label: '#', w: 9, align: 'left', value: (_l, i) => String(i + 1) },
  { label: 'ITEM / DESCRIPTION', align: 'left', value: l => text(l.description) },
  { label: 'QTY', w: 16, align: 'right', value: l => qty(l.qty) },
  { label: 'UNIT', w: 18, align: 'left', value: l => text(l.unit), padL: 5 },
  { label: 'ORIGINAL COST', w: 30, align: 'right', value: l => money(l.original_cost) },
  { label: 'CREDIT AMOUNT', w: 32, align: 'right', value: l => money(l.credit_amount) },
]

function text(v) { return (v === null || v === undefined || String(v).trim() === '') ? '—' : String(v).trim() }
function money(v) {
  const n = Number(v)
  if (v === null || v === undefined || v === '' || !Number.isFinite(n)) return '—'
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}
function qty(v) {
  const n = Number(v)
  return Number.isFinite(n) ? String(Number(n.toFixed(3))) : text(v)
}
// 'YYYY-MM-DD' → 'September 26, 2026' (the Vendor Credit PDF's date style), parsed at
// noon so the browser's timezone can never shift the day.
function longDate(v) {
  const s = String(v || '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return ''
  return new Date(`${s}T12:00:00`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
}
function hasValue(v) { return v !== null && v !== undefined && String(v).trim() !== '' }

// MCR-000014_KELLYS_2026-09-26.pdf — letters/digits only, apostrophes dropped
// ("Kelly's" → KELLYS), other runs of symbols/spaces become a single dash.
export function meatCreditPdfFilename(credit) {
  const part = (v, fallback) => String(v || '')
    .toUpperCase()
    .replace(/['’`]/g, '')
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || fallback
  const date = /^\d{4}-\d{2}-\d{2}/.test(credit.credit_date || '') ? credit.credit_date.slice(0, 10) : new Date().toISOString().slice(0, 10)
  return `${part(credit.credit_number, 'MCR')}_${part(credit.vendor_name, 'VENDOR')}_${date}.pdf`
}

// Returns { doc, filename }. `logo` is the result of loadPdfLogo() (may be null).
export async function buildMeatCreditPdf({ credit, logo }) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' })
  const lines = credit.lines || []
  const number = text(credit.credit_number)
  let y = MARGIN

  // ── Header: logo (left) · title, number and credit date (right) ───────────
  let logoBottom = y
  if (logo) {
    let lh = 18, lw = lh * logo.ratio
    if (lw > 62) { lw = 62; lh = lw / logo.ratio }
    try { doc.addImage(logo.dataUrl, 'PNG', MARGIN, y - 4, lw, lh); logoBottom = y - 4 + lh } catch { /* PDF still works without the logo */ }
  }
  const right = W - MARGIN
  doc.setFont('times', 'bold'); doc.setFontSize(17); doc.setTextColor(...DARK)
  doc.text('MEAT CREDIT MEMO', right, y + 2, { align: 'right' })
  doc.setFont('times', 'normal'); doc.setFontSize(10)
  doc.setTextColor(...GRAY); doc.text('Meat Credit Number', right - 38, y + 10, { align: 'right' })
  doc.setTextColor(...DARK); doc.setFont('times', 'bold'); doc.text(number, right, y + 10, { align: 'right' })
  doc.setFont('times', 'normal')
  doc.setTextColor(...GRAY); doc.text('Credit Date', right - 38, y + 15.5, { align: 'right' })
  doc.setTextColor(...DARK); doc.text(longDate(credit.credit_date) || '—', right, y + 15.5, { align: 'right' })

  y = Math.max(logoBottom, y + 15.5) + 7
  doc.setDrawColor(...LINE); doc.setLineWidth(0.3)
  doc.line(MARGIN, y, right, y)
  y += 9

  // ── Credit information: two columns, empty values left out ────────────────
  const info = [
    ['VENDOR', credit.vendor_name],
    ['ORIGINAL INVOICE #', credit.original_invoice_number],
    ['INVOICE DATE', longDate(credit.invoice_date)],
    ['VENDOR CREDIT / REFERENCE #', credit.vendor_credit_ref],
    ['REASON', credit.reason],
  ].filter(([, v]) => hasValue(v))
  const colW = CONTENT_W / 2
  for (let i = 0; i < info.length; i += 2) {
    let rowH = 0
    for (let j = 0; j < 2; j++) {
      const pair = info[i + j]
      if (!pair) continue
      const x = MARGIN + j * colW
      doc.setFont('times', 'bold'); doc.setFontSize(8); doc.setTextColor(...GRAY)
      doc.text(pair[0], x, y)
      doc.setFont('times', 'normal'); doc.setFontSize(11); doc.setTextColor(...DARK)
      const val = wrapText(doc, String(pair[1]).trim(), colW - 8)
      val.forEach((ln, k) => doc.text(ln, x, y + 5.2 + k * 4.8))
      rowH = Math.max(rowH, 5.2 + val.length * 4.8)
    }
    y += rowH + 4.5
  }
  y += 3

  // ── Items table ───────────────────────────────────────────────────────────
  const fixedW = COLUMNS.reduce((s, c) => s + (c.w || 0), 0)
  const cols = COLUMNS.map(c => ({ ...c, w: c.w || CONTENT_W - fixedW }))
  let cx = MARGIN
  cols.forEach(c => { c.x = cx; cx += c.w })
  const textX = c => (c.align === 'right' ? c.x + c.w - 1 : c.x + 1 + (c.padL || 0))
  const LH = 4.6

  const tableHeader = () => {
    doc.setFont('times', 'bold'); doc.setFontSize(8.5); doc.setTextColor(...GRAY)
    cols.forEach(c => doc.text(c.label, textX(c), y, { align: c.align }))
    y += 2.5
    doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.line(MARGIN, y, right, y)
    y += 5.5
  }
  const newPage = () => {
    doc.addPage()
    y = MARGIN
    doc.setFont('times', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GRAY)
    doc.text(`Meat Credit Memo ${number} (continued)`, MARGIN, y)
    y += 9
    tableHeader()
  }

  tableHeader()
  doc.setFontSize(10)
  lines.forEach((line, idx) => {
    doc.setFont('times', 'normal'); doc.setFontSize(10)
    const cells = cols.map(c => wrapText(doc, c.value(line, idx), c.w - 2 - (c.padL || 0)))
    const rowH = Math.max(8, Math.max(...cells.map(c => c.length)) * LH + 3.4)
    if (y - 5 + rowH > FOOTER_TOP - 6) { newPage(); doc.setFont('times', 'normal'); doc.setFontSize(10) }
    if (idx % 2 === 0) { doc.setFillColor(...ROW_ALT); doc.rect(MARGIN, y - 5, CONTENT_W, rowH, 'F') }
    doc.setTextColor(...DARK)
    cols.forEach((c, i) => cells[i].forEach((ln, k) => doc.text(ln, textX(c), y + k * LH, { align: c.align })))
    y += rowH
  })
  if (!lines.length) {
    doc.setFont('times', 'italic'); doc.setFontSize(10); doc.setTextColor(...GRAY)
    doc.text('No items on this credit.', MARGIN + 1, y)
    y += 8
  }

  // ── Total credit ──────────────────────────────────────────────────────────
  if (y + 16 > FOOTER_TOP) newPage()
  y -= 2
  doc.setDrawColor(...LINE); doc.setLineWidth(0.3)
  doc.line(right - 72, y, right, y)
  y += 7.5
  doc.setFont('times', 'bold'); doc.setFontSize(9.5); doc.setTextColor(...GRAY)
  doc.text('TOTAL CREDIT', right - 72, y)
  doc.setFontSize(14); doc.setTextColor(...DARK)
  doc.text(money(credit.total_credit), right, y, { align: 'right' })
  y += 12

  // ── Notes — only when saved; no empty box ─────────────────────────────────
  if (hasValue(credit.notes)) {
    doc.setFont('times', 'normal'); doc.setFontSize(10)
    const noteLines = String(credit.notes).trim().split(/\r?\n/).flatMap(p => wrapText(doc, p || ' ', CONTENT_W))
    if (y + 6 + noteLines.length * 4.6 > FOOTER_TOP) { doc.addPage(); y = MARGIN }
    doc.setFont('times', 'bold'); doc.setFontSize(8); doc.setTextColor(...GRAY)
    doc.text('NOTES', MARGIN, y)
    y += 5
    doc.setFont('times', 'normal'); doc.setFontSize(10); doc.setTextColor(...DARK)
    noteLines.forEach((ln, k) => doc.text(ln, MARGIN, y + k * 4.6))
  }

  // ── Footer on every page: thin rule + business line (page no. only if > 1) ─
  const pages = doc.internal.getNumberOfPages()
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p)
    doc.setDrawColor(...LINE); doc.setLineWidth(0.3)
    doc.line(MARGIN, H - 16, right, H - 16)
    doc.setFont('times', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GRAY)
    doc.text(FOOTER_TEXT, W / 2, H - 10.5, { align: 'center' })
    if (pages > 1) doc.text(`Page ${p} of ${pages}`, right, H - 10.5, { align: 'right' })
  }

  const filename = meatCreditPdfFilename(credit)
  doc.setProperties({ title: filename.replace(/\.pdf$/, '') })
  return { doc, filename }
}
