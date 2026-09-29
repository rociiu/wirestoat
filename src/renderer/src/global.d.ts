import type { TracebitApi } from '@shared/ipc'

declare global {
  interface Window {
    tracebit: TracebitApi
  }
}
export {}
