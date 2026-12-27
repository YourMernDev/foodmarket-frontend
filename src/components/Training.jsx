import { useCallback, useEffect, useState } from 'react'
import { resourceFileUrl, trainingRequest } from '../api.js'

export const TRAINING_DEPARTMENTS = ['cashier']

const VIEWS = [
  ['learn', 'Chapters'],
  ['results', 'Who passed'],
  ['edit', 'Edit chapters']
]

const cardStyle = { padding: '14px 18px', marginBottom: 12 }
const rowStyle = { display: 'flex', gap: 10, alignItems: 'flex-start', padding: '8px 0', borderTop: '1px solid var(--border)' }
const fieldStyle = { width: '100%', boxSizing: 'border-box', font: 'inherit', resize: 'vertical' }
const mutedStyle = { fontSize: 13, color: 'var(--text3)' }
const passedStyle = { color: 'var(--success, #1d6b34)', fontWeight: 700 }
const radioStyle = { width: 18, height: 18, flex: 'none' }

const emptyQuestion = () => ({ q: '', options: ['', ''], answer: 0 })

export default function Training({ session, toast }) {
  const dept = TRAINING_DEPARTMENTS.includes(session?.dept) ? session.dept : TRAINING_DEPARTMENTS[0]
  const [training, setTraining] = useState(null)
  const [results, setResults] = useState(null)
  const [view, setView] = useState('learn')
  const [choices, setChoices] = useState({})
  const [outcomes, setOutcomes] = useState({})
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  const request = useCallback((method, path, body) => trainingRequest(session.token, method, path, body), [session.token])

  const loadTraining = useCallback(async () => {
    try {
      setTraining(await request('GET', `?dept=${dept}`))
      setError('')
    } catch (err) {
      setError(err.message)
    }
  }, [request, dept])

  useEffect(() => {
    loadTraining()
  }, [loadTraining])

  useEffect(() => {
    if (view !== 'results') return
    setResults(null)
    request('GET', `/results?dept=${dept}`)
      .then((data) => setResults(data.people))
      .catch((err) => setError(err.message))
  }, [view, request, dept])

  async function checkAnswers(chapter) {
    const answers = chapter.quiz.map((_, index) => choices[chapter.id]?.[index] ?? -1)
    if (answers.includes(-1)) {
      toast?.error('Answer every question first.')
      return
    }
    setSubmitting(true)
    try {
      const outcome = await request('POST', `/${chapter.id}/submit`, { answers })
      setOutcomes((current) => ({ ...current, [chapter.id]: outcome }))
      await loadTraining()
    } catch (err) {
      toast?.error(err.message)
    }
    setSubmitting(false)
  }

  function choose(chapterId, questionIndex, optionIndex) {
    setChoices((current) => ({ ...current, [chapterId]: { ...current[chapterId], [questionIndex]: optionIndex } }))
    setOutcomes((current) => ({ ...current, [chapterId]: null }))
  }

  if (!training) return <div className="cm-empty">{error || 'Loading…'}</div>

  const passedCount = training.chapters.filter((chapter) => chapter.passed).length

  return (
    <div style={{ maxWidth: 760 }}>
      {training.canManage && (
        <div className="tc-tabs" style={{ marginBottom: 12 }}>
          {VIEWS.map(([key, label]) => (
            <button key={key} type="button" className={`tc-tab${view === key ? ' active' : ''}`} onClick={() => setView(key)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {error && <div className="cm-empty">{error}</div>}

      {view === 'learn' && (
        <>
          <div className="timeclock-card" style={cardStyle}>
            <strong>
              {passedCount} of {training.chapters.length} chapters passed
            </strong>
            <progress
              max={training.chapters.length || 1}
              value={passedCount}
              style={{ display: 'block', width: '100%', height: 10, margin: '6px 0', accentColor: '#377b48' }}
            />
            <div style={mutedStyle}>To pass a chapter, answer every question correctly.</div>
            {!training.canTake && <div style={{ fontSize: 13, color: 'var(--danger)' }}>Sign in with your own account to take the quizzes.</div>}
          </div>
          {training.chapters.map((chapter, chapterIndex) => {
            const outcome = outcomes[chapter.id]
            return (
              <details key={chapter.id} className="timeclock-card" style={cardStyle}>
                <summary style={{ cursor: 'pointer' }}>
                  <strong>
                    {chapterIndex + 1}. {chapter.title}
                  </strong>
                  {chapter.passed && <span style={passedStyle}> ✓ Passed</span>}
                  {chapter.outdated && <span style={{ color: 'var(--danger)', fontWeight: 700 }}> · Changed, take it again</span>}
                </summary>
                {chapter.videoUrl && (
                  <video
                    src={resourceFileUrl(chapter.videoUrl)}
                    controls
                    playsInline
                    preload="metadata"
                    style={{ width: '100%', maxHeight: '55vh', background: '#000', borderRadius: 10, marginTop: 10 }}
                  />
                )}
                <div style={{ marginTop: 10 }}>
                  {chapter.steps.map((step, index) => (
                    <div key={index} style={rowStyle}>
                      <span>•</span>
                      <span>{step}</span>
                    </div>
                  ))}
                </div>
                {chapter.quiz.map((question, questionIndex) => (
                  <fieldset key={questionIndex} style={{ border: 0, padding: 0, margin: '14px 0 0' }}>
                    <legend style={{ fontWeight: 600, padding: 0 }}>
                      {question.q}
                      {outcome?.wrong?.includes(questionIndex) && <span style={{ color: 'var(--danger)' }}> · look at this one again</span>}
                    </legend>
                    {question.options.map((option, optionIndex) => (
                      <label key={optionIndex} style={{ ...rowStyle, cursor: 'pointer' }}>
                        <input
                          type="radio"
                          name={`q${chapter.id}-${questionIndex}`}
                          style={radioStyle}
                          checked={choices[chapter.id]?.[questionIndex] === optionIndex}
                          onChange={() => choose(chapter.id, questionIndex, optionIndex)}
                        />
                        <span>{option}</span>
                      </label>
                    ))}
                  </fieldset>
                ))}
                {training.canTake && (
                  <div style={{ marginTop: 12 }}>
                    <button type="button" className="settings-primary-btn" disabled={submitting} onClick={() => checkAnswers(chapter)}>
                      Check answers
                    </button>
                    {outcome && (
                      <strong style={{ marginLeft: 10, color: outcome.passed ? 'var(--success, #1d6b34)' : 'var(--danger)' }}>
                        {outcome.passed ? 'Passed' : `${outcome.score} of ${outcome.total} correct. Try again.`}
                      </strong>
                    )}
                  </div>
                )}
              </details>
            )
          })}
          {!training.chapters.length && <div className="cm-empty">No chapters yet.</div>}
        </>
      )}

      {view === 'results' &&
        training.canManage &&
        (results ? (
          results.length ? (
            results.map((person) => (
              <details key={person.name} className="timeclock-card" style={cardStyle}>
                <summary style={{ cursor: 'pointer' }}>
                  <strong>{person.name}</strong>: {person.chapters.filter((chapter) => chapter.passed).length} of {person.chapters.length}{' '}
                  passed
                </summary>
                {person.chapters.map((chapter, index) => (
                  <div key={index} style={rowStyle}>
                    <span>{chapter.passed ? '✓' : '✕'}</span>
                    <span style={{ flex: 1 }}>{chapter.title}</span>
                    <span style={mutedStyle}>
                      {chapter.passed ? new Date(chapter.passedAt).toLocaleDateString() : chapter.attempts ? 'Not passed' : 'Not started'}
                      {chapter.attempts ? ` · ${chapter.attempts} ${chapter.attempts === 1 ? 'try' : 'tries'}` : ''}
                    </span>
                  </div>
                ))}
              </details>
            ))
          ) : (
            <div className="cm-empty">Nobody is in this department yet.</div>
          )
        ) : (
          <div className="cm-empty">Loading…</div>
        ))}

      {view === 'edit' && training.canManage && (
        <>
          {training.chapters.map((chapter) => (
            <ChapterEditor
              key={`${chapter.id}:${JSON.stringify([chapter.title, chapter.steps, chapter.quiz, chapter.videoId])}`}
              chapter={chapter}
              videos={training.videos}
              dept={dept}
              request={request}
              reload={loadTraining}
              toast={toast}
            />
          ))}
          <ChapterEditor
            key={`new-${training.chapters.length}`}
            videos={training.videos}
            dept={dept}
            request={request}
            reload={loadTraining}
            toast={toast}
          />
        </>
      )}
    </div>
  )
}

function ChapterEditor({ chapter, videos, dept, request, reload, toast }) {
  const [draft, setDraft] = useState(() => ({
    title: chapter?.title || '',
    steps: chapter?.steps.join('\n') || '',
    videoId: chapter?.videoId || '',
    quiz: chapter?.quiz.map((question) => ({ ...question })) || [emptyQuestion()]
  }))
  const [busy, setBusy] = useState(false)

  const update = (changes) => setDraft((current) => ({ ...current, ...changes }))
  const updateQuestion = (questionIndex, changes) =>
    setDraft((current) => ({
      ...current,
      quiz: current.quiz.map((question, index) => (index === questionIndex ? { ...question, ...changes } : question))
    }))

  async function send(method, path, body, successMessage) {
    setBusy(true)
    try {
      await request(method, path, body)
      toast?.success(successMessage)
      await reload()
    } catch (err) {
      toast?.error(err.message)
    }
    setBusy(false)
  }

  const save = () =>
    send(chapter ? 'PATCH' : 'POST', chapter ? `/chapters/${chapter.id}` : '/chapters', { ...draft, dept }, 'Chapter saved')

  return (
    <details className="timeclock-card" style={cardStyle}>
      <summary style={{ cursor: 'pointer' }}>
        <strong>{chapter ? chapter.title : '+ New chapter'}</strong>
      </summary>
      <label style={{ display: 'block', marginTop: 10 }}>
        Title
        <input className="form-input" style={fieldStyle} maxLength={160} value={draft.title} onChange={(event) => update({ title: event.target.value })} />
      </label>
      <label style={{ display: 'block', marginTop: 10 }}>
        Steps to read, one per line
        <textarea className="form-input" style={fieldStyle} rows={6} value={draft.steps} onChange={(event) => update({ steps: event.target.value })} />
      </label>
      <label style={{ display: 'block', marginTop: 10 }}>
        Video
        <select className="form-input" style={fieldStyle} value={draft.videoId} onChange={(event) => update({ videoId: event.target.value })}>
          <option value="">No video</option>
          {videos.map((video) => (
            <option key={video.id} value={video.id}>
              {video.title}
            </option>
          ))}
        </select>
      </label>
      <div style={mutedStyle}>To add a video here, first upload it under Videos & guides, marked For staff.</div>
      {draft.quiz.map((question, questionIndex) => (
        <div key={questionIndex} style={{ borderTop: '1px solid var(--border)', marginTop: 12, paddingTop: 10 }}>
          <label style={{ display: 'block' }}>
            Question {questionIndex + 1}
            <input
              className="form-input"
              style={fieldStyle}
              maxLength={300}
              value={question.q}
              onChange={(event) => updateQuestion(questionIndex, { q: event.target.value })}
            />
          </label>
          <div style={{ ...mutedStyle, margin: '6px 0' }}>Tick the correct answer.</div>
          {question.options.map((option, optionIndex) => (
            <div key={optionIndex} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
              <input
                type="radio"
                name={`answer-${chapter?.id || 'new'}-${questionIndex}`}
                aria-label={`Answer ${optionIndex + 1} is correct`}
                style={radioStyle}
                checked={question.answer === optionIndex}
                onChange={() => updateQuestion(questionIndex, { answer: optionIndex })}
              />
              <input
                className="form-input"
                style={{ flex: 1, minWidth: 0 }}
                placeholder={`Answer ${optionIndex + 1}`}
                value={option}
                onChange={(event) =>
                  updateQuestion(questionIndex, {
                    options: question.options.map((existing, index) => (index === optionIndex ? event.target.value : existing))
                  })
                }
              />
              {question.options.length > 2 && (
                <button
                  type="button"
                  className="settings-danger-btn"
                  aria-label="Remove answer"
                  onClick={() =>
                    updateQuestion(questionIndex, {
                      options: question.options.filter((_, index) => index !== optionIndex),
                      answer:
                        question.answer === optionIndex ? 0 : question.answer > optionIndex ? question.answer - 1 : question.answer
                    })
                  }
                >
                  ✕
                </button>
              )}
            </div>
          ))}
          {question.options.length < 6 && (
            <button
              type="button"
              className="settings-secondary-btn"
              onClick={() => updateQuestion(questionIndex, { options: [...question.options, ''] })}
            >
              + Answer
            </button>
          )}{' '}
          {draft.quiz.length > 1 && (
            <button
              type="button"
              className="settings-danger-btn"
              onClick={() => update({ quiz: draft.quiz.filter((_, index) => index !== questionIndex) })}
            >
              Remove question
            </button>
          )}
        </div>
      ))}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
        <button type="button" className="settings-secondary-btn" onClick={() => update({ quiz: [...draft.quiz, emptyQuestion()] })}>
          + Question
        </button>
        <button type="button" className="settings-primary-btn" disabled={busy} onClick={save}>
          Save chapter
        </button>
        {chapter && (
          <button
            type="button"
            className="settings-danger-btn"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Remove the chapter "${chapter.title}"?`)) send('DELETE', `/chapters/${chapter.id}`, undefined, 'Chapter removed')
            }}
          >
            Remove chapter
          </button>
        )}
      </div>
      {chapter && <div style={{ ...mutedStyle, marginTop: 6 }}>Changing the steps or the quiz asks everyone to take this chapter again.</div>}
    </details>
  )
}
