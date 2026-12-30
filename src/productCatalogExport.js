// Excel and PDF downloads of the Inventory → Product Catalog list.
// Both take the columns currently shown in the table, so a hidden column (or a
// cost the person isn't allowed to see) never ends up in the file.
import { buildXlsx, downloadBlob } from './xlsxExport.js'
import { loadPdfLogo } from './pdfLogo.js'

const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) ? null : Number(v)
const str = v => (v === null || v === undefined) ? '' : String(v)
const dollars = v => num(v) === null ? '—' : `$${num(v).toFixed(2)}`

function margin(p) {
  const price = num(p.normal_price)
  const cost = num(p.cost)
  return !price || cost === null ? null : Math.round(((price - cost) / price) * 1000) / 10
}

function locations(p) {
  const s = Number(p.store_location_count || 0)
  const w = Number(p.warehouse_location_count || 0)
  return [s ? `${s} store` : '', w ? `${w} warehouse` : ''].filter(Boolean).join(' · ')
}

// excel = cell value (numbers stay numbers, so they can be summed); pdf = printed text.
// Widths: xlsx in characters, pdf in mm (Description takes what is left on the page).
const FIELDS = {
  upc: { excel: p => str(p.upc), xw: 16, pw: 27 },
  itemCode: { excel: p => str(p.item_code), xw: 14, pw: 20 },
  description: { excel: p => str(p.description), xw: 46, wrap: true },
  department: { excel: p => str(p.department_name), xw: 24, pw: 32, wrap: true },
  vendor: { excel: p => str(p.vendor_name), xw: 32, pw: 42, wrap: true },
  cost: { excel: p => num(p.cost), pdf: p => dollars(p.cost), xw: 10, pw: 17, right: true },
  price: { excel: p => num(p.normal_price), pdf: p => dollars(p.normal_price), xw: 10, pw: 17, right: true },
  margin: { label: 'Margin %', excel: margin, pdf: p => margin(p) === null ? '—' : `${margin(p).toFixed(1)}%`, xw: 10, pw: 16, right: true },
  qoh: { excel: p => num(p.pos_qoh), xw: 10, pw: 17, right: true },
  locations: { excel: locations, xw: 22, pw: 26, wrap: true },
  shipping: { xw: 24, pw: 30, wrap: true },
}

function pickFields(columns, shippingText) {
  return columns.filter(c => FIELDS[c.id]).map(c => {
    const f = FIELDS[c.id]
    const excel = c.id === 'shipping' ? p => shippingText(p) || '' : f.excel
    return { ...f, id: c.id, label: f.label || c.label, excel }
  })
}

const fileName = (parts, ext) => {
  const slug = parts.map(s => String(s).replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')).filter(Boolean).join('_')
  const d = new Date()
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return `${slug || 'Products'}_${day}.${ext}`
}

export function downloadCatalogExcel({ products, columns, filters, shippingText }) {
  const fields = pickFields(columns, shippingText)
  const rows = [
    fields.map(f => ({ v: f.label, bold: true })),
    ...products.map(p => fields.map(f => f.excel(p))),
  ]
  downloadBlob(
    buildXlsx(rows, { sheetName: 'Products', widths: fields.map(f => f.xw) }),
    fileName(['Products', ...filters.map(f => f.value)], 'xlsx'),
  )
}

export async function downloadCatalogPdf({ products, columns, filters, shippingText }) {
  const { buildTablePdf } = await import('./marginListPdf.js')
  const fields = pickFields(columns, shippingText)
  // A4 landscape leaves 273 mm. Keep at least 60 mm for Description, narrowing the others if needed.
  const fixed = 11 + fields.reduce((sum, f) => sum + (f.pw || 0), 0)
  const scale = Math.min(1, (273 - 60) / fixed)
  const hasDescription = fields.some(f => f.id === 'description')
  const { doc, filename } = await buildTablePdf({
    title: 'Product Catalog',
    heading: filters.map(f => `${f.label}: ${f.value}`).join('   ·   '),
    rightNote: `${products.length.toLocaleString()} item${products.length === 1 ? '' : 's'}`,
    details: [filters.length ? 'Filtered list' : 'All products'],
    columns: [
      { key: 'sn', label: 'Sr #', w: 11 * scale, value: (_, i) => String(i + 1) },
      ...fields.map(f => ({
        key: f.id,
        label: f.label,
        w: f.id === 'description' && hasDescription ? undefined : f.pw * scale,
        wrap: f.wrap,
        align: f.right ? 'right' : 'left',
        value: p => {
          if (f.pdf) return f.pdf(p)
          const v = f.excel(p)
          return v === null || v === '' ? '—' : String(v)
        },
      })),
    ],
    rows: products,
    logo: await loadPdfLogo(),
    emptyText: 'No products match.',
    filename: fileName(['Products', ...filters.map(f => f.value)], 'pdf'),
  })
  doc.save(filename)
}
