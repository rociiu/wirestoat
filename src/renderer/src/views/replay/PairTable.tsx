import { Icon } from '@/components/Icon'

/** Editable name/value rows (headers, query params, cookies). */
export function PairTable({
  rows,
  onChange,
  namePlaceholder = 'Name',
  valuePlaceholder = 'Value'
}: {
  rows: Array<[string, string]>
  onChange: (rows: Array<[string, string]>) => void
  namePlaceholder?: string
  valuePlaceholder?: string
}) {
  const set = (i: number, col: 0 | 1, v: string) => onChange(rows.map((r, j) => (j === i ? (col === 0 ? [v, r[1]] : [r[0], v]) : r)) as Array<[string, string]>)
  return (
    <div className="pairs">
      {rows.map(([k, v], i) => (
        <div className="pair" key={i}>
          <input className="input mono" value={k} placeholder={namePlaceholder} spellCheck={false} onChange={(e) => set(i, 0, e.target.value)} />
          <input className="input mono" value={v} placeholder={valuePlaceholder} spellCheck={false} onChange={(e) => set(i, 1, e.target.value)} />
          <button className="icon-btn sm" aria-label="Remove row" onClick={() => onChange(rows.filter((_, j) => j !== i))}>
            <Icon name="close" size={11} />
          </button>
        </div>
      ))}
      <button className="btn sm ghost" onClick={() => onChange([...rows, ['', '']])}>
        <Icon name="plus" size={11} /> Add
      </button>
    </div>
  )
}
