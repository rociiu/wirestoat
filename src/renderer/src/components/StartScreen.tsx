import { formatShortcut } from '@/lib/theme'
import { useUi } from '@/store'
import { Logo } from './Icon'

export function StartScreen() {
  const openSettings = useUi((s) => s.openSettings)
  const setPaletteOpen = useUi((s) => s.setPaletteOpen)
  return (
    <div className="start-screen">
      <div className="inner">
        <Logo size={40} />
        <h1>Welcome to Tracebit</h1>
        <p>Press <kbd>{formatShortcut('⌘L')}</kbd> to enter an address.</p>
        <p>Use the sidebar to switch projects and workspaces. Project data is stored locally on this device.</p>
        <div className="welcome-actions">
          <button className="btn" onClick={() => setPaletteOpen(true)}>
            Search &amp; commands <kbd>{formatShortcut('⌘K')}</kbd>
          </button>
          <button className="btn" onClick={() => openSettings('appearance')}>Appearance</button>
        </div>
      </div>
    </div>
  )
}
