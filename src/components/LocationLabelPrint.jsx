import { useEffect, useMemo, useState } from 'react'
import { fetchShelfStations, sendShelfJob } from '../api.js'
import { loadZebraSettings, labelsZpl, listZebraPrinters, sendZpl } from '../zebraPrint.js'
import { locationLabelSigns, shelfLocationSign } from '../aisles.js'
import { shelfOptions } from '../aisleMap.js'
import { normalizeLabelOptions } from '../shelfLabels.js'
import ShelfLabelPreview from './ShelfLabelPreview.jsx'

// Labels on the same Zebra (2.25 × 1.25 in) as Shelf Labels: aisle, section and shelf labels for Inventory → Aisles,
// or product shelf tags (productSigns) for Inventory → Families.
const TARGET_KEY = 'orv.shelfLabels.target'
const PRINTER_KEY = 'orv.shelfLabels.printer'
const OPTIONS_KEY = 'orv.shelfLabels.options'
const ALL = '*'
const readJson = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback } catch { return fallback } }
const writeJson = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* not remembered */ } }

export default function LocationLabelPrint({ token, aisles = [], productSigns = null, title = '', onClose }) {
  const labelOptions = useMemo(() => (productSigns ? normalizeLabelOptions(readJson(OPTIONS_KEY, null)) : {}), [productSigns])
  const [withAisle, setWithAisle] = useState(true)
  const [withSections, setWithSections] = useState(true)
  const [target, setTarget] = useState(() => String(readJson(TARGET_KEY, 'local')))
  const [stations, setStations] = useState([])
  const [printers, setPrinters] = useState([])
  const [printerUid, setPrinterUid] = useState(() => readJson(PRINTER_KEY, ''))
  const [deviceNote, setDeviceNote] = useState('')
  const [busy, setBusy] = useState('')
  const [done, setDone] = useState(null)
  const [copies, setCopies] = useState(1)
  // One aisle: one label at a time (the aisle sign, a section, or the shelves of a section), or all of them.
  const single = !productSigns && aisles.length === 1 ? aisles[0] : null
  const [pickedSection, setPickedSection] = useState('')
  const [pickedShelf, setPickedShelf] = useState('')
  const sectionShelves = single && single.location_type === 'STORE' && pickedSection && pickedSection !== ALL ? shelfOptions(single, pickedSection) : []

  const signs = useMemo(() => {
    if (productSigns) return productSigns
    if (single) {
      if (pickedShelf && pickedSection && pickedSection !== ALL) {
        return shelfOptions(single, pickedSection)
          .filter(option => pickedShelf === ALL || option.value === pickedShelf)
          .map(option => shelfLocationSign(single, pickedSection, option.value))
      }
      const all = locationLabelSigns(single)
      if (pickedSection === ALL) return all
      const wanted = pickedSection ? `${single.code}/${pickedSection}` : String(single.code)
      return all.filter(sign => String(sign.upc) === wanted)
    }
    return aisles.flatMap(aisle => locationLabelSigns(aisle, { aisleLabel: withAisle, sections: withSections }))
  }, [productSigns, single, pickedSection, pickedShelf, aisles, withAisle, withSections])

  const total = signs.length * copies
  const printer = printers.find(p => p.uid === printerUid) || null
  const remote = target !== 'local' ? stations.find(s => String(s.id) === target) || null : null

  useEffect(() => {
    fetchShelfStations(token).then(r => { if (r.ok) setStations(r.stations || []) })
    listZebraPrinters().then(({ printers: list, defaultUid }) => {
      setPrinters(list)
      setPrinterUid(uid => (list.some(p => p.uid === uid) ? uid : defaultUid || ''))
      setDeviceNote(list.length ? '' : 'Browser Print sees no printer on this computer.')
    }).catch(() => setDeviceNote('No Zebra on this computer (Zebra Browser Print isn’t running). Pick a print station instead.'))
  }, [token])
  useEffect(() => { writeJson(TARGET_KEY, target) }, [target])
  useEffect(() => { if (printerUid) writeJson(PRINTER_KEY, printerUid) }, [printerUid])

  async function print() {
    if (!signs.length) return
    setDone(null)
    if (target === 'local') {
      if (!printer) { setDone({ kind: 'error', text: 'Choose a printer (or a print station).' }); return }
      setBusy(`Printing ${total} label${total === 1 ? '' : 's'}…`)
      try {
        await sendZpl(printer, labelsZpl(signs.map(sign => ({ sign, copies })), labelOptions, loadZebraSettings()))
        setDone({ kind: 'ok', text: `Sent ${total} label${total === 1 ? '' : 's'} to ${printer.name}.` })
      } catch {
        setDone({ kind: 'error', text: 'Could not print to the Zebra. Check it is on and Browser Print is running.' })
      }
      setBusy('')
      return
    }
    if (!remote) { setDone({ kind: 'error', text: 'Choose a print station.' }); return }
    let sent = 0
    for (const sign of signs) {
      setBusy(`Sending ${sent + 1} of ${signs.length} to ${remote.name}…`)
      const r = await sendShelfJob(token, remote.id, sign, copies)
      if (!r.ok) { setDone({ kind: 'error', text: `Stopped after ${sent}: ${r.error || 'could not send'}` }); setBusy(''); return }
      sent++
    }
    setBusy('')
    setDone({ kind: 'ok', text: `Sent ${sent * copies} label${sent * copies === 1 ? '' : 's'} to ${remote.name}${remote.online ? '' : ' — it is offline; they print when it comes back'}.` })
  }

  const what = productSigns ? title : aisles.length === 1 ? `${aisles[0].code}${aisles[0].name ? ` — ${aisles[0].name}` : ''}` : `${aisles.length} aisles / areas`

  return (
    <div className="llp-overlay" role="dialog" aria-label="Print labels" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="llp-card">
        <div className="llp-head">
          <strong>{productSigns ? '🏷 Shelf tags on the label printer' : '🏷 Location labels on the label printer'}</strong>
          <button type="button" className="inv-btn" onClick={onClose} disabled={!!busy}>Close</button>
        </div>
        <div className="llp-body">
          <div className="llp-col">
            <div className="llp-what">{what}</div>
            {single && (
              <div className="llp-pick">
                <div className="llp-pick-head">
                  <span>Which label? One at a time</span>
                  {(single.sections || []).length > 0 && (
                    <button type="button" className="llp-link" onClick={() => { setPickedSection(ALL); setPickedShelf(''); setDone(null) }}>
                      All {single.sections.length + 1}
                    </button>
                  )}
                </div>
                <div className="llp-chips">
                  {['', ...(single.sections || [])].map(sec => {
                    const on = pickedSection === ALL || pickedSection === sec
                    return (
                      <button key={sec || 'aisle'} type="button" className={`llp-chip ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => { setPickedSection(sec); setPickedShelf(''); setDone(null) }}>
                        {sec || 'Aisle sign'}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            {sectionShelves.length > 0 && (
              <div className="llp-pick">
                <div className="llp-pick-head">
                  <span>Shelf labels in {pickedSection}</span>
                  <button type="button" className="llp-link" onClick={() => { setPickedShelf(ALL); setDone(null) }}>All {sectionShelves.length}</button>
                </div>
                <div className="llp-chips">
                  {[{ value: '', label: 'Section label' }, ...sectionShelves].map(option => {
                    const on = pickedShelf === option.value || (pickedShelf === ALL && !!option.value)
                    return (
                      <button key={option.value || 'section'} type="button" className={`llp-chip ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => { setPickedShelf(option.value); setDone(null) }}>
                        {option.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            {!productSigns && !single && (
              <>
                <label className="inv-loc-check"><input type="checkbox" checked={withAisle} onChange={e => setWithAisle(e.target.checked)} /> Aisle / area label (goes on the end of the aisle)</label>
                <label className="inv-loc-check"><input type="checkbox" checked={withSections} onChange={e => setWithSections(e.target.checked)} /> Section labels (go on the shelf edge of each 4 ft section)</label>
              </>
            )}
            <label className="inv-field llp-copies">
              <span>Copies of each</span>
              <input className="inv-input" type="number" min={1} max={20} value={copies} onChange={e => setCopies(Math.min(20, Math.max(1, Number(e.target.value) || 1)))} />
            </label>
            <div className="llp-count">{total} label{total === 1 ? '' : 's'}{copies > 1 ? ` (${signs.length} × ${copies})` : ''}</div>
            <label className="inv-field">
              <span>Print to</span>
              <select className="inv-input" value={target} onChange={e => setTarget(e.target.value)}>
                <option value="local">This computer’s Zebra</option>
                {stations.map(s => <option key={s.id} value={String(s.id)}>{s.name}{s.online ? '' : ' (offline)'}</option>)}
              </select>
            </label>
            {target === 'local' && (
              printers.length > 0
                ? <label className="inv-field"><span>Printer</span>
                    <select className="inv-input" value={printerUid} onChange={e => setPrinterUid(e.target.value)}>
                      {printers.map(p => <option key={p.uid} value={p.uid}>{p.name}</option>)}
                    </select></label>
                : <div className="llp-note">{deviceNote || 'Looking for printers…'}</div>
            )}
            {done && <div className={`llp-done ${done.kind}`}>{done.text}</div>}
            <button type="button" className="inv-btn primary llp-print" disabled={!!busy || !signs.length || (target === 'local' ? !printer : !remote)} onClick={print}>{busy || `Print ${total} label${total === 1 ? '' : 's'}`}</button>
          </div>
          <div className="llp-col llp-previews">
            {signs.slice(0, 3).map((sign, index) => <ShelfLabelPreview key={index} sign={sign} options={labelOptions} number={index + 1} />)}
            {signs.length > 3 && <div className="llp-note">…and {signs.length - 3} more</div>}
          </div>
        </div>
      </div>
    </div>
  )
}
