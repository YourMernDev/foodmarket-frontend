import { useState } from 'react'

// Long free text (notes, reasons) clamped to `limit` characters with a
// "see more" / "see less" toggle, so one wordy row can't stretch a whole table.
// Short or empty text renders as-is (empty → `empty`).
export default function ExpandableText({ text, limit = 90, empty = '—' }) {
  const [open, setOpen] = useState(false)
  const value = String(text ?? '').trim()
  if (!value) return empty
  if (value.length <= limit) return value

  // Cut at a word boundary where there is one, so the ellipsis doesn't land mid-word.
  const clipped = value.slice(0, limit).replace(/\s+\S*$/, '')
  return (
    <span className="orv-expandable">
      {open ? value : `${clipped}…`}{' '}
      <button
        type="button"
        className="orv-see-more"
        aria-expanded={open}
        onClick={e => { e.stopPropagation(); setOpen(o => !o) }}
      >
        {open ? 'see less' : 'see more'}
      </button>
    </span>
  )
}
