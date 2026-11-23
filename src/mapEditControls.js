// Edit Map: on-map move / rotate / resize handles (three.js TransformControls).
//
// The handles are attached to an invisible proxy that stands at the selected object's centre — the object itself is not
// touched while dragging. Two callbacks tell StoreMap3D what happened:
//   onLive(d)          every frame of a drag: d = { dx, dz, rotationDeg, scale:{x,y,z}, position:{x,z} } so the object / outline can follow
//   onCommit(id, patch) once, when the drag ends: patch = { position?, rotation?, dimensions? } in map units (feet, degrees)
// The map data is only changed by onCommit (through patchMapObject in mapObjects.js, which refuses locked objects).
import * as THREE from 'three'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'

const r2 = n => Math.round(n * 100) / 100
const normDeg = d => ((d % 360) + 360) % 360
const angleDiff = (a, b) => { const d = Math.abs(normDeg(a) - normDeg(b)); return Math.min(d, 360 - d) }

export function createEditController({ scene, camera, domElement, orbit, onLive, onCommit }) {
  const tc = new TransformControls(camera, domElement)
  const helper = typeof tc.getHelper === 'function' ? tc.getHelper() : tc
  scene.add(helper)
  const proxy = new THREE.Object3D(); scene.add(proxy)
  tc.setSpace('local'); tc.setSize(0.85); tc.setTranslationSnap(0.5); tc.setScaleSnap(0.05)

  let cur = null   // { id, obj, tool }
  let start = null // proxy pose when the drag began

  const rotationDeg = () => normDeg((2 * Math.atan2(proxy.quaternion.y, proxy.quaternion.w) * 180) / Math.PI) // pure turn about the vertical axis
  const pose = () => ({ x: proxy.position.x, z: proxy.position.z, rot: rotationDeg() })

  const onDrag = e => {
    orbit.enabled = !e.value // the camera must not orbit while a handle is being dragged
    if (e.value) start = pose()
    else if (cur && start) { commit(); start = null }
  }
  const onChange = () => {
    if (!cur || !start) return
    const p = pose()
    onLive({ dx: p.x - start.x, dz: p.z - start.z, rotationDeg: p.rot, scale: { x: proxy.scale.x, y: proxy.scale.y, z: proxy.scale.z }, position: { x: p.x, z: p.z } })
  }
  tc.addEventListener('dragging-changed', onDrag)
  tc.addEventListener('objectChange', onChange)

  function commit() {
    const o = cur.obj, p = pose(), s = proxy.scale, patch = {}
    if (Math.abs(p.x - o.position.x) > 1e-3 || Math.abs(p.z - o.position.z) > 1e-3) patch.position = { x: r2(p.x), z: r2(p.z) }
    if (angleDiff(p.rot, o.rotation) > 0.05) patch.rotation = r2(p.rot)
    if (Math.abs(s.x - 1) > 1e-3 || Math.abs(s.y - 1) > 1e-3 || Math.abs(s.z - 1) > 1e-3) {
      patch.dimensions = { width: r2(o.dimensions.width * s.x), height: r2(o.dimensions.height * s.y), depth: r2(o.dimensions.depth * s.z) }
    }
    proxy.scale.set(1, 1, 1)
    if (Object.keys(patch).length) onCommit(o.id, patch)
  }

  function setTool(tool) {
    if (!cur) return
    cur.tool = tool
    tc.setMode(tool)
    tc.showX = tool !== 'rotate'; tc.showY = tool !== 'translate' && !(tool === 'scale' && cur.flat); tc.showZ = tool !== 'rotate'
    // fixtures that come from the store layout only face the wall or a side wall → quarter turns
    tc.setRotationSnap(THREE.MathUtils.degToRad(cur.obj.metadata && cur.obj.metadata.source === 'floor' ? 90 : 15))
  }

  return {
    // Show handles on this object (must be editable and unlocked — the caller checks).
    attach(obj, tool) {
      cur = { id: obj.id, obj, tool, flat: obj.type === 'parking_space' }
      const o = obj.position
      proxy.position.set(o.x, o.y + Math.max(0.3, Math.min(obj.dimensions.height / 2, 4)), o.z)
      proxy.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), (obj.rotation * Math.PI) / 180)
      proxy.scale.set(1, 1, 1); proxy.updateMatrixWorld(true)
      tc.attach(proxy); setTool(tool)
    },
    detach() { cur = null; start = null; tc.detach(); orbit.enabled = true },
    setTool,
    isDragging: () => !!tc.dragging,
    isHoveringHandle: () => tc.axis !== null && tc.axis !== undefined,
    dispose() { tc.detach(); tc.dispose(); scene.remove(helper); scene.remove(proxy); orbit.enabled = true },
    _tc: tc, _proxy: proxy, // read by the browser tests only
  }
}
