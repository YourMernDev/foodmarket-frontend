// Shared helpers for Inventory → Aisles (the defined store aisles / warehouse
// racks that Product Locations are picked or scanned from).

export const AISLE_TYPES = [
  { id: 'STORE', title: 'Store aisles', one: 'aisle', section: 'Section', shelf: 'Shelf' },
  { id: 'WAREHOUSE', title: 'Warehouse racks', one: 'rack', section: 'Bay', shelf: 'Level' },
]
export const aisleTypeOf = id => AISLE_TYPES.find(t => t.id === id) || AISLE_TYPES[0]

// Same rule as the API: uppercase, no spaces.
export const normalizeAisleCode = code => String(code || '').toUpperCase().replace(/\s+/g, '')

// A scanned value → the defined aisle it names, or an error message.
// Labels encode just the code (e.g. "A01"); an "AISLE:" / "AISLE-" prefix is tolerated.
export function resolveAisleScan(aisles, raw, type) {
  const code = normalizeAisleCode(raw).replace(/^AISLE[:-]/, '')
  if (!code) return { error: 'Nothing was scanned.' }
  const hit = aisles.find(a => a.code === code)
  if (!hit) return { error: `“${String(raw).trim()}” is not a defined aisle code. Scan an aisle label from Inventory → Aisles, or pick from the list.` }
  if (!Number(hit.active)) return { error: `Aisle ${hit.code} is retired — pick another one.` }
  if (type && hit.location_type !== type) {
    return { error: `${hit.code} is a ${hit.location_type === 'STORE' ? 'store aisle' : 'warehouse rack'}, not a ${type === 'STORE' ? 'store aisle' : 'warehouse rack'}.` }
  }
  return { aisle: hit }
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
