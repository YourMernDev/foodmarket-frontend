// Meat department cases from the owner's drawing (2026-10-24) as plain box lists — no three.js, shared by the detailed
// Store Map and the simple sketch map. Boxes are { x, y, z, w, h, d, role } (centre + size, feet), floor-fixture frame:
// the fixture runs x0..x1, FRONT (customer side) at z = 0, back at z = -depth.
//
//   bunker      — the meat bunker: a long OPEN-TOP island with dark sides on a plinth, low glass guards along both
//                 long sides, a raised divider down the middle splitting it into two wells, dark corner posts, and at
//                 the x1 end a cross section with a raised back panel, compartment dividers and a glass end panel.
//   servicecase — the meat counter: a long white service case with a curved glass front (drawn as stepped glass
//                 slabs), glass segment joints every 4 ft, end panels and a staff-side work shelf behind.
//   register    — a checkout counter (owner's photo, 2026-10-24), x0 = the end with the tall impulse rack: a divider panel,
//                 a stainless packing top over a wire-grille front, a long dark conveyor belt along the back with the
//                 receipt printer and bag dispenser at its start, the scanner/scale with the customer display and PIN
//                 pad behind it, the cashier's well (mat, POS PC, keyboard shelf, printer, cashier monitor on a pole,
//                 grille front, open at the front-right), and a stainless bagging cabinet with a wire bag rack at x1.
//                 Customers stand on the conveyor (back) side. Positions are proportions of the register's size.

const B = (out, role, x, y, z, w, h, d) => { if (w > 0.005 && h > 0.005 && d > 0.005) out.push({ role, x, y, z, w, h, d }) }

export function meatBunkerParts({ x0, x1, depth: d, height: h }) {
  const out = [], L = x1 - x0, cx = (x0 + x1) / 2, bh = Math.max(1.8, h - 0.9), wall = 0.15
  const endLen = Math.min(3, L * 0.25), xe = x1 - endLen // the end (cross) section starts at xe
  B(out, 'plinth', cx, 0.12, -d / 2, L - 0.2, 0.24, d - 0.2)
  // body: four dark side walls around an open top, a light well floor inside
  B(out, 'darkbody', cx, bh / 2 + 0.12, -wall / 2, L, bh, wall)
  B(out, 'darkbody', cx, bh / 2 + 0.12, -d + wall / 2, L, bh, wall)
  B(out, 'darkbody', x0 + wall / 2, bh / 2 + 0.12, -d / 2, wall, bh, d - 2 * wall)
  B(out, 'darkbody', x1 - wall / 2, bh / 2 + 0.12, -d / 2, wall, bh, d - 2 * wall)
  B(out, 'well', cx, bh - 0.55, -d / 2, L - 2 * wall, 0.06, d - 2 * wall)
  // the raised divider down the middle of the long part
  B(out, 'darkbody', (x0 + xe) / 2, (bh + 0.45) / 2 + 0.12, -d / 2, xe - x0 - wall, bh + 0.45, 0.3)
  B(out, 'rail', (x0 + xe) / 2, bh + 0.6, -d / 2, xe - x0 - wall, 0.05, 0.36)
  // low glass guards on both long sides, with a rail on top
  for (const z of [-wall / 2, -d + wall / 2]) {
    B(out, 'glass', (x0 + xe) / 2, bh + 0.12 + 0.28, z, xe - x0, 0.5, 0.04)
    B(out, 'rail', (x0 + xe) / 2, bh + 0.12 + 0.55, z, xe - x0, 0.05, 0.07)
  }
  // the end section: raised back panel, compartment dividers, glass on its three open sides
  B(out, 'darkbody', xe, (bh + 0.9) / 2 + 0.12, -d / 2, 0.2, bh + 0.9, d)
  for (let i = 1; i < 4; i++) B(out, 'well', (xe + x1) / 2, bh - 0.2, -d * (i / 4), endLen - wall - 0.2, 0.7, 0.04)
  B(out, 'glass', x1 - wall / 2, bh + 0.12 + 0.35, -d / 2, 0.04, 0.65, d)
  for (const z of [-wall / 2, -d + wall / 2]) B(out, 'glass', (xe + x1) / 2, bh + 0.12 + 0.35, z, endLen, 0.65, 0.04)
  B(out, 'rail', x1 - wall / 2, bh + 0.82, -d / 2, 0.07, 0.05, d)
  // dark corner posts (and one where the end section meets the long part)
  for (const x of [x0 + 0.12, xe, x1 - 0.12]) for (const z of [-0.12, -d + 0.12]) B(out, 'darkpost', x, (bh + 0.75) / 2 + 0.12, z, 0.24, bh + 0.75, 0.24)
  if (L > 12) for (const z of [-0.12, -d + 0.12]) B(out, 'darkpost', (x0 + xe) / 2, (bh + 0.7) / 2 + 0.12, z, 0.2, bh + 0.7, 0.2)
  return out
}

export function serviceCaseParts({ x0, x1, depth: d, height: h }) {
  const out = [], L = x1 - x0, cx = (x0 + x1) / 2, base = Math.max(1.8, h - 1.6), top = h
  B(out, 'plinth', cx, 0.15, -0.35, L, 0.3, 0.12)                       // dark kick strip along the front
  B(out, 'cabinet', cx, base / 2, -d / 2, L, base, d)                   // white base
  B(out, 'well', cx, base + 0.03, -d / 2 - 0.1, L - 0.2, 0.06, d - 0.6) // display deck
  // curved front glass, drawn as three stepped slabs leaning back toward the staff side, and the flat top glass
  B(out, 'glass', cx, base + 0.3, -0.12, L - 0.1, 0.6, 0.05)
  B(out, 'glass', cx, base + 0.82, -0.4, L - 0.1, 0.5, 0.05)
  B(out, 'glass', cx, top - 0.18, -0.75, L - 0.1, 0.3, 0.05)
  B(out, 'glass', cx, top, -(0.8 + (d - 1.6) / 2), L - 0.1, 0.04, d - 1.6)
  for (let x = x0 + 4; x < x1 - 1; x += 4) B(out, 'rail', x, base + 0.75, -0.42, 0.05, 1.5, 0.05) // glass joints
  for (const ex of [x0 + 0.06, x1 - 0.06]) B(out, 'cabinet', ex, (top + 0.05) / 2, -d / 2, 0.12, top + 0.05, d) // end panels
  B(out, 'top', cx, base + 0.15, -d + 0.35, L - 0.2, 0.08, 0.6)          // staff-side work shelf
  return out
}

export function registerParts({ x0, x1, depth: d, height: h }) {
  const out = [], L = x1 - x0, X = f => x0 + L * f, Z = f => -d * f
  const ch = Math.max(2.4, h - 0.4), pl = 0.3, rh = Math.max(4.8, h + 1.6) // counter height, plinth, impulse-rack height
  const body = (a, b, za, zb, top = ch) => { // a stainless block on a dark plinth, with its top slab; a..b along x, za..zb fractions from the front
    B(out, 'plinth', (X(a) + X(b)) / 2, pl / 2, (Z(za) + Z(zb)) / 2, X(b) - X(a) - 0.12, pl, Z(za) - Z(zb) - 0.12)
    B(out, 'steel', (X(a) + X(b)) / 2, (top + pl) / 2 - 0.03, (Z(za) + Z(zb)) / 2, X(b) - X(a), top - pl - 0.06, Z(za) - Z(zb))
    B(out, 'top', (X(a) + X(b)) / 2, top - 0.03, (Z(za) + Z(zb)) / 2, X(b) - X(a) + 0.06, 0.06, Z(za) - Z(zb) + 0.06)
  }
  const grille = (a, b) => { // wire-grille front panel (customer side of the cashier's well and the packing section)
    B(out, 'well', (X(a) + X(b)) / 2, (ch + pl) / 2 - 0.1, 0.02, X(b) - X(a) - 0.2, ch - pl - 0.6, 0.02)
    for (let x = X(a) + 0.25; x < X(b) - 0.15; x += 0.3) B(out, 'wire', x, (ch + pl) / 2 - 0.1, 0.04, 0.03, ch - pl - 0.6, 0.03)
    B(out, 'rail', (X(a) + X(b)) / 2, ch - 0.45, 0.05, X(b) - X(a) - 0.2, 0.06, 0.05)
  }

  // impulse rack at the x0 end: corner posts, wire shelves facing out, and a divider panel behind it
  for (const x of [X(0) + 0.05, X(0.085) - 0.05]) for (const z of [Z(0.01), Z(0.99)]) B(out, 'rail', x, rh / 2, z, 0.07, rh, 0.07)
  for (let l = 0; l < 6; l++) { const y = 0.5 + l * ((rh - 1.0) / 5); B(out, 'shelf', X(0.0425), y, -d / 2, X(0.085) - X(0) - 0.1, 0.04, d - 0.15); B(out, 'lip', X(0) + 0.06, y + 0.12, -d / 2, 0.04, 0.24, d - 0.15) }
  B(out, 'steel', X(0.0925), (rh - 0.3) / 2, -d / 2, X(0.1) - X(0.085), rh - 0.3, d)

  body(0.1, 0.41, 0, 0.72)        // packing top (front-left), wire grille in front
  grille(0.1, 0.41)
  body(0.1, 0.8, 0.72, 1)         // the back strip under the conveyor
  B(out, 'belt', (X(0.17) + X(0.69)) / 2, ch + 0.02, Z(0.86), X(0.69) - X(0.17), 0.05, Z(0.76) - Z(0.96))
  for (const z of [Z(0.75), Z(0.97)]) B(out, 'rail', (X(0.17) + X(0.69)) / 2, ch + 0.08, z, X(0.69) - X(0.17), 0.1, 0.06)
  B(out, 'screen', (X(0.11) + X(0.165)) / 2, ch + 0.3, Z(0.86), X(0.165) - X(0.11), 0.6, 0.9)     // receipt printer at the belt's start
  B(out, 'screen', (X(0.11) + X(0.165)) / 2, ch + 0.22, Z(0.64), X(0.165) - X(0.11), 0.45, 0.8)   // bag dispenser
  // scanner / scale, with the customer monitor and PIN pad on poles behind it
  B(out, 'top', (X(0.69) + X(0.8)) / 2, ch + 0.06, (Z(0.62) + Z(0.8)) / 2, X(0.8) - X(0.69), 0.12, Z(0.62) - Z(0.8))
  B(out, 'screen', (X(0.69) + X(0.8)) / 2, ch + 0.13, (Z(0.62) + Z(0.8)) / 2, (X(0.8) - X(0.69)) * 0.45, 0.02, (Z(0.62) - Z(0.8)) * 0.55)
  B(out, 'darkpost', X(0.82), ch + 0.4, Z(0.92), 0.12, 0.8, 0.12)
  B(out, 'screen', X(0.82), ch + 1.15, Z(0.93), 1.3, 0.95, 0.1)                                       // customer display
  B(out, 'darkpost', X(0.89), ch + 0.35, Z(0.88), 0.08, 0.7, 0.08)
  B(out, 'screen', X(0.89), ch + 0.78, Z(0.88), 0.3, 0.12, 0.45)                                      // PIN pad
  // cashier's well: grille front, floor mat, POS PC, keyboard shelf, receipt printer, cashier monitor on a pole
  grille(0.41, 0.75)
  B(out, 'steel', X(0.41) + 0.04, (ch + pl) / 2, Z(0.36), 0.08, ch - pl, Z(0) - Z(0.72))              // side panel against the packing section
  B(out, 'plinth', (X(0.53) + X(0.76)) / 2, 0.02, Z(0.38), X(0.76) - X(0.53), 0.04, Z(0.08) - Z(0.68)) // anti-fatigue mat
  B(out, 'screen', (X(0.42) + X(0.48)) / 2, 0.55, Z(0.3), X(0.48) - X(0.42), 1.1, 1.4)                 // POS PC
  B(out, 'screen', (X(0.42) + X(0.47)) / 2, 1.45, Z(0.12), X(0.47) - X(0.42), 0.5, 0.6)                // receipt printer
  B(out, 'top', (X(0.45) + X(0.53)) / 2, 2.55, Z(0.3), X(0.53) - X(0.45), 0.05, 1.3)                  // keyboard shelf
  B(out, 'keys', (X(0.46) + X(0.52)) / 2, 2.6, Z(0.3), X(0.52) - X(0.46), 0.05, 1.1)                  // keyboard
  B(out, 'darkpost', X(0.46), (ch + 0.5) / 2, Z(0.5), 0.2, ch + 0.5, 0.2)                                // monitor pole
  B(out, 'screen', X(0.5), ch + 0.55, Z(0.5), 0.1, 0.9, 1.5)                                           // cashier monitor, facing into the well
  // bagging cabinet at the x1 end (set back from the front, leaving the way into the well), wire bag rack on top
  body(0.8, 1, 0.16, 1, ch + 0.15)
  for (const z of [Z(0.3), Z(0.72)]) {
    for (const x of [X(0.84), X(0.97)]) B(out, 'wire', x, ch + 0.15 + 0.4, z, 0.05, 0.8, 0.05)
    B(out, 'wire', (X(0.84) + X(0.97)) / 2, ch + 0.15 + 0.8, z, X(0.97) - X(0.84), 0.05, 0.05)
  }
  for (const x of [X(0.84), X(0.97)]) B(out, 'wire', x, ch + 0.15 + 0.05, (Z(0.3) + Z(0.72)) / 2, 0.05, 0.05, Z(0.3) - Z(0.72))
  return out
}

export const CASE_COLORS = { plinth: '#1f2937', darkbody: '#334155', well: '#f1f5f9', rail: '#94a3b8', glass: '#bae6fd', darkpost: '#1e293b', cabinet: '#f8fafc', top: '#cbd5e1', screen: '#111827', steel: '#d1d5db', belt: '#1f2937', wire: '#94a3b8', keys: '#f1f5f9', shelf: '#eef0f2', lip: '#cbd5e1' }
