// Shared helpers for Inventory → Aisles (the defined store aisles / warehouse
// racks that Product Locations are picked or scanned from).
import { parseSideSection, isAreaCode, findShelfLabel, shelfLabel } from './aisleMap.js'

export const AISLE_TYPES = [
  { id: 'STORE', title: 'Store aisles', one: 'aisle', section: 'Section', shelf: 'Shelf' },
  { id: 'WAREHOUSE', title: 'Warehouse racks', one: 'rack', section: 'Bay', shelf: 'Level' },
]
export const aisleTypeOf = id => AISLE_TYPES.find(t => t.id === id) || AISLE_TYPES[0]

// Same rule as the API: uppercase, no spaces.
export const normalizeAisleCode = code => String(code || '').toUpperCase().replace(/\s+/g, '')

// A scanned value → the defined aisle it names (+ the section, for a section strip), or an error message.
// Aisle labels encode just the code (e.g. "A01"); an "AISLE:" / "AISLE-" prefix is tolerated.
// Section strips encode "CODE/SECTION" (e.g. "2/R4" = aisle 2, right side, section 4). Shelf labels ("3B") name a shelf.
export function resolveAisleScan(aisles, raw, type) {
  const full = normalizeAisleCode(raw).replace(/^AISLE[:-]/, '')
  const [code, secPart] = full.split('/')
  if (!code) return { error: 'Nothing was scanned.' }
  const hit = aisles.find(a => a.code === code)
  const shelfHit = !hit && !secPart ? findShelfLabel(aisles, code) : null
  if (shelfHit && (!type || shelfHit.aisle.location_type === type)) return shelfHit
  if (!hit) return { error: `“${String(raw).trim()}” is not a defined aisle code. Scan an aisle label from Inventory → Aisles, or pick from the list.` }
  if (!Number(hit.active)) return { error: `Aisle ${hit.code} is retired — pick another one.` }
  if (type && hit.location_type !== type) {
    return { error: `${hit.code} is a ${hit.location_type === 'STORE' ? 'store aisle' : 'warehouse rack'}, not a ${type === 'STORE' ? 'store aisle' : 'warehouse rack'}.` }
  }
  if (secPart) {
    const sec = (hit.sections || []).find(x => x.toUpperCase() === secPart)
    if (!sec) return { error: `Section ${secPart} is not defined for aisle ${hit.code}.` }
    return { aisle: hit, section: sec }
  }
  return { aisle: hit }
}

// True when a scanned value looks like an aisle label or a section strip of a defined aisle.
export function isAisleScan(aisles, raw) {
  const code = normalizeAisleCode(raw).replace(/^AISLE[:-]/, '').split('/')[0]
  return !!code && ((aisles || []).some(a => a.code === code) || !!findShelfLabel(aisles, code))
}

// "R4" → "Right · Section 4"; other section names are shown as they are.
export const sectionText = sec => parseSideSection(sec)?.text || (/^\d{1,2}$/.test(String(sec || '').trim()) ? `Section ${Number(sec)}` : sec)

// Section strips for the shelf edge: one strip per section (8 per US Letter page, cut along the dashed lines).
// Each strip: AISLE n · LEFT/RIGHT · SECTION k + a Code 128 of "CODE/SECTION" that the scanner understands.
export async function printSectionStrips(aisle) {
  const tab = window.open('', '_blank')
  if (tab) tab.document.write('<p style="font-family:sans-serif">Preparing section strips…</p>')
  try {
    const [{ jsPDF }, barcodeMod] = await Promise.all([import('jspdf'), import('jsbarcode')])
    const JsBarcode = barcodeMod.default || barcodeMod
    const doc = new jsPDF({ unit: 'in', format: 'letter', orientation: 'portrait' })
    const sections = aisle.sections || []
    const H = 11 / 8
    sections.forEach((sec, i) => {
      if (i > 0 && i % 8 === 0) doc.addPage()
      const top = (i % 8) * H
      if (i % 8) { doc.setLineDashPattern([0.08, 0.08], 0); doc.setDrawColor(160); doc.line(0.3, top, 8.2, top); doc.setLineDashPattern([], 0) }
      const p = parseSideSection(sec)
      doc.setFillColor(5, 71, 55); doc.roundedRect(0.4, top + 0.2, 1.3, H - 0.4, 0.12, 0.12, 'F')
      doc.setTextColor(255); doc.setFont('helvetica', 'bold')
      doc.setFontSize(9); doc.text(isAreaCode(aisle.code) ? 'AREA' : 'AISLE', 1.05, top + 0.45, { align: 'center' })
      doc.setFontSize(aisle.code.length > 3 ? 22 : 34); doc.text(aisle.code, 1.05, top + 0.98, { align: 'center' })
      doc.setTextColor(20)
      doc.setFontSize(22); doc.text(p ? p.label.toUpperCase() : 'SECTION', 1.95, top + 0.62)
      doc.setFontSize(p ? 40 : 30); doc.text(sec, 1.95, top + 1.12)
      const canvas = document.createElement('canvas')
      JsBarcode(canvas, `${aisle.code}/${sec}`, { format: 'CODE128', displayValue: false, margin: 0, height: 70, width: 2 })
      const ratio = canvas.width / canvas.height, bh = 0.72, bw = Math.min(3.9, bh * ratio)
      doc.addImage(canvas.toDataURL('image/png'), 'PNG', 8.05 - bw, top + 0.24, bw, bh)
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(110)
      doc.text(`${aisle.code}/${sec}`, 8.05 - bw / 2, top + 1.15, { align: 'center' })
    })
    const url = doc.output('bloburl')
    if (tab) tab.location.href = url
    else window.open(url, '_blank')
  } catch (e) {
    if (tab) tab.close()
    alert(e.message || 'Could not build the section strips.')
  }
}

export const aisleLabel = a => (a.name ? `${a.code} — ${a.name}` : a.code)

// Printable aisle barcode labels: two per US Letter page, big code + name + Code 128.
export async function printAisleLabels(aisles) {
  const tab = window.open('', '_blank')
  if (tab) tab.document.write('<p style="font-family:sans-serif">Preparing aisle labels…</p>')
  try {
    const [{ jsPDF }, barcodeMod] = await Promise.all([import('jspdf'), import('jsbarcode')])
    const JsBarcode = barcodeMod.default || barcodeMod
    const doc = new jsPDF({ unit: 'in', format: 'letter', orientation: 'portrait' })
    aisles.forEach((a, i) => {
      if (i > 0 && i % 2 === 0) doc.addPage()
      const top = (i % 2) * 5.5
      if (i % 2 === 1) { doc.setLineDashPattern([0.08, 0.08], 0); doc.setDrawColor(150); doc.line(0.3, 5.5, 8.2, 5.5); doc.setLineDashPattern([], 0) }
      const t = aisleTypeOf(a.location_type)
      doc.setTextColor(90)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(16)
      doc.text(a.location_type === 'STORE' ? 'STORE AISLE' : 'WAREHOUSE RACK', 4.25, top + 0.75, { align: 'center' })
      doc.setTextColor(0)
      doc.setFontSize(a.code.length > 6 ? 72 : 110)
      doc.text(a.code, 4.25, top + 2.25, { align: 'center' })
      if (a.name) {
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(20)
        doc.text(doc.splitTextToSize(a.name, 7.2).slice(0, 1), 4.25, top + 2.85, { align: 'center' })
      }
      const canvas = document.createElement('canvas')
      JsBarcode(canvas, a.code, { format: 'CODE128', displayValue: false, margin: 0, height: 90, width: 3 })
      const ratio = canvas.width / canvas.height
      const h = 1.2
      const w = Math.min(6.5, h * ratio)
      doc.addImage(canvas.toDataURL('image/png'), 'PNG', 4.25 - w / 2, top + 3.2, w, h)
      const extra = [
        a.sections?.length ? `${t.section}s: ${a.sections.join(', ')}` : '',
        a.shelf_count ? `${t.shelf}s 1–${a.shelf_count}` : '',
      ].filter(Boolean).join('   ·   ')
      if (extra) {
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(11)
        doc.setTextColor(90)
        doc.text(doc.splitTextToSize(extra, 7.4).slice(0, 2), 4.25, top + 4.75, { align: 'center' })
      }
    })
    const url = doc.output('bloburl')
    if (tab) tab.location.href = url
    else window.open(url, '_blank')
  } catch (e) {
    if (tab) tab.close()
    alert(e.message || 'Could not build the aisle labels.')
  }
}

// Zebra shelf-edge labels (2.25 × 1.25 in, same printer as Shelf Labels) for an aisle / area:
// one aisle label (scans as "4") and/or one label per section (scans as "4/R3"). Shape = Shelf Labels "sign".
export function locationLabelSigns(aisle, { aisleLabel = true, sections = true } = {}) {
  const area = isAreaCode(aisle.code)
  const unit = area ? 'AREA' : (aisle.location_type === 'WAREHOUSE' ? 'RACK' : 'AISLE')
  const base = { priceStyle: 'location', unit, brand: aisle.code, productId: `loc-${aisle.id}`, itemCode: '' }
  const out = []
  if (aisleLabel) {
    out.push({ ...base, subtitle: area ? (aisle.name || '') : (aisle.name && !/^aisle\s*\d+$/i.test(aisle.name) ? aisle.name : ''), price: '', upc: aisle.code,
      title: aisle.name ? `${aisle.code} — ${aisle.name}` : `${unit} ${aisle.code}` })
  }
  if (sections) {
    for (const sec of aisle.sections || []) {
      const p = parseSideSection(sec)
      const n = p ? p.n : /^\d{1,2}$/.test(sec) ? Number(sec) : null
      out.push({
        ...base,
        subtitle: p ? p.label.toUpperCase() : area ? (aisle.name || '') : '',
        price: !p && n ? `SECTION ${n}` : String(sec).toUpperCase(),
        upc: `${aisle.code}/${sec}`,
        title: `${unit} ${aisle.code} · ${sectionText(sec)}`,
      })
    }
  }
  return out
}

// Zebra label for one shelf (scans as its shelf label, e.g. "3B").
export function shelfLocationSign(aisle, section, shelf) {
  const label = shelfLabel(aisle, section, shelf)
  return { priceStyle: 'location', unit: isAreaCode(aisle.code) ? 'AREA' : 'AISLE', brand: aisle.code, productId: `loc-${aisle.id}`, itemCode: '', subtitle: 'SHELF', price: label, upc: label, title: `Shelf ${label}` }
}
