// Store Locations — the retail hierarchy layered on top of the universal map-object system:
//
//   Department → Fixture → Shelf → Position → Product Assignment
//
// A Fixture is a small record that LINKS to an existing map object (mapObjectId) — it never draws its own 3D mesh, never
// duplicates position/rotation/dimensions, and never affects collision. The map object (mapObjects.js) stays the single
// source of truth for "where is this thing and what does it look like"; a Fixture only adds retail-location facts on top
// of one ("this cooler is Dairy Cooler 02, has 5 shelves"). A map object with no Fixture record just isn't tracked as a
// retail location yet — nothing else about it changes.
//
// Shapes (all plain data, all optional pieces omitted rather than null where that keeps things small):
//   department = { id, code, name, description, status, visible, metadata }
//   fixture    = { id, name, fixtureType, departmentId, mapObjectId, status, metadata }
//   shelf      = { id, fixtureId, shelfNumber, name, verticalOrder, width, status, metadata }
//   position   = { id, shelfId, positionNumber, label, width, status, metadata }   // status: active | inactive (NOT
//                                                                                   //   assigned/empty — that's derived
//                                                                                   //   from whether an assignment
//                                                                                   //   references this position)
//   assignment = { id, productId, upc, productName, departmentId, fixtureId, shelfId, positionId, status, metadata }
//
// `fixtureCount`/`shelfCount`/`assigned`/`empty` etc. are never STORED — they're computed from the arrays (see the
// summary functions below), so they can never drift out of sync with the real data (sections 23/24 of the spec ask for
// exactly this: "compute this dynamically").
//
// A product can sit in many positions at once — the join is the `assignments` array (many rows can share a productId),
// which is the only clean way to support "Whole Milk in two coolers" without special-casing anything.
//
// PERSISTENCE: these five arrays live on the map document next to `objects`/`removedObjects` (map.departments,
// map.fixtures, map.shelves, map.positions, map.assignments), saved and loaded through the exact same
// fetchStoreMap/saveStoreMap the rest of the map already uses — see mapObjects.js's sanitizeMapDocument for the JS side
// and staff-api/index.php's sanitizeStoreMapArray for the PHP mirror (both were extended alongside this file).

import { cleanCustomText } from './voucherLayout.js'
import { objectBounds, sanitizeMapDocument as sanitizeObjectsDocument, defaultMapDocument as defaultObjectsDocument } from './mapObjects.js'

export const LOCATION_LIMITS = {
  departments: 40, fixtures: 300, shelvesPerFixture: 24, positionsPerShelf: 40, totalShelves: 2000, totalPositions: 20000, assignments: 20000,
  nameChars: 60, codeChars: 20, descChars: 200, labelChars: 40,
}

// Which map-object TYPES (mapObjectTypes.js) can become a Fixture at all — the physical merchandising kinds, not
// building shell, parking, or emergency/utility equipment. A wall-sourced object (like the store's own Dairy segment)
// still qualifies — only its OBJECT_TYPES `type` matters here, not whether it can be dragged around.
export const FIXTURE_CAPABLE_OBJECT_TYPES = ['shelf', 'rack', 'cooler', 'freezer', 'register', 'table', 'equipment', 'custom']
export const isFixtureCapableType = type => FIXTURE_CAPABLE_OBJECT_TYPES.includes(type)

export const FIXTURE_TYPES = ['shelf_unit', 'rack', 'cooler', 'freezer', 'display', 'endcap', 'table', 'case', 'counter', 'custom_fixture']
export const FIXTURE_TYPE_LABELS = {
  shelf_unit: 'Shelf Unit', rack: 'Rack', cooler: 'Cooler', freezer: 'Freezer', display: 'Display', endcap: 'Endcap',
  table: 'Table', case: 'Case', counter: 'Counter', custom_fixture: 'Custom Fixture',
}
// A sensible starting fixtureType when a fixture is first created for a map object of this OBJECT_TYPES type — the admin
// can always change it; this just saves a click for the common case (mapObjectTypes.js's own vocabulary is the physical
// look, this one is the retail-location kind, and they aren't always 1:1 — a "table" map object could be a "display").
export const FIXTURE_TYPE_FROM_OBJECT_TYPE = {
  shelf: 'shelf_unit', rack: 'rack', cooler: 'cooler', freezer: 'freezer', register: 'counter', table: 'table', equipment: 'custom_fixture', custom: 'custom_fixture',
}

export const LOCATION_STATUSES = ['active', 'inactive', 'maintenance']
export const LOCATION_STATUS_LABELS = { active: 'Active', inactive: 'Inactive', maintenance: 'Maintenance' }
export const ASSIGNMENT_STATUSES = ['active', 'inactive']

// A starting department registry covering what the store's own fixture names already imply (Grocery/Dairy/Frozen/
// Produce/Meat/Deli/Bakery/Beverages — see mapObjects.js's departmentHint()) plus the categories the spec asked the
// hierarchy to be reusable for even before anything is placed in them. Purely a seed: departments are edited/added like
// any other saved data, this only decides what a brand-new map starts with.
export function defaultDepartments() {
  const d = (code, name) => ({ id: `DEPT-${code}`, code, name, description: '', status: 'active', visible: true, metadata: {} })
  return [
    d('GROCERY', 'Grocery'), d('DAIRY', 'Dairy'), d('FROZEN', 'Frozen'), d('PRODUCE', 'Produce'), d('MEAT', 'Meat'),
    d('DELI', 'Deli'), d('BAKERY', 'Bakery'), d('BEVERAGE', 'Beverages'), d('HOUSEHOLD', 'Household'),
    d('INTL', 'International Foods'), d('SPICES', 'Spices'), d('SNACKS', 'Snacks'), d('PERSONAL_CARE', 'Personal Care'),
  ]
}

// One demonstrated example end to end (spec §39): the real "Dairy" wall segment already in the store (id `seg_dairy`)
// becomes Fixture "Dairy Cooler 02" with 5 shelves (8/10/8/8/6 positions, matching the spec's own worked example),
// Shelf 03 holding four of the five demo products, Whole Milk also on Shelf 02 (a second location, for §7/§26/§40),
// and "Frozen Peas" deliberately left unassigned (§25 — a product with no location yet). Nothing else is pre-populated;
// an empty map otherwise has zero fixtures, matching "do not hardcode this only for Dairy."
export function defaultFixtures() { return [{ id: 'FIX-DAIRY-01', name: 'Dairy Cooler 02', fixtureType: 'cooler', departmentId: 'DEPT-DAIRY', mapObjectId: 'seg_dairy', status: 'active', metadata: {} }] }
export function defaultShelves() {
  const counts = [8, 10, 8, 8, 6]
  return counts.map((n, i) => ({ id: `SHELF-DAIRY-01-${String(i + 1).padStart(2, '0')}`, fixtureId: 'FIX-DAIRY-01', shelfNumber: i + 1, name: `Shelf ${String(i + 1).padStart(2, '0')}`, verticalOrder: i + 1, width: 0, status: 'active', metadata: {} }))
}
export function defaultPositions() {
  const counts = [8, 10, 8, 8, 6]
  const out = []
  counts.forEach((n, si) => { const shelfId = `SHELF-DAIRY-01-${String(si + 1).padStart(2, '0')}`; for (let p = 1; p <= n; p++) out.push({ id: `${shelfId}-P${String(p).padStart(2, '0')}`, shelfId, positionNumber: p, label: '', width: 0, status: 'active', metadata: {} }) })
  return out
}
export function defaultAssignments() {
  const at = (shelfNo, posNo) => `SHELF-DAIRY-01-${String(shelfNo).padStart(2, '0')}-P${String(posNo).padStart(2, '0')}`
  return [
    { id: 'ASG-001', productId: 'DEMO-1001', upc: '000000001001', productName: 'Whole Milk 1 Gallon', departmentId: 'DEPT-DAIRY', fixtureId: 'FIX-DAIRY-01', shelfId: 'SHELF-DAIRY-01-03', positionId: at(3, 1), status: 'active', metadata: { demo: true } },
    { id: 'ASG-002', productId: 'DEMO-1002', upc: '000000001002', productName: '2% Milk 1 Gallon', departmentId: 'DEPT-DAIRY', fixtureId: 'FIX-DAIRY-01', shelfId: 'SHELF-DAIRY-01-03', positionId: at(3, 2), status: 'active', metadata: { demo: true } },
    { id: 'ASG-003', productId: 'DEMO-1003', upc: '000000001003', productName: 'Almond Milk', departmentId: 'DEPT-DAIRY', fixtureId: 'FIX-DAIRY-01', shelfId: 'SHELF-DAIRY-01-03', positionId: at(3, 3), status: 'active', metadata: { demo: true } },
    { id: 'ASG-004', productId: 'DEMO-1004', upc: '000000001004', productName: 'Yogurt', departmentId: 'DEPT-DAIRY', fixtureId: 'FIX-DAIRY-01', shelfId: 'SHELF-DAIRY-01-03', positionId: at(3, 4), status: 'active', metadata: { demo: true } },
    { id: 'ASG-005', productId: 'DEMO-1001', upc: '000000001001', productName: 'Whole Milk 1 Gallon', departmentId: 'DEPT-DAIRY', fixtureId: 'FIX-DAIRY-01', shelfId: 'SHELF-DAIRY-01-02', positionId: at(2, 6), status: 'active', metadata: { demo: true } },
  ]
}
export const defaultLocations = () => ({ departments: defaultDepartments(), fixtures: defaultFixtures(), shelves: defaultShelves(), positions: defaultPositions(), assignments: defaultAssignments() })

// Synthetic selection ids for the two things in this hierarchy that aren't map objects themselves (a department spans
// many fixtures; a product may have no location at all) — mirrors mapTasks.js's `task:<id>` pattern so FloorMap.jsx's
// existing single `selectedId` state can carry these too, with no second "what's selected" variable to keep in sync.
export const departmentSelectId = id => `dept:${id}`
export const isDepartmentSelectId = v => typeof v === 'string' && v.startsWith('dept:')
export const productSelectId = id => `product:${id}`
export const isProductSelectId = v => typeof v === 'string' && v.startsWith('product:')

const clean = (v, max) => cleanCustomText(v == null ? '' : String(v), max).split('\n').join(' ').trim()
const num = (v, lo, hi, fb) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb }
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/ // matches every other id regex in the map system (mapObjects.js, storeMap.js, index.php)

// ── sanitizers — mirrors staff-api/index.php's sanitizeLocations* functions exactly; unknown fields dropped, sizes
//    clamped, every foreign key checked against its parent so a bad save can never orphan a shelf/position/assignment ──
function sanitizeMetadataSmall(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  let n = 0
  for (const [k, v] of Object.entries(raw)) {
    if (n >= 10 || !/^[A-Za-z0-9_]{1,30}$/.test(k)) continue
    if (typeof v === 'string') { const t = clean(v, 100); if (t) { out[k] = t; n++ } }
    else if (typeof v === 'number' && Number.isFinite(v)) { out[k] = Math.round(v * 100) / 100; n++ }
    else if (typeof v === 'boolean') { out[k] = v; n++ }
  }
  return out
}
function sanitizeDepartment(raw, seen) {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || seen.has(raw.id)) return null
  const name = clean(raw.name, LOCATION_LIMITS.nameChars)
  if (!name) return null
  return {
    id: raw.id, code: clean(raw.code, LOCATION_LIMITS.codeChars).toUpperCase() || raw.id.replace(/^DEPT-/, ''), name,
    description: clean(raw.description, LOCATION_LIMITS.descChars), status: LOCATION_STATUSES.includes(raw.status) ? raw.status : 'active',
    visible: raw.visible !== false, metadata: sanitizeMetadataSmall(raw.metadata),
  }
}
function sanitizeFixture(raw, seen, deptIds) {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || seen.has(raw.id)) return null
  const name = clean(raw.name, LOCATION_LIMITS.nameChars)
  if (!name) return null
  return {
    id: raw.id, name, fixtureType: FIXTURE_TYPES.includes(raw.fixtureType) ? raw.fixtureType : 'custom_fixture',
    departmentId: deptIds.has(raw.departmentId) ? raw.departmentId : '',
    mapObjectId: typeof raw.mapObjectId === 'string' && ID_RE.test(raw.mapObjectId) ? raw.mapObjectId : '',
    status: LOCATION_STATUSES.includes(raw.status) ? raw.status : 'active', metadata: sanitizeMetadataSmall(raw.metadata),
  }
}
function sanitizeShelf(raw, seen, fixtureIds) {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || seen.has(raw.id)) return null
  if (!fixtureIds.has(raw.fixtureId)) return null // never orphan a shelf
  return {
    id: raw.id, fixtureId: raw.fixtureId, shelfNumber: Math.round(num(raw.shelfNumber, 1, 999, 1)),
    name: clean(raw.name, LOCATION_LIMITS.nameChars) || `Shelf ${Math.round(num(raw.shelfNumber, 1, 999, 1))}`,
    verticalOrder: Math.round(num(raw.verticalOrder, 1, 999, Math.round(num(raw.shelfNumber, 1, 999, 1)))),
    width: num(raw.width, 0, 200, 0), status: LOCATION_STATUSES.filter(s => s !== 'maintenance').includes(raw.status) ? raw.status : 'active',
    metadata: sanitizeMetadataSmall(raw.metadata),
  }
}
function sanitizePosition(raw, seen, shelfIds) {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || seen.has(raw.id)) return null
  if (!shelfIds.has(raw.shelfId)) return null
  return {
    id: raw.id, shelfId: raw.shelfId, positionNumber: Math.round(num(raw.positionNumber, 1, 999, 1)),
    label: clean(raw.label, LOCATION_LIMITS.labelChars), width: num(raw.width, 0, 50, 0),
    status: ['active', 'inactive'].includes(raw.status) ? raw.status : 'active', metadata: sanitizeMetadataSmall(raw.metadata),
  }
}
function sanitizeAssignment(raw, seen, ctx) {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || seen.has(raw.id)) return null
  const productId = clean(raw.productId, 40), productName = clean(raw.productName, LOCATION_LIMITS.nameChars)
  if (!productId || !productName) return null
  if (!ctx.positionIds.has(raw.positionId)) return null // never orphan an assignment
  return {
    id: raw.id, productId, upc: clean(raw.upc, 40).replace(/[^0-9A-Za-z]/g, ''), productName,
    departmentId: ctx.deptIds.has(raw.departmentId) ? raw.departmentId : '',
    fixtureId: ctx.fixtureIds.has(raw.fixtureId) ? raw.fixtureId : '',
    shelfId: ctx.shelfIds.has(raw.shelfId) ? raw.shelfId : '',
    positionId: raw.positionId,
    status: ASSIGNMENT_STATUSES.includes(raw.status) ? raw.status : 'active', metadata: sanitizeMetadataSmall(raw.metadata),
  }
}

// Sanitizes the whole hierarchy together (foreign keys are checked against the OTHER sanitized arrays, in order:
// departments → fixtures → shelves → positions → assignments), so nothing can reference a row that got dropped.
export function sanitizeLocations(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const departments = [], deptSeen = new Set()
  for (const d of Array.isArray(r.departments) ? r.departments : []) { if (departments.length >= LOCATION_LIMITS.departments) break; const c = sanitizeDepartment(d, deptSeen); if (c) { departments.push(c); deptSeen.add(c.id) } }
  const deptIds = new Set(departments.map(d => d.id))
  const fixtures = [], fixSeen = new Set()
  for (const f of Array.isArray(r.fixtures) ? r.fixtures : []) { if (fixtures.length >= LOCATION_LIMITS.fixtures) break; const c = sanitizeFixture(f, fixSeen, deptIds); if (c) { fixtures.push(c); fixSeen.add(c.id) } }
  const fixtureIds = new Set(fixtures.map(f => f.id))
  const shelves = [], shelfSeen = new Set(), perFixture = {}
  for (const s of Array.isArray(r.shelves) ? r.shelves : []) {
    if (shelves.length >= LOCATION_LIMITS.totalShelves) break
    const c = sanitizeShelf(s, shelfSeen, fixtureIds); if (!c) continue
    perFixture[c.fixtureId] = (perFixture[c.fixtureId] || 0) + 1; if (perFixture[c.fixtureId] > LOCATION_LIMITS.shelvesPerFixture) continue
    shelves.push(c); shelfSeen.add(c.id)
  }
  const shelfIds = new Set(shelves.map(s => s.id))
  const positions = [], posSeen = new Set(), perShelf = {}
  for (const p of Array.isArray(r.positions) ? r.positions : []) {
    if (positions.length >= LOCATION_LIMITS.totalPositions) break
    const c = sanitizePosition(p, posSeen, shelfIds); if (!c) continue
    perShelf[c.shelfId] = (perShelf[c.shelfId] || 0) + 1; if (perShelf[c.shelfId] > LOCATION_LIMITS.positionsPerShelf) continue
    positions.push(c); posSeen.add(c.id)
  }
  const positionIds = new Set(positions.map(p => p.id))
  const assignments = [], asgSeen = new Set()
  const ctx = { deptIds, fixtureIds, shelfIds, positionIds }
  for (const a of Array.isArray(r.assignments) ? r.assignments : []) { if (assignments.length >= LOCATION_LIMITS.assignments) break; const c = sanitizeAssignment(a, asgSeen, ctx); if (c) { assignments.push(c); asgSeen.add(c.id) } }
  return { departments, fixtures, shelves, positions, assignments }
}
export const defaultLocationsSanitized = () => sanitizeLocations(defaultLocations())

// The full saved map document, objects + the retail hierarchy together — one document, one save, one load, exactly
// like every other part of the Store Map. Kept here (not in mapObjects.js) so mapObjects.js never has to import this
// file back (it doesn't need to know the location hierarchy exists at all — storeLocations.js is the only file that
// depends on both).
export function sanitizeFullMapDocument(raw) { return { ...sanitizeObjectsDocument(raw), ...sanitizeLocations(raw) } }
export function defaultFullMapDocument() { return { ...defaultObjectsDocument(), ...defaultLocationsSanitized() } }

// ── indexed lookups (built once per render from the current arrays, not scanned repeatedly — spec §34) ──
export function indexLocations(loc) {
  const byId = arr => new Map(arr.map(x => [x.id, x]))
  const groupBy = (arr, key) => { const m = new Map(); for (const x of arr) { const k = x[key]; if (!k) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(x) }; return m }
  return {
    departmentsById: byId(loc.departments), fixturesById: byId(loc.fixtures), shelvesById: byId(loc.shelves),
    positionsById: byId(loc.positions), assignmentsById: byId(loc.assignments),
    fixturesByDept: groupBy(loc.fixtures, 'departmentId'), fixtureByMapObjectId: new Map(loc.fixtures.filter(f => f.mapObjectId).map(f => [f.mapObjectId, f])),
    shelvesByFixture: groupBy(loc.shelves, 'fixtureId'), positionsByShelf: groupBy(loc.positions, 'shelfId'),
    assignmentsByPosition: groupBy(loc.assignments, 'positionId'), assignmentsByProduct: groupBy(loc.assignments, 'productId'),
  }
}
const sortByOrder = (arr, key) => [...arr].sort((a, b) => a[key] - b[key])
export const shelvesOf = (idx, fixtureId) => sortByOrder(idx.shelvesByFixture.get(fixtureId) || [], 'verticalOrder')
export const positionsOf = (idx, shelfId) => sortByOrder(idx.positionsByShelf.get(shelfId) || [], 'positionNumber')
export const activeAssignment = (idx, positionId) => (idx.assignmentsByPosition.get(positionId) || []).find(a => a.status === 'active') || null
export const fixtureOfMapObject = (idx, mapObjectId) => idx.fixtureByMapObjectId.get(mapObjectId) || null

// ── summaries, computed fresh from the arrays every time (never stored — spec §23/§24) ──
export function fixtureSummary(idx, fixtureId) {
  const shelves = shelvesOf(idx, fixtureId)
  let positions = 0, assigned = 0
  for (const s of shelves) { const ps = positionsOf(idx, s.id); positions += ps.length; for (const p of ps) if (activeAssignment(idx, p.id)) assigned++ }
  return { shelves: shelves.length, positions, assigned, empty: positions - assigned }
}
export function departmentSummary(idx, departmentId) {
  const fixtures = idx.fixturesByDept.get(departmentId) || []
  let shelves = 0, positions = 0, assigned = 0
  for (const f of fixtures) { const s = fixtureSummary(idx, f.id); shelves += s.shelves; positions += s.positions; assigned += s.assigned }
  return { fixtures: fixtures.length, shelves, positions, assigned, empty: positions - assigned }
}
// Every place (fixture/shelf/position, with names) a product currently sits.
export function productLocations(idx, productId) {
  return (idx.assignmentsByProduct.get(productId) || []).filter(a => a.status === 'active').map(a => ({
    assignmentId: a.id, upc: a.upc, productName: a.productName,
    department: idx.departmentsById.get(a.departmentId) || null, fixture: idx.fixturesById.get(a.fixtureId) || null,
    shelf: idx.shelvesById.get(a.shelfId) || null, position: idx.positionsById.get(a.positionId) || null,
  }))
}
export const friendlyLocation = loc => [loc.department && loc.department.name, loc.fixture && loc.fixture.name, loc.shelf && loc.shelf.name, loc.position && (loc.position.label || `Position ${String(loc.position.positionNumber).padStart(2, '0')}`)].filter(Boolean).join(' → ')
export const locationCode = loc => [loc.department && loc.department.code, loc.fixture && `F${loc.fixture.id.split('-').pop()}`, loc.shelf && `S${String(loc.shelf.shelfNumber).padStart(2, '0')}`, loc.position && `P${String(loc.position.positionNumber).padStart(2, '0')}`].filter(Boolean).join('-')

// ── ids ──
const seq = (prefix, used) => { let n = 1; while (used.has(`${prefix}${String(n).padStart(2, '0')}`)) n++; return `${prefix}${String(n).padStart(2, '0')}` }
export function nextFixtureId(loc, departmentCode) { const used = new Set(loc.fixtures.map(f => f.id)); return seq(`FIX-${departmentCode || 'GEN'}-`, used) }
export function nextShelfId(loc, fixtureId) { const used = new Set(loc.shelves.map(s => s.id)); const base = fixtureId.replace(/^FIX-/, ''); return seq(`SHELF-${base}-`, used) }
export function nextPositionId(loc, shelfId) { const used = new Set(loc.positions.map(p => p.id)); const base = shelfId.replace(/^SHELF-/, ''); return seq(`${shelfId}-P`, used) }
export function nextAssignmentId(loc) { const used = new Set(loc.assignments.map(a => a.id)); let n = 1; while (used.has(`ASG-${String(n).padStart(3, '0')}`)) n++; return `ASG-${String(n).padStart(3, '0')}` }
export function nextFixtureName(loc, department, fixtureType) {
  const label = FIXTURE_TYPE_LABELS[fixtureType] || 'Fixture'
  const deptName = department ? department.name : 'Store'
  const used = new Set(loc.fixtures.filter(f => f.departmentId === (department && department.id)).map(f => f.name))
  let n = 1; let name = `${deptName} ${label} ${String(n).padStart(2, '0')}`
  while (used.has(name)) { n++; name = `${deptName} ${label} ${String(n).padStart(2, '0')}` }
  return name
}

// ── mutations — every one returns { ok, loc, error?, id? } and never partially applies on failure ──
const ERR = { 'not-found': 'not-found', 'in-use': 'in-use', limit: 'limit', invalid: 'invalid' }
export function createFixture(loc, { mapObjectId, departmentId, fixtureType = 'custom_fixture', name }) {
  if (loc.fixtures.length >= LOCATION_LIMITS.fixtures) return { ok: false, loc, error: ERR.limit }
  if (mapObjectId && loc.fixtures.some(f => f.mapObjectId === mapObjectId)) return { ok: false, loc, error: ERR['in-use'] }
  const idx = indexLocations(loc)
  const dept = departmentId ? idx.departmentsById.get(departmentId) : null
  const id = nextFixtureId(loc, dept ? dept.code : 'GEN')
  const fixture = { id, name: name || nextFixtureName(loc, dept, fixtureType), fixtureType, departmentId: departmentId || '', mapObjectId: mapObjectId || '', status: 'active', metadata: {} }
  return { ok: true, loc: { ...loc, fixtures: [...loc.fixtures, fixture] }, id }
}
export function patchFixture(loc, id, patch) {
  const cur = loc.fixtures.find(f => f.id === id); if (!cur) return { ok: false, loc, error: ERR['not-found'] }
  const next = { ...cur, ...patch, metadata: { ...cur.metadata, ...(patch.metadata || {}) } }
  return { ok: true, loc: { ...loc, fixtures: loc.fixtures.map(f => (f.id === id ? next : f)) } }
}
export function deleteFixture(loc, id) {
  const shelves = loc.shelves.filter(s => s.fixtureId === id).map(s => s.id)
  const positions = loc.positions.filter(p => shelves.includes(p.shelfId)).map(p => p.id)
  return {
    ok: true,
    loc: {
      ...loc,
      fixtures: loc.fixtures.filter(f => f.id !== id),
      shelves: loc.shelves.filter(s => s.fixtureId !== id),
      positions: loc.positions.filter(p => !shelves.includes(p.shelfId)),
      assignments: loc.assignments.filter(a => !positions.includes(a.positionId)),
    },
  }
}
export function addShelf(loc, fixtureId, { positionCount = 8, name } = {}) {
  const fixture = loc.fixtures.find(f => f.id === fixtureId); if (!fixture) return { ok: false, loc, error: ERR['not-found'] }
  const existing = loc.shelves.filter(s => s.fixtureId === fixtureId)
  if (existing.length >= LOCATION_LIMITS.shelvesPerFixture) return { ok: false, loc, error: ERR.limit }
  const shelfNumber = existing.length ? Math.max(...existing.map(s => s.shelfNumber)) + 1 : 1
  const id = nextShelfId(loc, fixtureId)
  const shelf = { id, fixtureId, shelfNumber, name: name || `Shelf ${String(shelfNumber).padStart(2, '0')}`, verticalOrder: existing.length + 1, width: 0, status: 'active', metadata: {} }
  const n = Math.min(LOCATION_LIMITS.positionsPerShelf, Math.max(1, Math.round(positionCount)))
  const positions = []
  for (let p = 1; p <= n; p++) positions.push({ id: `${id}-P${String(p).padStart(2, '0')}`, shelfId: id, positionNumber: p, label: '', width: 0, status: 'active', metadata: {} })
  const next = { ...loc, shelves: [...loc.shelves, shelf], positions: [...loc.positions, ...positions] }
  return { ok: true, loc: next, id }
}
export function removeShelf(loc, shelfId) {
  const positions = loc.positions.filter(p => p.shelfId === shelfId).map(p => p.id)
  return { ok: true, loc: { ...loc, shelves: loc.shelves.filter(s => s.id !== shelfId), positions: loc.positions.filter(p => p.shelfId !== shelfId), assignments: loc.assignments.filter(a => !positions.includes(a.positionId)) } }
}
export function reorderShelf(loc, shelfId, dir) {
  const cur = loc.shelves.find(s => s.id === shelfId); if (!cur) return { ok: false, loc, error: ERR['not-found'] }
  const siblings = sortByOrder(loc.shelves.filter(s => s.fixtureId === cur.fixtureId), 'verticalOrder')
  const i = siblings.findIndex(s => s.id === shelfId), j = i + dir
  if (j < 0 || j >= siblings.length) return { ok: true, loc } // already at the end — no-op, not an error
  const a = siblings[i], b = siblings[j]
  const swapped = new Map([[a.id, b.verticalOrder], [b.id, a.verticalOrder]])
  return { ok: true, loc: { ...loc, shelves: loc.shelves.map(s => (swapped.has(s.id) ? { ...s, verticalOrder: swapped.get(s.id) } : s)) } }
}
export function addPosition(loc, shelfId, { label = '' } = {}) {
  const shelf = loc.shelves.find(s => s.id === shelfId); if (!shelf) return { ok: false, loc, error: ERR['not-found'] }
  const existing = loc.positions.filter(p => p.shelfId === shelfId)
  if (existing.length >= LOCATION_LIMITS.positionsPerShelf) return { ok: false, loc, error: ERR.limit }
  const positionNumber = existing.length ? Math.max(...existing.map(p => p.positionNumber)) + 1 : 1
  const id = `${shelfId}-P${String(positionNumber).padStart(2, '0')}`
  const position = { id, shelfId, positionNumber, label, width: 0, status: 'active', metadata: {} }
  return { ok: true, loc: { ...loc, positions: [...loc.positions, position] }, id }
}
// Removing a position never silently drops an assignment — it unassigns first (spec §13/§42).
export function removePosition(loc, positionId) {
  return { ok: true, loc: { ...loc, positions: loc.positions.filter(p => p.id !== positionId), assignments: loc.assignments.filter(a => a.positionId !== positionId) } }
}
export function patchPosition(loc, id, patch) {
  const cur = loc.positions.find(p => p.id === id); if (!cur) return { ok: false, loc, error: ERR['not-found'] }
  return { ok: true, loc: { ...loc, positions: loc.positions.map(p => (p.id === id ? { ...p, ...patch } : p)) } }
}
// Assigning to an already-occupied position replaces the old assignment (never leaves two active rows on one position).
export function assignProduct(loc, positionId, product) {
  const position = loc.positions.find(p => p.id === positionId); if (!position) return { ok: false, loc, error: ERR['not-found'] }
  if (loc.assignments.length >= LOCATION_LIMITS.assignments) return { ok: false, loc, error: ERR.limit }
  const shelf = loc.shelves.find(s => s.id === position.shelfId)
  const fixture = shelf && loc.fixtures.find(f => f.id === shelf.fixtureId)
  const id = nextAssignmentId(loc)
  const row = { id, productId: product.id, upc: product.upc || '', productName: product.name, departmentId: (fixture && fixture.departmentId) || '', fixtureId: (fixture && fixture.id) || '', shelfId: (shelf && shelf.id) || '', positionId, status: 'active', metadata: product.demo ? { demo: true } : {} }
  const withoutOld = loc.assignments.filter(a => a.positionId !== positionId)
  return { ok: true, loc: { ...loc, assignments: [...withoutOld, row] }, id }
}
export function unassignPosition(loc, positionId) { return { ok: true, loc: { ...loc, assignments: loc.assignments.filter(a => a.positionId !== positionId) } } }
export function removeAssignment(loc, assignmentId) { return { ok: true, loc: { ...loc, assignments: loc.assignments.filter(a => a.id !== assignmentId) } } }

// Duplicates a fixture's shelf/position STRUCTURE (never its product assignments unless asked) onto a new, unlinked
// fixture the admin can attach to a different map object afterwards — spec §22.
export function duplicateFixtureStructure(loc, fixtureId, { copyAssignments = false } = {}) {
  const src = loc.fixtures.find(f => f.id === fixtureId); if (!src) return { ok: false, loc, error: ERR['not-found'] }
  if (loc.fixtures.length >= LOCATION_LIMITS.fixtures) return { ok: false, loc, error: ERR.limit }
  const idx = indexLocations(loc)
  const dept = src.departmentId ? idx.departmentsById.get(src.departmentId) : null
  const newFixtureId = nextFixtureId(loc, dept ? dept.code : 'GEN')
  const newFixture = { ...src, id: newFixtureId, name: `${src.name} copy`, mapObjectId: '' }
  let next = { ...loc, fixtures: [...loc.fixtures, newFixture] }
  const idMap = new Map()
  const newShelves = [], newPositions = [], newAssignments = []
  for (const s of shelvesOf(idx, fixtureId)) {
    const sid = `SHELF-${newFixtureId.replace(/^FIX-/, '')}-${String(s.shelfNumber).padStart(2, '0')}`
    newShelves.push({ ...s, id: sid, fixtureId: newFixtureId }); idMap.set(s.id, sid)
    for (const p of positionsOf(idx, s.id)) {
      const pid = `${sid}-P${String(p.positionNumber).padStart(2, '0')}`
      newPositions.push({ ...p, id: pid, shelfId: sid })
      if (copyAssignments) { const a = activeAssignment(idx, p.id); if (a) newAssignments.push({ ...a, id: nextAssignmentId({ ...next, assignments: [...loc.assignments, ...newAssignments] }), fixtureId: newFixtureId, shelfId: sid, positionId: pid }) }
    }
  }
  next = { ...next, shelves: [...next.shelves, ...newShelves], positions: [...next.positions, ...newPositions], assignments: [...next.assignments, ...newAssignments] }
  return { ok: true, loc: next, id: newFixtureId }
}

// ── the fixture's front-facing normal, for shelf-band / position-marker placement (spec §19) ──
// Reuses the SAME convention the store's own fixture builder already draws by (StoreMap3D.jsx's buildFixture / segments
// built via mapObjects.js's segmentToObject/floorItemToObject): a fixture's footprint spans LOCAL z=0 (its back, butted
// against whatever it's mounted to) to LOCAL z=−depth (its accessible/browsable face, where a customer or the camera
// stands to look at the shelf) — e.g. a wall segment sits with its back at the wall (z=0) and opens toward the aisle at
// z=−depth. So the front-facing normal is LOCAL (0,0,−1), rotated by the object's own `rotation` — no new metadata
// property needed, just what every map object already carries.
export function fixtureFrontFace(mapObject) {
  const b = objectBounds(mapObject)
  const rad = ((mapObject.rotation || 0) * Math.PI) / 180
  const normal = { x: -Math.sin(rad), z: -Math.cos(rad) } // local (0,0,-1) rotated into world space
  const faceCenter = { x: mapObject.position.x + normal.x * (mapObject.dimensions.depth / 2), y: b.center.y, z: mapObject.position.z + normal.z * (mapObject.dimensions.depth / 2) }
  // "along" the face, left→right as you face it: perpendicular to the normal, in the horizontal plane
  const along = { x: -normal.z, z: normal.x }
  return { normal, faceCenter, along, width: mapObject.dimensions.width, height: mapObject.dimensions.height, bounds: b }
}
