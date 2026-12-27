import { create } from 'zustand'
import type { TransformStep } from '@shared/decode'
import { useUi } from './store'

const defaultSteps = (): TransformStep[] => [{ id: 's0', op: 'base64Decode' }]

interface DecoderState {
  input: string
  /** True when the value arrived via "Send to Decoder": decode a JWT immediately or open pipeline. */
  autoDecode: boolean
  steps: TransformStep[]
  setInput(v: string): void
  setAutoDecode(v: boolean): void
  setSteps(steps: TransformStep[]): void
  reset(): void
}

export const useDecoder = create<DecoderState>((set) => ({
  input: '',
  autoDecode: false,
  steps: defaultSteps(),
  setInput: (input) => set({ input }),
  setAutoDecode: (autoDecode) => set({ autoDecode }),
  setSteps: (steps) => set({ steps }),
  reset: () => set({ input: '', autoDecode: false, steps: defaultSteps() })
}))

/** Put text into the Decoder and bring the Decoder tab forward. */
export function sendToDecoder(text: string): void {
  useDecoder.setState({ input: text.trim(), autoDecode: true })
  useUi.getState().showWorkspace('decoder')
}
