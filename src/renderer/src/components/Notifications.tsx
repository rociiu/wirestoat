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
  const nativeView = useUi(s => !s.browserDetached && (s.browserShown || s.workspaceTab === 'browser'))
  const [host, setHost] = useState<HTMLElement | null>(null)
  // Messages belong inside the current focus boundary, even while a sheet is open.
  useLayoutEffect(() => {
    const dialogs = document.querySelectorAll<HTMLElement>('[aria-modal="true"]')
    const modal = Array.from(dialogs).findLast(el => !el.closest('[inert]'))
    // An embedded native view can cover floating DOM elements above the footer.
    const footer = nativeView ? document.querySelector<HTMLElement>('.notification-slot') : null
    setHost(modal ?? footer ?? document.body)
  }, [overlays, dialog, nativeView, toast, errors])
  if (!host || (!toast && !errors.length)) return null
  return createPortal(
    <div className="notifications">
      {toast && (!errors.length || !host.classList.contains('notification-slot')) && <div className={`toast ${toast.tone}`} role="status">
        <strong>{{ success: 'Done', info: 'Info', warning: 'Notice', error: 'Error' }[toast.tone]}</strong>
        <span title={toast.message}>{toast.message}</span>
      </div>}
      {errors.length > 0 && <div className="toast error" role="alert">
        <strong>Error{errors.length > 1 && ` (1 of ${errors.length})`}</strong>
        <span title={errors[0]}>{errors[0]}</span>
        <button type="button" className="icon-btn" aria-label="Dismiss error" onClick={() => {
          if (errors.length === 1 && host.matches('[aria-modal]')) host.focus({ preventScroll: true })
          dismissError()
        }}>
          <Icon name="close" size={14} />
        </button>
      </div>}
    </div>, host
  )
}
