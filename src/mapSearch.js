// Universal map search. One box, many sources.
//
// A SOURCE (provider) is { id, label, search(query, ctx) → results }. A result is
//   { id, kind, title, subtitle, objectId?, selectId?, position?, layer?, score }
// — `selectId` (falling back to `objectId`) is what gets passed to onSelect; when it's a real map object id the camera
// also focuses it. `objectId` alone focuses/selects a map object, `position` ({x,y,z} feet) focuses a spot (a task…).
// Today there are two sources: the map's own objects, and the department/fixture/shelf/product location hierarchy
// (storeLocations.js + demoProducts.js). A later real inventory/Markt POS product search plugs in the exact same way —
// `searchSources.push({ id: 'products', label: 'Products', search: (q, ctx) => [...] })` — MapSearch and the camera focus
// do not change.
import { searchMapObjects } from './mapObjects.js'
import { indexLocations, productLocations, friendlyLocation, departmentSelectId, productSelectId } from './storeLocations.js'
import { searchDemoProducts } from './demoProducts.js'
import { typeLabel } from './mapObjectTypes.js'
import { layerOfObject } from './mapLayers.js'

export const objectSearchSource = {
  id: 'objects',
  label: 'Map objects',
  search: (query, ctx) => searchMapObjects(ctx.objects, query, 12),
}

// ctx additionally needs: locations (the sanitized {departments,fixtures,shelves,positions,assignments}).
export const locationSearchSource = {
  id: 'locations',
  label: 'Departments, fixtures & products',
  search: (query, ctx) => {
    if (!ctx.locations) return []
    const idx = indexLocations(ctx.locations)
    const q = String(query || '').toLowerCase().trim()
    if (!q) return []
    const out = []

    for (const d of ctx.locations.departments) {
      const name = d.name.toLowerCase(), code = d.code.toLowerCase()
      if (!name.includes(q) && !code.includes(q)) continue
      const score = name === q ? 90 : name.startsWith(q) ? 65 : 35
      out.push({ id: `dept:${d.id}`, kind: 'department', selectId: departmentSelectId(d.id), title: d.name, subtitle: `Department · ${idx.fixturesByDept.get(d.id)?.length || 0} fixtures`, score })
    }

    for (const f of ctx.locations.fixtures) {
      const name = f.name.toLowerCase()
      if (!name.includes(q)) continue
      const dept = idx.departmentsById.get(f.departmentId)
      const obj = f.mapObjectId ? ctx.objectsById && ctx.objectsById.get(f.mapObjectId) : null
      out.push({ id: `fix:${f.id}`, kind: 'fixture', objectId: obj ? f.mapObjectId : undefined, selectId: obj ? f.mapObjectId : `dept:${f.departmentId || ''}`, title: f.name, subtitle: [dept && dept.name, obj ? typeLabel(obj.type) : 'Not placed on the map'].filter(Boolean).join(' · '), layer: obj ? layerOfObject(obj) : undefined, score: name === q ? 85 : name.startsWith(q) ? 55 : 30 })
    }

    for (const s of ctx.locations.shelves) {
      const name = s.name.toLowerCase()
      if (!name.includes(q)) continue
      const fixture = idx.fixturesById.get(s.fixtureId)
      const obj = fixture && fixture.mapObjectId ? ctx.objectsById && ctx.objectsById.get(fixture.mapObjectId) : null
      out.push({ id: `shelf:${s.id}`, kind: 'shelf', objectId: obj ? fixture.mapObjectId : undefined, selectId: obj ? fixture.mapObjectId : undefined, shelfId: s.id, title: `${s.name} — ${fixture ? fixture.name : 'Unlinked fixture'}`, subtitle: 'Shelf', layer: obj ? layerOfObject(obj) : undefined, score: name.startsWith(q) ? 50 : 25 })
    }

    const demo = searchDemoProducts(query, { limit: 8 })
    for (const p of demo) {
      const locs = productLocations(idx, p.id)
      const first = locs[0]
      const obj = first && first.fixture && first.fixture.mapObjectId ? ctx.objectsById && ctx.objectsById.get(first.fixture.mapObjectId) : null
      out.push({
        id: `prod:${p.id}`, kind: 'product', selectId: productSelectId(p.id), objectId: obj ? first.fixture.mapObjectId : undefined,
        shelfId: first && first.shelf && first.shelf.id, positionId: first && first.position && first.position.id,
        title: p.name, subtitle: locs.length ? friendlyLocation(first) + (locs.length > 1 ? ` +${locs.length - 1} more` : '') : 'Location: Not Assigned',
        layer: obj ? layerOfObject(obj) : undefined, score: p.score,
      })
    }

    return out
  },
}

export const defaultSearchSources = [objectSearchSource, locationSearchSource]

// Runs every source and merges the answers, best first (each source may also be async).
export async function runMapSearch(sources, query, ctx, limit = 10) {
  const q = String(query || '').trim()
  if (!q) return []
  const lists = await Promise.all(sources.map(async s => { try { return (await s.search(q, ctx)) || [] } catch { return [] } }))
  return lists.flat().sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, limit)
}
