import { modalFocus } from '@/lib/modalFocus'
import { useEffect, useMemo, useState } from 'react'
import { useUi } from '@/store'
import { useTraffic } from '@/traffic'
import { useOverlay } from '@/components/Menu'
import { usePicker } from './pickerStore'
import { useAllSources, describeSource } from './CompareView'

/** "Compare With…" — choose the other side for the request the user right-clicked. */
export function ComparePicker() {
  const { from, setPair, close } = usePicker()
  const showWorkspace = useUi((s) => s.showWorkspace)
  const sources = useAllSources()
  const [filter, setFilter] = useState('')
  useEffect(() => {
    if (from) setFilter('')
  }, [from])
  useOverlay(!!from)
  const fromReq = from?.kind === 'request' ? useTraffic.getState().map.get(from.id) : undefined

  const list = useMemo(() => {
    if (!from) return []
    const f = filter.toLowerCase()
    const same = (l: string) => (fromReq ? l.includes(fromReq.path) : false)
    return sources
      .filter((s) => JSON.stringify(s.src) !== JSON.stringify(from) && s.label.toLowerCase().includes(f))
      .sort((a, b) => Number(same(b.label)) - Number(same(a.label)))
      .slice(0, 80)
  }, [sources, filter, from, fromReq])

  if (!from) return null
  return (
    <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog" style={{ width: 460 }} ref={modalFocus} role="dialog" aria-modal="true" aria-label="Compare with">
        <h2>Compare with…</h2>
        <p className="muted small" style={{ margin: '0 0 8px' }}>A: {describeSource(from)}</p>
        <input className="input full" placeholder="Filter responses…" value={filter} onChange={(e) => setFilter(e.target.value)} data-initial-focus onKeyDown={(e) => e.key === 'Escape' && close()} />
        <div className="picker-list">
          {list.length === 0 && <div className="muted pad">Nothing to compare with yet. Send a Repeater request or browse more.</div>}
          {list.map((s, i) => (
            <button
              key={i}
              className="picker-item"
              onClick={() => {
                setPair(from, s.src)
                close()
                showWorkspace('compare')
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
        <div className="actions"><button className="btn" onClick={close}>Cancel</button></div>
      </div>
    </div>
  )
}
