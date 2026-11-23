import { API_BASE } from './api.js'
import { wrapText } from './pdfText.js'

// Requisition (REQ-…) PDF — styled after the Vendor Credit Memo "Credit
// Request" PDF (CreditMemoTab.jsx → buildPDF, vendor branch): business name in
// serif caps with the store logo on the right, an italic document title, thin
// grey rules, a plain zebra-striped table and the business contact line in the
// footer. Black & white only — no colour bands or pills.
//
// RequisitionsTab gathers every value (dept names, item lines, what was sent)
// and passes it in; nothing here reads app state.

const W = 210
const H = 297
const MARGIN = 20
const CONTENT_W = W - MARGIN * 2
const RIGHT = W - MARGIN
const FOOTER_TOP = H - 24

// Same palette as the Vendor Credit Memo PDF
const DARK = [26, 26, 26]
const GRAY = [110, 110, 110]
const LINE = [214, 214, 214]
const ROW_ALT = [247, 247, 248]

function hasValue(v) { return v !== null && v !== undefined && String(v).trim() !== '' }
function money(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : '—'
}

// '2026-10-08 18:29:00' (MySQL, store-local time) → 'October 8, 2026 at 6:29 PM'
export function longDateTime(v) {
  if (!v) return ''
  const d = new Date(String(v).replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return String(v)
  const date = d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return `${date} at ${time}`
}

// Same approach as CreditMemoTab's loader: fetch → blob URL → canvas, so the
// canvas never taints when the API runs on another origin/port.
export async function loadBusinessLogo(config) {
  if (!config?.logo) return null
  try {
    const res = await fetch(`${API_BASE}/${config.logo}`)
    if (!res.ok) return null
    const objectUrl = URL.createObjectURL(await res.blob())
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image()
        el.onload = () => resolve(el)
        el.onerror = reject
        el.src = objectUrl
      })
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      canvas.getContext('2d').drawImage(img, 0, 0)
      return { dataUrl: canvas.toDataURL('image/png'), ratio: img.naturalWidth / img.naturalHeight }
    } finally {
      URL.revokeObjectURL(objectUrl)
    }
  } catch {
    return null
  }
}

/**
 * Builds the requisition PDF and returns { doc, filename }.
 *
 * data = {
 *   config, number, title, status, priority, createdAt, from, to, requestedBy,
 *   items: [{ name, note, code, requested, sent, total, notSent }] | null,
 *   showFulfillment,           // add SENT / TOTAL columns (anything recorded yet)
 *   totalCharge,               // number | null
 *   service: { category, location, issue, description, photo } | null,
 *   fulfillment: { fulfilledAt, minutes, note } | null,
 * }
 */
export async function buildRequisitionPdf(data) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' })
  const { config = {} } = data
  let y

  // ── Header: business name (serif caps, shrunk to fit) · logo on the right ──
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
  doc.setFont('times', 'italic'); doc.setFontSize(15); doc.setTextColor(...DARK)
  doc.text(data.title || 'Request', MARGIN, y)

  y += 9
  doc.setFont('times', 'normal'); doc.setFontSize(10.5)
  doc.text(`Request number: ${data.number}`, MARGIN, y); y += 5.5
  doc.text(`Status: ${data.status || '—'}${hasValue(data.priority) ? `   ·   Priority: ${data.priority}` : ''}`, MARGIN, y); y += 5.5
  doc.text(`Requested on: ${longDateTime(data.createdAt) || '—'}`, MARGIN, y); y += 9

  doc.setDrawColor(...LINE); doc.setLineWidth(0.3)
  doc.line(MARGIN, y, RIGHT, y)
  y += 12

  // ── From (left) / To (right) ───────────────────────────────────────────────
  const colR = W / 2 + 8
  const colLW = colR - MARGIN - 10
  const colRW = RIGHT - colR
  doc.setFont('times', 'bold'); doc.setFontSize(10)
  doc.text('FROM:', MARGIN, y - 5)
  doc.text('TO:', colR, y - 5)
  doc.setFont('times', 'normal'); doc.setFontSize(10)
  const block = (lines, x, maxW) => {
    let cy = y
    for (const line of lines) {
      const wrapped = wrapText(doc, String(line), maxW)
      wrapped.forEach((ln, k) => doc.text(ln, x, cy + k * 5))
      cy += wrapped.length * 5
    }
    return cy
  }
  const fromEnd = block([data.from || '—', hasValue(data.requestedBy) ? `Requested by ${data.requestedBy}` : null].filter(Boolean), MARGIN, colLW)
  const toEnd = block([data.to || '—'], colR, colRW)
  y = Math.max(fromEnd, toEnd) + 8
  doc.setDrawColor(...LINE)
  doc.line(MARGIN, y, RIGHT, y)
  y += 10

  const newPage = () => {
    doc.addPage()
    y = MARGIN + 4
    doc.setFont('times', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GRAY)
    doc.text(`${data.number} (continued)`, MARGIN, y)
    y += 9
  }

  if (data.vendor) {
    const green = [6, 78, 59]
    const grid = [170, 202, 170]
    const cols = [
      { key: 'number', label: '#', w: 8 },
      { key: 'name', label: 'ITEM', w: 48 },
      { key: 'itemCode', label: 'ITEM CODE', w: 24 },
      { key: 'requested', label: 'REQUESTED', w: 24 },
      { key: 'ordered', label: 'ORDER QTY', w: 24 },
      { key: 'notes', label: 'NOTES', w: 42 },
    ]
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(...green)
    doc.text(`Vendor: ${data.vendor.name || '-'}`, MARGIN, y); y += 8
    const header = () => {
      doc.setFillColor(...green); doc.rect(MARGIN, y, CONTENT_W, 9, 'F')
      doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(255, 255, 255)
      let x = MARGIN
      cols.forEach(col => { doc.text(col.label, x + 2, y + 5.7); x += col.w })
      y += 9
    }
    header()
    const requestedTotals = new Map(), orderTotals = new Map()
    const add = (totals, qty, unit) => { const n = Number(qty); if (Number.isFinite(n) && n > 0) totals.set(unit, (totals.get(unit) || 0) + n) }
    data.vendor.lines.forEach((line, index) => {
      const values = { ...line, number: index + 1, requested: `${line.requestedQuantity} ${line.requestedUnit}`, ordered: `${line.orderQuantity} ${line.orderUnit}`, notes: [line.notes, line.vendorNotes].filter(Boolean).join(' / ') || '-' }
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5)
      const cells = cols.map(col => wrapText(doc, String(values[col.key] || '-'), col.w - 4))
      const height = Math.max(10, Math.max(...cells.map(cell => cell.length)) * 4 + 5)
      if (y + height > FOOTER_TOP - 8) { newPage(); header() }
      doc.setFillColor(...(index % 2 ? [230, 241, 229] : [255, 255, 255]))
      doc.rect(MARGIN, y, CONTENT_W, height, 'F')
      doc.setDrawColor(...grid); doc.setLineWidth(.2)
      let x = MARGIN
      cols.forEach((col, i) => {
        doc.rect(x, y, col.w, height)
        doc.setFont('helvetica', col.key === 'name' ? 'bold' : 'normal'); doc.setFontSize(8.5); doc.setTextColor(...DARK)
        cells[i].forEach((text, k) => doc.text(text, x + 2, y + 5 + k * 4))
        x += col.w
      })
      y += height
      add(requestedTotals, line.requestedQuantity, line.requestedUnit)
      add(orderTotals, line.orderQuantity, line.orderUnit)
    })
    const totalsText = totals => [...totals].map(([unit, qty]) => `${Number(qty.toFixed(3))} ${unit}`).join(' / ') || '0'
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9)
    const summary = wrapText(doc, `Total: ${data.vendor.lines.length} items    Requested: ${totalsText(requestedTotals)}    Order: ${totalsText(orderTotals)}`, CONTENT_W - 6)
    const summaryH = summary.length * 4.5 + 6
    if (y + summaryH > FOOTER_TOP - 8) newPage()
    doc.setFillColor(...green); doc.rect(MARGIN, y, CONTENT_W, summaryH, 'F')
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(255, 255, 255)
    summary.forEach((text, index) => doc.text(text, MARGIN + 3, y + 5 + index * 4.5))
    y += summaryH + 8
  }
  // ── Items table ────────────────────────────────────────────────────────────
  if (!data.vendor && data.items && data.items.length) {
    const cols = data.showFulfillment
      ? [
          { key: 'name', label: 'DESCRIPTION', align: 'left' },
          { key: 'code', label: 'CODE', w: 30, align: 'left' },
          { key: 'requested', label: 'REQUESTED', w: 24, align: 'right' },
          { key: 'sent', label: 'SENT', w: 24, align: 'right' },
          { key: 'total', label: 'TOTAL', w: 22, align: 'right' },
        ]
      : [
          { key: 'name', label: 'DESCRIPTION', align: 'left' },
          { key: 'code', label: 'CODE', w: 36, align: 'left' },
          { key: 'requested', label: 'REQUESTED', w: 28, align: 'right' },
        ]
    const fixed = cols.reduce((s, c) => s + (c.w || 0), 0)
    let cx = MARGIN
    cols.forEach(c => { c.w = c.w || CONTENT_W - fixed; c.x = cx; cx += c.w })
    const tx = c => (c.align === 'right' ? c.x + c.w - 1 : c.x + 1)
    const LH = 4.8

    const header = () => {
      doc.setFont('times', 'bold'); doc.setFontSize(9); doc.setTextColor(...GRAY)
      cols.forEach(c => doc.text(c.label, tx(c), y, { align: c.align }))
      y += 6
    }
    header()
    data.items.forEach((item, idx) => {
      doc.setFont('times', 'normal'); doc.setFontSize(10)
      const cells = cols.map(c => wrapText(doc, hasValue(item[c.key]) ? String(item[c.key]) : (c.key === 'code' ? '' : '—'), c.w - 3))
      doc.setFontSize(8.5)
      const noteLines = hasValue(item.note) ? wrapText(doc, String(item.note), cols[0].w - 3) : []
      const lineCount = Math.max(cells[0].length + noteLines.length, ...cells.slice(1).map(c => c.length))
      const rowH = Math.max(8, lineCount * LH + 3)
      if (y - 5 + rowH > FOOTER_TOP - 8) { newPage(); header() }
      if (idx % 2 === 0) { doc.setFillColor(...ROW_ALT); doc.rect(MARGIN - 2, y - 5, CONTENT_W + 4, rowH, 'F') }
      doc.setFont('times', 'normal'); doc.setFontSize(10)
      cols.forEach((c, i) => {
        doc.setTextColor(...(c.key === 'sent' && item.notSent ? GRAY : DARK))
        cells[i].forEach((ln, k) => doc.text(ln, tx(c), y + k * LH, { align: c.align }))
      })
      if (noteLines.length) {
        doc.setFontSize(8.5); doc.setTextColor(...GRAY)
        noteLines.forEach((ln, k) => doc.text(ln, tx(cols[0]), y + (cells[0].length + k) * LH))
      }
      y += rowH
    })

    if (data.totalCharge !== null && data.totalCharge !== undefined) {
      y += 8
      if (y > FOOTER_TOP - 10) newPage()
      doc.setFont('times', 'bold'); doc.setFontSize(13); doc.setTextColor(...DARK)
      doc.text(`TOTAL: ${money(data.totalCharge)}`, RIGHT, y, { align: 'right' })
      y += 6
    }
    y += 6
  }

  // ── Service request details ────────────────────────────────────────────────
  if (data.service) {
    const rows = [
      ['ISSUE', data.service.issue],
      ['CATEGORY', data.service.category],
      ['LOCATION', data.service.location],
      ['DESCRIPTION', data.service.description],
      ['PHOTO', data.service.photo],
    ].filter(([, v]) => hasValue(v))
    rows.forEach(([label, value]) => {
      doc.setFont('times', 'normal'); doc.setFontSize(10.5)
      const lines = wrapText(doc, String(value).trim(), CONTENT_W)
      if (y + 6 + lines.length * 5 > FOOTER_TOP - 6) newPage()
      doc.setFont('times', 'bold'); doc.setFontSize(8); doc.setTextColor(...GRAY)
      doc.text(label, MARGIN, y)
      doc.setFont('times', 'normal'); doc.setFontSize(10.5); doc.setTextColor(...DARK)
      lines.forEach((ln, k) => doc.text(ln, MARGIN, y + 5.2 + k * 5))
      y += 5.2 + lines.length * 5 + 4
    })
    y += 2
  }

  // ── Fulfillment (only once something happened) ─────────────────────────────
  if (data.fulfillment) {
    const parts = [
      hasValue(data.fulfillment.fulfilledAt) ? `Fulfilled on: ${longDateTime(data.fulfillment.fulfilledAt)}` : null,
      data.fulfillment.minutes > 0 ? `Time taken: ${data.fulfillment.minutes} min` : null,
    ].filter(Boolean)
    doc.setFont('times', 'normal'); doc.setFontSize(9.5); doc.setTextColor(...GRAY)
    if (parts.length) {
      if (y > FOOTER_TOP - 8) newPage()
      doc.text(parts.join('   ·   '), MARGIN, y); y += 6
    }
    if (hasValue(data.fulfillment.note)) {
      const lines = wrapText(doc, `Fulfillment note: ${String(data.fulfillment.note).trim()}`, CONTENT_W)
      if (y + lines.length * 4.6 > FOOTER_TOP - 4) newPage()
      doc.setFont('times', 'normal'); doc.setFontSize(9.5); doc.setTextColor(...GRAY)
      lines.forEach((ln, k) => doc.text(ln, MARGIN, y + k * 4.6))
      y += lines.length * 4.6
    }
  }

  // ── Footer on every page: rule, generated line, business contact line ──────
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

  const filename = `${data.number}.pdf`
  doc.setProperties({ title: data.number })
  return { doc, filename }
}
