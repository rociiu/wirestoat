import { useMemo, useState, type ReactNode } from 'react'
import { compareResponses, diffHeaders, diffLines, tryParseJson, type CompareResult } from '@shared/diff'
import { formatBytes, formatDuration } from '@shared/format'
import { formatRawRequest } from '@shared/http'
import { useReplay } from '@/replayStore'
import { useTraffic } from '@/traffic'
import { useIntruder } from '@/intruderStore'
import { statusText } from '@/lib/requests'
import { Toggle } from '../network/parts'
import { describeSource, useSide, type SideData } from './sources'
import { SideBySide } from './SideBySide'
import { usePicker, type CompareSource } from './pickerStore'

const fmt = (v: unknown) => (v === undefined ? '—' : typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v))

function Delta({ value, unit }: { value: number; unit: 'bytes' | 'ms' }) {
  if (value === 0) return <span className="muted">no change</span>
  const text = unit === 'bytes' ? formatBytes(Math.abs(value)) : formatDuration(Math.abs(value))
  return <span className={value > 0 ? 'delta up' : 'delta down'}>{value > 0 ? '+' : '−'}{text}</span>
}

function Summary({ r }: { r: CompareResult }) {
  return (
    <div className="cmp-summary">
      <div className={`cmp-card${r.status.changed ? ' changed' : ''}`}>
        <div className="lbl">Status</div>
        <div className="val mono">{r.status.a} → {r.status.b}</div>
        <div className="muted small">{r.status.changed ? 'changed' : 'same'}</div>
      </div>
      <div className="cmp-card">
        <div className="lbl">Size</div>
        <div className="val mono">{formatBytes(r.size.a)} → {formatBytes(r.size.b)}</div>
        <div className="small"><Delta value={r.size.delta} unit="bytes" /></div>
      </div>
      <div className="cmp-card">
        <div className="lbl">Duration</div>
        <div className="val mono">{formatDuration(r.duration.a)} → {formatDuration(r.duration.b)}</div>
        <div className="small"><Delta value={r.duration.delta} unit="ms" /></div>
      </div>
    </div>
  )
}

function HeaderDiff({ r }: { r: CompareResult }) {
  const [all, setAll] = useState(false)
  const rows = all ? r.headers : r.headers.filter((h) => h.kind !== 'same')
  return (
    <section>
      <div className="sec-title">
        Headers · {r.headers.filter((h) => h.kind !== 'same').length} difference(s)
        <label className="check-sm" style={{ float: 'right', textTransform: 'none', letterSpacing: 0 }}>
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> show unchanged
        </label>
      </div>
      {rows.length === 0 ? (
        <div className="muted pad">Headers are identical.</div>
      ) : (
        <table className="kv selectable">
          <tbody>
            {rows.map((h) => (
              <tr key={h.name} className={`d-${h.kind}`}>
                <td className="k">{h.name}</td>
                <td className="v">
                  {h.kind === 'changed' && <><span className="old">{h.before}</span><br /><span className="new">{h.after}</span></>}
                  {h.kind === 'added' && <span className="new">{h.after}</span>}
                  {h.kind === 'removed' && <span className="old">{h.before}</span>}
                  {h.kind === 'same' && <span className="muted">{h.before}</span>}
                </td>
                <td className="a" style={{ opacity: 1 }}><span className={`tag ${h.kind}`}>{h.kind}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

function BodyDiff({ a, b, r }: { a: SideData; b: SideData; r: CompareResult }) {
  const bothJson = useMemo(() => tryParseJson(a.input.body).ok && tryParseJson(b.input.body).ok, [a.input.body, b.input.body])
  const [mode, setMode] = useState<'structure' | 'text'>('structure')
  const effective = bothJson ? mode : 'text'
  // Compute line diffs lazily only when Text diff mode is active.
  const textOps = useMemo(() => {
    if (effective !== 'text' || r.body.kind === 'unavailable') return []
    if (bothJson) {
      const pretty = (s: string) => JSON.stringify(JSON.parse(s), null, 2).split('\n')
      return diffLines(pretty(a.input.body), pretty(b.input.body))
    }
    return diffLines(a.input.body.split('\n'), b.input.body.split('\n'))
  }, [a.input.body, b.input.body, bothJson, effective, r.body.kind])

  return (
    <section>
      <div className="sec-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        Body
        <span className="grow" />
        {bothJson && (
          <span style={{ textTransform: 'none', letterSpacing: 0 }}>
            <Toggle value={mode} onChange={(v) => setMode(v as 'structure' | 'text')} options={[{ id: 'structure', label: 'JSON structure' }, { id: 'text', label: 'Text diff' }]} />
          </span>
        )}
      </div>
      {r.body.kind === 'unavailable' ? (
        <div className="notice">{r.body.reason}</div>
      ) : effective === 'structure' && r.body.kind === 'identical' ? (
        <div className="muted pad">Bodies are identical{bothJson ? ' (structurally)' : ''}.</div>
      ) : effective === 'structure' && r.body.kind === 'json' ? (
        <div className="json-changes selectable">
          {r.body.changes.map((c, i) => (
            <div key={i} className={`jc ${c.kind}`}>
              <div className="jp"><span className={`tag ${c.kind}`}>{c.kind}</span> <span className="mono">{c.path}</span></div>
              {c.kind !== 'added' && <div className="jv old"><span className="who">A</span> <span className="mono">{fmt(c.before)}</span></div>}
              {c.kind !== 'removed' && <div className="jv new"><span className="who">B</span> <span className="mono">{fmt(c.after)}</span></div>}
            </div>
          ))}
        </div>
      ) : textOps.every((o) => o.type === 'equal') ? (
        <div className="muted pad">Bodies are identical.</div>
      ) : (
        <SideBySide ops={textOps} leftLabel="A" rightLabel="B" />
      )}
    </section>
  )
}

function RequestDiff({ a, b }: { a: SideData; b: SideData }) {
  const ops = useMemo(() => diffLines(formatRawRequest(a.request!).split('\n'), formatRawRequest(b.request!).split('\n')), [a, b])
  const changed = ops.some((o) => o.type !== 'equal')
  const hd = diffHeaders(a.request!.headers, b.request!.headers).filter((h) => h.kind !== 'same')
  return (
    <section>
      <div className="sec-title">What changed in the request · {hd.length} header difference(s){a.request!.body !== b.request!.body ? ' · body differs' : ''}</div>
      {changed ? <SideBySide ops={ops} leftLabel="A request" rightLabel="B request" /> : <div className="muted pad">Requests are identical.</div>}
    </section>
  )
}

export function CompareView({ lead }: { lead?: ReactNode }) {
  const { a, b, setPair } = usePicker()
  const items = useReplay((s) => s.items)
  const requests = useTraffic((s) => s.version && s.map)
  const sa = useSide(a)
  const sb = useSide(b)
  void items
  void requests

  const result = useMemo(() => {
    if (sa?.status === 'ready' && sb?.status === 'ready') return compareResponses(sa.data.input, sb.data.input)
    return null
  }, [sa, sb])

  const all = useAllSources()
  const optionsFor = (current: CompareSource | null) => {
    const k = srcKey(current)
    if (!current || !k || all.some((s) => srcKey(s.src) === k)) return all
    return [{ src: current, label: describeSource(current) }, ...all]
  }
  const selectFor = (which: 'a' | 'b') => {
    const current = which === 'a' ? a : b
    const opts = optionsFor(current)
    const key = srcKey(current)
    const side = which.toUpperCase()
    const placeholder = `Choose ${side}…`
    return (
      <select
        className="select cmp-source"
        aria-label={`Response ${side}`}
        value={key}
        onChange={(e) => {
          const src = opts.find((s) => srcKey(s.src) === e.target.value)?.src ?? null
          setPair(which === 'a' ? src : a, which === 'b' ? src : b)
        }}
      >
        <option value="">{placeholder}</option>
        {opts.map((s) => <option key={srcKey(s.src)} value={srcKey(s.src)}>{s.label}</option>)}
      </select>
    )
  }

  return (
    <div className="compare-view">
      <div className="cmp-pick">
        {lead && <div className="rp-lead">{lead}</div>}
        <span className="who">A</span>{selectFor('a')}
        <button className="btn sm" onClick={() => setPair(b, a)} title="Swap A and B">⇄</button>
        <span className="who">B</span>{selectFor('b')}
      </div>
      <div className="pane-scroll">
        {!a || !b ? (
          <div className="panel-empty">
            <div>
              <p style={{ color: 'var(--text)', margin: '0 0 6px' }}>Pick two responses to compare</p>
              <p className="muted" style={{ margin: 0 }}>Use the selectors above, tick two attempts in Repeater history, or right-click a request in Traffic → <b>Compare With…</b></p>
            </div>
          </div>
        ) : (
          <>
            {[sa, sb].map((s, i) => s?.status === 'error' && <div key={i} className="notice err">{i === 0 ? 'A' : 'B'}: {s.error}</div>)}
            {(sa?.status === 'loading' || sb?.status === 'loading') && <div className="muted pad">Loading…</div>}
            {result && sa?.status === 'ready' && sb?.status === 'ready' && (
              <>
                <Summary r={result} />
                <BodyDiff a={sa.data} b={sb.data} r={result} />
                <HeaderDiff r={result} />
                {sa.data.request && sb.data.request && <RequestDiff a={sa.data} b={sb.data} />}
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}

const srcKey = (s: CompareSource | null) =>
  s ? (s.kind === 'attempt' ? `a:${s.replayId}:${s.attemptId}` : s.kind === 'intruder' ? `i:${s.resultId}` : `r:${s.id}`) : ''

/** Everything that can be compared: replay attempts, Intruder results, then recent captured requests. */
export function useAllSources(): Array<{ src: CompareSource; label: string }> {
  const items = useReplay((s) => s.items)
  const intruderVersion = useIntruder((s) => s.resultsVersion)
  const version = useTraffic((s) => s.version)
  return useMemo(() => {
    const out: Array<{ src: CompareSource; label: string }> = []
    for (const item of items)
      for (const a of item.attempts)
        if (a.response) out.push({ src: { kind: 'attempt', replayId: item.replay.id, attemptId: a.id }, label: `Repeater · ${item.replay.name} · Attempt ${a.number}${a.identity ? ` as ${a.identity.name}` : ''} (${a.response.status})` })
    for (const r of useIntruder.getState().results.slice(0, 200))
      if (r.response) out.push({ src: { kind: 'intruder', resultId: r.id }, label: `Intruder #${r.index + 1} · ${r.payload || '∅'} (${r.response.status})` })
    const { map, order } = useTraffic.getState()
    for (const id of order.slice(-300).reverse()) {
      const r = map.get(id)
      if (r?.response && r.finished) out.push({ src: { kind: 'request', id }, label: `Captured · ${r.method} ${r.path} (${statusText(r)})` })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, intruderVersion, version])
}

export { describeSource }
