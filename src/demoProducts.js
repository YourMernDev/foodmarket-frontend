// A SMALL demo product list so the shelf/position assignment UI has something real to search and assign, since live
// Markt POS / local inventory search isn't wired into the map yet (per this phase's own instructions: "if live inventory
// data is not safely available, use local/mock products only... do not connect to live Markt POS API yet").
//
// Every field matches the naming the real `inventory_products` table already uses (see staff-api/index.php) —
// `id`, `upc`, `name` (that table's `description`) — so swapping this file for a real product-search call later is a
// drop-in: replace `searchDemoProducts()`'s body with a `fetchProducts(token, query)` API call returning the same
// { id, upc, name, demo } shape, and nothing else in the assignment UI has to change.
export const DEMO_PRODUCTS = [
  { id: 'DEMO-1001', upc: '000000001001', name: 'Whole Milk 1 Gallon', demo: true },
  { id: 'DEMO-1002', upc: '000000001002', name: '2% Milk 1 Gallon', demo: true },
  { id: 'DEMO-1003', upc: '000000001003', name: 'Almond Milk', demo: true },
  { id: 'DEMO-1004', upc: '000000001004', name: 'Yogurt', demo: true },
  { id: 'DEMO-1005', upc: '000000001005', name: 'Frozen Peas', demo: true },
]

const norm = s => String(s || '').toLowerCase()

// query, {limit} -> [{ id, upc, name, demo, score }], best match first. Matches product name or UPC (full or partial).
export function searchDemoProducts(query, { limit = 8 } = {}) {
  const q = norm(query).trim()
  if (!q) return []
  const out = []
  for (const p of DEMO_PRODUCTS) {
    const name = norm(p.name), upc = norm(p.upc)
    if (!name.includes(q) && !upc.includes(q)) continue
    let score = 10
    if (upc === q) score = 100
    else if (name === q) score = 90
    else if (name.startsWith(q)) score = 60
    else if (upc.startsWith(q)) score = 55
    out.push({ ...p, score })
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit)
}
export const productById = id => DEMO_PRODUCTS.find(p => p.id === id) || null
