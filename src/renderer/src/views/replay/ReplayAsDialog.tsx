import { modalFocus } from '@/lib/modalFocus'
import { useEffect, useMemo, useState } from 'react'
import type { IdentityAuthPreview } from '@shared/types'
import { describeAuth } from '@shared/identity'
import { hasScope, isInScope } from '@shared/scope'
import { substitute } from '@shared/env'
import { formatAge } from '@shared/format'
import { useUi } from '@/store'
import { useEnv } from '@/envStore'
import { useOast } from '@/oastStore'
import { useReplay } from '@/replayStore'
import { useTraffic } from '@/traffic'
import { addToScope } from '@/lib/actions'
import { useOverlay } from '@/components/Menu'

const NONE = '__none__'

/**
 * Pick the identities to replay a request as. The first checked identity is the
 * baseline every other response is compared with — by default the identity
 * that made the original request.
 */
export function ReplayAsDialog({ replayId }: { replayId: string }) {
  const sessions = useUi((s) => s.sessions)
  const scope = useUi((s) => s.scope)
  const openDialog = useUi((s) => s.openDialog)
  const env = useEnv((s) => s.vars)
  const oastBase = useOast((s) => s.config.baseDomain)
  const item = useReplay((s) => s.items.find((i) => i.replay.id === replayId))
  const sendAs = useReplay((s) => s.sendAs)
  const [preview, setPreview] = useState<IdentityAuthPreview[] | null>(null)
  const close = () => {
    if (useUi.getState().dialog?.kind === 'replayAs') openDialog(null)
  }
  useOverlay(!!item)

  const rawUrl = item?.draft.url ?? ''
  const url = useMemo(() => {
    const map = new Map(env.filter((v) => v.enabled && v.name).map((v) => [v.name, v.value]))
    if (!map.has('oast') && oastBase) {
      map.set('oast', /^https?:\/\//i.test(oastBase) ? `${oastBase}/preview` : `preview.${oastBase}`)
    }
    return substitute(rawUrl, map, new Set())
  }, [rawUrl, env, oastBase])
  const host = useMemo(() => {
    try {
      return new URL(url).host
    } catch {
      return null
    }
  }, [url])

  // The identity that captured the original request goes first: it is the baseline.
  const sourceSession = item?.replay.sourceRequestId ? useTraffic.getState().map.get(item.replay.sourceRequestId)?.sessionId : undefined
  const ordered = useMemo(() => {
    const first = sessions.find((s) => s.id === sourceSession)
    return first ? [first, ...sessions.filter((s) => s !== first)] : sessions
  }, [sessions, sourceSession])
  const [checked, setChecked] = useState<Set<string>>(() => new Set([...sessions.map((s) => s.id), NONE]))

  useEffect(() => {
    if (!item || !url) return
    let live = true
    void window.wirestoat.identity
      .preview(url)
      .then((p) => live && setPreview(p))
      .catch(() => live && setPreview([]))
    return () => {
      live = false
    }
  }, [item, url])

  if (!item) return null
  const targets = [...ordered.map((s) => s.id), NONE].filter((id) => checked.has(id))
  const blocked = !host ? 'Enter a valid URL first.' : !hasScope(scope) ? 'noscope' : !isInScope(scope, url) ? 'outscope' : null
  const toggle = (id: string) =>
    setChecked((c) => {
      const next = new Set(c)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const run = async () => {
    if (await sendAs(replayId, targets.map((t) => (t === NONE ? null : t)))) close()
  }
  const baseline = targets[0]

  return (
    <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="dialog replay-as"
        ref={modalFocus}
        role="dialog"
        aria-modal="true"
        aria-label="Replay As"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            close()
          }
        }}
      >
        <h2>Replay As</h2>
        <p className="muted ra-intro">
          Sends <span className="mono">{item.draft.method} {host ?? url}</span> once per identity, replacing its cookies and auth headers with that
          identity's. Responses are compared with the first one.
        </p>

        <div className="set-list ra-list">
          {ordered.map((s) => {
            const p = preview?.find((x) => x.sessionId === s.id)
            const empty = p && !p.cookies.length && !p.headers.length
            return (
              <label key={s.id} className="set-row ra-row">
                <input type="checkbox" checked={checked.has(s.id)} onChange={() => toggle(s.id)} />
                <span className="dot" style={{ background: s.color }} />
                <span className="ra-name">{s.name}</span>
                {baseline === s.id && <span className="tag">baseline</span>}
                <span className={`grow ra-creds${empty ? ' warn' : ''}`}>
                  {!p ? '…' : empty ? 'No credentials for this host — log in with this identity first' : describeAuth(p)}
                  {p?.headersSeenAt ? <span className="muted"> · seen {formatAge(p.headersSeenAt)}</span> : null}
                </span>
              </label>
            )
          })}
          <label className="set-row ra-row">
            <input type="checkbox" checked={checked.has(NONE)} onChange={() => toggle(NONE)} />
            <span className="dot" style={{ background: 'var(--text-faint)' }} />
            <span className="ra-name">No credentials</span>
            {baseline === NONE && <span className="tag">baseline</span>}
            <span className="grow ra-creds">Cookies, recognized auth headers and URL credentials removed; body/query values retained</span>
          </label>
        </div>

        {blocked && (
          <div className="scope-warning">
            {blocked === 'noscope' || blocked === 'outscope' ? (
              <>
                <span className="grow">
                  {blocked === 'noscope' ? 'No scope is set.' : `${host} is outside the project scope.`} Replay As sends several identities' credentials, so it
                  only runs against in-scope hosts.
                </span>
                {host && (
                  <button className="btn sm" onClick={() => addToScope(host)}>
                    Add {host} to scope
                  </button>
                )}
              </>
            ) : (
              blocked
            )}
          </div>
        )}

        <div className="actions">
          <button className="btn" onClick={close}>Cancel</button>
          <button className="btn primary" disabled={!!blocked || targets.length === 0 || item.sending} onClick={() => void run()}>
            {item.sending ? 'Sending…' : `Send as ${targets.length} identit${targets.length === 1 ? 'y' : 'ies'}`}
          </button>
        </div>
      </div>
    </div>
  )
}
