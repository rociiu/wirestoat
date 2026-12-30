import type { ComponentProps } from 'react'

/** Wrap text visually while retaining a single-line field's value and Enter behavior. */
export function WrappingInput({ onChange, onKeyDown, ...props }: Omit<ComponentProps<'textarea'>, 'onChange'> & {
  onChange: (value: string) => void
}) {
  return (
    <textarea
      {...props}
      rows={1}
      onChange={(e) => onChange(e.currentTarget.value.replace(/[\r\n]/g, ''))}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        onKeyDown?.(e)
        if (e.defaultPrevented || e.key !== 'Enter') return
        e.preventDefault()
        e.currentTarget.form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
      }}
    />
  )
}
