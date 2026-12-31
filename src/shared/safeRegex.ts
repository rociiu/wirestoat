/**
 * Lightweight static ReDoS guard for untrusted / user-supplied regular expressions.
 * Rejects patterns with backreferences, nested quantifiers, quantified alternations,
 * or excessive wildcard spans that can trigger catastrophic backtracking on the JS thread.
 */
export const DEFAULT_MAX_REGEX_LEN = 512

interface GroupFrame {
  hasQuantifier: boolean
  hasAlternation: boolean
}

function readQuantifier(source: string, pos: number): { end: number; unbounded: boolean; repeatsMultiple: boolean } | null {
  const ch = source[pos]
  if (ch === '*' || ch === '+') {
    const lazy = source[pos + 1] === '?' ? 1 : 0
    return { end: pos + 1 + lazy, unbounded: true, repeatsMultiple: true }
  }
  if (ch === '?') {
    const lazy = source[pos + 1] === '?' ? 1 : 0
    return { end: pos + 1 + lazy, unbounded: false, repeatsMultiple: false }
  }
  if (ch === '{') {
    const m = source.slice(pos).match(/^\{(\d+)(,(\d*))?\}\??/)
    if (m) {
      const min = Number(m[1])
      const hasComma = m[2] !== undefined
      const maxStr = m[3]
      const unbounded = hasComma && maxStr === ''
      const max = unbounded ? Infinity : hasComma ? Number(maxStr) : min
      return { end: pos + m[0].length, unbounded, repeatsMultiple: max >= 2 }
    }
  }
  return null
}

export function isSafeRegex(source: string, maxLen = DEFAULT_MAX_REGEX_LEN): boolean {
  if (!source || source.length > maxLen) return false
  const stack: GroupFrame[] = []
  let inClass = false
  let unboundedWildcards = 0
  let lastAtomWasWildcard = false
  let lastClosedGroup: GroupFrame | null = null

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]

    if (ch === '\\') {
      const next = source[i + 1]
      if (next === undefined) return false
      if (!inClass) {
        // Reject numeric backreferences (\1..\9) and named backreferences (\k<...>)
        if ((next >= '1' && next <= '9') || next === 'k') return false
        lastAtomWasWildcard = next === 's' || next === 'S' || next === 'w' || next === 'W' || next === 'd' || next === 'D'
        lastClosedGroup = null
      }
      i++
      continue
    }

    if (inClass) {
      if (ch === ']') {
        inClass = false
        lastAtomWasWildcard = true
        lastClosedGroup = null
      }
      continue
    }

    if (ch === '[') {
      inClass = true
      lastClosedGroup = null
      continue
    }

    if (ch === '(') {
      stack.push({ hasQuantifier: false, hasAlternation: false })
      if (stack.length > 24) return false
      // Skip non-capturing / lookaround / named-group prefixes
      if (source[i + 1] === '?') {
        if (source[i + 2] === ':' || source[i + 2] === '=' || source[i + 2] === '!') {
          i += 2
        } else if (source[i + 2] === '<' && (source[i + 3] === '=' || source[i + 3] === '!')) {
          i += 3
        } else if (source[i + 2] === '<') {
          const closeAngle = source.indexOf('>', i + 3)
          if (closeAngle !== -1) i = closeAngle
        }
      }
      lastAtomWasWildcard = false
      lastClosedGroup = null
      continue
    }

    if (ch === ')') {
      const closed = stack.pop()
      if (!closed) return false
      lastClosedGroup = closed
      lastAtomWasWildcard = false
      continue
    }

    if (ch === '|') {
      if (stack.length) stack[stack.length - 1].hasAlternation = true
      lastAtomWasWildcard = false
      lastClosedGroup = null
      continue
    }

    if (ch === '*' || ch === '+' || ch === '?' || ch === '{') {
      const q = readQuantifier(source, i)
      if (q) {
        if (q.repeatsMultiple) {
          if (lastClosedGroup) {
            if (lastClosedGroup.hasQuantifier) return false
            if (lastClosedGroup.hasAlternation && q.unbounded) return false
          }
          for (const frame of stack) frame.hasQuantifier = true
        }
        if (q.unbounded && lastAtomWasWildcard) {
          unboundedWildcards++
          if (unboundedWildcards >= 6) return false
        }
        i = q.end - 1
        lastAtomWasWildcard = false
        lastClosedGroup = null
        continue
      }
    }

    lastAtomWasWildcard = ch === '.'
    lastClosedGroup = null
  }

  return !inClass && stack.length === 0
}

export function compileSafeRegex(source: string, flags = '', maxLen = DEFAULT_MAX_REGEX_LEN): RegExp | null {
  if (!isSafeRegex(source, maxLen)) return null
  try {
    return new RegExp(source, flags)
  } catch {
    return null
  }
}
