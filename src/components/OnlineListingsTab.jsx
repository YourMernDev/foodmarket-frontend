import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  fetchOnlineListingView,
  fetchOnlineTaskPhotoUrl,
  onlineListingsRequest,
  readWebsitePictures,
  uploadOnlineTaskPhoto
} from '../api.js'
import { csvCell, downloadCsv } from '../csvDownload.js'
import { prepareDocumentFile } from '../documentUpload.js'
import { formatMoney, formatQuantity } from '../format.js'
import { downloadReportPdf } from '../priceReportsPdf.js'
import DataTable from './DataTable.jsx'
import MeasureForm from './MeasureForm.jsx'
import { packageLabel } from './ProductShipping.jsx'
import RowActionsMenu from './RowActionsMenu.jsx'
import WebsitePreview from './WebsitePreview.jsx'

const dateUS = (value) => {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  return match ? `${match[2]}/${match[3]}/${match[1]}` : ''
}

const JOB_KINDS = [
  ['photo', 'Photograph'],
  ['measure', 'Measure'],
  ['count', 'Count']
]
const jobLabel = (kind) => JOB_KINDS.find(([key]) => key === kind)?.[1] || kind

const VIEWS = [
  ['work', 'Needs work'],
  ['ready', 'Ready to sell'],
  ['off', 'Not sold online']
]

const CHECKS = [
  ['count', 'Count', 'Count it in Inventory Count'],
  ['pictures', 'Pictures', 'Add pictures on the website'],
  ['measure', 'Measurements', 'Weigh and measure it'],
  ['website', 'On website', 'Add it on the website with this barcode'],
  ['stock', 'Stock', 'Too few left to sell online'],
  ['expiry', 'Expiry', 'A batch is expired or close to its date']
]

const CHECK_SETTING = {
  count: 'requireCount',
  pictures: 'requirePictures',
  measure: 'requireMeasurements',
  website: 'requireWebsite',
  stock: 'requireStock',
  expiry: 'requireExpiry'
}

const RULES = [
  ['requireCount', 'Count checked'],
  ['requirePictures', 'Has pictures'],
  ['requireMeasurements', 'Has measurements'],
  ['requireWebsite', 'Is on the website'],
  ['requireStock', 'Has more than the minimum in stock'],
  ['requireExpiry', 'Is not close to its expiry date'],
  ['inStockOnly', 'Only list items in stock']
]

const SCREENS = [
  ['products', 'Products'],
  ['progress', 'Progress'],
  ['tasks', 'Assigned']
]

const MEASURE_SKIP_REASONS = ['Not shipped (frozen / fresh)', 'Not sold online', 'Too big to ship']

const positive = (value) => (Number(value) > 0 ? String(Number(value)) : '')
const cleanText = (value) => (/^(false|true|null)$/i.test(String(value ?? '')) ? '' : value)
const yesNo = (value) => (Number(value) ? 'Yes' : 'No')

// The newest finished count: "Counted 12" (typed in the store) or "Confirmed 12" (POS was right).
function countSummary(row) {
  const last = row.last_count
  if (!last || last.qty === null) return ''
  return `${last.how === 'confirmed' ? 'Confirmed' : 'Counted'} ${formatQuantity(last.qty)}`
}

function shippingSummary(row) {
  if (!positive(row.ship_weight_lb) && !positive(row.ship_length_in)) return ''
  const box =
    positive(row.ship_length_in) && positive(row.ship_width_in) && positive(row.ship_height_in)
      ? `${positive(row.ship_length_in)} × ${positive(row.ship_width_in)} × ${positive(row.ship_height_in)} in`
      : ''
  return [positive(row.ship_weight_lb) && `${positive(row.ship_weight_lb)} lb`, box, packageLabel(row.ship_package_type)].filter(Boolean).join(' · ')
}

function exportListingsCsv(rows, filename) {
  const header = [
    'Barcode',
    'Item',
    'Size',
    'Unit',
    'Department',
    'Price',
    'On hand',
    'Weight (lb)',
    'Length (in)',
    'Width (in)',
    'Height (in)',
    'Packed in',
    'Weight is enough',
    'Count OK',
    'Last count',
    'Counted by',
    'Count date',
    'Has pictures',
    'Has measurements',
    'On website',
    'Website link'
  ]
  const lines = rows.map((row) => [
    row.upc,
    String(row.description || '').trim(),
    cleanText(row.size),
    cleanText(row.unit_of_measure),
    row.department_name,
    row.normal_price,
    row.pos_qoh === null ? '' : Number(row.pos_qoh),
    positive(row.ship_weight_lb),
    positive(row.ship_length_in),
    positive(row.ship_width_in),
    positive(row.ship_height_in),
    packageLabel(row.ship_package_type),
    yesNo(row.ship_weight_only),
    yesNo(row.ok_count),
    countSummary(row),
    row.last_count?.by || '',
    dateUS(row.last_count?.at),
    yesNo(row.ok_pictures),
    yesNo(row.ok_measure),
    yesNo(row.ok_website),
    row.permalink
  ])
  downloadCsv([header, ...lines].map((line) => line.map(csvCell).join(',')), filename)
}

function progressColumns() {
  const countColumn = (id, label) => ({
    id,
    label,
    align: 'right',
    width: 100,
    render: (row) => (Number(row[id]) ? Number(row[id]).toLocaleString() : '✓')
  })
  return [
    {
      id: 'ready',
      label: 'Ready',
      width: 220,
      render: (row) => {
        const percent = Number(row.total) ? Math.floor((Number(row.ready) / Number(row.total)) * 100) : 0
        return (
          <>
            <div className="ol-bar">
              <span style={{ width: `${percent}%` }} />
            </div>
            <small>
              {percent}% · {Number(row.ready).toLocaleString()} of {Number(row.total).toLocaleString()}
            </small>
          </>
        )
      }
    },
    countColumn('pictures', 'No picture'),
    countColumn('measure', 'Not measured'),
    countColumn('count', 'Not counted'),
    countColumn('stock', 'Low stock'),
    countColumn('expiry', 'Expiring')
  ]
}

function ItemCell({ thumbUrl, title, children }) {
  return (
    <div className="inv-prod-cell">
      {thumbUrl ? (
        <img className="inv-prod-thumb" src={thumbUrl} alt="" loading="lazy" />
      ) : (
        <span className="inv-prod-thumb is-empty" aria-hidden="true">
          🖼
        </span>
      )}
      <div>
        <strong>{title}</strong>
        <small>{children}</small>
      </div>
    </div>
  )
}

function ListingProgress({ session, onDepartment, onInvoice }) {
  const [progress, setProgress] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    fetchOnlineListingView(session?.token, 'progress').then((data) => (data.ok ? setProgress(data) : setError(data.error)))
  }, [session?.token])

  if (error) return <div className="inv-alert">{error}</div>
  if (!progress) return <div className="pc-summary">Working it out…</div>

  return (
    <>
      {progress.invoices.length > 0 && (
        <>
          <h4 className="ol-sub">By invoice (last 120 days)</h4>
          <DataTable
            rowKey="id"
            minWidth={900}
            rows={progress.invoices}
            emptyMessage="No invoices."
            columns={[
              {
                id: 'invoice',
                label: 'Invoice',
                render: (row) => (
                  <>
                    <button type="button" className="ol-link" onClick={() => onInvoice(row.invoice_number)}>
                      #{row.invoice_number || '—'}
                    </button>
                    <small>{[row.vendor_name, dateUS(row.received_date)].filter(Boolean).join(' · ')}</small>
                  </>
                )
              },
              ...progressColumns()
            ]}
          />
        </>
      )}
      <h4 className="ol-sub">By department</h4>
      <DataTable
        rowKey="name"
        minWidth={900}
        rows={progress.departments}
        emptyMessage="Nothing here."
        columns={[
          {
            id: 'name',
            label: 'Department',
            render: (row) => (
              <button type="button" className="ol-link" onClick={() => onDepartment(row.id)}>
                {row.name}
              </button>
            )
          },
          ...progressColumns()
        ]}
      />
    </>
  )
}

function AssignedJobs({ session }) {
  const token = session?.token
  const [jobs, setJobs] = useState(null)
  const [who, setWho] = useState('all')
  const [personId, setPersonId] = useState('')
  const [stateFilter, setStateFilter] = useState('todo')
  const [error, setError] = useState('')
  const [uploading, setUploading] = useState('')
  const [counts, setCounts] = useState({})
  const [zoom, setZoom] = useState(null)
  const fileInput = useRef(null)
  const photoJobId = useRef(null)

  const loadJobs = useCallback(async () => {
    const data = await fetchOnlineListingView(token, `tasks?who=${who}`)
    if (!data.ok) {
      setError(data.error)
      return
    }
    setError('')
    setJobs(data)
  }, [token, who])

  useEffect(() => {
    loadJobs()
  }, [loadJobs])

  async function uploadPhoto(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    const jobId = photoJobId.current
    if (!file || !jobId) return
    setUploading(`photo${jobId}`)
    const prepared = await prepareDocumentFile(file, { maxMb: 10 })
    const result = !prepared.ok
      ? prepared
      : prepared.file.type === 'application/pdf'
        ? { ok: false, error: 'Pick a photo, not a PDF.' }
        : await uploadOnlineTaskPhoto(token, jobId, prepared.file)
    setUploading('')
    if (!result.ok) {
      setError(result.error)
      return
    }
    loadJobs()
  }

  async function viewPhoto(job) {
    const url = await fetchOnlineTaskPhotoUrl(token, job.id)
    if (url) setZoom({ url, name: `${job.product_upc}.jpg` })
    else setError('Could not open the picture')
  }

  async function act(action, body) {
    const result = await onlineListingsRequest(token, {}, action, body)
    if (!result.ok) {
      setError(result.error)
      return
    }
    loadJobs()
  }

  if (!jobs) return error ? <div className="inv-alert">{error}</div> : <div className="pc-summary">Loading…</div>

  const people = [...new Map(jobs.tasks.map((job) => [job.assignee_id, job.assignee_name])).entries()]
  const shown = jobs.tasks.filter(
    (job) => (stateFilter === 'all' || (stateFilter === 'done') === job.done) && (!personId || job.assignee_id === personId)
  )

  const columns = [
    {
      id: 'item',
      label: 'Item',
      render: (job) => (
        <ItemCell thumbUrl={job.thumb_url} title={job.description}>
          {job.product_upc}
        </ItemCell>
      )
    },
    { id: 'job', label: 'Job', width: 120, render: (job) => jobLabel(job.kind) },
    {
      id: 'who',
      label: 'Assigned to',
      width: 170,
      render: (job) => (
        <>
          {job.assignee_name}
          <small>
            {dateUS(job.assigned_at)}
            {job.assigned_by ? ` by ${job.assigned_by}` : ''}
          </small>
        </>
      )
    },
    {
      id: 'state',
      label: 'State',
      width: 110,
      render: (job) => <span className={job.done ? 'pc-badge ok' : 'pc-badge warn'}>{job.done ? 'Done' : 'To do'}</span>
    },
    {
      id: 'do',
      label: '',
      width: 270,
      render: (job) => (
        <div className="bb-actions">
          {job.kind === 'photo' && (
            <>
              <button
                type="button"
                className={`inv-btn ${job.has_photo ? '' : 'primary'}`}
                disabled={!!uploading}
                onClick={() => {
                  photoJobId.current = job.id
                  fileInput.current?.click()
                }}
              >
                {uploading === `photo${job.id}` ? 'Uploading…' : job.has_photo ? '📷 Replace' : '📷 Take photo'}
              </button>
              {job.has_photo && (
                <button type="button" className="inv-btn" onClick={() => viewPhoto(job)}>
                  View
                </button>
              )}
            </>
          )}
          {job.kind === 'measure' && !job.done && (
            <small>{jobs.canMeasure ? 'Measure it under Products or Inventory → Measurements.' : 'Needs the measurements access.'}</small>
          )}
          {job.kind === 'count' && (
            <>
              {job.qty !== null && (
                <small>
                  Counted: <b>{formatQuantity(job.qty)}</b>
                  {jobs.canCount && !job.done ? ' — apply with Count now' : ''}
                </small>
              )}
              {!job.done && (
                <form
                  className="ol-qty"
                  onSubmit={(event) => {
                    event.preventDefault()
                    act('task-count', { id: job.id, qty: Number(counts[job.id]) })
                  }}
                >
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    placeholder="How many?"
                    value={counts[job.id] ?? ''}
                    onChange={(event) => setCounts({ ...counts, [job.id]: event.target.value })}
                  />
                  <button className="inv-btn" disabled={!counts[job.id] && counts[job.id] !== '0'}>
                    Send
                  </button>
                </form>
              )}
            </>
          )}
          {jobs.canManage && (
            <button type="button" className="pc-keep-btn" onClick={() => act('unassign', { id: job.id })}>
              Remove
            </button>
          )}
        </div>
      )
    }
  ]

  return (
    <>
      <input ref={fileInput} type="file" accept="image/*" capture="environment" hidden onChange={uploadPhoto} />
      <div className="pc-toolbar">
        {jobs.canManage && (
          <label className="drp-field">
            <span>Show</span>
            <select
              value={who}
              onChange={(event) => {
                setWho(event.target.value)
                setPersonId('')
              }}
            >
              <option value="all">Everyone</option>
              <option value="me">Assigned to me</option>
            </select>
          </label>
        )}
        {jobs.canManage && who === 'all' && (
          <label className="drp-field">
            <span>Person</span>
            <select value={personId} onChange={(event) => setPersonId(event.target.value)}>
              <option value="">All people</option>
              {people.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="pc-chips pc-status-row">
        {[
          ['todo', 'To do'],
          ['done', 'Done'],
          ['all', 'All']
        ].map(([key, label]) => (
          <button key={key} type="button" className={stateFilter === key ? 'active' : ''} onClick={() => setStateFilter(key)}>
            {label}
          </button>
        ))}
      </div>
      {error && <div className="inv-alert">{error}</div>}
      <DataTable rowKey="id" minWidth={900} rows={shown} columns={columns} emptyMessage="Nothing assigned here." />
      {zoom && (
        <div
          className="mi-zoom"
          onClick={() => {
            URL.revokeObjectURL(zoom.url)
            setZoom(null)
          }}
        >
          <img src={zoom.url} alt="Item" />
          <a className="inv-btn primary ol-zoom-dl" href={zoom.url} download={zoom.name} onClick={(event) => event.stopPropagation()}>
            ⬇ Download picture
          </a>
        </div>
      )}
    </>
  )
}

const ICONS = {
  count: <path d="M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />,
  check: <path d="M20 6L9 17l-5-5" />,
  measure: <path d="M3 17L17 3l4 4L7 21zM8 12l2 2M11 9l2 2M14 6l2 2" />,
  off: <path d="M5 5l14 14M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z" />
}

const roundQty = (value) => Math.round(value * 1000) / 1000

export default function OnlineListingsTab({ session }) {
  const token = session?.token
  const [screen, setScreen] = useState('products')
  const [picked, setPicked] = useState({})
  const [assigning, setAssigning] = useState(null)
  const [view, setView] = useState('work')
  const [missing, setMissing] = useState('')
  const missingKeys = missing ? missing.split(',') : []
  const [searchInput, setSearchInput] = useState('')
  const [department, setDepartment] = useState('')
  const [invoiceInput, setInvoiceInput] = useState('')
  const [invoice, setInvoice] = useState('')
  const [measured, setMeasured] = useState('')
  const [exporting, setExporting] = useState(false)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [listing, setListing] = useState(null)
  const [error, setError] = useState('')
  const [rules, setRules] = useState(null)
  const [measuring, setMeasuring] = useState(null)
  const [readNote, setReadNote] = useState('')
  const [reading, setReading] = useState(false)
  const [counting, setCounting] = useState(null)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim())
      setPage(1)
    }, 300)
    return () => clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    const timer = setTimeout(() => {
      setInvoice(invoiceInput.trim())
      setPage(1)
    }, 400)
    return () => clearTimeout(timer)
  }, [invoiceInput])

  const loadListing = useCallback(async () => {
    const data = await onlineListingsRequest(token, { view, missing, search, page, department, measured, invoice })
    if (!data.ok) {
      setError(data.error || 'Could not load online listings')
      return
    }
    setError('')
    setListing(data)
  }, [token, view, missing, search, page, department, measured, invoice])

  useEffect(() => {
    loadListing()
  }, [loadListing])

  async function act(action, body) {
    const result = await onlineListingsRequest(token, {}, action, body)
    if (!result.ok) {
      setError(result.error || 'Could not save')
      return false
    }
    await loadListing()
    return true
  }

  async function exportList(format) {
    setExporting(format)
    const data = await onlineListingsRequest(token, { view, missing, search, department, measured, invoice, export: 1 })
    if (!data.ok) {
      setExporting(false)
      setError(data.error || 'Could not make the file')
      return
    }
    const deptName = listing?.departments?.find((option) => String(option.id) === department)?.name
    const filters = [
      VIEWS.find(([key]) => key === view)?.[1],
      invoice && `Invoice ${invoice}`,
      deptName,
      view === 'work' && missing && `${missingKeys.map((key) => CHECKS.find(([check]) => check === key)?.[1]).join(' + ')} missing`,
      measured && (measured === 'yes' ? 'Measured' : 'Not measured'),
      search && `"${search}"`
    ].filter(Boolean)
    if (format === 'pdf') {
      const result = await downloadReportPdf('onlineListings', { rows: data.rows, filters, size: shippingSummary })
      if (!result.ok) setError(result.error)
    } else {
      exportListingsCsv(
        data.rows,
        `online-listings-${filters.join(' ').replace(/[^a-z0-9]+/gi, '-')}-${new Date().toISOString().slice(0, 10)}.csv`
      )
    }
    setExporting(false)
  }

  async function openCount(row, mode) {
    setNotice('')
    setCounting({ row, mode, qty: '', busy: true, err: '' })
    const result = await onlineListingsRequest(token, {}, 'count-check', { upc: row.upc })
    setCounting(
      (current) =>
        current && {
          ...current,
          busy: false,
          ...(result.ok ? { qoh: result.qoh, invoiceIn: result.invoiceIn, invoiceOut: result.invoiceOut } : { err: result.error })
        }
    )
  }

  const posTarget = (count) =>
    count.mode === 'confirm' ? count.qoh : roundQty(Number(count.qty) - count.invoiceIn + count.invoiceOut)

  async function saveCount(event) {
    event.preventDefault()
    const count = counting
    setCounting({ ...count, busy: true, err: '' })
    const result = await onlineListingsRequest(token, {}, count.mode, { upc: count.row.upc, qty: Number(count.qty), expected: count.qoh })
    if (!result.ok) {
      setCounting({ ...count, busy: false, err: result.error })
      if (/changed just now/.test(result.error)) openCount(count.row, count.mode)
      return
    }
    setCounting(null)
    setNotice(
      result.warning ||
        (result.sent
          ? `${count.row.description}: Markt POS quantity changed ${formatQuantity(result.from)} → ${formatQuantity(result.to)}.`
          : `${count.row.description}: count saved. Markt POS already had it right.`)
    )
    loadListing()
  }

  async function refreshFromWebsite() {
    setReading(true)
    let since = ''
    for (let readPage = 1; readPage <= 2000; readPage++) {
      setReadNote(`Reading the website… ${((readPage - 1) * 100).toLocaleString()} products checked`)
      const result = await readWebsitePictures(token, readPage, since)
      if (!result.ok) {
        setReadNote(`Stopped: ${result.error}`)
        break
      }
      since = result.since
      if (result.done) {
        setReadNote('Updated from the website.')
        break
      }
    }
    setReading(false)
    loadListing()
  }

  const totals = listing?.totals || {}
  const settings = listing?.settings
  const activeChecks = CHECKS.filter(([key]) => !settings || settings[CHECK_SETTING[key]])
  const pageCount = Math.max(1, Math.ceil((listing?.total || 0) / 50))
  const pickedUpcs = Object.keys(picked)

  async function openAssign() {
    const data = await fetchOnlineListingView(token, 'tasks?who=all')
    if (!data.ok) {
      setError(data.error)
      return
    }
    setAssigning({ kinds: ['photo'], employeeId: '', employees: data.employees || [] })
  }

  async function submitAssign(event) {
    event.preventDefault()
    const result = await onlineListingsRequest(token, {}, 'assign', { upcs: pickedUpcs, kinds: assigning.kinds, employeeId: assigning.employeeId })
    if (!result.ok) {
      setError(result.error)
      setAssigning(null)
      return
    }
    setNotice(`${result.added} job(s) assigned.`)
    setAssigning(null)
    setPicked({})
  }

  const rows = listing?.rows || []
  const pageAllPicked = rows.length > 0 && rows.every((row) => picked[row.upc])

  const togglePage = () =>
    setPicked((current) => {
      const next = { ...current }
      rows.forEach((row) => {
        if (pageAllPicked) delete next[row.upc]
        else next[row.upc] = true
      })
      return next
    })

  const togglePick = (upc) =>
    setPicked((current) => {
      const next = { ...current }
      if (next[upc]) delete next[upc]
      else next[upc] = true
      return next
    })

  function rowActions(row) {
    const items = []
    if (view !== 'off' && listing?.canCount) {
      items.push({ key: 'count', title: 'Count now', hint: 'Type what is in the store; updates Markt POS', icon: ICONS.count, run: () => openCount(row, 'count') })
      if (!Number(row.ok_count) && Number(row.pos_qoh) >= 0) {
        items.push({ key: 'confirm', title: 'Confirm count', hint: 'The quantity shown is right', icon: ICONS.check, run: () => openCount(row, 'confirm') })
      }
    }
    if (view !== 'off' && listing?.canMeasure) {
      items.push({ key: 'measure', title: 'Measure', hint: 'Weight and box size', icon: ICONS.measure, run: () => setMeasuring(row) })
    }
    if (listing?.canManage && view !== 'off') {
      items.push({ key: 'off', title: 'Don’t sell online', icon: ICONS.off, run: () => act('exclude', { upc: row.upc, excluded: true }) })
    }
    if (listing?.canManage && view === 'off' && Number(row.excluded_here)) {
      items.push({ key: 'on', title: 'Sell online', icon: ICONS.check, run: () => act('exclude', { upc: row.upc, excluded: false }) })
    }
    if (items.length) return <RowActionsMenu label={`Actions for ${row.description}`} items={items} />
    if (view === 'off') return <small>{Number(row.hide_from_ecommerce) ? 'Hidden in Markt POS' : 'Marked on Measurements'}</small>
    return null
  }

  const columns = [
    ...(listing?.canManage
      ? [
          {
            id: 'pick',
            width: 44,
            label: <input type="checkbox" aria-label="Select this page" checked={pageAllPicked} onChange={togglePage} />,
            render: (row) => (
              <input type="checkbox" aria-label={`Select ${row.description}`} checked={!!picked[row.upc]} onChange={() => togglePick(row.upc)} />
            )
          }
        ]
      : []),
    {
      id: 'item',
      label: 'Item',
      render: (row) => (
        <ItemCell thumbUrl={row.thumb_url} title={row.description || '—'}>
          {row.department_name ? `${row.department_name} · ` : ''}
          {row.upc}
          {row.permalink && (
            <>
              {' · '}
              <a href={row.permalink} target="_blank" rel="noreferrer">
                view on website
              </a>
            </>
          )}
        </ItemCell>
      )
    },
    { id: 'price', label: 'Price', align: 'right', width: 90, render: (row) => formatMoney(row.normal_price) },
    { id: 'qoh', label: 'On hand', align: 'right', width: 90, render: (row) => (row.pos_qoh === null ? '—' : formatQuantity(row.pos_qoh)) },
    ...activeChecks.map(([key, label, hint]) => ({
      id: key,
      label,
      width: key === 'measure' ? 190 : key === 'count' ? 150 : 120,
      render: (row) => (
        <>
          {Number(row[`ok_${key}`]) ? (
            <span className="pc-badge ok">✓</span>
          ) : (
            <span className="pc-badge warn" title={hint}>
              Missing
            </span>
          )}
          {key === 'count' && countSummary(row) && (
            <small>
              {countSummary(row)} · {dateUS(row.last_count.at)}
              {row.last_count.by ? ` · ${row.last_count.by}` : ''}
              {Number(row.ok_count) ? '' : ' (too old)'}
            </small>
          )}
          {key === 'measure' && shippingSummary(row) && <small>{shippingSummary(row)}</small>}
          {key === 'expiry' && row.next_expiry && <small>{dateUS(row.next_expiry)}</small>}
        </>
      )
    })),
    { id: 'do', label: '', width: 130, render: rowActions }
  ]

  const showProductsFor = (changes) => {
    setDepartment(changes.department ?? '')
    setInvoiceInput(changes.invoice ?? '')
    setView('work')
    setMissing('')
    setPage(1)
    setScreen('products')
  }

  return (
    <section className="inv-panel">
      <div className="inv-panel-head pc-head">
        <h3>Online Listings</h3>
        <div className="ol-head-actions">
          <button type="button" className="inv-btn" disabled={!!exporting || !listing?.total} onClick={() => exportList('pdf')}>
            {exporting === 'pdf' ? 'Making PDF…' : '⬇ Download PDF'}
          </button>
          <button type="button" className="inv-btn" disabled={!!exporting || !listing?.total} onClick={() => exportList('csv')}>
            {exporting === 'csv' ? 'Making file…' : '⬇ Download CSV'}
          </button>
          {listing?.canManage && (
            <>
              <button type="button" className="inv-btn" disabled={reading} onClick={refreshFromWebsite}>
                {reading ? 'Reading website…' : '↻ Refresh from website'}
              </button>
              <button type="button" className="inv-btn" onClick={() => setRules({ ...settings })}>
                ⚙ Rules
              </button>
            </>
          )}
        </div>
      </div>
      <p className="pc-intro">
        A product is ready to sell online when it passes every check. The website is never changed; Markt POS quantity changes only when you count.
      </p>
      <div className="ol-screens">
        {[...SCREENS, ...(listing?.canManage ? [['website', 'Website preview']] : [])].map(([key, label]) => (
          <button key={key} type="button" className={screen === key ? 'active' : ''} onClick={() => setScreen(key)}>
            {label}
          </button>
        ))}
      </div>

      {screen === 'progress' && (
        <ListingProgress
          session={session}
          onDepartment={(id) => showProductsFor({ department: String(id ?? ''), invoice: '' })}
          onInvoice={(number) => showProductsFor({ department: '', invoice: String(number || '') })}
        />
      )}
      {screen === 'tasks' && <AssignedJobs session={session} />}
      {screen === 'website' && <WebsitePreview session={session} />}

      {screen === 'products' && (
        <>
          {readNote && <div className="inv-alert">{readNote}</div>}
          {notice && <div className="inv-alert">{notice}</div>}
          {listing && !listing.websiteProducts && (
            <div className="inv-alert">The website has not been read yet — press “Refresh from website”.</div>
          )}
          <div className="ol-views">
            {VIEWS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={view === key ? 'active' : ''}
                onClick={() => {
                  setView(key)
                  setMissing('')
                  setPage(1)
                }}
              >
                <span>{label}</span>
                <b>{(totals[key] || 0).toLocaleString()}</b>
              </button>
            ))}
          </div>
          <div className="ol-filters">
          {view === 'work' && (
            <div className="ol-missing">
              <div className="ol-missing-head">
                <strong>What is missing?</strong>
                <small>
                  {missingKeys.length > 1
                    ? `${(listing?.total || 0).toLocaleString()} item(s) are missing all of the selected`
                    : 'Pick one, or several to see items missing all of them'}
                </small>
              </div>
              <div className="pc-chips">
              <button
                type="button"
                className={missing ? '' : 'active'}
                onClick={() => {
                  setMissing('')
                  setPage(1)
                }}
              >
                Anything
              </button>
              {activeChecks.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={missingKeys.includes(key) ? 'active' : ''}
                  aria-pressed={missingKeys.includes(key)}
                  onClick={() => {
                    setMissing((missingKeys.includes(key) ? missingKeys.filter((k) => k !== key) : [...missingKeys, key]).join(','))
                    setPage(1)
                  }}
                >
                  {label} <span>{(totals[key] || 0).toLocaleString()}</span>
                </button>
              ))}
              </div>
            </div>
          )}
          <div className="pc-toolbar ol-toolbar">
            <label className="drp-field">
              <span>Department</span>
              <select
                value={department}
                onChange={(event) => {
                  setDepartment(event.target.value)
                  setPage(1)
                }}
              >
                <option value="">All departments</option>
                {(listing?.departments || []).map((option) => (
                  <option key={option.id} value={String(option.id)}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="drp-field">
              <span>Measurements</span>
              <select
                value={measured}
                onChange={(event) => {
                  setMeasured(event.target.value)
                  setMissing('')
                  setPage(1)
                }}
              >
                <option value="">All items</option>
                <option value="yes">Measured</option>
                <option value="no">Not measured</option>
              </select>
            </label>
            {listing?.canSearchInvoice && (
              <label className="drp-field">
                <span>Invoice #</span>
                <input type="search" value={invoiceInput} onChange={(event) => setInvoiceInput(event.target.value)} placeholder="e.g. 695885" />
              </label>
            )}
            <label className="drp-field pc-search">
              <span>Item</span>
              <input type="search" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="Name or barcode" />
            </label>
          </div>
          </div>
          {error && <div className="inv-alert">{error}</div>}
          {pickedUpcs.length > 0 && (
            <div className="ol-pickbar">
              <b>{pickedUpcs.length} selected</b>
              <button type="button" className="inv-btn primary" onClick={openAssign}>
                Assign to staff…
              </button>
              <button type="button" className="inv-btn" onClick={() => setPicked({})}>
                Clear
              </button>
            </div>
          )}
          {listing ? (
            <DataTable columns={columns} rows={listing.rows || []} rowKey="id" minWidth={1000} emptyMessage="Nothing here." />
          ) : (
            <div className="pc-summary">Loading…</div>
          )}
          <div className="inv-actions" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 13, opacity: 0.7 }}>
              Page {page} of {pageCount.toLocaleString()} · {(listing?.total || 0).toLocaleString()} items
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="inv-btn" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>
                ‹ Prev
              </button>
              <button type="button" className="inv-btn" disabled={page >= pageCount} onClick={() => setPage((current) => current + 1)}>
                Next ›
              </button>
            </div>
          </div>
        </>
      )}

      {assigning &&
        createPortal(
          <div className="cm-modal-overlay" onClick={() => setAssigning(null)}>
            <form className="cm-modal-box pc-keep-modal" role="dialog" aria-label="Assign to staff" onClick={(event) => event.stopPropagation()} onSubmit={submitAssign}>
              <div className="cm-modal-header">
                <strong>Assign {pickedUpcs.length} item{pickedUpcs.length === 1 ? '' : 's'}</strong>
                <button type="button" className="cm-modal-close" aria-label="Close" onClick={() => setAssigning(null)}>×</button>
              </div>
              <div className="cm-modal-body ol-box-body">
              {JOB_KINDS.map(([kind, label]) => (
                <label key={kind} className="ol-rule">
                  <input
                    type="checkbox"
                    checked={assigning.kinds.includes(kind)}
                    onChange={(event) =>
                      setAssigning({
                        ...assigning,
                        kinds: event.target.checked ? [...assigning.kinds, kind] : assigning.kinds.filter((existing) => existing !== kind)
                      })
                    }
                  />{' '}
                  {label}
                </label>
              ))}
              <label className="drp-field">
                <span>Staff member</span>
                <select value={assigning.employeeId} onChange={(event) => setAssigning({ ...assigning, employeeId: event.target.value })}>
                  <option value="">Choose…</option>
                  {assigning.employees.map((employee) => (
                    <option key={employee.id} value={employee.id}>
                      {employee.name}
                    </option>
                  ))}
                </select>
              </label>
              </div>
              <div className="cm-modal-footer">
                <button type="button" className="settings-secondary-btn" onClick={() => setAssigning(null)}>
                  Cancel
                </button>
                <button type="submit" className="settings-primary-btn" disabled={!assigning.employeeId || !assigning.kinds.length}>
                  Assign
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}

      {rules &&
        createPortal(
          <div className="cm-modal-overlay" onClick={() => setRules(null)}>
            <form
              className="cm-modal-box pc-keep-modal"
              role="dialog"
              aria-label="Online listing rules"
              onClick={(event) => event.stopPropagation()}
              onSubmit={async (event) => {
                event.preventDefault()
                if (await act('settings', rules)) {
                  setRules(null)
                  setPage(1)
                }
              }}
            >
              <div className="cm-modal-header">
                <strong>What must a product have?</strong>
                <button type="button" className="cm-modal-close" aria-label="Close" onClick={() => setRules(null)}>×</button>
              </div>
              <div className="cm-modal-body ol-box-body">
              {RULES.map(([key, label]) => (
                <label key={key} className="ol-rule">
                  <input type="checkbox" checked={!!rules[key]} onChange={(event) => setRules({ ...rules, [key]: event.target.checked })} /> {label}
                </label>
              ))}
              <label className="drp-field">
                <span>A count is good for (days)</span>
                <input type="number" min="1" max="365" value={rules.countDays} onChange={(event) => setRules({ ...rules, countDays: event.target.value })} />
              </label>
              <label className="drp-field">
                <span>Stop selling online when this many are left</span>
                <input type="number" min="0" max="100" value={rules.minStock} onChange={(event) => setRules({ ...rules, minStock: event.target.value })} />
              </label>
              <label className="drp-field">
                <span>Expiry: flag this many days ahead</span>
                <input type="number" min="0" max="365" value={rules.expiryDays} onChange={(event) => setRules({ ...rules, expiryDays: event.target.value })} />
              </label>
              <label className="drp-field">
                <span>Pictures needed</span>
                <input type="number" min="1" max="10" value={rules.minPictures} onChange={(event) => setRules({ ...rules, minPictures: event.target.value })} />
              </label>
              </div>
              <div className="cm-modal-footer">
                <button type="button" className="settings-secondary-btn" onClick={() => setRules(null)}>
                  Cancel
                </button>
                <button type="submit" className="settings-primary-btn">
                  Save
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}

      {counting &&
        createPortal(
          <div className="cm-modal-overlay" onClick={() => !counting.busy && setCounting(null)}>
            <form className="cm-modal-box pc-keep-modal" role="dialog" aria-label="Count" onClick={(event) => event.stopPropagation()} onSubmit={saveCount}>
              <div className="cm-modal-header">
                <strong>{counting.mode === 'confirm' ? 'Confirm count' : 'Count now'}</strong>
                <button type="button" className="cm-modal-close" aria-label="Close" disabled={counting.busy} onClick={() => setCounting(null)}>×</button>
              </div>
              <div className="cm-modal-body ol-box-body">
              <p>{counting.row.description}</p>
              {counting.qoh === undefined ? (
                <p>{counting.err || 'Reading Markt POS…'}</p>
              ) : (
                <>
                  <p>
                    Markt POS shows <b>{formatQuantity(counting.qoh)}</b>.
                    {counting.invoiceIn > 0 && ` ${formatQuantity(counting.invoiceIn)} more arrived on an invoice and are not in the POS yet.`}
                    {counting.invoiceOut > 0 && ` ${formatQuantity(counting.invoiceOut)} were entered in the POS but have not arrived.`}
                  </p>
                  {counting.mode === 'count' ? (
                    <label className="drp-field">
                      <span>How many are in the store? (all places)</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        autoFocus
                        value={counting.qty}
                        onChange={(event) => setCounting({ ...counting, qty: event.target.value })}
                      />
                    </label>
                  ) : (
                    <p>Confirm only if you checked the shelf. Nothing changes in Markt POS.</p>
                  )}
                  {counting.mode === 'count' && counting.qty !== '' && (
                    <p>
                      <b>
                        {Math.abs(posTarget(counting) - counting.qoh) < 0.0005
                          ? 'Markt POS already has it right.'
                          : `Markt POS will change ${formatQuantity(counting.qoh)} → ${formatQuantity(posTarget(counting))}.`}
                      </b>
                    </p>
                  )}
                  {counting.err && <div className="inv-alert">{counting.err}</div>}
                </>
              )}
              </div>
              <div className="cm-modal-footer">
                <button type="button" className="settings-secondary-btn" disabled={counting.busy} onClick={() => setCounting(null)}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="settings-primary-btn"
                  disabled={counting.busy || counting.qoh === undefined || (counting.mode === 'count' && counting.qty === '')}
                >
                  {counting.busy
                    ? 'Working…'
                    : counting.mode === 'confirm'
                      ? 'Confirm'
                      : Math.abs(posTarget(counting) - counting.qoh) < 0.0005
                        ? 'Save count'
                        : 'Save and update POS'}
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}

      {measuring &&
        createPortal(
          <div className="cm-modal-overlay" onClick={() => setMeasuring(null)}>
            <div className="cm-modal-box ol-measure" role="dialog" aria-label="Measure" onClick={(event) => event.stopPropagation()}>
              <div className="cm-modal-header">
                <strong>{measuring.description}</strong>
                <button type="button" className="cm-modal-close" aria-label="Close" onClick={() => setMeasuring(null)}>×</button>
              </div>
              <div className="cm-modal-body ol-box-body">
              <MeasureForm
                token={token}
                productId={measuring.id}
                have={measuring}
                skipReasons={MEASURE_SKIP_REASONS}
                onSaved={() => {
                  setMeasuring(null)
                  loadListing()
                }}
                onSkipped={() => {
                  setMeasuring(null)
                  loadListing()
                }}
                onCancel={() => setMeasuring(null)}
              />
              </div>
            </div>
          </div>,
          document.body
        )}
    </section>
  )
}
