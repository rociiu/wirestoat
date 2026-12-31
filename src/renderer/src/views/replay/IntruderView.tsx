import { useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { clickableRowProps, useStableRowKeys } from '@/lib/a11y'
import type { IntruderResult } from '@shared/types'
import { formatRawRequest } from '@shared/http'
import { formatBytes, formatDuration, formatAge } from '@shared/format'
import { hasScope, isInScope } from '@shared/scope'
import { substitute } from '@shared/env'
import {
  addMark,
  ATTACK_MODES,
  clearMarkers,
  countPositions,
  generateCharRange,
  generateHexRange,
  generateNumbers,
  jobCount,
  MAX_CONCURRENCY,
  MAX_PAYLOADS,
  parsePayloads,
  PAYLOAD_PRESETS,
  PROCESSOR_KINDS,
  responseBodyFingerprint,
  summarizeResults,
  type AttackMode,
  type GrepExtractRule,
  type GrepMatchRule,
  type PayloadProcessor,
  type ProcessorKind
} from '@shared/intruder'
import { openComparePicker, usePicker } from '../compare/pickerStore'
import { useUi } from '@/store'
import { useReplay, createReplayFrom, ipcMessage } from '@/replayStore'
import { useIntruder } from '@/intruderStore'
import { useEnv } from '@/envStore'
import { useOast } from '@/oastStore'
import { useSequences } from '@/sequenceStore'
import { addToScope } from '@/lib/actions'
import { copyText } from '@/lib/clipboard'
import { randomId } from '@/lib/id'
import { Icon } from '@/components/Icon'
import { BodyView, HeadBlock } from '../network/parts'

/**
 * If nothing is marked yet, bracket a sensible default in the request line only:
 * the first query-string value, else a trailing path id like `/orders/1001`.
 */
function suggestMarker(raw: string): string {
  if (countPositions(raw) > 0) return raw
  const nl = raw.indexOf('\n')
  const line = nl === -1 ? raw : raw.slice(0, nl)
  const rest = nl === -1 ? '' : raw.slice(nl)
  let marked = line.replace(/([?&][^=&\s]+=)([^&\s#]+)/, (_m, lead, val) => `${lead}§${val}§`)
  if (marked === line) marked = line.replace(/\/([^/\s?]+)(\?\S*)?(\s+HTTP\/[\d.]+)?$/, (_m, seg, q = '', ver = '') => `/§${seg}§${q}${ver}`)
  return marked + rest
}

function statusClass(r: IntruderResult): string {
  if (r.error) return 's-err'
  const s = r.response?.status ?? 0
  return s >= 500 ? 's-5xx' : s >= 400 ? 's-4xx' : s >= 300 ? 's-3xx' : 's-2xx'
}

type SortKey = 'index' | 'payload' | 'status' | 'length' | 'hash' | 'time'

function PayloadListTools({
  index,
  text,
  processors,
  onAppend,
  onClear,
  onProcessors
}: {
  index: number
  text: string
  processors: PayloadProcessor[]
  onAppend: (lines: string[]) => void
  onClear: () => void
  onProcessors: (next: PayloadProcessor[]) => void
}) {
  const notify = useUi((s) => s.notify)
  const [genOpen, setGenOpen] = useState(false)
  const [genKind, setGenKind] = useState<'num' | 'hex' | 'char'>('num')
  const [fromVal, setFromVal] = useState('1')
  const [toVal, setToVal] = useState('50')
  const [stepVal, setStepVal] = useState('1')
  const [padVal, setPadVal] = useState('0')

  const loadFile = async () => {
    try {
      const res = await window.wirestoat.intruder.loadListFile()
      if (!res) return
      onAppend(res.lines)
      notify(`Loaded ${res.lines.length} lines from ${res.name}`)
    } catch (e) {
      notify(`Load file: ${ipcMessage(e)}`, 'error')
    }
  }

  const runGen = () => {
    let generated: string[] = []
    if (genKind === 'num') generated = generateNumbers(Number(fromVal) || 0, Number(toVal) || 0, Number(stepVal) || 1, Number(padVal) || 0)
    else if (genKind === 'hex') generated = generateHexRange(parseInt(fromVal, 16) || 0, parseInt(toVal, 16) || 0, Number(stepVal) || 1, Number(padVal) || 0)
    else generated = generateCharRange(fromVal || 'a', toVal || 'z')
    if (generated.length) onAppend(generated)
    setGenOpen(false)
  }

  const { keys: procKeys, removeKey: removeProcKey, appendKey: appendProcKey } = useStableRowKeys(processors.length)
  const addProc = (kind: ProcessorKind) => {
    const info = PROCESSOR_KINDS.find((p) => p.kind === kind)
    appendProcKey()
    onProcessors([...processors, { kind, ...(info?.needsArg ? { arg: '' } : {}) }])
  }

  return (
    <>
      <div className="in-tools">
        <select
          className="select sm"
          value=""
          onChange={(e) => {
            const preset = PAYLOAD_PRESETS.find((p) => p.id === e.target.value)
            if (preset) onAppend(preset.payloads)
            e.target.value = ''
          }}
          aria-label={`Add preset for position ${index + 1}`}
        >
          <option value="">Preset…</option>
          {PAYLOAD_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <button className="btn sm" onClick={() => void loadFile()} title="Load lines from a .txt file">
          Load .txt…
        </button>
        <button className={`btn sm${genOpen ? ' on' : ''}`} onClick={() => setGenOpen((v) => !v)} title="Generate a number, hex, or character sequence">
          Generate…
        </button>
        <select
          className="select sm"
          value=""
          aria-label="Add payload transform"
          onChange={(e) => {
            if (e.target.value) addProc(e.target.value as ProcessorKind)
            e.target.value = ''
          }}
        >
          <option value="">+ Transform…</option>
          {PROCESSOR_KINDS.map((p) => (
            <option key={p.kind} value={p.kind}>
              {p.label}
            </option>
          ))}
        </select>
        <span className="grow" />
        <button className="btn sm ghost" disabled={!text} onClick={onClear}>
          Clear
        </button>
      </div>

      {genOpen && (
        <div className="in-gen-box">
          <select
            className="select sm"
            value={genKind}
            onChange={(e) => {
              const k = e.target.value as 'num' | 'hex' | 'char'
              setGenKind(k)
              if (k === 'char') (setFromVal('a'), setToVal('z'))
              else if (k === 'hex') (setFromVal('0'), setToVal('ff'))
              else (setFromVal('1'), setToVal('50'))
            }}
          >
            <option value="num">Numbers</option>
            <option value="hex">Hex</option>
            <option value="char">Characters</option>
          </select>
          <input className="input sm mono" style={{ width: 62 }} value={fromVal} onChange={(e) => setFromVal(e.target.value)} placeholder="From" />
          <span className="muted small">to</span>
          <input className="input sm mono" style={{ width: 62 }} value={toVal} onChange={(e) => setToVal(e.target.value)} placeholder="To" />
          {genKind !== 'char' && (
            <>
              <span className="muted small">step</span>
              <input className="input sm mono" style={{ width: 48 }} value={stepVal} onChange={(e) => setStepVal(e.target.value)} />
              <span className="muted small">pad</span>
              <input className="input sm mono" style={{ width: 44 }} value={padVal} onChange={(e) => setPadVal(e.target.value)} />
            </>
          )}
          <button className="btn xs primary" onClick={runGen}>
            Add
          </button>
        </div>
      )}

      {processors.length > 0 && (
        <div className="in-procs">
          {processors.map((p, pi) => {
            const info = PROCESSOR_KINDS.find((k) => k.kind === p.kind)
            return (
              <span className="in-proc-chip" key={procKeys[pi]}>
                <span>{info?.label ?? p.kind}</span>
                {info?.needsArg && (
                  <input
                    className="input xs mono"
                    style={{ width: 64, height: 18, padding: '0 4px' }}
                    value={p.arg ?? ''}
                    placeholder={info.needsArg}
                    spellCheck={false}
                    onChange={(e) => onProcessors(processors.map((x, j) => (j === pi ? { ...x, arg: e.target.value } : x)))}
                  />
                )}
                <button
                  className="icon-btn xs"
                  aria-label="Remove transform"
                  onClick={() => {
                    removeProcKey(pi)
                    onProcessors(processors.filter((_, j) => j !== pi))
                  }}
                >
                  <Icon name="close" size={9} />
                </button>
              </span>
            )
          })}
        </div>
      )}
    </>
  )
}

/** Parameterized Request Runner (Intruder): Positions, Lists/Generators/Transforms, Grep Match/Extract, Sortable Results. */
export function IntruderView() {
  const projectId = useUi((s) => s.project?.id)
  const scope = useUi((s) => s.scope)
  const showWorkspace = useUi((s) => s.showWorkspace)
  const env = useEnv((s) => s.vars)
  const oastBase = useOast((s) => s.config.baseDomain)
  const sequences = useSequences((s) => s.sequences)
  const {
    replayId,
    draft,
    draftReplayId,
    setDraft,
    initDraftFor,
    clearRun,
    running,
    results,
    resultsVersion,
    total,
    selectedId,
    error,
    start,
    stop,
    select,
    loadedRunId,
    loadedRunName,
    runs,
    openRun,
    deleteRun
  } = useIntruder()
  const item = useReplay((s) => s.items.find((i) => i.replay.id === replayId))

  const { template, baseUrl: draftBaseUrl, mode, payloadTexts, processors, grepMatch, grepExtract, showGrep, encode, delayMs, concurrency, parallelBurst, preRequestSequenceId } = draft
  const setTemplate = (v: string) => setDraft({ template: v })
  const setMode = (v: AttackMode) => setDraft({ mode: v })
  const setPayloadTexts = (fn: string[] | ((prev: string[]) => string[])) =>
    setDraft((prev) => ({ ...prev, payloadTexts: typeof fn === 'function' ? fn(prev.payloadTexts) : fn }))
  const setProcessors = (fn: PayloadProcessor[][] | ((prev: PayloadProcessor[][]) => PayloadProcessor[][])) =>
    setDraft((prev) => ({ ...prev, processors: typeof fn === 'function' ? fn(prev.processors) : fn }))
  const setGrepMatch = (v: GrepMatchRule[]) => setDraft({ grepMatch: v })
  const setGrepExtract = (v: GrepExtractRule[]) => setDraft({ grepExtract: v })
  const setShowGrep = (fn: boolean | ((v: boolean) => boolean)) =>
    setDraft((prev) => ({ ...prev, showGrep: typeof fn === 'function' ? fn(prev.showGrep) : fn }))
  const setEncode = (v: boolean) => setDraft({ encode: v })
  const setDelayMs = (v: number) =>
    setDraft({ delayMs: Number.isFinite(v) ? Math.max(0, Math.min(5000, Math.round(v))) : 0 })
  const setConcurrency = (v: number) => setDraft({ concurrency: Math.max(1, Math.min(MAX_CONCURRENCY, Math.round(v) || 1)) })
  const setParallelBurst = (v: boolean) => setDraft({ parallelBurst: v })

  const setComparePair = usePicker((s) => s.setPair)
  const [checkedCompare, setCheckedCompare] = useState<string[]>([])
  const [pretty, setPretty] = useState(true)
  const [showHistory, setShowHistory] = useState(false)
  const [resultFilter, setResultFilter] = useState('')
  const [onlyAnomalies, setOnlyAnomalies] = useState(false)
  const [sortBy, setSortBy] = useState<SortKey>('index')
  const [sortDir, setSortDir] = useState<1 | -1>(1)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const tableWrapRef = useRef<HTMLDivElement>(null)
  const [sel, setSel] = useState<[number, number]>([0, 0])

  useEffect(() => {
    void useIntruder.getState().loadRuns()
  }, [projectId])

  useEffect(() => {
    if (item && replayId && draftReplayId !== replayId && !loadedRunId) {
      initDraftFor(replayId, suggestMarker(formatRawRequest(item.draft)), item.draft.url)
    }
  }, [item, replayId, draftReplayId, loadedRunId, initDraftFor])

  const baseUrl = draftBaseUrl || item?.draft.url || ''
  const positions = countPositions(template)

  useEffect(() => {
    if (mode === 'sniper') return
    setPayloadTexts((prev) => {
      if (prev.length === positions) return prev
      const next = prev.slice(0, Math.max(1, positions))
      while (next.length < positions) next.push('')
      return next
    })
    setProcessors((prev) => {
      if (prev.length === positions) return prev
      const next = prev.slice(0, Math.max(1, positions))
      while (next.length < positions) next.push([])
      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positions, mode])

  const perPosition = mode !== 'sniper' && positions > 1
  const lists = useMemo(() => payloadTexts.map((t) => parsePayloads(t)), [payloadTexts])
  const planned = jobCount(mode, positions, lists)
  const summary = useMemo(() => summarizeResults(results), [results, resultsVersion])
  const fingerprints = useMemo(() => {
    const m = new Map<string, string>()
    for (const r of results) m.set(r.id, responseBodyFingerprint(r.response))
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results, resultsVersion])
  const selected = results.find((r) => r.id === selectedId)

  const visibleResults = useMemo(() => {
    const q = resultFilter.trim().toLowerCase()
    const filtered = results.filter((r) => {
      if (onlyAnomalies && !summary.anomalies.has(r.id)) return false
      if (!q) return true
      const status = String(r.response?.status ?? r.error ?? '')
      const ext = Object.values(r.grepExtracts ?? {}).join(' ')
      return `${r.payload} ${status} ${ext}`.toLowerCase().includes(q)
    })
    return filtered.slice().sort((a, b) => {
      let cmp = 0
      if (sortBy === 'index') cmp = a.index - b.index
      else if (sortBy === 'payload') cmp = a.payload.localeCompare(b.payload)
      else if (sortBy === 'status') cmp = (a.response?.status ?? -1) - (b.response?.status ?? -1)
      else if (sortBy === 'length') cmp = (a.response?.size ?? -1) - (b.response?.size ?? -1)
      else if (sortBy === 'hash') cmp = (fingerprints.get(a.id) ?? '').localeCompare(fingerprints.get(b.id) ?? '')
      else if (sortBy === 'time') cmp = a.durationMs - b.durationMs
      return cmp * sortDir
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results, resultsVersion, resultFilter, onlyAnomalies, summary.anomalies, sortBy, sortDir, fingerprints])

  const rowVirtualizer = useVirtualizer({
    count: visibleResults.length,
    getScrollElement: () => tableWrapRef.current,
    estimateSize: () => 26,
    overscan: 15
  })
  const virtualRows = rowVirtualizer.getVirtualItems()
  const topPad = virtualRows.length ? virtualRows[0].start : 0
  const bottomPad = virtualRows.length ? rowVirtualizer.getTotalSize() - virtualRows[virtualRows.length - 1].end : 0

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) setSortDir((d) => (d === 1 ? -1 : 1))
    else (setSortBy(key), setSortDir(1))
  }

  const checkUrl = useMemo(() => {
    const map = new Map(env.filter((v) => v.enabled).map((v) => [v.name, v.value]))
    if (!map.has('oast') && oastBase) {
      map.set('oast', /^https?:\/\//i.test(oastBase) ? `${oastBase}/preview` : `preview.${oastBase}`)
    }
    return substitute(baseUrl, map, new Set())
  }, [baseUrl, env, oastBase])
  const host = useMemo(() => {
    try {
      return new URL(checkUrl).host
    } catch {
      return null
    }
  }, [checkUrl])
  const blocked = !host ? 'url' : !hasScope(scope) ? 'noscope' : !isInScope(scope, checkUrl) ? 'outscope' : null

  const mark = () => {
    const [a, b] = sel
    if (a !== b) setTemplate(addMark(template, a, b))
  }
  const setPayloadText = (i: number, text: string) => setPayloadTexts((prev) => prev.map((t, j) => (j === i ? text : t)))
  const appendLines = (i: number, lines: string[]) =>
    setPayloadText(i, (payloadTexts[i]?.trim() ? `${payloadTexts[i].replace(/\n*$/, '')}\n` : '') + lines.join('\n'))
  const setPosProcessors = (i: number, next: PayloadProcessor[]) =>
    setProcessors((prev) => {
      const copy = prev.slice()
      while (copy.length <= i) copy.push([])
      copy[i] = next
      return copy
    })

  const canStart = !blocked && positions >= 1 && planned > 0 && !running
  const run = () =>
    void start(replayId ?? '', {
      rawTemplate: template,
      baseUrl,
      mode,
      lists,
      encode,
      delayMs,
      concurrency,
      parallelBurst,
      ...(preRequestSequenceId ? { preRequestSequenceId } : {}),
      processors: processors.some((p) => p.length > 0) ? processors : undefined,
      grepMatch: grepMatch.filter((g) => g.pattern.trim()),
      grepExtract: grepExtract.filter((g) => g.pattern.trim())
    })
  const validChecked = checkedCompare.filter((cid) => results.some((r) => r.id === cid && r.response))
  const toggleCheckCompare = (cid: string) =>
    setCheckedCompare((prev) => (prev.includes(cid) ? prev.filter((x) => x !== cid) : [...prev.filter((x) => results.some((r) => r.id === x)), cid].slice(-2)))
  const compareChecked = () => {
    if (validChecked.length !== 2) return
    setComparePair({ kind: 'intruder', resultId: validChecked[0] }, { kind: 'intruder', resultId: validChecked[1] })
    showWorkspace('compare')
  }
  const newAttack = () => {
    clearRun(true)
    if (item && replayId) {
      initDraftFor(replayId, suggestMarker(formatRawRequest(item.draft)), item.draft.url)
    } else {
      setDraft((prev) => ({ ...prev, payloadTexts: [''], processors: [[]] }))
    }
  }
  const done = results.length
  const pct = total ? Math.round((done / total) * 100) : 0
  const activeMatchRules = grepMatch.filter((g) => g.pattern.trim())
  const activeExtractRules = grepExtract.filter((g) => g.pattern.trim())

  const historyDrawer = showHistory && (
    <div className="in-history">
      {runs.length === 0 ? (
        <span className="muted small pad">No saved runs yet. Completed and stopped runs are kept here.</span>
      ) : (
        runs.map((r) => (
          <div key={r.id} className={`in-history-row${r.id === loadedRunId ? ' selected' : ''}`}>
            <button className="in-history-open" onClick={() => void openRun(r.id)} title="Open this run">
              <span className="mono grow">{r.name}</span>
              <span className="tag">{r.mode}</span>
              <span className="muted small">
                {r.count} req{r.status === 'stopped' ? ' · stopped' : ''}
              </span>
              <span className="muted small">{formatAge(r.createdAt)}</span>
            </button>
            <button className="icon-btn sm" title="Delete run" onClick={() => void deleteRun(r.id)}>
              <Icon name="trash" size={12} />
            </button>
          </div>
        ))
      )}
    </div>
  )

  if (!item && !loadedRunId && !template) {
    return (
      <div className="intruder-view">
        <div className="view-head">
          <h2>Intruder</h2>
          <span className="grow" />
          <button className={`btn sm ghost${showHistory ? ' active' : ''}`} onClick={() => setShowHistory((v) => !v)} title="Past runs">
            <Icon name="list" size={12} /> History{runs.length ? ` (${runs.length})` : ''}
          </button>
        </div>
        {historyDrawer}
        <div className="empty">
          Send a request to Intruder first. Right-click a request in Traffic and choose <b>Send to Intruder</b>, or open a Repeater tab and press <b>Intruder…</b>.
          <div style={{ marginTop: 12, display: 'flex', gap: 8, justifyContent: 'center' }}>
            <button className="btn sm" onClick={() => showWorkspace('replay', 'requests')}>
              Go to Repeater
            </button>
            {runs.length > 0 && (
              <button className="btn sm ghost" onClick={() => setShowHistory(true)}>
                View {runs.length} saved run{runs.length === 1 ? '' : 's'}
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  const whyDisabled = blocked
    ? 'Fix scope / URL and mark a position'
    : positions < 1
      ? 'Mark at least one position'
      : planned < 1
        ? 'Add payloads'
        : 'Start run'

  const sortArrow = (k: SortKey) => (sortBy === k ? (sortDir === 1 ? ' ↑' : ' ↓') : '')
  const runTitle = item?.replay.name ?? loadedRunName ?? host ?? 'Saved request'

  return (
    <div className="intruder-view">
      <div className="view-head">
        <h2>Intruder</h2>
        <span className="muted">{runTitle}</span>
        <span className="grow" />
        <button className={`btn sm ghost${showHistory ? ' active' : ''}`} onClick={() => setShowHistory((v) => !v)} title="Past runs">
          <Icon name="list" size={12} /> History{runs.length ? ` (${runs.length})` : ''}
        </button>
        {running ? (
          <button className="btn danger sm" onClick={stop}>
            <Icon name="stop" size={12} /> Stop
          </button>
        ) : (
          <button className="btn primary sm" disabled={!canStart} onClick={run} title={whyDisabled}>
            <Icon name="send" size={12} /> Start run
          </button>
        )}
        {(running || done > 0) && (
          <div className="in-progress" title={`${done} of ${total}`}>
            <div className="in-bar">
              <div className="in-bar-fill" style={{ width: `${pct}%` }} />
            </div>
            <span className="muted small">
              {done} / {total}
            </span>
          </div>
        )}
      </div>

      {historyDrawer}

      {loadedRunId && (
        <div className="in-loaded">
          <span className="grow">Viewing a saved run. Editing the request or payloads and starting will launch a new run.</span>
          <button className="btn sm" onClick={newAttack}>
            New run from this request
          </button>
        </div>
      )}

      <div className="in-page">
        <div className="in-config">
          <section className="in-step">
            <div className="in-label">
              <span>Request &amp; positions</span>
              <span className={`in-pos ${positions >= 1 ? 'ok' : 'warn'}`}>
                {positions === 0 ? 'select text, then Mark' : `${positions} position${positions === 1 ? '' : 's'}`}
              </span>
            </div>
            <textarea
              ref={taRef}
              className="textarea mono in-template"
              value={template}
              spellCheck={false}
              onChange={(e) => setTemplate(e.target.value)}
              onSelect={(e) => setSel([e.currentTarget.selectionStart, e.currentTarget.selectionEnd])}
              aria-label="Request template"
            />
            <div className="in-tools">
              <button className="btn sm" disabled={sel[0] === sel[1]} onClick={mark} title="Wrap the selected text as an insertion point">
                Mark selection §
              </button>
              <button className="btn sm ghost" disabled={positions === 0} onClick={() => setTemplate(clearMarkers(template))}>
                Clear positions
              </button>
              <span className="grow" />
              <label className="check-sm" title="How inputs map onto the marked positions">
                Mode
                <select className="select sm" value={mode} onChange={(e) => setMode(e.target.value as AttackMode)} aria-label="Attack mode">
                  {ATTACK_MODES.map((m) => (
                    <option key={m.id} value={m.id} title={m.hint}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="muted small in-mode-hint">
              {ATTACK_MODES.find((m) => m.id === mode)?.hint}
              {positions >= 1 && (
                <>
                  {' '}
                  · {planned.toLocaleString()} request{planned === 1 ? '' : 's'}
                  {planned > MAX_PAYLOADS ? ` (capped at ${MAX_PAYLOADS})` : ''}
                </>
              )}
            </div>
          </section>

          {perPosition ? (
            Array.from({ length: positions }, (_, i) => (
              <section className="in-step" key={i}>
                <div className="in-label">
                  <span>Inputs · position {i + 1}</span>
                  <span className="muted">
                    {lists[i]?.length ?? 0} item{(lists[i]?.length ?? 0) === 1 ? '' : 's'}
                  </span>
                </div>
                <textarea
                  className="textarea mono in-payloads"
                  value={payloadTexts[i] ?? ''}
                  spellCheck={false}
                  onChange={(e) => setPayloadText(i, e.target.value)}
                  placeholder="One value per line"
                  aria-label={`Payloads for position ${i + 1}`}
                />
                <PayloadListTools
                  index={i}
                  text={payloadTexts[i] ?? ''}
                  processors={processors[i] ?? []}
                  onAppend={(lines) => appendLines(i, lines)}
                  onClear={() => setPayloadText(i, '')}
                  onProcessors={(next) => setPosProcessors(i, next)}
                />
              </section>
            ))
          ) : (
            <section className="in-step">
              <div className="in-label">
                <span>Inputs</span>
                <span className="muted">
                  {lists[0]?.length ?? 0} item{(lists[0]?.length ?? 0) === 1 ? '' : 's'}
                </span>
              </div>
              <textarea
                className="textarea mono in-payloads"
                value={payloadTexts[0] ?? ''}
                spellCheck={false}
                onChange={(e) => setPayloadText(0, e.target.value)}
                placeholder="One value per line"
                aria-label="Payloads"
              />
              <PayloadListTools
                index={0}
                text={payloadTexts[0] ?? ''}
                processors={processors[0] ?? []}
                onAppend={(lines) => appendLines(0, lines)}
                onClear={() => setPayloadText(0, '')}
                onProcessors={(next) => setPosProcessors(0, next)}
              />
            </section>
          )}

          <section className="in-step">
            <div className="in-label">
              <span>Options &amp; Grep</span>
              <button className="btn xs ghost" onClick={() => setShowGrep((v) => !v)}>
                {showGrep ? 'Hide' : 'Show'} Grep ({grepMatch.length + grepExtract.length})
              </button>
            </div>
            <div className="in-opts">
              <label className="check-sm" title="URL-encode each value before inserting it">
                <input type="checkbox" checked={encode} onChange={(e) => setEncode(e.target.checked)} /> URL-encode
              </label>
              <label className="check-sm" title="Concurrent worker threads (1–20)">
                Workers
                <input
                  className="input sm in-delay"
                  style={{ width: 52 }}
                  type="number"
                  min={1}
                  max={MAX_CONCURRENCY}
                  value={concurrency}
                  onChange={(e) => setConcurrency(Number(e.target.value))}
                />
              </label>
              <label className="check-sm" title="Fire synchronized waves of concurrent requests (for concurrency / race-condition testing)">
                <input type="checkbox" checked={parallelBurst} onChange={(e) => setParallelBurst(e.target.checked)} /> Parallel burst
              </label>
              <label className="check-sm" title="Pause between requests / waves (politeness / rate limiting)">
                Delay
                <input className="input sm in-delay" type="number" min={0} max={5000} step={50} value={delayMs} onChange={(e) => setDelayMs(Number(e.target.value))} /> ms
              </label>
              {sequences.length > 0 && (
                <label className="check-sm" title="Run an Automate sequence before each request to refresh CSRF/nonce variables">
                  Before each
                  <select className="select sm" value={preRequestSequenceId} onChange={(e) => setDraft({ preRequestSequenceId: e.target.value })}>
                    <option value="">No macro</option>
                    {sequences.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            {showGrep && (
              <div className="in-grep-panel">
                <div className="id-subhead">
                  <span className="muted small">Grep Match (flag matching responses)</span>
                  <button
                    className="btn xs ghost"
                    onClick={() => setGrepMatch([...grepMatch, { id: randomId(), label: `Match ${grepMatch.length + 1}`, pattern: '', regex: false, ignoreCase: true }])}
                  >
                    <Icon name="plus" size={10} /> Add match
                  </button>
                </div>
                {grepMatch.map((g, gi) => (
                  <div className="rule-action" key={g.id}>
                    <input
                      className="input sm"
                      style={{ width: 85, flex: 'none' }}
                      value={g.label}
                      placeholder="Label"
                      onChange={(e) => setGrepMatch(grepMatch.map((x, j) => (j === gi ? { ...x, label: e.target.value } : x)))}
                    />
                    <input
                      className="input sm mono grow"
                      value={g.pattern}
                      placeholder="Text or regex…"
                      spellCheck={false}
                      onChange={(e) => setGrepMatch(grepMatch.map((x, j) => (j === gi ? { ...x, pattern: e.target.value } : x)))}
                    />
                    <label className="check-sm" title="Regular expression">
                      <input type="checkbox" checked={!!g.regex} onChange={(e) => setGrepMatch(grepMatch.map((x, j) => (j === gi ? { ...x, regex: e.target.checked } : x)))} /> Re
                    </label>
                    <button className="icon-btn sm" onClick={() => setGrepMatch(grepMatch.filter((_, j) => j !== gi))}>
                      <Icon name="close" size={11} />
                    </button>
                  </div>
                ))}

                <div className="id-subhead">
                  <span className="muted small">Grep Extract (capture group 1 into a result column)</span>
                  <button
                    className="btn xs ghost"
                    onClick={() => setGrepExtract([...grepExtract, { id: randomId(), label: `Extract ${grepExtract.length + 1}`, pattern: '' }])}
                  >
                    <Icon name="plus" size={10} /> Add extract
                  </button>
                </div>
                {grepExtract.map((g, gi) => (
                  <div className="rule-action" key={g.id}>
                    <input
                      className="input sm"
                      style={{ width: 85, flex: 'none' }}
                      value={g.label}
                      placeholder="Column"
                      onChange={(e) => setGrepExtract(grepExtract.map((x, j) => (j === gi ? { ...x, label: e.target.value } : x)))}
                    />
                    <input
                      className="input sm mono grow"
                      value={g.pattern}
                      placeholder='e.g. "email":"([^"]+)"'
                      spellCheck={false}
                      onChange={(e) => setGrepExtract(grepExtract.map((x, j) => (j === gi ? { ...x, pattern: e.target.value } : x)))}
                    />
                    <button className="icon-btn sm" onClick={() => setGrepExtract(grepExtract.filter((_, j) => j !== gi))}>
                      <Icon name="close" size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {blocked && blocked !== 'url' && (
            <div className="scope-warning">
              <span className="grow">
                {blocked === 'noscope' ? 'No scope is set.' : `${host} is outside the project scope.`} Intruder sends many requests, so it only runs against in-scope hosts.
              </span>
              {host && (
                <button className="btn sm" onClick={() => addToScope(host)}>
                  Add {host}
                </button>
              )}
            </div>
          )}
          {blocked === 'url' && (
            <div className="scope-warning">
              <span className="grow">Enter a valid URL in the request first.</span>
            </div>
          )}
          {error && !running && (
            <div className="scope-warning">
              <span className="grow">{error}</span>
            </div>
          )}
        </div>

        <div className="in-results">
          {results.length === 0 ? (
            <div className="empty">
              <div className="muted">
                Results appear here as the run progresses. Rows that stand out — a different status, a one-of-a-kind length, or an unusually slow response — are highlighted.
              </div>
            </div>
          ) : (
            <>
              <div className="in-res-bar">
                <input
                  className="input sm grow"
                  value={resultFilter}
                  placeholder="Filter results by input, status, or extracted value…"
                  spellCheck={false}
                  onChange={(e) => setResultFilter(e.target.value)}
                />
                <label className="check-sm">
                  <input type="checkbox" checked={onlyAnomalies} onChange={(e) => setOnlyAnomalies(e.target.checked)} />
                  Differences only ({summary.anomalies.size})
                </label>
                {summary.uniqueHashes > 0 && (
                  <span className="muted small" title="Distinct response body hashes observed">
                    {summary.uniqueHashes} hash{summary.uniqueHashes === 1 ? '' : 'es'}
                  </span>
                )}
                <button className="btn xs" disabled={validChecked.length !== 2} onClick={compareChecked} title="Tick two result rows to diff them in Comparer">
                  Compare ({validChecked.length}/2)
                </button>
                <span className="muted small">
                  {visibleResults.length} / {results.length}
                </span>
              </div>
              <div className="in-table-wrap" ref={tableWrapRef}>
                <table className="in-table">
                  <thead>
                    <tr>
                      <th style={{ width: 22 }} />
                      <th className="sortable" onClick={() => toggleSort('index')}>#{sortArrow('index')}</th>
                      <th className="sortable" onClick={() => toggleSort('payload')}>Input{sortArrow('payload')}</th>
                      <th className="sortable" onClick={() => toggleSort('status')}>Status{sortArrow('status')}</th>
                      <th className="sortable" onClick={() => toggleSort('length')}>Length{sortArrow('length')}</th>
                      <th className="sortable" onClick={() => toggleSort('hash')}>Hash{sortArrow('hash')}</th>
                      <th className="sortable" onClick={() => toggleSort('time')}>Time{sortArrow('time')}</th>
                      {activeMatchRules.map((g) => (
                        <th key={g.id}>{g.label || 'Match'}</th>
                      ))}
                      {activeExtractRules.map((g) => (
                        <th key={g.id}>{g.label || 'Extract'}</th>
                      ))}
                      <th>Difference</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topPad > 0 && (
                      <tr aria-hidden="true">
                        <td colSpan={8 + activeMatchRules.length + activeExtractRules.length} style={{ height: topPad, padding: 0, border: 0 }} />
                      </tr>
                    )}
                    {virtualRows.map((vr) => {
                      const r = visibleResults[vr.index]
                      const fp = fingerprints.get(r.id) ?? ''
                      return (
                        <tr key={r.id} className={`${statusClass(r)}${r.id === selectedId ? ' selected' : ''}${summary.anomalies.has(r.id) ? ' anomaly' : ''}`} onClick={() => select(r.id)} {...clickableRowProps(() => select(r.id))}>
                          <td onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              disabled={!r.response}
                              checked={checkedCompare.includes(r.id)}
                              onChange={() => toggleCheckCompare(r.id)}
                              aria-label={`Select row ${r.index + 1} for compare`}
                            />
                          </td>
                          <td className="in-idx">{r.index + 1}</td>
                          <td className="in-payload mono" title={r.payload}>
                            {r.payload || '∅'}
                          </td>
                          <td className="in-status">{r.error ? 'ERR' : r.response?.status}</td>
                          <td className="in-len">{r.response ? formatBytes(r.response.size) : ''}</td>
                          <td className="mono small muted" title={r.response?.bodyHash ?? fp}>{fp || '—'}</td>
                          <td className="in-time">{formatDuration(r.durationMs)}</td>
                          {activeMatchRules.map((g) => (
                            <td key={g.id}>{r.grepMatches?.[g.id] ? <span className="badge in">✓</span> : <span className="muted">—</span>}</td>
                          ))}
                          {activeExtractRules.map((g) => (
                            <td key={g.id} className="mono small" title={r.grepExtracts?.[g.id] ?? ''}>
                              {(r.grepExtracts?.[g.id] ?? '—').slice(0, 40)}
                            </td>
                          ))}
                          <td className="in-diff">{summary.anomalies.has(r.id) && <span className="diff-dot">{(summary.reasons.get(r.id) ?? []).join(', ')}</span>}</td>
                        </tr>
                      )
                    })}
                    {bottomPad > 0 && (
                      <tr aria-hidden="true">
                        <td colSpan={8 + activeMatchRules.length + activeExtractRules.length} style={{ height: bottomPad, padding: 0, border: 0 }} />
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="in-detail">
                {selected ? (
                  <>
                    <div className="in-detail-head">
                      <span className="mono grow" title={selected.payload}>
                        Input: {selected.payload || '∅'}
                      </span>
                      <button className="btn sm ghost" onClick={() => copyText(selected.payload, 'Input copied')}>
                        <Icon name="copy" size={11} /> Input
                      </button>
                      {selected.response && (
                        <button
                          className="btn sm ghost"
                          onClick={() => openComparePicker({ kind: 'intruder', resultId: selected.id })}
                          title="Compare this response against another request, attempt, or Intruder result"
                        >
                          <Icon name="diff" size={11} /> Compare…
                        </button>
                      )}
                      <button className="btn sm" onClick={() => void createReplayFrom(selected.request, `Intruder: ${selected.payload || 'empty'}`)} title="Open this exact request as a Repeater tab">
                        <Icon name="send" size={11} /> Send to Repeater
                      </button>
                    </div>
                    {selected.error ? (
                      <div className="scope-warning">
                        <span className="grow">{selected.error}</span>
                      </div>
                    ) : selected.response ? (
                      <>
                        <HeadBlock text={`${selected.response.status} ${selected.response.statusText} · ${formatBytes(selected.response.size)} · ${formatDuration(selected.durationMs)}`} />
                        <BodyView text={selected.response.body} bodyBase64={selected.response.bodyBase64} mime={selected.response.mimeType} pretty={pretty} onPretty={setPretty} />
                      </>
                    ) : (
                      <div className="muted pad">No response.</div>
                    )}
                  </>
                ) : (
                  <div className="muted pad">Select a row to see its response.</div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
