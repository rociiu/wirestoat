import { useUi } from '@/store'

export async function copyText(text: string, what = 'Copied'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    useUi.getState().notify(what, 'success')
  } catch {
    useUi.getState().notify('Copy failed', 'error')
  }
}
