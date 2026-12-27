import { useState, useEffect, useMemo, useRef, lazy, Suspense } from 'react'
import { fetchStoreMap, saveStoreMap, fetchAisles } from '../api.js'
import { layoutWall, GONDOLA } from '../storeMap.js'
import { allMapObjects, createMapObject, upsertObject, patchMapObject, deleteMapObject, duplicateMapObject, objectSource } from '../mapObjects.js'
import { typeLabel } from '../mapObjectTypes.js'
import { MAP_MODES } from '../mapModes.js'
import { layerOfObject, loadLayerMemory, saveLayerMemory } from '../mapLayers.js'
import { defaultSearchSources } from '../mapSearch.js'
import { EXAMPLE_TASKS, isTaskSelectId } from '../mapTasks.js'
import { getSpawnPoints, DEFAULT_SPAWN_ID } from '../mapSpawnPoints.js'
import { fmtFt } from '../mapUnits.js'
import {
  sanitizeFullMapDocument, defaultFullMapDocument, indexLocations, shelvesOf, positionsOf,
  isDepartmentSelectId, isProductSelectId,
  createFixture, patchFixture, deleteFixture, addShelf, removeShelf, reorderShelf, addPosition, removePosition, assignProduct, unassignPosition, duplicateFixtureStructure,
} from '../storeLocations.js'
import { productById } from '../demoProducts.js'
import MapModeSelector from './MapModeSelector.jsx'
import MapSearch from './MapSearch.jsx'
import MapLayers from './MapLayers.jsx'
import MeasureTool from './MeasureTool.jsx'
import MapEditor from './MapEditor.jsx'
import MapObjectPanel from './MapObjectPanel.jsx'
import MapLayoutLists from './MapLayoutLists.jsx'
import MapProductFind from './MapProductFind.jsx'
import { AisleContents, AisleShelves } from './FloorShelves.jsx'

// three.js is big — it only downloads when someone opens the Store Map tab.
const StoreMap3D = lazy(() => import('./StoreMap3D.jsx'))
const SimpleStoreMap = lazy(() => import('./SimpleStoreMap.jsx'))

const MAP_STYLES = [['detailed', 'Detailed 3D'], ['simple', 'Simple']]
const SIMPLE_VIEWS = [['overview', 'Overview'], ['top', 'Top down'], ['end', 'Grocery aisle end']]
const VIEWS = [['outside', 'From the parking lot'], ['inside', 'From inside'], ['top', 'Top down'], ['lot', 'Whole parking lot']]
const WALL_MODES = [['glass', 'See-through wall'], ['solid', 'Solid wall'], ['hidden', 'No wall']]
const WHY = {
  locked: 'That object is locked — unlock it first.',
  wall: 'Wall sections are edited in “Walls & fixtures” below — their length and order place them along the wall.',
  limit: 'The map (or that fixture) is at its limit.',
  invalid: 'That value is not allowed.',
  'not-found': 'That no longer exists.',
  'in-use': 'That object is already linked to a different fixture.',
}

export default function FloorMap({ token, canEdit, toast }) {
  const [saved, setSaved] = useState(null)        // last map known to be on the server (null = never saved)
  const [map, setMap] = useState(defaultFullMapDocument)
  const mapRef = useRef(map); mapRef.current = map // the newest map, for handlers that fire between renders (dragging on the map)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [selectedId, setSelectedId] = useState(null)
  const [selectedShelfId, setSelectedShelfId] = useState(null)     // which shelf is expanded in the fixture panel / highlighted on the map
  const [selectedPositionId, setSelectedPositionId] = useState(null)
  const [view, setView] = useState('outside')
  const [viewNonce, setViewNonce] = useState(0)
  const [wallMode, setWallMode] = useState('glass')
  const [glError, setGlError] = useState('')
  const [walking, setWalking] = useState(true)    // Map View / Walk Mode — opens standing just inside the entrance (first person)
  const [spawnId, setSpawnId] = useState(DEFAULT_SPAWN_ID) // where Walk Mode starts (an optional "Start At" choice)
  const [mode, setMode] = useState('operations')
  const [editTool, setEditTool] = useState('translate')
  const [layerMem, setLayerMem] = useState(loadLayerMemory) // layers per mode, remembered for this browser session
  const [measure, setMeasure] = useState({ active: false, a: null, b: null })
  const [focus, setFocus] = useState(null)
  const [mapStyle, setMapStyle] = useState('simple') // 'simple' = the sketch-style whole-store map (same layout data); default since 2026-11-24 (aisle signs + product search live there)
  const [simpleNames, setSimpleNames] = useState(true)
  const [aisleSigns, setAisleSigns] = useState(true)
  const [productHighlight, setProductHighlight] = useState(null) // { spots, nonce } from Find a product
  const [aisles, setAisles] = useState([]) // Inventory → Aisles, for the aisle number signs on the Simple map
  const [simpleView, setSimpleView] = useState({ kind: 'overview', nonce: 0 })
  const [pickedAisles, setPickedAisles] = useState([]) // lit up on the simple map; their families are listed above it
  const [shelvesAisleId, setShelvesAisleId] = useState(null) // aisle whose shelves are open full screen
  const apiRef = useRef(null)

  useEffect(() => {
    let live = true
    fetchStoreMap(token).then(r => {
      if (!live) return
      if (r.ok && r.map) { const m = sanitizeFullMapDocument(r.map); setSaved(m); setMap(m) }
      setLoading(false)
    })
    fetchAisles(token).then(r => { if (live && r.ok) setAisles(r.aisles || []) })
    return () => { live = false }
  }, [token])

  const spawnPoints = useMemo(() => getSpawnPoints(map), [map])
  const dirty = useMemo(() => JSON.stringify(map) !== JSON.stringify(saved || defaultFullMapDocument()) || !saved, [map, saved])
  const wall = useMemo(() => layoutWall(map), [map])
  const objects = useMemo(() => allMapObjects(map), [map])
  const objectsById = useMemo(() => new Map(objects.map(o => [o.id, o])), [objects])
  // The retail hierarchy lives on the SAME map document (map.departments/fixtures/shelves/positions/assignments),
  // saved/loaded through the exact same fetchStoreMap/saveStoreMap the rest of the map already uses — `map` itself is
  // what every storeLocations.js function reads (they only ever look at their five keys).
  const locIndex = useMemo(() => indexLocations(map), [map])
  const searchCtx = useMemo(() => ({ objects, objectsById, locations: map }), [objects, objectsById, map])
  const layers = layerMem[mode] || MAP_MODES[mode].layers
  const layerCounts = useMemo(() => { const c = { tasks: EXAMPLE_TASKS.length }; for (const o of objects) { const l = layerOfObject(o); c[l] = (c[l] || 0) + 1 } return c }, [objects])
  const editing = mode === 'edit' && canEdit
  const selected = selectedId ? objectsById.get(selectedId) || null : null
  const selectedTask = isTaskSelectId(selectedId) ? EXAMPLE_TASKS.find(t => `task:${t.id}` === selectedId) || null : null
  const selectedDepartment = isDepartmentSelectId(selectedId) ? map.departments.find(d => d.id === selectedId.slice(5)) || null : null
  const selectedProduct = isProductSelectId(selectedId) ? productById(selectedId.slice(8)) : null
  const over = wall.unassigned < -0.05

  // A shelf-level highlight band (and, when a position is also picked, a position marker) on the fixture's front
  // face — computed as simple 0..1 fractions here; StoreMap3D.jsx turns those into an actual 3D box using the SAME
  // front-face geometry helper storeLocations.js exports (fixtureFrontFace), so the band always respects rotation.
  const locationHighlight = useMemo(() => {
    if (!selectedShelfId) return null
    const shelf = locIndex.shelvesById.get(selectedShelfId)
    const fixture = shelf && locIndex.fixturesById.get(shelf.fixtureId)
    if (!fixture || !fixture.mapObjectId || !objectsById.has(fixture.mapObjectId)) return null
    const shelves = shelvesOf(locIndex, fixture.id)
    const shelfIdx = shelves.findIndex(s => s.id === selectedShelfId)
    if (shelfIdx < 0) return null
    const n = shelves.length
    const shelfBand = { fromFrac: 1 - (shelfIdx + 1) / n, toFrac: 1 - shelfIdx / n } // shelf 1 = the top shelf
    let posBand = null
    if (selectedPositionId) {
      const positions = positionsOf(locIndex, selectedShelfId)
      const posIdx = positions.findIndex(p => p.id === selectedPositionId)
      if (posIdx >= 0 && positions.length) posBand = { fromFrac: posIdx / positions.length, toFrac: (posIdx + 1) / positions.length }
    }
    return { objectId: fixture.mapObjectId, shelfBand, posBand }
  }, [selectedShelfId, selectedPositionId, locIndex, objectsById])

  // ── saving ──
  const save = async () => {
    setSaving(true)
    const r = await saveStoreMap(token, map)
    setSaving(false)
    if (r.ok && r.map) { const m = sanitizeFullMapDocument(r.map); setSaved(m); setMap(m); toast?.success?.('Store map saved.') }
    else toast?.error?.(r.error || 'Could not save the store map.')
  }

  // Selecting anything new (a click, a search pick, closing the panel) drops whatever shelf/position was expanded for
  // the PREVIOUS selection — the shelf list belongs to a specific fixture, so it stops making sense once you move on.
  const selectThing = id => { setSelectedShelfId(null); setSelectedPositionId(null); setSelectedId(id) }

  // ── every change to a map object goes through mapObjects.js, which refuses locked objects and wall sections ──
  const run = r => { if (!r.ok) { toast?.error?.(WHY[r.error] || 'Could not change that.'); return r } mapRef.current = r.map; setMap(r.map); return r }
  const patchObject = (id, patch) => run(patchMapObject(mapRef.current, id, patch))
  const duplicateSelected = () => { if (!selected) return; const r = run(duplicateMapObject(mapRef.current, selected.id)); if (r.ok) { selectThing(r.id); toast?.success?.(`Duplicated as ${r.id}.`) } }
  const deleteSelected = () => {
    if (!selected) return
    if (selected.locked) { toast?.error?.(WHY.locked); return }
    if (!window.confirm(`Delete ${selected.name !== selected.id ? `${selected.name} (${selected.id})` : selected.id}? This removes it from the map.`)) return
    const r = run(deleteMapObject(mapRef.current, selected.id)); if (r.ok) selectThing(null)
  }
  const toggleLock = () => { if (selected) patchObject(selected.id, { locked: !selected.locked }) }
  const addObject = type => {
    const at = (apiRef.current && apiRef.current.viewCenter && apiRef.current.viewCenter()) || { x: 20, z: 20 }
    const o = createMapObject(type, at, mapRef.current)
    if (!o) return
    const next = upsertObject(mapRef.current, o)
    mapRef.current = next; setMap(next); selectThing(o.id); setEditTool('translate')
    toast?.success?.(`Added ${o.name} (${o.id}). Drag its handles to place it.`)
  }

  // ── the retail-location hierarchy: every mutator here reads/writes the SAME `map` document ──
  const runLoc = r => { if (!r.ok) { toast?.error?.(WHY[r.error] || 'Could not change that.'); return r } const next = { ...mapRef.current, ...r.loc }; mapRef.current = next; setMap(next); return r }
  const locationActions = {
    onCreateFixture: ({ mapObjectId, departmentId, fixtureType }) => { const r = runLoc(createFixture(mapRef.current, { mapObjectId, departmentId, fixtureType })); if (r.ok) toast?.success?.('Fixture created — add shelves below.') },
    onPatchFixture: (id, patch) => runLoc(patchFixture(mapRef.current, id, patch)),
    onDeleteFixture: id => {
      if (!window.confirm('Delete this fixture’s retail-location data (department link, shelves, positions and product assignments)? The map object itself is not touched.')) return
      runLoc(deleteFixture(mapRef.current, id)); setSelectedShelfId(null); setSelectedPositionId(null)
    },
    onAddShelf: (fixtureId, positionCount) => runLoc(addShelf(mapRef.current, fixtureId, { positionCount })),
    onRemoveShelf: shelfId => {
      if (!window.confirm('Delete this shelf and all of its positions (and any product assignments on them)?')) return
      runLoc(removeShelf(mapRef.current, shelfId))
      if (selectedShelfId === shelfId) { setSelectedShelfId(null); setSelectedPositionId(null) }
    },
    onReorderShelf: (shelfId, dir) => runLoc(reorderShelf(mapRef.current, shelfId, dir)),
    onAddPosition: shelfId => runLoc(addPosition(mapRef.current, shelfId)),
    onRemovePosition: (positionId, hadProduct) => {
      runLoc(removePosition(mapRef.current, positionId))
      if (selectedPositionId === positionId) setSelectedPositionId(null)
      if (hadProduct) toast?.success?.('Position removed — its product assignment was cleared with it.')
    },
    onAssignProduct: (positionId, product) => runLoc(assignProduct(mapRef.current, positionId, { id: product.id, upc: product.upc, name: product.name, demo: product.demo })),
    onUnassignPosition: positionId => runLoc(unassignPosition(mapRef.current, positionId)),
    onDuplicateFixture: fixtureId => { const r = runLoc(duplicateFixtureStructure(mapRef.current, fixtureId, { copyAssignments: false })); if (r.ok) toast?.success?.(`Duplicated the shelf/position structure as ${r.id} — link it to a map object to place it (products were not copied).`) },
  }
  const onFocusProductLocation = loc => {
    if (!loc.fixture || !loc.fixture.mapObjectId) return
    setSelectedShelfId(loc.shelf ? loc.shelf.id : null); setSelectedPositionId(loc.position ? loc.position.id : null)
    setSelectedId(loc.fixture.mapObjectId); focusOn(loc.fixture.mapObjectId)
  }

  // ── modes, layers, search, measure ──
  const changeMode = m => {
    setMode(m)
    const def = MAP_MODES[m]
    const nextLayers = layerMem[m] || def.layers
    if (selectedId && (isTaskSelectId(selectedId) ? !nextLayers.includes('tasks') : selected && !nextLayers.includes(layerOfObject(selected)))) selectThing(null) // don't keep a selection the new mode hides
    if (m === 'edit') setWalking(false) // Edit Map and Walk Mode are mutually exclusive (requirement: WASD must never move a selected object)
    else if (!walking) { setView(def.view); setViewNonce(n => n + 1) } // switching map mode while walking keeps walking — only the layers/focus change
  }
  const setLayers = next => setLayerMem(mem => { const n = { ...mem, [mode]: next }; saveLayerMemory(n); return n })
  const toggleLayer = id => {
    const on = layers.includes(id)
    setLayers(on ? layers.filter(l => l !== id) : [...layers, id])
    if (on && selected && layerOfObject(selected) === id) selectThing(null) // a hidden object can't stay selected
  }
  const resetLayers = () => setLayerMem(mem => { const n = { ...mem }; delete n[mode]; saveLayerMemory(n); return n })
  const focusOn = id => { setWalking(false); setFocus(f => ({ id, nonce: (f ? f.nonce : 0) + 1 })) }
  const pickResult = r => {
    const id = r.selectId || r.objectId
    if (!id) return
    if (r.objectId) { const o = objectsById.get(r.objectId); if (o && !layers.includes(layerOfObject(o))) setLayers([...layers, layerOfObject(o)]) } // show it if its layer is off
    setSelectedShelfId(r.shelfId || null); setSelectedPositionId(r.positionId || null)
    setSelectedId(id)
    if (r.objectId) focusOn(r.objectId) // only a real map object has somewhere for the camera to fly to
  }
  const toggleMeasure = () => setMeasure(m => { if (!m.active) setWalking(false); return { ...m, active: !m.active } })
  const clearMeasure = () => setMeasure(m => ({ ...m, a: null, b: null }))
  const onMeasurePoint = p => setMeasure(m => (!m.a || m.b ? { active: true, a: p, b: null } : { ...m, b: p }))
  // Navigation: Map View / Walk Mode. Entering Walk Mode exits Edit Map and turns off the measure tool (both would
  // otherwise fight WASD / the crosshair); Map View always works, from anywhere.
  const goMapView = () => setWalking(false)
  const goWalkMode = () => {
    if (mode === 'edit') setMode('operations')
    setMeasure(m => (m.active ? { ...m, active: false } : m))
    setWalking(true)
  }

  // Esc deselects (when not typing in a field; while walking, Esc stops walking instead)
  useEffect(() => {
    const onKey = e => {
      if (e.key !== 'Escape' || walking) return
      const t = e.target; if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return
      selectThing(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [walking])

  if (loading) return <div className="inv-empty">Loading the store map…</div>

  const hint = walking
    ? 'Click to look around with the mouse · W A S D to walk · Shift to run · E to interact · Esc releases the mouse'
    : editing ? 'Click an object, then drag its handles · click empty space to deselect'
      : 'Drag to turn · scroll or pinch to zoom · right-drag to move · click an object to select it'

  const styleSwitch = (
    <div className="sm-seg" role="group" aria-label="Map style">
      {MAP_STYLES.map(([id, label]) => (
        <button key={id} type="button" className={mapStyle === id ? 'on' : ''} aria-pressed={mapStyle === id} onClick={() => { setMapStyle(id); if (id === 'simple') setWalking(false) }}>{label}</button>
      ))}
    </div>
  )

  // Store aisles that use a map fixture on their left or right.
  const aislesOnFixture = fixtureId => aisles.filter(a => a.active && a.location_type === 'STORE' && (a.map_left === fixtureId || a.map_right === fixtureId))
  const shelvesAisle = (shelvesAisleId && aisles.find(a => a.id === shelvesAisleId || Number(a.id) === shelvesAisleId)) || null

  if (mapStyle === 'simple') return (
    <section className="inv-panel sm-wrap">
      {shelvesAisle && <AisleShelves token={token} aisles={aisles} aisle={shelvesAisle} onPick={setShelvesAisleId} onClose={() => setShelvesAisleId(null)} />}
      <div className="sm-toolbar">
        {styleSwitch}
        <div className="sm-seg" role="group" aria-label="Camera view">
          {SIMPLE_VIEWS.map(([id, label]) => (
            <button key={id} type="button" className={simpleView.kind === id ? 'on' : ''} onClick={() => setSimpleView(v => ({ kind: id, nonce: v.nonce + 1 }))}>{label}</button>
          ))}
        </div>
        <label className="sm-spawn"><input type="checkbox" checked={simpleNames} onChange={e => setSimpleNames(e.target.checked)} /> Names</label>
        <label className="sm-spawn"><input type="checkbox" checked={aisleSigns} onChange={e => setAisleSigns(e.target.checked)} /> Aisle numbers</label>
        <span className="sm-hint">Drag to turn · scroll or pinch to zoom · right-drag to move · click an aisle or fixture to see its shelves</span>
      </div>
      <div className="sm-toolbar sm-toolbar--find">
        <MapProductFind token={token} map={map} aisles={aisles} onHighlight={h => { setProductHighlight(h); if (h) setAisleSigns(true) }} />
      </div>
      <AisleContents token={token} aisles={aisles} picked={pickedAisles} onPick={setPickedAisles} />
      <div className="sm-stage sm-stage--sketch">
        {glError
          ? <div className="inv-alert">{glError}</div>
          : (
            <Suspense fallback={<div className="inv-empty">Loading 3D…</div>}>
              <SimpleStoreMap map={map} selectedId={selectedId}
                onSelect={id => {
                  setSelectedId(id)
                  const onFixture = id ? aislesOnFixture(id) : []
                  setPickedAisles(onFixture.map(a => a.id))
                  if (onFixture.length) setShelvesAisleId(Number(onFixture[0].id))
                }}
                onAisle={id => { setSelectedId(null); setPickedAisles([id]); setShelvesAisleId(Number(id)) }}
                pickedAisles={pickedAisles}
                onError={setGlError} viewKind={simpleView.kind} viewNonce={simpleView.nonce} names={simpleNames} aisles={aisles} aisleSigns={aisleSigns} highlight={productHighlight} />
            </Suspense>
          )}
        {selected && (
          <div className="sm-card" role="status">
            <strong dir="auto">{selected.name}</strong>
            <span>{selected.metadata.kind === 'gondola'
              ? <>{fmtFt(selected.dimensions.width)} ft main run · {GONDOLA.shoulderWidth} ft shoulders</>
              : <>{typeLabel(selected.type)} · {fmtFt(selected.dimensions.width)} × {fmtFt(selected.dimensions.depth)} ft</>}{selected.metadata.confirmed ? ' · measured' : ' · estimated'}</span>
            {aislesOnFixture(selected.id).map(a => (
              <button key={a.id} type="button" className="shv-back" onClick={() => setShelvesAisleId(Number(a.id))}>See shelves · {a.code}</button>
            ))}
          </div>
        )}
      </div>
    </section>
  )

  return (
    <section className="inv-panel sm-wrap">
      <div className="sm-toolbar">
        {styleSwitch}
        <div className="sm-seg" role="group" aria-label="Camera view">
          {VIEWS.map(([id, label]) => (
            <button key={id} type="button" className={view === id && !walking ? 'on' : ''} onClick={() => { setWalking(false); setView(id); setViewNonce(n => n + 1) }}>{label}</button>
          ))}
        </div>
        <div className="sm-seg" role="group" aria-label="Wall style">
          {WALL_MODES.map(([id, label]) => (
            <button key={id} type="button" className={wallMode === id ? 'on' : ''} onClick={() => setWallMode(id)}>{label}</button>
          ))}
        </div>
        <div className="sm-seg sm-navmode" role="group" aria-label="Navigation mode">
          <button type="button" className={!walking ? 'on' : ''} aria-pressed={!walking} onClick={goMapView}>Map View</button>
          <button type="button" className={walking ? 'on' : ''} aria-pressed={walking} onClick={goWalkMode}>Walk Mode</button>
        </div>
        {!walking && (
          <label className="sm-spawn">Start at
            <select value={spawnId} onChange={e => setSpawnId(e.target.value)}>
              {spawnPoints.map(sp => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
            </select>
          </label>
        )}
        <span className="sm-hint">{hint}</span>
      </div>

      <div className="sm-toolbar sm-toolbar--tools">
        <MapModeSelector mode={mode} onChange={changeMode} canEdit={canEdit} />
        <MapSearch sources={defaultSearchSources} ctx={searchCtx} onPick={pickResult} />
        <MapLayers layers={layers} counts={layerCounts} onToggle={toggleLayer} onReset={resetLayers} />
        <MeasureTool measure={measure} onToggle={toggleMeasure} onClear={clearMeasure} />
      </div>

      {editing && (
        <MapEditor tool={editTool} onTool={setEditTool} selected={selected} onAdd={addObject} onDuplicate={duplicateSelected} onDelete={deleteSelected} onToggleLock={toggleLock} onSave={save} saving={saving} dirty={dirty} canSave={!over} />
      )}

      <div className="sm-body">
        <div className="sm-stage">
          {glError
            ? <div className="inv-alert">{glError}</div>
            : (
              <Suspense fallback={<div className="inv-empty">Loading 3D…</div>}>
                <StoreMap3D
                  map={map} selectedId={selectedId} onSelect={selectThing} view={view} viewNonce={viewNonce} wallMode={wallMode}
                  walking={walking} spawnId={spawnId} onWalkExit={() => setWalking(false)} onError={setGlError}
                  layers={layers} emphasize={MAP_MODES[mode].emphasize} tasks={EXAMPLE_TASKS}
                  editEnabled={editing && !walking} editTool={editTool} onObjectTransform={patchObject}
                  measure={measure} onMeasurePoint={onMeasurePoint} focusRequest={focus} apiRef={apiRef}
                  locationHighlight={locationHighlight}
                />
              </Suspense>
            )}
          {selected && !walking && (
            <div className="sm-card" role="status">
              <strong dir="auto">{selected.name}</strong>
              <span>{typeLabel(selected.type)} · {fmtFt(selected.dimensions.width)} × {fmtFt(selected.dimensions.depth)} ft{objectSource(selected) !== 'object' ? (selected.metadata.confirmed ? ' · measured' : ' · estimated') : ''}{selected.locked ? ' · locked' : ''}</span>
            </div>
          )}
        </div>

        <aside className="sm-side">
          <MapObjectPanel
            mode={mode} selected={selected} selectedTask={selectedTask} selectedDepartment={selectedDepartment} selectedProduct={selectedProduct}
            objects={objects} tasks={EXAMPLE_TASKS} layers={layers} editing={editing}
            onPatch={patchObject} onDuplicate={duplicateSelected} onDelete={deleteSelected} onToggleLock={toggleLock}
            onFocus={focusOn} onClose={() => selectThing(null)}
            onSelectId={id => { selectThing(id); if (id && !isDepartmentSelectId(id) && !isProductSelectId(id) && !isTaskSelectId(id)) focusOn(id) }}
            locations={map} locIndex={locIndex} selectedShelfId={selectedShelfId} onSelectShelf={setSelectedShelfId}
            selectedPositionId={selectedPositionId} onSelectPosition={setSelectedPositionId} locationActions={locationActions}
            onFocusProductLocation={onFocusProductLocation}
          />
          <details className="sm-lists" open={editing || undefined}>
            <summary>Walls &amp; fixtures (layout lists)</summary>
            <MapLayoutLists map={map} setMap={setMap} canEdit={canEdit} selectedId={selectedId} setSelectedId={setSelectedId} wall={wall} over={over} saved={saved} dirty={dirty} saving={saving} save={save} toast={toast} />
          </details>
        </aside>
      </div>
    </section>
  )
}
