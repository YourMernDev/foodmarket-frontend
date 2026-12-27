import { useCallback, useEffect, useState } from 'react'
import { checklistRequest } from '../api.js'
import { FloorTimeReport, FloorWorkCard } from './FloorWork.jsx'

const LINE_KINDS = [
  ['once', 'To do once', 'Tick it one time'],
  ['repeat', 'Keep doing', 'Tap each time you do it'],
  ['always', 'Always', 'How we work, nothing to tick']
]

const VIEWS = [
  ['mine', 'Today'],
  ['team', 'Who did what'],
  ['time', 'Time'],
  ['edit', 'Edit lines']
]

const groupBySection = (items) =>
  items.reduce((sections, item) => sections.set(item.section, [...(sections.get(item.section) || []), item]), new Map())

const formatClock = (value) => new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

const cardStyle = { padding: '14px 18px', marginBottom: 12 }
const lineStyle = { display: 'flex', gap: 10, alignItems: 'center', padding: '10px 0', borderTop: '1px solid var(--border)' }
const mutedStyle = { fontSize: 13, color: 'var(--text3)' }
const smallMutedStyle = { display: 'block', fontSize: 12, color: 'var(--text3)' }

function KindSelect({ value, onChange }) {
  return (
    <select className="form-input" aria-label="Kind" value={value} onChange={(event) => onChange(event.target.value)}>
      {LINE_KINDS.map(([kind, label]) => (
        <option key={kind} value={kind}>
          {label}
        </option>
      ))}
    </select>
  )
}

export default function DailyChecklist({ session, toast, departments = [], startDept }) {
  const [dept, setDept] = useState(startDept)
  const [view, setView] = useState('mine')
  const [checklist, setChecklist] = useState(null)
  const [teamDay, setTeamDay] = useState(null)
  const [reviewDate, setReviewDate] = useState('')
  const [drafts, setDrafts] = useState({})
  const [draftKinds, setDraftKinds] = useState({})
  const [newSection, setNewSection] = useState('')
  const [error, setError] = useState('')

  const request = useCallback((method, path, body) => checklistRequest(session.token, method, path, body), [session.token])

  const loadChecklist = useCallback(async () => {
    try {
      setChecklist(await request('GET', `?dept=${dept}`))
      setError('')
    } catch (err) {
      setError(err.message)
    }
  }, [request, dept])

  useEffect(() => {
    setChecklist(null)
    loadChecklist()
  }, [loadChecklist])

  const loadTeamDay = useCallback(
    () =>
      request('GET', `/team?dept=${dept}&date=${reviewDate}`)
        .then(setTeamDay)
        .catch((err) => setError(err.message)),
    [request, dept, reviewDate]
  )

  useEffect(() => {
    if (view !== 'team') return
    setTeamDay(null)
    loadTeamDay()
  }, [view, loadTeamDay])

  async function tick(item, done) {
    try {
      await request('POST', '/tick', { itemId: item.id, done })
    } catch (err) {
      toast?.error(err.message)
    }
    await loadChecklist()
  }

  async function review(person, standard, ok) {
    try {
      await request('POST', '/review', {
        itemId: standard.itemId,
        employeeId: person.id,
        day: teamDay.date,
        ok: standard.ok === ok ? null : ok
      })
    } catch (err) {
      toast?.error(err.message)
    }
    await loadTeamDay()
  }

  async function saveLine(method, path, body) {
    try {
      await request(method, path, body)
      await loadChecklist()
      return true
    } catch (err) {
      toast?.error(err.message)
      return false
    }
  }

  async function addLine(section, draftKey) {
    const text = (drafts[draftKey] || '').trim()
    if (!text || !section) return
    const saved = await saveLine('POST', '/items', { dept, section, text, kind: draftKinds[draftKey] || 'once' })
    if (!saved) return
    setDrafts((current) => ({ ...current, [draftKey]: '' }))
    if (draftKey === 'new') setNewSection('')
  }

  const deptPicker = departments.length > 1 && (
    <label style={{ display: 'block', marginBottom: 12, fontSize: 13 }}>
      Department{' '}
      <select
        className="form-input"
        value={dept}
        onChange={(event) => {
          setDept(event.target.value)
          setView('mine')
        }}
      >
        {departments.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </label>
  )

  if (!checklist) {
    return (
      <div>
        {deptPicker}
        <div className="cm-empty">{error || 'Loading…'}</div>
      </div>
    )
  }

  const onceItems = checklist.items.filter((item) => item.kind === 'once')
  const onceDone = onceItems.filter((item) => item.done).length

  const addLineForm = (section, draftKey) => (
    <form
      style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 8 }}
      onSubmit={(event) => {
        event.preventDefault()
        addLine(section, draftKey)
      }}
    >
      <input
        className="form-input"
        style={{ flex: 1, minWidth: 180 }}
        maxLength={300}
        placeholder="Add a line"
        value={drafts[draftKey] || ''}
        onChange={(event) => setDrafts((current) => ({ ...current, [draftKey]: event.target.value }))}
      />
      <KindSelect value={draftKinds[draftKey] || 'once'} onChange={(kind) => setDraftKinds((current) => ({ ...current, [draftKey]: kind }))} />
      <button type="submit" className="settings-secondary-btn">
        Add
      </button>
    </form>
  )

  const renderLine = (kind, item) => {
    if (kind === 'once') {
      return (
        <label key={item.id} style={{ ...lineStyle, cursor: checklist.canTick ? 'pointer' : 'default' }}>
          <input
            type="checkbox"
            style={{ width: 20, height: 20, flex: 'none' }}
            checked={item.done}
            disabled={!checklist.canTick}
            onChange={(event) => tick(item, event.target.checked)}
          />
          <span style={{ color: item.done ? 'var(--text3)' : 'inherit' }}>{item.text}</span>
        </label>
      )
    }
    if (kind === 'repeat') {
      return (
        <div key={item.id} style={lineStyle}>
          <span style={{ flex: 1 }}>
            {item.text}
            <span style={smallMutedStyle}>
              {item.times
                ? `Done ${item.times} ${item.times === 1 ? 'time' : 'times'}${item.lastAt ? `, last ${formatClock(item.lastAt)}` : ''}`
                : 'Not yet today'}
            </span>
          </span>
          {item.times > 0 && (
            <button type="button" className="task-btn task-btn-reopen" disabled={!checklist.canTick} onClick={() => tick(item, false)}>
              Undo
            </button>
          )}
          <button type="button" className="task-btn task-btn-complete" disabled={!checklist.canTick} onClick={() => tick(item, true)}>
            Done now
          </button>
        </div>
      )
    }
    return (
      <div key={item.id} style={lineStyle}>
        <span>{item.text}</span>
      </div>
    )
  }

  return (
    <div style={{ maxWidth: 760 }}>
      {deptPicker}
      {(checklist.canManage || checklist.canReport) && (
        <div className="tc-tabs" style={{ marginBottom: 12 }}>
          {VIEWS.filter(([key]) => key === 'mine' || (key === 'time' ? checklist.canReport : checklist.canManage)).map(([key, label]) => (
            <button key={key} type="button" className={`tc-tab${view === key ? ' active' : ''}`} onClick={() => setView(key)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {error && <div className="cm-empty">{error}</div>}

      {view === 'time' && checklist.canReport && <FloorTimeReport session={session} dept={dept} departments={departments} />}

      {view === 'mine' && (
        <>
          <FloorWorkCard session={session} toast={toast} dept={dept} deptName={departments.find((option) => option.id === dept)?.name} />
          {checklist.items.length > 0 && (
            <div className="timeclock-card" style={cardStyle}>
              <strong>
                To do once: {onceDone} of {onceItems.length} done
              </strong>
              <div style={mutedStyle}>It starts blank again every day.</div>
              {!checklist.canTick && (
                <div style={{ fontSize: 13, color: 'var(--danger)' }}>Sign in with your own account to tick items.</div>
              )}
            </div>
          )}
          {LINE_KINDS.map(([kind, label, hint]) => {
            const items = checklist.items.filter((item) => item.kind === kind)
            if (!items.length) return null
            return (
              <div key={kind} className="timeclock-card" style={cardStyle}>
                <strong>{label}</strong> <span style={mutedStyle}>· {hint}</span>
                {[...groupBySection(items)].map(([section, sectionItems]) => (
                  <div key={section} style={{ marginTop: 10 }}>
                    <div className="sec-label">{section}</div>
                    {sectionItems.map((item) => renderLine(kind, item))}
                  </div>
                ))}
              </div>
            )
          })}
          {!checklist.items.length && (
            <div className="cm-empty">
              {checklist.canManage ? 'No lines yet. Add them under Edit lines.' : 'No lines for your department yet.'}
            </div>
          )}
        </>
      )}

      {view === 'team' && checklist.canManage && (
        <>
          <div className="timeclock-card" style={cardStyle}>
            <label>
              Day{' '}
              <input
                type="date"
                className="form-input"
                value={reviewDate || checklist.day}
                max={checklist.day}
                onChange={(event) => setReviewDate(event.target.value)}
              />
            </label>
            <div style={{ ...mutedStyle, marginTop: 6 }}>
              Everyone in the department. Mark the "Always" lines when you have seen how they did.
            </div>
          </div>
          {teamDay ? (
            teamDay.people.length ? (
              teamDay.people.map((person) => (
                <details key={person.id} className="timeclock-card" style={cardStyle}>
                  <summary style={{ cursor: 'pointer' }}>
                    <strong>{person.name}</strong>: {person.done.length} done, {person.missed.length} not done
                  </summary>
                  {person.done.map((line, index) => (
                    <div key={index} style={lineStyle}>
                      <span>✓</span>
                      <span style={{ flex: 1 }}>
                        {line.text}
                        {line.times > 1 ? ` (${line.times} times)` : ''}
                      </span>
                      <span style={{ fontSize: 12, color: 'var(--text3)' }}>{line.at ? formatClock(line.at) : ''}</span>
                    </div>
                  ))}
                  {person.missed.map((text, index) => (
                    <div key={index} style={{ ...lineStyle, color: 'var(--danger)' }}>
                      <span>✕</span>
                      <span>{text}</span>
                    </div>
                  ))}
                  {person.standards.length > 0 && (
                    <div className="sec-label" style={{ marginTop: 12 }}>
                      Always
                    </div>
                  )}
                  {person.standards.map((standard) => (
                    <div key={standard.itemId} style={{ ...lineStyle, flexWrap: 'wrap' }}>
                      <span style={{ flex: 1, minWidth: 180 }}>
                        {standard.text}
                        {standard.by && <span style={smallMutedStyle}>Marked by {standard.by}</span>}
                      </span>
                      <button
                        type="button"
                        className={`task-btn ${standard.ok === true ? 'task-btn-complete' : 'task-btn-reopen'}`}
                        aria-pressed={standard.ok === true}
                        onClick={() => review(person, standard, true)}
                      >
                        Good
                      </button>
                      <button
                        type="button"
                        className={`task-btn ${standard.ok === false ? 'task-btn-delete' : 'task-btn-reopen'}`}
                        aria-pressed={standard.ok === false}
                        style={standard.ok === false ? { fontWeight: 800, borderWidth: 2 } : undefined}
                        onClick={() => review(person, standard, false)}
                      >
                        Needs work
                      </button>
                    </div>
                  ))}
                </details>
              ))
            ) : (
              <div className="cm-empty">Nobody in this department yet.</div>
            )
          ) : (
            <div className="cm-empty">Loading…</div>
          )}
        </>
      )}

      {view === 'edit' && checklist.canManage && (
        <>
          {[...groupBySection(checklist.items)].map(([section, items]) => (
            <div key={section} className="timeclock-card" style={cardStyle}>
              <div className="sec-label">{section}</div>
              {items.map((item) => (
                <div key={item.id} style={lineStyle}>
                  <textarea
                    key={item.text}
                    rows={2}
                    className="form-input"
                    style={{ flex: 1, minWidth: 0, resize: 'vertical', font: 'inherit' }}
                    maxLength={300}
                    defaultValue={item.text}
                    aria-label="Checklist line"
                    onBlur={(event) => {
                      const text = event.target.value.trim()
                      if (!text) {
                        event.target.value = item.text
                        return
                      }
                      if (text !== item.text) saveLine('PATCH', `/items/${item.id}`, { text })
                    }}
                  />
                  <KindSelect value={item.kind} onChange={(kind) => saveLine('PATCH', `/items/${item.id}`, { kind })} />
                  <button
                    type="button"
                    className="settings-danger-btn"
                    aria-label="Remove line"
                    onClick={() => {
                      if (window.confirm(`Remove "${item.text}"?`)) saveLine('DELETE', `/items/${item.id}`)
                    }}
                  >
                    ✕
                  </button>
                </div>
              ))}
              {addLineForm(section, section)}
            </div>
          ))}
          <div className="timeclock-card" style={cardStyle}>
            <div className="sec-label">New section</div>
            <input
              className="form-input"
              style={{ width: '100%', boxSizing: 'border-box' }}
              maxLength={80}
              placeholder="Section name, e.g. Closing the store"
              value={newSection}
              onChange={(event) => setNewSection(event.target.value)}
            />
            {addLineForm(newSection.trim(), 'new')}
          </div>
        </>
      )}
    </div>
  )
}
