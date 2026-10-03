import { useMemo, useState } from 'react'
import type { Extraction, Sequence, SequenceStep } from '@shared/types'
import { EXTRACTION_SOURCES, MAX_STEPS, unresolvedVars } from '@shared/sequence'
import { formatBytes, formatDuration } from '@shared/format'
import { useUi } from '@/store'
import { useEnv } from '@/envStore'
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

/** Automate: an ordered chain of requests that passes extracted values forward via {{vars}}. */
export function SequencesView() {
  const { sequences, activeId, select, create, rename, setSteps, remove, run, stop, running, results, vars, error } = useSequences()
  const seq = sequences.find((s) => s.id === activeId)

  return (
    <div className="seq-view">
      <div className="seq-list">
        <div className="seq-list-head">
          <span className="grow">Sequences</span>
          <button className="btn xs" onClick={() => void create()}><Icon name="plus" size={11} /> New</button>
        </div>
        {sequences.length === 0 ? (
          <div className="muted small pad">No sequences yet. A sequence chains requests — fetch a token, log in, hit a protected endpoint — passing values forward.</div>
        ) : (
          sequences.map((s) => (
            <button key={s.id} className={`seq-item${s.id === activeId ? ' selected' : ''}`} onClick={() => select(s.id)}>
              <span className="grow ellipsis">{s.name}</span>
              <span className="muted small">{s.steps.length}</span>
            </button>
          ))
        )}
      </div>
      {seq ? <SequenceEditor key={seq.id} seq={seq} running={running} results={results} vars={vars} error={error} onRename={rename} onSteps={setSteps} onRemove={remove} onRun={run} onStop={stop} /> : <div className="empty">Select or create a sequence.</div>}
    </div>
  )
}

function SequenceEditor({
  seq, running, results, vars, error, onRename, onSteps, onRemove, onRun, onStop
}: {
  seq: Sequence
  running: boolean
  results: import('@shared/types').SequenceStepResult[]
  vars: Record<string, string>
  error: string | null
  onRename: (id: string, name: string) => void
  onSteps: (id: string, steps: SequenceStep[]) => void
  onRemove: (id: string) => Promise<void>
  onRun: (id: string) => Promise<void>
  onStop: () => void
}) {
  const env = useEnv((s) => s.vars)
  const activeReplay = useReplay((s) => s.items.find((i) => i.replay.id === s.activeId))
  const notify = useUi((s) => s.notify)
  const [selResult, setSelResult] = useState<string | null>(null)
  const [pretty, setPretty] = useState(true)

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

  const defined = useMemo(() => new Set(env.filter((v) => v.enabled && v.name).map((v) => v.name)), [env])
  const missing = useMemo(() => unresolvedVars(seq, defined), [seq, defined])
  const resultFor = (stepId: string) => results.find((r) => r.stepId === stepId)
  const selected = results.find((r) => r.stepId === selResult)

  return (
    <div className="seq-editor">
      <div className="seq-head">
        <input className="seq-title" value={seq.name} spellCheck={false} onChange={(e) => onRename(seq.id, e.target.value)} aria-label="Sequence name" />
        <span className="grow" />
        {running ? (
          <button className="btn danger sm" onClick={onStop}><Icon name="stop" size={12} /> Stop</button>
        ) : (
          <button className="btn primary sm" disabled={!seq.steps.length} onClick={() => void onRun(seq.id)}><Icon name="bolt" size={12} /> Run</button>
        )}
        <button className="icon-btn sm" title="Delete sequence" onClick={() => void onRemove(seq.id)}><Icon name="trash" size={13} /></button>
      </div>

      {missing.length > 0 && (
        <div className="seq-warn">Uses {missing.map((m) => `{{${m}}}`).join(', ')} before it is defined — define it in an earlier step's extraction or in Settings → Environment.</div>
      )}
      {error && !running && <div className="scope-warning"><span className="grow">{error}</span></div>}

      <div className="seq-steps">
        {seq.steps.map((step, i) => {
          const res = resultFor(step.id)
          return (
            <div className={`seq-step${res?.error && !res.error.startsWith('Skipped') ? ' failed' : res?.response ? ' ok' : ''}`} key={step.id}>
              <div className="seq-step-head">
                <span className="seq-num">{i + 1}</span>
                <input className="input sm grow" value={step.name} spellCheck={false} onChange={(e) => setStep(i, (s) => ({ ...s, name: e.target.value }))} aria-label="Step name" />
                {res && (
                  <button className={`seq-status ${methodClass(step.request.method)}`} onClick={() => setSelResult(step.id)} title="Show response">
                    {res.error ? (res.error.startsWith('Skipped') ? 'skip' : 'ERR') : res.response?.status}
                    {res.response && <span className="muted"> · {formatBytes(res.response.size)} · {formatDuration(res.durationMs)}</span>}
                  </button>
                )}
                <button className="icon-btn sm" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}><Icon name="chevron" size={11} /></button>
                <button className="icon-btn sm seq-down" title="Move down" disabled={i === seq.steps.length - 1} onClick={() => move(i, 1)}><Icon name="chevron" size={11} /></button>
                <button className="icon-btn sm" title="Delete step" onClick={() => removeStep(i)}><Icon name="close" size={11} /></button>
              </div>
              <RequestFields value={step.request} resetKey={step.id} onChange={(request) => setStep(i, (s) => ({ ...s, request }))} initialTab="headers" />
              <Extractions step={step} extracted={res?.extracted} onChange={(extractions) => setStep(i, (s) => ({ ...s, extractions }))} />
            </div>
          )
        })}
        {seq.steps.length < MAX_STEPS && (
          <div className="seq-add">
            <button className="btn sm" onClick={() => addStep(blankStep(seq.steps.length + 1))}><Icon name="plus" size={11} /> Add step</button>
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
              <div className="seq-vars-head">Variables</div>
              {Object.entries(vars).map(([k, v]) => (
                <div className="seq-var" key={k}>
                  <span className="mono seq-var-name">{k}</span>
                  <span className="mono ellipsis" title={v}>{v}</span>
                </div>
              ))}
            </div>
          )}
          {selected && (
            <div className="seq-response">
              <div className="in-detail-head">
                <span className="grow mono">{selected.request.method} {selected.request.url}</span>
                <button className="btn sm" onClick={() => void createReplayFrom(selected.request, 'From sequence').then(() => notify('Opened in Repeater'))}><Icon name="send" size={11} /> Send to Repeater</button>
              </div>
              {selected.error ? (
                <div className="scope-warning"><span className="grow">{selected.error}</span></div>
              ) : selected.response ? (
                <>
                  <HeadBlock text={`${selected.response.status} ${selected.response.statusText} · ${formatBytes(selected.response.size)} · ${formatDuration(selected.durationMs)}`} />
                  <BodyView text={selected.response.body} mime={selected.response.mimeType} pretty={pretty} onPretty={setPretty} />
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
  const set = (i: number, fn: (e: Extraction) => Extraction) => onChange(step.extractions.map((e, j) => (j === i ? fn(e) : e)))
  return (
    <div className="seq-extract">
      <div className="seq-extract-head">
        <span>Extract from response</span>
        <button className="btn xs ghost" onClick={() => onChange([...step.extractions, { name: '', source: 'header', expr: '' }])}>
          <Icon name="plus" size={10} /> Capture value
        </button>
      </div>
      {step.extractions.map((ex, i) => (
        <div className="seq-extract-row" key={i}>
          <input className="input sm mono" placeholder="var name" value={ex.name} spellCheck={false} onChange={(e) => set(i, (x) => ({ ...x, name: e.target.value }))} />
          <select className="select sm" value={ex.source} onChange={(e) => set(i, (x) => ({ ...x, source: e.target.value as Extraction['source'] }))}>
            {EXTRACTION_SOURCES.map((s) => <option key={s.id} value={s.id} title={s.hint}>{s.label}</option>)}
          </select>
          {ex.source !== 'status' && (
            <input className="input sm mono grow" placeholder={EXTRACTION_SOURCES.find((s) => s.id === ex.source)?.hint} value={ex.expr} spellCheck={false} onChange={(e) => set(i, (x) => ({ ...x, expr: e.target.value }))} />
          )}
          {extracted && ex.name.trim() && (
            <span className={`seq-extract-val ${ex.name.trim() in extracted ? 'ok' : 'miss'}`} title={extracted[ex.name.trim()] ?? 'not found'}>
              {ex.name.trim() in extracted ? `= ${extracted[ex.name.trim()]}` : 'not found'}
            </span>
          )}
          <button className="icon-btn sm" title="Remove" onClick={() => onChange(step.extractions.filter((_, j) => j !== i))}><Icon name="close" size={11} /></button>
        </div>
      ))}
    </div>
  )
}
