import { useState, useEffect, useRef } from 'react'
import ShelfLabelPreview from './ShelfLabelPreview.jsx'
import { LABEL_OPTIONS, LABEL_DESIGNS, DEFAULT_LABEL_SIZE, getLabelSize, normalizeLabelOptions } from '../shelfLabels.js'
import { ZEBRA_DPIS, loadZebraSettings, saveZebraSettings, labelsZpl, listZebraPrinters, sendZpl, zebraStatus } from '../zebraPrint.js'
import { cleanSize, isPerLb, lookupProducts } from '../productLookup.js'
import { fetchInventoryProducts, fetchShelfStations, createShelfStation, rekeyShelfStation, deleteShelfStation, claimShelfJobs, finishShelfJob, sendShelfJob, fetchShelfJobStatus, reportShelfMissing, fetchShelfMissing, closeShelfMissing } from '../api.js'
import BarcodeScanner from './BarcodeScanner.jsx'
import ConfirmModal from './ConfirmModal.jsx'
import { priceNum } from '../signTemplates.js'

// ─── Shelf Labels ─────────────────────────────────────────────────────────────
// One product at a time, like the store's existing label tool:
//  · Scan Mode — the handheld scanner (types the code + Enter) fills the form;
//    it works anywhere on the page.
//  · Search Mode — type a name / UPC / item code and pick from live results.
// UPC, description, department and price come straight from Inventory (read
// only — nothing is saved back to Inventory or Markt POS). Print sends the label
// × Print Quantity to the chosen Zebra through Zebra Browser Print. Label design,
// label options and printer settings need shelfLabels.customize.
//
// Print stations: a device without the Zebra (a phone on the floor) can "Print
// to" a print station instead — the PC with the Zebra, set up once here and
// left open on this page. Jobs go through the server queue
// (staff-api/shelf-label-queue.php); the station claims and prints them with
// its own design and printer settings. "Print on scan" prints (or sends) each
// scanned product straight away, without pressing Print.
//
// A code Inventory doesn't have goes on the "Not in system" list (server) for the
// office to add in Markt POS; managers can also type a one-off label for it.

const MODE_KEY = 'orv.shelfLabels.mode'
const OPTS_KEY = 'orv.shelfLabels.options'
const PRINTER_KEY = 'orv.shelfLabels.printer'
const TARGET_KEY = 'orv.shelfLabels.target'         // 'local' or a print station id
const AUTO_KEY = 'orv.shelfLabels.printOnScan'
const STATION_KEY = 'orv.shelfLabels.station'       // { id, name, key } when this PC is a print station
const STATION_ON_KEY = 'orv.shelfLabels.stationOn'
const REPEAT_GUARD_MS = 2000 // the same barcode again within 2 s = a double read, ignored
const MAX_QTY = 99
// Inventory has no brand field, so the Brand option would never show anything.
const SHOWN_OPTIONS = LABEL_OPTIONS.filter(o => o.key !== 'showBrand')

function readJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback } catch { return fallback }
}
function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* private mode etc. — not remembered */ }
}

// Shelf labels always show the regular retail price — a POS special price
// (even an "active" one) is never printed on the label.
const labelPrice = p => priceNum(p.normal_price)

export function productToLabel(p) {
  return {
    productId: p.id,
    title: (p.description || '').trim(),
    subtitle: cleanSize(p.size),
    price: String(labelPrice(p) ?? ''),
    unit: isPerLb(p) ? 'lb' : 'each',
    upc: p.upc || '',
    itemCode: p.item_code || p.plu || '',
    priceStyle: 'price',
    brand: '',
  }
}

// Shown in the design picker before any product is chosen.
const SAMPLE_LABEL = { title: 'Black Beans', subtitle: '15.5 oz', price: '1.49', unit: 'each', upc: '041331024013', itemCode: '', priceStyle: 'price', brand: '' }

const money = (n, perLb) => (n === null || n === undefined ? '' : `$${n.toFixed(2)}${perLb ? ' /lb' : ''}`)

// Short beep so staff can scan without looking at the screen.
let audioCtx = null
function beep(ok) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)()
    const o = audioCtx.createOscillator(), g = audioCtx.createGain()
    o.frequency.value = ok ? 1200 : 300
    g.gain.value = 0.08
    o.connect(g).connect(audioCtx.destination)
    o.start()
    o.stop(audioCtx.currentTime + (ok ? 0.08 : 0.3))
  } catch { /* no audio — fine */ }
}

// Server polls skip while the tab is hidden (each one is a PHP request on the
// shared host). Pass background = true only for work that must keep going in a
// hidden tab — the print station claiming jobs.
function useTicker(ms, active, fn, background = false) {
  const fnRef = useRef(fn)
  fnRef.current = fn
  useEffect(() => {
    if (!active) return undefined
    let worker = null, timer = null
    const tick = () => { if (background || !document.hidden) fnRef.current() }
    try {
      const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms})`], { type: 'text/javascript' }))
      worker = new Worker(url)
      URL.revokeObjectURL(url)
      worker.onmessage = tick
    } catch {
      timer = setInterval(tick, ms)
    }
    tick()
    // Catch up as soon as the tab is shown again instead of waiting a full interval.
    const onVisible = () => { if (!background && !document.hidden) fnRef.current() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { worker?.terminate(); clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [active, ms, background])
}

const timeOf = ts => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })

function Field({ label, children, wide }) {
  return (
    <label className={`shl-field ${wide ? 'wide' : ''}`}>
      <span className="shl-field-label">{label}</span>
      {children}
    </label>
  )
}

// lockedTarget: labels station (/staff/labels) — Print always goes to the printer
// assigned to this front end device ('local' or a print station id); not changeable here.
export default function ShelfLabelsTab({ session, access, toast, lockedTarget = null }) {
  const canPrint = access.has('shelfLabels.print')
  const canCustomize = access.has('shelfLabels.customize')
  const canMissing = access.has('shelfLabels.missing')    // Not in system list + hand-typed labels
  const token = session?.token

  const [mode, setMode] = useState(() => (readJson(MODE_KEY, 'scan') === 'search' ? 'search' : 'scan'))
  useEffect(() => { writeJson(MODE_KEY, mode) }, [mode])
  const [opts, setOpts] = useState(() => normalizeLabelOptions(readJson(OPTS_KEY, null)))
  useEffect(() => { writeJson(OPTS_KEY, opts) }, [opts])
  const setOpt = (key, value) => setOpts(o => ({ ...o, [key]: value }))

  const [product, setProduct] = useState(null)
  const [qty, setQty] = useState(1)
  const [upcText, setUpcText] = useState('')       // Scan Mode input (emptied after each scan)
  const [lastCode, setLastCode] = useState('')     // last scanned code, shown as the placeholder
  const [query, setQuery] = useState('')           // Search Mode input
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [showResults, setShowResults] = useState(false)
  const [message, setMessage] = useState(null)     // { kind: 'busy'|'ok'|'error', text }
  const [choices, setChoices] = useState(null)     // several matches for one scan
  const upcRef = useRef(null)
  const searchRef = useRef(null)
  const searchSeq = useRef(0)

  // Zebra: printers Browser Print sees; settings per PC.
  const [zebra, setZebra] = useState(loadZebraSettings)
  useEffect(() => { saveZebraSettings(zebra) }, [zebra])
  const [printers, setPrinters] = useState([])
  const [printerUid, setPrinterUid] = useState(() => readJson(PRINTER_KEY, ''))
  useEffect(() => { writeJson(PRINTER_KEY, printerUid) }, [printerUid])
  const [deviceState, setDeviceState] = useState({ kind: 'busy', text: 'Looking for printers…' })
  const [printing, setPrinting] = useState(false)
  const printer = printers.find(p => p.uid === printerUid) || null

  // Where Print goes: this computer's Zebra, or a print station.
  const [stations, setStations] = useState([])
  const [chosenTarget, setTarget] = useState(() => String(readJson(TARGET_KEY, 'local')))
  useEffect(() => { if (!lockedTarget) writeJson(TARGET_KEY, chosenTarget) }, [chosenTarget, lockedTarget])
  const target = lockedTarget ? String(lockedTarget) : chosenTarget
  const [printOnScan, setPrintOnScan] = useState(() => readJson(AUTO_KEY, false) === true)
  useEffect(() => { writeJson(AUTO_KEY, printOnScan) }, [printOnScan])
  const [sent, setSent] = useState([])            // labels this device sent to a station
  const [camera, setCamera] = useState(false)
  const cameraAgain = useRef(false)
  const lastScan = useRef({ code: '', t: 0 })
  const remote = target !== 'local' ? stations.find(st => String(st.id) === target) || null : null

  // This computer as a print station.
  const [station, setStation] = useState(() => readJson(STATION_KEY, null))
  useEffect(() => { if (station) writeJson(STATION_KEY, station); else try { localStorage.removeItem(STATION_KEY) } catch { /* ignore */ } }, [station])
  const [stationOn, setStationOn] = useState(() => readJson(STATION_ON_KEY, true) !== false)
  useEffect(() => { writeJson(STATION_ON_KEY, stationOn) }, [stationOn])
  const [stationLog, setStationLog] = useState([])
  const [stationState, setStationState] = useState(null)
  const [newStationName, setNewStationName] = useState('')
  const [stationBusy, setStationBusy] = useState(false)
  const claiming = useRef(false)

  // fromScan: the product came from a scan (or a pick after one) — with
  // "Print on scan" on, it prints / is sent right away.
  function choose(p, fromScan = false) {
    setProduct(p)
    setQty(1)
    setChoices(null)
    setShowResults(false)
    setUpcText('')
    setLastCode(p.upc || p.item_code || '')
    if (!p.manual) { setMissingCode(''); setManual(null) }
    const price = labelPrice(p)
    if (price === null) {
      beep(false)
      setMessage({ kind: 'error', text: `${p.description} has no price in Inventory — add one there before printing a label.` })
      return
    }
    setMessage(null)
    if (fromScan && printOnScan && canPrint) printProduct(p, 1)
    else beep(true)
  }

  // Scan Mode: code → Inventory.
  async function lookupCode(raw) {
    const code = String(raw || '').trim()
    if (!code) return
    const now = Date.now()
    if (code === lastScan.current.code && now - lastScan.current.t < REPEAT_GUARD_MS) return
    lastScan.current = { code, t: now }
    // Empty the field right away so the next scan starts clean.
    setUpcText('')
    setLastCode(code)
    const box = mode === 'scan' ? upcRef : searchRef
    box.current?.focus()
    setChoices(null)
    setMessage({ kind: 'busy', text: `Looking up ${code}…` })
    const { ok, exact, list } = await lookupProducts(token, code)
    if (!ok) {
      beep(false)
      setMessage({ kind: 'error', text: `Couldn't reach Inventory to look up ${code}. Check the connection and try again.` })
    } else if (exact.length === 1) {
      choose(exact[0], true)
    } else if (exact.length > 1) {
      beep(false)
      setProduct(null)
      setChoices(exact)
      setMessage({ kind: 'error', text: `${code} matches ${exact.length} products — pick one.` })
    } else {
      beep(false)
      setProduct(null)
      setChoices(list.length ? list.slice(0, 8) : null)
      noteMissing(code, list.length > 0)
    }
  }

  // Not in Inventory: log it for the office, offer a typed label to managers.
  const [missingCode, setMissingCode] = useState('')
  const [manual, setManual] = useState(null)       // { description, size, price, perLb } while typing a label by hand
  async function noteMissing(code, similar) {
    setMissingCode(code)
    setManual(null)
    const base = `${code} isn't in Inventory`
    setMessage({ kind: 'error', text: `${base}.${similar ? ' Similar products:' : ''}` })
    const r = await reportShelfMissing(token, code)
    if (lastScan.current.code !== code) return // another scan came in meanwhile
    setMessage({ kind: 'error', text: r.ok
      ? `${base} — added to the “Not in system” list for the office to add in POS.${similar ? ' Similar products:' : ''}`
      : `${base} (couldn't save it to the Not in system list: ${r.error}).${similar ? ' Similar products:' : ''}` })
    if (r.ok && canMissing) loadMissing()
  }
  function makeManualLabel() {
    const price = priceNum(manual?.price)
    if (!manual?.description.trim() || price === null) return
    choose({
      id: `manual-${missingCode}`, manual: true,
      description: manual.description.trim(), size: manual.size.trim(),
      upc: missingCode, item_code: '', normal_price: String(price), special_price: '',
      pricing_mode: manual.perLb ? 'WEIGHT_PER_LB' : 'FIXED', department_name: 'Not in Inventory — typed by hand',
    })
    setManual(null)
  }

  // Managers: the open "Not in system" list (codes a POS sync has since added drop off by themselves).
  const [missingList, setMissingList] = useState([])
  async function loadMissing() {
    const r = await fetchShelfMissing(token)
    if (r.ok) setMissingList(r.items || [])
  }
  useTicker(60000, canMissing && !!token, loadMissing)
  async function closeMissing(item, reason) {
    setMissingList(list => list.filter(x => x.id !== item.id))
    const r = await closeShelfMissing(token, item.id, reason)
    if (!r.ok) { toast?.error?.(`Couldn't update ${item.code}: ${r.error}`); loadMissing() }
  }
  const lookupRef = useRef(lookupCode)
  lookupRef.current = lookupCode

  // Handheld / Bluetooth scanner anywhere on the page, in either mode: fast
  // keystrokes + Enter while focus isn't in a typing field (checkboxes, lists
  // and buttons don't count). The UPC and search boxes handle Enter themselves.
  useEffect(() => {
    let buf = '', last = 0
    const onKey = e => {
      const t = e.target
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const typing = t && (t.isContentEditable || t.tagName === 'TEXTAREA'
        || (t.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|range|color|file)$/i.test(t.type)))
      if (typing) return
      const now = performance.now()
      if (now - last > 80) buf = ''
      last = now
      if (e.key === 'Enter') {
        if (buf.length >= 3) { e.preventDefault(); lookupRef.current(buf) }
        buf = ''
      } else if (e.key.length === 1) {
        buf += e.key
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [mode])

  // Scanning in the aisle with Print on scan: keep the phone's screen on, or the
  // page stops receiving the Bluetooth scanner once it sleeps.
  const [awake, setAwake] = useState(false)
  useEffect(() => {
    if (!printOnScan || !navigator.wakeLock) { setAwake(false); return undefined }
    let lock = null, stopped = false
    const take = async () => {
      if (document.visibilityState !== 'visible' || lock) return
      try {
        lock = await navigator.wakeLock.request('screen')
        if (stopped) { lock.release(); return }
        setAwake(true)
        lock.addEventListener('release', () => { lock = null; if (!stopped) setAwake(false) })
      } catch { setAwake(false) }
    }
    take()
    document.addEventListener('visibilitychange', take)
    return () => { stopped = true; document.removeEventListener('visibilitychange', take); lock?.release(); lock = null }
  }, [printOnScan])

  // Search Mode: live results as you type.
  useEffect(() => {
    if (mode !== 'search') return undefined
    const q = query.trim()
    if (q.length < 2) { setResults([]); setSearching(false); return undefined }
    const seq = ++searchSeq.current
    setSearching(true)
    const t = setTimeout(async () => {
      const r = await fetchInventoryProducts(token, { search: q, limit: 15 })
      if (seq !== searchSeq.current) return
      setSearching(false)
      setResults(r.ok ? r.products || [] : [])
      if (!r.ok) setMessage({ kind: 'error', text: `Search failed: ${r.error || 'cannot reach Inventory'}` })
      setShowResults(true)
    }, 300)
    return () => clearTimeout(t)
  }, [query, mode, token])

  function switchMode(m) {
    setMode(m)
    setChoices(null)
    setMessage(null)
    setTimeout(() => (m === 'scan' ? upcRef : searchRef).current?.focus(), 0)
  }

  // ── Printers ──
  async function refreshDevices() {
    setDeviceState({ kind: 'busy', text: 'Looking for printers…' })
    try {
      const { printers: list, defaultUid } = await listZebraPrinters()
      setPrinters(list)
      setPrinterUid(uid => (list.some(p => p.uid === uid) ? uid : defaultUid || ''))
      setDeviceState(list.length
        ? { kind: 'ok', text: `${list.length} printer${list.length === 1 ? '' : 's'} found.` }
        : { kind: 'error', text: 'Browser Print is running but sees no printer — check the USB cable and that the Zebra is on.' })
    } catch (err) {
      setPrinters([])
      setDeviceState(err.code === 'NO_BROWSER_PRINT'
        ? { kind: 'error', text: 'Zebra Browser Print isn’t running on this computer. Install it once from Zebra (free), start it, then press Refresh Devices.' }
        : { kind: 'error', text: `Browser Print refused the request${err.message ? ` (${err.message})` : ''}. If it asked whether to allow this website, choose Yes, then Refresh Devices.` })
    }
  }
  useEffect(() => { refreshDevices() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  async function getStatus() {
    if (!printer) { setDeviceState({ kind: 'error', text: 'Choose a printer first (press Refresh Devices if the list is empty).' }); return }
    setDeviceState({ kind: 'busy', text: `Asking ${printer.name} for its status…` })
    try {
      const s = await zebraStatus(printer)
      setDeviceState({ kind: s.ok ? 'ok' : 'error', text: `${printer.name}: ${s.text}` })
    } catch {
      setDeviceState({ kind: 'error', text: `Couldn't reach ${printer.name}. Check that it is on, then Refresh Devices.` })
    }
  }

  const price = product ? labelPrice(product) : null
  const ready = target === 'local' ? !!printer : !!remote
  const canPrintNow = canPrint && product && price !== null && ready && !printing

  async function printProduct(p, copies) {
    const n = `${copies} label${copies === 1 ? '' : 's'}`
    if (target !== 'local') {
      if (!remote) { beep(false); setMessage({ kind: 'error', text: 'Choose a print station under "Print to".' }); return }
      setPrinting(true)
      const r = await sendShelfJob(token, remote.id, productToLabel(p), copies)
      setPrinting(false)
      if (!r.ok) { beep(false); setMessage({ kind: 'error', text: `Couldn't send to ${remote.name}: ${r.error}` }); return }
      beep(true)
      setSent(list => [{ id: r.id, title: p.description, copies, status: 'queued', error: '', ts: Date.now() }, ...list].slice(0, 8))
      setMessage({ kind: 'ok', text: `Sent ${n} to ${remote.name}${remote.online ? '' : ' — it is offline, the label prints when it comes back'}.` })
      if (mode === 'scan') upcRef.current?.focus()
      return
    }
    if (!printer) { beep(false); setMessage({ kind: 'error', text: 'Choose a printer first.' }); return }
    setPrinting(true)
    try {
      await sendZpl(printer, labelsZpl([{ sign: productToLabel(p), copies }], opts, zebra))
      beep(true)
      setMessage({ kind: 'ok', text: `Sent ${n} to ${printer.name} — ${p.description}.` })
    } catch (err) {
      console.error('Zebra print failed:', err)
      beep(false)
      toast?.error?.('Could not print to the Zebra. Check that it is on and Browser Print is running, then try again.')
      setDeviceState({ kind: 'error', text: 'Last print failed — press Get Status to check the printer.' })
    } finally {
      setPrinting(false)
      if (mode === 'scan') upcRef.current?.focus()
    }
  }
  // More than one label: confirm first, so a stray 10 in Print Quantity doesn't waste labels.
  const [confirmQty, setConfirmQty] = useState(false)
  const print = () => {
    if (!canPrintNow) return
    if (qty > 1) setConfirmQty(true)
    else printProduct(product, qty)
  }

  // ── Print stations: list (refreshed so "online" stays current) ──
  async function loadStations() {
    const r = await fetchShelfStations(token)
    if (r.ok) setStations(r.stations || [])
  }
  useTicker(30000, !!token, loadStations)

  // Labels this device sent: follow them until printed / failed.
  const pending = sent.filter(j => j.status === 'queued' || j.status === 'printing').map(j => j.id)
  useTicker(3000, pending.length > 0, async () => {
    const r = await fetchShelfJobStatus(token, pending)
    if (!r.ok) return
    const byId = new Map((r.jobs || []).map(j => [j.id, j]))
    setSent(list => list.map(j => {
      const u = byId.get(j.id)
      if (!u || u.status === j.status) return j
      if (u.status === 'failed') beep(false)
      return { ...j, status: u.status, error: u.error || '' }
    }))
  })

  // No Zebra found yet (Browser Print started late, printer switched on later):
  // look again every 10 s instead of waiting for someone to press Refresh Devices.
  useTicker(10000, !printers.length && (target === 'local' || (!!station && !lockedTarget)), () => {
    if (deviceState.kind !== 'busy') refreshDevices()
  })

  // ── This computer as the print station: claim queued labels and print them ──
  // Without a printer it still checks in (shows online, "no printer") but takes no jobs.
  const stationActive = !!station && stationOn && canPrint && !lockedTarget
  useTicker(3000, stationActive, async () => {
    if (claiming.current) return
    claiming.current = true
    try {
      const r = await claimShelfJobs(token, station.id, station.key, printer?.name || '')
      if (!r.ok) {
        // Only a definite answer ends station mode — a generic 404 / network error just retries.
        if (r.code === 'STATION_KEY' || r.error === 'Print station not found') {
          setStation(null)
          setStationState({ kind: 'error', text: 'This computer is no longer a print station (it was removed or set up on another computer).' })
        } else {
          setStationState({ kind: 'error', text: `Can't reach the server: ${r.error}. Retrying…` })
        }
        return
      }
      if (!printer) return
      setStationState({ kind: 'ok', text: `On — waiting for labels (checked ${timeOf(Date.now())}).` })
      for (const job of r.jobs || []) {
        let ok = true, error = ''
        try {
          await sendZpl(printer, labelsZpl([{ sign: job.sign, copies: job.copies }], opts, zebra))
        } catch (err) {
          ok = false
          error = 'The Zebra did not take the label — check that it is on and Browser Print is running.'
          console.error('Station print failed:', err)
        }
        await finishShelfJob(token, job.id, station.key, ok, error)
        setStationLog(log => [{ id: job.id, title: job.sign?.title || '', copies: job.copies, by: job.createdByName, ok, error, ts: Date.now() }, ...log].slice(0, 10))
      }
    } finally {
      claiming.current = false
    }
  }, true) // keeps printing while the station's tab is in the background

  async function makeStation() {
    const name = newStationName.trim()
    if (!name) return
    setStationBusy(true)
    const r = await createShelfStation(token, name)
    setStationBusy(false)
    if (!r.ok) { setStationState({ kind: 'error', text: r.error }); return }
    setStation({ id: r.station.id, name: r.station.name, key: r.key })
    setStationOn(true)
    setNewStationName('')
    setStationState({ kind: 'ok', text: `This computer is now the print station “${r.station.name}”.` })
    loadStations()
  }
  async function takeOverStation(id) {
    const st = stations.find(x => String(x.id) === String(id))
    if (!st || !window.confirm(`Use this computer for “${st.name}”? The computer it's on now will stop printing its labels.`)) return
    setStationBusy(true)
    const r = await rekeyShelfStation(token, st.id)
    setStationBusy(false)
    if (!r.ok) { setStationState({ kind: 'error', text: r.error }); return }
    setStation({ id: st.id, name: st.name, key: r.key })
    setStationOn(true)
    setStationState({ kind: 'ok', text: `This computer is now the print station “${st.name}”.` })
  }
  async function removeStation() {
    if (!station) return
    if (canCustomize && window.confirm(`Delete the print station “${station.name}”? Devices sending to it will need to pick another one.`)) {
      setStationBusy(true)
      await deleteShelfStation(token, station.id)
      setStationBusy(false)
      loadStations()
    } else if (canCustomize) {
      return
    }
    setStation(null)
    setStationLog([])
    setStationState(null)
  }

  // Camera (phones): with Print on scan, reopen for the next item.
  function onCameraScan(code) {
    setCamera(false)
    lookupCode(code)
    if (cameraAgain.current) setTimeout(() => { if (cameraAgain.current) setCamera(true) }, 1400)
  }

  return (
    <div className="shl-page">
      <div className="shl-card">
        <div className="shl-modes" role="tablist" aria-label="How to find the product">
          {[
            ['search', 'Search Mode', <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>],
            ['scan', 'Scan Mode', <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M10.5 8v8M14 8v8M17 8v8" />],
          ].map(([m, text, icon]) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? 'active' : ''} onClick={() => switchMode(m)}>
              <svg viewBox="0 0 24 24" aria-hidden="true">{icon}</svg>
              {text}
            </button>
          ))}
        </div>

        {mode === 'search' && (
          <div className="shl-search">
            <Field label="Search Inventory" wide>
              <input
                ref={searchRef}
                className="form-input"
                autoFocus
                value={query}
                onChange={e => { setQuery(e.target.value); setShowResults(true) }}
                onKeyDown={e => {
                  // A scanned barcode (digits + Enter) here looks the item up directly.
                  const code = e.currentTarget.value.trim()
                  if (e.key === 'Enter' && /^\d{6,}$/.test(code)) { e.preventDefault(); setQuery(''); lookupCode(code) }
                }}
                onFocus={() => setShowResults(true)}
                placeholder="Product name, UPC or item code"
                autoComplete="off"
              />
            </Field>
            {showResults && query.trim().length >= 2 && (
              <div className="shl-results" role="listbox">
                {searching && !results.length && <div className="shl-results-note">Searching…</div>}
                {!searching && !results.length && <div className="shl-results-note">No products match “{query.trim()}”.</div>}
                {results.map(p => (
                  <button key={p.id} type="button" role="option" aria-selected={product?.id === p.id} className="shl-result" onClick={() => choose(p)}>
                    <b>{p.description}</b>
                    <span>{[p.upc && `UPC ${p.upc}`, cleanSize(p.size), p.department_name].filter(Boolean).join(' · ')}</span>
                    <em>{money(labelPrice(p), isPerLb(p)) || 'no price'}</em>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <form className="shl-form" onSubmit={e => { e.preventDefault(); if (mode === 'scan') lookupCode(upcText) }}>
          <Field label="UPC">
            {mode === 'scan'
              ? <input ref={upcRef} className="form-input" autoFocus value={upcText} onChange={e => setUpcText(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); lookupCode(e.currentTarget.value) } }}
                  placeholder={lastCode ? `Last: ${lastCode} — scan the next item` : 'Scan or type a UPC and press Enter'}autoComplete="off" inputMode="numeric" />
              : <input className="form-input" value={product?.upc || ''} readOnly tabIndex={-1} />}
          </Field>
          <Field label="Description"><input className="form-input" value={product?.description || ''} readOnly tabIndex={-1} /></Field>
          <Field label="Department"><input className="form-input" value={product?.department_name || ''} readOnly tabIndex={-1} /></Field>
          <Field label="Price">
            <div className="shl-price-row">
              <input className="form-input" value={product ? money(price, isPerLb(product)) || 'No price' : ''} readOnly tabIndex={-1} />            </div>
          </Field>
        </form>
        {mode === 'scan' && (
          <button type="button" className="btn btn-ghost shl-camera" onClick={() => { cameraAgain.current = printOnScan; setCamera(true) }}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8a2 2 0 0 1 2-2h2l2-2h6l2 2h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" /></svg>
            Scan with camera
          </button>
        )}

        {message && <div className={`shl-msg shl-msg-${message.kind}`} role="status">{message.text}</div>}
        {choices && (
          <div className="shl-results shl-choices">
            {choices.map(p => (
              <button key={p.id} type="button" className="shl-result" onClick={() => choose(p, true)}>
                <b>{p.description}</b>
                <span>{[p.upc && `UPC ${p.upc}`, cleanSize(p.size), p.department_name].filter(Boolean).join(' · ')}</span>
                <em>{money(labelPrice(p), isPerLb(p)) || 'no price'}</em>
              </button>
            ))}
          </div>
        )}

        {missingCode && !product && canMissing && !manual && (
          <button type="button" className="btn btn-ghost shl-camera" onClick={() => setManual({ description: '', size: '', price: '', perLb: false })}>
            Make a label by hand for {missingCode}
          </button>
        )}
        {manual && (
          <form className="shl-manual" onSubmit={e => { e.preventDefault(); makeManualLabel() }}>
            <div className="shl-hint">One-off label for {missingCode} — nothing is saved to Inventory or POS. Use the price the item will ring up at.</div>
            <Field label="Description"><input className="form-input" autoFocus value={manual.description} maxLength={120} onChange={e => setManual(m => ({ ...m, description: e.target.value }))} /></Field>
            <Field label="Size (optional)"><input className="form-input" value={manual.size} maxLength={40} placeholder="e.g. 300g" onChange={e => setManual(m => ({ ...m, size: e.target.value }))} /></Field>
            <Field label="Price"><input className="form-input" value={manual.price} inputMode="decimal" placeholder="0.00" onChange={e => setManual(m => ({ ...m, price: e.target.value }))} /></Field>
            <label className="sg-check"><input type="checkbox" checked={manual.perLb} onChange={e => setManual(m => ({ ...m, perLb: e.target.checked }))} /> Priced per lb</label>
            <div className="shl-device-btns">
              <button type="button" className="btn btn-ghost" onClick={() => setManual(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={!manual.description.trim() || priceNum(manual.price) === null}>Use this label</button>
            </div>
          </form>
        )}
        {product?.manual && <div className="shl-msg shl-msg-busy">Typed by hand — {product.upc} isn't in Inventory yet.</div>}

        {product && (
          <div className="shl-preview">
            <ShelfLabelPreview sign={productToLabel(product)} options={opts} sizeId={DEFAULT_LABEL_SIZE} />
          </div>
        )}

        <Field label="Print Quantity">
          <input className="form-input" type="number" min="1" max={MAX_QTY} value={qty}
            onChange={e => setQty(Math.max(1, Math.min(MAX_QTY, Math.floor(Number(e.target.value)) || 1)))} />
        </Field>

        <Field label="Print to">
          {lockedTarget ? (
            <input className="form-input" readOnly tabIndex={-1}
              value={target === 'local' ? 'This device’s Zebra' : `Print station: ${remote?.name || '…'}`} />
          ) : (
          <select className="form-select" value={target} onChange={e => setTarget(e.target.value)}>
            <option value="local">This computer’s Zebra</option>
            {stations.map(st => <option key={st.id} value={String(st.id)}>Print station: {st.name} — {!st.online ? 'offline' : st.printerName ? 'online' : 'no printer'}</option>)}
            {target !== 'local' && !remote && <option value={target}>Print station (removed or not loaded yet)</option>}
          </select>
          )}
        </Field>
        <label className="sg-check shl-auto"><input type="checkbox" checked={printOnScan} onChange={e => setPrintOnScan(e.target.checked)} /> Print on scan — each scanned item prints right away (1 label), no button needed</label>
        {printOnScan && <div className="shl-hint">Keep this page open and scan anywhere — no need to tap a box first.{awake ? ' The screen stays on while Print on scan is on.' : ''}</div>}

        <button type="button" className="btn btn-primary shl-print" disabled={!canPrintNow} onClick={print}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v7H6z" /></svg>
          {printing ? (target === 'local' ? 'Printing…' : 'Sending…') : target === 'local' ? 'Print' : `Send to ${remote?.name || 'print station'}`}
        </button>
        {!canPrint && <div className="shl-hint">Your access level can look up labels but not print them.</div>}
        {canPrint && product && price !== null && !ready && <div className="shl-hint">{target === 'local' ? 'Choose a printer below to print.' : 'Choose a print station under “Print to”.'}</div>}

        {target !== 'local' && (
          <>
            <div className={`shl-msg shl-msg-${remote?.online && remote.printerName ? 'ok' : 'error'}`} role="status">
              {!remote ? 'That print station no longer exists — choose another one.'
                : remote.online && remote.printerName ? `${remote.name} is online · ${remote.printerName}.`
                : remote.online ? `${remote.name} is on, but it can't find its Zebra — labels wait until it does. On that computer, check Zebra Browser Print is running and the printer is on.`
                : `${remote.name} is offline — labels wait (up to 2 hours) until its computer is back on Shelf Labels.`}
            </div>
            {sent.length > 0 && (
              <ul className="shl-sent">
                {sent.map(j => (
                  <li key={j.id} className={`shl-sent-${j.status}`}>
                    <span className="shl-sent-dot" aria-hidden="true" />
                    <b>{j.title}</b>{j.copies > 1 ? ` ×${j.copies}` : ''}
                    <em>{j.status === 'printed' ? 'Printed ✓' : j.status === 'failed' ? `Failed: ${j.error || 'unknown error'}` : j.status === 'printing' ? 'Printing…' : 'Waiting for the station…'}</em>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {canMissing && (
          <section className="shl-missing" aria-label="Not in system">
            <div className="shl-missing-head">
              <b>Not in system</b>
              <span className={`shl-missing-count ${missingList.length ? 'has' : ''}`}>{missingList.length}</span>
              <button type="button" className="cm-ec-linkbtn" onClick={loadMissing}>Refresh</button>
            </div>
            <div className="shl-hint">Barcodes scanned on Shelf Labels that Inventory doesn't have. Add each one in Markt POS, then press “Added in POS” — after the next sync they also drop off by themselves.</div>
            {missingList.length === 0
              ? <div className="shl-missing-empty">Nothing waiting. When someone scans a barcode that isn't in Inventory, it shows up here.</div>
              : (
                <ul className="shl-missing-list">
                  {missingList.map(m => (
                    <li key={m.id}>
                      <div className="shl-missing-code"><b>{m.code}</b>{m.count > 1 && <span> scanned {m.count}×</span>}</div>
                      <div className="shl-missing-meta">{new Date(m.lastSeen * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}{m.lastBy ? ` · ${m.lastBy}` : ''}</div>
                      <div className="shl-missing-btns">
                        <button type="button" className="btn btn-primary" onClick={() => closeMissing(m, 'added')}>Added in POS</button>
                        <button type="button" className="btn btn-ghost" onClick={() => closeMissing(m, 'dismissed')}>Dismiss</button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
          </section>
        )}

        {(target === 'local' || (station && !lockedTarget)) && <>
        <Field label="Printer">
          <select className="form-select" value={printerUid} onChange={e => setPrinterUid(e.target.value)} disabled={!printers.length}>
            {!printers.length && <option value="">No printer found</option>}
            {printers.length > 0 && !printer && <option value="">Choose a printer…</option>}
            {printers.map(p => <option key={p.uid} value={p.uid}>{p.name}{p.connection ? ` (${p.connection.toUpperCase()})` : ''}</option>)}
          </select>
        </Field>
        <div className="shl-device-btns">
          <button type="button" className="btn btn-primary" onClick={refreshDevices} disabled={deviceState.kind === 'busy'}>Refresh Devices</button>
          <button type="button" className="btn btn-primary" onClick={getStatus} disabled={deviceState.kind === 'busy' || !printer}>Get Status</button>
        </div>
        <div className={`shl-msg shl-msg-${deviceState.kind}`} role="status">{deviceState.text}</div>
        </>}

        {canCustomize ? (
          <>
            <details className="shl-more" open>
              <summary>Label design &amp; options</summary>
              <div className="shl-designs" role="radiogroup" aria-label="Label design">
                {Object.values(LABEL_DESIGNS).map(d => (
                  <button key={d.id} type="button" role="radio" aria-checked={opts.design === d.id} className={`shl-design ${opts.design === d.id ? 'active' : ''}`} onClick={() => setOpt('design', d.id)}>
                    <ShelfLabelPreview sign={product ? productToLabel(product) : SAMPLE_LABEL} options={{ ...opts, design: d.id }} sizeId={DEFAULT_LABEL_SIZE} />
                    <span>{d.label}</span>
                  </button>
                ))}
              </div>
              <div className="sl-options">
                <div className="sl-checks">
                  {SHOWN_OPTIONS.filter(o => o.type === 'bool').map(o => (
                    <label key={o.key} className="sg-check" title={o.hint || ''}><input type="checkbox" checked={!!opts[o.key]} onChange={e => setOpt(o.key, e.target.checked)} /> {o.label}</label>
                  ))}
                </div>
                {SHOWN_OPTIONS.filter(o => o.type === 'choice').map(o => (
                  <div key={o.key} className="sl-opt-row">
                    <span className="sl-opt-label">{o.label}</span>
                    <div className="sl-seg" role="radiogroup" aria-label={o.label}>
                      {o.choices.map(([v, text]) => (
                        <button key={v} type="button" role="radio" aria-checked={opts[o.key] === v} className={opts[o.key] === v ? 'active' : ''} onClick={() => setOpt(o.key, v)}>{text}</button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </details>
            <details className="shl-more">
              <summary>Printer settings (this computer)</summary>
              <div className="sl-opt-row">
                <span className="sl-opt-label">Resolution</span>
                <div className="sl-seg" role="radiogroup" aria-label="Printer resolution">
                  {ZEBRA_DPIS.map(d => (
                    <button key={d} type="button" role="radio" aria-checked={zebra.dpi === d} className={zebra.dpi === d ? 'active' : ''} onClick={() => setZebra(z => ({ ...z, dpi: d }))}>{d} dpi</button>
                  ))}
                </div>
              </div>
              <label className="sg-check"><input type="checkbox" checked={zebra.rotate} onChange={e => setZebra(z => ({ ...z, rotate: e.target.checked }))} /> Rotate 90° (labels feed short edge first)</label>
              <div className="shl-hint">Labels: {getLabelSize(DEFAULT_LABEL_SIZE).label}</div>
            </details>
          </>
        ) : (
          <div className="shl-hint shl-design-note">Label design: {(LABEL_DESIGNS[opts.design] || Object.values(LABEL_DESIGNS)[0]).label}. A manager can change the design and options.</div>
        )}

        {!lockedTarget && (station || canCustomize || stationState) && (
          <details className="shl-more shl-station" open={!!station}>
            <summary>Print station (this computer){station ? ` — ${station.name}` : ''}</summary>
            {station ? (
              <>
                <label className="sg-check"><input type="checkbox" checked={stationOn} onChange={e => setStationOn(e.target.checked)} /> Print labels sent from other devices</label>
                {stationOn && !printer && <div className="shl-msg shl-msg-error">{printers.length
                  ? 'Choose this computer’s Zebra in “Printer” above — labels wait until a printer is chosen.'
                  : 'No Zebra found on this computer, so labels wait. Looking again every 10 seconds — check that Zebra Browser Print is running and the printer is on.'}</div>}
                {stationOn && printer && stationState && <div className={`shl-msg shl-msg-${stationState.kind}`} role="status">{stationState.text}</div>}
                {!stationOn && <div className="shl-hint">Off — labels sent here wait until you turn it back on.</div>}
                <div className="shl-hint">Keep this page open (Shelf Labels) on this computer. It can be in the background, but not closed or on another section.</div>
                {stationLog.length > 0 && (
                  <ul className="shl-sent">
                    {stationLog.map(j => (
                      <li key={j.id} className={`shl-sent-${j.ok ? 'printed' : 'failed'}`}>
                        <span className="shl-sent-dot" aria-hidden="true" />
                        <b>{j.title}</b>{j.copies > 1 ? ` ×${j.copies}` : ''}
                        <em>{j.ok ? `Printed ${timeOf(j.ts)}` : j.error}{j.by ? ` · from ${j.by}` : ''}</em>
                      </li>
                    ))}
                  </ul>
                )}
                <button type="button" className="cm-ec-linkbtn" disabled={stationBusy} onClick={removeStation}>{canCustomize ? 'Delete this print station' : 'Stop using this computer as the print station'}</button>
              </>
            ) : (
              <>
                {!canCustomize && <div className="shl-hint">A manager can set this computer up as a print station again.</div>}
                {canCustomize && <>
                <div className="shl-hint">Do this on the computer the Zebra is plugged into. Phones and other computers can then send labels to it.</div>
                <div className="shl-station-new">
                  <input className="form-input" value={newStationName} onChange={e => setNewStationName(e.target.value)} placeholder="Station name, e.g. Office Zebra" maxLength={60} />
                  <button type="button" className="btn btn-primary" disabled={stationBusy || !newStationName.trim()} onClick={makeStation}>Make this computer a print station</button>
                </div>
                {stations.length > 0 && (
                  <div className="shl-station-new">
                    <select className="form-select" defaultValue="" onChange={e => { if (e.target.value) takeOverStation(e.target.value); e.target.value = '' }}>
                      <option value="">…or move an existing station to this computer</option>
                      {stations.map(st => <option key={st.id} value={st.id}>{st.name}</option>)}
                    </select>
                  </div>
                )}
                </>}
                {stationState && <div className={`shl-msg shl-msg-${stationState.kind}`} role="status">{stationState.text}</div>}
              </>
            )}
          </details>
        )}


        {confirmQty && product && (
          <ConfirmModal
            message={`Print ${qty} labels of ${product.description}?`}
            confirmLabel={`Print ${qty}`}
            onConfirm={() => { setConfirmQty(false); printProduct(product, qty) }}
            onCancel={() => setConfirmQty(false)}
          />
        )}

        {camera && (
          <BarcodeScanner initialMode="camera" onScan={onCameraScan} onClose={() => { cameraAgain.current = false; setCamera(false) }} />
        )}
      </div>
    </div>
  )
}
