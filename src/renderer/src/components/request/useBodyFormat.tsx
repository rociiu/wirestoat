import { useLayoutEffect, useState } from 'react'
import { formatBodyText, splitEditorText, type BodyFormat } from './bodyFormat'

type Preview = { format: BodyFormat; text: string } | { error: string }

/** Formatting is local until the user edits the displayed body. */
export function useBodyFormat(value: string, resetKey: string, fullRequest = false) {
  const { head, body } = splitEditorText(value, fullRequest)
  const [preview, setPreview] = useState<Preview | null>(null)
  useLayoutEffect(() => setPreview(null), [body, resetKey])
  const formatted = preview && 'format' in preview ? preview : null
  const empty = !body.trim()

  const select = (format: BodyFormat | 'raw') => {
    if (format === 'raw') return setPreview(null)
    try {
      setPreview({ format, text: formatBodyText(body, format) })
    } catch (error) {
      setPreview({ error: error instanceof Error ? error.message : 'Cannot format this body.' })
    }
  }

  const edit = (text: string) => {
    // A header-only change must not commit the formatted body. Textareas normalize CRLF.
    if (formatted && fullRequest) {
      const next = splitEditorText(text, true)
      if (next.body === formatted.text.replace(/\r\n?/g, '\n')) return next.head + body
    }
    setPreview(null)
    return text
  }

  const controls = (
    <div className="body-format">
      {fullRequest && <span className="muted">Body</span>}
      <div className="seg" role="group" aria-label="Body format">
        {(['raw', 'json', 'xml'] as const).map((format) => {
          const active = format === (formatted?.format ?? 'raw')
          return (
            <button
              key={format}
              type="button"
              className={active ? 'on' : ''}
              aria-pressed={active}
              disabled={format !== 'raw' && empty}
              onClick={() => select(format)}
            >
              {format === 'raw' ? 'Raw' : format.toUpperCase()}
            </button>
          )
        })}
      </div>
      {preview && 'error' in preview && <span role="alert">{preview.error}</span>}
      {formatted && <span className="muted">Editing the body keeps this formatting.</span>}
    </div>
  )
  return { controls, text: formatted ? head + formatted.text : value, edit }
}

export function PartTextEditor({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const editor = useBodyFormat(value, '')
  return (
    <>
      {editor.controls}
      <textarea
        className="textarea mono"
        rows={Math.max(2, editor.text.split('\n', 10).length)}
        value={editor.text}
        placeholder="Part content…"
        spellCheck={false}
        onChange={(e) => onChange(editor.edit(e.target.value))}
      />
    </>
  )
}
