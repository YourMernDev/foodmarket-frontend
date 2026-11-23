const DEFAULT_TIMEZONE = 'America/New_York'

export function parseUtcTimestamp(value) {
  const text = String(value || '').trim()
  if (!text) return new Date(NaN)
  const normalized = text.replace(' ', 'T')
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)
  return new Date(hasZone ? normalized : `${normalized}Z`)
}

export function zonedParts(value, timeZone = DEFAULT_TIMEZONE) {
  const date = value instanceof Date ? value : parseUtcTimestamp(value)
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone || DEFAULT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  return Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]))
}

export function timestampDayInZone(value, timeZone = DEFAULT_TIMEZONE) {
  if (!value) return ''
  const parts = zonedParts(value, timeZone)
  return `${parts.year}-${parts.month}-${parts.day}`
}

export function formatTimeInZone(value, timeZone = DEFAULT_TIMEZONE) {
  if (!value) return ''
  return parseUtcTimestamp(value).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: timeZone || DEFAULT_TIMEZONE,
  })
}

export function formatDayInZone(value, timeZone = DEFAULT_TIMEZONE) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))
    ? new Date(`${value}T12:00:00Z`)
    : parseUtcTimestamp(value)
  return date.toLocaleDateString([], {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: timeZone || DEFAULT_TIMEZONE,
  })
}

function timeZoneOffsetMs(date, timeZone = DEFAULT_TIMEZONE) {
  const parts = zonedParts(date, timeZone)
  return Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  ) - date.getTime()
}

export function utcToDateTimeLocalInput(value, timeZone = DEFAULT_TIMEZONE) {
  if (!value) return ''
  const parts = zonedParts(value, timeZone)
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
}

export function dateTimeLocalInputToUtc(value, timeZone = DEFAULT_TIMEZONE) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/)
  if (!match) return ''
  const [, year, month, day, hour, minute] = match.map(Number)
  const wallTimeAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0)
  let utc = wallTimeAsUtc - timeZoneOffsetMs(new Date(wallTimeAsUtc), timeZone)
  utc = wallTimeAsUtc - timeZoneOffsetMs(new Date(utc), timeZone)
  return new Date(utc).toISOString()
}
