import { WrappingInput } from '@/components/WrappingInput'
import { useStableRowKeys } from '@/lib/a11y'
import { useMemo, useState } from 'react'
import type { Extraction, Sequence, SequenceOptions, SequenceRunRecord, SequenceStep } from '@shared/types'
import { EXTRACTION_SOURCES, MAX_STEPS, unresolvedVars } from '@shared/sequence'
import { formatAge, formatBytes, formatDuration } from '@shared/format'
import { useUi } from '@/store'
import { useEnv } from '@/envStore'
import { useOast } from '@/oastStore'
import { useReplay, createReplayFrom } from '@/replayStore'
import { useSequences } from '@/sequenceStore'
import { randomId } from '@/lib/id'
import { methodClass } from '@/lib/requests'
import { Icon } from '@/components/Icon'
import { RequestFields } from '@/components/request/RequestFields'
import { BodyView, HeadBlock } from '../network/parts'

const blankStep = (n: number): SequenceStep => ({
  id: randomId(),
  name: `Step ${n}`,
  request: { method: 'GET', url: 'https://', headers: [], body: '' },
  extractions: []
})

/** Automate: an ordered chain of requests that passes extracted values & cookies forward via {{vars}}. */
export function SequencesView() {
  const {
    sequences,
    runs,
    activeId,
    select,
    create,
    rename,
    setSteps,
    setOptions,
    remove,
    run,
    stop,
    viewRun,
    deleteRun,
    exportVarsToEnv,
    running,
    runningSequenceId,
    resultsSequenceId,
    results,
    vars,
    error
  } = useSequences()
  const seq = sequences.find((s) => s.id === activeId)
  const seqRuns = useMemo(() => (seq ? runs.filter((r) => r.sequenceId === seq.id) : []), [runs, seq])
  const visibleResults = seq && resultsSequenceId === seq.id ? results : []
  const visibleVars = seq && resultsSequenceId === seq.id ? vars : {}
  const seqRunning = running && runningSequenceId === seq?.id

  return (
    <div className="seq-view">
      <div className="seq-list">
        <div className="seq-list-head">
          <span className="grow">Sequences</span>
          <button className="btn xs" onClick={() => void create()}>
            <Icon name="plus" size={11} /> New
          </button>
        </div>
        {sequences.length === 0 ? (
          <div className="muted small pad">
            No sequences yet. A sequence chains requests — fetch a token, log in, refresh a session — passing cookies and extracted values forward.
          </div>
        ) : (
          sequences.map((s) => (
            <button key={s.id} className={`seq-item${s.id === activeId ? ' selected' : ''}`} onClick={() => select(s.id)}>
              <span className="grow ellipsis">{s.name}</span>
              <span className="muted small">{s.steps.length}</span>
            </button>
          ))
        )}
      </div>
      {seq ? (
        <SequenceEditor
          key={seq.id}
          seq={seq}
          runs={seqRuns}
          running={seqRunning}
          anyRunning={running}
          results={visibleResults}
          vars={visibleVars}
          error={resultsSequenceId === seq.id ? error : null}
          onRename={rename}
          onSteps={setSteps}
          onOptions={setOptions}
          onRemove={remove}
          onRun={run}
          onStop={stop}
          onViewRun={viewRun}
          onDeleteRun={deleteRun}
          onExportVars={exportVarsToEnv}
        />
      ) : (
        <div className="empty">Select or create a sequence.</div>
      )}
    </div>
  )
}

function SequenceEditor({
  seq,
  runs,
  running,
  anyRunning,
  results,
  vars,
  error,
  onRename,
  onSteps,
  onOptions,
  onRemove,
  onRun,
  onStop,
  onViewRun,
  onDeleteRun,
  onExportVars
}: {
  seq: Sequence
  runs: SequenceRunRecord[]
  running: boolean
  anyRunning: boolean
  results: import('@shared/types').SequenceStepResult[]
  vars: Record<string, string>
  error: string | null
  onRename: (id: string, name: string) => void
  onSteps: (id: string, steps: SequenceStep[]) => void
  onOptions: (id: string, options: SequenceOptions) => void
  onRemove: (id: string) => Promise<void>
  onRun: (id: string) => Promise<void>
  onStop: () => void
  onViewRun: (rec: SequenceRunRecord) => void
  onDeleteRun: (runId: string) => Promise<void>
  onExportVars: (vars: Record<string, string>) => Promise<void>
}) {
  const env = useEnv((s) => s.vars)
  const oastConfigured = useOast((s) => !!s.config.baseDomain)
  const activeReplay = useReplay((s) => s.items.find((i) => i.replay.id === s.activeId))
  const notify = useUi((s) => s.notify)
  const [selResult, setSelResult] = useState<string | null>(null)
  const [pretty, setPretty] = useState(true)
  const [showHistory, setShowHistory] = useState(false)

  const opts: SequenceOptions = { cookieJar: seq.options?.cookieJar !== false, followRedirects: seq.options?.followRedirects === true }

  const setStep = (i: number, fn: (s: SequenceStep) => SequenceStep) => onSteps(seq.id, seq.steps.map((s, j) => (j === i ? fn(s) : s)))
  const addStep = (step: SequenceStep) => onSteps(seq.id, [...seq.steps, step])
  const removeStep = (i: number) => onSteps(seq.id, seq.steps.filter((_, j) => j !== i))
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir
    if (j < 0 || j >= seq.steps.length) return
    const next = seq.steps.slice()
    ;[next[i], next[j]] = [next[j], next[i]]
    onSteps(seq.id, next)
  }

  const defined = useMemo(() => {
    const s = new Set(env.filter((v) => v.enabled && v.name).map((v) => v.name))
    if (oastConfigured) s.add('oast')
    return s
  }, [env, oastConfigured])
  const missing = useMemo(() => unresolvedVars(seq, defined), [seq, defined])
  const resultFor = (stepId: string) => results.find((r) => r.stepId === stepId)
  const selected = results.find((r) => r.stepId === selResult)

  return (
    <div className="seq-editor">
      <div className="seq-head">
        <input className="seq-title" value={seq.name} spellCheck={false} onChange={(e) => onRename(seq.id, e.target.value)} aria-label="Sequence name" />
        <label className="check-sm" title="Maintain a per-run cookie jar from Set-Cookie headers across steps">
          <input type="checkbox" checked={opts.cookieJar} onChange={(e) => onOptions(seq.id, { ...opts, cookieJar: e.target.checked })} />
          Cookie jar
        </label>
        <label className="check-sm" title="Follow 3xx redirects during each step">
          <input type="checkbox" checked={opts.followRedirects} onChange={(e) => onOptions(seq.id, { ...opts, followRedirects: e.target.checked })} />
          Redirects
        </label>
        <span className="grow" />
        <button className={`btn sm ghost${showHistory ? ' active' : ''}`} onClick={() => setShowHistory((v) => !v)} title="Past sequence runs">
          <Icon name="list" size={12} /> History{runs.length ? ` (${runs.length})` : ''}
        </button>
        {running ? (
          <button className="btn danger sm" onClick={onStop}>
            <Icon name="stop" size={12} /> Stop
          </button>
        ) : (
          <button className="btn primary sm" disabled={!seq.steps.length || anyRunning} onClick={() => void onRun(seq.id)}>
            <Icon name="bolt" size={12} /> Run
          </button>
        )}
        <button className="icon-btn sm" title="Delete sequence" onClick={() => void onRemove(seq.id)}>
          <Icon name="trash" size={13} />
        </button>
      </div>

      {showHistory && (
        <div className="in-history">
          {runs.length === 0 ? (
            <span className="muted small pad">No saved runs for this sequence yet.</span>
          ) : (
            runs.map((r) => (
              <div key={r.id} className="in-history-row">
                <button className="in-history-open" onClick={() => (onViewRun(r), setSelResult(r.results[0]?.stepId ?? null))}>
                  <span className="tag">{r.status}</span>
                  <span className="muted small grow">
                    {r.results.length} step{r.results.length === 1 ? '' : 's'} · {Object.keys(r.vars).length} var{Object.keys(r.vars).length === 1 ? '' : 's'}
                  </span>
                  <span className="muted small">{formatAge(r.createdAt)}</span>
                </button>
                <button className="icon-btn sm" title="Delete run" onClick={() => void onDeleteRun(r.id)}>
                  <Icon name="trash" size={12} />
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {missing.length > 0 && (
        <div className="seq-warn">
          Uses {missing.map((m) => `{{${m}}}`).join(', ')} before it is defined — define it in an earlier step's extraction or in Settings → Environment.
        </div>
      )}
      {error && !running && (
        <div className="scope-warning">
          <span className="grow">{error}</span>
        </div>
      )}

      <datalist id="seq-http-methods">
        {['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <div className="seq-steps">
        {seq.steps.map((step, i) => {
          const res = resultFor(step.id)
          return (
            <div className={`seq-step${res?.error && !res.error.startsWith('Skipped') ? ' failed' : res?.response ? ' ok' : ''}`} key={step.id}>
              <div className="seq-step-head">
                <span className="seq-num">{i + 1}</span>
                <WrappingInput className="input sm grow" value={step.name} spellCheck={false} onChange={(text) => setStep(i, (s) => ({ ...s, name: text }))} aria-label="Step name" />
                {res && (
                  <button className={`seq-status ${methodClass(step.request.method)}`} onClick={() => setSelResult(step.id)} title="Show response">
                    {res.error ? (res.error.startsWith('Skipped') ? 'skip' : 'ERR') : res.response?.status}
                    {res.response && (
                      <span className="muted">
                        {' '}
                        · {formatBytes(res.response.size)} · {formatDuration(res.durationMs)}
                      </span>
                    )}
                  </button>
                )}
                <button className="icon-btn sm" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                  <Icon name="chevron" size={11} />
                </button>
                <button className="icon-btn sm seq-down" title="Move down" disabled={i === seq.steps.length - 1} onClick={() => move(i, 1)}>
                  <Icon name="chevron" size={11} />
                </button>
                <button className="icon-btn sm" title="Delete step" onClick={() => removeStep(i)}>
                  <Icon name="close" size={11} />
                </button>
              </div>
              <div className="rp-line" style={{ padding: '6px 10px' }}>
                <input
                  className="select sm mono method"
                  list="seq-http-methods"
                  value={step.request.method}
                  spellCheck={false}
                  aria-label="Step HTTP method"
                  onChange={(e) => setStep(i, (s) => ({ ...s, request: { ...s.request, method: e.target.value.toUpperCase() } }))}
                />
                <WrappingInput
                  className="input sm mono grow"
                  value={step.request.url}
                  spellCheck={false}
                  placeholder="https://api.example.com/login or {{baseUrl}}/path"
                  aria-label="Step URL"
                  onChange={(text) => setStep(i, (s) => ({ ...s, request: { ...s.request, url: text } }))}
                />
              </div>
              <RequestFields value={step.request} resetKey={step.id} onChange={(request) => setStep(i, (s) => ({ ...s, request }))} initialTab="headers" />
              <Extractions step={step} extracted={res?.extracted} onChange={(extractions) => setStep(i, (s) => ({ ...s, extractions }))} />
            </div>
          )
        })}
        {seq.steps.length < MAX_STEPS && (
          <div className="seq-add">
            <button className="btn sm" onClick={() => addStep(blankStep(seq.steps.length + 1))}>
              <Icon name="plus" size={11} /> Add step
            </button>
            <button
              className="btn sm ghost"
              disabled={!activeReplay}
              title={activeReplay ? 'Add the current Repeater request as a step' : 'Open a Repeater tab first'}
              onClick={() => activeReplay && addStep({ id: randomId(), name: activeReplay.replay.name, request: activeReplay.draft, extractions: [] })}
            >
              <Icon name="repeat" size={11} /> Add from Repeater
            </button>
          </div>
        )}
      </div>

      {(results.length > 0 || Object.keys(vars).length > 0) && (
        <div className="seq-run">
          {Object.keys(vars).length > 0 && (
            <div className="seq-vars">
              <div className="seq-vars-head" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="grow">Variables</span>
                <button
                  className="btn xs ghost"
                  onClick={() => void onExportVars(vars)}
                  title="Save these extracted variables into Settings → Environment so Repeater & other tools can use them"
                >
                  Save to Env
                </button>
              </div>
              {Object.entries(vars).map(([k, v]) => (
                <div className="seq-var" key={k}>
                  <span className="mono seq-var-name">{k}</span>
                  <span className="mono ellipsis" title={v}>
                    {v}
                  </span>
                </div>
              ))}
            </div>
          )}
          {selected && (
            <div className="seq-response">
              <div className="in-detail-head">
                <span className="grow mono">
                  {selected.request.method} {selected.request.url}
                </span>
                <button className="btn sm" onClick={() => void createReplayFrom(selected.request, 'From sequence').then((created) => created && notify('Opened in Repeater'))}>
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
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Extractions({ step, extracted, onChange }: { step: SequenceStep; extracted?: Record<string, string>; onChange: (e: Extraction[]) => void }) {
  const { keys, removeKey, appendKey } = useStableRowKeys(step.extractions.length)
  const set = (i: number, fn: (e: Extraction) => Extraction) => onChange(step.extractions.map((e, j) => (j === i ? fn(e) : e)))
  return (
    <div className="seq-extract">
      <div className="seq-extract-head">
        <span>Extract from response</span>
        <button
          className="btn xs ghost"
          onClick={() => {
            appendKey()
            onChange([...step.extractions, { name: '', source: 'header', expr: '' }])
          }}
        >
          <Icon name="plus" size={10} /> Capture value
        </button>
      </div>
      {step.extractions.map((ex, i) => (
        <div className="seq-extract-row" key={keys[i]}>
          <input className="input sm mono" placeholder="var name" value={ex.name} spellCheck={false} onChange={(e) => set(i, (x) => ({ ...x, name: e.target.value }))} />
          <select className="select sm" value={ex.source} onChange={(e) => set(i, (x) => ({ ...x, source: e.target.value as Extraction['source'] }))}>
            {EXTRACTION_SOURCES.map((s) => (
              <option key={s.id} value={s.id} title={s.hint}>
                {s.label}
              </option>
            ))}
          </select>
          {ex.source !== 'status' && (
            <input
              className="input sm mono grow"
              placeholder={EXTRACTION_SOURCES.find((s) => s.id === ex.source)?.hint}
              value={ex.expr}
              spellCheck={false}
              onChange={(e) => set(i, (x) => ({ ...x, expr: e.target.value }))}
            />
          )}
          {extracted && ex.name.trim() && (
            <span className={`seq-extract-val ${ex.name.trim() in extracted ? 'ok' : 'miss'}`} title={extracted[ex.name.trim()] ?? 'not found'}>
              {ex.name.trim() in extracted ? `= ${extracted[ex.name.trim()]}` : 'not found'}
            </span>
          )}
          <button
            className="icon-btn sm"
            title="Remove"
            onClick={() => {
              removeKey(i)
              onChange(step.extractions.filter((_, j) => j !== i))
            }}
          >
            <Icon name="close" size={11} />
          </button>
        </div>
      ))}
    </div>
  )
}
