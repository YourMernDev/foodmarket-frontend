// Walk Mode's first-person player controller — a self-contained input/physics component, not a React component and not
// tied to the rendered scene graph (it only ever touches the camera it was given and the DOM element it locks the pointer
// to). StoreMap3D.jsx owns the three.js scene, builds the collider list from the map objects (mapCollision.js) and hands
// this controller a `raycast()` function for "what interactive thing is the crosshair over"; this controller owns
// everything about being a person walking around: position, velocity/heading, walk vs. sprint speed, eye height, yaw/pitch,
// collision resolution, ground height, and turning object-targeting into an E-key interaction.
//
// Usage (see StoreMap3D.jsx): const player = createPlayerController({ camera, domElement, raycast, onHud, onInteract })
//   player.setColliders(list)         // rebuild after the map/layers change — NOT every frame
//   player.setInteractables(labelFn)  // labelFn(id) -> string | null (null = not interactive), same cadence
//   player.setBuilding({ length, depth })
//   player.enter(spawn)  /  player.exit()
//   player.setKey(name, bool)         // for on-screen touch buttons (WalkPad)
//   player.requestLock() / player.isActive()
//   player.update(dt)                 // every render frame while active; returns true if the camera moved (redraw needed)
//   player.dispose()

// Centralised tuning — the numbers requirement 12 asked to keep out of the rest of the code.
export const WALK = {
  EYE_HEIGHT: 5.6,        // ft — within the 5.5-5.8 ft "realistic eye height" the spec asked for
  PLAYER_RADIUS: 0.85,    // ft — ~1.7 ft shoulder width, inside the requested 1.5-2 ft
  WALK_SPEED: 5,          // ft/s — an unhurried walking pace
  SPRINT_SPEED: 11,       // ft/s — a brisk jog, not flight
  TURN_SPEED: 1.8,        // rad/s, keyboard turning fallback (Q / ← / →) when the mouse isn't driving the view
  MOUSE_SENSITIVITY: 0.0022, // rad per pixel of pointer-lock mouse movement
  PITCH_LIMIT: 1.5,       // rad (~86°) — can look almost straight up/down, never flips over (< π/2 = 90°)
  INTERACT_DISTANCE: 8,   // ft — how far the crosshair can reach to target something
  STEP_HEIGHT: 0.6,       // ft (~7 in) — the auto-step the ground-height smoothing below is built to allow
  GROUND_SMOOTH: 6,       // ft/s — how fast the eye height eases to a new ground level (sidewalk curb, etc.)
}

// A dev-only switch: flip to true locally to see the collision boxes as translucent wireframes while walking. Not
// exposed in the UI on purpose (requirement 33 — "developer-only... can be a simple local development constant").
export const SHOW_COLLIDERS = false

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const norm2 = (a, b) => Math.hypot(a, b) || 1

export function createPlayerController({ camera, domElement, raycast, onHud, onInteract }) {
  const st = {
    active: false, locked: false,
    x: 0, z: 0, y: 0, yaw: 0, pitch: 0, groundY: 0,
    keys: {}, drag: null, last: 0, raycastEvery: 3, frame: 0,
    colliders: [], interactLabel: () => null, building: { length: 160, depth: 60 },
    targetId: null, targetLabel: '',
  }
  let hud = { active: false, locked: false, targetId: null, targetLabel: '' }
  const pushHud = () => {
    const next = { active: st.active, locked: st.locked, targetId: st.targetId, targetLabel: st.targetLabel }
    if (next.active !== hud.active || next.locked !== hud.locked || next.targetId !== hud.targetId) { hud = next; onHud && onHud(hud) }
  }

  // ── collision ──────────────────────────────────────────────────────────────
  function canStand(x, z) {
    const { length, depth } = st.building
    // The outer play area: the building plus the drawn parking lot / grounds around it, padded a little past the asphalt
    // so the player is stopped by an invisible edge instead of seeing the world end.
    if (x < -66 || x > length + 66 || z < -(depth + 5) || z > 158) return false
    const R = WALK.PLAYER_RADIUS
    for (const c of st.colliders) if (x > c.x0 - R && x < c.x1 + R && z > c.z0 - R && z < c.z1 + R) return false
    return true
  }
  // Ground level a few inches either side of flat: the sidewalk sits a little proud of the parking lot, matching the
  // visual geometry in StoreMap3D.jsx. Eased in update() rather than snapped, so a small curb is a step, not a jump —
  // the hook the spec asked to leave in place for a real step-height system later.
  function groundHeightAt(x, z) {
    const { length, depth } = st.building
    if (x >= 0 && x <= length && z <= 0 && z >= -depth) return 0 // inside the store
    if (z > 0 && z < 12) return 0.06 // the sidewalk strip along the front wall
    return -0.02 // parking-lot asphalt
  }

  // ── data the host refreshes when the map / layers change (not every frame) ──
  function setColliders(list) { st.colliders = list || [] }
  function setInteractables(labelFn) { st.interactLabel = labelFn || (() => null) }
  function setBuilding(b) { if (b) st.building = b }

  // ── entering / leaving ────────────────────────────────────────────────────
  function placeNear(x0, z0) {
    if (canStand(x0, z0)) return [x0, z0]
    for (let r = 1; r <= 40; r++) for (const [dx, dz] of [[0, -r], [0, r], [-r, 0], [r, 0]]) if (canStand(x0 + dx, z0 + dz)) return [x0 + dx, z0 + dz]
    return [x0, z0]
  }
  function enter(spawn) {
    const [x, z] = placeNear(spawn.position.x, spawn.position.z)
    st.x = x; st.z = z; st.yaw = spawn.yaw || 0; st.pitch = -0.03
    st.groundY = groundHeightAt(x, z); st.y = st.groundY
    st.keys = {}; st.drag = null; st.locked = false; st.active = true; st.last = performance.now(); st.targetId = null; st.targetLabel = ''
    camera.fov = 68; camera.near = 0.3; camera.rotation.order = 'YXZ'; camera.updateProjectionMatrix()
    camera.position.set(st.x, st.y + WALK.EYE_HEIGHT, st.z); camera.rotation.set(st.pitch, st.yaw, 0, 'YXZ')
    attachListeners()
    pushHud()
  }
  function exit() {
    if (!st.active) return
    st.active = false; st.keys = {}; st.drag = null; st.locked = false; st.targetId = null
    detachListeners()
    if (document.pointerLockElement === domElement) try { document.exitPointerLock() } catch { /* ignore */ }
    camera.fov = 45; camera.near = 0.5; camera.rotation.order = 'XYZ'; camera.updateProjectionMatrix()
    pushHud()
  }
  function requestLock() { if (st.active) try { domElement.requestPointerLock() } catch { /* ignore */ } }

  // ── movement (delta-time based; W/S/A/D or the arrows, Shift to sprint) ──
  function stepMove(dt) {
    const k = st.keys
    const fwd = (k.f ? 1 : 0) - (k.b ? 1 : 0), side = (k.r ? 1 : 0) - (k.l ? 1 : 0)
    let moved = false
    if (fwd || side) {
      const speed = k.fast ? WALK.SPRINT_SPEED : WALK.WALK_SPEED
      const step = (speed * dt) / norm2(fwd, side)
      // horizontal heading only — pitch never affects movement, so looking up/down cannot make the player fly (req. 13)
      const dx = (-Math.sin(st.yaw) * fwd + Math.cos(st.yaw) * side) * step
      const dz = (-Math.cos(st.yaw) * fwd - Math.sin(st.yaw) * side) * step
      if (canStand(st.x + dx, st.z)) { st.x += dx; moved = true } // resolved per axis: sliding along a wall instead of sticking
      if (canStand(st.x, st.z + dz)) { st.z += dz; moved = true }
    }
    if (k.tl || k.tr) { st.yaw += ((k.tl ? 1 : 0) - (k.tr ? 1 : 0)) * WALK.TURN_SPEED * dt; moved = true }
    return moved
  }

  // ── per-frame update: movement, ground height, camera transform, throttled target raycast ──
  function update() {
    if (!st.active) return false
    const now = performance.now(), dt = Math.min(0.1, (now - (st.last || now)) / 1000); st.last = now
    const moved = stepMove(dt)
    const targetGround = groundHeightAt(st.x, st.z)
    if (Math.abs(targetGround - st.groundY) > 0.001) { const maxStep = WALK.GROUND_SMOOTH * dt; const d = targetGround - st.groundY; st.groundY += Math.abs(d) <= maxStep ? d : Math.sign(d) * maxStep }
    st.y = st.groundY
    camera.position.set(st.x, st.y + WALK.EYE_HEIGHT, st.z)
    camera.rotation.set(st.pitch, st.yaw, 0, 'YXZ')

    st.frame++
    if (raycast && st.frame % st.raycastEvery === 0) {
      const hit = raycast(camera)
      const label = hit && hit.distance <= WALK.INTERACT_DISTANCE ? st.interactLabel(hit.id) : null
      const nextId = label ? hit.id : null
      if (nextId !== st.targetId) { st.targetId = nextId; st.targetLabel = label || ''; pushHud() }
    }
    return moved
  }

  // ── keyboard / mouse (attached only while active, so nothing leaks when Walk Mode is off) ──
  const KEY_MAP = { KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', KeyA: 'l', KeyD: 'r', KeyQ: 'tl', ArrowLeft: 'tl', ArrowRight: 'tr' }
  const isTyping = e => { const t = e.target; return !!t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable) }
  function onKeyDown(e) {
    if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return
    if (e.code === 'Escape') { if (document.pointerLockElement === domElement) document.exitPointerLock(); return } // Esc only releases the mouse — "Return to Map View" is the explicit exit
    if (e.key === 'Shift') { st.keys.fast = true; return }
    if (e.code === 'KeyE') { if (st.targetId) { onInteract && onInteract(st.targetId); if (document.pointerLockElement === domElement) document.exitPointerLock() } return }
    if (e.code === 'Space') { e.preventDefault(); return } // reserved — no jumping yet
    const k = KEY_MAP[e.code]; if (k) { st.keys[k] = true; e.preventDefault() }
  }
  function onKeyUp(e) { if (e.key === 'Shift') st.keys.fast = false; const k = KEY_MAP[e.code]; if (k) st.keys[k] = false }
  function resetKeys() { st.keys = {} } // window blur, pointer-lock loss, mode switch — never leave a key "stuck" down

  function onPointerLockChange() {
    st.locked = document.pointerLockElement === domElement
    if (!st.locked) resetKeys()
    pushHud()
  }
  function onPointerLockError() { st.locked = false; resetKeys(); pushHud() }
  function onMouseMove(e) {
    if (!st.locked) return
    st.yaw -= e.movementX * WALK.MOUSE_SENSITIVITY
    st.pitch = clamp(st.pitch - e.movementY * WALK.MOUSE_SENSITIVITY, -WALK.PITCH_LIMIT, WALK.PITCH_LIMIT)
  }
  // Touch / no-pointer-lock fallback: drag to look, exactly like before, but only while NOT pointer-locked so it never
  // fights the locked mouse-look above.
  function onDragDown(e) { if (st.active && !st.locked) { st.drag = { id: e.pointerId, x: e.clientX, y: e.clientY }; try { domElement.setPointerCapture(e.pointerId) } catch { /* ignore */ } } }
  function onDragMove(e) {
    if (!st.drag || st.drag.id !== e.pointerId) return
    st.yaw += (e.clientX - st.drag.x) * 0.0045
    st.pitch = clamp(st.pitch + (e.clientY - st.drag.y) * 0.0035, -WALK.PITCH_LIMIT, WALK.PITCH_LIMIT)
    st.drag.x = e.clientX; st.drag.y = e.clientY
  }
  function onDragUp() { st.drag = null }

  function attachListeners() {
    document.addEventListener('pointerlockchange', onPointerLockChange)
    document.addEventListener('pointerlockerror', onPointerLockError)
    document.addEventListener('mousemove', onMouseMove)
    window.addEventListener('keydown', onKeyDown); window.addEventListener('keyup', onKeyUp); window.addEventListener('blur', resetKeys)
    domElement.addEventListener('pointerdown', onDragDown); domElement.addEventListener('pointermove', onDragMove)
    domElement.addEventListener('pointerup', onDragUp); domElement.addEventListener('pointercancel', onDragUp)
  }
  function detachListeners() {
    document.removeEventListener('pointerlockchange', onPointerLockChange)
    document.removeEventListener('pointerlockerror', onPointerLockError)
    document.removeEventListener('mousemove', onMouseMove)
    window.removeEventListener('keydown', onKeyDown); window.removeEventListener('keyup', onKeyUp); window.removeEventListener('blur', resetKeys)
    domElement.removeEventListener('pointerdown', onDragDown); domElement.removeEventListener('pointermove', onDragMove)
    domElement.removeEventListener('pointerup', onDragUp); domElement.removeEventListener('pointercancel', onDragUp)
  }

  return {
    setColliders, setInteractables, setBuilding, getColliders: () => st.colliders,
    enter, exit, requestLock,
    isActive: () => st.active, isLocked: () => st.locked, getTargetId: () => st.targetId,
    setKey: (name, on) => { st.keys[name] = on }, // WalkPad's on-screen buttons
    update,
    dispose() { detachListeners() },
  }
}
