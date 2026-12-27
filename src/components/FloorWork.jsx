import { useCallback, useEffect, useState } from 'react'
import { floorWorkRequest } from '../api.js'

const formatClock = (value) => new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

const formatMinutes = (seconds) => {
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

const ENDED_HOW = {
  'clock out': 'ended at clock-out',
  'no done': 'Done was not pressed',
  task: 'ended when a task was started'
}

const ENTRY_KIND_LABELS = { area: 'Work button', task: 'Task', count: 'Counting' }

const cardStyle = { padding: '14px 18px', marginBottom: 12 }
const rowStyle = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 8,
  alignItems: 'center',
  padding: '8px 0',
  borderTop: '1px solid var(--border)'
}
const mutedStyle = { fontSize: 13, color: 'var(--text3)' }
const bigButtonStyle = { minHeight: 48, fontSize: 15, flex: '1 1 130px' }
const dangerNoteStyle = { display: 'block', fontSize: 13, color: 'var(--danger)' }

export function FloorWorkCard({ session, toast, dept, deptName }) {
  const [board, setBoard] = useState(null)
  const [busy, setBusy] = useState(false)
  const [newAreaName, setNewAreaName] = useState('')
  const [newAreaSteps, setNewAreaSteps] = useState('')
  const [, setTick] = useState(0)

  const request = useCallback((method, path, body) => floorWorkRequest(session.token, method, path, body), [session.token])
  const loadBoard = useCallback(
    () =>
      request('GET', `?dept=${dept}`)
        .then(setBoard)
        .catch((err) => toast?.error(err.message)),
    [request, dept]
  )

  useEffect(() => {
    loadBoard()
  }, [loadBoard])

  useEffect(() => {
    const timer = setInterval(() => setTick((count) => count + 1), 30000)
    window.addEventListener('focus', loadBoard)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', loadBoard)
    }
  }, [loadBoard])

  async function act(method, path, body) {
    setBusy(true)
    try {
      await request(method, path, body)
    } catch (err) {
      toast?.error(err.message)
    }
    await loadBoard()
    setBusy(false)
  }

  if (!board || (!board.canUse && !board.canManage)) return null

  const running = board.today.find((entry) => entry.kind === 'area' && entry.running)
  const earlier = board.today.filter((entry) => entry !== running)
  const tapSummary = (entry) =>
    Object.entries(entry.taps)
      .map(([step, tap]) => `${step} ×${tap.n}`)
      .join(', ')

  return (
    <div className="timeclock-card" style={cardStyle}>
      <strong>{deptName ? `${deptName} work` : 'Work'}</strong>{' '}
      <span style={mutedStyle}>· press Start when you begin and Done when you finish</span>
      {board.canUse &&
        (running ? (
          <>
            <div style={{ ...rowStyle, borderTop: 0 }}>
              <strong style={{ fontSize: 18 }}>{running.label}</strong>
              {board.seeTimes ? (
                <span style={mutedStyle}>
                  started {formatClock(running.from)} · {formatMinutes((Date.now() - new Date(running.from)) / 1000)}
                </span>
              ) : (
                <span style={mutedStyle}>in progress</span>
              )}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {running.steps.map((step) => (
                <button
                  key={step}
                  type="button"
                  className="task-btn task-btn-reopen"
                  style={bigButtonStyle}
                  disabled={busy}
                  onClick={() => act('POST', '/tap', { action: step })}
                >
                  {step}
                  {running.taps[step] && (
                    <span style={{ display: 'block', ...mutedStyle }}>
                      {running.taps[step].n}
                      {running.taps[step].lastAt ? ` · last ${formatClock(running.taps[step].lastAt)}` : ' done'}
                    </span>
                  )}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="task-btn task-btn-complete"
              style={{ ...bigButtonStyle, width: '100%', marginTop: 8 }}
              disabled={busy}
              onClick={() => act('POST', '/done')}
            >
              Done with {running.label}
            </button>
            <div style={{ ...mutedStyle, marginTop: 6 }}>Damaged items go in Wastage.</div>
          </>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            {board.areas.map((area) => (
              <button
                key={area.id}
                type="button"
                className="task-btn task-btn-complete"
                style={bigButtonStyle}
                disabled={busy}
                onClick={() => act('POST', '/start', { areaId: area.id })}
              >
                Start {area.name}
              </button>
            ))}
            {!board.areas.length && (
              <span style={mutedStyle}>
                No work set up for this department yet.{board.canManage ? ' Add it below.' : ''}
              </span>
            )}
          </div>
        ))}
      {earlier.length > 0 && (
        <div className="sec-label" style={{ marginTop: 12 }}>
          Today
        </div>
      )}
      {earlier.map((entry) => {
        const note = [tapSummary(entry), ENDED_HOW[entry.how]].filter(Boolean).join(' · ')
        return (
          <div key={entry.id} style={rowStyle}>
            <span style={{ flex: 1, minWidth: 160 }}>
              {entry.label}
              {note && <span style={{ display: 'block', ...mutedStyle }}>{note}</span>}
            </span>
            {board.seeTimes && (
              <span style={mutedStyle}>
                {formatClock(entry.from)} to {entry.to ? formatClock(entry.to) : 'now'} ·{' '}
                {formatMinutes(((entry.to ? new Date(entry.to) : Date.now()) - new Date(entry.from)) / 1000)}
              </span>
            )}
          </div>
        )
      })}
      {board.canManage && (
        <details style={{ marginTop: 12 }}>
          <summary style={{ cursor: 'pointer', ...mutedStyle }}>Set up this department's work</summary>
          {board.areas.map((area) => (
            <div key={area.id} style={rowStyle}>
              <span style={{ flex: 1 }}>
                {area.name}
                {area.steps.length > 0 && <span style={{ display: 'block', ...mutedStyle }}>Steps: {area.steps.join(', ')}</span>}
              </span>
              <button
                type="button"
                className="settings-danger-btn"
                aria-label={`Remove ${area.name}`}
                onClick={() => {
                  if (window.confirm(`Remove "${area.name}"? Past time stays in the report.`)) act('DELETE', `/areas/${area.id}`)
                }}
              >
                ✕
              </button>
            </div>
          ))}
          <form
            style={rowStyle}
            onSubmit={(event) => {
              event.preventDefault()
              if (!newAreaName.trim()) return
              act('POST', '/areas', { dept: board.dept, name: newAreaName, steps: newAreaSteps })
              setNewAreaName('')
              setNewAreaSteps('')
            }}
          >
            <input
              className="form-input"
              style={{ flex: 1, minWidth: 160 }}
              maxLength={80}
              placeholder="New work, e.g. Spices aisle"
              value={newAreaName}
              onChange={(event) => setNewAreaName(event.target.value)}
            />
            <input
              className="form-input"
              style={{ flex: 2, minWidth: 200 }}
              maxLength={400}
              placeholder="Steps, separated by commas"
              value={newAreaSteps}
              onChange={(event) => setNewAreaSteps(event.target.value)}
            />
            <button type="submit" className="settings-secondary-btn">
              Add
            </button>
          </form>
        </details>
      )}
    </div>
  )
}

export function FloorTimeReport({ session, dept, departments = [] }) {
  const [day, setDay] = useState('')
  const [allDepartments, setAllDepartments] = useState(false)
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    setReport(null)
    setError('')
    floorWorkRequest(session.token, 'GET', `/report?dept=${allDepartments ? '' : dept}&date=${day}`)
      .then((data) => active && setReport(data))
      .catch((err) => active && setError(err.message))
    return () => {
      active = false
    }
  }, [session.token, dept, day, allDepartments])

  return (
    <>
      <div className="timeclock-card" style={cardStyle}>
        <label>
          Day{' '}
          <input
            type="date"
            className="form-input"
            value={day || report?.today || ''}
            max={report?.today}
            onChange={(event) => setDay(event.target.value)}
          />
        </label>
        {departments.length > 1 && (
          <label style={{ marginLeft: 12 }}>
            <input type="checkbox" checked={allDepartments} onChange={(event) => setAllDepartments(event.target.checked)} /> All
            departments
          </label>
        )}
        <div style={{ ...mutedStyle, marginTop: 6 }}>
          Clocked time comes from the time clock. "Not recorded" is clocked time with nothing started; it can be helping a customer, so
          ask before judging.
        </div>
      </div>
      {error && <div className="cm-empty">{error}</div>}
      {report ? (
        report.people.length ? (
          report.people.map((person) => (
            <details key={person.id} className="timeclock-card" style={cardStyle}>
              <summary style={{ cursor: 'pointer' }}>
                <strong>{person.name}</strong>
                <span style={{ display: 'block', fontSize: 14 }}>
                  Clocked {formatMinutes(person.clocked)} · On work {formatMinutes(person.onWork)}
                  {person.clocked > 0 && ` (${Math.round((person.onWork / person.clocked) * 100)}%)`} · Not recorded{' '}
                  {formatMinutes(person.notRecorded)}
                </span>
                {person.offClock >= 60 && <span style={dangerNoteStyle}>{formatMinutes(person.offClock)} of work while not clocked in</span>}
                {person.notClockedOut && <span style={dangerNoteStyle}>Did not clock out, so clocked time is not shown</span>}
              </summary>
              {!person.items.length && (
                <div style={rowStyle}>
                  <span style={mutedStyle}>Nothing recorded.</span>
                </div>
              )}
              {person.items.map((item, index) => (
                <div key={index} style={rowStyle}>
                  <span style={{ flex: 1, minWidth: 160 }}>
                    {item.label}
                    <span style={{ display: 'block', ...mutedStyle }}>
                      {[ENTRY_KIND_LABELS[item.kind], item.taps, ENDED_HOW[item.how]].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span style={mutedStyle}>
                    {formatClock(item.from)} to {item.to ? formatClock(item.to) : 'now'} ·{' '}
                    {item.seconds < 60 ? `${item.seconds} sec` : formatMinutes(item.seconds)}
                  </span>
                </div>
              ))}
            </details>
          ))
        ) : (
          <div className="cm-empty">Nobody clocked in or recorded work that day.</div>
        )
      ) : (
        !error && <div className="cm-empty">Loading…</div>
      )}
    </>
  )
}
