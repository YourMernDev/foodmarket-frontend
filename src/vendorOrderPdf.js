import { wrapText } from './pdfText.js'
import { loadBusinessLogo } from './requisitionPdf.js'

// Vendor order PDF (Office → vendor): what the store is ordering from Kelly's,
// Imperial Dade, … Separate from requisitionPdf.js, which is the internal
// department → Office request. The header shows the store logo only (no business
// name), and only ORDER quantities are listed. UNIT PRICE / TOTAL appear only
// when Office entered a price for at least one item.

const W = 210
const H = 297
const MARGIN = 18
const CONTENT_W = W - MARGIN * 2
const RIGHT = W - MARGIN
const FOOTER_TOP = H - 24

const GREEN = [6, 78, 59]
const DARK = [26, 26, 26]
const GRAY = [110, 110, 110]
const LINE = [214, 214, 214]
const ROW_ALT = [241, 247, 240]

const money = value => Number(value).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 })
const moneyTotal = value => Number(value).toLocaleString('en-US', { style: 'currency', currency: 'USD' })

/**
 * data = {
 *   config, number, orderDate, neededBy, reference,
 *   vendor: { name, contactName, phone, email },
 *   lines: [{ name, itemCode, quantity (number), quantityText, unitPrice (number | null), notes }],
 * }
 * Returns { doc, filename }.
 */
export async function buildVendorOrderPdf(data) {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' })
  const { config = {}, vendor = {}, lines = [] } = data
  const font = (style, size, color = DARK) => { doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(...color) }

  // ── Header: logo (left) · order number and dates (right) ──
  const logo = await loadBusinessLogo(config)
  let headerBottom = 34
  let logoDrawn = false
  if (logo) {
    let lh = 24, lw = lh * logo.ratio
    if (lw > 80) { lw = 80; lh = lw / logo.ratio }
    try { doc.addImage(logo.dataUrl, 'PNG', MARGIN, 12, lw, lh); headerBottom = Math.max(headerBottom, 12 + lh); logoDrawn = true } catch { /* fall back to the name */ }
  }
  // Without a logo the vendor could not tell who the order is from.
  if (!logoDrawn) { font('bold', 15); doc.text(config.businessName || 'Order', MARGIN, 22) }

  font('bold', 18, GREEN)
  doc.text('ORDER', RIGHT, 19, { align: 'right' })
  font('normal', 10)
  const meta = [data.number, `Date: ${data.orderDate}`, data.neededBy ? `Needed by: ${data.neededBy}` : null, data.reference ? `Reference: ${data.reference}` : null].filter(Boolean)
  let metaY = 25.5
  meta.forEach(text => wrapText(doc, text, 85).forEach(part => { doc.text(part, RIGHT, metaY, { align: 'right' }); metaY += 5 }))
  let y = Math.max(headerBottom + 4, metaY)
  doc.setDrawColor(...LINE); doc.setLineWidth(0.3)
  doc.line(MARGIN, y, RIGHT, y)
  y += 8

  // ── Order for (vendor) · deliver to (store) ──
  const colR = W / 2 + 6
  const block = (label, first, rest, x, maxW) => {
    font('bold', 8, GRAY); doc.text(label, x, y)
    let cy = y + 6
    if (first) { font('bold', 12); wrapText(doc, first, maxW).forEach(part => { doc.text(part, x, cy); cy += 5.5 }) }
    font('normal', 10)
    rest.filter(Boolean).forEach(text => wrapText(doc, String(text), maxW).forEach(part => { doc.text(part, x, cy); cy += 5 }))
    return cy
  }
  const vendorEnd = block('ORDER FOR', vendor.name || 'Vendor', [vendor.contactName && `Contact: ${vendor.contactName}`, vendor.phone && `Phone: ${vendor.phone}`, vendor.email && `Email: ${vendor.email}`], MARGIN, colR - MARGIN - 8)
  const storeEnd = block('DELIVER TO', null, [config.businessAddress, config.businessPhone && `Phone: ${config.businessPhone}`], colR, RIGHT - colR)
  y = Math.max(vendorEnd, storeEnd) + 5

  // ── Items ──
  const priced = lines.some(line => line.unitPrice !== null)
  const hasCode = lines.some(line => line.itemCode)
  const cols = [
    { key: 'number', label: '#', w: 9 },
    { key: 'name', label: 'ITEM' },
    hasCode && { key: 'itemCode', label: 'ITEM CODE', w: 28 },
    { key: 'quantityText', label: 'QTY', w: 25 },
    priced && { key: 'price', label: 'UNIT PRICE', w: 25, right: true },
    priced && { key: 'total', label: 'TOTAL', w: 27, right: true },
  ].filter(Boolean)
  const fixed = cols.reduce((sum, col) => sum + (col.w || 0), 0)
  let left = MARGIN
  cols.forEach(col => { col.w = col.w || CONTENT_W - fixed; col.x = left; left += col.w })
  const textX = col => (col.right ? col.x + col.w - 2 : col.x + 2)
  const align = col => ({ align: col.right ? 'right' : 'left' })

  const tableHeader = () => {
    doc.setFillColor(...GREEN); doc.rect(MARGIN, y, CONTENT_W, 9, 'F')
    font('bold', 8, [255, 255, 255])
    cols.forEach(col => doc.text(col.label, textX(col), y + 5.8, align(col)))
    y += 9
  }
  const newPage = () => {
    doc.addPage()
    y = MARGIN
    font('normal', 8.5, GRAY); doc.text(`${data.number} (continued)`, MARGIN, y)
    y += 5
  }
  tableHeader()
  let total = 0
  let unpriced = 0
  lines.forEach((line, index) => {
    const lineTotal = line.unitPrice === null ? null : Math.round(line.quantity * line.unitPrice * 100) / 100
    if (lineTotal === null) unpriced++
    else total += lineTotal
    const values = { ...line, number: index + 1, price: line.unitPrice === null ? '-' : money(line.unitPrice), total: lineTotal === null ? '-' : moneyTotal(lineTotal) }
    const cells = cols.map(col => { font(col.key === 'name' ? 'bold' : 'normal', 9.5); return wrapText(doc, String(values[col.key] || ''), col.w - 4) })
    font('normal', 8.5)
    const nameIndex = cols.findIndex(col => col.key === 'name')
    const notes = line.notes ? wrapText(doc, `Note: ${line.notes}`, cols[nameIndex].w - 4) : []
    const rows = Math.max(...cells.map((cell, i) => cell.length + (i === nameIndex ? notes.length : 0)))
    const height = Math.max(9, rows * 4.5 + 4.5)
    if (y + height > FOOTER_TOP - 4) { newPage(); tableHeader() }
    if (index % 2) { doc.setFillColor(...ROW_ALT); doc.rect(MARGIN, y, CONTENT_W, height, 'F') }
    cols.forEach((col, i) => {
      font(col.key === 'name' ? 'bold' : 'normal', 9.5)
      cells[i].forEach((text, k) => doc.text(text, textX(col), y + 5.8 + k * 4.5, align(col)))
    })
    font('normal', 8.5, GRAY)
    notes.forEach((text, k) => doc.text(text, textX(cols[nameIndex]), y + 5.8 + (cells[nameIndex].length + k) * 4.5))
    y += height
    doc.setDrawColor(...LINE); doc.setLineWidth(0.2); doc.line(MARGIN, y, RIGHT, y)
  })

  if (y + 20 > FOOTER_TOP) newPage()
  y += 8
  font('bold', 10); doc.text(`${lines.length} item${lines.length === 1 ? '' : 's'}`, MARGIN, y)
  if (priced) {
    font('bold', 13, GREEN)
    doc.text(`${unpriced ? 'Total of priced items' : 'Order total'}: ${moneyTotal(total)}`, RIGHT, y, { align: 'right' })
  }
  y += 8
  font('normal', 9.5, GRAY)
  doc.text('Please confirm availability and expected delivery.', MARGIN, y)

  const contact = [config.businessEmail, config.businessAddress, config.businessPhone].filter(Boolean).join('     ')
  const pages = doc.internal.getNumberOfPages()
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page)
    doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.line(MARGIN, H - 18, RIGHT, H - 18)
    font('normal', 8.5, GRAY)
    if (contact) doc.text(contact, W / 2, H - 12, { align: 'center' })
    if (pages > 1) doc.text(`Page ${page} of ${pages}`, RIGHT, H - 7, { align: 'right' })
  }

  doc.setProperties({ title: `${data.number} order` })
  const safeVendor = String(vendor.name || 'Vendor').replace(/[^A-Za-z0-9]+/g, '') || 'Vendor'
  return { doc, filename: `${safeVendor}-Order-${data.number}.pdf` }
}
