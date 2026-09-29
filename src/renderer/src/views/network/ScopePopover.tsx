import { useEffect, useRef, useState } from 'react'
import { useUi } from '@/store'
import { Icon } from '@/components/Icon'

/** Scope editor: include / exclude host patterns for the open project. */
export function ScopePopover({ onClose }: { onClose: () => void }) {
  const { scope, setScope } = useUi()
  const [pattern, setPattern] = useState('')
  const [kind, setKind] = useState<'include' | 'exclude'>('include')
  const ref = useRef<HTMLDivElement>(null)
  const api = window.tracebit

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node) && !(e.target as HTMLElement).closest('.scope-btn')) onClose()
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [onClose])

  const add = () => {
    if (!pattern.trim()) return
    void api.scope.add(pattern, kind).then(setScope)
    setPattern('')
  }

  return (
    <div className="popover scope-pop" ref={ref}>
      <div className="pop-title">Scope</div>
      <p className="muted small">Requests whose host matches an include rule (and no exclude rule) are in scope. <code>*.example.com</code> also matches <code>example.com</code>.</p>
      <div className="scope-list">
        {scope.length === 0 && <div className="muted pad">No rules yet.</div>}
        {scope.map((r) => (
          <div key={r.id} className="scope-row">
            <input type="checkbox" checked={r.enabled} onChange={(e) => void api.scope.update({ ...r, enabled: e.target.checked }).then(setScope)} title="Enabled" />
            <span className={`kind ${r.kind}`}>{r.kind === 'include' ? '+' : '−'}</span>
            <span className="mono grow">{r.pattern}</span>
            <button className="icon-btn sm" onClick={() => void api.scope.remove(r.id).then(setScope)} aria-label="Remove rule">
              <Icon name="close" size={11} />
            </button>
          </div>
        ))}
      </div>
      <form
        className="scope-add"
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
      >
        <select className="select" value={kind} onChange={(e) => setKind(e.target.value as 'include' | 'exclude')}>
          <option value="include">+ Include</option>
          <option value="exclude">− Exclude</option>
        </select>
        <input className="input grow" value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="*.example.com" spellCheck={false} autoFocus />
        <button className="btn primary sm" type="submit" disabled={!pattern.trim()}>Add</button>
      </form>
    </div>
  )
}
