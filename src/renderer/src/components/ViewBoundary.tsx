import { Component, type ReactNode } from 'react'
import { flushDrafts } from '@/lib/drafts'

export class ViewBoundary extends Component<{ children: ReactNode; shell?: boolean }> {
  state = { failed: false, saveFailed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch() {
    if (this.props.shell) window.wirestoat.layout.setPageVisible(false)
  }

  reset = async () => {
    if (!this.props.shell) return this.setState({ failed: false })
    try {
      await flushDrafts()
      window.location.reload()
    } catch {
      this.setState({ saveFailed: true })
    }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="start-screen" role="alert">
        <div className="inner">
          <h1>This view stopped working</h1>
          <p>{this.state.saveFailed ? 'Could not save your edits. Retry to save before reopening.' :
            this.props.shell ? 'Reopen the interface to continue.' : 'Try again or choose another view from the sidebar.'}</p>
          <button className="btn primary" onClick={this.reset}>
            {this.props.shell ? 'Save and reopen' : 'Reset view'}
          </button>
        </div>
      </div>
    )
  }
}
