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
  const d = new Date(ts)
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`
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
