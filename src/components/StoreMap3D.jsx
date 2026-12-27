import { useEffect, useRef, useMemo, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { layoutWall, FIXTURE_KINDS, FLOOR_KINDS, PARKING, GONDOLA } from '../storeMap.js'
import { allMapObjects, objectBounds, objectSource, zoneLabel } from '../mapObjects.js'
import { PARKING_TYPE_LABELS, isInteractiveType } from '../mapObjectTypes.js'
import { buildMapObjects, buildTaskMarkers } from '../mapObjectMeshes.js'
import { gondolaParts } from '../gondolaParts.js'
import { diningRoomParts, openShelfParts, iceCreamParts, DINING_COLORS } from '../diningParts.js'
import { meatBunkerParts, serviceCaseParts, registerParts, CASE_COLORS } from '../caseParts.js'
import { createEditController } from '../mapEditControls.js'
import { createMeasureOverlay } from '../mapMeasure3D.js'
import { layerOfObject, LAYER_IDS } from '../mapLayers.js'
import { isTaskSelectId, taskSelectId } from '../mapTasks.js'
import { buildColliders, exteriorWallColliders } from '../mapCollision.js'
import { fixtureFrontFace } from '../storeLocations.js'
import { createPlayerController, SHOW_COLLIDERS } from '../playerController.js'
import { spawnPoint, DEFAULT_SPAWN_ID } from '../mapSpawnPoints.js'
import WalkModeOverlay from './WalkModeOverlay.jsx'
import { VOUCHER_FONT_STACK } from '../voucherLayout.js'

// The 3D store. Units are FEET. The wall being mapped runs along the X axis at z = 0 and faces the
// parking lot (+z); the building's interior is behind it (−z). X grows to the right as seen from the
// parking lot. Everything is plain boxes — light enough for a phone or a store tablet.

const PRODUCT_COLORS = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7', '#ec4899', '#eab308', '#14b8a6', '#f97316', '#84cc16']
const DAIRY_COLORS = ['#f8fafc', '#fde68a', '#bfdbfe', '#fecaca', '#e2e8f0']
const WATER_COLORS = ['#38bdf8', '#0ea5e9', '#7dd3fc', '#60a5fa']
const PRODUCE_COLORS = ['#22c55e', '#16a34a', '#84cc16', '#f97316', '#ef4444', '#facc15', '#a3e635']
const FROZEN_COLORS = ['#f8fafc', '#93c5fd', '#fca5a5', '#fde68a', '#86efac', '#fdba74']
const BREAD_COLORS = ['#d6a35c', '#c68a3f', '#e8c48a', '#b9772f']
const BULK_COLORS = ['#f5f0e1', '#faf6ea', '#e8dcc0', '#d9c48f', '#f0e6d2'] // rice/flour/semolina — pale grain tones

function rng(seedText) {
  let h = 1779033703 ^ String(seedText).length
  for (let i = 0; i < String(seedText).length; i++) { h = Math.imul(h ^ String(seedText).charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19) }
  let a = h >>> 0
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

const boxGeo = new THREE.BoxGeometry(1, 1, 1)

// One InstancedMesh of coloured boxes — how products, cases and loaves are drawn cheaply.
function instancedBoxes(items, materialProps = {}) {
  const mesh = new THREE.InstancedMesh(boxGeo, new THREE.MeshStandardMaterial({ roughness: 0.75, metalness: 0.02, ...materialProps }), Math.max(1, items.length))
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), c = new THREE.Color()
  items.forEach((it, i) => {
    m.compose(new THREE.Vector3(it.x, it.y, it.z), q, new THREE.Vector3(it.w, it.h, it.d))
    mesh.setMatrixAt(i, m); mesh.setColorAt(i, c.set(it.color))
  })
  mesh.count = items.length
  mesh.instanceMatrix.needsUpdate = true
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  mesh.castShadow = true; mesh.receiveShadow = true
  return mesh
}
function solid(w, h, d, x, y, z, color, opts = {}) {
  const mesh = new THREE.Mesh(boxGeo, new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.05, ...opts }))
  mesh.scale.set(w, h, d); mesh.position.set(x, y, z)
  mesh.castShadow = !opts.transparent; mesh.receiveShadow = true
  return mesh
}

// Canvas text → sprite. The canvas uses the same multilingual font stack as the voucher designer.
function makeLabel(title, subtitle, { accent = '#111827', movable = false, estimate = false } = {}) {
  const W = 640, H = 200
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H
  const g = canvas.getContext('2d')
  g.fillStyle = 'rgba(255,255,255,0.94)'; g.strokeStyle = accent; g.lineWidth = 8
  const r = 26; g.beginPath(); g.moveTo(r, 4); g.arcTo(W - 4, 4, W - 4, H - 4, r); g.arcTo(W - 4, H - 4, 4, H - 4, r); g.arcTo(4, H - 4, 4, 4, r); g.arcTo(4, 4, W - 4, 4, r); g.closePath(); g.fill(); g.stroke()
  g.fillStyle = '#111827'; g.textAlign = 'center'; g.textBaseline = 'middle'
  let size = 74
  g.font = `700 ${size}px ${VOUCHER_FONT_STACK}`
  while (g.measureText(title).width > W - 60 && size > 28) { size -= 4; g.font = `700 ${size}px ${VOUCHER_FONT_STACK}` }
  g.fillText(title, W / 2, subtitle ? 76 : H / 2)
  if (subtitle) { g.fillStyle = movable ? '#b45309' : '#475569'; g.font = `600 44px ${VOUCHER_FONT_STACK}`; let t = subtitle; while (g.measureText(t).width > W - 60 && t.length > 4) t = t.slice(0, -2); g.fillText(t === subtitle ? t : `${t}…`, W / 2, 142) }
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }))
  sprite.renderOrder = 10
  sprite.userData.isLabel = true
  return sprite
}

// A run of vertical glass reach-in doors — a lit interior, shelf bands with small stacked product (cans/bottles, dense
// rather than sparse), a steel frame between doors and a handle. Shared by the 5-door reach-in 'freezer' and the big
// 'walkin' door wall, since both are the same kind of unit at different scales (matches the real glass-door coolers the
// store uses — bright lit interior, product visible on shelves behind the glass, stainless frame).
function buildGlassDoorRun(grp, { x0, doors, doorWidth, doorHeight, yBase, depth, rand, solid, instancedBoxes }) {
  const zFace = 0.06, shelfLevels = 4, zBack = -depth + 0.14 // thin lit backdrop recessed at the very back — never overlaps the shelves/product in front of it (an earlier version made this a thick opaque block sitting on top of the shelf bands, which hid them)
  const stock = []
  for (let i = 0; i < doors; i++) {
    const dx0 = x0 + doorWidth * i, dxc = dx0 + doorWidth / 2
    grp.add(solid(doorWidth - 0.16, doorHeight - 0.12, 0.1, dxc, yBase + doorHeight / 2, zBack, '#f1f5f9', { emissive: '#dbeafe', emissiveIntensity: 0.55, roughness: 1 })) // lit back panel
    for (let l = 0; l < shelfLevels; l++) {
      const y = yBase + 0.35 + (l * (doorHeight - 0.7)) / (shelfLevels - 1)
      grp.add(solid(doorWidth - 0.22, 0.05, depth * 0.6, dxc, y, zFace - depth * 0.4, '#e2e8f0')) // shelf band
      let x = dx0 + 0.14
      while (x < dx0 + doorWidth - 0.14) {
        const w = 0.3 + rand() * 0.16
        if (x + w > dx0 + doorWidth - 0.12) break
        stock.push({ x: x + w / 2, y: y + 0.06 + 0.26, z: zFace - depth * 0.3, w, h: 0.46 + rand() * 0.16, d: depth * 0.32, color: FROZEN_COLORS[Math.floor(rand() * FROZEN_COLORS.length)] })
        x += w + 0.06
      }
    }
    grp.add(solid(doorWidth - 0.1, doorHeight, 0.05, dxc, yBase + doorHeight / 2, zFace, '#bae6fd', { transparent: true, opacity: 0.22, roughness: 0.05, metalness: 0.15 })) // glass
    grp.add(solid(0.09, doorHeight, 0.1, dx0, yBase + doorHeight / 2, zFace, '#334155')) // frame
    grp.add(solid(0.07, doorHeight * 0.5, 0.09, dx0 + doorWidth * 0.85, yBase + doorHeight / 2, zFace + 0.05, '#0f172a')) // handle
  }
  grp.add(solid(0.09, doorHeight, 0.1, x0 + doors * doorWidth, yBase + doorHeight / 2, zFace, '#334155')) // right-end frame
  grp.add(instancedBoxes(stock))
}

// A grocery gondola run — the shape comes from gondolaParts.js (shared with the simple sketch map); here it gets the
// metal look (one instanced mesh for all the steel) and coloured product on the shelves.
const GONDOLA_METAL = { backing: '#dfe3e8', shelf: '#eef0f2', lip: '#a3a9b1', kick: '#c9ced5', post: '#7b828c', bracket: '#7b828c' }
function buildGondola(grp, item, d, h, rand) {
  const parts = gondolaParts({ id: item.id, x0: item.x0, x1: item.x1, depth: d, height: h }, { rand })
  const metal = [], products = []
  for (const p of parts) {
    if (p.role === 'product') products.push({ ...p, color: PRODUCT_COLORS[Math.floor(rand() * PRODUCT_COLORS.length)] })
    else metal.push({ ...p, color: GONDOLA_METAL[p.role] })
  }
  grp.add(instancedBoxes(metal, { metalness: 0.45, roughness: 0.42 }))
  grp.add(instancedBoxes(products))
}

// A fixture given as a shared part list (diningParts.js / caseParts.js): solid parts as one instanced mesh, glass as a
// second, see-through one. `extra` = coloured product boxes to add (meat trays, kulfi boxes…).
function addParts(grp, parts, colors, extra = []) {
  const solidParts = [], glassParts = []
  for (const p of parts) (p.role === 'glass' ? glassParts : solidParts).push({ ...p, color: colors[p.role] || '#cbd5e1' })
  grp.add(instancedBoxes(solidParts, { roughness: 0.6, metalness: 0.15 }))
  if (glassParts.length) { const g = instancedBoxes(glassParts, { transparent: true, opacity: 0.28, roughness: 0.05, metalness: 0.2, depthWrite: false }); g.castShadow = false; grp.add(g) }
  if (extra.length) grp.add(instancedBoxes(extra))
}

// ── Fixtures ────────────────────────────────────────────────────────────────
function buildFixture(item) {
  const kind = FIXTURE_KINDS[item.kind] || FLOOR_KINDS[item.kind] || FIXTURE_KINDS.shelf
  const len = Math.max(0.5, item.length - 0.2)
  const cx = item.cx
  const rand = rng(item.id)
  const grp = new THREE.Group()
  grp.userData.segId = item.id
  const d = item.depth ?? kind.depth, h = item.height ?? kind.height // floor fixtures carry their own size
  grp.userData.bounds = { x0: item.x0, x1: item.x1, depth: d, height: h }

  if (item.kind === 'shelf' || item.kind === 'doubleshelf') {
    const backToBack = item.kind === 'doubleshelf'
    grp.add(solid(len, h, 0.12, cx, h / 2, backToBack ? -d / 2 : -0.06, '#8b5e34')) // back panel (the middle, for back to back)
    const levels = 5
    const products = []
    for (let l = 0; l < levels; l++) {
      const y = (h * l) / levels + 0.3
      grp.add(solid(len, 0.14, d, cx, y, -d / 2, '#d4a373'))
      let x = item.x0 + 0.3
      while (x < item.x1 - 1) {
        const w = 0.6 + rand() * 0.9, ph = 0.55 + rand() * 0.6
        if (x + w > item.x1 - 0.2) break
        const color = PRODUCT_COLORS[Math.floor(rand() * PRODUCT_COLORS.length)]
        for (const z of backToBack ? [-d * 0.25, -d * 0.75] : [-d / 2 - 0.05]) products.push({ x: x + w / 2, y: y + 0.07 + ph / 2, z, w, h: ph, d: d * (backToBack ? 0.36 : 0.72), color })
        x += w + 0.08 + rand() * 0.15
      }
    }
    grp.add(instancedBoxes(products))
    for (let x = item.x0 + 0.1; x <= item.x1 - 0.05; x += 4) grp.add(solid(0.14, h, d, x, h / 2, -d / 2, '#7c4a1e')) // uprights
  } else if (item.kind === 'gondola') {
    buildGondola(grp, item, d, h, rand)
  } else if (item.kind === 'bunker') {
    // the meat bunker (owner's drawing): open-top dark island, glass guards, centre divider, compartment end section, meat trays in the wells
    const bh = Math.max(1.8, h - 0.9), trays = []
    for (const zc of [-d * 0.27, -d * 0.73]) {
      let x = item.x0 + 0.3
      while (x < item.x1 - Math.min(3, len * 0.25) - 0.4) { const w = 0.55 + rand() * 0.35; trays.push({ x: x + w / 2, y: bh - 0.45, z: zc, w, h: 0.14, d: d * 0.32, color: ['#b91c1c', '#dc2626', '#991b1b', '#f87171'][Math.floor(rand() * 4)] }); x += w + 0.08 }
    }
    addParts(grp, meatBunkerParts({ x0: item.x0, x1: item.x1, depth: d, height: h }), CASE_COLORS, trays)
  } else if (item.kind === 'servicecase') {
    // the meat counter (owner's drawing): long white case, curved glass front, cuts on the display deck
    const base = Math.max(1.8, h - 1.6), cuts = []
    let x = item.x0 + 0.4
    while (x < item.x1 - 0.6) { const w = 0.6 + rand() * 0.5; cuts.push({ x: x + w / 2, y: base + 0.12, z: -d / 2 - 0.1, w, h: 0.12, d: d * 0.45, color: ['#b91c1c', '#dc2626', '#f87171', '#fca5a5', '#fde68a'][Math.floor(rand() * 5)] }); x += w + 0.12 }
    addParts(grp, serviceCaseParts({ x0: item.x0, x1: item.x1, depth: d, height: h }), CASE_COLORS, cuts)
  } else if (item.kind === 'register') {
    addParts(grp, registerParts({ x0: item.x0, x1: item.x1, depth: d, height: h }), CASE_COLORS)
  } else if (item.kind === 'dining') {
    addParts(grp, diningRoomParts({ x0: item.x0, x1: item.x1, depth: d, height: h }), DINING_COLORS)
  } else if (item.kind === 'openshelf') {
    const parts = openShelfParts({ x0: item.x0, x1: item.x1, depth: d, height: h }), stock = []
    for (const p of parts) if (p.role === 'shelf') {
      let x = p.x - p.w / 2 + 0.1
      while (x < p.x + p.w / 2 - 0.35) { const w = 0.25 + rand() * 0.35, ph = 0.35 + rand() * 0.6; if (x + w > p.x + p.w / 2 - 0.08) break; stock.push({ x: x + w / 2, y: p.y + 0.04 + ph / 2, z: p.z, w, h: ph, d: p.d * 0.75, color: PRODUCT_COLORS[Math.floor(rand() * PRODUCT_COLORS.length)] }); x += w + 0.05 }
    }
    addParts(grp, parts, DINING_COLORS, stock)
  } else if (item.kind === 'icecream') {
    const cab = Math.max(1.8, h - 0.45), boxes = []
    for (let i = 0; i < 4; i++) for (const zc of [-d * 0.3, -d * 0.7]) boxes.push({ x: item.x0 + (len * (i + 0.5)) / 4, y: cab - 0.32, z: zc, w: len / 4 - 0.3, h: 0.3, d: d * 0.32, color: ['#fde68a', '#fbcfe8', '#bbf7d0', '#fed7aa'][Math.floor(rand() * 4)] })
    addParts(grp, iceCreamParts({ x0: item.x0, x1: item.x1, depth: d, height: h }), DINING_COLORS, boxes)
  } else if (item.kind === 'cooler') {
    grp.add(solid(len, h, d, cx, h / 2, -d / 2, '#e2e8f0'))                       // cabinet
    grp.add(solid(len, 0.5, d + 0.2, cx, h + 0.25, -d / 2, '#94a3b8'))          // canopy
    const products = []
    const palette = /produce|vegetable|fruit/i.test(item.name) ? PRODUCE_COLORS : DAIRY_COLORS // greens/oranges for produce, whites/yellows for dairy
    for (let l = 0; l < 4; l++) {
      const y = 0.9 + l * 1.4
      let x = item.x0 + 0.4
      while (x < item.x1 - 0.8) {
        const w = 0.5 + rand() * 0.5
        products.push({ x: x + w / 2, y: y + 0.35, z: -d / 2 + 0.35, w, h: 0.7 + rand() * 0.25, d: d * 0.6, color: palette[Math.floor(rand() * palette.length)] })
        x += w + 0.1
      }
    }
    grp.add(instancedBoxes(products))
    grp.add(solid(len, h - 0.6, 0.06, cx, h / 2 + 0.05, 0.05, '#bae6fd', { transparent: true, opacity: 0.28, roughness: 0.1 })) // glass fronts
    for (let x = item.x0; x <= item.x1 + 0.01; x += 2.6) grp.add(solid(0.09, h - 0.5, 0.12, x, h / 2, 0.06, '#334155')) // door frames
  } else if (item.kind === 'floor') {
    const cases = []
    const rows = 2, colW = 2.15, rowD = (d - 0.4) / rows
    const cols = Math.max(1, Math.floor(len / colW))
    const start = item.x0 + (item.length - cols * colW) / 2
    for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) {
      const layers = 2 + Math.floor(rand() * 2)
      const isWater = (c + r) % 2 === 0
      grp.add(solid(colW - 0.1, 0.3, rowD - 0.1, start + c * colW + colW / 2, 0.15, -0.2 - rowD * r - rowD / 2, '#a16207')) // pallet
      for (let y = 0; y < layers; y++) cases.push({ x: start + c * colW + colW / 2, y: 0.3 + y * 1.0 + 0.5, z: -0.2 - rowD * r - rowD / 2, w: colW - 0.2, h: 0.95, d: rowD - 0.2, color: (isWater ? WATER_COLORS : PRODUCT_COLORS)[Math.floor(rand() * (isWater ? WATER_COLORS : PRODUCT_COLORS).length)] })
    }
    grp.add(instancedBoxes(cases))
  } else if (item.kind === 'rack') {
    const loaves = []
    for (let l = 0; l < 3; l++) {
      grp.add(solid(len, 0.1, d, cx, 0.9 + l * 1.5, -d / 2 - 0.6, '#9ca3af'))
      let x = item.x0 + 0.4
      while (x < item.x1 - 1) { const w = 0.7 + rand() * 0.5; loaves.push({ x: x + w / 2, y: 0.9 + l * 1.5 + 0.35, z: -d / 2 - 0.6, w, h: 0.55, d: d * 0.7, color: BREAD_COLORS[Math.floor(rand() * BREAD_COLORS.length)] }); x += w + 0.12 }
    }
    grp.add(instancedBoxes(loaves))
    for (let x = item.x0 + 0.2; x <= item.x1 - 0.1; x += Math.max(2, item.length / 3)) grp.add(solid(0.12, h, d, x, h / 2, -d / 2 - 0.6, '#6b7280'))
    for (const x of [item.x0 + 0.5, item.x1 - 0.5]) for (const z of [-0.5, -d - 0.4]) { const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.15, 12), new THREE.MeshStandardMaterial({ color: '#1f2937' })); wheel.rotation.z = Math.PI / 2; wheel.position.set(x, 0.22, z); grp.add(wheel) }
    // amber footprint on the floor: this one gets moved
    const pts = [[item.x0, 0.6], [item.x1, 0.6], [item.x1, -d - 1], [item.x0, -d - 1], [item.x0, 0.6]].map(([x, z]) => new THREE.Vector3(x, 0.03, z))
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: '#f59e0b', dashSize: 0.8, gapSize: 0.5 }))
    line.computeLineDistances(); grp.add(line)
    grp.userData.bounds.depth = d + 1
  } else if (item.kind === 'scoopbin') {
    // Bulk gravity-bin rack (rice/flour) — a green frame with tiered bins, each tier's front face raked down and out like the real gravity-bin display
    const tiers = 6
    grp.add(solid(len, h, 0.14, cx, h / 2, -0.07, '#15803d')) // back frame
    const fill = []
    for (let t = 0; t < tiers; t++) {
      const y = h - 0.35 - (t * (h - 0.6)) / (tiers - 1)
      const binD = d * 0.85
      grp.add(solid(len - 0.1, 0.04, binD, cx, y, -binD / 2, '#166534')) // bin floor
      const face = solid(len - 0.1, 0.32, 0.04, cx, y - 0.14, -binD * 0.94, '#22c55e', { metalness: 0.15, roughness: 0.5 })
      face.rotation.x = -0.55
      grp.add(face) // angled scoop face
      let x = item.x0 + 0.25
      while (x < item.x1 - 0.25) {
        const w = 0.9 + rand() * 0.8
        if (x + w > item.x1 - 0.15) break
        fill.push({ x: x + w / 2, y: y - 0.02, z: -binD * 0.5, w, h: 0.08, d: binD * 0.75, color: BULK_COLORS[Math.floor(rand() * BULK_COLORS.length)] })
        x += w + 0.15
      }
    }
    grp.add(instancedBoxes(fill))
    for (const ex of [item.x0 + 0.06, item.x1 - 0.06]) grp.add(solid(0.16, h, 0.14, ex, h / 2, -0.07, '#166534')) // end posts
  } else if (item.kind === 'door') {
    const entrance = item.door !== 'exit'
    const glass = entrance ? '#86efac' : '#fca5a5'
    grp.add(solid(0.35, h, 0.7, item.x0 + 0.17, h / 2, 0.1, '#374151'))
    grp.add(solid(0.35, h, 0.7, item.x1 - 0.17, h / 2, 0.1, '#374151'))
    grp.add(solid(item.length, 0.5, 0.7, cx, h + 0.25, 0.1, '#374151'))
    const panels = Math.max(2, Math.round(item.length / 3.5))
    const pw = (item.length - 0.7) / panels
    for (let i = 0; i < panels; i++) grp.add(solid(pw - 0.08, h - 0.4, 0.08, item.x0 + 0.35 + pw * i + pw / 2, h / 2 - 0.05, 0.12 + (i % 2) * 0.12, glass, { transparent: true, opacity: 0.4, roughness: 0.05 }))
    grp.add(solid(item.length + 3, 0.04, 5, cx, 0.02, 2.6, entrance ? '#15803d' : '#b91c1c', { transparent: true, opacity: 0.55 })) // mat outside
    grp.userData.bounds.depth = 0.9
  } else if (item.kind === 'freezer') {
    // reach-in freezer: cabinet + a run of lit glass doors on the open (+z) side, stainless header and kickplate
    grp.add(solid(len, h, d, cx, h / 2, -d / 2, '#dbeafe'))
    grp.add(solid(len, 0.4, d + 0.18, cx, h + 0.2, -d / 2, '#cbd5e1', { metalness: 0.45, roughness: 0.3 }))   // stainless header
    grp.add(solid(len, 0.3, d + 0.18, cx, 0.15, -d / 2, '#94a3b8', { metalness: 0.3, roughness: 0.4 }))        // stainless kickplate
    const doors = Math.max(1, item.doors || Math.round(item.length / 3))
    const dw = len / doors
    buildGlassDoorRun(grp, { x0: item.x0, doors, doorWidth: dw, doorHeight: h - 0.75, yBase: 0.35, depth: d, rand, solid, instancedBoxes })
  } else if (item.kind === 'counter') {
    grp.add(solid(len, h - 1.3, d, cx, (h - 1.3) / 2, -d / 2, '#cbd5e1'))                                         // stainless base
    grp.add(solid(len, 0.15, d + 0.2, cx, h - 1.3, -d / 2, '#64748b'))                                          // counter top
    const trays = []
    let x = item.x0 + 0.3
    while (x < item.x1 - 0.8) { const w = 0.9 + rand() * 0.7; trays.push({ x: x + w / 2, y: h - 1.05, z: -d / 2 + 0.2, w, h: 0.35, d: d * 0.5, color: PRODUCT_COLORS[Math.floor(rand() * PRODUCT_COLORS.length)] }); x += w + 0.15 }
    grp.add(instancedBoxes(trays))
    grp.add(solid(len, 1.1, d * 0.75, cx, h - 0.55, -d / 2 + 0.1, '#e0f2fe', { transparent: true, opacity: 0.3, roughness: 0.1 })) // glass display
  } else if (item.kind === 'walkin') {
    grp.add(solid(len, h, d, cx, h / 2, -d / 2, '#e2e8f0'))
    const doors = Math.max(0, item.doors || 0)
    if (doors > 0) {
      // a long wall of lit glass freezer doors along the front, same style as the reach-in 'freezer' unit, just more of them
      const dw = len / doors, dh = Math.min(h - 1.4, 7)
      grp.add(solid(len, 0.35, Math.min(d, 3.5) + 0.18, cx, dh + 0.5, -Math.min(d, 3.5) / 2, '#cbd5e1', { metalness: 0.45, roughness: 0.3 })) // stainless header above the doors
      buildGlassDoorRun(grp, { x0: item.x0, doors, doorWidth: dw, doorHeight: dh, yBase: 0.3, depth: Math.min(d, 3.5), rand, solid, instancedBoxes })
    } else {
      const dx = item.x0 + Math.min(Math.max(2, len / 2), len - 2)
      grp.add(solid(3.4, 7, 0.14, dx, 3.5, 0.07, '#94a3b8'))                                                      // single insulated door
      grp.add(solid(3.7, 0.3, 0.2, dx, 7.15, 0.09, '#475569'))
    }
  } else if (item.kind === 'placeholder') {
    // a stand-in until photos arrive: see-through box with a dashed outline
    grp.add(solid(len, h, d, cx, h / 2, -d / 2, '#9ca3af', { transparent: true, opacity: 0.3 }))
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(len, h, d)), new THREE.LineDashedMaterial({ color: '#6b7280', dashSize: 0.6, gapSize: 0.4 }))
    edges.computeLineDistances(); edges.position.set(cx, h / 2, -d / 2); grp.add(edges)
  } else if (item.kind === 'box') {
    grp.add(solid(len, h, d, cx, h / 2, -d / 2, '#a78bfa'))
  }
  return grp
}

function labelPosition(item) {
  const kind = FIXTURE_KINDS[item.kind] || FIXTURE_KINDS.shelf
  const y = (item.kind === 'door' ? kind.height + 0.5 : kind.height + 0.6) + 1.7
  return new THREE.Vector3(item.cx, y, item.kind === 'door' ? 0 : -(item.depth ?? kind.depth) / 2)
}

// The sign on the dark band and the striped awnings, drawn to match the real storefront.
function makeSignTexture(text) {
  const W = 2048, H = 200
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H
  const g = canvas.getContext('2d')
  g.fillStyle = '#f8fafc'; g.textAlign = 'center'; g.textBaseline = 'middle'
  let size = 120
  g.font = '600 ' + size + 'px ' + VOUCHER_FONT_STACK
  while (g.measureText(text).width > W - 120 && size > 40) { size -= 6; g.font = '600 ' + size + 'px ' + VOUCHER_FONT_STACK }
  g.fillText(text, W / 2, H / 2 + 6)
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4
  return tex
}
function makeAwningTexture() {
  const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 64
  const g = canvas.getContext('2d')
  for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? '#f3f4f6' : '#4b5563'; g.fillRect(i * 32, 0, 32, 64) }
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function makeHatchTexture() {
  const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 256
  const g = canvas.getContext('2d')
  g.fillStyle = '#3b6ea8'; g.fillRect(0, 0, 64, 256)
  g.strokeStyle = '#f8fafc'; g.lineWidth = 5
  for (let y = -64; y < 320; y += 32) { g.beginPath(); g.moveTo(0, y + 64); g.lineTo(64, y); g.stroke() }
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

// Parking-lot scenery: the hatched access aisles and the planted islands. The stalls themselves (lines, tints, picking) are
// map objects P001… drawn by mapObjectMeshes.js.
function buildParking() {
  const g = new THREE.Group(); g.userData.isParking = true
  const hatchMat = new THREE.MeshStandardMaterial({ map: makeHatchTexture(), roughness: 0.9 })
  const flat = (mat, x0, x1, z0, z1) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), mat); m.rotation.x = -Math.PI / 2; m.position.set((x0 + x1) / 2, 0.012, (z0 + z1) / 2); m.receiveShadow = true; g.add(m) }
  for (const row of PARKING.rows) {
    const x = row.dir === 'x'
    for (const run of row.runs) if (run.hatch) { x ? flat(hatchMat, run.from, run.to, row.at, row.at + row.depth) : flat(hatchMat, row.at, row.at + row.depth, run.from, run.to) }
  }
  for (const i of PARKING.islands) {
    const w = i.x1 - i.x0, d = i.z1 - i.z0, cx = (i.x0 + i.x1) / 2, cz = (i.z0 + i.z1) / 2
    g.add(solid(w, 0.5, d, cx, 0.25, cz, '#d6d3d1'))                                   // curb
    g.add(solid(Math.max(0.5, w - 1.2), 0.56, Math.max(0.5, d - 1.2), cx, 0.28, cz, '#4d7c3a'))  // planting
    const trees = Math.max(1, Math.round(d / 14))
    for (let t = 0; t < trees; t++) {
      const tz = i.z0 + (d * (t + 0.5)) / trees
      const crown = new THREE.Mesh(new THREE.SphereGeometry(Math.min(2.6, w * 0.32), 10, 8), new THREE.MeshStandardMaterial({ color: '#2f6b32', roughness: 1 }))
      crown.position.set(cx, 3.1, tz); crown.castShadow = true; g.add(crown)
      g.add(solid(0.35, 2.6, 0.35, cx, 1.3, tz, '#6b4423'))
    }
  }
  return g
}

// ── The scene ───────────────────────────────────────────────────────────────
function buildWorld(map, wallModeIn, walking = false, opts = {}) {
  const wallMode = walking ? 'solid' : wallModeIn // walking inside: every wall is solid
  const world = new THREE.Group()
  const { items } = layoutWall(map)
  const L = map.building.length, D = map.building.depth, WH = map.building.wallHeight
  const objects = opts.objects || allMapObjects(map)
  const objById = new Map(objects.map(o => [o.id, o]))
  // Everything a layer can switch off is tagged and remembered: node.userData.layer + baseVisible (its own visibility without layers).
  const layered = [], nodes = new Map()
  const tag = (node, layer) => { node.userData.layer = layer; node.userData.baseVisible = node.visible !== false; layered.push(node); return node }
  const layerFor = id => layerOfObject(objById.get(id))

  // floor + parking lot
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(L, D), new THREE.MeshStandardMaterial({ color: '#f1f5f9', roughness: 0.95 }))
  floor.rotation.x = -Math.PI / 2; floor.position.set(L / 2, 0, -D / 2); floor.receiveShadow = true; world.add(tag(floor, 'building'))
  const asphalt = (x0, x1, z0, z1) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), new THREE.MeshStandardMaterial({ color: '#475569', roughness: 1 }))
    m.rotation.x = -Math.PI / 2; m.position.set((x0 + x1) / 2, -0.02, (z0 + z1) / 2); m.receiveShadow = true; world.add(tag(m, 'parking'))
  }
  asphalt(-62, L + 60, 0.7, 152)   // the lot in front of the store
  asphalt(-62, -0.5, -72, 0.7)     // the strip beside the building's left end
  world.add(tag(solid(L + 10, 0.06, 10.3, L / 2 + 5, 0.0, 5.85, '#cbd5e1'), 'parking'))     // sidewalk along the wall
  world.add(tag(solid(62, 0.06, 7, -31, 0.0, 9.5, '#cbd5e1'), 'parking'))                    // walkway from the left-end lot to the sidewalk
  world.add(tag(buildParking(), 'parking'))
  const stallCount = objects.filter(o => o.type === 'parking_space').length
  const parkingLabel = makeLabel('Parking lot', `${stallCount} spaces · est.`, { accent: '#64748b' }); parkingLabel.position.set(L / 2, 3.6, 45); parkingLabel.scale.set(22, 6.9, 1); parkingLabel.material.depthTest = true; world.add(tag(parkingLabel, 'parking'))

  // the mapped wall: opaque pieces between the doors, a lintel over each door
  const wallMat = () => new THREE.MeshStandardMaterial({ color: '#f5f5f4', roughness: 0.9, transparent: wallMode !== 'solid', opacity: wallMode === 'solid' ? 1 : 0.24, depthWrite: wallMode === 'solid' })
  const doors = items.filter(i => i.kind === 'door').sort((a, b) => a.x0 - b.x0)
  const wallGroup = new THREE.Group(); wallGroup.userData.isWall = true
  let cursor = 0
  const wallPiece = (x0, x1, y0, y1) => { if (x1 - x0 < 0.05) return; const m = new THREE.Mesh(boxGeo, wallMat()); m.scale.set(x1 - x0, y1 - y0, 0.7); m.position.set((x0 + x1) / 2, (y0 + y1) / 2, 0.36); wallGroup.add(m) }
  for (const dr of doors) { wallPiece(cursor, dr.x0, 0, WH); wallPiece(dr.x0, dr.x1, 8.5, WH); cursor = dr.x1 }
  wallPiece(cursor, L, 0, WH)
  wallGroup.visible = wallMode !== 'hidden'
  world.add(tag(wallGroup, 'building'))

  // Storefront dressing (from a photo of the real building): dark band with the sign along the top, blue accent at the
  // left end, glass beside each door and a striped awning over it. Hidden together with the wall.
  const facade = new THREE.Group(); facade.userData.isFacade = true
  // (the facade sits in / outside the wall's thickness — z 0.3 to 1.1 — so none of it shows on the INSIDE face of the wall)
  facade.add(solid(L, 3.2, 0.6, L / 2, WH - 1.6, 0.6, '#374151'))                                  // dark band
  facade.add(solid(9, WH + 0.8, 0.8, 4.5, (WH + 0.8) / 2, 0.7, '#1e40af'))                          // blue accent, left end
  const spanFrom = doors.length ? doors[0].x0 : L * 0.3, spanTo = doors.length ? doors[doors.length - 1].x1 : L * 0.5
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(34, 3.4), new THREE.MeshBasicMaterial({ map: makeSignTexture('INTERNATIONAL  ·  FOOD MARKET'), transparent: true }))
  sign.position.set((spanFrom + spanTo) / 2, WH - 1.6, 0.9); facade.add(sign)
  const awningTex = makeAwningTexture()
  for (const dr of doors) {
    const aw = new THREE.Mesh(boxGeo, new THREE.MeshStandardMaterial({ map: awningTex, roughness: 0.8 }))
    aw.scale.set(dr.length + 1.6, 0.18, 3.4); aw.position.set(dr.cx, 9.6, 2.3); aw.rotation.x = 0.28; aw.castShadow = true; facade.add(aw)
    for (const [a, b] of [[Math.max(0, dr.x0 - 11), dr.x0 - 0.3], [dr.x1 + 0.3, Math.min(L, dr.x1 + 11)]]) {
      if (b - a < 1) continue
      facade.add(solid(b - a, 7.2, 0.08, (a + b) / 2, 4.6, 0.75, '#60a5fa', { transparent: true, opacity: 0.32, roughness: 0.1 })) // glass storefront
    }
  }
  facade.visible = wallMode !== 'hidden'
  world.add(tag(facade, 'building'))

  // the other walls: faint glass + an outline so the shape of the building reads
  const faint = walking
    ? new THREE.MeshStandardMaterial({ color: '#efece6', emissive: '#8f8b84', roughness: 0.95, side: THREE.DoubleSide }) // emissive: inside walls get no direct sun, keep them bright
    : new THREE.MeshStandardMaterial({ color: '#cbd5e1', transparent: true, opacity: 0.1, depthWrite: false })
  for (const [w, h, dd, x, z] of [[0.5, WH, D, 0, -D / 2], [0.5, WH, D, L, -D / 2], [L, WH, 0.5, L / 2, -D]]) { const m = new THREE.Mesh(boxGeo, faint); m.scale.set(w, h, dd); m.position.set(x, h / 2, z); world.add(tag(m, 'building')) }
  if (SHOW_COLLIDERS) { // dev-only: playerController.js SHOW_COLLIDERS — translucent red boxes over every Walk Mode collider
    const dbgMat = new THREE.MeshBasicMaterial({ color: '#ef4444', transparent: true, opacity: 0.28, depthWrite: false })
    for (const c of [...buildColliders(objects, null), ...exteriorWallColliders(L, D)]) {
      const m = new THREE.Mesh(boxGeo, dbgMat); m.scale.set(Math.max(0.1, c.x1 - c.x0), WH, Math.max(0.1, c.z1 - c.z0)); m.position.set((c.x0 + c.x1) / 2, WH / 2, (c.z0 + c.z1) / 2); world.add(m)
    }
  }
  const outline = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(L, WH, D)), new THREE.LineBasicMaterial({ color: '#94a3b8' }))
  outline.position.set(L / 2, WH / 2, -D / 2); world.add(tag(outline, 'building'))
  if (walking) { const ceil = new THREE.Mesh(new THREE.PlaneGeometry(L, D), new THREE.MeshBasicMaterial({ color: '#e2e8f0', side: THREE.DoubleSide })); ceil.rotation.x = -Math.PI / 2; ceil.position.set(L / 2, WH, -D / 2); world.add(tag(ceil, 'building')) }

  // fixtures + labels
  const fixtures = new THREE.Group(); fixtures.userData.isFixtures = true
  const labels = []
  const colliders = [] // footprints you cannot walk through: { x0, x1, z0, z1 } in feet
  for (const item of items) {
    if (item.kind === 'gap') continue
    const fx = buildFixture(item)
    const vis = !objById.get(item.id) || objById.get(item.id).visible !== false
    fx.visible = vis; fixtures.add(tag(fx, layerFor(item.id))); nodes.set(item.id, fx)
    if (item.kind !== 'door') colliders.push({ x0: item.x0, x1: item.x1, z0: -(item.depth ?? (FIXTURE_KINDS[item.kind] || FIXTURE_KINDS.shelf).depth), z1: 0 })
    const accent = item.kind === 'door' ? (item.door === 'exit' ? '#dc2626' : '#16a34a') : (FIXTURE_KINDS[item.kind] || FIXTURE_KINDS.shelf).color
    const sub = `${item.length % 1 ? item.length.toFixed(1) : item.length} ft${item.movable ? ' · movable' : ''}${item.confirmed ? '' : ' · est.'}`
    const label = makeLabel(item.name, sub, { accent, movable: item.movable })
    const w = Math.min(15, Math.max(7, item.length * 0.9)); label.scale.set(w, w * 200 / 640, 1)
    label.position.copy(labelPosition(item)); label.userData.segId = item.id
    label.visible = vis; labels.push(label); fixtures.add(tag(label, layerFor(item.id)))
  }
  // fixtures standing on the floor (freezer row, counters, side-wall shelving…), each turned as described
  for (const f of map.floor || []) {
    const local = { id: f.id, name: f.name, kind: f.kind, length: f.length, depth: f.depth, height: f.height, doors: f.doors, x0: 0, x1: f.length, cx: f.length / 2 }
    const outer = new THREE.Group(); outer.userData.segId = f.id
    outer.add(buildFixture(local))
    if (f.orient === 'across-left') { outer.rotation.y = Math.PI / 2; outer.position.set(f.x + f.depth, 0, -f.y) }
    else if (f.orient === 'across-right') { outer.rotation.y = -Math.PI / 2; outer.position.set(f.x, 0, -(f.y + f.length)) }
    else outer.position.set(f.x, 0, -f.y)
    outer.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(outer)
    outer.userData.box3 = box
    colliders.push({ x0: box.min.x, x1: box.max.x, z0: box.min.z, z1: box.max.z })
    const fvis = !objById.get(f.id) || objById.get(f.id).visible !== false
    outer.visible = fvis; fixtures.add(tag(outer, layerFor(f.id))); nodes.set(f.id, outer)
    const lenText = `${f.length % 1 ? f.length.toFixed(1) : f.length} ft`
    const sub = f.kind === 'gondola' // the main run's length, plus the shoulder WIDTH (its depth isn't measured, so it isn't shown)
      ? `${lenText} run · ${GONDOLA.shoulderWidth} ft shoulders${f.confirmed ? '' : ' · est.'}`
      : `${lenText}${f.doors ? ` · ${f.doors} doors` : ''}${f.confirmed ? '' : ' · est.'}`
    const accent = (FLOOR_KINDS[f.kind] || FLOOR_KINDS.box).color
    const label = makeLabel(f.name, sub, { accent })
    const lw = Math.min(15, Math.max(7, Math.max(f.length, 6) * 0.9)); label.scale.set(lw, lw * 200 / 640, 1)
    label.position.set((box.min.x + box.max.x) / 2, box.max.y + 1.7, (box.min.z + box.max.z) / 2); label.userData.segId = f.id
    label.visible = fvis; fixtures.add(tag(label, layerFor(f.id)))
  }
  world.add(fixtures)
  // map objects that the fixture builder above does not already draw: parking spaces, added objects, emergency equipment…
  const built = buildMapObjects(objects, { boxGeo, solid, makeLabel, buildFixture })
  world.add(built.group)
  for (const n of built.layered) { n.userData.baseVisible = true; layered.push(n) }
  for (const [id, n] of built.nodes) nodes.set(id, n)
  // task markers (example data for now)
  const tm = buildTaskMarkers(opts.tasks || [], objById, { makeLabel })
  world.add(tm.group)
  for (const n of tm.layered) { n.userData.baseVisible = true; layered.push(n) }
  world.userData.colliders = colliders
  world.userData.layered = layered; world.userData.nodes = nodes; world.userData.taskNodes = tm.nodes
  world.userData.pickRoots = [fixtures, built.group, tm.group]
  return { world, items }
}

function disposeTree(obj) {
  obj.traverse(o => {
    if (o.geometry && o.geometry !== boxGeo) o.geometry.dispose()
    if (o.material) { for (const m of Array.isArray(o.material) ? o.material : [o.material]) { if (m.map) m.map.dispose(); m.dispose() } }
    if (o.isInstancedMesh) o.dispose()
  })
}

export const VIEWS = { outside: 'From the parking lot', inside: 'From inside', top: 'Top down', lot: 'Whole parking lot' }

// Camera positions that always frame the whole wall, whatever the screen shape (aspect = width / height).
function cameraFor(view, map, aspect = 1.6, fov = 45) {
  const L = map.building.length, D = map.building.depth
  const cx = L / 2
  const tanV = Math.tan((fov * Math.PI) / 360)
  const fitWidth = (width, margin = 1.12) => (width * margin) / 2 / (tanV * Math.max(aspect, 0.3)) // distance at which `width` feet fills the screen
  if (view === 'top') { const h = Math.max(fitWidth(L, 1.06), (D * 1.1) / 2 / tanV); return { pos: new THREE.Vector3(cx, h, -D / 2 + 0.01), look: new THREE.Vector3(cx, 0, -D / 2) } }
  if (view === 'lot') { // straight down over the store and every stall, north (the store) at the top like the satellite photo
    const x0 = -62, x1 = L + 12, z0 = -72, z1 = 152, cz = (z0 + z1) / 2
    const h = Math.max(fitWidth(x1 - x0, 1.04), ((z1 - z0) * 1.04) / 2 / tanV)
    return { pos: new THREE.Vector3((x0 + x1) / 2, h, cz + 0.01), look: new THREE.Vector3((x0 + x1) / 2, 0, cz) }
  }
  if (view === 'inside') return { pos: new THREE.Vector3(cx, 6.5, -(D - 3)), look: new THREE.Vector3(cx, 4, 0) } // from the back wall: as much of the wall as fits
  const dist = fitWidth(L), lift = 0.55 // ~33 degrees above the parking lot, looking at the middle of the wall
  return { pos: new THREE.Vector3(cx, Math.max(20, dist * lift), dist * Math.sqrt(1 - lift * lift)), look: new THREE.Vector3(cx, 2, -D * 0.12) }
}

const DEG = Math.PI / 180
const NO_TASKS = [], NO_IDS = [] // stable defaults (a new [] each render would rebuild the world each render)
const chainVisible = o => { for (let n = o; n; n = n.parent) if (n.visible === false) return false; return true } // raycasts ignore .visible, so hidden layers are filtered here
const chainNoPick = o => { for (let n = o; n; n = n.parent) if (n.userData.noPick || n.userData.isLabel) return true; return false }
// The map id behind a raycast hit: a parking space (instance of the pick mesh), an object / fixture, or a task pin.
const idOfHit = h => {
  if (h.object.isInstancedMesh && h.object.userData.instanceIds) return h.object.userData.instanceIds[h.instanceId] || null
  for (let o = h.object; o; o = o.parent) { const u = o.userData; if (u.objectId) return u.objectId; if (u.segId) return u.segId; if (u.taskSelectId) return u.taskSelectId }
  return null
}
// Yellow outline around an object-like { position, dimensions, rotation }.
function placeSelBox(box, o) {
  const h = Math.max(o.dimensions.height, 0.4)
  box.scale.set(o.dimensions.width + 0.6, h + 0.6, o.dimensions.depth + 0.6)
  box.position.set(o.position.x, o.position.y + h / 2, o.position.z); box.rotation.y = (o.rotation || 0) * DEG
}

export default function StoreMap3D({
  map, selectedId, onSelect, view = 'outside', viewNonce = 0, wallMode = 'glass', walking = false, spawnId = DEFAULT_SPAWN_ID, onWalkExit, onError,
  layers = LAYER_IDS, emphasize = NO_IDS, tasks = NO_TASKS, editEnabled = false, editTool = 'translate', measure = null, focusRequest = null,
  apiRef = null, onObjectTransform, onMeasurePoint, locationHighlight = null,
}) {
  const hostRef = useRef(null)
  const stateRef = useRef({})
  const mapKey = useMemo(() => JSON.stringify(map), [map])
  const objects = useMemo(() => allMapObjects(map), [mapKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // Walk Mode HUD: only changes when pointer-lock status or the crosshair's target actually changes — never on every
  // movement frame (movement itself stays entirely in playerController.js / the camera, outside React).
  const [walkHud, setWalkHud] = useState({ active: false, locked: false, targetId: null, targetLabel: '' })

  // Called by the edit handles on every frame of a drag: the object (when it has its own node) and its outline follow live.
  // The map data itself only changes when the drag ends (onObjectTransform).
  const live = d => {
    const st = stateRef.current, o = st.objectsById && st.objectsById.get(st.editId)
    if (!o) return
    if (st.selBox) {
      const h = Math.max(o.dimensions.height, 0.4)
      st.selBox.scale.set(o.dimensions.width * d.scale.x + 0.6, h * d.scale.y + 0.6, o.dimensions.depth * d.scale.z + 0.6)
      st.selBox.position.set(d.position.x, o.position.y + (h * d.scale.y) / 2, d.position.z); st.selBox.rotation.y = d.rotationDeg * DEG
    }
    const node = st.nodes && st.nodes.get(st.editId)
    if (node && node.userData.centered) { node.position.set(d.position.x, node.position.y, d.position.z); node.rotation.y = d.rotationDeg * DEG; node.scale.set(d.scale.x, d.scale.y, d.scale.z) }
    else if (node) { if (!node.userData.liveStart) node.userData.liveStart = node.position.clone(); node.position.set(node.userData.liveStart.x + d.dx, node.userData.liveStart.y, node.userData.liveStart.z + d.dz) }
    st.dirty = true
  }

  // Smoothly fly the camera to a map object / task pin (works with the orbit controls, which keep working afterwards).
  const focus = id => {
    const st = stateRef.current
    if (!st.camera || (st.player && st.player.isActive())) return
    let o = st.objectsById && st.objectsById.get(id)
    const tn = !o && st.taskNodes && st.taskNodes.get(id)
    if (!o && tn) o = { position: { x: tn.position.x, y: tn.position.y, z: tn.position.z }, dimensions: { width: 4, height: 4, depth: 4 }, rotation: 0 }
    if (!o) return
    const b = objectBounds(o), c = b.center
    const dist = Math.min(150, Math.max(28, Math.max(b.size.x, b.size.z, 6) * 1.7 + 22))
    const toLook = new THREE.Vector3(c.x, Math.min(c.y, 3), c.z)
    st.tween = { t0: performance.now(), ms: 750, fromPos: st.camera.position.clone(), toPos: new THREE.Vector3(c.x, dist * 0.85, c.z + dist * 0.5), fromLook: st.controls.target.clone(), toLook }
    st.userMoved = true; st.dirty = true
  }

  // Rebuilds Walk Mode's collision + interaction data from the CURRENT `objects`/`layers`/`map` — defined here (render
  // scope, not inside the one-time mount effect) specifically so it always sees this render's values instead of the ones
  // that existed when the player controller was first created. Called after the map or the active layers change, and
  // right before entering Walk Mode — never inside the per-frame loop.
  function refreshWalkData() {
    const st = stateRef.current
    if (!st.player) return
    const { length, depth } = map.building
    st.player.setBuilding({ length, depth })
    st.player.setColliders([...buildColliders(objects, layers), ...exteriorWallColliders(length, depth)])
    const taskLabel = st.taskLabel || new Map()
    st.player.setInteractables(id => {
      const o = st.objectsById && st.objectsById.get(id)
      if (o) return isInteractiveType(o.type) ? o.name : null
      return taskLabel.has(id) ? taskLabel.get(id) : null
    })
  }

  const cb = useRef({}); cb.current = { onSelect, onError, onWalkExit, onObjectTransform, onMeasurePoint, measureActive: !!(measure && measure.active), live, focus, refreshWalkData, apiRef, spawnId, onWalkHud: setWalkHud }

  // one-time renderer / scene / controls
  useEffect(() => {
    const host = hostRef.current
    let renderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    } catch (e) { cb.current.onError && cb.current.onError('This device could not start 3D graphics.'); return undefined }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap
    host.appendChild(renderer.domElement)
    renderer.domElement.style.display = 'block'; renderer.domElement.style.touchAction = 'none'

    const scene = new THREE.Scene(); scene.background = new THREE.Color('#dbeafe')
    scene.add(new THREE.HemisphereLight('#ffffff', '#94a3b8', 1.05))
    const sun = new THREE.DirectionalLight('#ffffff', 1.5); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004
    scene.add(sun); scene.add(sun.target)
    const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 2000)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = false; controls.maxPolarAngle = Math.PI / 2 - 0.02; controls.minDistance = 6; controls.maxDistance = 500

    const st = stateRef.current
    host.__three = st // read by the browser tests only
    Object.assign(st, { renderer, scene, camera, controls, sun, raf: 0, dirty: true, tween: null, worldObj: null, selBox: null, downAt: null, layersOn: new Set(LAYER_IDS), emphasis: new Set() })
    // Edit Map handles (only ever attached while Edit Map is on) and the measure overlay live in the scene, outside the rebuilt world.
    // Created BEFORE the click handlers below so the handles see a press first.
    st.edit = createEditController({ scene, camera, domElement: renderer.domElement, orbit: controls, onLive: d => cb.current.live(d), onCommit: (id, patch) => cb.current.onObjectTransform && cb.current.onObjectTransform(id, patch) })
    st.measure = createMeasureOverlay(scene, makeLabel)
    // Walk Mode: a ray from the camera's own look direction (the crosshair), against the same pick roots + visibility
    // rules click-selection already uses, so "what can I click" and "what can I walk up to and press E on" never drift apart.
    const walkRay = new THREE.Raycaster()
    const walkRaycast = cam => {
      if (!st.worldObj) return null
      walkRay.set(cam.position, cam.getWorldDirection(new THREE.Vector3())); walkRay.camera = cam // Sprite.raycast() (the labels) needs raycaster.camera set — .set() alone doesn't set it, unlike .setFromCamera()
      const hits = walkRay.intersectObjects(st.worldObj.userData.pickRoots || [], true)
      for (const h of hits) { if (!chainVisible(h.object) || chainNoPick(h.object)) continue; const id = idOfHit(h); if (id) return { id, distance: h.distance } }
      return null
    }
    st.player = createPlayerController({
      camera, domElement: renderer.domElement, raycast: walkRaycast,
      onHud: patch => cb.current.onWalkHud && cb.current.onWalkHud(patch),
      onInteract: id => cb.current.onSelect && cb.current.onSelect(id),
    })
    // the toolbar asks for the middle of the current view (where "Add Object" drops a new object) and for camera focus
    const apiRef0 = cb.current.apiRef
    if (apiRef0) {
      apiRef0.current = {
        viewCenter: () => {
          const rc = new THREE.Raycaster(); rc.setFromCamera(new THREE.Vector2(0, 0), camera)
          const pt = new THREE.Vector3(), m = st.lastMap
          const hit = rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), pt)
          const snap = n => Math.round(n * 2) / 2
          if (!hit || !m) return { x: 20, z: 20 }
          return { x: snap(Math.min(m.building.length + 60, Math.max(-60, pt.x))), z: snap(Math.min(150, Math.max(-m.building.depth, pt.z))) }
        },
        focusOn: id => cb.current.focus(id),
      }
    }
    const request = () => { st.dirty = true }
    controls.addEventListener('change', request)
    controls.addEventListener('start', () => { st.userMoved = true })

    const resize = () => {
      const w = host.clientWidth || 600, h = host.clientHeight || 400
      renderer.setSize(w, h, false); renderer.domElement.style.width = '100%'; renderer.domElement.style.height = '100%'
      camera.aspect = w / h; camera.updateProjectionMatrix()
      // Until someone moves the camera, keep the whole wall framed as the canvas settles / is resized.
      if (!st.userMoved && st.framed && st.lastMap && !(st.player && st.player.isActive())) { const c = cameraFor(st.lastView || 'outside', st.lastMap, camera.aspect); camera.position.copy(c.pos); controls.target.copy(c.look); camera.lookAt(c.look); controls.update() }
      request()
    }
    const ro = new ResizeObserver(resize); ro.observe(host); resize()

    const tick = () => {
      if (st.player && st.player.isActive()) { st.tween = null; if (st.player.update()) st.dirty = true }
      if (st.tween) {
        const k = Math.min(1, Math.max(0, (performance.now() - st.tween.t0) / st.tween.ms)), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2
        camera.position.lerpVectors(st.tween.fromPos, st.tween.toPos, e); controls.target.lerpVectors(st.tween.fromLook, st.tween.toLook, e)
        camera.lookAt(controls.target); controls.update(); if (k >= 1) st.tween = null; st.dirty = true
      }
      if (st.dirty) { st.dirty = false; renderer.render(scene, camera); st.frames = (st.frames || 0) + 1 }
    }
    st.tick = tick // one animation + render step (the browser tests also call it directly)
    const loop = () => { st.raf = requestAnimationFrame(loop); tick() }
    st.raf = requestAnimationFrame(loop)

    // click (not drag) → select whatever is under the pointer (or nothing: an empty click deselects); while measuring, place a point instead
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2()
    const onDown = e => { st.downAt = [e.clientX, e.clientY]; st.downOnHandle = !!(st.edit && st.edit.isHoveringHandle()) }
    const onUp = e => {
      const wasHandle = st.downOnHandle; st.downOnHandle = false
      if (st.player && st.player.isActive()) return // Walk Mode: E interacts, not a mouse click
      if (!st.downAt || Math.hypot(e.clientX - st.downAt[0], e.clientY - st.downAt[1]) > 5) return
      if (wasHandle) return // a click on a move / rotate / resize handle is not a click on the map
      const r = renderer.domElement.getBoundingClientRect()
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)
      ray.setFromCamera(ndc, camera)
      if (cb.current.measureActive) {
        const hits = st.worldObj ? ray.intersectObject(st.worldObj, true).filter(h => chainVisible(h.object) && !chainNoPick(h.object) && !h.object.isSprite && !h.object.isInstancedMesh && !h.object.isLine) : []
        const pt = new THREE.Vector3()
        if (hits.length) pt.copy(hits[0].point); else if (!ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), pt)) return
        cb.current.onMeasurePoint && cb.current.onMeasurePoint({ x: Math.round(pt.x * 100) / 100, z: Math.round(pt.z * 100) / 100 })
        return
      }
      const roots = st.worldObj ? st.worldObj.userData.pickRoots || [] : []
      const hits = ray.intersectObjects(roots, true)
      let id = null
      for (const h of hits) { if (!chainVisible(h.object) || chainNoPick(h.object)) continue; id = idOfHit(h); if (id) break }
      cb.current.onSelect && cb.current.onSelect(id)
    }
    renderer.domElement.addEventListener('pointerdown', onDown); renderer.domElement.addEventListener('pointerup', onUp)

    return () => {
      cancelAnimationFrame(st.raf); ro.disconnect(); if (st.edit) st.edit.dispose(); if (st.measure) st.measure.dispose(); if (st.player) st.player.dispose(); if (apiRef0) apiRef0.current = null; controls.dispose()
      renderer.domElement.removeEventListener('pointerdown', onDown); renderer.domElement.removeEventListener('pointerup', onUp)
      if (st.worldObj) { scene.remove(st.worldObj); disposeTree(st.worldObj) }
      renderer.dispose(); if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement)
      stateRef.current = {}
    }
  }, [])

  // (re)build the store whenever the map or the wall style changes
  useEffect(() => {
    const st = stateRef.current
    if (!st.scene) return
    if (st.worldObj) { st.scene.remove(st.worldObj); disposeTree(st.worldObj) }
    const { world } = buildWorld(map, wallMode, walking, { objects, tasks })
    st.scene.add(world); st.worldObj = world
    st.layered = world.userData.layered; st.nodes = world.userData.nodes; st.taskNodes = world.userData.taskNodes
    st.objectsById = new Map(objects.map(o => [o.id, o]))
    st.taskLabel = new Map(tasks.map(t => [taskSelectId(t), t.title]))
    refreshWalkData()
    const L = map.building.length, D = map.building.depth
    st.sun.position.set(L * 0.35, 90, 60); st.sun.target.position.set(L / 2, 0, -D / 2)
    const s = st.sun.shadow.camera; const span = Math.max(L, 120) * 0.7; s.left = -span; s.right = span; s.top = span; s.bottom = -span; s.near = 1; s.far = 400; s.updateProjectionMatrix()
    st.lastMap = map
    if (!st.framed) { const c = cameraFor(view, map, st.camera.aspect); st.camera.position.copy(c.pos); st.controls.target.copy(c.look); st.camera.lookAt(c.look); st.controls.update(); st.framed = true }
    st.selBox = null; st.selLabel = null; st.dirty = true
    applyLayers()
    applySelection()
    applyLocationHighlight(locationHighlight)
  }, [mapKey, wallMode, walking, tasks]) // eslint-disable-line react-hooks/exhaustive-deps

  // What the yellow outline wraps: a map object, or a task pin.
  function selectionShape(id) {
    const st = stateRef.current
    if (!id) return null
    const o = st.objectsById && st.objectsById.get(id)
    if (o) return o
    const tn = st.taskNodes && st.taskNodes.get(id)
    return tn ? { position: { x: tn.position.x, y: tn.position.y, z: tn.position.z }, dimensions: { width: 2.2, height: 4.5, depth: 2.2 }, rotation: 0 } : null
  }
  function applySelection() {
    const st = stateRef.current
    if (!st.worldObj) return
    for (const k of ['selBox', 'selLabel']) if (st[k]) { st.worldObj.remove(st[k]); disposeTree(st[k]); st[k] = null }
    const o = selectionShape(selectedId)
    if (o) {
      const box = new THREE.LineSegments(new THREE.EdgesGeometry(boxGeo), new THREE.LineBasicMaterial({ color: '#facc15', depthTest: false }))
      box.renderOrder = 20; box.userData.noPick = true; placeSelBox(box, o)
      st.worldObj.add(box); st.selBox = box
      if (o.type === 'parking_space') { // a parking space is flat and small — name it
        const l = makeLabel(o.name, [zoneLabel(o), PARKING_TYPE_LABELS[o.metadata.parkingType] || ''].filter(Boolean).join(' · '), { accent: '#eab308' })
        l.scale.set(10, 10 * 200 / 640, 1); l.position.set(o.position.x, 3.2, o.position.z); st.worldObj.add(l); st.selLabel = l
      }
    }
    st.dirty = true
  }
  function applyWalkHighlight(id) {
    const st = stateRef.current
    if (!st.worldObj) return
    if (st.walkBox) { st.worldObj.remove(st.walkBox); disposeTree(st.walkBox); st.walkBox = null }
    const o = id && st.objectsById && st.objectsById.get(id)
    const tn = !o && id && st.taskNodes && st.taskNodes.get(id)
    const shape = o || (tn ? { position: { x: tn.position.x, y: tn.position.y, z: tn.position.z }, dimensions: { width: 2.2, height: 4.5, depth: 2.2 }, rotation: 0 } : null)
    if (shape) {
      const box = new THREE.LineSegments(new THREE.EdgesGeometry(boxGeo), new THREE.LineBasicMaterial({ color: '#22d3ee', depthTest: false }))
      box.renderOrder = 19; box.userData.noPick = true; placeSelBox(box, shape)
      st.worldObj.add(box); st.walkBox = box
    }
    st.dirty = true
  }
  // The shelf-level band (and, when a position is also picked, a small marker on it) for the location hierarchy's
  // "show me where on the fixture" — spec §16/§17/§18/§19. Drawn on the fixture's own FRONT FACE using
  // fixtureFrontFace() (storeLocations.js), so it always respects that object's rotation instead of assuming every
  // fixture faces the same way. Only built when a shelf is actually selected — not a permanent per-shelf label.
  function applyLocationHighlight(hl) {
    const st = stateRef.current
    if (!st.worldObj) return
    for (const k of ['shelfBand', 'posMarker']) if (st[k]) { st.worldObj.remove(st[k]); disposeTree(st[k]); st[k] = null }
    const o = hl && st.objectsById && st.objectsById.get(hl.objectId)
    if (o && hl.shelfBand) {
      const face = fixtureFrontFace(o)
      const y0 = face.bounds.min.y + hl.shelfBand.fromFrac * face.height, y1 = face.bounds.min.y + hl.shelfBand.toFrac * face.height
      const band = solid(face.width - 0.3, Math.max(0.15, y1 - y0), 0.1, 0, (y0 + y1) / 2, 0, '#f97316', { transparent: true, opacity: 0.55, depthWrite: false })
      band.position.set(face.faceCenter.x + face.normal.x * 0.1, (y0 + y1) / 2, face.faceCenter.z + face.normal.z * 0.1)
      band.rotation.y = Math.atan2(face.normal.x, face.normal.z); band.renderOrder = 18; band.userData.noPick = true
      st.worldObj.add(band); st.shelfBand = band
      if (hl.posBand) {
        const alongOff = (hl.posBand.fromFrac + hl.posBand.toFrac) / 2 - 0.5 // -0.5..0.5 across the face width
        const marker = new THREE.Mesh(new THREE.SphereGeometry(0.35, 12, 10), new THREE.MeshStandardMaterial({ color: '#f97316', emissive: '#f97316', emissiveIntensity: 0.6 }))
        marker.position.set(
          face.faceCenter.x + face.along.x * (alongOff * face.width) + face.normal.x * 0.5,
          (y0 + y1) / 2,
          face.faceCenter.z + face.along.z * (alongOff * face.width) + face.normal.z * 0.5,
        )
        marker.renderOrder = 19; marker.userData.noPick = true
        st.worldObj.add(marker); st.posMarker = marker
      }
    }
    st.dirty = true
  }
  // Layers: show / hide whole categories without rebuilding anything.
  function applyLayers() {
    const st = stateRef.current
    if (!st.layered) return
    const on = st.layersOn, em = st.emphasis
    for (const n of st.layered) {
      n.visible = n.userData.baseVisible !== false && on.has(n.userData.layer)
      n.traverse(o => { if (o.userData.baseScale) { const k = o.userData.baseScale * (em.has(n.userData.layer) ? 1.6 : 1); o.scale.set(k, k, 1) } })
    }
    st.dirty = true
  }
  useEffect(() => { applySelection() }, [selectedId, mapKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const layersKey = layers.join(','), emphasisKey = emphasize.join(',')
  useEffect(() => {
    const st = stateRef.current
    if (!st.scene) return
    st.layersOn = new Set(layers); st.emphasis = new Set(emphasize)
    applyLayers()
    refreshWalkData() // a hidden layer's objects stop blocking / being targetable too
  }, [layersKey, emphasisKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // Walk Mode HUD (pointer-lock state, current crosshair target) — only re-renders on an actual change, and drives the
  // cyan hover-highlight above. Movement itself never touches React state.
  useEffect(() => { applyWalkHighlight(walkHud.targetId) }, [walkHud.targetId]) // eslint-disable-line react-hooks/exhaustive-deps

  // The shelf/position location highlight — rebuilt whenever the caller's selection changes (not every frame).
  const locHlKey = JSON.stringify(locationHighlight)
  useEffect(() => { applyLocationHighlight(locationHighlight) }, [locHlKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // Edit Map handles: only on the selected object, only while editing, never on a locked object or a wall section (those are edited in the wall list).
  useEffect(() => {
    const st = stateRef.current
    if (!st.edit) return
    const o = st.objectsById && st.objectsById.get(selectedId)
    st.editId = o ? o.id : null
    if (editEnabled && !walking && o && !o.locked && objectSource(o) !== 'wall') st.edit.attach(o, editTool)
    else st.edit.detach()
  }, [selectedId, editEnabled, editTool, walking, mapKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // search results / the toolbar ask for the camera to go to an object
  useEffect(() => { if (focusRequest && focusRequest.id) focus(focusRequest.id) }, [focusRequest && focusRequest.nonce]) // eslint-disable-line react-hooks/exhaustive-deps

  // measure tool
  useEffect(() => {
    const st = stateRef.current
    if (!st.measure) return
    st.measure.update(measure && measure.a, measure && measure.b); st.dirty = true
    if (st.renderer) st.renderer.domElement.style.cursor = measure && measure.active ? 'crosshair' : ''
  }, [measure && measure.a, measure && measure.b, measure && measure.active]) // eslint-disable-line react-hooks/exhaustive-deps

  // camera presets (viewNonce lets the same preset be re-applied)
  useEffect(() => {
    const st = stateRef.current
    if (!st.camera) return
    st.lastView = view; st.userMoved = false
    const c = cameraFor(view, map, st.camera.aspect)
    st.tween = { t0: performance.now(), ms: 650, fromPos: st.camera.position.clone(), toPos: c.pos, fromLook: st.controls.target.clone(), toLook: c.look }
    st.dirty = true
  }, [view, viewNonce]) // eslint-disable-line react-hooks/exhaustive-deps

  // Entering / leaving Walk Mode. Enter spawns the player (Front Entrance by default — see mapSpawnPoints.js) and hands
  // OrbitControls off to the player controller; the effect's cleanup — which fires both when `walking` goes back to
  // false AND if the component unmounts mid-walk — always hands control back and restores the camera, so nothing is
  // ever left stuck in first person or with OrbitControls disabled.
  useEffect(() => {
    const st = stateRef.current
    if (!walking || !st.camera || !st.player) return undefined
    st.controls.enabled = false; st.tween = null
    refreshWalkData()
    st.player.enter(spawnPoint(map, cb.current.spawnId || DEFAULT_SPAWN_ID))
    st.dirty = true
    return () => {
      st.player.exit()
      st.controls.enabled = true
      const c = cameraFor(st.lastView || 'outside', st.lastMap || map, st.camera.aspect)
      st.camera.position.copy(c.pos); st.controls.target.copy(c.look); st.camera.lookAt(c.look); st.controls.update()
      st.userMoved = false; st.dirty = true
    }
  }, [walking]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <div ref={hostRef} className="sm-canvas" data-testid="store-map-3d" />
      {walking && <WalkPad stateRef={stateRef} onExit={onWalkExit} />}
      {walking && <WalkModeOverlay hud={walkHud} onLock={() => stateRef.current.player && stateRef.current.player.requestLock()} onExit={onWalkExit} />}
    </>
  )
}

// On-screen walking buttons for a phone or tablet (a keyboard works too: W A S D or the arrows, Q / ← / → to turn, Shift to run, E to interact).
function WalkPad({ stateRef, onExit }) {
  const setKey = (key, on) => { const p = stateRef.current.player; if (p) p.setKey(key, on) }
  const hold = key => ({
    onPointerDown: e => { e.preventDefault(); try { e.currentTarget.setPointerCapture(e.pointerId) } catch (err) { /* not fatal */ } setKey(key, true) },
    onPointerUp: () => setKey(key, false), onPointerCancel: () => setKey(key, false), onLostPointerCapture: () => setKey(key, false),
  })
  return (
    <div className="sm-pad" aria-label="Walking controls">
      <div className="sm-pad-grid">
        <button type="button" aria-label="Turn left" {...hold('tl')}>⟲</button>
        <button type="button" aria-label="Walk forward" {...hold('f')}>▲</button>
        <button type="button" aria-label="Turn right" {...hold('tr')}>⟳</button>
        <button type="button" aria-label="Step left" {...hold('l')}>◀</button>
        <button type="button" aria-label="Walk backward" {...hold('b')}>▼</button>
        <button type="button" aria-label="Step right" {...hold('r')}>▶</button>
      </div>
      {onExit && <button type="button" className="sm-pad-exit" onClick={onExit}>Stop walking</button>}
    </div>
  )
}
