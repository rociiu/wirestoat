import { useMemo } from 'react'
import type { LineOp } from '@shared/diff'

interface Row {
  left?: { text: string; kind: 'equal' | 'del' }
  right?: { text: string; kind: 'equal' | 'add' }
}

/** Pair consecutive del/add blocks into aligned rows. */
export function toRows(ops: LineOp[]): Row[] {
  const rows: Row[] = []
  let i = 0
  while (i < ops.length) {
    if (ops[i].type === 'equal') {
      rows.push({ left: { text: ops[i].text, kind: 'equal' }, right: { text: ops[i].text, kind: 'equal' } })
      i++
      continue
    }
    const dels: string[] = []
    const adds: string[] = []
    while (i < ops.length && ops[i].type !== 'equal') {
      ;(ops[i].type === 'del' ? dels : adds).push(ops[i].text)
      i++
    }
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
      rows.push({
        left: k < dels.length ? { text: dels[k], kind: 'del' } : undefined,
        right: k < adds.length ? { text: adds[k], kind: 'add' } : undefined
      })
    }
  }
  return rows
}

export function SideBySide({ ops, leftLabel, rightLabel }: { ops: LineOp[]; leftLabel: string; rightLabel: string }) {
  const rows = useMemo(() => toRows(ops), [ops])
  const MAX = 2000
  return (
    <div className="sbs selectable">
      <div className="sbs-head">
        <span>{leftLabel}</span>
        <span>{rightLabel}</span>
      </div>
      {rows.slice(0, MAX).map((r, i) => (
        <div className="sbs-row" key={i}>
          <div className={`sbs-cell${r.left ? ` ${r.left.kind}` : ' empty'}`}>{r.left?.text}</div>
          <div className={`sbs-cell${r.right ? ` ${r.right.kind}` : ' empty'}`}>{r.right?.text}</div>
        </div>
      ))}
      {rows.length > MAX && <div className="muted pad">…{rows.length - MAX} more lines not shown</div>}
    </div>
  )
}
