// Measure tool overlay: two markers, a line and a "23 ft 4 in" label drawn over the scene (never saved).
// Distance is measured along the floor (horizontal), between the two clicked points.
import * as THREE from 'three'
import { formatFeetInches } from './mapUnits.js'

export const measureDistance = (a, b) => (a && b ? Math.hypot(b.x - a.x, b.z - a.z) : 0)

export function createMeasureOverlay(scene, makeLabel) {
  const group = new THREE.Group(); group.userData.noPick = true
  scene.add(group)
  const clear = () => {
    for (const c of [...group.children]) {
      group.remove(c)
      c.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose() } })
    }
  }
  const marker = p => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.55, 14, 12), new THREE.MeshBasicMaterial({ color: '#4f46e5', depthTest: false }))
    m.position.set(p.x, 0.5, p.z); m.renderOrder = 30; return m
  }
  return {
    // a / b: { x, z } or null
    update(a, b) {
      clear()
      if (a) group.add(marker(a))
      if (b) group.add(marker(b))
      if (a && b) {
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(a.x, 0.5, a.z), new THREE.Vector3(b.x, 0.5, b.z)]), new THREE.LineBasicMaterial({ color: '#4f46e5', depthTest: false }))
        line.renderOrder = 30; group.add(line)
        const l = makeLabel(formatFeetInches(measureDistance(a, b)), '', { accent: '#4f46e5' })
        l.material.depthTest = false; l.renderOrder = 31; l.scale.set(11, 11 * 200 / 640, 1); l.position.set((a.x + b.x) / 2, 3, (a.z + b.z) / 2)
        group.add(l)
      }
    },
    dispose() { clear(); scene.remove(group) },
  }
}
