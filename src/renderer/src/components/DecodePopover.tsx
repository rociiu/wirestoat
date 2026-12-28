import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { decodings, isDecodable, type DecodeResult } from '@shared/decode'
import { useUi } from '@/store'
import { useNet } from '@/netStore'
import { sendToDecoder } from '@/decoderStore'
import { copyText } from '@/lib/clipboard'
import { useOverlay } from './Menu'
import { Icon } from './Icon'

interface Pop {
  text: string
  x: number
  y: number
  options: DecodeResult[]
}

function selectionText(): { text: string; rect: DOMRect } | null {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
  const text = sel.toString()
  const node = sel.anchorNode
  // Ignore selections inside form fields — they have their own editing affordances.
  const el = node?.nodeType === 1 ? (node as Element) : node?.parentElement
  if (el?.closest('input, textarea, [contenteditable="true"]')) return null
  const rect = sel.getRangeAt(0).getBoundingClientRect()
  if (!rect.width && !rect.height) return null
  return { text, rect }
}

/**
 * A quick decode popover: select a token anywhere in Wirestoat's own UI (a body, a header value, a
 * table cell) and, if it looks encoded, offer JWT / Base64 / URL / Hex decoding inline, plus
 * Search Traffic and Open in Decoder. Selections in the native browser page use the page's own
 * right-click "Send to Decoder" instead.
 */
export function DecodePopover() {
  const [pop, setPop] = useState<Pop | null>(null)
  const [result, setResult] = useState<DecodeResult | null>(null)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const onUp = (e: MouseEvent) => {
      if ((e.target as Element)?.closest('.decode-pop')) return
      clearTimeout(timer)
      // Let the selection settle before reading it.
      timer = setTimeout(() => {
        const s = selectionText()
        if (!s || !isDecodable(s.text)) return setPop(null)
        setResult(null)
        setPop({ text: s.text.trim(), x: s.rect.left + s.rect.width / 2, y: s.rect.bottom + 6, options: decodings(s.text) })
      }, 0)
    }
    const onDown = (e: MouseEvent) => {
      clearTimeout(timer)
      if (!(e.target as Element)?.closest('.decode-pop')) setPop(null)
    }
    document.addEventListener('mouseup', onUp)
    document.addEventListener('mousedown', onDown, true)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPop(null)
    window.addEventListener('keydown', onKey)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('mouseup', onUp)
      document.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  if (!pop) return null
  return <Popover pop={pop} result={result} setResult={setResult} close={() => setPop(null)} />
}

function Popover({ pop, result, setResult, close }: { pop: Pop; result: DecodeResult | null; setResult: (r: DecodeResult | null) => void; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: pop.x, top: pop.y })
  useOverlay(true)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    setPos({
      left: Math.max(8, Math.min(pop.x - r.width / 2, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(pop.y, window.innerHeight - r.height - 8))
    })
  }, [pop, result])

  const pick = (o: DecodeResult) => {
    if (o.kind === 'jwt') return close(), sendToDecoder(pop.text)
    setResult(result?.kind === o.kind ? null : o)
  }
  const searchTraffic = () => {
    close()
    useNet.getState().setQuery(pop.text)
    useUi.getState().showWorkspace('traffic', 'requests')
  }

  return createPortal(
    <div className="decode-pop" ref={ref} style={{ left: pos.left, top: pos.top }} role="dialog" aria-label="Decode selection">
      <div className="dp-actions">
        {pop.options.map((o) => (
          <button key={o.kind} className={`dp-btn${result?.kind === o.kind ? ' on' : ''}`} onClick={() => pick(o)}>
            {o.label}
          </button>
        ))}
        <span className="dp-sep" />
        <button className="dp-btn" onClick={() => (copyText(pop.text, 'Copied'), close())} title="Copy selection">
          <Icon name="copy" size={11} />
        </button>
        <button className="dp-btn" onClick={searchTraffic} title="Search traffic for this value">
          <Icon name="search" size={11} />
        </button>
        <button className="dp-btn" onClick={() => (close(), sendToDecoder(pop.text))} title="Open in Decoder">
          Decoder
        </button>
      </div>
      {result && result.output !== null && (
        <div className="dp-result">
          <pre className="selectable">{result.output}</pre>
          <button className="btn sm ghost" onClick={() => copyText(result.output!, 'Decoded value copied')}>
            <Icon name="copy" size={11} /> Copy result
          </button>
        </div>
      )}
    </div>,
    document.body
  )
}
