import { useEffect, useState } from 'react'
import type { Observation } from '@shared/observations'
import { useTraffic } from '@/traffic'

/**
 * Observations are computed in the main process (it holds cached response
 * bodies). Refreshed shortly after traffic stops changing, while mounted.
 */
export function useObservations(): Observation[] | null {
  const version = useTraffic((s) => s.version)
  const [obs, setObs] = useState<Observation[] | null>(null)
  useEffect(() => {
    let live = true
    const t = setTimeout(() => void window.tracebit.traffic.observations().then((o) => live && setObs(o)), obs ? 800 : 0)
    return () => {
      live = false
      clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version])
  return obs
}
