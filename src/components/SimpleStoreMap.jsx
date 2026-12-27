import { useEffect, useRef, useMemo } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GONDOLA, FIXTURE_KINDS, layoutWall } from '../storeMap.js'
import { GONDOLA_SIDE_BAY, hasGondolaSideBay } from '../gondolaParts.js'
import { allMapObjects } from '../mapObjects.js'
import { simpleParts, doorParts, mirrorToWall, ROLE_STYLE } from '../simpleMapParts.js'
import { aisleWalkway, areaGeometry, isAreaCode } from '../aisleMap.js'
import { VOUCHER_FONT_STACK } from '../voucherLayout.js'

// The simple Store Map: the whole store drawn like the owner's shelf sketch — white/grey fixtures with dark outlines, no
// product, the walls cut low so you can see in — reading the SAME saved layout as the detailed map (wall sections +
// floor fixtures), so anything moved or resized there moves here too. Shapes: simpleMapParts.js (gondolas via
// gondolaParts.js, shared with the detailed map). Dimension arrows only on the grocery gondolas: the main run when its
// length is measured, and the measured 5 ft shoulder width. Shoulder DEPTH is never dimensioned — it is not measured.

const OUTLINE = '#2b2f36', SELECTED = '#377b48', SLOT = '#4b5058', DIM = '#111827', BUILDING_LINE = '#b6bcc4'
const CUT_WALL = 1.2 // walls are drawn cut off at this height, like a floor-plan cutaway
const boxGeo = new THREE.BoxGeometry(1, 1, 1)
const CORNERS = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]
const EDGES = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]]

// Every part of one role as one InstancedMesh (cheap to draw, still clickable).
function instanced(parts, style) {
  const mat = style.glass
    ? new THREE.MeshLambertMaterial({ color: style.fill, transparent: true, opacity: 0.45, depthWrite: false })
    : new THREE.MeshLambertMaterial({ color: style.fill })
  const mesh = new THREE.InstancedMesh(boxGeo, mat, Math.max(1, parts.length))
  const m = new THREE.Matrix4(), q = new THREE.Quaternion()
  parts.forEach((p, i) => mesh.setMatrixAt(i, m.compose(new THREE.Vector3(p.x, p.y, p.z), q, new THREE.Vector3(p.w, p.h, p.d))))
  mesh.count = parts.length; mesh.instanceMatrix.needsUpdate = true
  mesh.castShadow = !style.glass; mesh.receiveShadow = true
  return mesh
}
// All the outlines of a list of boxes as ONE line mesh.
function outlines(parts, material) {
  const pts = []
  for (const p of parts) for (const [a, b] of EDGES) for (const c of [CORNERS[a], CORNERS[b]]) pts.push(p.x + c[0] * p.w / 2, p.y + c[1] * p.h / 2, p.z + c[2] * p.d / 2)
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
  return new THREE.LineSegments(g, material)
}
// The slotted look of shelving uprights: a column of small dark slots on the two broad faces.
function slots(posts) {
  const out = []
  for (const p of posts) {
    if (p.h < 3) continue
    const zFaces = p.d >= p.w
    for (let y = 0.45; y < p.h - 0.2; y += 0.32) {
      for (const s of [1, -1]) out.push(zFaces ? { x: p.x, y, z: p.z + s * (p.d / 2 + 0.005), w: p.w * 0.35, h: 0.14, d: 0.01 } : { x: p.x + s * (p.w / 2 + 0.005), y, z: p.z, w: 0.01, h: 0.14, d: p.d * 0.35 })
    }
  }
  return out
}

// Plain dark text on a soft white card, like the callouts on the sketch.
function textSprite(text, sub = '', { size = 88 } = {}) {
  const W = 900, H = sub ? 220 : 140
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H
  const g = canvas.getContext('2d')
  g.textAlign = 'center'; g.textBaseline = 'middle'
  const fit = (t, s, weight) => { g.font = `${weight} ${s}px ${VOUCHER_FONT_STACK}`; while (g.measureText(t).width > W - 60 && s > 30) { s -= 4; g.font = `${weight} ${s}px ${VOUCHER_FONT_STACK}` } return s }
  const s1 = fit(text, size, 800)
  const bw = Math.min(W - 8, g.measureText(text).width + 80)
  g.fillStyle = 'rgba(255,255,255,0.86)'; g.beginPath(); g.roundRect((W - bw) / 2, 6, bw, H - 12, 30); g.fill()
  g.font = `800 ${s1}px ${VOUCHER_FONT_STACK}`; g.fillStyle = DIM; g.fillText(text, W / 2, sub ? 70 : H / 2)
  if (sub) { fit(sub, 54, 600); g.fillStyle = '#4b5563'; g.fillText(sub, W / 2, 168) }
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }))
  sprite.renderOrder = 10
  sprite.userData.aspect = W / H
  return sprite
}
const sized = (sprite, w) => { sprite.scale.set(w, w / sprite.userData.aspect, 1); return sprite }

// A hanging aisle sign: dark green card, "AISLE" on top, the big number below (like the real signs over each walkway).
// "Sides A · B": the side letters an aisle's sections use.
const sideLettersText = aisle => {
  const letters = [...new Set((aisle.sections || []).map(sec => /^([A-Z])\d/i.exec(sec)?.[1]?.toUpperCase()).filter(Boolean))]
  return letters.length ? `Sides ${letters.join(' · ')}` : ''
}

function aisleSignSprite(code, header = 'AISLE') {
  const W = 420, H = 300
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H
  const g = canvas.getContext('2d')
  g.fillStyle = '#054737'; g.beginPath(); g.roundRect(8, 8, W - 16, H - 16, 36); g.fill()
  g.strokeStyle = '#ffd54a'; g.lineWidth = 10; g.beginPath(); g.roundRect(20, 20, W - 40, H - 40, 28); g.stroke()
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#ffffff'
  let hs = 56
  g.font = `800 ${hs}px ${VOUCHER_FONT_STACK}`
  while (g.measureText(header).width > W - 70 && hs > 26) { hs -= 4; g.font = `800 ${hs}px ${VOUCHER_FONT_STACK}` }
  g.fillText(header, W / 2, 78)
  let s = code.length > 2 ? 120 : 170
  g.font = `900 ${s}px ${VOUCHER_FONT_STACK}`
  while (g.measureText(code).width > W - 70 && s > 50) { s -= 8; g.font = `900 ${s}px ${VOUCHER_FONT_STACK}` }
  g.fillStyle = '#ffd54a'; g.fillText(code, W / 2, 190)
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }))
  sprite.renderOrder = 12; sprite.userData.aspect = W / H
  return sprite
}

// Aisle signs + a soft green stripe down each linked walkway + a "Section 1" tag at the register end.
function aisleNodes(map, aisles) {
  const group = new THREE.Group()
  for (const a of aisles || []) {
    if (!a.active || a.location_type !== 'STORE') continue
    if (isAreaCode(a.code)) {
      // Lettered area (Dairy, Freezers…): its name + letter floating above the fixture(s).
      const g = areaGeometry(map, a)
      if (!g) continue
      const header = String(a.name || 'AREA').toUpperCase().replace(/\s*\(.*?\)\s*/g, ' ').trim().slice(0, 18)
      const sign = sized(aisleSignSprite(a.code, header), 4.6)
      sign.position.set(g.cx, g.top + 3.6, -g.cy); sign.userData.aisleSign = true; sign.userData.aisleId = a.id; group.add(sign)
      continue
    }
    const w = aisleWalkway(map, a)
    if (!w) continue
    const r = w.rect, wx = r.x1 - r.x0, wy = r.y1 - r.y0
    const stripe = new THREE.Mesh(new THREE.PlaneGeometry(wx, wy), new THREE.MeshBasicMaterial({ color: '#7fd09a', transparent: true, opacity: 0.35, depthWrite: false }))
    stripe.rotation.x = -Math.PI / 2; stripe.position.set(r.x0 + wx / 2, 0.03, -(r.y0 + wy / 2)); stripe.userData.aisleSign = true; stripe.userData.aisleId = a.id; stripe.userData.stripe = true
    group.add(stripe)
    const sign = sized(aisleSignSprite(a.code), 5.2)
    sign.position.set(w.cx, 10.5, -w.cy); sign.userData.aisleSign = true; sign.userData.aisleId = a.id; group.add(sign)
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.2, 6), new THREE.MeshBasicMaterial({ color: '#054737' }))
    pole.position.set(w.cx, 13, -w.cy); pole.userData.aisleSign = true; group.add(pole)
    const sx = w.axis === 'x' ? w.start + w.dir * 0.8 : w.cx, sy = w.axis === 'x' ? w.cy : w.start + w.dir * 0.8
    const s1 = sized(textSprite(sideLettersText(a) || 'Section 1', `Aisle ${a.code} starts here`, { size: 70 }), 4.2)
    s1.position.set(sx, 1.4, -sy); s1.userData.aisleSign = true; group.add(s1)
  }
  return group
}

// A dimension line from a to b with arrowheads, end ticks, and a centre mark when `mid` is set (the 2.5 + 2.5 ft split).
function dimension(a, b, { tick = 0.6, mid = false } = {}) {
  const up = new THREE.Vector3(0, 1, 0), A = new THREE.Vector3(...a), B = new THREE.Vector3(...b)
  const dir = B.clone().sub(A).normalize(), head = 0.45, spread = 0.22
  const pts = [A, B]
  for (const [P, s] of [[A, 1], [B, -1]]) {
    const back = P.clone().addScaledVector(dir, s * head)
    pts.push(P, back.clone().addScaledVector(up, spread), P, back.clone().addScaledVector(up, -spread))
    pts.push(P.clone().addScaledVector(up, 0.3), P.clone().addScaledVector(up, -tick))
  }
  if (mid) { const M = A.clone().lerp(B, 0.5); pts.push(M.clone().addScaledVector(up, 0.3), M.clone().addScaledVector(up, -tick)) }
  const line = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: DIM, depthTest: false, transparent: true }))
  line.userData.callout = true
  return line
}

const ftText = n => `${Number.isInteger(n) ? n : n.toFixed(1)} ft`

// One fixture: fills per role + one outline mesh (its colour shows selection) + a name tag. `parts` are in the local frame.
function fixtureNode(id, name, parts, topY, labelAt) {
  const node = new THREE.Group(); node.userData.id = id
  const byRole = {}
  for (const p of parts) (byRole[p.role] = byRole[p.role] || []).push(p)
  for (const [role, list] of Object.entries(byRole)) { const m = instanced(list, ROLE_STYLE[role] || ROLE_STYLE.room); m.userData.id = id; node.add(m) }
  const lineMat = new THREE.LineBasicMaterial({ color: OUTLINE })
  node.add(outlines(parts.filter(p => !(ROLE_STYLE[p.role] || {}).noOutline), lineMat))
  if (byRole.post) node.add(instanced(slots(byRole.post), { fill: SLOT }))
  node.userData.lineMat = lineMat
  if (name) {
    const tag = sized(textSprite(name, '', { size: 80 }), 10)
    tag.position.set(labelAt.x, topY + 1.4, labelAt.z); tag.userData.nameTag = true; node.add(tag)
  }
  return node
}

// A floor fixture turned and placed the same way the detailed map does it.
function placeFloor(node, f) {
  if (f.orient === 'across-left') { node.rotation.y = Math.PI / 2; node.position.set(f.x + f.depth, 0, -f.y) }
  else if (f.orient === 'across-right') { node.rotation.y = -Math.PI / 2; node.position.set(f.x, 0, -(f.y + f.length)) }
  else node.position.set(f.x, 0, -f.y)
  return node
}

// Gondola callouts: measured run length (and its 4 ft sections), and the 5 ft shoulder width at the far end.
function gondolaCallouts(node, f) {
  const d = f.depth, h = f.height, x0 = 0, x1 = f.length, zc = -d / 2
  if (f.confirmed) {
    const y = h + 1.4, sections = Math.round(f.length / GONDOLA.section)
    node.add(dimension([x0, y, zc], [x1, y, zc], { tick: 1.0 }))
    const t = sized(textSprite(Math.abs(sections * GONDOLA.section - f.length) < 0.05 ? `${ftText(f.length)} — ${sections} × ${GONDOLA.section} ft` : ftText(f.length), f.name), 14)
    t.position.set((x0 + x1) / 2, y + 1.9, zc); t.userData.callout = true; node.add(t)
  }
  const extra = hasGondolaSideBay(f.id) ? GONDOLA_SIDE_BAY : 0
  if (extra) {
    const y = h + 0.7
    for (const [from, to] of [[x0 - extra, x0], [x1, x1 + extra]]) {
      node.add(dimension([from, y, 0.4], [to, y, 0.4], { tick: 0.5 }))
      const bay = sized(textSprite('2.5 ft side bays', 'Both sides of gondola'), 7)
      bay.position.set((from + to) / 2, y + 1.6, 1); bay.userData.callout = true; node.add(bay)
    }
  }
  const sw = GONDOLA.shoulderWidth, xs = x1 + extra + GONDOLA.shoulderDrawDepth + 0.9, ys = h + 0.6
  node.add(dimension([xs, ys, zc - sw / 2], [xs, ys, zc + sw / 2], { tick: 0.8, mid: true }))
  const st = sized(textSprite(`${ftText(sw)} shoulder`, `${ftText(sw / 2)} | ${ftText(sw / 2)}`), 7.5)
  st.position.set(xs + 0.6, ys + 1.6, zc); st.userData.callout = true; node.add(st)
}

function buildStore(map, aisles) {
  const world = new THREE.Group()
  const L = map.building.length, D = map.building.depth, WH = map.building.wallHeight
  const hidden = new Set(allMapObjects(map).filter(o => o.visible === false).map(o => o.id))
  const wall = layoutWall(map).items

  // the building: white floor, walls cut low (door gaps in the front wall), and a faint full-height outline
  const floor = new THREE.Mesh(boxGeo, new THREE.MeshLambertMaterial({ color: '#ffffff' }))
  floor.scale.set(L, 0.1, D); floor.position.set(L / 2, -0.05, -D / 2); floor.receiveShadow = true; world.add(floor)
  const walls = []
  let cursor = 0
  for (const dr of wall.filter(i => i.kind === 'door').sort((a, b) => a.x0 - b.x0)) { if (dr.x0 - cursor > 0.05) walls.push({ role: 'wall', x: (cursor + dr.x0) / 2, y: CUT_WALL / 2, z: 0.35, w: dr.x0 - cursor, h: CUT_WALL, d: 0.7 }); cursor = dr.x1 }
  if (L - cursor > 0.05) walls.push({ role: 'wall', x: (cursor + L) / 2, y: CUT_WALL / 2, z: 0.35, w: L - cursor, h: CUT_WALL, d: 0.7 })
  walls.push({ role: 'wall', x: -0.25, y: CUT_WALL / 2, z: -D / 2, w: 0.5, h: CUT_WALL, d: D }, { role: 'wall', x: L + 0.25, y: CUT_WALL / 2, z: -D / 2, w: 0.5, h: CUT_WALL, d: D }, { role: 'wall', x: L / 2, y: CUT_WALL / 2, z: -D - 0.25, w: L + 1, h: CUT_WALL, d: 0.5 })
  const building = new THREE.Group()
  building.add(instanced(walls, ROLE_STYLE.wall), outlines(walls, new THREE.LineBasicMaterial({ color: OUTLINE })))
  const shell = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(L, WH, D)), new THREE.LineBasicMaterial({ color: BUILDING_LINE }))
  shell.position.set(L / 2, WH / 2, -D / 2); building.add(shell)
  const lot = sized(textSprite('Parking lot side', '', { size: 64 }), 16); lot.position.set(L / 2, 0.8, 7); lot.userData.nameTag = true; building.add(lot)
  world.add(building)

  // the parking-lot wall's sections (they face into the store, so their shapes are mirrored) and its doors
  for (const seg of wall) {
    if (seg.kind === 'gap' || hidden.has(seg.id)) continue
    const k = FIXTURE_KINDS[seg.kind] || FIXTURE_KINDS.shelf
    const d = seg.depth ?? k.depth, h = k.height
    const parts = seg.kind === 'door' ? doorParts(seg, h) : mirrorToWall(simpleParts({ kind: seg.kind, x0: seg.x0, x1: seg.x1, depth: d, height: h }), d)
    world.add(fixtureNode(seg.id, seg.name, parts, h, { x: seg.cx, z: seg.kind === 'door' ? 0.5 : -d / 2 }))
  }
  // everything standing on the floor
  for (const f of map.floor || []) {
    if (hidden.has(f.id) || (f.props && f.props.visible === false)) continue
    const node = fixtureNode(f.id, f.kind === 'gondola' && f.confirmed ? '' : f.name, simpleParts({ ...f, x0: 0, x1: f.length }), f.height, { x: f.length / 2, z: -f.depth / 2 })
    node.userData.kind = f.kind
    if (f.kind === 'gondola') gondolaCallouts(node, f)
    world.add(placeFloor(node, f))
  }
  world.add(aisleNodes(map, aisles))
  return world
}

// Camera framing. overview = the sketch's angle (front-left, above) over the whole store; top = straight down;
// end = standing at the left end of the grocery aisle between two gondola runs, looking down it.
function frame(camera, controls, st, kind) {
  const box = st.box, c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3())
  const fit = w => w / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / Math.min(1, camera.aspect)
  if (kind === 'end' && st.aisle) {
    camera.position.set(st.aisle.x0 - 10, 6, st.aisle.z); controls.target.set(st.aisle.x0 + 20, 2.5, st.aisle.z)
  } else if (kind === 'top') {
    const dist = Math.max(size.x / camera.aspect, size.z) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) * 1.08 // fit both the width and the depth
    camera.position.set(c.x, dist, c.z + 0.01); controls.target.copy(c)
  } else {
    const dist = fit(Math.max(size.x, size.z)) * 0.66
    camera.position.set(c.x - dist * 0.1, dist * 0.6, c.z + dist * 0.75); controls.target.copy(c)
  }
  camera.lookAt(controls.target); controls.update()
}

function showCallouts(world, kind) {
  world.traverse(o => {
    if (o.userData.callout) o.visible = kind !== 'end' // standing in the aisle the arrows would crowd the view
  })
}
function showNames(world, on) { world.traverse(o => { if (o.userData.nameTag) o.visible = on }) }
function showAisles(world, on) { world.traverse(o => { if (o.userData.aisleSign) o.visible = on }) }

// Product search: an orange box on the section, a brighter band at the shelf, and a pin label above it.
function highlightNodes(spots) {
  const group = new THREE.Group()
  spots.forEach((sp, i) => {
    const b = sp.box, w = b.x1 - b.x0, d = b.y1 - b.y0, h = Math.max(0.3, b.z1 - b.z0)
    const geo = new THREE.BoxGeometry(w, h, d)
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: '#f59e0b', transparent: true, opacity: i === 0 ? 0.28 : 0.16, depthWrite: false, depthTest: false }))
    mesh.position.set(b.x0 + w / 2, b.z0 + h / 2, -(b.y0 + d / 2)); mesh.renderOrder = 8
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: '#d97706', depthTest: false, transparent: true }))
    edges.position.copy(mesh.position); edges.renderOrder = 9
    group.add(mesh, edges)
    if (sp.band) {
      const bh = Math.max(0.25, sp.band.z1 - sp.band.z0)
      const band = new THREE.Mesh(new THREE.BoxGeometry(w + 0.2, bh, d + 0.2), new THREE.MeshBasicMaterial({ color: '#ff7a00', transparent: true, opacity: 0.75, depthWrite: false, depthTest: false }))
      band.position.set(b.x0 + w / 2, sp.band.z0 + bh / 2, -(b.y0 + d / 2)); band.renderOrder = 10
      group.add(band)
    }
    const label = sized(textSprite(`📍 ${sp.text}`, sp.product || '', { size: 64 }), i === 0 ? 11 : 8)
    label.position.set(b.x0 + w / 2, b.z1 + (i === 0 ? 4.2 : 3), -(b.y0 + d / 2)); label.renderOrder = 13
    group.add(label)
  })
  return group
}

export default function SimpleStoreMap({ map, selectedId, onSelect, onError, viewNonce = 0, viewKind = 'overview', names = true, aisles = [], aisleSigns = true, highlight = null, onAisle = null, pickedAisles = [] }) {
  const hostRef = useRef(null)
  const stRef = useRef({})
  const key = useMemo(() => JSON.stringify({ b: map.building, s: map.segments, f: map.floor, fr: map.fromRight, o: allMapObjects(map).filter(o => o.visible === false).map(o => o.id), a: (aisles || []).map(a => [a.code, a.name, a.active, a.location_type, a.map_left, a.map_right]) }), [map, aisles])

  // renderer, camera, controls — once
  useEffect(() => {
    const host = hostRef.current, st = stRef.current
    let renderer
    try { renderer = new THREE.WebGLRenderer({ antialias: true }) } catch { onError && onError('This device could not start 3D drawing (WebGL).'); return undefined }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.outputColorSpace = THREE.SRGBColorSpace
    host.appendChild(renderer.domElement)
    const scene = new THREE.Scene(); scene.background = new THREE.Color('#f4f5f7')
    scene.add(new THREE.HemisphereLight('#ffffff', '#d4d4d8', 1.6))
    const sun = new THREE.DirectionalLight('#ffffff', 1.3); sun.castShadow = true
    sun.shadow.mapSize.set(4096, 4096); sun.shadow.radius = 5; sun.shadow.bias = -0.0005
    scene.add(sun, sun.target)
    const camera = new THREE.PerspectiveCamera(35, 1, 0.5, 3000)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.maxPolarAngle = Math.PI / 2 - 0.03
    Object.assign(st, { renderer, scene, camera, controls, sun, dirty: true, world: null, viewKind: 'overview' })
    const draw = () => { st.raf = requestAnimationFrame(draw); if (st.dirty) { st.dirty = false; renderer.render(scene, camera) } }
    controls.addEventListener('change', () => { st.dirty = true })
    controls.addEventListener('start', () => { st.userMoved = true })
    const resize = () => {
      const w = host.clientWidth || 1, h = host.clientHeight || 1
      renderer.setSize(w, h, false); renderer.domElement.style.width = '100%'; renderer.domElement.style.height = '100%'
      camera.aspect = w / h; camera.updateProjectionMatrix()
      if (st.box && !st.userMoved) frame(camera, controls, st, st.viewKind)
      st.dirty = true
    }
    const ro = new ResizeObserver(resize); ro.observe(host); resize()
    // click = select a fixture (a drag that turns the view is not a click)
    let down = null
    const onDown = e => { down = [e.clientX, e.clientY] }
    const onUp = e => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5 || !st.world) return
      const r = renderer.domElement.getBoundingClientRect()
      const rc = new THREE.Raycaster(); rc.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera)
      const hit = rc.intersectObjects(st.world.children, true).find(i => i.object.visible && ((i.object.isMesh && i.object.userData.id) || i.object.userData.aisleId))
      if (hit && hit.object.userData.aisleId) { st.onAisle && st.onAisle(hit.object.userData.aisleId); return }
      st.onSelect && st.onSelect(hit ? hit.object.userData.id : null)
    }
    renderer.domElement.addEventListener('pointerdown', onDown); renderer.domElement.addEventListener('pointerup', onUp)
    draw()
    return () => {
      cancelAnimationFrame(st.raf); ro.disconnect(); controls.dispose()
      renderer.domElement.removeEventListener('pointerdown', onDown); renderer.domElement.removeEventListener('pointerup', onUp)
      if (st.world) disposeTree(st.world)
      renderer.dispose(); renderer.domElement.remove()
      stRef.current = {}
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  stRef.current.onSelect = onSelect
  stRef.current.onAisle = onAisle

  // the store — rebuilt when the layout changes
  useEffect(() => {
    const st = stRef.current
    if (!st.scene) return
    if (st.world) { st.scene.remove(st.world); disposeTree(st.world) }
    const world = buildStore(map, aisles)
    const L = map.building.length, D = map.building.depth
    const box = new THREE.Box3(new THREE.Vector3(-1, 0, -D - 1), new THREE.Vector3(L + 1, map.building.wallHeight, 1))
    // the grocery aisle between the first two gondola runs (by distance from the parking-lot wall) — the 'Aisle end' spot
    const runs = world.children.filter(g => g.userData.kind === 'gondola').map(g => { g.updateMatrixWorld(true); const b = new THREE.Box3(); g.traverse(o => { if (o.isInstancedMesh) { o.computeBoundingBox(); b.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld)) } }); return b }).sort((a, b) => b.max.z - a.max.z)
    st.aisle = runs.length > 1 ? { x0: Math.min(runs[0].min.x, runs[1].min.x), z: (runs[0].getCenter(new THREE.Vector3()).z + runs[1].getCenter(new THREE.Vector3()).z) / 2 } : null
    const c = box.getCenter(new THREE.Vector3()), r = Math.max(L, D) / 2 + 10, sc = st.sun.shadow.camera
    Object.assign(sc, { left: -r, right: r, top: r, bottom: -r, near: 1, far: 400 }); sc.updateProjectionMatrix()
    st.sun.position.set(c.x - 50, 110, c.z + 70); st.sun.target.position.copy(c)
    showCallouts(world, st.viewKind); showNames(world, st.names !== false); showAisles(world, st.aisleSigns !== false)
    st.scene.add(world); st.world = world; st.box = box
    if (!st.framed) { frame(st.camera, st.controls, st, st.viewKind); st.framed = true }
    st.dirty = true
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  // the picked fixture gets green outlines
  useEffect(() => {
    const st = stRef.current
    if (!st.world) return
    for (const g of st.world.children) if (g.userData.lineMat) g.userData.lineMat.color.set(g.userData.id === selectedId ? SELECTED : OUTLINE)
    st.dirty = true
  }, [selectedId, key])

  // aisles picked in "Show what is in an aisle" (or by clicking) light up orange
  useEffect(() => {
    const st = stRef.current
    if (!st.world) return
    const picked = new Set((pickedAisles || []).map(String))
    st.world.traverse(o => {
      if (!o.userData.stripe) return
      const on = picked.has(String(o.userData.aisleId))
      o.material.color.set(on ? '#f59e0b' : '#7fd09a')
      o.material.opacity = on ? 0.6 : 0.35
    })
    st.dirty = true
  }, [pickedAisles, key])

  // product search highlight (kept outside the store group, so a layout rebuild doesn't drop it) + fly the camera there
  useEffect(() => {
    const st = stRef.current
    if (!st.scene) return
    if (st.hl) { st.scene.remove(st.hl); disposeTree(st.hl); st.hl = null }
    const spots = highlight?.spots || []
    // measurement callouts would crowd the highlight — hide them while a product is shown
    if (st.world) showCallouts(st.world, spots.length ? 'end' : st.viewKind)
    if (!spots.length) { st.dirty = true; return }
    st.hl = highlightNodes(spots); st.scene.add(st.hl)
    const f = spots[0].focus
    st.camera.position.set(f.x - 6, 26, -f.y + 30); st.controls.target.set(f.x, Math.min(3, f.z), -f.y)
    st.camera.lookAt(st.controls.target); st.controls.update(); st.userMoved = true
    st.dirty = true
  }, [highlight])

  // name tags on / off
  useEffect(() => { const st = stRef.current; st.names = names; if (st.world) { showNames(st.world, names); st.dirty = true } }, [names])
  useEffect(() => { const st = stRef.current; st.aisleSigns = aisleSigns; if (st.world) { showAisles(st.world, aisleSigns); st.dirty = true } }, [aisleSigns])

  // the view buttons
  useEffect(() => {
    const st = stRef.current
    st.viewKind = viewKind
    if (!st.box || !viewNonce) return
    st.userMoved = false; frame(st.camera, st.controls, st, viewKind); showCallouts(st.world, viewKind); st.dirty = true
  }, [viewNonce]) // eslint-disable-line react-hooks/exhaustive-deps

  return <div className="sm-canvas sm-canvas--sketch" ref={hostRef} data-testid="simple-store-map" />
}

function disposeTree(root) {
  root.traverse(o => {
    if (o.geometry && o.geometry !== boxGeo) o.geometry.dispose()
    if (o.material) for (const m of [].concat(o.material)) { if (m.map) m.map.dispose(); m.dispose() }
  })
}
