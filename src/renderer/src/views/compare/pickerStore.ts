import { create } from 'zustand'

export type CompareSource =
  | { kind: 'request'; id: string }
  | { kind: 'attempt'; replayId: string; attemptId: string }
  | { kind: 'intruder'; resultId: string }

interface PickerState {
  /** Set while the user is choosing the second side of a comparison. */
  from: CompareSource | null
  a: CompareSource | null
  b: CompareSource | null
  setPair(a: CompareSource | null, b: CompareSource | null): void
  close(): void
}

export const usePicker = create<PickerState>((set) => ({
  from: null,
  a: null,
  b: null,
  setPair: (a, b) => set({ a, b }),
  close: () => set({ from: null })
}))

export function openComparePicker(from: CompareSource): void {
  usePicker.setState({ from })
}
