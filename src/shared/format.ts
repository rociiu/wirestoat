export function formatBytes(n: number | undefined): string {
  if (n === undefined || n < 0 || Number.isNaN(n)) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || Number.isNaN(ms)) return '—'
  if (ms < 1) return '<1 ms'
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(2)} s`
}

export function formatClock(ts: number): string {
  if (!Number.isFinite(ts) || Math.abs(ts) > 8.64e15) return '—'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '—'
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`
}

export function formatIsoDate(ts: number | undefined, fallback = '—'): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || Math.abs(ts) > 8.64e15) return fallback
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString()
}

const MIME_LABELS: Array<[RegExp, string]> = [
  [/json/i, 'JSON'],
  [/html/i, 'HTML'],
  [/xml/i, 'XML'],
  [/javascript|ecmascript/i, 'JS'],
  [/css/i, 'CSS'],
  [/^image\//i, 'Image'],
  [/^font\/|woff|opentype/i, 'Font'],
  [/^text\//i, 'Text'],
  [/^video\/|^audio\//i, 'Media'],
  [/octet-stream/i, 'Binary'],
  [/x-www-form-urlencoded/i, 'Form']
]

export function mimeLabel(mime: string | undefined): string {
  if (!mime) return '—'
  for (const [re, label] of MIME_LABELS) if (re.test(mime)) return label
  return mime.split('/').pop() || mime
}

/** "just now", "5 min ago", "3 h ago", "2 d ago". */
export function formatAge(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}
