import { useEffect, useState } from 'react'
import type { CompareInput } from '@shared/diff'
import { snapshotToCompareInput } from '@shared/diff'
import type { ReplayRequestSnapshot } from '@shared/types'
import { useReplay } from '@/replayStore'
import { useTraffic } from '@/traffic'
import { statusText } from '@/lib/requests'
import type { CompareSource } from './pickerStore'

export interface SideData {
  label: string
  input: CompareInput
  /** Present for replay attempts, so the request that produced the response can be diffed too. */
  request?: ReplayRequestSnapshot
}

export type SideState = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ready'; data: SideData }

/** Human label for a source, used in pickers and headings. */
export function describeSource(src: CompareSource): string {
  if (src.kind === 'attempt') {
    const item = useReplay.getState().items.find((i) => i.replay.id === src.replayId)
    const a = item?.attempts.find((x) => x.id === src.attemptId)
    return a ? `${item!.replay.name} · Attempt ${a.number}${a.identity ? ` as ${a.identity.name}` : ''}` : 'Replay attempt'
  }
  const r = useTraffic.getState().map.get(src.id)
  return r ? `${r.method} ${r.path} · ${statusText(r)}` : 'Captured request'
}

async function load(src: CompareSource): Promise<SideData> {
  if (src.kind === 'attempt') {
    const item = useReplay.getState().items.find((i) => i.replay.id === src.replayId)
    const a = item?.attempts.find((x) => x.id === src.attemptId)
    if (!a) throw new Error('Attempt no longer exists')
    if (!a.response) throw new Error(`Attempt ${a.number} has no response (${a.error ?? 'request failed'})`)
    return { label: describeSource(src), input: snapshotToCompareInput(a.response, a.durationMs), request: a.request }
  }
  const r = useTraffic.getState().map.get(src.id)
  if (!r) throw new Error('Request no longer exists')
  if (!r.response) throw new Error('This request has no response')
  const body = await window.tracebit.traffic.getBody(r.id)
  if ('error' in body) throw new Error(body.error)
  const text = body.base64Encoded ? `[binary content, ${body.size} bytes]` : body.body
  return {
    label: describeSource(src),
    input: {
      status: r.response.status,
      headers: r.response.headers,
      body: text,
      size: body.size,
      durationMs: r.duration ?? 0,
      mimeType: body.base64Encoded ? (r.response.mimeType || 'application/octet-stream') : r.response.mimeType,
      truncated: body.truncated
    }
  }
}

const key = (s: CompareSource | null) => (s ? (s.kind === 'attempt' ? `a:${s.replayId}:${s.attemptId}` : `r:${s.id}`) : '')

export function useSide(src: CompareSource | null): SideState | null {
  const [state, setState] = useState<SideState | null>(null)
  const exists = useReplay((s) =>
    src?.kind === 'attempt'
      ? s.items.some((i) => i.replay.id === src.replayId && i.attempts.some((a) => a.id === src.attemptId))
      : true
  )
  const trafficExists = useTraffic((s) => (src?.kind === 'request' ? s.map.has(src.id) : true))
  const present = src ? (src.kind === 'attempt' ? exists : trafficExists) : false
  const k = key(src)
  useEffect(() => {
    if (!src) return setState(null)
    if (!present) return setState({ status: 'error', error: src.kind === 'attempt' ? 'Attempt no longer exists' : 'Request no longer exists' })
    let live = true
    setState({ status: 'loading' })
    load(src).then(
      (data) => live && setState({ status: 'ready', data }),
      (e) => live && setState({ status: 'error', error: e instanceof Error ? e.message : String(e) })
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [k, present])
  return state
}
