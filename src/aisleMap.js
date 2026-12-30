// Aisles ↔ Store Map (2026-11-24).
//
// An aisle is the WALKWAY people walk down (not a shelf). Each store aisle in Inventory → Aisles can name the map
// fixture on its Left and on its Right (inventory_aisles.map_left / map_right = floor fixture ids such as flr_aisle1).
// Section 1 is the end of the walkway nearest the registers; "Left" / "Right" are as you walk in from that end.
// Sections are named L1…Ln / R1…Rn (one per 4 ft shelf unit), so a product spot reads "Aisle 2 · Right · Section 4 · Shelf 3".
//
// Map coordinates (same as storeMap.js): x = feet from the left side wall as seen from the parking lot (to the right),
// y = feet in from the parking-lot wall (away from the lot). Seen from above that is an ordinary x-right / y-up frame,
// so the left of a walking direction (dx, dy) is (-dy, dx).
//
// Lettered AREAS (codes that start with a letter, e.g. D = Dairy, F = Frozen) are for things that are not a walkway:
// wall runs, freezers, counters. They link up to two fixtures (front-wall sections or floor fixtures), their sections are
// numbered 1…n from the end nearest the registers, and the map puts a sign above the fixture instead of over a walkway.

import { layoutWall, FIXTURE_KINDS } from './storeMap.js'

const WALL_SHELF_KINDS = new Set(['shelf', 'cooler', 'rack', 'scoopbin', 'floor'])
const SHELF_KINDS = new Set(['gondola', 'doubleshelf', 'shelf', 'openshelf', 'cooler', 'freezer', 'bunker', 'icecream', 'counter', 'servicecase', 'walkin'])
export const SECTION_FT = 4

// A floor fixture's footprint on the floor plan, in feet.
export function fixtureRect(f) {
  const across = f.orient === 'across-left' || f.orient === 'across-right'
  const w = across ? f.depth : f.length, d = across ? f.length : f.depth
  return { x0: f.x, x1: f.x + w, y0: f.y, y1: f.y + d, axis: across ? 'y' : 'x' }
}

// Every fixture an aisle or area can link to: shelf-like floor fixtures + the parking-lot (front) wall's shelving.
// id → { id, name, rect, height, wall }
export function fixtureIndex(map) {
  const out = new Map()
  for (const f of map?.floor || []) {
    if (!SHELF_KINDS.has(f.kind) || (f.props && f.props.visible === false)) continue
    out.set(f.id, { id: f.id, name: f.name || f.id, rect: fixtureRect(f), height: f.height || 5, wall: false, kind: f.kind })
  }
  let wall = []
  try { wall = map?.segments ? layoutWall(map).items : [] } catch { wall = [] }
  for (const s of wall) {
    if (!WALL_SHELF_KINDS.has(s.kind) || s.x1 - s.x0 < 4) continue
    const k = FIXTURE_KINDS[s.kind] || FIXTURE_KINDS.shelf
    const d = s.depth ?? k.depth
    out.set(s.id, { id: s.id, name: s.name || s.id, rect: { x0: s.x0, x1: s.x1, y0: 0, y1: d, axis: 'x' }, height: k.height || 6, wall: true, kind: s.kind })
  }
  return out
}

// For the pickers: floor fixtures first, then the front-wall sections (marked).
export function mapFixtureOptions(map) {
  return [...fixtureIndex(map).values()]
    .map(f => ({ id: f.id, name: f.wall ? `${f.name} (front wall)` : f.name, wall: f.wall }))
    .sort((a, b) => (a.wall - b.wall) || a.name.localeCompare(b.name))
}

// A lettered area (code starts with a letter) rather than a numbered walkway.
export const isAreaCode = code => /^[A-Za-z]/.test(String(code || ''))

const center = r => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 })

function registersCenter(map) {
  const regs = (map?.floor || []).filter(f => f.kind === 'register')
  if (!regs.length) return null
  const cs = regs.map(f => center(fixtureRect(f)))
  return { x: cs.reduce((s, c) => s + c.x, 0) / cs.length, y: cs.reduce((s, c) => s + c.y, 0) / cs.length }
}

// The walkway between fixture ids a and b (either may be missing for a one-sided aisle).
// Returns null when neither fixture is on the map. Otherwise:
//   { axis, from, to, start, dir, cx, cy, width, length, sections, leftId, rightId, rect }
// where from..to is the span along the axis, start = the Section-1 end, dir = +1 / -1 (walking direction along the axis).
export function walkwayBetween(map, aId, bId, hint = {}) {
  const idx = fixtureIndex(map)
  const A = aId ? idx.get(aId) : null, B = bId ? idx.get(bId) : null
  if (!A && !B) return null
  const ra = A && A.rect, rb = B && B.rect
  const axis = (ra || rb).axis
  const lo = r => (axis === 'x' ? r.x0 : r.y0), hi = r => (axis === 'x' ? r.x1 : r.y1)
  const plo = r => (axis === 'x' ? r.y0 : r.x0), phi = r => (axis === 'x' ? r.y1 : r.x1) // across the walkway
  let from, to, p0, p1
  if (ra && rb) {
    from = Math.max(lo(ra), lo(rb)); to = Math.min(hi(ra), hi(rb))
    if (to - from < SECTION_FT) { from = Math.min(lo(ra), lo(rb)); to = Math.max(hi(ra), hi(rb)) } // barely overlapping: use both
    const [n, f] = (plo(ra) + phi(ra)) / 2 < (plo(rb) + phi(rb)) / 2 ? [ra, rb] : [rb, ra]
    p0 = phi(n); p1 = plo(f)
    if (p1 < p0) [p0, p1] = [p1, p0]
  } else {
    const r = ra || rb
    from = lo(r); to = hi(r)
    // one-sided: a 4 ft strip on the side named by hint.side ('left' | 'right'), worked out below once dir is known
    p0 = phi(r); p1 = phi(r) + 4
  }
  // Section 1 = the end nearest the registers (if there are none: the lower end).
  const reg = registersCenter(map)
  let start = from
  if (reg) { const rv = axis === 'x' ? reg.x : reg.y; start = Math.abs(rv - from) <= Math.abs(rv - to) ? from : to }
  const dir = start === from ? 1 : -1
  const d = axis === 'x' ? { x: dir, y: 0 } : { x: 0, y: dir }
  const leftN = { x: -d.y, y: d.x }

  // One-sided walkway: put the strip on the correct side of the fixture.
  if (!(ra && rb)) {
    const r = ra || rb
    const side = hint.side || 'left' // which side of the WALKWAY this fixture is on
    // fixture on the walkway's left ⇒ walkway lies on the fixture's right (−leftN direction)
    const towardPlus = (side === 'left' ? -1 : 1) * (axis === 'x' ? leftN.y : leftN.x) > 0
    if (towardPlus) { p0 = phi(r); p1 = phi(r) + 4 } else { p0 = plo(r) - 4; p1 = plo(r) }
  }

  const mid = (from + to) / 2, pm = (p0 + p1) / 2
  const cx = axis === 'x' ? mid : pm, cy = axis === 'x' ? pm : mid
  let leftId = null, rightId = null
  for (const [id, r] of [[aId, ra], [bId, rb]]) {
    if (!r) continue
    const c = center(r)
    const side = (c.x - cx) * leftN.x + (c.y - cy) * leftN.y
    if (side >= 0 && !leftId) leftId = id
    else if (!rightId) rightId = id
    else leftId = id
  }
  const rect = axis === 'x' ? { x0: from, x1: to, y0: p0, y1: p1 } : { x0: p0, x1: p1, y0: from, y1: to }
  return { axis, from, to, start, dir, cx, cy, width: p1 - p0, length: to - from, sections: Math.max(1, Math.round((to - from) / SECTION_FT)), leftId, rightId, rect }
}

// The walkway an aisle row describes (uses its saved map_left / map_right).
export function aisleWalkway(map, aisle) {
  if (!aisle || (!aisle.map_left && !aisle.map_right)) return null
  return walkwayBetween(map, aisle.map_left, aisle.map_right, { side: aisle.map_left ? 'left' : 'right' })
}

// A lettered area: the fixtures it links (up to two), drawn as one run. Section 1 = the end nearest the registers.
//   { ids, axis, start, dir, cx, cy, top, length, sections, rect }
export function areaGeometry(map, aisle) {
  const idx = fixtureIndex(map)
  const parts = [aisle?.map_left, aisle?.map_right].filter(Boolean).map(id => idx.get(id)).filter(Boolean)
  if (!parts.length) return null
  const rect = parts.reduce((u, p) => ({ x0: Math.min(u.x0, p.rect.x0), x1: Math.max(u.x1, p.rect.x1), y0: Math.min(u.y0, p.rect.y0), y1: Math.max(u.y1, p.rect.y1) }), { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity })
  const axis = rect.x1 - rect.x0 >= rect.y1 - rect.y0 ? 'x' : 'y'
  const from = axis === 'x' ? rect.x0 : rect.y0, to = axis === 'x' ? rect.x1 : rect.y1
  const reg = registersCenter(map)
  let start = from
  if (reg) { const rv = axis === 'x' ? reg.x : reg.y; start = Math.abs(rv - from) <= Math.abs(rv - to) ? from : to }
  const length = to - from
  return {
    ids: parts.map(p => p.id), axis, start, dir: start === from ? 1 : -1, rect, length,
    cx: (rect.x0 + rect.x1) / 2, cy: (rect.y0 + rect.y1) / 2, top: Math.max(...parts.map(p => p.height)),
    sections: Math.max(1, Math.round(length / SECTION_FT)),
  }
}

// Store aisles whose map links cannot be a walkway: the same shelf on both sides, or the
// same side of a shelf already used by another aisle. Returns Map(aisle id → message).
export function aisleLinkWarnings(map, aisles = []) {
  const out = new Map()
  if (!map) return out
  const idx = fixtureIndex(map)
  const walks = aisles.filter(a => a.active && a.location_type === 'STORE' && !isAreaCode(a.code) && (a.map_left || a.map_right))
  const same = a => a.map_left && a.map_left === a.map_right
  const list = codes => `${codes.length > 1 ? 'Aisles' : 'Aisle'} ${codes.join(' and ')}`
  for (const a of walks.filter(same)) {
    const name = idx.get(a.map_left)?.name || 'that shelf'
    const beside = walks.filter(b => !same(b) && (b.map_left === a.map_left || b.map_right === a.map_left)).map(b => b.code)
    out.set(a.id, `Both sides are ${name}. An aisle is a walkway: pick the shelf on each side of it.`
      + (beside.length ? ` ${list(beside)} already ${beside.length > 1 ? 'walk' : 'walks'} beside it.` : ''))
  }
  const faces = new Map() // fixture id + which face → aisle codes
  for (const a of walks.filter(x => !same(x))) {
    const walk = aisleWalkway(map, a)
    if (!walk) continue
    for (const id of [a.map_left, a.map_right]) {
      const f = id && idx.get(id)
      if (!f) continue
      const across = walk.axis === 'x' ? walk.cy - (f.rect.y0 + f.rect.y1) / 2 : walk.cx - (f.rect.x0 + f.rect.x1) / 2
      const key = `${id}:${Math.sign(across)}`
      faces.set(key, [...(faces.get(key) || []), { a, name: f.name }])
    }
  }
  for (const users of faces.values()) {
    if (users.length < 2) continue
    for (const { a, name } of users) {
      const others = users.filter(u => u.a.id !== a.id).map(u => u.a.code)
      out.set(a.id, `${list(others)} ${others.length > 1 ? 'use' : 'uses'} the same side of ${name}.`)
    }
  }
  return out
}

// A short code from a name: one word → its first letter; several → their initials (number-only words and "&" skipped).
function codeFor(name, taken) {
  const words = String(name).replace(/\(.*?\)/g, ' ').split(/[\s/]+/).filter(w => /[A-Za-z]/.test(w) && !/\d/.test(w) && !['&', 'ft', 'the', 'and', 'of'].includes(w.toLowerCase()))
  const tries = []
  if (words.length) tries.push(words[0][0].toUpperCase())
  if (words.length > 1) tries.push(words.slice(0, 3).map(w => w[0].toUpperCase()).join(''))
  for (const t of tries) if (!taken.has(t)) return t
  const base = tries[tries.length - 1] || 'X'
  for (let i = 2; i < 100; i++) if (!taken.has(base + i)) return base + i
  return base
}

// Suggested lettered areas: front-wall sections and shelf-like floor fixtures that no walkway or existing aisle uses.
// Neighbouring wall sections where one name contains the other (Extra bread + Bread) become one area.
export function suggestAreas(map, aisles = [], walkways = []) {
  const used = new Set()
  for (const a of aisles) { if (a.map_left) used.add(a.map_left); if (a.map_right) used.add(a.map_right) }
  for (const w of walkways) { if (w.leftId) used.add(w.leftId); if (w.rightId) used.add(w.rightId) }
  const taken = new Set(aisles.map(a => String(a.code).toUpperCase()))
  const list = [...fixtureIndex(map).values()].filter(f => !used.has(f.id))
  const wall = list.filter(f => f.wall).sort((a, b) => a.rect.x0 - b.rect.x0)
  const floor = list.filter(f => !f.wall).sort((a, b) => a.rect.x0 - b.rect.x0 || a.rect.y0 - b.rect.y0)
  const groups = []
  for (const f of wall) {
    const prev = groups[groups.length - 1]
    const near = prev && prev.wall && prev.ids.length < 2 && Math.abs(f.rect.x0 - prev.rect.x1) < 0.2
    const a = prev ? prev.name.toLowerCase() : '', b = f.name.toLowerCase().replace(/\s*\(.*?\)\s*/g, '')
    if (near && (a.includes(b) || b.includes(a.replace(/\s*\(.*?\)\s*/g, '')))) {
      prev.ids.push(f.id); prev.rect = { ...prev.rect, x1: f.rect.x1 }
      if (f.name.length < prev.name.length) prev.name = f.name
      continue
    }
    groups.push({ ids: [f.id], name: f.name, rect: { ...f.rect }, wall: true })
  }
  for (const f of floor) groups.push({ ids: [f.id], name: f.name, rect: { ...f.rect }, wall: false })
  // Main departments get first pick of the single letters (Dairy = D even though Drinks comes first on the wall).
  const PRIORITY = [/dairy/i, /^freezers?$/i, /bread/i, /produce/i, /meat/i, /deli/i, /frozen/i]
  const rank = g => { const i = PRIORITY.findIndex(re => re.test(g.name)); return i < 0 ? PRIORITY.length : i }
  const codes = new Map()
  for (const g of [...groups].sort((a, b) => rank(a) - rank(b))) { const c = codeFor(g.name, taken); taken.add(c); codes.set(g, c) }
  return groups.map(g => {
    const code = codes.get(g)
    const geo = areaGeometry(map, { map_left: g.ids[0], map_right: g.ids[1] || null })
    return { code, name: g.name.replace(/\s*\(corner\)\s*/i, ''), ids: g.ids, sections: geo ? geo.sections : 1 }
  })
}

// Where section `n` (1-based) of a side starts/ends along the walkway, as fractions 0..1 of the span from the Section-1 end.
export function sectionSpan(walk, n) {
  const a = Math.min(walk.length, (n - 1) * SECTION_FT), b = Math.min(walk.length, n * SECTION_FT)
  return { a, b }
}

// Suggested walkways from the map's layout: pairs of long, parallel shelf fixtures that face each other 2–18 ft apart
// with nothing in between. Numbered left → right across the store, then front → back.
export function suggestWalkways(map) {
  const fx = (map?.floor || []).filter(f => SHELF_KINDS.has(f.kind) && f.kind !== 'walkin' && !(f.props && f.props.visible === false))
    .map(f => ({ f, r: fixtureRect(f) }))
    .filter(({ f }) => f.length >= Math.max(8, f.depth * 2)) // long runs only
  const out = []
  for (let i = 0; i < fx.length; i++) {
    for (let j = i + 1; j < fx.length; j++) {
      const a = fx[i], b = fx[j]
      if (a.r.axis !== b.r.axis) continue
      const axis = a.r.axis
      const lo = r => (axis === 'x' ? r.x0 : r.y0), hi = r => (axis === 'x' ? r.x1 : r.y1)
      const plo = r => (axis === 'x' ? r.y0 : r.x0), phi = r => (axis === 'x' ? r.y1 : r.x1)
      const overlap = Math.min(hi(a.r), hi(b.r)) - Math.max(lo(a.r), lo(b.r))
      if (overlap < 0.5 * Math.min(hi(a.r) - lo(a.r), hi(b.r) - lo(b.r))) continue
      const [n, f] = (plo(a.r) + phi(a.r)) / 2 < (plo(b.r) + phi(b.r)) / 2 ? [a, b] : [b, a]
      const gap = plo(f.r) - phi(n.r)
      if (gap < 2 || gap > 18) continue
      const blocked = fx.some(o => o !== a && o !== b && o.r.axis === axis
        && plo(o.r) >= phi(n.r) - 0.1 && phi(o.r) <= plo(f.r) + 0.1
        && Math.min(hi(o.r), hi(a.r)) - Math.max(lo(o.r), lo(a.r)) > 2)
      if (blocked) continue
      const w = walkwayBetween(map, n.f.id, f.f.id)
      if (w) out.push({ ...w, names: [n.f.name, f.f.name] })
    }
  }
  out.sort((p, q) => {
    const kp = p.axis === 'y' ? p.cx : (p.rect.x0 + p.rect.x1) / 2, kq = q.axis === 'y' ? q.cx : (q.rect.x0 + q.rect.x1) / 2
    if (Math.abs(kp - kq) > 6) return kp - kq
    return p.cy - q.cy
  })
  return out
}

// 1…n (lettered areas).
export const numberSections = n => Array.from({ length: n }, (_, i) => String(i + 1))

// Side letters for new aisles, two per aisle (left, right). L and R are left out: older aisles use them.
const SIDE_LETTERS = 'ABCDEFGHIJKMNOPQSTUVWXYZ'
const isLeftLetter = letter => letter === 'L' || (letter !== 'R' && (letter.charCodeAt(0) - 65) % 2 === 0)

// A1…An then B1…Bn, using the first pair of letters no other section starts with.
export function sideSections(n, usedSections = []) {
  const used = new Set(usedSections.map(sec => String(sec).charAt(0).toUpperCase()))
  let index = 0
  while (index < SIDE_LETTERS.length - 2 && (used.has(SIDE_LETTERS[index]) || used.has(SIDE_LETTERS[index + 1]))) index += 2
  return [SIDE_LETTERS[index], SIDE_LETTERS[index + 1]].flatMap(letter => Array.from({ length: n }, (_, i) => `${letter}${i + 1}`))
}

// "R4" → { side: 'R', letter: 'R', label: 'Right', n: 4, text: 'Right · Section 4' }; "C2" → side L, label 'Side C'.
export function parseSideSection(sec) {
  const m = /^([A-Z])(\d{1,2})$/i.exec(String(sec || '').trim())
  if (!m) return null
  const letter = m[1].toUpperCase(), n = Number(m[2])
  const label = letter === 'L' ? 'Left' : letter === 'R' ? 'Right' : `Side ${letter}`
  return { side: isLeftLetter(letter) ? 'L' : 'R', letter, label, n, text: `${label} · Section ${n}` }
}

const isWarehouse = aisle => aisle?.location_type === 'WAREHOUSE'

// { section: [shelf heights in %] } — a section can have its own shelves.
function sectionShelves(aisle) {
  const value = aisle?.section_shelves
  if (typeof value !== 'string') return value || null
  try { return JSON.parse(value) } catch { return null }
}

export function shelfCountFor(aisle, section) {
  const shelves = section ? sectionShelves(aisle)?.[section] : null
  return Array.isArray(shelves) ? shelves.length : Number(aisle?.shelf_count) || 0
}

// Where each shelf starts, in % of the fixture height (bottom first).
export function shelfHeights(aisle, section) {
  const shelves = sectionShelves(aisle)?.[section]
  if (Array.isArray(shelves)) return shelves.map(Number)
  const count = Number(aisle?.shelf_count) || 0
  return Array.from({ length: count }, (_, i) => Math.round((i * 1000) / count) / 10 + 4)
}

// Shelves are lettered from the top: with 5 shelves, shelf 5 is A and shelf 1 is E.
function shelfLetter(shelf, count) {
  const fromTop = count - Number(shelf)
  return fromTop >= 0 && fromTop < 26 ? String.fromCharCode(97 + fromTop) : ''
}

// "Shelf A", "3B" (aisle 3 section… as printed on the label) or "Level 2" in the warehouse.
export function shelfLabel(aisle, section, shelf) {
  if (!shelf) return ''
  if (isWarehouse(aisle)) return `Level ${shelf}`
  const letter = shelfLetter(shelf, shelfCountFor(aisle, section))
  if (!letter) return `Shelf ${shelf}`
  if (!section) return `Shelf ${letter}`
  const code = String(aisle?.code ?? aisle?.aisle ?? '')
  return isAreaCode(code) ? `${code}-${section}${letter}` : `${section}${letter}`
}

// Shelf picker options for one section, top shelf first.
export function shelfOptions(aisle, section) {
  const count = shelfCountFor(aisle, section)
  return Array.from({ length: count }, (_, i) => String(count - i)).map(value => ({ value, label: shelfLabel(aisle, section, value) }))
}

// A scanned shelf label ("3B") → the aisle, section and shelf it names, or null.
export function findShelfLabel(aisles, code) {
  const wanted = String(code || '').toUpperCase().replace(/\s+/g, '')
  if (!/[A-Z]$/.test(wanted)) return null
  for (const aisle of aisles || []) {
    if (isWarehouse(aisle) || !Number(aisle.active)) continue
    for (const section of aisle.sections || []) {
      const count = shelfCountFor(aisle, section)
      for (let shelf = 1; shelf <= count; shelf++) {
        if (shelfLabel(aisle, section, String(shelf)).toUpperCase() === wanted) return { aisle, section, shelf: String(shelf) }
      }
    }
  }
  return null
}

// Where a saved product location sits on the map, as a box to highlight (feet; z = height off the floor).
//   aisle: the Inventory → Aisles row; section: 'R4' / '3' / ''; shelf: '2' / ''
// → { box: { x0, x1, y0, y1, z0, z1 }, band: { z0, z1 } | null, text, focus: { x, y, z } } or null when it isn't on the map.
export function locationSpot(map, aisle, section, shelf) {
  if (!aisle) return null
  const idx = fixtureIndex(map)
  const side = parseSideSection(section)
  const num = /^\d{1,2}$/.test(String(section || '').trim()) ? Number(section) : null
  const shelfN = /^\d{1,2}$/.test(String(shelf || '').trim()) ? Number(shelf) : null
  const count = shelfCountFor(aisle, section)
  const heights = shelfHeights(aisle, section)
  const band = h => (shelfN && shelfN <= count ? { z0: (heights[shelfN - 1] / 100) * h, z1: ((heights[shelfN] ?? 100) / 100) * h } : null)
  const along = (start, dir, from, to, n) => {
    const a = start + dir * (n - 1) * SECTION_FT, b = start + dir * n * SECTION_FT
    return [Math.max(from, Math.min(a, b)), Math.min(to, Math.max(a, b))]
  }
  const parts = [
    isAreaCode(aisle.code) ? `${aisle.name || 'Area'} (${aisle.code})` : `Aisle ${aisle.code}`,
    side ? side.text : num ? `Section ${num}` : section || '',
    shelfN ? shelfLabel(aisle, section, shelfN) : '',
  ].filter(Boolean)
  const text = parts.join(' · ')

  if (isAreaCode(aisle.code)) {
    const g = areaGeometry(map, aisle)
    if (!g) return null
    const h = g.top
    let { x0, x1, y0, y1 } = g.rect
    if (num) {
      const from = g.axis === 'x' ? x0 : y0, to = g.axis === 'x' ? x1 : y1
      const [a, b] = along(g.start, g.dir, from, to, num)
      if (g.axis === 'x') { x0 = a; x1 = b } else { y0 = a; y1 = b }
    }
    return { box: { x0, x1, y0, y1, z0: 0, z1: h }, band: band(h), text, focus: { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: h } }
  }

  const w = aisleWalkway(map, aisle)
  if (!w) return null
  if (!side) { // no side/section: the whole walkway
    const r = w.rect
    return { box: { ...r, z0: 0, z1: 0.4 }, band: null, text, focus: { x: w.cx, y: w.cy, z: 1 } }
  }
  const fixture = idx.get(side.side === 'L' ? w.leftId : w.rightId)
  if (!fixture) return null
  const r = fixture.rect, h = fixture.height
  const [a, b] = along(w.start, w.dir, w.from, w.to, side.n)
  const plo = w.axis === 'x' ? r.y0 : r.x0, phi = w.axis === 'x' ? r.y1 : r.x1
  const fc = (plo + phi) / 2, wc = w.axis === 'x' ? w.cy : w.cx
  // A double shelf is both sides of one fixture: the side letter says which face.
  const farFace = w.leftId === w.rightId ? (side.side === 'L') === ((w.axis === 'x' ? w.dir : -w.dir) > 0) : fc < wc
  const [p0, p1] = farFace ? [phi - 1.2, phi] : [plo, plo + 1.2] // the face that looks onto the walkway
  const box = w.axis === 'x' ? { x0: a, x1: b, y0: p0, y1: p1, z0: 0, z1: h } : { x0: p0, x1: p1, y0: a, y1: b, z0: 0, z1: h }
  return { box, band: band(h), text, focus: { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2, z: h } }
}
