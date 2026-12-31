import { WrappingInput } from '@/components/WrappingInput'
import { useEffect, useState } from 'react'
import { useRules } from '@/rulesStore'
import { randomId } from '@/lib/id'
import { isResponseAction, RULE_PRESETS, type Rule, type RuleAction, type RuleActionType } from '@shared/rules'
import { isSafeRegex } from '@shared/safeRegex'
import { Icon } from './Icon'

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']

function isReplaceActionType(type: RuleActionType): boolean {
  return type === 'rewriteUrl' || type === 'replaceRequestBody' || type === 'replaceResponseBody'
}

function regexError(a: RuleAction): string | null {
  if (!isReplaceActionType(a.type) || !a.regex || !a.name) return null
  try {
    new RegExp(a.name, 'g')
  } catch (e) {
    return e instanceof Error ? e.message : 'Invalid regular expression'
  }
  if (!isSafeRegex(a.name)) return 'Pattern contains unsafe nested quantifiers'
  return null
}

/** Shared Match & Replace rules editor used in both the Match & Replace workspace and Settings → Rules. */
export function RulesEditor() {
  const { rules, save } = useRules()
  const [list, setList] = useState(rules)
  useEffect(() => setList(rules), [rules])
  const dirty = JSON.stringify(list) !== JSON.stringify(rules)
  const hasInvalidRegex = list.some((r) => r.actions.some((a) => !!regexError(a)))
  const patch = (i: number, fn: (r: Rule) => Rule) => setList(list.map((r, j) => (j === i ? fn(r) : r)))
  const add = () =>
    setList([
      ...list,
      {
        id: randomId(),
        name: `Rule ${list.length + 1}`,
        enabled: true,
        live: false,
        match: { host: '', pathContains: '', methods: [] },
        actions: [{ type: 'setHeader', name: '', value: '' }]
      }
    ])
  const addPreset = (build: (id: string) => Rule) => setList([...list, build(randomId())])

  return (
    <>
      <p className="muted small" style={{ marginTop: 0 }}>
        Rules rewrite requests sent from <b>Repeater, Replay As, Intruder, and Automate</b> (headers, URLs, request bodies). Enable <b>Live</b> to
        also rewrite the browser&apos;s own traffic in flight — including response headers and response bodies.
      </p>
      <div className="rule-presets">
        <span className="muted small">Presets:</span>
        {RULE_PRESETS.map((p) => (
          <button key={p.id} className="btn xs ghost" title={p.description} onClick={() => addPreset(p.build)}>
            <Icon name="plus" size={10} /> {p.label}
          </button>
        ))}
      </div>
      <div className="rules-list">
        {list.length === 0 && (
          <div className="notice" style={{ margin: '4px 0' }}>
            No Match &amp; Replace rules configured yet. Pick a preset above or click <b>Add rule</b> below.
          </div>
        )}
        {list.map((r, i) => {
          const hasResp = r.actions.some(isResponseAction)
          return (
            <div className={`rule-card${r.enabled ? '' : ' off'}`} key={r.id}>
              <div className="rule-head">
                <input
                  type="checkbox"
                  checked={r.enabled}
                  onChange={(e) => patch(i, (x) => ({ ...x, enabled: e.target.checked }))}
                  aria-label="Enabled"
                />
                <WrappingInput className="input" value={r.name} spellCheck={false} onChange={(text) => patch(i, (x) => ({ ...x, name: text }))} />
                <label
                  className="check-sm"
                  title={
                    hasResp
                      ? 'Required: response rules always operate on live browser traffic'
                      : "Also apply this rule to the browser's own live traffic"
                  }
                >
                  <input
                    type="checkbox"
                    checked={hasResp || r.live}
                    disabled={hasResp}
                    onChange={(e) => patch(i, (x) => ({ ...x, live: e.target.checked }))}
                  />
                  Live
                </label>
                <button className="icon-btn sm" aria-label="Delete rule" onClick={() => setList(list.filter((_, j) => j !== i))}>
                  <Icon name="trash" size={13} />
                </button>
              </div>
              <div className="rule-match">
                <span className="muted small">If</span>
                <WrappingInput
                  className="input mono"
                  placeholder="host  *.example.com"
                  value={r.match.host}
                  spellCheck={false}
                  onChange={(text) => patch(i, (x) => ({ ...x, match: { ...x.match, host: text } }))}
                />
                <WrappingInput
                  className="input mono"
                  placeholder="path contains  /api/"
                  value={r.match.pathContains}
                  spellCheck={false}
                  onChange={(text) => patch(i, (x) => ({ ...x, match: { ...x.match, pathContains: text } }))}
                />
                <select
                  className="select sm"
                  value={r.match.methods[0] ?? ''}
                  onChange={(e) => patch(i, (x) => ({ ...x, match: { ...x.match, methods: e.target.value ? [e.target.value] : [] } }))}
                  aria-label="Method"
                >
                  <option value="">Any method</option>
                  {METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              {r.actions.map((a, ai) => {
                const setAction = (fn: (x: RuleAction) => RuleAction) =>
                  patch(i, (x) => {
                    const nextActions = x.actions.map((y, k) => (k === ai ? fn(y) : y))
                    const needsLive = nextActions.some(isResponseAction)
                    return { ...x, live: needsLive ? true : x.live, actions: nextActions }
                  })
                const isReplace = isReplaceActionType(a.type)
                const isRemove = a.type === 'removeHeader' || a.type === 'removeResponseHeader'
                const reErr = isReplace ? regexError(a) : null
                return (
                  <div key={ai} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div className="rule-action">
                      <span className="muted small">then</span>
                      <select
                        className="select sm"
                        value={a.type}
                        onChange={(e) => {
                          const nextType = e.target.value as RuleActionType
                          setAction((x) => {
                            const next: RuleAction = { ...x, type: nextType }
                            if (!isReplaceActionType(nextType)) delete next.regex
                            return next
                          })
                        }}
                      >
                        <optgroup label="Request">
                          <option value="setHeader">Set req header</option>
                          <option value="removeHeader">Remove req header</option>
                          <option value="rewriteUrl">Rewrite URL</option>
                          <option value="replaceRequestBody">Replace req body</option>
                        </optgroup>
                        <optgroup label="Response (Live)">
                          <option value="setResponseHeader">Set res header</option>
                          <option value="removeResponseHeader">Remove res header</option>
                          <option value="replaceResponseBody">Replace res body</option>
                        </optgroup>
                      </select>
                      <input
                        className="input mono"
                        placeholder={isReplace ? (a.regex ? 'Regex pattern' : 'Find text') : 'Header'}
                        value={a.name}
                        spellCheck={false}
                        onChange={(e) => setAction((x) => ({ ...x, name: e.target.value }))}
                      />
                      {!isRemove && (
                        <input
                          className="input mono"
                          placeholder={isReplace ? 'Replace with ({{vars}})' : 'Value ({{vars}})'}
                          value={a.value}
                          spellCheck={false}
                          onChange={(e) => setAction((x) => ({ ...x, value: e.target.value }))}
                        />
                      )}
                      {isReplace && (
                        <label className="check-sm" title="Use regular expression">
                          <input type="checkbox" checked={!!a.regex} onChange={(e) => setAction((x) => ({ ...x, regex: e.target.checked || undefined }))} />
                          Re
                        </label>
                      )}
                      <button className="icon-btn sm" aria-label="Remove action" onClick={() => patch(i, (x) => ({ ...x, actions: x.actions.filter((_, k) => k !== ai) }))}>
                        <Icon name="close" size={11} />
                      </button>
                    </div>
                    {reErr && <div className="notice err" style={{ margin: 0, padding: '4px 8px', fontSize: 11 }}>{reErr}</div>}
                  </div>
                )
              })}
              <button
                className="btn sm ghost"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => patch(i, (x) => ({ ...x, actions: [...x.actions, { type: 'setHeader', name: '', value: '' }] }))}
              >
                <Icon name="plus" size={11} /> Add action
              </button>
            </div>
          )
        })}
      </div>
      <div className="env-actions">
        <button className="btn sm ghost" onClick={add}>
          <Icon name="plus" size={11} /> Add rule
        </button>
        <span className="grow" />
        <button className="btn sm primary" disabled={!dirty || hasInvalidRegex} onClick={() => void save(list)}>
          Save
        </button>
      </div>
    </>
  )
}
