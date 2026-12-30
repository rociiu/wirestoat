import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useUi } from '@/store'
import { Icon } from './Icon'

export function Notifications() {
  const toast = useUi(s => s.toast)
  const errors = useUi(s => s.errors)
  const dismissError = useUi(s => s.dismissError)
  const overlays = useUi(s => s.overlays)
  const dialog = useUi(s => s.dialog)
  const [host, setHost] = useState<HTMLElement | null>(null)
  // Messages belong inside the current focus boundary, even while a sheet is open.
  useLayoutEffect(() => {
    const dialogs = document.querySelectorAll<HTMLElement>('[aria-modal="true"]')
    const modal = Array.from(dialogs).findLast(el => !el.closest('[inert]'))
    setHost(modal ?? null)
  }, [overlays, dialog, toast, errors])
  if (!toast && !errors.length) return null
  const messages = (
    <div className="notifications">
      {toast && <div className={`toast ${toast.tone}`} role="status">
        <strong>{{ success: 'Done', info: 'Info', warning: 'Notice', error: 'Error' }[toast.tone]}</strong>
        <span key={toast.message}>{toast.message}</span>
      </div>}
      {errors.length > 0 && <div className="toast error" role="alert">
        <strong>Error{errors.length > 1 && ` (1 of ${errors.length})`}</strong>
        <span key={errors[0]}>{errors[0]}</span>
        <button type="button" className="icon-btn" aria-label="Dismiss error" onClick={() => {
          if (errors.length === 1 && host) host.focus({ preventScroll: true })
          dismissError()
        }}>
          <Icon name="close" size={14} />
        </button>
      </div>}
    </div>
  )
  return host ? createPortal(messages, host) : messages
}
