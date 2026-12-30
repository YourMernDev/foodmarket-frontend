import { useCallback, useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { API_BASE } from '../api.js'

// Store boundary for clock in/out from the mobile app: a pin and a radius.

const DEFAULT_CENTER = [28.5383, -81.3792] // Orlando, until a pin is placed
const MIN_RADIUS = 30
const MAX_SLIDER = 500
const pin = L.divIcon({
  className: '',
  html: '<div style="width:18px;height:18px;border-radius:50%;background:#054737;border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.5)"></div>',
  iconSize: [18, 18],
  iconAnchor: [9, 9],
})
const round = n => Math.round(n * 1e6) / 1e6
const hasPoint = f => f && f.latitude !== null && f.longitude !== null

export default function GeofencePanel({ token, toast }) {
  const [form, setForm] = useState(null)
  const [staff, setStaff] = useState([])
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [locating, setLocating] = useState(false)
  const mapEl = useRef(null)
  const map = useRef(null)
  const layers = useRef({})

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/security/geofence`, { headers: { Authorization: `Bearer ${token}` } })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `Could not load (${res.status})`)
      setForm(body.geofence)
      setStaff(body.staff || [])
      setError('')
    } catch (err) {
      setError(err.message || 'Could not load the store boundary')
    }
  }, [token])

  useEffect(() => { load() }, [load])

  const ready = form !== null

  // The map is created once, when its box is on screen.
  useEffect(() => {
    if (!ready || !mapEl.current) return undefined
    const start = hasPoint(form) ? [form.latitude, form.longitude] : DEFAULT_CENTER
    const m = L.map(mapEl.current, { scrollWheelZoom: false }).setView(start, hasPoint(form) ? 17 : 11)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(m)
    m.on('click', e => {
      setForm(f => ({ ...f, latitude: round(e.latlng.lat), longitude: round(e.latlng.wrap().lng) }))
      if (m.getZoom() < 15) m.setView(e.latlng, 17) // close enough to see the circle
    })
    map.current = m
    return () => { m.remove(); map.current = null; layers.current = {} }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])

  // Keep the pin and circle in step with the form.
  useEffect(() => {
    const m = map.current
    if (!m || !hasPoint(form)) return
    const at = [form.latitude, form.longitude]
    if (!layers.current.marker) {
      layers.current.marker = L.marker(at, { icon: pin, draggable: true }).addTo(m)
      layers.current.marker.on('dragend', e => {
        const p = e.target.getLatLng().wrap()
        setForm(f => ({ ...f, latitude: round(p.lat), longitude: round(p.lng) }))
      })
      layers.current.circle = L.circle(at, { radius: form.radiusM, color: '#377b48', fillOpacity: 0.15 }).addTo(m)
    } else {
      layers.current.marker.setLatLng(at)
      layers.current.circle.setLatLng(at).setRadius(Number(form.radiusM) || MIN_RADIUS)
    }
  }, [form])

  function useMyLocation() {
    if (!navigator.geolocation) { toast?.error?.("This browser can't read your location"); return }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLocating(false)
        const next = { latitude: round(coords.latitude), longitude: round(coords.longitude) }
        setForm(f => ({ ...f, ...next }))
        map.current?.setView([next.latitude, next.longitude], 18)
        if (coords.accuracy > 100) toast?.error?.(`Your position is only accurate to about ${Math.round(coords.accuracy)} m. Drag the pin onto the store.`)
      },
      () => { setLocating(false); toast?.error?.('Could not read your location. Allow location for this site, or click the map.') },
      { enableHighAccuracy: true, timeout: 15000 },
    )
  }

  async function save() {
    setBusy(true)
    try {
      const res = await fetch(`${API_BASE}/security/geofence`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, radiusM: Number(form.radiusM) }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || 'Could not save')
      setForm(body.geofence)
      toast?.success?.('Store boundary saved')
    } catch (err) {
      toast?.error?.(err.message || 'Could not save')
    } finally {
      setBusy(false)
    }
  }

  if (!form) {
    return <div style={{ color: error ? '#dc2626' : 'var(--text3)', fontSize: 13 }}>{error || 'Loading…'}</div>
  }

  const exempt = new Set(form.exemptClockIds)
  const toggleExempt = id => setForm(f => ({ ...f, exemptClockIds: exempt.has(id) ? f.exemptClockIds.filter(x => x !== id) : [...f.exemptClockIds, id] }))
  const needle = search.trim().toLowerCase()
  const shown = staff.filter(s => !needle || `${s.name} ${s.clockId}`.toLowerCase().includes(needle))

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 600 }}>
        <input type="checkbox" checked={form.enabled} onChange={e => setForm({ ...form, enabled: e.target.checked })} />
        Allow clock in/out from inside the store boundary
      </label>

      <div className="form-label-hint">
        Click the map (or drag the pin) to place the store. When this is on, staff can clock in if their phone is inside the circle
        or on the store's Wi-Fi. Away from both, clock-in is refused; clock-out is recorded and marked “Outside store”.
        The shared clock station is not affected.
      </div>

      <div ref={mapEl} style={{ height: 340, borderRadius: 12, overflow: 'hidden', isolation: 'isolate', border: '1px solid var(--border, #e2e8f0)' }} />

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <button type="button" className="settings-secondary-btn" onClick={useMyLocation} disabled={locating}>
          {locating ? 'Finding you…' : 'Use my current location'}
        </button>
        <div style={{ flex: '1 1 240px' }}>
          <label className="form-label">Radius: {form.radiusM} m <span className="form-label-hint">({Math.round(form.radiusM * 3.281)} ft)</span></label>
          <input type="range" min={MIN_RADIUS} max={Math.max(MAX_SLIDER, form.radiusM)} step={10} value={form.radiusM}
            onChange={e => setForm({ ...form, radiusM: Number(e.target.value) })} style={{ width: '100%' }} />
        </div>
        <div style={{ fontSize: 12, fontFamily: 'monospace', color: 'var(--text3)' }}>
          {hasPoint(form) ? `${form.latitude}, ${form.longitude}` : 'No pin placed yet'}
        </div>
      </div>

      <div>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>Can clock in from anywhere ({form.exemptClockIds.length})</div>
        <div className="form-label-hint" style={{ marginBottom: 8 }}>For people who work away from the store, such as drivers.</div>
        <input className="form-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search staff" style={{ maxWidth: 260, marginBottom: 8 }} />
        <div style={{ maxHeight: 180, overflowY: 'auto', display: 'grid', gap: 4, gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
          {shown.map(s => (
            <label key={s.clockId} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" checked={exempt.has(s.clockId)} onChange={() => toggleExempt(s.clockId)} />
              {s.name} <small style={{ color: 'var(--text3)' }}>{s.clockId}</small>
            </label>
          ))}
        </div>
      </div>

      <div>
        <button type="button" className="settings-primary-btn" onClick={save} disabled={busy || (form.enabled && !hasPoint(form))}>
          {busy ? 'Saving…' : 'Save boundary'}
        </button>
      </div>
    </div>
  )
}
