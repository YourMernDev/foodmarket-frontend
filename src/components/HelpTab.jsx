import { useState, useEffect, useRef, useCallback } from 'react'
import { fetchHelpChat, sendHelpChat, clearHelpChat } from '../api.js'
import ConfirmModal from './ConfirmModal.jsx'

const SUGGESTIONS = [
  'How do I fulfill an online order?',
  'How does the barcode scanner work?',
  'How do I submit a cash count?',
  'How do I create a credit memo?',
]

export default function HelpTab({ session }) {
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)
  const bottomRef = useRef(null)
  const inputRef = useRef(null)
  const token = session.token

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }))
  }, [])

  useEffect(() => {
    let cancelled = false
    fetchHelpChat(token)
      .then(msgs => { if (!cancelled) { setMessages(msgs); setLoading(false); scrollToBottom() } })
      .catch(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [token, scrollToBottom])

  async function handleSend(text) {
    const question = (text ?? input).trim()
    if (!question || sending) return
    setError('')
    setInput('')
    setSending(true)
    setMessages(prev => [...prev, { role: 'user', message: question, created_at: new Date().toISOString() }])
    scrollToBottom()
    try {
      const answer = await sendHelpChat(token, question)
      setMessages(prev => [...prev, { role: 'assistant', message: answer, created_at: new Date().toISOString() }])
    } catch (err) {
      setError(err.message || 'Something went wrong. Please try again.')
    } finally {
      setSending(false)
      scrollToBottom()
      inputRef.current?.focus()
    }
  }

  async function handleClear() {
    setConfirmClear(false)
    try {
      await clearHelpChat(token)
      setMessages([])
      setError('')
    } catch (err) {
      setError(err.message || 'Could not clear the chat.')
    }
  }

  return (
    <div className="help-tab">
      {confirmClear && (
        <ConfirmModal
          message="Clear your entire help conversation? This cannot be undone."
          danger
          confirmLabel="Clear chat"
          onConfirm={handleClear}
          onCancel={() => setConfirmClear(false)}
        />
      )}

      <div className="help-chat-card">
        <div className="help-chat-header">
          <div className="help-chat-header-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
          </div>
          <div className="help-chat-header-text">
            <strong>Help Assistant</strong>
            <span>Ask anything about how the staff portal works. Your chat is private to you.</span>
          </div>
          {messages.length > 0 && (
            <button type="button" className="help-clear-btn" onClick={() => setConfirmClear(true)}>
              Clear chat
            </button>
          )}
        </div>

        <div className="help-chat-messages">
          {loading && <div className="help-chat-empty">Loading your conversation...</div>}

          {!loading && messages.length === 0 && (
            <div className="help-chat-welcome">
              <p>👋 Hi {session.employee?.firstName || 'there'}! I know this portal inside-out — orders, scanning, cash counts, requests, credit memos, schedules, and more.</p>
              <p>Try one of these, or ask your own question:</p>
              <div className="help-suggestions">
                {SUGGESTIONS.map(s => (
                  <button type="button" key={s} onClick={() => handleSend(s)} disabled={sending}>{s}</button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m, i) => (
            <div key={m.id || i} className={`help-msg ${m.role === 'assistant' ? 'assistant' : 'user'}`}>
              <div className="help-msg-bubble">{m.message}</div>
            </div>
          ))}

          {sending && (
            <div className="help-msg assistant">
              <div className="help-msg-bubble help-typing">
                <span /><span /><span />
              </div>
            </div>
          )}

          {error && <div className="help-chat-error">⚠️ {error}</div>}
          <div ref={bottomRef} />
        </div>

        <form
          className="help-chat-inputrow"
          onSubmit={e => { e.preventDefault(); handleSend() }}
        >
          <input
            ref={inputRef}
            className="help-chat-input"
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder="Ask a question about the portal..."
            maxLength={2000}
            disabled={sending}
          />
          <button type="submit" className="help-send-btn" disabled={sending || !input.trim()} aria-label="Send">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
          </button>
        </form>
      </div>
    </div>
  )
}
