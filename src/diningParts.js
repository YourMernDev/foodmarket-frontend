// Shapes for the dining corner (owner's drawing, 2026-10-24) as plain box lists — no three.js, so the detailed Store Map
// and the simple sketch map draw the same thing. Boxes are { x, y, z, w, h, d, role } (centre + size, feet) in the
// floor-fixture frame: the fixture runs x0..x1, its FRONT (open side / the side shoppers use) at z = 0, back at z = -depth.
//
// Three fixture kinds:
//   dining    — the seating room, laid out from the owner's seating reference (plan + sketch): walls left, right and
//               back (front open), rear-left EXIT door, a right-wall door toward the rear, three tall panels on the rear
//               wall, trash bin and utensil stand on the left, four square tables with café chairs, and a stanchion belt
//               barrier along the front. See SEATING_PLAN below for how the plan's units become feet.
//   openshelf — open metal shelving, no back: dark corner posts on every 4 ft bay line, four shelf levels.
//               The dining corner's one is MEASURED: 8 ft = two 4 ft bays.
//   icecream  — the kulfi freezer: white chest freezer with a glass top, wire baskets inside, a vent grille on one end.

const B = (out, role, x, y, z, w, h, d) => { if (w > 0.005 && h > 0.005 && d > 0.005) out.push({ role, x, y, z, w, h, d }) }

// The seating reference (IFM_Seating_Layout.json, 2026-10-24) is a top-down plan in schematic units: room interior
// x 50–870 (left → right), y 60–620 (back wall → open front). Its 8 ft rack is 260 units long, so it is drawn at about
// 32.5 units per foot, and the room is laid out from it at whatever size the dining fixture has — positions follow the
// plan's proportions, furniture sizes come from the plan at that scale. Only the rack (2 × 4 ft) is measured.
export const SEATING_PLAN = { x0: 50, x1: 870, y0: 60, y1: 620, unitsPerFt: 32.5 }

function table(out, tx, tz, w, d, chairs) {
  const top = 2.5
  B(out, 'tabletop', tx, top - 0.05, tz, w, 0.1, d)
  for (const dx of [-1, 1]) for (const dz of [-1, 1]) B(out, 'tableleg', tx + dx * (w / 2 - 0.15), (top - 0.1) / 2, tz + dz * (d / 2 - 0.15), 0.14, top - 0.1, 0.14)
  for (const side of chairs) { // curved-back café chairs, back away from the table
    if (side === '-x' || side === '+x') { const s = side === '-x' ? -1 : 1; chair(out, tx + s * (w / 2 + 0.8), tz, s, 'x') }
    else { const s = side === '-z' ? -1 : 1; chair(out, tx, tz + s * (d / 2 + 0.8), s, 'z') }
  }
}
function chair(out, cx, cz, s, axis) {
  const c = 1.3, seat = 1.5
  B(out, 'chair', cx, seat, cz, c, 0.08, c)
  if (axis === 'x') B(out, 'chair', cx + s * (c / 2 - 0.04), seat + 0.65, cz, 0.08, 1.2, c)
  else B(out, 'chair', cx, seat + 0.65, cz + s * (c / 2 - 0.04), c, 1.2, 0.08)
  for (const dx of [-1, 1]) for (const dz of [-1, 1]) B(out, 'chairleg', cx + dx * (c / 2 - 0.08), seat / 2, cz + dz * (c / 2 - 0.08), 0.06, seat, 0.06)
}
function stanchion(out, x, z) {
  B(out, 'stanchion', x, 0.03, z, 1.1, 0.06, 1.1) // weighted round base
  B(out, 'stanchion', x, 1.55, z, 0.14, 3.0, 0.14) // pole
}
function door(out, along, a, wallPos, inward, w, h = 7) { // a door panel + frame on a wall, `along` = 'x' (back wall) or 'z' (side wall)
  const put = (role, c, y, off, cw, ch, cd) => along === 'x' ? B(out, role, c, y, wallPos + inward * off, cw, ch, cd) : B(out, role, wallPos + inward * off, y, c, cd, ch, cw)
  put('doorframe', a, h / 2 + 0.1, 0.04, w + 0.4, h + 0.2, 0.06)
  put('door', a, h / 2, 0.08, w, h, 0.06)
  put('doorhandle', a + w * 0.36, h * 0.47, 0.15, 0.35, 0.08, 0.08)
}

export function diningRoomParts({ x0, x1, depth: D, height: H }) {
  const out = [], t = 0.3, P = SEATING_PLAN
  const ux = (x1 - x0 - 2 * t) / (P.x1 - P.x0), uz = (D - t) / (P.y1 - P.y0) // feet per plan unit (≈ 1/32.5 at the reference size)
  const X = px => x0 + t + (px - P.x0) * ux, Z = py => -D + t + (py - P.y0) * uz // plan → local feet (front of the room at z = 0)
  const rect = (px, py, pw, pd) => ({ cx: X(px + pw / 2), cz: Z(py + pd / 2), w: pw * ux, d: pd * uz }) // a plan rectangle
  // walls: left, right, back (front open to the store walkway)
  B(out, 'roomwall', x0 + t / 2, H / 2, -D / 2, t, H, D)
  B(out, 'roomwall', x1 - t / 2, H / 2, -D / 2, t, H, D)
  B(out, 'roomwall', (x0 + x1) / 2, H / 2, -D + t / 2, x1 - x0, H, t)
  // rear-left EXIT door (x 70–180) with its sign, and the right-wall door toward the rear (y 90–220; type still to confirm)
  door(out, 'x', X(125), -D + t, 1, 110 * ux)
  B(out, 'exitsign', X(125), 7.6, -D + t + 0.12, 1.2, 0.45, 0.12)
  door(out, 'z', Z(155), x1 - t, -1, 130 * uz)
  // three tall narrow panels on the rear wall (x 280–345, 410–475, 540–605)
  for (const px of [280, 410, 540]) {
    B(out, 'menuframe', X(px + 32.5), 6.4, -D + t + 0.05, 65 * ux, 3.8, 0.08)
    B(out, 'menu', X(px + 32.5), 6.4, -D + t + 0.1, 65 * ux - 0.25, 3.55, 0.04)
  }
  // left side, back → front: trash bin beside the exit, utensil stand (the chest freezer is its own fixture, in front)
  const bin = rect(65, 130, 65, 65)
  B(out, 'trash', bin.cx, 1.5, bin.cz, bin.w, 3.0, bin.d)
  B(out, 'trashlid', bin.cx + bin.w / 2 + 0.01, 2.4, bin.cz, 0.04, 0.45, bin.d * 0.55)
  const st = rect(65, 240, 95, 85)
  B(out, 'station', st.cx, 1.5, st.cz, st.w, 3.0, st.d)
  for (const [f, w, h] of [[-0.3, 0.5, 0.55], [-0.1, 0.4, 0.45], [0.1, 0.5, 0.6], [0.3, 0.35, 0.4]]) B(out, 'cutlery', st.cx, 3.0 + h / 2, st.cz + f * st.d, w, h, 0.4)
  // four square tables: two along the rear wall, one toward the front, one beside / behind the rack
  for (const [px, py, pw, pd, chairs] of [[230, 125, 100, 80, ['-x', '+x']], [475, 125, 100, 80, ['-x', '+x']], [320, 380, 100, 80, ['-x', '+x']], [650, 300, 95, 80, ['-x', '-z']]]) {
    const r = rect(px, py, pw, pd); table(out, r.cx, r.cz, r.w, r.d, chairs)
  }
  // belt barrier along the front edge of the seating (x 280–720), plus the post by the trash bin seen in the photos
  const bz = Z(536)
  stanchion(out, X(280), bz); stanchion(out, X(720), bz)
  B(out, 'belt', (X(280) + X(720)) / 2, 2.9, bz, X(720) - X(280), 0.16, 0.03)
  stanchion(out, X(200), Z(200))
  return out
}

export function openShelfParts({ x0, x1, depth: d, height: h }) {
  const out = [], bays = Math.max(1, Math.round((x1 - x0) / 4)), bw = (x1 - x0) / bays
  for (let i = 0; i <= bays; i++) {
    const x = Math.min(x1 - 0.07, Math.max(x0 + 0.07, x0 + bw * i))
    for (const z of [-0.07, -d + 0.07]) { B(out, 'darkpost', x, h / 2, z, 0.12, h, 0.12); B(out, 'darkpost', x, 0.03, z, 0.2, 0.06, 0.2) }
  }
  for (let i = 0; i < bays; i++) for (let l = 0; l < 4; l++) {
    const y = 0.45 + l * ((h - 0.9) / 3)
    B(out, 'shelf', x0 + bw * i + bw / 2, y, -d / 2, bw - 0.14, 0.08, d - 0.1)
  }
  return out
}

export function iceCreamParts({ x0, x1, depth: d, height: h }) {
  const out = [], L = x1 - x0, cx = (x0 + x1) / 2, cab = Math.max(1.8, h - 0.45)
  B(out, 'cabinet', cx, cab / 2 + 0.08, -d / 2, L, cab, d)
  for (const dx of [-1, 1]) for (const dz of [-1, 1]) B(out, 'chairleg', cx + dx * (L / 2 - 0.2), 0.04, -d / 2 + dz * (d / 2 - 0.2), 0.15, 0.08, 0.15) // feet
  B(out, 'grille', x0 - 0.01, 0.65, -d / 2, 0.02, 0.5, d * 0.45)                          // vent grille on the end
  B(out, 'lidframe', cx, cab + 0.12, -d / 2, L, 0.08, d)                                    // rim
  B(out, 'glass', cx, cab + 0.3, -d / 2, L - 0.16, 0.3, d - 0.16)                           // the (curved) glass top, drawn as a slab
  B(out, 'lidframe', cx, cab + 0.47, -d / 2, L - 0.1, 0.05, 0.06)                           // centre rail between the two sliding lids
  for (let i = 1; i < 4; i++) B(out, 'basket', x0 + (L * i) / 4, cab - 0.25, -d / 2, 0.03, 0.5, d - 0.3) // wire basket dividers
  B(out, 'basket', cx, cab - 0.25, -d / 2, L - 0.3, 0.5, 0.03)
  return out
}

// Colours for the detailed map (the simple map has its own sketch fills in simpleMapParts.js ROLE_STYLE).
export const DINING_COLORS = {
  roomwall: '#f1f0ec', door: '#d9d6d0', doorframe: '#6b7280', doorhandle: '#9ca3af', menu: '#1f2937', menuframe: '#111827',
  tabletop: '#9ca3af', tableleg: '#374151', chair: '#d4d7dc', chairleg: '#9ca3af', stanchion: '#1f2937', belt: '#111827',
  trash: '#374151', trashlid: '#111827', station: '#6b7280', cutlery: '#f8fafc', darkpost: '#1f2937', shelf: '#eef0f2',
  cabinet: '#f8fafc', grille: '#9ca3af', lidframe: '#cbd5e1', glass: '#bae6fd', basket: '#94a3b8', exitsign: '#dc2626',
}
