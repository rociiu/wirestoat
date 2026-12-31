import { useEffect, useMemo, useRef, useState } from 'react'
import { base64UrlDecode, decodeJwt, encodeJwtParts, findJwt } from '@shared/jwt'
import { ASYNC_OPS, runSyncTransform, TRANSFORM_GROUPS, type TransformOp, type TransformStep } from '@shared/decode'
import { prettyJson } from '@shared/pretty'
import { setHeader } from '@shared/http'
import { copyText } from '@/lib/clipboard'
import { useDecoder } from '@/decoderStore'
import { useReplay, ipcMessage } from '@/replayStore'
import { useUi } from '@/store'
import { randomId } from '@/lib/id'
import { Icon } from '@/components/Icon'

const JWT_ALGS = ['HS256', 'HS384', 'HS512', 'RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'ES512', 'PS256', 'PS384', 'PS512', 'none'] as const

function hex(bytes: Uint8Array, max = 48): string {
  const shown = [...bytes.slice(0, max)].map((b) => b.toString(16).padStart(2, '0')).join(' ')
  return bytes.length > max ? `${shown} …` : shown
}

function opLabel(op: TransformOp): string {
  for (const g of TRANSFORM_GROUPS) {
    const f = g.ops.find((o) => o.op === op)
    if (f) return f.label
  }
  return op
}

function opArgLabel(op: TransformOp): string | undefined {
  for (const g of TRANSFORM_GROUPS) {
    const f = g.ops.find((o) => o.op === op)
    if (f) return f.needsArg
  }
  return undefined
}

/** Step-by-step bidirectional encoding / decoding / compression / hashing pipeline. */
function PipelineWorkbench({ input, onUseAsInput }: { input: string; onUseAsInput: (text: string) => void }) {
  const steps = useDecoder((s) => s.steps)
  const setStepsStore = useDecoder((s) => s.setSteps)
  const setSteps = (next: TransformStep[] | ((prev: TransformStep[]) => TransformStep[])) =>
    setStepsStore(typeof next === 'function' ? next(useDecoder.getState().steps) : next)
  const [outputs, setOutputs] = useState<Array<{ value: string; error?: string }>>([])

  useEffect(() => {
    let live = true
    const hasAsync = steps.some((s) => ASYNC_OPS.has(s.op))
    const runAll = async () => {
      const next: Array<{ value: string; error?: string }> = []
      let cur = input
      for (const s of steps) {
        try {
          if (ASYNC_OPS.has(s.op)) cur = await window.wirestoat.decoder.runStep(s.op, cur, s.arg ?? '')
          else cur = runSyncTransform(s.op, cur)
          next.push({ value: cur })
        } catch (e) {
          const msg = ipcMessage(e)
          next.push({ value: '', error: msg })
          break
        }
      }
      if (live) setOutputs(next)
    }
    if (!hasAsync) {
      void runAll()
      return () => {
        live = false
      }
    }
    const timer = setTimeout(() => void runAll(), 150)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [input, steps])

  const addStep = (op: TransformOp) => setSteps((prev) => [...prev, { id: randomId(), op }])
  const updateStep = (id: string, patch: Partial<TransformStep>) =>
    setSteps((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)))
  const removeStep = (id: string) => setSteps((prev) => prev.filter((s) => s.id !== id))
  const moveStep = (i: number, dir: -1 | 1) => {
    const j = i + dir
    if (j < 0 || j >= steps.length) return
    setSteps((prev) => {
      const next = prev.slice()
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
  }

  const final = outputs.length === steps.length ? outputs[outputs.length - 1] : undefined
  const finalValue = final && !final.error ? final.value : ''

  return (
    <div className="dec-pipe">
      <div className="dec-steps-bar">
        <span className="muted small">Pipeline ({steps.length} step{steps.length === 1 ? '' : 's'})</span>
        <select
          className="select sm"
          value=""
          aria-label="Add transform step"
          onChange={(e) => {
            if (e.target.value) addStep(e.target.value as TransformOp)
            e.target.value = ''
          }}
        >
          <option value="">+ Add step…</option>
          {TRANSFORM_GROUPS.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.ops.map((o) => (
                <option key={o.op} value={o.op}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <span className="grow" />
        <button className="btn xs ghost" disabled={!steps.length} onClick={() => setSteps([])}>
          Clear steps
        </button>
      </div>

      {steps.length === 0 ? (
        <div className="muted pad">Add a transform step above (Base64, URL, Hex, HTML, Unicode, Gzip, SHA-256, HMAC…).</div>
      ) : (
        <div className="dec-step-list">
          {steps.map((s, i) => {
            const res = outputs[i]
            const argPlaceholder = opArgLabel(s.op)
            return (
              <div className="dec-step-card" key={s.id}>
                <div className="dec-step-head">
                  <span className="seq-num">{i + 1}</span>
                  <select
                    className="select sm"
                    value={s.op}
                    onChange={(e) => updateStep(s.id, { op: e.target.value as TransformOp })}
                    aria-label={`Step ${i + 1} operation`}
                  >
                    {TRANSFORM_GROUPS.map((g) => (
                      <optgroup key={g.label} label={g.label}>
                        {g.ops.map((o) => (
                          <option key={o.op} value={o.op}>
                            {o.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  {argPlaceholder && (
                    <input
                      className="input sm mono grow"
                      value={s.arg ?? ''}
                      placeholder={argPlaceholder}
                      spellCheck={false}
                      onChange={(e) => updateStep(s.id, { arg: e.target.value })}
                    />
                  )}
                  <span className="grow" />
                  <button className="icon-btn sm" disabled={i === 0} title="Move up" onClick={() => moveStep(i, -1)}>
                    <Icon name="chevron" size={11} />
                  </button>
                  <button className="icon-btn sm seq-down" disabled={i === steps.length - 1} title="Move down" onClick={() => moveStep(i, 1)}>
                    <Icon name="chevron" size={11} />
                  </button>
                  <button className="icon-btn sm" title="Remove step" onClick={() => removeStep(s.id)}>
                    <Icon name="close" size={11} />
                  </button>
                </div>
                {res?.error ? (
                  <div className="notice err">{res.error}</div>
                ) : res ? (
                  <pre className="dec-step-out selectable" title={opLabel(s.op)}>
                    {res.value || <span className="muted">(empty)</span>}
                  </pre>
                ) : null}
              </div>
            )
          })}
        </div>
      )}

      {steps.length > 0 && !final?.error && (
        <div className="dec-final">
          <div className="sec-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            Final Output ({finalValue.length} chars)
            <span className="grow" />
            <button className="btn xs" disabled={!finalValue} onClick={() => onUseAsInput(finalValue)}>
              Use as Input
            </button>
            <button className="btn xs primary" disabled={!finalValue} onClick={() => copyText(finalValue, 'Output copied')}>
              <Icon name="copy" size={11} /> Copy
            </button>
          </div>
          <pre className="dec-step-out final selectable">{finalValue}</pre>
        </div>
      )}
    </div>
  )
}

/** JWT Inspector & Multi-Algorithm Sign/Verify Workbench (HS/RS/ES/PS/none + PEM/JWK/JWKS). */
function JwtWorkbench({ token, onUpdateToken }: { token: string; onUpdateToken: (next: string) => void }) {
  const notify = useUi((s) => s.notify)
  const activeReplay = useReplay((s) => s.items.find((i) => i.replay.id === s.activeId))
  const setDraft = useReplay((s) => s.setDraft)
  const showWorkspace = useUi((s) => s.showWorkspace)

  const decoded = useMemo(() => {
    try {
      return { ok: true as const, value: decodeJwt(token) }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  }, [token])

  const detectedAlg = decoded.ok && typeof (decoded.value.header as { alg?: unknown })?.alg === 'string' ? String((decoded.value.header as { alg?: string }).alg) : 'HS256'
  const [alg, setAlg] = useState<string>(() => (JWT_ALGS.includes(detectedAlg as (typeof JWT_ALGS)[number]) ? detectedAlg : 'HS256'))
  const [headerText, setHeaderText] = useState('')
  const [payloadText, setPayloadText] = useState('')
  const [keyMaterial, setKeyMaterial] = useState('')
  const [verifyResult, setVerifyResult] = useState<{ valid: boolean; reason: string } | null>(null)
  const [signError, setSignError] = useState<string | null>(null)
  const selfSignedRef = useRef<string | null>(null)

  useEffect(() => {
    if (decoded.ok) {
      setHeaderText(prettyJson(decoded.value.headerRaw))
      setPayloadText(prettyJson(decoded.value.payloadRaw))
      const hAlg = (decoded.value.header as { alg?: unknown })?.alg
      if (typeof hAlg === 'string' && JWT_ALGS.includes(hAlg as (typeof JWT_ALGS)[number])) setAlg(hAlg)
      if (selfSignedRef.current === token) {
        selfSignedRef.current = null
      } else {
        setVerifyResult(null)
      }
      setSignError(null)
    }
  }, [token]) // eslint-disable-line react-hooks/exhaustive-deps

  const opSeqRef = useRef(0)
  useEffect(() => {
    opSeqRef.current++
  }, [token])

  const handleSign = async () => {
    const seq = ++opSeqRef.current
    setSignError(null)
    try {
      const signed = await window.wirestoat.decoder.signJwt(headerText, payloadText, keyMaterial, alg)
      if (seq !== opSeqRef.current) return
      selfSignedRef.current = signed
      onUpdateToken(signed)
      setVerifyResult({ valid: alg !== 'none', reason: alg === 'none' ? 'Rebuilt as unsigned alg:"none" token' : `Signed with ${alg}` })
      notify(alg === 'none' ? 'Built unsigned JWT (alg: none)' : `JWT signed with ${alg}`)
    } catch (e) {
      if (seq === opSeqRef.current) setSignError(ipcMessage(e))
    }
  }

  const handleVerify = async () => {
    const seq = ++opSeqRef.current
    const targetToken = token
    setSignError(null)
    try {
      const res = await window.wirestoat.decoder.verifyJwt(targetToken, keyMaterial)
      if (seq !== opSeqRef.current) return
      setVerifyResult(res)
    } catch (e) {
      if (seq === opSeqRef.current) setVerifyResult({ valid: false, reason: ipcMessage(e) })
    }
  }

  const handleRebuildKeepSig = () => {
    if (!decoded.ok) return
    opSeqRef.current++
    setSignError(null)
    try {
      const { signingInput } = encodeJwtParts(headerText, payloadText)
      const rebuilt = `${signingInput}.${decoded.value.signature}`
      selfSignedRef.current = rebuilt
      onUpdateToken(rebuilt)
      setVerifyResult({ valid: false, reason: 'Rebuilt token with original signature preserved (unverified)' })
      notify('Rebuilt JWT keeping existing signature')
    } catch (e) {
      setSignError(ipcMessage(e))
    }
  }

  const applyToRepeater = () => {
    if (!activeReplay) return notify('Open a Repeater tab first', 'warning')
    const draft = activeReplay.draft
    const existingJwt = findJwt(draft.headers.map(([, v]) => v).join('\n'))
    let nextDraft = draft
    if (existingJwt) {
      const headers = draft.headers.map(([k, v]): [string, string] => [k, v.includes(existingJwt) ? v.replace(existingJwt, token) : v])
      nextDraft = { ...draft, headers }
    } else if (findJwt(draft.body)) {
      const bodyJwt = findJwt(draft.body)!
      nextDraft = { ...draft, body: draft.body.replace(bodyJwt, token) }
    } else {
      nextDraft = { ...draft, headers: setHeader(draft.headers, 'Authorization', `Bearer ${token}`) }
    }
    setDraft(activeReplay.replay.id, nextDraft)
    showWorkspace('replay', 'requests')
    notify(`Applied JWT to Repeater “${activeReplay.replay.name}”`)
  }

  if (!decoded.ok) return <div className="notice err">Not a valid JWT: {decoded.error}</div>
  const d = decoded.value
  let sigBytes: Uint8Array = new Uint8Array()
  if (d.signature) {
    try {
      sigBytes = base64UrlDecode(d.signature)
    } catch {
      sigBytes = new Uint8Array()
    }
  }
  const isAsym = !alg.startsWith('HS') && alg !== 'none'

  return (
    <div className="jwt-out">
      <div className="jwt-toolbar" style={{ flexWrap: 'wrap' }}>
        <select className="select sm mono" value={alg} onChange={(e) => setAlg(e.target.value)} aria-label="JWT algorithm">
          {JWT_ALGS.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        {isAsym ? (
          <textarea
            className="textarea mono grow"
            rows={2}
            value={keyMaterial}
            placeholder="PEM public/private key or JWK / JWKS JSON (for RS/ES/PS verify or sign)"
            spellCheck={false}
            onChange={(e) => setKeyMaterial(e.target.value)}
          />
        ) : (
          <input
            className="input sm mono grow"
            type="password"
            value={keyMaterial}
            placeholder={alg === 'none' ? 'No secret required for alg: none' : `${alg} secret (or paste PEM / JWK JSON to verify asymmetric tokens)`}
            spellCheck={false}
            onChange={(e) => setKeyMaterial(e.target.value)}
          />
        )}
        <button className="btn sm" disabled={!keyMaterial.trim()} onClick={() => void handleVerify()} title="Verify signature with HMAC secret, PEM public key, or JWK/JWKS JSON">
          Verify
        </button>
        <button className="btn sm primary" disabled={alg !== 'none' && !keyMaterial.trim()} onClick={() => void handleSign()} title={`Sign header & payload using ${alg}`}>
          {alg === 'none' ? 'Build alg:none' : `Sign ${alg}`}
        </button>
        <button className="btn sm" onClick={handleRebuildKeepSig} title="Encode edited header & payload while keeping the original signature unchanged">
          Keep Sig
        </button>
        <button className="btn sm" disabled={!activeReplay} onClick={applyToRepeater} title={activeReplay ? `Update JWT in Repeater tab "${activeReplay.replay.name}"` : 'Open a Repeater tab first'}>
          <Icon name="repeat" size={11} /> Apply to Repeater
        </button>
      </div>

      {verifyResult && (
        <div className={`notice${verifyResult.valid ? ' ok' : ' err'}`}>
          {verifyResult.valid ? '✓ ' : '✗ '}
          {verifyResult.reason}
        </div>
      )}
      {signError && <div className="notice err">{signError}</div>}
      {d.notes.map((n) => (
        <div key={n} className="notice">
          {n}
        </div>
      ))}

      <div className="jwt-edit-grid">
        <div>
          <div className="sec-title">
            Header (JSON) <button className="btn xs ghost" onClick={() => copyText(headerText, 'Header copied')}>Copy</button>
          </div>
          <textarea className="textarea jwt-json" value={headerText} spellCheck={false} onChange={(e) => setHeaderText(e.target.value)} />
        </div>
        <div>
          <div className="sec-title">
            Payload (JSON) <button className="btn xs ghost" onClick={() => copyText(payloadText, 'Payload copied')}>Copy</button>
          </div>
          <textarea className="textarea jwt-json" value={payloadText} spellCheck={false} onChange={(e) => setPayloadText(e.target.value)} />
        </div>
      </div>

      {d.times.length > 0 && (
        <table className="kv selectable times">
          <tbody>
            {d.times.map((t) => (
              <tr key={t.claim}>
                <td className="k">{t.claim}</td>
                <td className="v">
                  {t.iso.replace('T', ' ').replace('.000Z', ' UTC')} <span className="muted">({t.relative})</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="sec-title">Signature</div>
      {d.signature ? (
        <div className="sig selectable">
          <div className="mono">{d.signature}</div>
          <div className="muted small">
            {d.signatureBytes} bytes · <span className="mono">{hex(sigBytes)}</span>
          </div>
        </div>
      ) : (
        <div className="muted pad">Empty signature (unsigned token).</div>
      )}
    </div>
  )
}

export function DecoderView() {
  const { input, setInput, autoDecode, setAutoDecode } = useDecoder()
  const jwt = useMemo(() => findJwt(input), [input])
  const [mode, setMode] = useState<'pipeline' | 'jwt'>(() => (jwt ? 'jwt' : 'pipeline'))

  useEffect(() => {
    if (autoDecode) {
      setMode(jwt ? 'jwt' : 'pipeline')
      setAutoDecode(false)
    }
  }, [autoDecode, jwt, setAutoDecode])

  const effectiveMode = mode === 'jwt' && jwt ? 'jwt' : mode

  return (
    <div className="decoder-view">
      <div className="dec-input">
        <div className="pane-title">
          Input
          <div className="seg" style={{ marginLeft: 8 }}>
            <button className={`btn xs${effectiveMode === 'pipeline' ? ' on' : ''}`} onClick={() => setMode('pipeline')}>
              Pipeline
            </button>
            <button className={`btn xs${effectiveMode === 'jwt' ? ' on' : ''}`} onClick={() => setMode('jwt')}>
              JWT Editor
            </button>
          </div>
          <span className="grow" />
          {jwt && <span className="badge in">JWT detected</span>}
          <button className="btn sm" onClick={() => (setInput(''), setAutoDecode(false))} disabled={!input}>
            Clear
          </button>
        </div>
        <textarea
          className="textarea"
          value={input}
          spellCheck={false}
          placeholder="Paste text to encode/decode/hash in the pipeline, or a JWT (e.g. an Authorization header) for the JWT Editor"
          onChange={(e) => {
            setInput(e.target.value)
            setAutoDecode(false)
          }}
        />
      </div>
      <div className="pane-scroll">
        {!input.trim() ? (
          <div className="panel-empty">
            Send a value here from Storage, a request’s Cookies tab, the Authorization header, or selected text in the page.
          </div>
        ) : effectiveMode === 'jwt' ? (
          jwt ? (
            <JwtWorkbench
              token={jwt}
              onUpdateToken={(next) => setInput(input.includes(jwt) ? input.replace(jwt, next) : next)}
            />
          ) : (
            <div className="panel-empty">Paste a JWT into the Input box to inspect, verify, or sign it (HS/RS/ES/PS/none).</div>
          )
        ) : (
          <PipelineWorkbench input={input} onUseAsInput={setInput} />
        )}
      </div>
    </div>
  )
}
