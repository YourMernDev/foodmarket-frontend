import { gondolaParts } from './gondolaParts.js'
import { diningRoomParts, openShelfParts, iceCreamParts } from './diningParts.js'
import { meatBunkerParts, serviceCaseParts, registerParts } from './caseParts.js'

// Plain-box shapes for every fixture kind, for the simple sketch-style Store Map (SimpleStoreMap.jsx). No three.js here.
// Each box is { x, y, z, w, h, d, role } (centre + size, feet). The role picks the fill colour and whether it gets an
// outline. Frame: the fixture runs x0..x1; FRONT (the side shoppers face) at z = 0, back at z = -depth — the floor-
// fixture convention. Wall sections face the other way (their back is against the parking-lot wall at z = 0), so
// SimpleStoreMap mirrors them; doors are built straight in the wall's frame (`wallParts`).
// Gondolas use gondolaParts.js, the same shape the detailed map draws.

export const ROLE_STYLE = {
  backing: { fill: '#e7e9ec' }, shelf: { fill: '#fbfbfb' }, lip: { fill: '#d9dce0' }, kick: { fill: '#5b616a' }, // dark base plinths, as in the store photos
  post: { fill: '#dfe2e6' }, bracket: { fill: '#8c939c', noOutline: true }, handle: { fill: '#6b7280', noOutline: true },
  cabinet: { fill: '#f3f4f6' }, canopy: { fill: '#d7dbe0' }, top: { fill: '#c9cdd3' }, glass: { fill: '#dbe7ef', glass: true },
  bin: { fill: '#eef0f2' }, case: { fill: '#e9ebee' }, room: { fill: '#eceef1' }, placeholder: { fill: '#f7f7f8', dashed: true },
  wall: { fill: '#f8f8f8' }, jamb: { fill: '#9aa1aa' },
  // dining corner + meat cases (diningParts.js / caseParts.js)
  roomwall: { fill: '#fafafa' }, door: { fill: '#eef0f2' }, doorframe: { fill: '#c3c8ce' }, doorhandle: { fill: '#6b7280', noOutline: true },
  menu: { fill: '#3a3f46' }, menuframe: { fill: '#23272d' }, tabletop: { fill: '#d9dce0' }, tableleg: { fill: '#4b5058' },
  chair: { fill: '#f3f4f6' }, chairleg: { fill: '#9aa1aa', noOutline: true }, stanchion: { fill: '#2b2f36' }, belt: { fill: '#2b2f36' },
  trash: { fill: '#4b5058' }, trashlid: { fill: '#23272d', noOutline: true }, station: { fill: '#8b9199' }, cutlery: { fill: '#ffffff' },
  darkpost: { fill: '#2f3339' }, grille: { fill: '#9aa1aa', noOutline: true }, lidframe: { fill: '#d4d7dc' }, basket: { fill: '#b9bec5', noOutline: true },
  plinth: { fill: '#2b2f36' }, darkbody: { fill: '#4a4f57' }, well: { fill: '#f7f8f9' }, rail: { fill: '#9aa1aa' }, screen: { fill: '#2b2f36' }, exitsign: { fill: '#3a3f46' },
  steel: { fill: '#e3e6ea' }, wire: { fill: '#9aa1aa', noOutline: true }, keys: { fill: '#ffffff', noOutline: true },
}

const box = (out, role, x, y, z, w, h, d) => { if (w > 0.005 && h > 0.005 && d > 0.005) out.push({ role, x, y, z, w, h, d }) }

// Wall-style shelving: back panel, evenly spaced shelves with price lips, slim posts every 4 ft with brackets.
function shelving(out, x0, x1, d, h, levels = 5) {
  const len = x1 - x0, cx = (x0 + x1) / 2, bd = d - 0.08
  box(out, 'backing', cx, h / 2, -d + 0.04, len, h, 0.08)
  box(out, 'kick', cx, 0.22, -0.03, len, 0.44, 0.05)
  for (let l = 0; l < levels; l++) {
    const t = 0.5 + (l * (h - 1.5)) / (levels - 1)
    box(out, 'shelf', cx, t - 0.03, -bd / 2, len, 0.06, bd)
    box(out, 'lip', cx, t - 0.05, -0.02, len, l ? 0.14 : 0.1, 0.04)
  }
  for (let x = x0; x <= x1 + 0.01; x += 4) {
    const px = Math.min(x1 - 0.05, Math.max(x0 + 0.05, x))
    box(out, 'post', px, (h + 0.1) / 2, -d + 0.13, 0.1, h + 0.1, 0.1)
    for (let l = 1; l < levels; l++) { const t = 0.5 + (l * (h - 1.5)) / (levels - 1); box(out, 'bracket', px, t - 0.16, -d / 2, 0.04, 0.2, d * 0.75) }
  }
}

// A run of glass doors on the front face (reach-in freezers, the walk-in's door wall).
function glassDoors(out, x0, x1, doors, yBase, dh) {
  const dw = (x1 - x0) / doors
  for (let i = 0; i < doors; i++) {
    const a = x0 + dw * i
    box(out, 'glass', a + dw / 2, yBase + dh / 2, 0.03, dw - 0.1, dh, 0.04)
    box(out, 'handle', a + dw * 0.85, yBase + dh / 2, 0.09, 0.06, dh * 0.45, 0.06)
    box(out, 'jamb', a, yBase + dh / 2, 0.03, 0.09, dh, 0.1)
  }
  box(out, 'jamb', x1, yBase + dh / 2, 0.03, 0.09, dh, 0.1)
}

export function simpleParts(f) {
  const { kind } = f, x0 = f.x0, x1 = f.x1, d = f.depth, h = f.height, len = x1 - x0, cx = (x0 + x1) / 2
  const out = []
  switch (kind) {
    case 'gondola':
      return gondolaParts({ id: f.id, x0, x1, depth: d, height: h }).filter(p => p.role !== 'product')
    case 'shelf':
      shelving(out, x0, x1, d, h); break
    case 'doubleshelf': { // two shelving units back to back
      shelving(out, x0, x1, d / 2, h)
      const back = []
      shelving(back, x0, x1, d / 2, h)
      for (const part of back) out.push({ ...part, z: -d - part.z })
      break
    }
    case 'rack': { // movable wire bread racks: corner posts per ~3.3 ft rack, wire shelves
      const n = Math.max(1, Math.round(len / 3.3)), rw = len / n
      for (let i = 0; i < n; i++) {
        const a = x0 + rw * i + 0.05, b = a + rw - 0.1
        for (const px of [a + 0.04, b - 0.04]) for (const pz of [-0.06, -d + 0.06]) box(out, 'post', px, h / 2 + 0.15, pz, 0.07, h - 0.3, 0.07)
        for (let l = 0; l < 5; l++) { const t = 0.45 + (l * (h - 0.9)) / 4; box(out, 'shelf', (a + b) / 2, t, -d / 2, b - a, 0.03, d - 0.1) }
        box(out, 'kick', (a + b) / 2, 0.08, -d / 2, b - a, 0.16, d - 0.1) // caster base
      }
      break
    }
    case 'scoopbin': { // tiered gravity bins stepping down toward the floor
      box(out, 'backing', cx, h / 2, -d + 0.07, len, h, 0.14)
      for (let t = 0; t < 6; t++) {
        const y = h - 0.35 - (t * (h - 0.6)) / 5, bd = d * (0.55 + t * 0.06)
        box(out, 'bin', cx, y - 0.18, -d + 0.14 + bd / 2, len - 0.1, 0.36, bd)
        box(out, 'lip', cx, y - 0.3, -d + 0.14 + bd, len - 0.1, 0.12, 0.04)
      }
      for (const ex of [x0 + 0.06, x1 - 0.06]) box(out, 'post', ex, h / 2, -d / 2, 0.12, h, d)
      break
    }
    case 'floor': { // stock stacked on the floor on a pallet (drinks & water, baskets)
      box(out, 'kick', cx, 0.2, -d / 2, len - 0.2, 0.4, d - 0.2)
      const cw = 1.3, cols = Math.max(1, Math.floor((len - 0.4) / cw)), rows = Math.max(1, Math.floor((d - 0.4) / 1.6)), layers = Math.max(1, Math.floor((h - 0.4) / 0.9))
      for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) for (let l = 0; l < layers; l++) {
        box(out, 'case', x0 + 0.2 + cw * c + cw / 2, 0.4 + 0.45 + l * 0.9, -0.2 - (r + 0.5) * ((d - 0.4) / rows), cw - 0.08, 0.86, (d - 0.4) / rows - 0.08)
      }
      break
    }
    case 'cooler': { // open multi-deck case: base, tall back, canopy, shelves in the open front
      box(out, 'cabinet', cx, 0.65, -d / 2, len, 1.3, d)
      box(out, 'cabinet', cx, h / 2, -d + d * 0.22, len, h, d * 0.44)
      box(out, 'canopy', cx, h - 0.25, -d / 2 + 0.05, len, 0.5, d + 0.1)
      for (let l = 0; l < 3; l++) { // the open part is the front 56 % of the depth; shelves fill most of it
        const t = 2.2 + l * ((h - 3.2) / 3)
        box(out, 'shelf', cx, t, -d * 0.28, len - 0.2, 0.05, d * 0.5)
        box(out, 'lip', cx, t - 0.02, -d * 0.03 - 0.02, len - 0.2, 0.1, 0.04)
      }
      for (const ex of [x0 + 0.05, x1 - 0.05]) box(out, 'cabinet', ex, h / 2, -d / 2, 0.1, h, d) // end panels
      break
    }
    case 'freezer': {
      box(out, 'cabinet', cx, h / 2, -d / 2, len, h, d)
      box(out, 'canopy', cx, h - 0.2, -d / 2 + 0.05, len, 0.4, d + 0.1)
      box(out, 'kick', cx, 0.15, -d / 2 + 0.05, len, 0.3, d + 0.1)
      glassDoors(out, x0, x1, Math.max(1, f.doors || Math.round(len / 3)), 0.35, h - 0.75)
      break
    }
    case 'walkin': {
      box(out, 'cabinet', cx, h / 2, -d / 2, len, h, d)
      if (f.doors > 0) { const dh = Math.min(h - 1.4, 7); glassDoors(out, x0, x1, f.doors, 0.3, dh); box(out, 'canopy', cx, dh + 0.5, 0.05, len, 0.35, 0.2) }
      else { const dx = x0 + Math.min(Math.max(2, len / 2), len - 2); box(out, 'jamb', dx, 3.5, 0.05, 3.4, 7, 0.1) }
      break
    }
    case 'bunker':
      return meatBunkerParts({ x0, x1, depth: d, height: h })
    case 'servicecase':
      return serviceCaseParts({ x0, x1, depth: d, height: h })
    case 'register':
      return registerParts({ x0, x1, depth: d, height: h })
    case 'dining':
      return diningRoomParts({ x0, x1, depth: d, height: h })
    case 'openshelf':
      return openShelfParts({ x0, x1, depth: d, height: h })
    case 'icecream':
      return iceCreamParts({ x0, x1, depth: d, height: h })
    case 'counter': { // service counter: base, top, glass display case on top
      const bh = Math.max(1.2, h - 1.3)
      box(out, 'cabinet', cx, bh / 2, -d / 2, len, bh, d)
      box(out, 'top', cx, bh + 0.07, -d / 2, len, 0.14, d + 0.2)
      box(out, 'glass', cx, bh + 0.14 + 0.55, -d * 0.4, len - 0.1, 1.1, d * 0.75)
      break
    }
    case 'placeholder':
      box(out, 'placeholder', cx, h / 2, -d / 2, len, h, d); break
    case 'box': default:
      box(out, 'room', cx, h / 2, -d / 2, len, h, d)
  }
  return out
}

// A door in the parking-lot wall, in the WALL frame (the wall itself is at z 0 … 0.7): jambs, header, glass panels.
export function doorParts(seg, h = 8) {
  const out = [], x0 = seg.x0, x1 = seg.x1, cx = (x0 + x1) / 2
  box(out, 'jamb', x0 + 0.17, h / 2, 0.35, 0.35, h, 0.7)
  box(out, 'jamb', x1 - 0.17, h / 2, 0.35, 0.35, h, 0.7)
  box(out, 'jamb', cx, h + 0.25, 0.35, x1 - x0, 0.5, 0.7)
  const panels = Math.max(2, Math.round((x1 - x0) / 3.5)), pw = (x1 - x0 - 0.7) / panels
  for (let i = 0; i < panels; i++) box(out, 'glass', x0 + 0.35 + pw * i + pw / 2, h / 2 - 0.05, 0.3, pw - 0.08, h - 0.4, 0.06)
  return out
}

// Turn floor-convention parts around for a wall section (back against the wall at z = 0, front toward the store).
export const mirrorToWall = (parts, d) => parts.map(p => ({ ...p, z: -d - p.z }))
