import { useEffect, useRef, useState } from 'react'
import type { Observation } from '@shared/observations'
import { isCurrentProject, projectGeneration } from '@/lib/projectGeneration'
import { useUi } from '@/store'
import { useTraffic } from '@/traffic'

/**
 * Observations are computed in the main process (it holds cached response
 * bodies). Refreshed shortly after traffic stops changing, while mounted.
 */
export function useObservations(): Observation[] | null {
  const version = useTraffic((s) => s.version)
  const projectId = useUi((s) => s.project?.id)
  const [obs, setObs] = useState<Observation[] | null>(null)
  const loadedRef = useRef(false)

  useEffect(() => {
    loadedRef.current = false
    setObs(null)
  }, [projectId])

  useEffect(() => {
    let live = true
    const gen = projectGeneration()
    const t = setTimeout(
      () =>
        void window.wirestoat.traffic
          .observations()
          .then((o) => {
            if (!live || !isCurrentProject(gen)) return
            loadedRef.current = true
            setObs(o)
          })
          .catch(() => {}),
      loadedRef.current ? 800 : 0
    )
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [version, projectId])
  return obs
}
