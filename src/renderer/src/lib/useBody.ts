import { useCallback, useEffect, useState } from 'react'
import { LARGE_BODY_BYTES, type BodyResult, type NetworkRequest } from '@shared/types'

export type BodyState =
  | { status: 'pending' } // request still in flight
  | { status: 'loading' }
  | { status: 'large'; size: number; load: () => void }
  | { status: 'error'; error: string }
  | { status: 'ready'; body: BodyResult }

const cache = new Map<string, BodyResult>()

/** Lazily loads a response body. Bodies above LARGE_BODY_BYTES need an explicit click. */
export function useResponseBody(req: NetworkRequest | undefined): BodyState {
  const [state, setState] = useState<BodyState>({ status: 'loading' })
  const [forced, setForced] = useState<string | null>(null)
  const id = req?.id
  const finished = req?.finished
  const hasResponse = !!req?.response
  const size = req?.response?.bodySize ?? req?.response?.size ?? 0

  const load = useCallback(() => setForced(id ?? null), [id])

  useEffect(() => {
    if (!id) return
    const hit = cache.get(id)
    if (hit) return setState({ status: 'ready', body: hit })
    if (!finished || !hasResponse) return setState({ status: 'pending' })
    if (size > LARGE_BODY_BYTES && forced !== id) return setState({ status: 'large', size, load })
    let live = true
    setState({ status: 'loading' })
    void window.tracebit.traffic.getBody(id).then((r) => {
      if (!live) return
      if ('error' in r) setState({ status: 'error', error: r.error })
      else {
        if (r.size < 4 * 1024 * 1024) cache.set(id, r)
        setState({ status: 'ready', body: r })
      }
    })
    return () => {
      live = false
    }
  }, [id, finished, hasResponse, size, forced, load])

  return state
}

const postCache = new Map<string, string | null>()

export function useRequestBody(req: NetworkRequest | undefined): { loading: boolean; body: string | null } {
  const [body, setBody] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const id = req?.id
  const inline = req?.postData
  const has = req?.hasPostData

  useEffect(() => {
    if (!id) return
    if (inline !== undefined) return setBody(inline), setLoading(false)
    if (!has) return setBody(null), setLoading(false)
    if (postCache.has(id)) return setBody(postCache.get(id) ?? null), setLoading(false)
    let live = true
    setLoading(true)
    void window.tracebit.traffic.getPostData(id).then((r) => {
      if (!live) return
      postCache.set(id, r)
      setBody(r)
      setLoading(false)
    })
    return () => {
      live = false
    }
  }, [id, inline, has])

  return { loading, body }
}
