import { useRef, useState } from 'react'
import { prepareDocumentFile, formatFileSize } from '../documentUpload.js'

// Draws one employee form from the server's definition (staff-api/employee-forms.php).
// The server re-checks everything; the checks here are only for quick feedback.

export function fieldShows(showIf, data) {
  if (!showIf) return true
  const rules = Array.isArray(showIf) ? showIf : [showIf]
  return rules.every(r => {
    const v = data?.[r.key]
    if (Object.prototype.hasOwnProperty.call(r, 'equals')) {
      if (typeof r.equals === 'boolean') { if (!!v !== r.equals) return false }
      else if (String(v ?? '') !== String(r.equals)) return false
    }
    if (r.in && !r.in.includes(String(v ?? ''))) return false
    return true
  })
}

const STATES = ['AL','AK','AZ','AR','CA','CO','CT','DE','DC','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','PR','GU','VI','AS','MP']

function formatSsn(v) {
  const d = String(v || '').replace(/\D/g, '').slice(0, 9)
  if (d.length <= 3) return d
  if (d.length <= 5) return `${d.slice(0, 3)}-${d.slice(3)}`
  return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`
}
function formatPhone(v) {
  let d = String(v || '').replace(/\D/g, '')
  if (d.length === 11 && d[0] === '1') d = d.slice(1)
  d = d.slice(0, 10)
  if (d.length <= 3) return d
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`
}

function Input({ field, value, onChange, invalid, id }) {
  const common = { id, 'aria-invalid': invalid || undefined, className: 'ef-input' }
  switch (field.type) {
    case 'textarea':
      return <textarea {...common} rows={3} maxLength={field.max || 1000} value={value ?? ''} onChange={e => onChange(e.target.value)} />
    case 'ssn':
      return <input {...common} inputMode="numeric" autoComplete="off" placeholder="123-45-6789" value={formatSsn(value)} onChange={e => onChange(formatSsn(e.target.value))} />
    case 'phone':
      return <input {...common} type="tel" inputMode="tel" autoComplete="tel" placeholder="(407) 555-0123" value={formatPhone(value)} onChange={e => onChange(formatPhone(e.target.value))} />
    case 'email':
      return <input {...common} type="email" autoComplete="email" value={value ?? ''} onChange={e => onChange(e.target.value)} />
    case 'zip':
      return <input {...common} inputMode="numeric" autoComplete="postal-code" maxLength={10} value={value ?? ''} onChange={e => onChange(e.target.value.replace(/[^\d-]/g, ''))} />
    case 'date':
      return <input {...common} type="date" value={value ?? ''} onChange={e => onChange(e.target.value)} />
    case 'number':
      return <input {...common} inputMode="numeric" value={value ?? ''} onChange={e => onChange(e.target.value.replace(/\D/g, '').slice(0, 3))} />
    case 'money':
      return (
        <span className="ef-money"><span>$</span>
          <input {...common} inputMode="decimal" placeholder="0.00" value={value ?? ''} onChange={e => onChange(e.target.value.replace(/[^\d.,]/g, ''))} />
        </span>
      )
    case 'routing':
      return <input {...common} inputMode="numeric" autoComplete="off" maxLength={9} value={value ?? ''} onChange={e => onChange(e.target.value.replace(/\D/g, '').slice(0, 9))} />
    case 'account':
      return <input {...common} inputMode="numeric" autoComplete="off" maxLength={17} value={value ?? ''} onChange={e => onChange(e.target.value.replace(/[^0-9A-Za-z]/g, '').slice(0, 17))} />
    case 'state':
      return (
        <select {...common} value={value ?? ''} onChange={e => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {STATES.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
      )
    case 'select':
      return (
        <select {...common} value={value ?? ''} onChange={e => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {field.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      )
    default:
      return <input {...common} type="text" maxLength={field.max || 200} autoComplete="off" value={value ?? ''} onChange={e => onChange(e.target.value)} />
  }
}

function FileField({ field, files, onUpload, onRemove, previews, invalid }) {
  const ref = useRef(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const current = files?.[0]
  async function pick(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setErr('')
    const prepared = await prepareDocumentFile(file, { maxMb: 10 })
    if (!prepared.ok) { setErr(prepared.error); return }
    setBusy(true)
    const res = await onUpload(field.key, prepared.file)
    setBusy(false)
    if (!res.ok) setErr(res.error || 'Upload failed')
  }
  const preview = current && previews[current.id]
  return (
    <div className={`ef-file${invalid ? ' ef-file-invalid' : ''}`}>
      {current ? (
        <div className="ef-file-current">
          {preview && current.mime.startsWith('image/') ? <img src={preview} alt="" /> : <span className="ef-file-icon">{current.mime === 'application/pdf' ? 'PDF' : '✓'}</span>}
          <span className="ef-file-name">
            <strong>Added ✓</strong>
            <small>{current.name} · {formatFileSize(current.size)}</small>
          </span>
          <button type="button" className="ef-link-btn" onClick={() => ref.current?.click()} disabled={busy}>Replace</button>
          <button type="button" className="ef-link-btn" onClick={() => onRemove(current.id, field.key)} disabled={busy}>Remove</button>
        </div>
      ) : (
        <button type="button" className="ef-file-btn" onClick={() => ref.current?.click()} disabled={busy}>
          {busy ? 'Uploading…' : '📷  Take a photo or choose a file'}
        </button>
      )}
      <input ref={ref} type="file" accept="image/*,application/pdf" hidden onChange={pick} />
      {err && <div className="ef-field-error">{err}</div>}
    </div>
  )
}

function Field({ field, data, setValue, errors, files, onUpload, onRemove, previews, prefix = '' }) {
  const id = `ef-${prefix}${field.key}`
  const value = data[field.key]
  const error = errors?.[field.key]
  const label = <>{field.label}{field.required && <span className="ef-req" aria-hidden="true"> *</span>}</>

  if (field.type === 'info') return <p className="ef-info">{field.label}</p>

  if (field.type === 'checkbox') {
    return (
      <div className={`ef-field ef-field-check${error ? ' has-error' : ''}`} data-field={field.key}>
        <label className="ef-check">
          <input type="checkbox" checked={!!value} onChange={e => setValue(field.key, e.target.checked)} />
          <span>{label}</span>
        </label>
        {field.hint && <small className="ef-hint">{field.hint}</small>}
        {error && <div className="ef-field-error">{error}</div>}
      </div>
    )
  }

  if (field.type === 'radio' || field.type === 'checkboxes') {
    const multi = field.type === 'checkboxes'
    const list = multi ? (Array.isArray(value) ? value : []) : null
    return (
      <fieldset className={`ef-field${error ? ' has-error' : ''}`} data-field={field.key}>
        <legend>{label}</legend>
        {field.hint && <small className="ef-hint">{field.hint}</small>}
        <div className={`ef-options${multi && field.options.length > 4 ? ' ef-options-grid' : ''}`}>
          {field.options.map(o => (
            <label key={o.value} className={`ef-option${(multi ? list.includes(o.value) : value === o.value) ? ' on' : ''}`}>
              <input
                type={multi ? 'checkbox' : 'radio'}
                name={id}
                checked={multi ? list.includes(o.value) : value === o.value}
                onChange={() => setValue(field.key, multi ? (list.includes(o.value) ? list.filter(x => x !== o.value) : [...list, o.value]) : o.value)}
              />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
        {error && <div className="ef-field-error">{error}</div>}
      </fieldset>
    )
  }

  if (field.type === 'file') {
    return (
      <div className={`ef-field${error ? ' has-error' : ''}`} data-field={field.key}>
        <span className="ef-label">{label}</span>
        {field.hint && <small className="ef-hint">{field.hint}</small>}
        <FileField field={field} files={files?.[field.key]} onUpload={onUpload} onRemove={onRemove} previews={previews} invalid={!!error} />
        {error && <div className="ef-field-error">{error}</div>}
      </div>
    )
  }

  if (field.type === 'repeat') {
    const rows = Array.isArray(value) ? value : []
    const max = field.maxItems || 5
    const setRow = (i, key, v) => setValue(field.key, rows.map((r, j) => j === i ? { ...r, [key]: v } : r))
    return (
      <div className={`ef-field ef-repeat${error ? ' has-error' : ''}`} data-field={field.key}>
        {rows.map((row, i) => (
          <div key={i} className="ef-repeat-row">
            <div className="ef-repeat-head">
              <strong>{field.label} {i + 1}</strong>
              <button type="button" className="ef-link-btn" onClick={() => setValue(field.key, rows.filter((_, j) => j !== i))}>Remove</button>
            </div>
            {field.fields.map(sub => (
              <Field key={sub.key} field={sub} data={row} setValue={(k, v) => setRow(i, k, v)} errors={null} prefix={`${field.key}-${i}-`} />
            ))}
          </div>
        ))}
        {rows.length < max && (
          <button type="button" className="ef-add-btn" onClick={() => setValue(field.key, [...rows, {}])}>+ Add {field.label.toLowerCase()}</button>
        )}
        {error && <div className="ef-field-error">{error}</div>}
      </div>
    )
  }

  return (
    <div className={`ef-field${error ? ' has-error' : ''}`} data-field={field.key}>
      <label className="ef-label" htmlFor={id}>{label}</label>
      <Input field={field} value={value} onChange={v => setValue(field.key, v)} invalid={!!error} id={id} />
      {field.hint && <small className="ef-hint">{field.hint}</small>}
      {error && <div className="ef-field-error">{error}</div>}
    </div>
  )
}

export default function EmployeeFormFields({ schema, data, setValue, errors, files, onUpload, onRemove, previews }) {
  const w4 = schema.w4
  return (
    <>
      {schema.intro && <p className="ef-intro">{schema.intro}</p>}
      {schema.sections.map((sec, si) => fieldShows(sec.showIf, data) && (
        <section key={si} className="ef-section">
          <h2>{sec.title}</h2>
          {sec.note && <p className="ef-section-note">{sec.note}</p>}
          {sec.fields.map(f => fieldShows(f.showIf, data) && (
            <Field key={f.key} field={f} data={data} setValue={setValue} errors={errors} files={files} onUpload={onUpload} onRemove={onRemove} previews={previews} />
          ))}
          {w4 && sec.fields.some(f => f.key === 'children_under_17') && (
            <div className="ef-total">
              Step 3 total: <strong>${((Number(data.children_under_17) || 0) * w4.childCredit + (Number(data.other_dependents) || 0) * w4.otherDependent).toLocaleString()}</strong>
            </div>
          )}
        </section>
      ))}
    </>
  )
}
