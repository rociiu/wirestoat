import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Observation } from '@shared/observations'
import { hasScope } from '@shared/scope'
import type { NetworkRequest } from '@shared/types'
import { useUi } from '@/store'
import { useNet } from '@/netStore'
import { useTraffic } from '@/traffic'
import { saveObservation } from '@/lib/evidence'
import { clickableRowProps } from '@/lib/a11y'
import { Icon } from '@/components/Icon'
import { Toggle } from '../network/parts'
import { RequestSplit, useAllRequests } from '../network/RequestSplit'
import { MasterPane, matchesWords } from '../traffic/MasterPane'
import { useObservations } from './useObservations'

/** Page → Observations: passive findings from captured traffic. Leads, not verdicts. */
export function ObservationsView({ lead }: { lead?: ReactNode }) {
  const net = useNet()
  const scoped = hasScope(useUi((s) => s.scope))
  const all = useAllRequests()
  const obs = useObservations()
  const [filter, setFilter] = useState('')
  const [tier, setTier] = useState<'all' | 'lead' | 'hygiene'>('all')
  const [inScopeOnly, setInScopeOnly] = useState(true)

  const lastRevealedKeyRef = useRef<string | null>(null)
  useEffect(() => {
    if (!net.observationKey) {
      lastRevealedKeyRef.current = null
      return
    }
    if (!obs || lastRevealedKeyRef.current === net.observationKey) return
    const target = obs.find((o) => o.key === net.observationKey)
    if (!target) return
    lastRevealedKeyRef.current = net.observationKey
    if (scoped && inScopeOnly && !target.inScope) setInScopeOnly(false)
    const targetTier = target.tier ?? (target.level === 'notice' ? 'lead' : 'hygiene')
    if (tier !== 'all' && tier !== targetTier) setTier('all')
    if (filter && !matchesWords(filter, `${target.title} ${target.detail} ${target.host} ${target.category}`)) setFilter('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [net.observationKey, obs])

  const shown = (obs ?? []).filter(
    (o) =>
      (tier === 'all' || (tier === 'lead' ? (o.tier ?? (o.level === 'notice' ? 'lead' : 'hygiene')) === 'lead' : (o.tier ?? (o.level === 'notice' ? 'lead' : 'hygiene')) === 'hygiene')) &&
      (!scoped || !inScopeOnly || o.inScope) &&
      (!filter || matchesWords(filter, `${o.title} ${o.detail} ${o.host} ${o.category}`))
  )
  const selected = shown.find((o) => o.key === net.observationKey)
  const requests = useMemo(() => {
    if (!selected) return []
    const { map } = useTraffic.getState()
    return selected.requestIds.map((id) => map.get(id)).filter((r): r is NetworkRequest => !!r)
  }, [selected])

  let lastCategory = ''
  return (
    <div className="net-view">
      <div className="net-toolbar">
        {lead}
        <div className="search">
          <Icon name="search" size={13} />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter observations…" spellCheck={false} onKeyDown={(e) => e.key === 'Escape' && setFilter('')} />
        </div>
        <Toggle
          value={tier}
          onChange={(v) => setTier(v as 'all' | 'lead' | 'hygiene')}
          options={[
            { id: 'all', label: 'All' },
            { id: 'lead', label: 'Bounty Leads' },
            { id: 'hygiene', label: 'Hygiene / Info' }
          ]}
        />
        {scoped && (
          <label className="check-sm">
            <input type="checkbox" checked={inScopeOnly} onChange={(e) => setInScopeOnly(e.target.checked)} /> In scope only
          </label>
        )}
      </div>
      <div className="obs-note">Passive analysis of captured traffic — nothing was sent. Treat these as leads to verify, not confirmed vulnerabilities.</div>
      <MasterPane storageKey="observations" initial={240}>
        {obs === null ? (
          <div className="panel-empty">Analysing…</div>
        ) : shown.length === 0 ? (
          <div className="panel-empty">{obs.length ? 'Nothing matches the filters.' : 'No observations yet. Browse the application; cookies, headers, CORS, tokens and APIs are checked as traffic arrives.'}</div>
        ) : (
          <div className="mlist">
            {shown.map((o) => {
              const heading = o.category !== lastCategory ? o.category : null
              lastCategory = o.category
              return (
                <div key={o.key}>
                  {heading && <div className="ep-res">{heading}</div>}
                  <ObservationRow o={o} selected={o.key === selected?.key} onSelect={() => net.selectObservation(o.key)} />
                </div>
              )
            })}
          </div>
        )}
      </MasterPane>
      {selected ? (
        <>
          <div className="detail-bar obs-detail">
            <span className="grow">{selected.detail}</span>
            <button className="btn sm ghost" onClick={() => saveObservation(selected)}>Save…</button>
          </div>
          <RequestSplit requests={requests} all={all} pageHost={selected.host} emptyText="The requests behind this observation are no longer in memory." />
        </>
      ) : (
        shown.length > 0 && <div className="panel-empty">Select an observation to see the requests behind it.</div>
      )}
    </div>
  )
}

function ObservationRow({ o, selected, onSelect }: { o: Observation; selected: boolean; onSelect: () => void }) {
  return (
    <div className={`mrow ep-row${selected ? ' selected' : ''}`} onClick={onSelect} {...clickableRowProps(onSelect)} title={o.detail}>
      <span className={`lvl lvl-${o.level}`} title={o.level === 'notice' ? 'Worth a look' : 'Context'} />
      <span className="mlabel">{o.title}</span>
      <span className="muted small mono nowrap">{o.host}</span>
      <span className="muted small ep-count">×{o.count}</span>
    </div>
  )
}
