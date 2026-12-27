import type { BrowserSession, Evidence, EvidenceInput, NetworkRequest, ReplayAttempt, WsFrame } from '@shared/types'
import type { AuthzEntry } from '@shared/authz'
import { buildEndpoints, type Endpoint } from '@shared/endpoints'
import type { Observation } from '@shared/observations'
import { identityMatrix } from '@shared/identity'
import { siteOf } from '@shared/sites'
import { useUi } from '@/store'
import { useTraffic } from '@/traffic'
import { ensureAttemptsLoaded, useReplay, type ReplayItem } from '@/replayStore'
import { useNet } from '@/netStore'
import { useAuthz } from '@/authzStore'
import { saveToNotebook } from '@/notebookStore'
import { revealRequest } from './actions'
import { statusText } from './requests'

/* Each builder returns the evidence plus a title suggested for a new finding. */

function identityName(sessionId: string): string | undefined {
  return useUi.getState().sessions.find((s) => s.id === sessionId)?.name
}

export function saveRequest(r: NetworkRequest): void {
  const who = identityName(r.sessionId)
  const summary = `${r.method} ${r.path}${r.query ? `?${r.query}` : ''} → ${statusText(r)}${who ? ` (as ${who})` : ''}`
  saveToNotebook({ kind: 'request', requestId: r.id, url: r.url, summary }, `${r.method} ${r.path}`)
}

export function saveAttempt(item: ReplayItem, a: ReplayAttempt): void {
  const summary = `${item.replay.name} · Attempt ${a.number}${a.identity ? ` as ${a.identity.name}` : ''} → ${a.response?.status ?? a.error ?? 'failed'}`
  saveToNotebook({ kind: 'attempt', replayId: item.replay.id, attemptId: a.id, summary }, item.replay.name)
}

export function saveIdentityRun(item: ReplayItem, runId: string): void {
  const run = item.attempts.filter((a) => a.identity?.runId === runId)
  const rows = identityMatrix(run)
  const summary = `${run[0]?.request.method ?? ''} ${pathOf(run[0]?.request.url)}: ${rows
    .map((r) => `${r.attempt.identity!.name} ${r.attempt.response?.status ?? 'ERR'}${r.verdict === 'same' ? ' (same)' : ''}`)
    .join(' · ')}`
  saveToNotebook({ kind: 'identityRun', replayId: item.replay.id, runId, summary }, `Access to ${pathOf(run[0]?.request.url)} across identities`)
}

export function endpointLabel(e: Endpoint): string {
  return e.kind === 'graphql' ? `GraphQL ${e.operationType} ${e.operation}` : `${e.method} ${e.template}`
}

export function saveEndpoint(e: Endpoint): void {
  const statuses = Object.keys(e.statuses).join(', ')
  saveToNotebook({ kind: 'endpoint', endpointKey: e.key, summary: `${endpointLabel(e)} on ${e.host} · ${e.count} requests · status ${statuses}` }, endpointLabel(e))
}

export function saveWsFrame(conn: NetworkRequest, f: WsFrame): void {
  const preview = f.opcode === 2 ? `binary, ${f.size} bytes` : f.data.replace(/\s+/g, ' ').slice(0, 120)
  saveToNotebook(
    { kind: 'wsFrame', requestId: conn.id, seq: f.seq, summary: `${f.direction === 'sent' ? '→' : '←'} ${conn.host}${conn.path} #${f.seq}: ${preview}` },
    `WebSocket message on ${conn.path}`
  )
}

export function saveObservation(o: Observation): void {
  saveToNotebook({ kind: 'observation', observationKey: o.key, summary: `${o.title} on ${o.host} — ${o.detail}` }, o.title)
}

/** Summary for a browser session evidence/link, e.g. "User A (session)". */
export function sessionSummary(s: BrowserSession): string {
  return `${s.name}${s.ephemeral ? ' (ephemeral)' : ''} session`
}

export function saveSession(s: BrowserSession): void {
  saveToNotebook({ kind: 'session', sessionId: s.id, summary: sessionSummary(s) }, `Found as ${s.name}`)
}

export function saveAuthzEntry(e: AuthzEntry): void {
  const results = e.cells.map((c) => `${c.targetName} ${c.status ?? 'ERR'} (${c.verdict})`).join(' · ')
  saveToNotebook(
    { kind: 'authz', entryId: e.id, summary: `${e.method} ${e.path}: ${e.baselineSessionName} ${e.baselineStatus} vs ${results}` },
    `Broken access control on ${e.method} ${e.path}`
  )
}

function pathOf(url: string | undefined): string {
  try {
    return url ? new URL(url).pathname : ''
  } catch {
    return url ?? ''
  }
}

/** Jump from a piece of evidence to where it lives. Returns false when it is gone. */
export function openEvidence(e: Evidence): boolean {
  const ui = useUi.getState()
  switch (e.kind) {
    case 'request': {
      const r = useTraffic.getState().map.get(e.requestId)
      if (!r) return false
      revealRequest(r)
      return true
    }
    case 'attempt':
    case 'identityRun': {
      const replay = useReplay.getState()
      const item = replay.items.find((i) => i.replay.id === e.replayId)
      if (!item) return false
      const attempt = item.attempts.find((a) => (e.kind === 'attempt' ? a.id === e.attemptId : a.identity?.runId === e.runId))
      if (attempt) {
        replay.setActive(item.replay.id)
        replay.selectAttempt(item.replay.id, attempt.id)
        ui.showWorkspace('replay', 'requests')
        return true
      }
      if (!item.loaded) {
        replay.setActive(item.replay.id)
        ui.showWorkspace('replay', 'requests')
        void ensureAttemptsLoaded(item.replay.id).then((attempts) => {
          const found = attempts.find((a) => (e.kind === 'attempt' ? a.id === e.attemptId : a.identity?.runId === e.runId))
          if (found) useReplay.getState().selectAttempt(item.replay.id, found.id)
        })
        return true
      }
      return false
    }
    case 'endpoint': {
      if (ui.siteFilter) {
        const ep = buildEndpoints([...useTraffic.getState().map.values()]).find((x) => x.key === e.endpointKey)
        if (ep && ep.host !== ui.siteFilter) ui.setSiteFilter(null)
      }
      useNet.getState().selectEndpoint(e.endpointKey)
      ui.showWorkspace('traffic', 'endpoints')
      return true
    }
    case 'wsFrame': {
      const req = useTraffic.getState().map.get(e.requestId)
      if (!req) return false
      const site = siteOf(req.url)
      if (ui.siteFilter && site && ui.siteFilter !== site) ui.setSiteFilter(null)
      useNet.getState().selectWs(e.requestId, e.seq)
      ui.showWorkspace('traffic', 'websockets')
      return true
    }
    case 'observation':
      useNet.getState().selectObservation(e.observationKey)
      ui.showWorkspace('page', 'observations')
      return true
    case 'session':
      if (!ui.sessions.some((s) => s.id === e.sessionId)) return false
      ui.openSettings('identities')
      return true
    case 'authz': {
      const authz = useAuthz.getState()
      const entry = authz.entries.find((x) => x.id === e.entryId)
      if (!entry) return false
      if (ui.siteFilter && entry.host !== ui.siteFilter) ui.setSiteFilter(null)
      authz.select(e.entryId)
      ui.showWorkspace('authz')
      return true
    }
    case 'screenshot':
      return true
  }
}

export type { EvidenceInput }
