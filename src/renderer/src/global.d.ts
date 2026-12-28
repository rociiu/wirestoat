/// <reference types="vite/client" />
import type { WirestoatApi } from '@shared/ipc'

declare global {
  interface Window {
    wirestoat: WirestoatApi
  }
}
export {}
