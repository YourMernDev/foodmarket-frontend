// Walk Mode collision data — pure math, no three.js. Turns the SAME `allMapObjects(map)` list every other part of the
// Operations Map already uses (search, layers, the object panel) into the flat list of axis-aligned boxes a first-person
// player cannot walk through, plus the list of objects Walk Mode can target with the crosshair. One declarative flag per
// object TYPE (`collidable` / `interactive` in mapObjectTypes.js) decides both — there is no per-object-kind movement code:
// a wall, a shelf, a freezer, a tree and an admin-added "custom" object are all handled by the same loop.
//
// Parking spaces, task markers, and small wall-mounted emergency/utility items are interactive but never collidable, so
// they never block movement — that already falls out of the type flags, nothing extra to write for it.
import { objectBounds } from './mapObjects.js'
import { isCollidableType, isInteractiveType } from './mapObjectTypes.js'
import { layerOfObject } from './mapLayers.js'

// One collider: { id, x0, x1, z0, z1 } in feet, in the same X/Z ground plane every other map coordinate uses.
// `layers` (optional) hides a layer's objects from collision the same way it hides them from view and from click-picking —
// so turning off "Equipment" while walking does not leave an invisible wall behind.
export function buildColliders(objects, layers = null) {
  const out = []
  for (const o of objects) {
    if (!isCollidableType(o.type) || o.visible === false) continue
    if (layers && !layers.includes(layerOfObject(o))) continue
    const b = objectBounds(o)
    out.push({ id: o.id, x0: b.min.x, x1: b.max.x, z0: b.min.z, z1: b.max.z })
  }
  return out
}

// Objects Walk Mode's crosshair can target: task pins are passed in separately (they are not map objects).
export function buildInteractableIds(objects) {
  const ids = new Set()
  for (const o of objects) if (isInteractiveType(o.type) && o.visible !== false) ids.add(o.id)
  return ids
}

// The building's three fixed exterior walls (left, right, back — the parking-lot-facing wall is handled by the ordinary
// wall SEGMENTS, which already appear in `objects` with real door-shaped gaps). These are not map objects — the shell
// itself isn't editable — so they are computed straight from the building size, in the exact positions StoreMap3D.jsx
// draws them at (see its `faint` side/back wall loop; keep the two in sync if that geometry ever moves).
export function exteriorWallColliders(length, depth) {
  return [
    { id: '__wall_left', x0: -0.25, x1: 0.25, z0: -depth, z1: 0 },
    { id: '__wall_right', x0: length - 0.25, x1: length + 0.25, z0: -depth, z1: 0 },
    { id: '__wall_back', x0: 0, x1: length, z0: -depth - 0.25, z1: -depth + 0.25 },
  ]
}
