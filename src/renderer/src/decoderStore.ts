import { create } from 'zustand'
import { useUi } from './store'

interface DecoderState {
  input: string
  /** True when the value arrived via "Send to Decoder": decode a JWT immediately. */
  autoDecode: boolean
  setInput(v: string): void
  setAutoDecode(v: boolean): void
}

export const useDecoder = create<DecoderState>((set) => ({
  input: '',
  autoDecode: false,
  setInput: (input) => set({ input }),
  setAutoDecode: (autoDecode) => set({ autoDecode })
}))

/** Put text into the Decoder and bring the Decoder tab forward. */
export function sendToDecoder(text: string): void {
  useDecoder.setState({ input: text.trim(), autoDecode: true })
  useUi.getState().showWorkspace('decoder')
}
