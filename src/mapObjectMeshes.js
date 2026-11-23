// Turns map objects (mapObjects.js) into three.js objects. StoreMap3D.jsx calls buildMapObjects() and buildTaskMarkers() and
// never needs to know about individual object types: a type's look is chosen by its `renderer` in mapObjectTypes.js.
//
// Performance: all parking spaces share THREE InstancedMesh draws (painted lines, tinted special spaces, an invisible pick
// layer) however many there are. Other objects are small groups; a `visible: false` object is not built at all.
//
// Objects that come from the store's own fixtures / wall sections (metadata.source) are drawn by StoreMap3D's existing fixture
// builder and are skipped here.
import * as THREE from 'three'
import { OBJECT_TYPES, PARKING_TYPE_COLORS } from './mapObjectTypes.js'
import { layerOfObject } from './mapLayers.js'
import { TASK_PRIORITY_COLORS, taskPosition, taskSelectId } from './mapTasks.js'

const DEG = Math.PI / 180
const Y_UP = new THREE.Vector3(0, 1, 0)
const ONE = new THREE.Vector3(1, 1, 1)
const IDENTITY_Q = new THREE.Quaternion()

// ── round icons for emergency / utility equipment (drawn with canvas paths, so no emoji fonts are needed) ───
function iconTexture(kind, color) {
  const c = document.createElement('canvas'); c.width = c.height = 128
  const g = c.getContext('2d')
  g.fillStyle = '#ffffff'; g.beginPath(); g.arc(64, 64, 58, 0, Math.PI * 2); g.fill()
  g.lineWidth = 8; g.strokeStyle = color; g.stroke()
  g.fillStyle = color; g.strokeStyle = color; g.lineJoin = 'round'; g.lineCap = 'round'
  if (kind === 'cross') { g.fillRect(52, 26, 24, 76); g.fillRect(26, 52, 76, 24) }
  else if (kind === 'bolt') { g.beginPath(); g.moveTo(74, 18); g.lineTo(38, 72); g.lineTo(60, 72); g.lineTo(52, 110); g.lineTo(92, 52); g.lineTo(68, 52); g.closePath(); g.fill() }
  else if (kind === 'extinguisher') {
    g.beginPath(); g.roundRect ? g.roundRect(46, 46, 34, 58, 8) : g.rect(46, 46, 34, 58); g.fill()
    g.fillRect(56, 30, 14, 18); g.fillRect(52, 24, 32, 8)
    g.lineWidth = 6; g.beginPath(); g.moveTo(84, 30); g.quadraticCurveTo(102, 40, 92, 72); g.stroke()
  } else if (kind === 'exit') { g.font = '700 38px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('EXIT', 64, 66) }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

const stallMatrix = (o, lx, ly, lz, sx, sy, sz) => new THREE.Matrix4()
  .compose(new THREE.Vector3(o.position.x, o.position.y, o.position.z), new THREE.Quaternion().setFromAxisAngle(Y_UP, o.rotation * DEG), ONE)
  .multiply(new THREE.Matrix4().compose(new THREE.Vector3(lx, ly, lz), IDENTITY_Q, new THREE.Vector3(sx, sy, sz)))

function instanced(boxGeo, material, items) {
  const mesh = new THREE.InstancedMesh(boxGeo, material, items.length)
  const col = new THREE.Color()
  items.forEach((it, i) => { mesh.setMatrixAt(i, it.matrix); if (it.color) mesh.setColorAt(i, col.set(it.color)) })
  mesh.instanceMatrix.needsUpdate = true
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  return mesh
}

// All parking spaces: painted side lines (+ the closing line of the north middle row), tinted special spaces, invisible pick boxes.
function buildStalls(stalls, boxGeo) {
  const lines = [], tints = [], picks = []
  for (const o of stalls) {
    if (!o.visible) continue
    const { width: w, depth: d } = o.dimensions
    lines.push({ matrix: stallMatrix(o, -w / 2, 0.015, 0, 0.35, 0.03, d) }, { matrix: stallMatrix(o, w / 2, 0.015, 0, 0.35, 0.03, d) })
    if (o.metadata.backLine) lines.push({ matrix: stallMatrix(o, 0, 0.015, d / 2, w, 0.03, 0.35) })
    const t = o.metadata.parkingType
    if (t && PARKING_TYPE_COLORS[t]) tints.push({ matrix: stallMatrix(o, 0, 0.012, 0, w, 0.02, d), color: PARKING_TYPE_COLORS[t] })
    picks.push({ matrix: stallMatrix(o, 0, 0.2, 0, w, 0.4, d), id: o.id })
  }
  const out = []
  if (lines.length) { const m = instanced(boxGeo, new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.7 }), lines); m.userData.noPick = true; out.push(m) }
  if (tints.length) { const m = instanced(boxGeo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, transparent: true, opacity: 0.55 }), tints); m.userData.noPick = true; out.push(m) }
  if (picks.length) {
    const m = instanced(boxGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }), picks)
    m.userData.instanceIds = picks.map(p => p.id); out.push(m)
  }
  for (const m of out) { m.userData.layer = 'parking'; m.castShadow = false; m.receiveShadow = false }
  return out
}

// One (non-parking) object: a group whose origin is the object's footprint centre, turned by its rotation.
function buildOne(o, ctx) {
  const def = OBJECT_TYPES[o.type] || OBJECT_TYPES.custom
  const { width: w, height: h, depth: d } = o.dimensions
  const { solid } = ctx
  const outer = new THREE.Group()
  outer.position.set(o.position.x, o.position.y, o.position.z); outer.rotation.y = o.rotation * DEG
  outer.userData.objectId = o.id; outer.userData.centered = true
  const label = (sub, accent) => {
    const l = ctx.makeLabel(o.name, sub, { accent }); const lw = Math.min(15, Math.max(7, w * 0.9)); l.scale.set(lw, lw * 200 / 640, 1)
    l.position.set(0, h + 1.7, 0); outer.add(l)
  }
  const sizeText = `${Math.round(w * 10) / 10} ft`
  switch (def.renderer) {
    case 'fixture': {
      const local = { id: o.id, name: o.name, kind: def.fixtureKind, length: w, depth: d, height: h, doors: Number(o.metadata.doors) || 0, door: o.metadata.door || 'entrance', x0: 0, x1: w, cx: w / 2 }
      const inner = ctx.buildFixture(local); inner.position.set(-w / 2, 0, d / 2); outer.add(inner)
      label(sizeText, def.color); break
    }
    case 'table': {
      outer.add(solid(w, 0.25, d, 0, h - 0.125, 0, def.color))
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) outer.add(solid(0.25, h - 0.25, 0.25, sx * (w / 2 - 0.25), (h - 0.25) / 2, sz * (d / 2 - 0.25), '#78350f'))
      break
    }
    case 'tree': {
      const ht = h * 0.35, rc = Math.max(1, Math.min(w, d) / 2)
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.4, ht, 8), new THREE.MeshStandardMaterial({ color: '#6b4423', roughness: 1 })); trunk.position.y = ht / 2; trunk.castShadow = true
      const crown = new THREE.Mesh(new THREE.SphereGeometry(rc, 12, 10), new THREE.MeshStandardMaterial({ color: def.color, roughness: 1 })); crown.position.y = ht + rc * 0.75; crown.castShadow = true
      outer.add(trunk, crown); break
    }
    case 'pole': {
      const r = Math.max(0.25, Math.min(w, d) / 4)
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.8, r, h, 8), new THREE.MeshStandardMaterial({ color: def.color, roughness: 0.6 })); pole.position.y = h / 2; pole.castShadow = true
      outer.add(pole, solid(2.4, 0.4, 0.9, 0, h, 0, '#334155'), solid(2.0, 0.08, 0.6, 0, h - 0.24, 0, '#fef9c3', { emissive: '#fde68a', emissiveIntensity: 0.6 })); break
    }
    case 'marker': {
      if (def.icon === 'extinguisher') {
        const body = new THREE.Mesh(new THREE.CylinderGeometry(w / 2, w / 2, h, 12), new THREE.MeshStandardMaterial({ color: def.color, roughness: 0.5 })); body.position.y = h / 2; body.castShadow = true
        outer.add(body, solid(w * 0.5, 0.25, w * 0.5, 0, h + 0.12, 0, '#111827'))
      } else if (def.icon === 'bolt') { outer.add(solid(w, h, d, 0, h / 2, 0, '#94a3b8'), solid(w * 0.9, 0.35, d * 1.1, 0, h * 0.8, 0, def.color)) }
      else if (def.icon === 'cross') { outer.add(solid(w, h, d, 0, h / 2, 0, '#f8fafc')) }
      else { outer.add(solid(w, h, d, 0, h / 2, 0, def.color)) }
      const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: ctx.icon(def.icon, def.color), transparent: true, depthTest: true }))
      spr.position.set(0, h + 1.8, 0); spr.scale.set(2.6, 2.6, 1); spr.userData.baseScale = 2.6; spr.userData.objectId = o.id; spr.userData.isIcon = true
      outer.add(spr); break
    }
    default: outer.add(solid(w, h, d, 0, h / 2, 0, def.color)); label(sizeText, def.color)
  }
  return outer
}

// Builds every object that the store's own fixture builder does not already draw.
//   ctx = { boxGeo, solid, makeLabel, buildFixture }    (StoreMap3D passes its helpers in, so there is no circular import)
// Returns { group, nodes: Map(id → node), layered: [nodes that a layer switch shows / hides] }.
export function buildMapObjects(objects, ctx) {
  const group = new THREE.Group(); group.userData.isObjects = true
  const nodes = new Map(), layered = []
  const icons = new Map()
  const c = { ...ctx, icon: (kind, color) => { const k = `${kind}|${color}`; if (!icons.has(k)) icons.set(k, iconTexture(kind, color)); return icons.get(k) } }
  for (const m of buildStalls(objects.filter(o => o.type === 'parking_space' && !(o.metadata && o.metadata.source)), ctx.boxGeo)) { group.add(m); layered.push(m) }
  for (const o of objects) {
    if (o.type === 'parking_space' || (o.metadata && o.metadata.source) || !o.visible) continue
    const node = buildOne(o, c)
    node.userData.layer = layerOfObject(o)
    nodes.set(o.id, node); group.add(node); layered.push(node)
  }
  return { group, nodes, layered }
}

// Pins for tasks. `tasks` is a list of map tasks (mapTasks.js). Returns { group, nodes: Map(taskSelectId → node), layered }.
export function buildTaskMarkers(tasks, objectsById, ctx) {
  const group = new THREE.Group(); group.userData.isTasks = true
  const nodes = new Map(), layered = []
  for (const t of tasks) {
    const p = taskPosition(t, objectsById); if (!p) continue
    const color = TASK_PRIORITY_COLORS[t.priority] || '#64748b'
    const pin = new THREE.Group(); pin.position.set(p.x, p.y + 0.3, p.z)
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.5, 12), new THREE.MeshStandardMaterial({ color, roughness: 0.5 })); cone.rotation.x = Math.PI; cone.position.y = 0.75
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.7, 14, 12), new THREE.MeshStandardMaterial({ color, roughness: 0.4 })); ball.position.y = 1.9
    pin.add(cone, ball)
    const l = ctx.makeLabel(t.title, `${t.id}${t.example ? ' · example' : ''}`, { accent: color }); l.scale.set(9, 9 * 200 / 640, 1); l.position.set(0, 4.3, 0); pin.add(l)
    pin.userData.taskSelectId = taskSelectId(t); pin.userData.layer = 'tasks'
    nodes.set(taskSelectId(t), pin); group.add(pin); layered.push(pin)
  }
  return { group, nodes, layered }
}
