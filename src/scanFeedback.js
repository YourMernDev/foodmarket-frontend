// Sound + spoken feedback for scanning cases (Scan to verify a delivery), so floor staff
// can keep their eyes on the boxes. Tones come from the Web Audio API (no sound files);
// speech uses the browser's built-in voice (speechSynthesis). Both can be switched off
// per device; the choice is remembered in localStorage.
//
// Fast scanning: when scans come quicker than the voice can keep up, the previous
// sentence is cut off and a shorter one is spoken faster ("4 of 10" instead of
// "Molokhia, 4 of 10"), so the voice never falls behind the scanner.

const PREF_KEY = 'orv-scan-feedback'

export function loadScanPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}')
    return { sound: p.sound !== false, voice: p.voice !== false }
  } catch { return { sound: true, voice: true } }
}

export function saveScanPrefs(prefs) {
  try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)) } catch { /* private mode */ }
}

let ctx = null
function audio() {
  if (typeof window === 'undefined') return null
  const AC = window.AudioContext || window.webkitAudioContext
  if (!AC) return null
  if (!ctx) { try { ctx = new AC() } catch { return null } }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {})
  return ctx
}

// Phones only allow sound after a tap: call this from a tap (opening the screen, a button).
export function unlockScanAudio() {
  audio()
  try {
    if (window.speechSynthesis && !window.speechSynthesis.speaking) {
      const u = new SpeechSynthesisUtterance(' ')
      u.volume = 0
      window.speechSynthesis.speak(u)
    }
  } catch { /* no speech */ }
}

function tone(freq, start, dur, type = 'sine', gain = 0.25) {
  const ac = audio()
  if (!ac) return
  const t0 = ac.currentTime + start
  const osc = ac.createOscillator()
  const g = ac.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(freq, t0)
  g.gain.setValueAtTime(0.0001, t0)
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.01)
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
  osc.connect(g).connect(ac.destination)
  osc.start(t0)
  osc.stop(t0 + dur + 0.02)
}

// ok = counted, done = that item is now complete, extra = more than the invoice says,
// notOnInvoice = known product that isn't on this invoice, unknown = not in the system,
// error = the scan didn't save.
const SOUNDS = {
  ok: () => tone(1320, 0, 0.09, 'square', 0.12),
  done: () => { tone(988, 0, 0.1, 'sine', 0.22); tone(1480, 0.11, 0.18, 'sine', 0.22) },
  extra: () => { tone(740, 0, 0.12, 'square', 0.14); tone(740, 0.17, 0.12, 'square', 0.14) },
  notOnInvoice: () => { tone(660, 0, 0.14, 'triangle', 0.25); tone(440, 0.16, 0.2, 'triangle', 0.25) },
  unknown: () => tone(150, 0, 0.55, 'sawtooth', 0.2),
  error: () => { tone(200, 0, 0.18, 'sawtooth', 0.2); tone(200, 0.25, 0.18, 'sawtooth', 0.2) },
}

export function playScanSound(kind) {
  try { SOUNDS[kind]?.() } catch { /* audio blocked */ }
}

// "Sunbulah Frozen Vegetables Molokhia 20x400gm - PI3" → "Sunbulah Frozen Vegetables Molokhia".
// Sizes, pack counts and codes are dropped; at most 4 words are kept.
export function speakableName(name) {
  const words = String(name || '')
    .replace(/[()[\]\-–—_/|,]+/g, ' ')
    .split(/\s+/)
    .filter(w => w && !/\d/.test(w) && !/^(pc|pcs|gm|g|kg|ml|l|lb|oz|ct|pk)$/i.test(w))
  return words.slice(0, 4).join(' ') || 'Item'
}

const fmt = n => { const v = Number(n || 0); return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100) }

let lastSpokeAt = 0
let lastName = ''

function say(text, fast) {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : null
  if (!synth || !text) return
  try {
    synth.cancel() // never queue behind an old sentence
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'en-US'
    u.rate = fast ? 1.55 : 1.1
    synth.speak(u)
  } catch { /* no speech */ }
}

/**
 * One scan's feedback. kind as in SOUNDS; name = item name; got / exp = cases counted / on the invoice.
 * prefs = { sound, voice }.
 */
export function announceScan({ kind, name, got, exp }, prefs) {
  if (prefs?.sound) playScanSound(kind)
  if (!prefs?.voice) return
  const now = Date.now()
  const speaking = typeof window !== 'undefined' && window.speechSynthesis?.speaking
  const fast = speaking || now - lastSpokeAt < 2200
  lastSpokeAt = now
  const short = speakableName(name)
  const sameItem = short === lastName
  lastName = short
  const count = `${fmt(got)} of ${fmt(exp)}`
  let text = ''
  if (kind === 'ok') text = fast && sameItem ? fmt(got) : `${fast ? short.split(' ').slice(-2).join(' ') : short}, ${count}`
  else if (kind === 'done') text = fast && sameItem ? `${fmt(got)}, done` : `${short}, ${count}, done`
  else if (kind === 'extra') text = `Extra. ${short}, ${count}`
  else if (kind === 'notOnInvoice') text = `Not on invoice. ${short}`
  else if (kind === 'unknown') text = 'Not in system'
  else if (kind === 'error') text = 'Scan failed'
  // Delay a little so the tone is heard before the voice starts.
  setTimeout(() => say(text, fast), prefs?.sound ? 160 : 0)
}

// Speak any short sentence (Inventory Count results), unless the device turned the voice off.
export function speakScanText(text, prefs) {
  if (!prefs?.voice) return
  setTimeout(() => say(text, false), prefs?.sound ? 200 : 0)
}
