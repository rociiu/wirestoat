import { useRef, type KeyboardEvent } from 'react'

/**
 * Make a clickable non-button row or disclosure header keyboard-focusable and activatable via Enter/Space.
 * Ignores key events originating from nested controls (inputs, checkboxes, buttons).
 */
export function clickableRowProps(onActivate: () => void) {
  return {
    tabIndex: 0,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.target !== e.currentTarget) return
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        onActivate()
      }
    }
  }
}

/**
 * Maintain stable per-row React keys for editable lists whose items do not carry persistent IDs.
 * Call `removeKey(index)` before removing an item and `appendKey()` when appending one so deleting
 * an earlier row preserves focus and DOM identity on remaining rows.
 */
export function useStableRowKeys(length: number) {
  const nextIdRef = useRef(0)
  const keysRef = useRef<string[]>([])
  while (keysRef.current.length < length) {
    keysRef.current.push(`row-${nextIdRef.current++}`)
  }
  if (keysRef.current.length > length) {
    keysRef.current.length = length
  }
  const removeKey = (index: number) => {
    keysRef.current.splice(index, 1)
  }
  const appendKey = () => {
    keysRef.current.push(`row-${nextIdRef.current++}`)
  }
  return { keys: keysRef.current, removeKey, appendKey }
}
