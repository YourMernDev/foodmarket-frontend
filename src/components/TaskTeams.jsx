import { useEffect, useState } from 'react'
import { teamsRequest } from '../api.js'

const cardStyle = { padding: '14px 18px', marginBottom: 12 }
const highlightCardStyle = { ...cardStyle, borderColor: 'var(--accent)', borderWidth: 2 }
const mutedStyle = { fontSize: 13, color: 'var(--text3)' }
const errorStyle = { color: 'var(--danger)', fontSize: 13 }
const dividerStyle = { borderTop: '1px solid var(--border)', paddingTop: 10, marginTop: 10 }
const buttonRowStyle = { display: 'flex', gap: 8, marginTop: 8 }
const textAreaStyle = { width: '100%', boxSizing: 'border-box', marginTop: 8, font: 'inherit' }

const formatDuration = (seconds) =>
  seconds >= 3600
    ? `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`
    : `${Math.floor(seconds / 60)} min`

const formatClock = (value) => new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

export function PersonPicker({ people, departments, value, onChange, multi = false, startDept = '', placeholder = 'Select a person' }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [deptFilter, setDeptFilter] = useState(startDept || 'all')
  const selected = multi ? value : value ? [value] : []
  const deptName = (id) => departments.find((dept) => dept.id === id)?.name || '—'
  const personName = (id) => people.find((person) => person.id === id)?.name || id
  const query = search.trim().toLowerCase()
  const matches = people.filter(
    (person) =>
      (deptFilter === 'all' || person.dept === deptFilter) &&
      (!query || `${person.name} ${person.id}`.toLowerCase().includes(query))
  )

  function choose(id) {
    if (multi) {
      onChange(value.includes(id) ? value.filter((existing) => existing !== id) : [...value, id])
      return
    }
    onChange(id)
    setOpen(false)
    setSearch('')
  }

  return (
    <div className="tc-emp-picker">
      <button
        type="button"
        className={`tc-emp-picker-field${selected.length ? ' has-value' : ''}`}
        aria-expanded={open}
        onClick={() => {
          if (!open) setDeptFilter(startDept || 'all')
          setOpen(!open)
        }}
      >
        {selected.length ? (
          <span className="tc-emp-picker-field-selected">
            <span className="tc-emp-picker-field-text">
              <strong>{selected.map(personName).join(', ')}</strong>
            </span>
          </span>
        ) : (
          <span className="tc-emp-picker-field-placeholder">{placeholder}</span>
        )}
        <span className="tc-emp-picker-chevron">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className="tc-emp-picker-panel" style={{ position: 'static', maxWidth: 'none', minWidth: 0 }}>
          <input
            className="form-input tc-emp-picker-search"
            type="search"
            autoFocus
            placeholder="Search by name or ID…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              if (matches.length === 1) choose(matches[0].id)
            }}
          />
          <div className="tc-emp-picker-chips" role="group" aria-label="Filter by department">
            {[{ id: 'all', name: 'All' }, ...departments].map((dept) => (
              <button
                key={dept.id}
                type="button"
                className={`tc-emp-chip${deptFilter === dept.id ? ' is-active' : ''}`}
                onClick={() => setDeptFilter(dept.id)}
              >
                {dept.name}
              </button>
            ))}
          </div>
          <div className="tc-emp-picker-list" style={{ maxHeight: 220 }}>
            {matches.map((person) => (
              <div
                key={person.id}
                role="option"
                aria-selected={selected.includes(person.id)}
                tabIndex={0}
                className={`tc-emp-picker-card${selected.includes(person.id) ? ' is-selected' : ''}`}
                onClick={() => choose(person.id)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  choose(person.id)
                }}
              >
                <span className="tc-emp-picker-card-text">
                  <strong>{person.name}</strong>
                  <small>ID {person.id} · {deptName(person.dept)}</small>
                </span>
                <span className="tc-emp-picker-check">{selected.includes(person.id) ? '✓' : ''}</span>
              </div>
            ))}
            {!matches.length && <div className="tc-emp-select-empty">No one found.</div>}
          </div>
          {multi && (
            <button type="button" className="settings-secondary-btn" onClick={() => setOpen(false)}>
              Done
            </button>
          )}
        </div>
      )}
    </div>
  )
}

const othersThan = (people, session) => people.filter((person) => person.id !== session.employee?.id)

const HELPER_STATUS_LABELS = {
  waiting: 'asked, no answer yet',
  joined: 'helping',
  declined: 'cannot help'
}

function TaskHelpers({ session, team, taskId }) {
  const [helperState, setHelperState] = useState({ canAdd: false, helpers: [] })
  const [asking, setAsking] = useState(false)
  const [helperId, setHelperId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const loadHelpers = () =>
    teamsRequest(session.token, 'GET', `/helpers?jobId=${taskId}`)
      .then(setHelperState)
      .catch(() => {})

  useEffect(() => {
    loadHelpers()
    window.addEventListener('orv-helpers-changed', loadHelpers)
    return () => window.removeEventListener('orv-helpers-changed', loadHelpers)
  }, [taskId])

  const chosenHelper = team.people.find((person) => person.id === helperId)
  const joinedCount = helperState.helpers.filter((helper) => helper.status === 'joined').length

  async function send(path, body) {
    setBusy(true)
    setError('')
    try {
      await teamsRequest(session.token, 'POST', path, body)
      setAsking(false)
      setHelperId('')
      await loadHelpers()
    } catch (err) {
      setError(err.message)
    }
    setBusy(false)
  }

  if (!helperState.canAdd && !helperState.helpers.length) return null

  return (
    <div className="task-card" style={{ marginTop: 8 }}>
      {joinedCount > 0 && <div className="helper-group">👥 Group task · {joinedCount + 1} people</div>}
      {helperState.helpers.map((helper) => (
        <div key={helper.id} className="helper-row">
          <span>
            <strong>{helper.name}</strong>
            <span className={`helper-state ${helper.status}`}>{HELPER_STATUS_LABELS[helper.status]}</span>
          </span>
          {helperState.canAdd && (
            <button type="button" className="helper-remove" disabled={busy} onClick={() => send(`/helpers/${helper.id}/leave`)}>
              Remove
            </button>
          )}
        </div>
      ))}
      {helperState.canAdd && !asking && (
        <button type="button" className="helper-add" onClick={() => setAsking(true)}>
          ＋ Ask someone to help
        </button>
      )}
      {asking && (
        <div style={{ marginTop: 8 }}>
          <PersonPicker
            people={othersThan(team.people, session)}
            departments={team.departments}
            value={helperId}
            onChange={setHelperId}
            placeholder="Who should help you?"
          />
          {chosenHelper && !chosenHelper.seesTasks && (
            <div style={{ fontSize: 12.5, color: 'var(--danger)', marginTop: 4 }}>
              {chosenHelper.name} does not have the Tasks section turned on, so they will not see this.
            </div>
          )}
          <div style={buttonRowStyle}>
            <button
              type="button"
              className="task-btn task-btn-complete"
              disabled={busy || !helperId}
              onClick={() => send('/helpers', { jobId: taskId, employeeId: helperId })}
            >
              Ask
            </button>
            <button
              type="button"
              className="task-btn task-btn-reopen"
              onClick={() => {
                setAsking(false)
                setError('')
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && <div style={{ ...errorStyle, marginTop: 6 }}>{error}</div>}
    </div>
  )
}

export function HelpingOthersCard({ session, team, onChanged }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!team?.help?.length) return null

  async function act(helperId, action) {
    setBusy(true)
    setError('')
    try {
      await teamsRequest(session.token, 'POST', `/helpers/${helperId}/${action}`)
      await onChanged()
    } catch (err) {
      setError(err.message)
    }
    setBusy(false)
  }

  return (
    <section className="timeclock-card" style={highlightCardStyle}>
      <strong>Helping others</strong>
      {error && <div style={errorStyle}>{error}</div>}
      {team.help.map((item) => (
        <div key={item.id} style={dividerStyle}>
          <div style={{ fontWeight: 700 }}>{item.title}</div>
          <div style={mutedStyle}>
            {item.status === 'waiting'
              ? `${item.from} asks you to help`
              : `You are helping ${item.from}${item.working ? ' · in progress' : item.paused ? ' · paused' : ''}`}
          </div>
          {item.description && <div style={{ fontSize: 14, marginTop: 4, whiteSpace: 'pre-line' }}>{item.description}</div>}
          <div style={buttonRowStyle}>
            {item.status === 'waiting' ? (
              <>
                <button type="button" className="task-btn task-btn-complete" disabled={busy} onClick={() => act(item.id, 'accept')}>
                  Accept
                </button>
                <button type="button" className="task-btn task-btn-reopen" disabled={busy} onClick={() => act(item.id, 'decline')}>
                  Can't right now
                </button>
              </>
            ) : (
              <>
                {item.paused && (
                  <button type="button" className="task-btn task-btn-start" disabled={busy} onClick={() => act(item.id, 'resume')}>
                    ▶ Resume
                  </button>
                )}
                <button type="button" className="task-btn task-btn-reopen" disabled={busy} onClick={() => act(item.id, 'leave')}>
                  I'm done helping
                </button>
              </>
            )}
          </div>
        </div>
      ))}
    </section>
  )
}

export function TaskTeamActions({ session, team, taskId, onChanged }) {
  const [questions, setQuestions] = useState([])
  const [menuOpen, setMenuOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const [askedId, setAskedId] = useState('')
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const loadQuestions = () =>
    teamsRequest(session.token, 'GET', `/questions?jobId=${taskId}`)
      .then((data) => setQuestions(data.questions))
      .catch(() => {})

  useEffect(() => {
    loadQuestions()
  }, [taskId])

  async function sendQuestion() {
    setBusy(true)
    setError('')
    try {
      await teamsRequest(session.token, 'POST', '/questions', { jobId: taskId, employeeId: askedId, question: question.trim() })
      setAsking(false)
      setAskedId('')
      setQuestion('')
      await loadQuestions()
      onChanged?.()
    } catch (err) {
      setError(err.message)
    }
    setBusy(false)
  }

  return (
    <>
      <TaskHelpers key={taskId} session={session} team={team} taskId={taskId} />
      <div className="task-card" style={{ marginTop: 8 }}>
        <button
          type="button"
          className="task-btn task-btn-reassign"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(!menuOpen)}
        >
          Actions ▾
        </button>
        {menuOpen && (
          <div role="menu" style={{ marginTop: 6 }}>
            <button
              type="button"
              role="menuitem"
              className="task-btn task-btn-edit"
              onClick={() => {
                setMenuOpen(false)
                setAsking(true)
              }}
            >
              Request information
            </button>
          </div>
        )}
        {asking && (
          <div style={{ marginTop: 10 }}>
            <PersonPicker
              people={othersThan(team.people, session)}
              departments={team.departments}
              value={askedId}
              onChange={setAskedId}
              placeholder="Who do you need it from?"
            />
            <textarea
              className="form-input"
              rows={3}
              maxLength={1000}
              style={textAreaStyle}
              placeholder="What do you need to know?"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
            />
            <div style={buttonRowStyle}>
              <button
                type="button"
                className="task-btn task-btn-complete"
                disabled={busy || !askedId || !question.trim()}
                onClick={sendQuestion}
              >
                Send
              </button>
              <button type="button" className="task-btn task-btn-reopen" onClick={() => setAsking(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {error && <div style={{ ...errorStyle, marginTop: 6 }}>{error}</div>}
        {questions.map((item) => (
          <div key={item.id} style={{ marginTop: 10, fontSize: 14 }}>
            <div style={mutedStyle}>
              {item.from} asked {item.to}
            </div>
            <div style={{ whiteSpace: 'pre-line' }}>{item.question}</div>
            {item.answer ? (
              <div style={{ whiteSpace: 'pre-line', marginTop: 4, paddingLeft: 10, borderLeft: '3px solid var(--accent)' }}>
                {item.answer}
              </div>
            ) : (
              <div style={mutedStyle}>Waiting for an answer</div>
            )}
          </div>
        ))}
      </div>
    </>
  )
}

export function QuestionsCard({ session, team, onChanged }) {
  const [answers, setAnswers] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!team?.asked?.length && !team?.answers?.length) return null

  async function send(path, body) {
    setBusy(true)
    setError('')
    try {
      await teamsRequest(session.token, 'POST', path, body)
      await onChanged()
    } catch (err) {
      setError(err.message)
    }
    setBusy(false)
  }

  return (
    <section className="timeclock-card" style={highlightCardStyle}>
      {error && <div style={errorStyle}>{error}</div>}
      {team.asked.length > 0 && <strong>Information asked from you</strong>}
      {team.asked.map((item) => (
        <div key={item.id} style={dividerStyle}>
          <div style={{ fontWeight: 700 }}>{item.title}</div>
          <div style={mutedStyle}>{item.from} asks:</div>
          <div style={{ whiteSpace: 'pre-line' }}>{item.question}</div>
          <textarea
            className="form-input"
            rows={2}
            maxLength={2000}
            style={textAreaStyle}
            placeholder="Your answer"
            value={answers[item.id] || ''}
            onChange={(event) => setAnswers((current) => ({ ...current, [item.id]: event.target.value }))}
          />
          <button
            type="button"
            className="task-btn task-btn-complete"
            style={{ marginTop: 6 }}
            disabled={busy || !(answers[item.id] || '').trim()}
            onClick={() => send(`/questions/${item.id}/answer`, { answer: answers[item.id] })}
          >
            Send answer
          </button>
        </div>
      ))}
      {team.answers.length > 0 && (
        <strong style={{ display: 'block', marginTop: team.asked.length ? 16 : 0 }}>Answers to your questions</strong>
      )}
      {team.answers.map((item) => (
        <div key={item.id} style={dividerStyle}>
          <div style={{ fontWeight: 700 }}>{item.title}</div>
          <div style={mutedStyle}>
            You asked {item.to}: {item.question}
          </div>
          <div style={{ whiteSpace: 'pre-line' }}>{item.answer}</div>
          <button
            type="button"
            className="task-btn task-btn-reopen"
            style={{ marginTop: 6 }}
            disabled={busy}
            onClick={() => send(`/questions/${item.id}/seen`)}
          >
            Got it
          </button>
        </div>
      ))}
    </section>
  )
}

export function WaitingRequestsCard({ session, team, onAnswered }) {
  const [decliningId, setDecliningId] = useState(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!team?.waiting.length) return null

  const deptName = (id) => team.departments.find((dept) => dept.id === id)?.name || id

  async function answer(jobId, accept) {
    setBusy(true)
    setError('')
    try {
      await teamsRequest(session.token, 'POST', `/requests/${jobId}`, { accept, reason: accept ? '' : reason.trim() })
      setDecliningId(null)
      setReason('')
      await onAnswered()
    } catch (err) {
      setError(err.message)
    }
    setBusy(false)
  }

  return (
    <section className="timeclock-card" style={highlightCardStyle}>
      <strong>Waiting for your answer</strong>
      {error && <div style={errorStyle}>{error}</div>}
      {team.waiting.map((request) => (
        <div key={request.jobId} style={dividerStyle}>
          <div style={{ fontWeight: 700 }}>{request.title}</div>
          <div style={mutedStyle}>
            {request.from} asks you to help {deptName(request.departmentId)}
            {request.dueDate ? ` · due ${request.dueDate}${request.dueTime ? ` ${request.dueTime}` : ''}` : ''}
          </div>
          {request.description && <div style={{ fontSize: 14, marginTop: 4, whiteSpace: 'pre-line' }}>{request.description}</div>}
          {decliningId === request.jobId ? (
            <div style={{ marginTop: 8 }}>
              <input
                className="form-input"
                style={{ width: '100%', boxSizing: 'border-box' }}
                autoFocus
                maxLength={500}
                placeholder="Why can't you do it?"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
              <div style={buttonRowStyle}>
                <button
                  type="button"
                  className="task-btn task-btn-delete"
                  disabled={busy || !reason.trim()}
                  onClick={() => answer(request.jobId, false)}
                >
                  Send decline
                </button>
                <button type="button" className="task-btn task-btn-reopen" onClick={() => setDecliningId(null)}>
                  Back
                </button>
              </div>
            </div>
          ) : (
            <div style={buttonRowStyle}>
              <button type="button" className="task-btn task-btn-complete" disabled={busy} onClick={() => answer(request.jobId, true)}>
                Accept
              </button>
              <button
                type="button"
                className="task-btn task-btn-reopen"
                disabled={busy}
                onClick={() => {
                  setDecliningId(request.jobId)
                  setReason('')
                }}
              >
                Decline
              </button>
            </div>
          )}
        </div>
      ))}
    </section>
  )
}

export function ReportingGroups({ session, team, reload }) {
  const [editing, setEditing] = useState(null)
  const namesOf = (ids) => ids.map((id) => team.people.find((person) => person.id === id)?.name || id).join(', ') || '—'

  if (editing) {
    return <GroupEditor session={session} team={team} group={editing} onClose={() => setEditing(null)} reload={reload} />
  }

  return (
    <div style={{ maxWidth: 820 }}>
      {team.canEdit && (
        <button type="button" className="tb-new-btn" style={{ marginBottom: 12 }} onClick={() => setEditing({})}>
          ＋ New group
        </button>
      )}
      {!team.groups.length && (
        <div className="timeclock-card" style={cardStyle}>
          No reporting groups yet.{team.canEdit ? ' A group says who reports to whom.' : ''}
        </div>
      )}
      {team.groups.map((group) => (
        <section key={group.id} className="timeclock-card" style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <strong>{group.name}</strong>
              <div style={mutedStyle}>Reports to: {namesOf(group.leads)}</div>
              <div style={mutedStyle}>Members: {namesOf(group.members)}</div>
            </div>
            {team.canEdit && (
              <button type="button" className="task-btn task-btn-edit" style={{ alignSelf: 'flex-start' }} onClick={() => setEditing(group)}>
                Edit
              </button>
            )}
          </div>
          {group.canReport && <GroupReport session={session} groupId={group.id} />}
        </section>
      ))}
    </div>
  )
}

function GroupReport({ session, groupId }) {
  const [open, setOpen] = useState(false)
  const [people, setPeople] = useState(null)
  const [error, setError] = useState('')

  const loadReport = () =>
    teamsRequest(session.token, 'GET', `/${groupId}/report`)
      .then((data) => {
        setPeople(data.people)
        setError('')
      })
      .catch((err) => setError(err.message))

  useEffect(() => {
    if (!open) return
    loadReport()
    const timer = setInterval(loadReport, 30000)
    return () => clearInterval(timer)
  }, [open])

  const taskLine = (label, tasks, suffix) =>
    tasks.length > 0 && (
      <div style={{ fontSize: 13.5 }}>
        <span style={mutedStyle}>{label}: </span>
        {tasks.map((task) => `${task.title}${suffix ? suffix(task) : ''}`).join(', ')}
      </div>
    )

  return (
    <div style={{ marginTop: 10 }}>
      <button type="button" className="task-btn task-btn-reassign" onClick={() => setOpen(!open)}>
        {open ? 'Hide today' : 'What are they doing?'}
      </button>
      {open && error && <div style={{ ...errorStyle, marginTop: 6 }}>{error}</div>}
      {open && !people && !error && <div style={mutedStyle}>Loading…</div>}
      {open &&
        people?.map((person) => (
          <div key={person.id} style={{ borderTop: '1px solid var(--border)', paddingTop: 8, marginTop: 8 }}>
            <strong>{person.name}</strong>
            {!person.working.length && <span style={mutedStyle}> · not working on a task now</span>}
            {taskLine('Working on', person.working, (task) => ` (since ${formatClock(task.since)})`)}
            {taskLine('Paused', person.paused, (task) => ` (${formatDuration(task.seconds)} so far)`)}
            {taskLine('To do', person.todo)}
            {taskLine('Not accepted yet', person.waiting)}
            {taskLine('Done today', person.done, (task) => (task.seconds ? ` (${formatDuration(task.seconds)})` : ''))}
          </div>
        ))}
    </div>
  )
}

function GroupEditor({ session, team, group, onClose, reload }) {
  const [name, setName] = useState(group.name || '')
  const [leads, setLeads] = useState(group.leads || [])
  const [members, setMembers] = useState(group.members || [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function save(method, path, body) {
    setBusy(true)
    setError('')
    try {
      await teamsRequest(session.token, method, path, body)
      await reload()
      onClose()
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <section className="timeclock-card" style={{ ...cardStyle, maxWidth: 560 }}>
      <strong>{group.id ? 'Edit group' : 'New group'}</strong>
      <label style={{ display: 'block', marginTop: 10 }}>
        Group name
        <input
          className="form-input"
          style={{ width: '100%', boxSizing: 'border-box' }}
          maxLength={120}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <div style={{ marginTop: 10 }}>
        Reports to
        <PersonPicker
          multi
          people={team.people}
          departments={team.departments}
          value={leads}
          onChange={setLeads}
          placeholder="Choose who they report to"
        />
      </div>
      <div style={{ marginTop: 10 }}>
        Members
        <PersonPicker
          multi
          people={team.people}
          departments={team.departments}
          value={members}
          onChange={setMembers}
          placeholder="Choose the people who report"
        />
      </div>
      <div style={{ ...mutedStyle, marginTop: 8 }}>
        Whoever they report to can see their tasks, give them tasks and see what they did today, in any department.
      </div>
      {error && <div style={{ ...errorStyle, marginTop: 8 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
        <button
          type="button"
          className="settings-primary-btn"
          disabled={busy}
          onClick={() => save(group.id ? 'PATCH' : 'POST', group.id ? `/${group.id}` : '', { name, leads, members })}
        >
          Save group
        </button>
        <button type="button" className="settings-secondary-btn" onClick={onClose}>
          Cancel
        </button>
        {group.id && (
          <button
            type="button"
            className="settings-danger-btn"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Remove the group "${group.name}"? Tasks are not affected.`)) save('DELETE', `/${group.id}`)
            }}
          >
            Remove group
          </button>
        )}
      </div>
    </section>
  )
}
