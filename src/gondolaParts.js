import { GONDOLA } from './storeMap.js'

// The shape of one grocery gondola run as a plain list of boxes — no three.js here, so the detailed Store Map and the
// simple sketch-style map draw exactly the same shelving. Units are feet, in the fixture's LOCAL frame: the main run
// covers x0..x1, z = 0 is the face toward the parking lot and z = -depth the other face, the central backing sits at
// z = -depth/2. Each box is { x, y, z, w, h, d, role } (centre + size); role is one of
//   backing | shelf | lip | kick | post | bracket | product
// Products are only made when `rand` is given (the sketch map leaves them out).
//
// Layout (owner's sketch + store photos, 2026-10-24): 4 ft sections, shelves CONTINUOUS along the whole run (no side
// panels between sections — slim rear uprights every 4 ft with a bracket under each raised shelf), 2 ft deep each side
// of the backing, and an outward-facing shoulder at each short end GONDOLA.shoulderWidth wide, centred on the
// centreline, open sides, drawn OUTSIDE x0..x1 so the main run keeps its measured length. The shoulder's depth is not
// measured — GONDOLA.shoulderDrawDepth is only how it is drawn.

const round2 = n => Math.round(n * 100) / 100
const BACK = 0.04 // backing half-thickness

// Additional narrow side bays shown in the November 24 store photos, immediately
// before both end shoulders. The ten existing 4 ft sections stay intact.
export const GONDOLA_SIDE_BAY = 2.5
export const hasGondolaSideBay = id => /^flr_aisle[123]$/.test(id || '')

// base deck + three shelves above it, the top one leaving ~1.25 ft for product
export function gondolaShelfTops(h) {
  const base = 0.5, top = Math.max(base + 0.9, h - 1.25), n = 3
  return [base, ...Array.from({ length: n }, (_, i) => round2(base + ((top - base) * (i + 1)) / n))]
}

export function gondolaParts({ id, x0, x1, depth: d, height: h }, { rand = null } = {}) {
  const zc = -d / 2, half = d / 2
  const tops = gondolaShelfTops(h)
  const parts = []
  const box = (role, w, bh, bd, x, y, z) => parts.push({ role, x, y, z, w, h: bh, d: bd })

  // Shelves (+ products) for one face. `along` = the axis the shelf runs on ('x' main run, 'z' shoulder); the shelves
  // reach from the backing (at `wall`, on the other axis) outward by `reach` in direction `dir`.
  function face({ along, from, to, wall, dir, reach, shelfTops = tops }) {
    const len = to - from, mid = (from + to) / 2, depth = reach - BACK, cOut = wall + dir * (BACK + depth / 2)
    const put = (role, a, y, o, w, bh, bd) => parts.push(along === 'x' ? { role, x: a, y, z: o, w, h: bh, d: bd } : { role, x: o, y, z: a, w: bd, h: bh, d: w })
    put('kick', mid, 0.22, wall + dir * (reach - 0.04), len, 0.44, 0.05) // kick plate under the base deck
    shelfTops.forEach((t, li) => {
      put('shelf', mid, t - 0.03, cOut, len, 0.06, depth) // the shelf board, one piece the whole length
      put('lip', mid, t - 0.05, wall + dir * (reach - 0.02), len, li ? 0.14 : 0.1, 0.04) // price channel along the front edge
      if (!rand) return
      // product standing ON the board: bottoms at the shelf top, heights kept under the next shelf
      const maxH = li < shelfTops.length - 1 ? Math.min(1.1, shelfTops[li + 1] - t - 0.22) : 1.1
      let a = from + 0.12
      while (a < to - 0.3) {
        const w = 0.22 + rand() * 0.38, ph = Math.max(0.3, Math.min(maxH, 0.35 + rand() * 0.6)) // can/box/jar-sized facings
        if (a + w > to - 0.1) break
        put('product', a + w / 2, t + ph / 2, wall + dir * (BACK + 0.06 + depth * 0.42), w, ph, depth * 0.8)
        a += w + 0.03 + rand() * 0.05
      }
    })
  }
  // A visibly separate, shallower 2.5 ft bay on each long face. Five shelf
  // levels and full-height end panels distinguish it from the main run.
  // Depth is a visual estimate from the photos, not an additional measurement.
  const extra = hasGondolaSideBay(id) ? GONDOLA_SIDE_BAY : 0
  if (extra) {
    const reach = half * 0.72
    const bayTops = Array.from({ length: 5 }, (_, i) => 0.5 + i * (h - 1.4) / 4)
    for (const [from, to] of [[x0 - extra, x0], [x1, x1 + extra]]) {
      box('backing', extra, h - 0.15, BACK * 2, (from + to) / 2, (h - 0.15) / 2 + 0.05, zc)
      for (const dir of [1, -1]) {
        face({ along: 'x', from: from + 0.08, to: to - 0.08, wall: zc, dir, reach, shelfTops: bayTops })
        for (const x of [from + 0.04, to - 0.04]) box('backing', 0.08, h, reach, x, h / 2, zc + dir * reach / 2)
      }
    }
  }

  // central backing (thin, full length) and the main run's two long faces
  box('backing', x1 - x0, h - 0.15, BACK * 2, (x0 + x1) / 2, (h - 0.15) / 2 + 0.05, zc)
  for (const dir of [1, -1]) face({ along: 'x', from: x0, to: x1, wall: zc, dir, reach: half })
  // slim rear uprights on every section line, with a bracket under each raised shelf on both faces
  const posts = []
  for (let x = x0; x <= x1 + 0.01; x += GONDOLA.section) posts.push(Math.min(x1 - 0.05, Math.max(x0 + 0.05, x)))
  for (const x of posts) {
    box('post', 0.1, h + 0.2, BACK * 2 + 0.1, x, (h + 0.2) / 2, zc)
    for (const dir of [1, -1]) for (const t of tops.slice(1)) box('bracket', 0.04, 0.2, half * 0.8, x, t - 0.16, zc + dir * (BACK + half * 0.4))
  }
  // shoulders: at each short end a backing across the aisle centreline, shelves facing OUT, open sides
  const sw = GONDOLA.shoulderWidth, sd = GONDOLA.shoulderDrawDepth
  for (const [xEnd, dir] of [[x0 - extra, -1], [x1 + extra, 1]]) {
    const xb = xEnd + dir * BACK
    box('backing', BACK * 2, h - 0.15, sw, xb, (h - 0.15) / 2 + 0.05, zc)
    face({ along: 'z', from: zc - sw / 2, to: zc + sw / 2, wall: xb, dir, reach: sd })
    for (const z of [zc - sw / 2 + 0.05, zc, zc + sw / 2 - 0.05]) {
      box('post', BACK * 2 + 0.1, h + 0.2, 0.1, xb, (h + 0.2) / 2, z)
      for (const t of tops.slice(1)) box('bracket', sd * 0.8, 0.2, 0.04, xb + dir * (BACK + sd * 0.4), t - 0.16, z)
    }
  }
  return parts
}
