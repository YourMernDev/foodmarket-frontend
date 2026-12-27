// Map objects — the universal data model of the Store Map.
//
//   object = {
//     id,                 // permanent, unique: "P027", "FREEZER-003", "flr_dairy…"
//     type,               // one of OBJECT_TYPES (mapObjectTypes.js)
//     name, zone, department, status,
//     position:   { x, y, z },              // FEET, world coordinates of the object's footprint CENTRE. x = along the parking-lot wall
//                                           //   from the store's left corner; z = out from the wall (+ toward the parking lot,
//                                           //   − inside the store); y = height of its base above the floor.
//     rotation,           // degrees about the vertical axis (0 = its width runs along x)
//     dimensions: { width, height, depth },
//     visible, locked,
//     metadata,           // small flat bag of extras — spaceNumber / parkingType for parking, category for custom, …
//   }
//
// Where objects come from (all of them appear in ONE list, allMapObjects(map), used by rendering, layers, search and panels):
//   • parking spaces P001…P069 — generated from the traced parking layout (PARKING in storeMap.js), plus any the user adds;
//   • objects the user adds in Edit Map (any type);
//   • the store's existing wall sections (map.segments) and floor fixtures (map.floor) — exposed through adapters below,
//     so they can be selected, searched, layered and (fixtures) edited the same way. Their own data stays where it is.
//
// SAVING. The map document keeps only what differs from the generated defaults:
//   map.objects         — objects that were added or changed (a parking space that was moved is stored here)
//   map.removedObjects  — ids of generated objects that were deleted (an id is never reused)
// so the saved JSON stays small however many parking spaces there are.

import { PARKING, PARKING_ZONE_LABELS, parkingSpaces, floorExtent, layoutWall, FIXTURE_KINDS, MAP_LIMITS, defaultStoreMap, sanitizeStoreMap, sanitizeFloorItems, newFloorItemId } from './storeMap.js'
import { cleanCustomText } from './voucherLayout.js'
import { OBJECT_TYPES, OBJECT_TYPE_KEYS, OBJECT_STATUSES, PARKING_TYPES, typeLabel } from './mapObjectTypes.js'
import { layerOfObject, layerLabel } from './mapLayers.js'

const r1 = n => Math.round(n * 10) / 10
const r2 = n => Math.round(n * 100) / 100
const clampNum = (v, lo, hi, fb) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb }
const clean = (v, max) => cleanCustomText(v == null ? '' : String(v), max).split('\n').join(' ').trim()
const normDeg = v => { const n = Number(v); return Number.isFinite(n) ? r1(((n % 360) + 360) % 360) : 0 }
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/

// ── validation ──────────────────────────────────────────────────────────────
export function sanitizeMetadata(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  let n = 0
  for (const [k, v] of Object.entries(raw)) {
    if (n >= 20 || !/^[A-Za-z0-9_]{1,30}$/.test(k)) continue
    if (typeof v === 'string') { const t = clean(v, 100); if (t) { out[k] = t; n++ } }
    else if (typeof v === 'number' && Number.isFinite(v)) { out[k] = r2(v); n++ }
    else if (typeof v === 'boolean') { out[k] = v; n++ }
  }
  return out
}

// One object from anything (saved JSON, a patch, junk). Returns null when it can't be an object (no id / unknown type).
// Unknown types — including "camera", which does not exist yet — are dropped.
export function sanitizeMapObject(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (!OBJECT_TYPE_KEYS.includes(raw.type)) return null
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) return null
  const def = OBJECT_TYPES[raw.type]
  const pos = raw.position && typeof raw.position === 'object' ? raw.position : {}
  const dim = raw.dimensions && typeof raw.dimensions === 'object' ? raw.dimensions : {}
  return {
    id: raw.id,
    type: raw.type,
    name: clean(raw.name, MAP_LIMITS.nameChars) || raw.id,
    position: { x: r2(clampNum(pos.x, -400, 800, 0)), y: r2(clampNum(pos.y, 0, 80, def.elevation || 0)), z: r2(clampNum(pos.z, -400, 800, 0)) },
    rotation: normDeg(raw.rotation),
    dimensions: { width: r2(clampNum(dim.width, 0.1, 300, def.dims.width)), height: r2(clampNum(dim.height, 0.05, 80, def.dims.height)), depth: r2(clampNum(dim.depth, 0.1, 300, def.dims.depth)) },
    zone: clean(raw.zone, 40),
    department: clean(raw.department, 40),
    status: OBJECT_STATUSES.includes(raw.status) ? raw.status : 'active',
    visible: raw.visible !== false,
    locked: raw.locked === true,
    metadata: sanitizeMetadata(raw.metadata),
  }
}
export function sanitizeObjectList(rawList) {
  if (!Array.isArray(rawList)) return []
  const out = [], seen = new Set()
  for (const r of rawList) {
    if (out.length >= MAP_LIMITS.objects) break
    const o = sanitizeMapObject(r)
    if (!o || seen.has(o.id)) continue
    seen.add(o.id); out.push(o)
  }
  return out
}
export function sanitizeIdList(rawList) {
  if (!Array.isArray(rawList)) return []
  const out = []
  for (const id of rawList) if (typeof id === 'string' && ID_RE.test(id) && !out.includes(id) && out.length < MAP_LIMITS.removedObjects) out.push(id)
  return out
}

// The whole saved map: the store layout (walls, fixtures, building) + the object layer.
export function sanitizeMapDocument(raw) {
  const base = sanitizeStoreMap(raw)
  return { ...base, objects: sanitizeObjectList(raw && raw.objects), removedObjects: sanitizeIdList(raw && raw.removedObjects) }
}
export const defaultMapDocument = () => ({ ...defaultStoreMap(), objects: [], removedObjects: [] })

// ── parking spaces P001…P069 ────────────────────────────────────────────────
// Generated from the traced layout, in this order: Front, Middle North, Middle South, Back, Side — left to right within a row.
let parkingCache = null
export function defaultParkingObjects() {
  if (parkingCache) return parkingCache
  const perZone = {}
  parkingCache = parkingSpaces().map((s, i) => {
    const row = PARKING.rows.find(r => r.id === s.row)
    const zone = row.zone
    const n = (perZone[zone] = (perZone[zone] || 0) + 1)
    const alongX = row.dir === 'x' // stalls side by side along x, each running out along z — otherwise the other way round (rotated 90°)
    const id = `P${String(i + 1).padStart(3, '0')}`
    return sanitizeMapObject({
      id, type: 'parking_space', name: id,
      position: { x: (s.x0 + s.x1) / 2, y: 0, z: (s.z0 + s.z1) / 2 },
      rotation: alongX ? 0 : 90,
      dimensions: { width: alongX ? s.x1 - s.x0 : s.z1 - s.z0, height: 0.1, depth: alongX ? s.z1 - s.z0 : s.x1 - s.x0 },
      zone, department: '', status: 'active', visible: true, locked: false,
      metadata: { spaceNumber: n, parkingType: s.accessible ? 'accessible' : 'regular', ...(row.backLine ? { backLine: true } : {}) },
    })
  })
  return parkingCache
}
const defaultById = () => new Map(defaultParkingObjects().map(o => [o.id, o]))

// ── the unified list ────────────────────────────────────────────────────────
// Stored objects = the generated defaults, minus deleted ones, with saved changes laid over them, plus everything added.
export function resolveMapObjects(map) {
  const removed = new Set((map && map.removedObjects) || [])
  const over = new Map(((map && map.objects) || []).map(o => [o.id, o]))
  const out = []
  for (const d of defaultParkingObjects()) {
    if (removed.has(d.id)) { over.delete(d.id); continue }
    out.push(over.get(d.id) || d); over.delete(d.id)
  }
  for (const o of over.values()) if (!removed.has(o.id)) out.push(o)
  return out
}

const KIND_TYPE = { freezer: 'freezer', cooler: 'cooler', shelf: 'shelf', gondola: 'shelf', doubleshelf: 'shelf', bunker: 'freezer', counter: 'equipment', walkin: 'freezer', box: 'equipment', placeholder: 'equipment', dining: 'table', openshelf: 'shelf', icecream: 'freezer', servicecase: 'equipment', register: 'register' }
const SEGMENT_TYPE = { shelf: 'shelf', cooler: 'cooler', floor: 'equipment', rack: 'rack', door: 'door' }

export function departmentHint(name) {
  const n = String(name || '').toLowerCase()
  if (/dairy|milk|cheese|yogurt/.test(n)) return 'Dairy'
  if (/produce|fruit|vegetable/.test(n)) return 'Produce'
  if (/meat|fish|butcher/.test(n)) return 'Meat'
  if (/freez|frozen/.test(n)) return 'Frozen'
  if (/deli/.test(n)) return 'Deli'
  if (/bread|bak|cookie/.test(n)) return 'Bakery'
  if (/register|checkout|promo/.test(n)) return 'Checkout'
  if (/drink|water|beverage/.test(n)) return 'Beverages'
  if (/rice|flour|semolina|pots|pans|grocery|gondola|misc|shelf/.test(n)) return 'Grocery'
  return ''
}

// A floor fixture as a map object. Its position is its footprint centre; orient ↔ rotation (along = 0°, on the left wall = 90°).
export function floorItemToObject(f) {
  const { ex, ey } = floorExtent(f)
  const p = f.props || {}
  return {
    id: f.id, type: p.type || KIND_TYPE[f.kind] || 'equipment', name: f.name,
    position: { x: r2(f.x + ex / 2), y: 0, z: r2(-(f.y + ey / 2)) },
    rotation: f.orient === 'along' ? 0 : f.orient === 'across-left' ? 90 : 270,
    dimensions: { width: f.length, height: f.height, depth: f.depth },
    zone: p.zone || '', department: p.department || departmentHint(f.name), status: p.status || 'active',
    visible: p.visible !== false, locked: p.locked === true,
    metadata: { source: 'floor', kind: f.kind, doors: f.doors, confirmed: f.confirmed, ...(f.note ? { note: f.note } : {}) },
  }
}
// …and back: what an edited object does to the fixture it came from. A fixture only faces the wall (0°) or runs along a side wall
// (90° / 270°), so any rotation snaps to the nearest of those.
export function applyObjectToFloorItem(f, o, building) {
  const r = ((Math.round(o.rotation) % 360) + 360) % 360
  const orient = r >= 45 && r < 135 ? 'across-left' : r >= 225 && r < 315 ? 'across-right' : 'along'
  const next = { ...f, name: o.name, orient, length: o.dimensions.width, depth: o.dimensions.depth, height: o.dimensions.height }
  const { ex, ey } = floorExtent(next)
  next.x = r1(o.position.x - ex / 2); next.y = r1(-o.position.z - ey / 2)
  const props = {}
  if (o.type !== (KIND_TYPE[f.kind] || 'equipment')) props.type = o.type
  if (o.department) props.department = o.department
  if (o.zone) props.zone = o.zone
  if (o.status && o.status !== 'active') props.status = o.status
  if (o.visible === false) props.visible = false
  if (o.locked) props.locked = true
  if (Object.keys(props).length) next.props = props; else delete next.props
  const fixed = sanitizeFloorItems([next], building)[0]
  return fixed ? { ...fixed, id: f.id } : f
}

// A section of the parking-lot wall as a (locked) object: its length and order are edited in the wall list, not by dragging.
export function segmentToObject(item) {
  const k = FIXTURE_KINDS[item.kind] || FIXTURE_KINDS.shelf
  const d = item.depth ?? k.depth
  return {
    id: item.id, type: SEGMENT_TYPE[item.kind] || 'equipment', name: item.name,
    position: { x: r2((item.x0 + item.x1) / 2), y: 0, z: r2(-d / 2) },
    rotation: 0, dimensions: { width: item.length, height: k.height, depth: d },
    zone: 'Parking-lot wall', department: departmentHint(item.name), status: 'active', visible: true, locked: true,
    metadata: { source: 'wall', kind: item.kind, confirmed: item.confirmed, ...(item.door ? { door: item.door } : {}), ...(item.note ? { note: item.note } : {}) },
  }
}

export function allMapObjects(map) {
  const wall = layoutWall(map).items.filter(i => i.kind !== 'gap').map(segmentToObject)
  const floor = (map.floor || []).map(floorItemToObject)
  return [...wall, ...floor, ...resolveMapObjects(map)]
}
export const objectSource = o => (o && o.metadata && o.metadata.source) || 'object' // 'wall' | 'floor' | 'object'

// ── geometry helpers (data only) ────────────────────────────────────────────
// Axis-aligned box around an object's rotated footprint: { min, max, center, size } in feet.
export function objectBounds(o) {
  const { x, y, z } = o.position, { width: w, height: h, depth: d } = o.dimensions
  const a = ((o.rotation || 0) * Math.PI) / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a))
  const ex = w * c + d * s, ez = w * s + d * c
  return { min: { x: x - ex / 2, y, z: z - ez / 2 }, max: { x: x + ex / 2, y: y + h, z: z + ez / 2 }, center: { x, y: y + h / 2, z }, size: { x: ex, y: h, z: ez } }
}

// ── ids ─────────────────────────────────────────────────────────────────────
// Every id ever used in this map (live objects, wall sections, fixtures and DELETED generated objects — ids are never reused).
export function usedIds(map) {
  const ids = new Set([...allMapObjects(map).map(o => o.id), ...((map && map.removedObjects) || [])])
  return ids
}
export function nextObjectId(type, used) {
  const def = OBJECT_TYPES[type] || OBJECT_TYPES.custom
  const sep = def.prefix === 'P' ? '' : '-'
  const re = new RegExp(`^${def.prefix}${sep}(\\d+)$`)
  let max = 0
  for (const id of used) { const m = re.exec(id); if (m) max = Math.max(max, Number(m[1])) }
  let n = max + 1, id
  do { id = `${def.prefix}${sep}${String(n).padStart(def.digits, '0')}`; n++ } while (used.has(id))
  return id
}
const idNumber = id => { const m = /(\d+)$/.exec(id); return m ? Number(m[1]) : 0 }
const nextSpaceNumber = (objects, zone) => objects.filter(o => o.type === 'parking_space' && o.zone === zone).reduce((m, o) => Math.max(m, Number(o.metadata.spaceNumber) || 0), 0) + 1

// ── creating / changing / removing ──────────────────────────────────────────
export function createMapObject(type, at, map) {
  const def = OBJECT_TYPES[type] || OBJECT_TYPES.custom
  const used = usedIds(map)
  const id = nextObjectId(type, used)
  const isStall = type === 'parking_space'
  const zone = isStall ? 'OTHER' : ''
  return sanitizeMapObject({
    id, type,
    name: isStall ? id : `${def.label} ${idNumber(id)}`,
    position: { x: at.x, y: def.elevation || 0, z: at.z },
    rotation: 0, dimensions: { ...def.dims }, zone, department: '', status: 'active', visible: true, locked: false,
    metadata: isStall ? { spaceNumber: nextSpaceNumber(resolveMapObjects(map), zone), parkingType: 'regular' } : type === 'custom' ? { category: 'equipment' } : {},
  })
}

const mergeObject = (cur, patch) => ({
  ...cur, ...patch,
  position: { ...cur.position, ...(patch.position || {}) },
  dimensions: { ...cur.dimensions, ...(patch.dimensions || {}) },
  metadata: { ...cur.metadata, ...(patch.metadata || {}) },
})

// Keep the saved delta small: an object that equals its generated default is not stored.
export function upsertObject(map, obj) {
  const def = defaultById().get(obj.id)
  const rest = (map.objects || []).filter(o => o.id !== obj.id)
  const same = def && JSON.stringify(def) === JSON.stringify(obj)
  return { ...map, objects: same ? rest : [...rest, obj] }
}

// All edits go through these three, and all of them refuse to touch a locked object (only lock / unlock itself is allowed).
// Each returns { ok, map, error?, id? }.
export function patchMapObject(map, id, patch) {
  const cur = allMapObjects(map).find(o => o.id === id)
  if (!cur) return { ok: false, map, error: 'not-found' }
  const src = objectSource(cur)
  if (src === 'wall') return { ok: false, map, error: 'wall' }
  if (cur.locked && Object.keys(patch).some(k => k !== 'locked')) return { ok: false, map, error: 'locked' }
  const next = mergeObject(cur, patch)
  if (src === 'floor') return { ok: true, map: { ...map, floor: (map.floor || []).map(f => (f.id === id ? applyObjectToFloorItem(f, next, map.building) : f)) } }
  const clean1 = sanitizeMapObject(next)
  return clean1 ? { ok: true, map: upsertObject(map, clean1) } : { ok: false, map, error: 'invalid' }
}

export function deleteMapObject(map, id) {
  const cur = allMapObjects(map).find(o => o.id === id)
  if (!cur) return { ok: false, map, error: 'not-found' }
  const src = objectSource(cur)
  if (src === 'wall') return { ok: false, map, error: 'wall' }
  if (cur.locked) return { ok: false, map, error: 'locked' }
  if (src === 'floor') return { ok: true, map: { ...map, floor: (map.floor || []).filter(f => f.id !== id) } }
  const isDefault = defaultById().has(id)
  return { ok: true, map: { ...map, objects: (map.objects || []).filter(o => o.id !== id), removedObjects: isDefault && !(map.removedObjects || []).includes(id) ? [...(map.removedObjects || []), id] : (map.removedObjects || []) } }
}

// A copy with a new unique id, the same type / size / metadata, nudged 2 ft so it is visible; the copy is never locked.
export function duplicateMapObject(map, id) {
  const cur = allMapObjects(map).find(o => o.id === id)
  if (!cur) return { ok: false, map, error: 'not-found' }
  const src = objectSource(cur)
  if (src === 'wall') return { ok: false, map, error: 'wall' }
  if (src === 'floor') {
    if ((map.floor || []).length >= MAP_LIMITS.floorItems) return { ok: false, map, error: 'limit' }
    const f = (map.floor || []).find(x => x.id === id)
    const { props, ...rest } = f
    const copy = { ...rest, id: newFloorItemId(), name: `${f.name} copy`, x: f.x + 2, y: f.y + 2 }
    if (props) { const { locked, ...p } = props; if (Object.keys(p).length) copy.props = p } // the copy is never locked
    const fixed = sanitizeFloorItems([copy], map.building)[0] || copy
    return { ok: true, map: { ...map, floor: [...(map.floor || []), { ...fixed, id: copy.id }] }, id: copy.id }
  }
  if (resolveMapObjects(map).length >= MAP_LIMITS.objects) return { ok: false, map, error: 'limit' }
  const newId = nextObjectId(cur.type, usedIds(map))
  const def = OBJECT_TYPES[cur.type] || OBJECT_TYPES.custom
  const autoName = cur.name === cur.id ? newId : cur.name === `${def.label} ${idNumber(cur.id)}` ? `${def.label} ${idNumber(newId)}` : `${cur.name} copy`
  const metadata = { ...cur.metadata }
  if (cur.type === 'parking_space') metadata.spaceNumber = nextSpaceNumber(resolveMapObjects(map), cur.zone)
  const dup = sanitizeMapObject({ ...cur, id: newId, name: autoName, position: { ...cur.position, x: cur.position.x + 2, z: cur.position.z + 2 }, locked: false, metadata })
  return { ok: true, map: upsertObject(map, dup), id: newId }
}

// ── search ──────────────────────────────────────────────────────────────────
const norm = s => String(s || '').toLowerCase()
export const zoneLabel = o => (o.type === 'parking_space' ? PARKING_ZONE_LABELS[o.zone] || o.zone : o.zone) || ''
export const objectDepartment = o => o.department || departmentHint(o.name)

// Matches object id, name, type, zone and department. Every word typed must match somewhere; better matches come first.
// Returns generic results ({ id, kind:'object', objectId, title, subtitle, score }) — mapSearch.js merges them with other sources.
export function searchMapObjects(objects, query, limit = 12) {
  const words = norm(query).split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const out = []
  for (const o of objects) {
    const id = norm(o.id), idLoose = id.replace(/(\D)0+(\d)/g, '$1$2') // P027 also answers "p27", FREEZER-003 answers "freezer 3"
    const fields = [id, idLoose, norm(o.name), norm(o.type), norm(typeLabel(o.type)), norm(zoneLabel(o)), norm(o.zone), norm(objectDepartment(o))]
    if (!words.every(w => fields.some(f => f.includes(w)))) continue
    const q = words.join(' ')
    let score = 10
    if (id === q || idLoose === q) score = 100
    else if (id.startsWith(q) || idLoose.startsWith(q)) score = 80
    else if (norm(o.name) === q) score = 70
    else if (norm(o.name).startsWith(q)) score = 60
    else if (norm(o.name).includes(q)) score = 40
    else if (words.every(w => norm(o.name).includes(w) || id.includes(w))) score = 30
    out.push({ id: o.id, kind: 'object', objectId: o.id, title: o.name, subtitle: [o.id !== o.name ? o.id : '', typeLabel(o.type), zoneLabel(o) || objectDepartment(o)].filter(Boolean).join(' · '), layer: layerOfObject(o), score })
  }
  out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id, undefined, { numeric: true }))
  return out.slice(0, limit)
}

// ── summaries ───────────────────────────────────────────────────────────────
export function parkingSummary(objects) {
  const spaces = objects.filter(o => o.type === 'parking_space')
  const codes = ['FRONT', 'MIDDLE_NORTH', 'MIDDLE_SOUTH', 'BACK', 'SIDE']
  for (const s of spaces) if (!codes.includes(s.zone)) codes.push(s.zone || 'OTHER')
  const zones = codes.map(code => ({ code, label: PARKING_ZONE_LABELS[code] || code, count: spaces.filter(s => (s.zone || 'OTHER') === code).length })).filter(z => z.count > 0 || ['FRONT', 'MIDDLE_NORTH', 'MIDDLE_SOUTH', 'BACK', 'SIDE'].includes(z.code))
  const byType = {}
  for (const t of PARKING_TYPES) byType[t] = spaces.filter(s => (s.metadata.parkingType || 'regular') === t).length
  return { total: spaces.length, zones, accessible: byType.accessible, byType }
}
export function mapSummary(objects) {
  const byLayer = {}
  for (const o of objects) { const l = layerOfObject(o); byLayer[l] = (byLayer[l] || 0) + 1 }
  return { total: objects.length, byLayer, parking: objects.filter(o => o.type === 'parking_space').length }
}
export { layerLabel }
