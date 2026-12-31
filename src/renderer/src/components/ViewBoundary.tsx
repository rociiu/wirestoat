import { Component, type ErrorInfo, type ReactNode } from 'react'
import { flushDrafts } from '@/lib/drafts'

export class ViewBoundary extends Component<{ children: ReactNode; shell?: boolean }> {
  state = { failed: false, saveFailed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ViewBoundary]', error, info.componentStack)
    if (this.props.shell) window.wirestoat.layout.setPageVisible(false)
  }

  reset = async () => {
    if (!this.props.shell) return this.setState({ failed: false, saveFailed: false })
    try {
      await flushDrafts()
      window.location.reload()
    } catch {
      this.setState({ saveFailed: true })
    }
  }

  discardAndReopen = () => {
    window.location.reload()
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="start-screen" role="alert">
        <div className="inner">
          <h1>This view stopped working</h1>
          <p>{this.state.saveFailed ? 'Could not save your edits. Retry to save before reopening, or discard unsaved edits.' :
            this.props.shell ? 'Reopen the interface to continue.' : 'Try again or choose another view from the sidebar.'}</p>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
            <button className="btn primary" onClick={this.reset}>
              {this.props.shell ? 'Save and reopen' : 'Reset view'}
            </button>
            {this.props.shell && this.state.saveFailed && (
              <button className="btn" onClick={this.discardAndReopen}>
                Discard &amp; reopen
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }
}
