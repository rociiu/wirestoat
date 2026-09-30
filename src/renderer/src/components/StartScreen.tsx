import { Logo } from './Icon'

/** Shown behind the (hidden) page view when the active tab is blank. Project, scope and identity are in the status bar. */
export function StartScreen() {
  return (
    <div className="start-screen">
      <div className="inner">
        <Logo size={48} />
        <h1>Tracebit</h1>
        <p>
          Browse, inspect, modify, replay and understand web traffic — without leaving the browser. Press <kbd>⌘L</kbd> and enter a URL to begin.
        </p>
        <p className="muted">
          <kbd>⌘K</kbd> searches traffic and runs any command.
        </p>
      </div>
    </div>
  )
}
