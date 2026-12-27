// Store Map — the data model behind the 3D store view (Floor Operations → Store Map).
//
// Everything is measured in FEET. The first version maps ONE wall — the long wall that faces the
// parking lot — as an ordered row of segments (shelving, coolers, floor displays, doors…). More walls,
// aisles and product locations are added on top of this later, so the model keeps real dimensions
// (length, depth, height) for every fixture instead of only a list of names.
//
//   map = {
//     building: { length, depth, wallHeight },          // the building's outline in feet
//     fromRight: false,                                  // false = sections are counted from the LEFT corner as seen from the parking lot (true = from the right)
//     segments: [{ id, name, kind, length, depth (optional: how far it sticks out; the kind's usual depth when null), movable, door?, confirmed, note }]
//   }
//
// Segments follow each other along the wall; whatever length is left over is "unassigned" wall.
// A segment is `confirmed` once someone has measured it (until then its length is only an estimate).

import { cleanCustomText } from './voucherLayout.js'
import { OBJECT_TYPE_KEYS, OBJECT_STATUSES } from './mapObjectTypes.js'
import { SEATING_PLAN } from './diningParts.js'

export const MAP_LIMITS = { floorItems: 60, lengthMin: 20, lengthMax: 400, depthMin: 15, depthMax: 300, heightMin: 8, heightMax: 40, segments: 40, segLenMin: 0.5, segLenMax: 200, nameChars: 60, noteChars: 200, objects: 2000, removedObjects: 400 }

// What each kind of fixture looks like in 3D (depth away from the wall and height, in feet).
export const FIXTURE_KINDS = {
  shelf:  { label: 'Wall shelving',  depth: 2,   height: 6.5, color: '#b45309' },
  cooler: { label: 'Cooler / dairy', depth: 3.2, height: 6.8, color: '#0ea5e9' },
  floor:  { label: 'Floor display',  depth: 4.5, height: 3.6, color: '#2563eb' },
  rack:   { label: 'Movable rack',   depth: 2.6, height: 5,   color: '#d97706' },
  scoopbin: { label: 'Bulk gravity-bin rack', depth: 2.8, height: 6, color: '#15803d' }, // tiered scoop bins, angled fronts — rice, flour, semolina
  door:   { label: 'Door',           depth: 0.6, height: 8,   color: '#16a34a' },
  gap:    { label: 'Empty wall',     depth: 0,   height: 0,   color: '#9ca3af' },
}
export const FIXTURE_KIND_KEYS = Object.keys(FIXTURE_KINDS)

// Fixtures that STAND ON THE FLOOR (not against the parking-lot wall): freezer rows, counters, the walk-in…
// x = feet from the LEFT side wall (as seen from the parking lot), y = feet IN from the parking-lot wall to the
// fixture's near edge, length runs along x, depth runs away from the parking-lot wall.
export const FLOOR_KINDS = {
  freezer:     { label: 'Freezer (glass doors)', depth: 3.5, height: 6.6, color: '#38bdf8' },
  cooler:      { label: 'Cooler',               depth: 3.5, height: 6.6, color: '#0ea5e9' },
  shelf:       { label: 'Shelving unit',        depth: 2.5, height: 6,   color: '#b45309' },
  gondola:     { label: 'Gondola shelving (both sides)', depth: 4, height: 5.5, color: '#b45309' }, // free-standing, stocked from both long faces — not backed against anything; GONDOLA below has its section/shoulder sizes
  doubleshelf: { label: 'Double shelving (back to back)', depth: 4, height: 5.5, color: '#b45309' }, // two shelving units back to back, stocked from both sides
  bunker:      { label: 'Meat bunker (open-top island)', depth: 4, height: 3.6, color: '#0f172a' }, // dark open-top island, glass guards, centre divider, compartment end section — caseParts.js
  counter:     { label: 'Counter (deli)',       depth: 3.5, height: 3.6, color: '#94a3b8' },
  walkin:      { label: 'Walk-in freezer',      depth: 12,  height: 9,   color: '#7dd3fc' },
  box:         { label: 'Other fixture',        depth: 3,   height: 4,   color: '#a78bfa' },
  placeholder: { label: 'Placeholder (needs photos)', depth: 3, height: 3, color: '#9ca3af' },
  dining:      { label: 'Dining area (room with tables)', depth: 12, height: 9, color: '#a16207' }, // walls on 3 sides, open front — diningParts.js
  openshelf:   { label: 'Open metal shelving (no back)', depth: 1.5, height: 5.5, color: '#475569' },
  register:    { label: 'Register (checkout counter)', depth: 5.5, height: 3.4, color: '#64748b' }, // L counter + POS monitor — caseParts.js
  servicecase: { label: 'Service case (curved glass)', depth: 3.5, height: 4.3, color: '#94a3b8' }, // the meat counter — caseParts.js
  icecream:    { label: 'Ice-cream chest freezer (glass top)', depth: 2.3, height: 2.9, color: '#e2e8f0' }, // the kulfi freezer
}
export const FLOOR_KIND_KEYS = Object.keys(FLOOR_KINDS)
// Grocery gondola runs (owner's sketch + store photos, 2026-10-24): the fixture's length is the MAIN RUN only (ten 4 ft
// sections = 40 ft) and its depth is both faces (2 ft each side of the central backing). Each short end also has an
// outward-facing shoulder (end cap) that is 5 ft WIDE — 2.5 ft each side of the aisle centreline — drawn OUTSIDE the main
// run. How far a shoulder sticks out has NOT been measured: shoulderDrawDepth is only how thick it is drawn, not a fact.
export const GONDOLA = { section: 4, shoulderWidth: 5, shoulderDrawDepth: 1.5 }
// How a floor fixture is turned:
//   along        — runs parallel to the parking-lot wall (its open / door side faces the parking lot)
//   across-left  — runs front-to-back against the LEFT side wall (open side faces the middle of the store)
//   across-right — runs front-to-back against the RIGHT side wall (open side faces the middle of the store)
export const FLOOR_ORIENTS = ['along', 'across-left', 'across-right']
export const FLOOR_ORIENT_LABELS = { along: 'Parallel to the parking-lot wall', 'across-left': 'Front-to-back, on the LEFT side wall', 'across-right': 'Front-to-back, on the RIGHT side wall' }
export const DOOR_TYPES = ['entrance', 'exit']

// The starting layout, taken from the store owner's 2D floor plan (2026-09-21). Nothing on it has been measured yet, so
// every size and position is an estimate — the plan is fitted to the building outline (see PLAN below) and each item is
// marked "est." until someone measures it.
//   • Along the parking-lot wall (left corner → right): a gap, bread, entrance, drinks & water, exit, misc pots & pans,
//     dairy, rice & flour, then a gap, misc items and pots & pans.
//   • Front-to-back on the LEFT side wall: the misc shelf, then the produce case.
//   • Everything else on the plan (produce bunker, gondolas, registers, dairy islands, meat, walk-in, deli…) is a floor fixture.
export function defaultStoreMap() {
  return {
    building: { length: PLAN.length, depth: PLAN.depth, wallHeight: 14 },
    fromRight: false, // the first section is at the LEFT corner as seen from the parking lot
    floor: defaultFloorItems(),
    segments: defaultWall(),
  }
}

// The plan is 2000 px wide and drawn with the parking-lot wall along the TOP, so its left–right is MIRRORED compared with
// the view from the lot (the plan's right edge is the store's left side wall). To make it feasible it is stretched to the
// building: 2000 px = the building length and its wall strip (y = 37 px) down to the bottom edge = the building depth.
// The blocks' THICKNESS on the plan is not to scale (the produce shelves are drawn as thick as an aisle), so depths use
// realistic values; positions and lengths along the long side come from the plan. To rescale, change these constants.
const PLAN = { w: 2000, top: 37, bottom: 1000, length: 160, depth: 60 } // the store: 160 ft along the parking-lot wall, 60 ft deep (from the owner, 2026-09-21)
const planX = px => (PLAN.w - px) * (PLAN.length / PLAN.w) // plan px → feet from the store's left side wall (mirrored)
const planY = py => (py - PLAN.top) * (PLAN.depth / (PLAN.bottom - PLAN.top)) // plan px → feet in from the parking-lot wall
const planLen = px => Math.round(px * (PLAN.length / PLAN.w) * 10) / 10

const inch = (ft, inches = 0) => Math.round((ft + inches / 12) * 10) / 10 // feet + inches → feet, to 0.1
// The parking-lot wall, left corner → right (as seen from the lot). No empty corner: extra bread fills it. Sections marked MEASURED come from the store's own tape
// measurements (2026-09-21); the rest still use the 2D plan (`px` = its width on the plan) until they are measured.
function defaultWall() {
  const seg = (id, name, kind, px, extra = {}) => ({ id, name, kind, length: planLen(px), depth: null, movable: false, door: null, confirmed: false, note: '', ...extra })
  return [
    seg('seg_extrabread', 'Extra bread (corner)', 'rack', 0, { length: 4, depth: inch(2, 8), movable: true, note: 'Extra bread is put in the corner between the left side wall and the first bread rack, so there is no free space. Same rack, same MEASURED 32 in depth as Bread, so it sits flush at the corner the Misc shelf touches. 4 ft length comes from the plan (the racks line up with the misc shelf), not tape-measured' }),
    // Bread racks, measured: 3 x 3 ft 4 in + 1 x 2 ft 7 in = 151 in, 32 in deep
    seg('seg_bread', 'Bread', 'rack', 0, { length: inch(0, 3 * 40 + 31), depth: inch(2, 8), confirmed: true, movable: true, note: 'MEASURED: four movable black wire "Fresh Baked" racks on wheels — three at 3 ft 4 in and one at 2 ft 7 in, 32 in deep' }),
    seg('seg_entry', 'Entrance', 'door', 0, { length: inch(7, 6), confirmed: true, door: 'entrance', note: 'MEASURED: sliding door, 7 ft 6 in' }),
    seg('seg_baskets', 'Hand baskets', 'floor', 0, { length: inch(2, 4), confirmed: true, note: 'MEASURED: small wall space for the hand-carry baskets, 28 in. Its place (right after the entrance) is a guess' }),
    seg('seg_drinks', 'Drinks & Water', 'floor', 0, { length: 9, confirmed: true, note: 'MEASURED length: 9 ft. Stacked on the floor' }),
    seg('seg_exit', 'Exit', 'door', 0, { length: inch(7, 6), confirmed: true, door: 'exit', note: 'MEASURED: same size as the entrance door, 7 ft 6 in' }),
    seg('seg_pots1', 'Misc pots & pans', 'shelf', 0, { length: 9, depth: inch(2, 8), confirmed: true, note: 'MEASURED: 9 ft long, 32 in deep' }),
    seg('seg_dairy', 'Dairy', 'cooler', 0, { length: inch(20, 3), depth: inch(4, 2), confirmed: true, note: 'MEASURED: 20 ft 3 in long and 50 in deep (4.2 ft)' }),
    seg('seg_rice', 'Rice & Flour', 'scoopbin', 0, { length: inch(21, 9), depth: inch(2, 8), confirmed: true, note: 'MEASURED: 21 ft 9 in, 32 in from the wall (first of the two sections). Tiered gravity scoop-bin rack, like the store’s real HiBright-style unit' }),
    seg('seg_semolina', 'Semolina', 'scoopbin', 0, { length: inch(12, 6), depth: inch(2, 8), confirmed: true, note: 'MEASURED: 12 ft 6 in long, 32 in deep (second section of Rice & Flour). Same gravity scoop-bin style as Rice & Flour' }),
    seg('seg_gap2', 'Gap', 'gap', 42),
    seg('seg_misc', 'Misc items', 'shelf', 60),
    seg('seg_pots2', 'Pots & Pans', 'shelf', 311),
  ]
}

// One floor fixture from a plan rectangle [x0, y0, x1, y1] in plan px. Options: orient ('along' | 'across-left'; default = the
// plan block's long side; flip = turned the other way, across-right), depth (ft, or 'plan' = the block's thickness on the plan), height (ft), doors, flush (against the left side wall), center (center the block's thin
// side on the plan block; otherwise it keeps the plan block's near edge), length (ft, overrides the plan), y (ft in from the front wall, overrides the plan), type (map object type), dept (department), note.
function planFixture(id, name, kind, [px0, py0, px1, py1], o = {}) {
  const X0 = planX(px1), X1 = planX(px0), Y0 = planY(py0), Y1 = planY(py1)
  const along = o.orient ? o.orient === 'along' : (X1 - X0) >= (Y1 - Y0)
  const depth = o.depth === 'plan' ? round1(along ? Y1 - Y0 : X1 - X0) : (o.depth ?? FLOOR_KINDS[kind].depth) // 'plan' = the plan block's own thickness (rooms and strips that share edges with their neighbours)
  const length = round1(o.length ?? (along ? X1 - X0 : Y1 - Y0))
  const thin = o.flush ? 0 : o.center ? ((along ? Y0 + Y1 : X0 + X1) / 2 - depth / 2) : (along ? Y0 : X0)
  return { id, name, kind, orient: along ? 'along' : (o.flip ? 'across-right' : 'across-left'), x: round1(along ? X0 : thin), y: o.y ?? round1(along ? thin : Y0), length, depth, height: o.height ?? FLOOR_KINDS[kind].height, doors: o.doors || 0, confirmed: Boolean(o.confirmed), note: o.note || 'From the 2D plan — fitted to the building, not measured', ...sanitizeFloorProps({ type: o.type, department: o.dept }) }
}

const GONDOLA_AISLE_NOTE = 'MEASURED main run: 40 ft = ten 4 ft sections on each long face, 2 ft deep each side of the central backing. A 5 ft wide shoulder (2.5 ft each side of the centreline) faces out at both ends; how far the shoulders stick out is not measured. Position from the 2D plan'
// Maps saved before the 40 ft measurement still carry the plan's 45 ft estimate (some even as plain 'shelf'): turn those
// three into 40 ft gondola runs centred on the same spot. Anything someone has since resized by hand is left alone.
function upgradeGondolaAisle(item) {
  // 2026-11-24: walkways are now the numbered aisles (Inventory → Aisles), so the gondola runs are "Grocery gondola N".
  if (/^flr_aisle[123]$/.test(item.id) && /^Grocery aisle [123] \(all gondola\)$/.test(item.name || "")) item = { ...item, name: "Grocery gondola " + item.id.slice(-1) }
  if (!/^flr_aisle[123]$/.test(item.id) || item.length !== 45 || !['shelf', 'gondola'].includes(item.kind)) return item
  const shift = (45 - 40) / 2, along = item.orient === 'along'
  return { ...item, kind: 'gondola', length: 40, depth: 4, confirmed: true, note: GONDOLA_AISLE_NOTE, x: along ? round1(item.x + shift) : item.x, y: along ? item.y : round1(item.y + shift) }
}

// The seating (dining) room, from the owner's seating reference (IFM_Seating_Layout.json + sketch, 2026-10-24). Its plan
// is drawn at about 32.5 units per foot (from the MEASURED 8 ft rack), which makes the room about 25.2 × 17.2 ft inside —
// so the room is that size, right wall against the walk-in (x 78.8), back on the back wall. Only the rack is measured;
// everything else is the reference's estimate. The room pushes into fixtures that were only fitted from the old 2D plan,
// so those move (SEATING_SHIFTS). Separate fixtures inside it: the 8 ft rack (x 760–830, y 260–520 on the plan) and the
// chest (kulfi) freezer (x 65–175, y 360–560).
const WALL = 0.3, P = SEATING_PLAN, r1 = n => Math.round(n * 10) / 10 // (round1 is defined further down — not usable yet at load time)
const ROOM = { length: r1(2 * WALL + (P.x1 - P.x0) / P.unitsPerFt), depth: r1(WALL + (P.y1 - P.y0) / P.unitsPerFt) }
ROOM.x = r1(78.8 - ROOM.length); ROOM.y = r1(60 - ROOM.depth)
const planToFloor = (px, py) => ({ x: ROOM.x + WALL + (px - P.x0) / P.unitsPerFt, y: ROOM.y + (P.y1 - py) / P.unitsPerFt }) // plan point → store feet (y in from the parking-lot wall)
export const SEATING_SHIFTS = { // the neighbours the bigger room displaces (all estimates from the 2D plan)
  flr_deli: { x: 26.8, length: r1(ROOM.x - 26.8) }, flr_freezer5: { x: 0 }, flr_deliprep: { length: ROOM.x },
  flr_reg1: { y: 35.5 }, flr_promo1: { y: 37 },
}
function diningCorner() {
  const item = (id, name, kind, orient, x, y, length, depth, height, extra) => ({ id, name, kind, orient, x: round1(x), y: round1(y), length, depth, height, doors: 0, confirmed: false, note: '', ...extra })
  const rack = planToFloor(760, 520), freezer = planToFloor(65, 560)
  return [
    item('flr_dining', 'Dining area', 'dining', 'along', ROOM.x, ROOM.y, ROOM.length, ROOM.depth, 9, { ...sanitizeFloorProps({ type: 'table', department: 'Deli' }), note: 'From the owner’s seating reference: open front, rear-left exit door, right-wall door (type to confirm), three tall rear-wall panels, trash bin + utensil stand on the left, four square tables with café chairs, belt barrier along the front. Room size taken from the reference’s scale (its 8 ft rack), not measured' }),
    item('flr_gond8', '8 ft display rack (dining)', 'openshelf', 'across-right', rack.x, rack.y, 8, round1(70 / P.unitsPerFt), 5.5, { confirmed: true, ...sanitizeFloorProps({ type: 'shelf', department: 'Grocery' }), note: 'MEASURED: 8 ft total = two adjacent 4 ft sections in one straight run (not back to back). Open metal frame, four levels. Depth, height and position are estimates' }),
    item('flr_kulfi', 'Kulfi freezer', 'icecream', 'across-left', freezer.x, freezer.y, round1(200 / P.unitsPerFt), round1(110 / P.unitsPerFt), 2.9, { ...sanitizeFloorProps({ type: 'freezer', department: 'Frozen' }), note: 'Glass-top chest freezer near the front of the dining area’s left side (seating reference). Size is an estimate' }),
  ]
}
// Maps saved before the seating reference — the plan's plain dining box, or the first (13.4 × 12 ft) dining room — get
// the reference's room, rack and freezer, and the displaced neighbours move. Once; anything changed since is left alone.
function upgradeDiningCorner(list) {
  const dining = list.find(f => f.id === 'flr_dining')
  if (!dining || !(dining.kind === 'box' || (dining.kind === 'dining' && dining.length === 13.4 && dining.depth === 12))) return list
  const fresh = new Map(diningCorner().map(f => [f.id, f]))
  const out = list.map(f => fresh.has(f.id) && (f.id !== 'flr_gond8' || ['shelf', 'openshelf'].includes(f.kind)) ? fresh.get(f.id) : SEATING_SHIFTS[f.id] ? { ...f, ...SEATING_SHIFTS[f.id] } : f)
  if (!out.some(f => f.id === 'flr_kulfi') && out.length < MAP_LIMITS.floorItems) out.push(fresh.get('flr_kulfi'))
  return out
}
// Maps saved before the meat/checkout drawings: the meat bunker was still a generic cooler, the meat counter and the
// registers generic counters.
function upgradeMeatCases(f) {
  if (/^flr_reg[123]$/.test(f.id) && f.kind === 'counter') return { ...f, kind: 'register' }
  if (f.id === 'flr_meatbunker' && f.kind === 'cooler') return { ...f, kind: 'bunker' }
  if (f.id === 'flr_meatcounter' && f.kind === 'counter') return { ...f, kind: 'servicecase', orient: f.orient === 'across-left' ? 'across-right' : f.orient, height: f.height === 3.6 ? 4.3 : f.height } // same footprint, glass toward the store
  return f
}

export function defaultFloorItems() {
  const F = planFixture
  // Left-front corner: the misc shelf starts right behind the front-wall row (the extra bread rack), as on the plan, and the produce case continues straight on from it.
  const MISC_Y = 2.7, MISC_LEN = 7.1
  const list = [
    // the left side wall
    F('flr_misc', 'Misc shelf', 'shelf', [1895, 155, 2000, 270], { dept: 'Grocery', orient: 'across-left', flush: true, y: MISC_Y, length: MISC_LEN, depth: 4, height: 6.5, note: 'Gondola shelving against the left side wall beside the bread racks (cucumbers, chestnuts, canned grape leaves, jars, boxed goods). MEASURED depth: 4 ft from the wall; length from the plan' }),
    F('flr_produce', 'Produce', 'cooler', [1895, 270, 2000, 803], { dept: 'Produce', flush: true, y: MISC_Y + MISC_LEN, length: round1(planY(803) - (MISC_Y + MISC_LEN)), depth: 3.2, height: 6.8, note: 'Tall open refrigerated multi-deck case with the produce sign, on the left side wall right after the misc shelf. On the plan it stops before the deli area' }),
    // the produce side of the store
    F('flr_bunker', 'Produce bunker', 'cooler', [1672, 234, 1782, 745], { dept: 'Produce', center: true, depth: 4, height: 3.5, note: 'Low open bin table (potatoes, onions in mesh bags) parallel to the produce case. From the 2D plan, not measured' }),
    F('flr_gond1', 'Gondola shelves', 'doubleshelf', [1548, 234, 1611, 747], { dept: 'Grocery', center: true, depth: 4, height: 5.5 }),
    F('flr_gond2', 'Gondola shelves (2nd row)', 'doubleshelf', [1424, 236, 1486, 747], { dept: 'Grocery', center: true, depth: 4, height: 5.5, note: 'Not named on the plan; it has left–right arrows. Fitted to the building, not measured' }),
    // checkout
    F('flr_reg3', 'Register 3', 'register', [1206, 259, 1342, 346], { dept: 'Checkout', type: 'register', center: true, depth: 5.5, height: 3.4 }),
    F('flr_reg2', 'Register 2', 'register', [1206, 447, 1342, 531], { dept: 'Checkout', type: 'register', center: true, depth: 5.5, height: 3.4 }),
    F('flr_reg1', 'Register 1', 'register', [1206, 663, 1342, 747], { dept: 'Checkout', type: 'register', center: true, depth: 5.5, height: 3.4 }),
    F('flr_promo2', 'Promo table 2', 'box', [1054, 270, 1144, 334], { dept: 'Checkout', type: 'table', center: true, depth: 3, height: 3 }),
    F('flr_cookies', 'Fresh cookies', 'box', [1082, 426, 1116, 557], { dept: 'Bakery', type: 'table', center: true, depth: 2.5, height: 3.5 }),
    F('flr_promo1', 'Promo table 1', 'box', [1054, 676, 1144, 740], { dept: 'Checkout', type: 'table', center: true, depth: 3, height: 3 }),
    // the three grocery aisles (all gondola, shelved on both sides) and the gondola + freezers back to back
    // 40 ft main runs (MEASURED 2026-10-24: ten 4 ft sections a side), centred where the plan's 45 ft estimate (px 388–950) was: 40 ft = 500 px → px 419–919
    F('flr_aisle1', 'Grocery gondola 1', 'gondola', [419, 255, 919, 346], { dept: 'Grocery', center: true, length: 40, depth: 4, height: 5.5, confirmed: true, note: GONDOLA_AISLE_NOTE }),
    F('flr_aisle2', 'Grocery gondola 2', 'gondola', [419, 432, 919, 529], { dept: 'Grocery', center: true, length: 40, depth: 4, height: 5.5, confirmed: true, note: GONDOLA_AISLE_NOTE }),
    F('flr_aisle3', 'Grocery gondola 3', 'gondola', [419, 617, 919, 714], { dept: 'Grocery', center: true, length: 40, depth: 4, height: 5.5, confirmed: true, note: GONDOLA_AISLE_NOTE }),
    F('flr_gondfz', 'Gondola shelves (facing the dairy)', 'shelf', [388, 755, 950, 803], { dept: 'Grocery', depth: 'plan', height: 5.5, note: 'Back to back with the freezers behind it. From the 2D plan, not measured' }),
    F('flr_freezers', 'Freezers', 'freezer', [388, 803, 950, 850], { dept: 'Frozen', depth: 'plan', note: 'Back to back with the gondola shelves; the number of doors is a guess (about 3 ft each)' }),
    // meat, along the right side wall
    F('flr_meatbunker', 'Meat bunker', 'bunker', [237, 264, 338, 826], { dept: 'Meat', center: true, depth: 4, height: 3.6, note: 'Open-top island with dark sides, low glass guards, a divider down the middle and a compartment section at the back end, like the owner’s drawing (2026-10-24). Size from the 2D plan, not measured' }),
    F('flr_fish', 'Fish freezer', 'freezer', [86, 268, 173, 362], { dept: 'Meat', orient: 'across-left', center: true, depth: 3.5, height: 3.6, note: 'New on the plan: sits at the front end of the meat counter. Height and door count are guesses' }),
    F('flr_meatcounter', 'Meat counter', 'servicecase', [86, 363, 167, 826], { dept: 'Meat', center: true, flip: true, depth: 3.5, height: 4.3, note: 'Long white service case with a curved glass front, like the owner’s drawing (2026-10-24). Size from the 2D plan, not measured' }),
    F('flr_meatwh', 'Meat warehouse', 'box', [0, 264, 85, 892], { dept: 'Meat', depth: 'plan', height: 9, note: 'Room along the right side wall. From the 2D plan, not measured' }),
    F('flr_prodprep', 'Produce prep area', 'box', [48, 892, 170, 1000], { dept: 'Produce', depth: 'plan', height: 3.6 }),
    // the back
    F('flr_walkin', '15-door walk-in freezer', 'walkin', [191, 880, 1015, 945], { dept: 'Frozen', depth: 'plan', height: 9, doors: 15, note: '15 doors in the plan (it comes out about 4.4 ft each — check). Fitted to the building, not measured' }),
    F('flr_frozenwh', 'Frozen warehouse', 'box', [191, 945, 1015, 1000], { dept: 'Frozen', depth: 'plan', height: 9, note: 'Behind the walk-in freezer. From the 2D plan, not measured' }),
    ...diningCorner(),
    F('flr_deli', 'Deli counter', 'counter', [1182, 856, 1560, 927], { dept: 'Deli', depth: 'plan', height: 3.6 }),
    F('flr_freezer5', '5-door freezer', 'freezer', [1560, 856, 1895, 927], { dept: 'Frozen', depth: 3.5, doors: 5 }),
    F('flr_deliprep', 'Deli prep area', 'box', [1182, 928, 2000, 1000], { dept: 'Deli', depth: 'plan', height: 3.6 }),
  ]
  return list.map(f => SEATING_SHIFTS[f.id] ? { ...f, ...SEATING_SHIFTS[f.id] } : f) // room for the seating area
}

const num = (v, lo, hi, fallback) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback }
const round1 = n => Math.round(n * 10) / 10

// Turns anything (saved JSON, junk, null) into a valid map. Unknown fields are dropped and sizes are clamped,
// so a bad save can never break the 3D view.
export function sanitizeStoreMap(raw) {
  const def = defaultStoreMap()
  if (!raw || typeof raw !== 'object') return def
  const b = raw.building && typeof raw.building === 'object' ? raw.building : {}
  const building = {
    length: round1(num(b.length, MAP_LIMITS.lengthMin, MAP_LIMITS.lengthMax, def.building.length)),
    depth: round1(num(b.depth, MAP_LIMITS.depthMin, MAP_LIMITS.depthMax, def.building.depth)),
    wallHeight: round1(num(b.wallHeight, MAP_LIMITS.heightMin, MAP_LIMITS.heightMax, def.building.wallHeight)),
  }
  const seen = new Set()
  const segments = []
  for (const s of Array.isArray(raw.segments) ? raw.segments : []) {
    if (!s || typeof s !== 'object' || segments.length >= MAP_LIMITS.segments) continue
    let id = typeof s.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(s.id) ? s.id : ''
    if (!id || seen.has(id)) id = `seg_${segments.length + 1}_${Math.random().toString(36).slice(2, 6)}`
    seen.add(id)
    const kind = FIXTURE_KIND_KEYS.includes(s.kind) ? s.kind : 'shelf'
    segments.push({
      id,
      name: cleanCustomText(s.name, MAP_LIMITS.nameChars).replace(/\n/g, ' ').trim() || 'Untitled',
      kind,
      length: round1(num(s.length, MAP_LIMITS.segLenMin, MAP_LIMITS.segLenMax, 10)),
      depth: s.depth === null || s.depth === undefined || s.depth === '' || !Number.isFinite(Number(s.depth)) ? null : round1(num(s.depth, 0.5, 15, FIXTURE_KINDS[kind].depth)),
      movable: Boolean(s.movable) || kind === 'rack',
      door: kind === 'door' ? (DOOR_TYPES.includes(s.door) ? s.door : 'entrance') : null,
      confirmed: Boolean(s.confirmed),
      note: cleanCustomText(s.note, MAP_LIMITS.noteChars).replace(/\n/g, ' ').trim(),
    })
  }
  return { building, fromRight: Boolean(raw.fromRight), floor: sanitizeFloorItems(raw.floor, building), segments: segments.length || Array.isArray(raw.segments) ? segments : def.segments }
}

// Floor fixtures: unknown fields dropped, sizes clamped, and every fixture kept inside the building.
export function sanitizeFloorItems(rawList, building) {
  if (!Array.isArray(rawList)) return defaultFloorItems()
  const out = [], seen = new Set()
  for (const f of rawList) {
    if (!f || typeof f !== 'object' || out.length >= MAP_LIMITS.floorItems) continue
    let id = typeof f.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(f.id) ? f.id : ''
    if (!id || seen.has(id)) id = `flr_${out.length + 1}_${Math.random().toString(36).slice(2, 6)}`
    seen.add(id)
    const kind = FLOOR_KIND_KEYS.includes(f.kind) ? f.kind : 'box'
    const orient = FLOOR_ORIENTS.includes(f.orient) ? f.orient : 'along'
    const length = round1(num(f.length, 0.5, orient === 'along' ? building.length : building.depth, 6))
    const depth = round1(num(f.depth, 0.5, orient === 'along' ? building.depth : building.length, FLOOR_KINDS[kind].depth))
    const ext = floorExtent({ orient, length, depth }) // footprint on the floor: ex along x, ey away from the parking-lot wall
    out.push({
      id,
      name: cleanCustomText(f.name, MAP_LIMITS.nameChars).split('\n').join(' ').trim() || 'Untitled',
      kind, orient,
      x: round1(num(f.x, 0, Math.max(0, building.length - ext.ex), 0)),
      y: round1(num(f.y, 0, Math.max(0, building.depth - ext.ey), 10)),
      length, depth,
      height: round1(num(f.height, 0.5, building.wallHeight, FLOOR_KINDS[kind].height)),
      doors: Math.round(num(f.doors, 0, 20, 0)),
      confirmed: Boolean(f.confirmed),
      note: cleanCustomText(f.note, MAP_LIMITS.noteChars).split('\n').join(' ').trim(),
      ...sanitizeFloorProps(f.props),
    })
    out[out.length - 1] = upgradeMeatCases(upgradeGondolaAisle(out[out.length - 1]))
  }
  return upgradeDiningCorner(out)
}

// Extra facts about a floor fixture that make it a map object: type, department, zone, status, visible, locked.
// Only the ones that are set are kept ({} when none → the key is left out).
export function sanitizeFloorProps(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const p = {}
  if (OBJECT_TYPE_KEYS.includes(raw.type)) p.type = raw.type
  const dept = cleanCustomText(raw.department, 40).split('\n').join(' ').trim(); if (dept) p.department = dept
  const zone = cleanCustomText(raw.zone, 40).split('\n').join(' ').trim(); if (zone) p.zone = zone
  if (OBJECT_STATUSES.includes(raw.status) && raw.status !== 'active') p.status = raw.status
  if (raw.visible === false) p.visible = false
  if (raw.locked === true) p.locked = true
  return Object.keys(p).length ? { props: p } : {}
}

// A floor fixture's footprint in feet: ex = along the parking-lot wall (x), ey = away from it (y).
export function floorExtent(f) { return f.orient === 'along' ? { ex: f.length, ey: f.depth } : { ex: f.depth, ey: f.length } }

export function newFloorItemId() { return `flr_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}` }

export function newSegmentId() { return `seg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}` }

// ── The parking lot ─────────────────────────────────────────────────────────
// Traced from a satellite photo (2026-09-21, ~3.2 px per foot, so positions are good to about a foot). Same axes as the
// wall: x = feet from the store's LEFT corner as seen from the lot, z = feet out from the parking-lot wall (the building is
// at z < 0). A row's stalls sit side by side along `dir` and are `depth` feet long, starting `at` feet across.
//   dir 'x' — stalls side by side along x, each running out along z from z = at
//   dir 'z' — stalls side by side along z, each running out along x from x = at   (the lot beside the building's left end)
// A run is `count` equal stalls between `from` and `to`; an `accessible` run is one wide stall next to a hatched aisle.
// Counts are of PAINTED stalls — parked box trucks and vans in the photo were counted as the stalls they sit in.
// Parking zones (an object's `zone` code → what people read).
export const PARKING_ZONE_LABELS = { FRONT: 'Front', MIDDLE_NORTH: 'Middle North', MIDDLE_SOUTH: 'Middle South', BACK: 'Back', SIDE: 'Side', OTHER: 'Other' }
export const PARKING = {
  asOf: '2026-09-21',
  note: 'Counted from a satellite photo — the exact count and the accessible spaces still need a walk-around.',
  rows: [
    { id: 'front', zone: 'FRONT', group: 'Front row (along the store)', dir: 'x', at: 12.5, depth: 20, runs: [
      { from: 3, to: 39.1, count: 4 }, { from: 39.1, to: 51.6, count: 1, accessible: true }, { from: 51.6, to: 57, hatch: true }, { from: 57, to: 69.5, count: 1, accessible: true }, { from: 78.8, to: 163.7, count: 9 },
    ] },
    { id: 'mid-a', zone: 'MIDDLE_NORTH', backLine: true, group: 'Middle rows (back to back)', dir: 'x', at: 58, depth: 20, runs: [{ from: 3.1, to: 67.4, count: 7 }, { from: 78.3, to: 132.9, count: 6 }] },
    { id: 'mid-b', zone: 'MIDDLE_SOUTH', group: 'Middle rows (back to back)', dir: 'x', at: 78, depth: 20, runs: [{ from: 3.1, to: 67.4, count: 7 }, { from: 78.3, to: 132.9, count: 6 }] },
    { id: 'back', zone: 'BACK', group: 'Back row (far side)', dir: 'x', at: 123, depth: 19.5, runs: [
      { from: 3.1, to: 40.8, count: 4 }, { from: 40.8, to: 52.8, count: 1, accessible: true }, { from: 52.8, to: 58, hatch: true }, { from: 58, to: 70, count: 1, accessible: true }, { from: 79, to: 164.6, count: 9 },
    ] },
    { id: 'west-n', zone: 'SIDE', group: 'Lot beside the left end', dir: 'z', at: -52, depth: 20, runs: [{ from: -62.1, to: 3, count: 7 }] },
    { id: 'west-s', zone: 'SIDE', group: 'Lot beside the left end', dir: 'z', at: -52, depth: 20, runs: [{ from: 21.1, to: 77, count: 6 }] },
  ],
  // planted islands / curbed medians between the stalls
  islands: [
    { x0: -7, x1: 3, z0: 12, z1: 33 }, { x0: 69.5, x1: 78.8, z0: 12, z1: 33 },
    { x0: -7, x1: 3.1, z0: 58, z1: 98 }, { x0: 67.4, x1: 78.3, z0: 58, z1: 98 }, { x0: 132.9, x1: 142.9, z0: 58, z1: 98 },
    { x0: -7, x1: 3, z0: 105, z1: 142 }, { x0: 70, x1: 79, z0: 123, z1: 142.5 },
    { x0: -52, x1: -34, z0: 12, z1: 27 },
  ],
}

// Every stall as { row, group, x0, x1, z0, z1, accessible }, plus the totals by group.
export function parkingSpaces(p = PARKING) {
  const spaces = []
  for (const row of p.rows) {
    for (const run of row.runs) {
      if (run.hatch || !run.count) continue
      const w = (run.to - run.from) / run.count
      for (let i = 0; i < run.count; i++) {
        const a = run.from + i * w, b = a + w
        spaces.push(row.dir === 'x'
          ? { row: row.id, group: row.group, x0: a, x1: b, z0: row.at, z1: row.at + row.depth, accessible: !!run.accessible }
          : { row: row.id, group: row.group, x0: row.at, x1: row.at + row.depth, z0: a, z1: b, accessible: !!run.accessible })
      }
    }
  }
  return spaces
}
export function parkingStats(p = PARKING) {
  const spaces = parkingSpaces(p), groups = []
  for (const s of spaces) {
    let g = groups.find(x => x.name === s.group)
    if (!g) { g = { name: s.group, count: 0, accessible: 0 }; groups.push(g) }
    g.count++; if (s.accessible) g.accessible++
  }
  return { total: spaces.length, accessible: spaces.filter(s => s.accessible).length, groups }
}

// Lays the segments out along the wall. x runs left → right AS SEEN FROM THE PARKING LOT, from 0 to building.length.
// Returns each segment's span plus how much wall is left over (negative = the segments are too long for the wall).
export function layoutWall(map) {
  const L = map.building.length
  let cursor = 0
  const items = map.segments.map(seg => {
    const from = map.fromRight ? L - cursor - seg.length : cursor
    const item = { ...seg, x0: from, x1: from + seg.length, cx: from + seg.length / 2 }
    cursor += seg.length
    return item
  })
  return { items, used: cursor, unassigned: L - cursor, length: L }
}
