import { WrappingInput } from '@/components/WrappingInput'
import { Icon } from '@/components/Icon'
import { useStableRowKeys } from '@/lib/a11y'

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
  const { keys, removeKey, appendKey } = useStableRowKeys(rows.length)
  const set = (i: number, col: 0 | 1, v: string) => onChange(rows.map((r, j) => (j === i ? (col === 0 ? [v, r[1]] : [r[0], v]) : r)) as Array<[string, string]>)
  return (
    <div className="pairs">
      {rows.map(([k, v], i) => (
        <div className="pair" key={keys[i]}>
          <WrappingInput className="input mono" value={k} aria-label={namePlaceholder} placeholder={namePlaceholder} spellCheck={false} onChange={(text) => set(i, 0, text)} />
          <WrappingInput className="input mono" value={v} aria-label={valuePlaceholder} placeholder={valuePlaceholder} spellCheck={false} onChange={(text) => set(i, 1, text)} />
          <button
            className="icon-btn sm"
            aria-label="Remove row"
            onClick={() => {
              removeKey(i)
              onChange(rows.filter((_, j) => j !== i))
            }}
          >
            <Icon name="close" size={11} />
          </button>
        </div>
      ))}
      <button
        className="btn sm ghost"
        onClick={() => {
          appendKey()
          onChange([...rows, ['', '']])
        }}
      >
        <Icon name="plus" size={11} /> Add
      </button>
    </div>
  )
}
