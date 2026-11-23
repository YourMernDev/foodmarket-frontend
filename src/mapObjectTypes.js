// Map object types — every kind of thing that can sit on the Store Map.
//
// A map object is plain data (see mapObjects.js): { id, type, name, position, rotation, dimensions, zone, department,
// status, visible, locked, metadata }. The TYPE decides everything about it that is not data: which layer it belongs to,
// how it is drawn, its default size and its ID prefix. Adding a new kind of object = adding one entry here (and, when it
// needs a new look, one small builder in mapObjectMeshes.js) — StoreMap3D.jsx itself does not change.
//
// Units are FEET. `collidable` = Walk Mode's player cannot walk through it (see mapCollision.js). `interactive` = Walk Mode
// can target it with the crosshair and press E to select it (opens the same MapObjectPanel a click already does). Parking
// spaces, task markers and small wall-mounted emergency/utility items are interactive but NOT collidable — you can walk
// over a parking space or past a fire extinguisher, but not through a shelf, wall or freezer.
// `renderer` picks the builder in mapObjectMeshes.js:
//   stall    — a painted parking space (drawn instanced, together with all the others)
//   fixture  — a shelf / rack / cooler / freezer / register / door drawn by the store's existing fixture builder (`fixtureKind`)
//   box      — a plain box in the type's colour
//   table    — a top on four legs
//   tree, pole — exterior scenery
//   marker   — a small body with a round icon above it (emergency and utility equipment)
// There is deliberately NO camera type yet.

export const OBJECT_STATUSES = ['active', 'inactive', 'maintenance', 'planned']
export const OBJECT_STATUS_LABELS = { active: 'Active', inactive: 'Inactive', maintenance: 'Maintenance', planned: 'Planned' }

export const PARKING_TYPES = ['regular', 'accessible', 'employee', 'vendor', 'reserved', 'other']
export const PARKING_TYPE_LABELS = { regular: 'Regular', accessible: 'Accessible', employee: 'Employee', vendor: 'Vendor', reserved: 'Reserved', other: 'Other' }
export const PARKING_TYPE_COLORS = { accessible: '#3b6ea8', employee: '#16a34a', vendor: '#d97706', reserved: '#7c3aed', other: '#64748b' } // regular spaces are not tinted

export const OBJECT_TYPES = {
  parking_space:     { label: 'Parking Space',     layer: 'parking',   prefix: 'P',        digits: 3, renderer: 'stall',   dims: { width: 9, height: 0.1, depth: 20 }, elevation: 0,   color: '#94a3b8', collidable: false, interactive: true },
  wall:              { label: 'Wall',              layer: 'building',  prefix: 'WALL',     digits: 3, renderer: 'box',     dims: { width: 10, height: 12, depth: 0.7 }, elevation: 0,   color: '#d6d3d1', collidable: true, interactive: false },
  shelf:             { label: 'Shelf',             layer: 'shelves',   prefix: 'SHELF',    digits: 3, renderer: 'fixture', fixtureKind: 'shelf',   dims: { width: 8, height: 6, depth: 2 },      elevation: 0, color: '#b45309', collidable: true, interactive: true },
  rack:              { label: 'Rack',              layer: 'shelves',   prefix: 'RACK',     digits: 3, renderer: 'fixture', fixtureKind: 'rack',    dims: { width: 4, height: 5, depth: 2.6 },    elevation: 0, color: '#d97706', collidable: true, interactive: true },
  cooler:            { label: 'Cooler',            layer: 'equipment', prefix: 'COOLER',   digits: 3, renderer: 'fixture', fixtureKind: 'cooler',  dims: { width: 12, height: 6.8, depth: 3.2 }, elevation: 0, color: '#0ea5e9', collidable: true, interactive: true },
  freezer:           { label: 'Freezer',           layer: 'equipment', prefix: 'FREEZER',  digits: 3, renderer: 'fixture', fixtureKind: 'freezer', dims: { width: 9, height: 6.6, depth: 3.5 },  elevation: 0, color: '#38bdf8', collidable: true, interactive: true },
  register:          { label: 'Register',          layer: 'equipment', prefix: 'REGISTER', digits: 3, renderer: 'fixture', fixtureKind: 'register', dims: { width: 6, height: 3.4, depth: 4 },    elevation: 0, color: '#94a3b8', collidable: true, interactive: true },
  door:              { label: 'Door',              layer: 'building',  prefix: 'DOOR',     digits: 3, renderer: 'fixture', fixtureKind: 'door',    dims: { width: 7.5, height: 8, depth: 0.6 }, elevation: 0, color: '#16a34a', collidable: false, interactive: false },
  table:             { label: 'Table',             layer: 'equipment', prefix: 'TABLE',    digits: 3, renderer: 'table',   dims: { width: 6, height: 2.6, depth: 3 },    elevation: 0,   color: '#a16207', collidable: true, interactive: true },
  equipment:         { label: 'Equipment',         layer: 'equipment', prefix: 'EQUIP',    digits: 3, renderer: 'box',     dims: { width: 4, height: 4, depth: 3 },      elevation: 0,   color: '#64748b', collidable: true, interactive: true },
  tree:              { label: 'Tree',              layer: 'parking',   prefix: 'TREE',     digits: 3, renderer: 'tree',    dims: { width: 5, height: 10, depth: 5 },     elevation: 0,   color: '#2f6b32', collidable: true, interactive: true },
  light_pole:        { label: 'Light Pole',        layer: 'utilities', prefix: 'LIGHT',    digits: 3, renderer: 'pole',    dims: { width: 1, height: 25, depth: 1 },     elevation: 0,   color: '#64748b', collidable: true, interactive: false },
  dumpster:          { label: 'Dumpster',          layer: 'parking',   prefix: 'DUMPSTER', digits: 3, renderer: 'box',     dims: { width: 8, height: 5, depth: 6 },      elevation: 0,   color: '#166534', collidable: true, interactive: true },
  fire_extinguisher: { label: 'Fire Extinguisher', layer: 'emergency', prefix: 'FIREEXT',  digits: 3, renderer: 'marker',  icon: 'extinguisher', dims: { width: 0.8, height: 1.5, depth: 0.8 }, elevation: 3.5, color: '#dc2626', collidable: false, interactive: true },
  electrical_panel:  { label: 'Electrical Panel',  layer: 'utilities', prefix: 'PANEL',    digits: 3, renderer: 'marker',  icon: 'bolt',         dims: { width: 2, height: 3, depth: 0.6 },     elevation: 3,   color: '#eab308', collidable: true, interactive: true },
  first_aid:         { label: 'First Aid',         layer: 'emergency', prefix: 'FIRSTAID', digits: 3, renderer: 'marker',  icon: 'cross',        dims: { width: 1.2, height: 1.2, depth: 0.5 }, elevation: 4.5, color: '#16a34a', collidable: false, interactive: true },
  emergency_exit:    { label: 'Emergency Exit',    layer: 'emergency', prefix: 'EXIT',     digits: 3, renderer: 'marker',  icon: 'exit',         dims: { width: 3, height: 1, depth: 0.3 },     elevation: 8.5, color: '#15803d', collidable: false, interactive: true },
  custom:            { label: 'Custom Object',     layer: 'equipment', prefix: 'CUSTOM',   digits: 3, renderer: 'box',     dims: { width: 4, height: 3, depth: 3 },      elevation: 0,   color: '#a78bfa', collidable: true, interactive: true },
}
export const OBJECT_TYPE_KEYS = Object.keys(OBJECT_TYPES)

// What "Add Object" offers, in this order.
export const ADDABLE_TYPES = ['wall', 'shelf', 'rack', 'cooler', 'freezer', 'register', 'door', 'table', 'parking_space', 'tree', 'light_pole', 'dumpster', 'fire_extinguisher', 'electrical_panel', 'first_aid', 'emergency_exit', 'custom']

export const typeLabel = type => (OBJECT_TYPES[type] || OBJECT_TYPES.custom).label
export const isCollidableType = type => (OBJECT_TYPES[type] || OBJECT_TYPES.custom).collidable !== false
export const isInteractiveType = type => (OBJECT_TYPES[type] || OBJECT_TYPES.custom).interactive !== false
