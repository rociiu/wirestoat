import { useCallback, useEffect, useState } from 'react'
import { LARGE_BODY_BYTES, type BodyResult, type NetworkRequest } from '@shared/types'
import { ByteLru } from '@shared/lru'

export type BodyState =
  | { status: 'pending' } // request still in flight
  | { status: 'loading' }
  | { status: 'large'; size: number; load: () => void }
  | { status: 'error'; error: string }
  | { status: 'ready'; body: BodyResult }

const cache = new ByteLru<BodyResult>(32 * 1024 * 1024)
const postCache = new ByteLru<string | null>(16 * 1024 * 1024)
let cacheGeneration = 0
export function clearBodyCaches(): void {
  cacheGeneration++
  cache.clear()
  postCache.clear()
}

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
    if (!id) {
      setState({ status: 'pending' })
      return
    }
    const hit = cache.get(id)
    if (hit) return setState({ status: 'ready', body: hit })
    if (!finished || !hasResponse) return setState({ status: 'pending' })
    if (size > LARGE_BODY_BYTES && forced !== id) return setState({ status: 'large', size, load })
    let live = true
    const generation = cacheGeneration
    setState({ status: 'loading' })
    void window.wirestoat.traffic
      .getBody(id)
      .then((r) => {
        if (!live || generation !== cacheGeneration) return
        if ('error' in r) setState({ status: 'error', error: r.error })
        else {
          cache.set(id, r, r.body.length * 2)
          setState({ status: 'ready', body: r })
        }
      })
      .catch((e) => {
        if (!live || generation !== cacheGeneration) return
        const msg = e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)
        setState({ status: 'error', error: msg || 'Failed to load response body' })
      })
    return () => {
      live = false
    }
  }, [id, finished, hasResponse, size, forced, load])

  return state
}


export function useRequestBody(req: NetworkRequest | undefined): { loading: boolean; body: string | null } {
  const [body, setBody] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const id = req?.id
  const inline = req?.postData
  const has = req?.hasPostData

  useEffect(() => {
    if (!id) {
      setBody(null)
      setLoading(false)
      return
    }
    if (inline !== undefined) return setBody(inline), setLoading(false)
    if (!has) return setBody(null), setLoading(false)
    if (postCache.has(id)) return setBody(postCache.get(id) ?? null), setLoading(false)
    let live = true
    const generation = cacheGeneration
    setLoading(true)
    void window.wirestoat.traffic
      .getPostData(id)
      .then((r) => {
        if (!live || generation !== cacheGeneration) return
        postCache.set(id, r, (r?.length ?? 0) * 2 + 32)
        setBody(r)
        setLoading(false)
      })
      .catch(() => {
        if (!live || generation !== cacheGeneration) return
        setBody(null)
        setLoading(false)
      })
    return () => {
      live = false
    }
  }, [id, inline, has])

  return { loading, body }
}
