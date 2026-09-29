import { useEffect, useRef, useState } from 'react'
import { useUi } from '@/store'
import { useOverlay } from './Menu'
import { applyAppSnapshot } from '@/lib/snapshot'

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  useOverlay(true)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  )
}

function TextPrompt({
  title,
  label,
  initial = '',
  confirm,
  extra,
  onSubmit,
  onClose
}: {
  title: string
  label: string
  initial?: string
  confirm: string
  extra?: { label: string; key: string }
  onSubmit: (value: string, extra: boolean) => void
  onClose: () => void
}) {
  const [value, setValue] = useState(initial)
  const [flag, setFlag] = useState(false)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => ref.current?.select(), [])
  return (
    <Modal title={title} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim()) {
            onSubmit(value.trim(), flag)
            onClose()
          }
        }}
      >
        <label style={{ color: 'var(--text-muted)' }}>{label}</label>
        <input ref={ref} className="input full" style={{ marginTop: 6 }} value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        {extra && (
          <label className="check">
            <input type="checkbox" checked={flag} onChange={(e) => setFlag(e.target.checked)} />
            {extra.label}
          </label>
        )}
        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={!value.trim()}>{confirm}</button>
        </div>
      </form>
    </Modal>
  )
}

export function Dialogs() {
  const { dialog, openDialog, project, sessions, projects, setProjects, setSessions, notify } = useUi()
  const api = window.tracebit
  const close = () => openDialog(null)
  if (!dialog) return null

  switch (dialog.kind) {
    case 'newProject':
      return (
        <TextPrompt
          title="New Project"
          label="Project name"
          initial="Untitled project"
          confirm="Create"
          onClose={close}
          onSubmit={(name) => void api.project.create(name).then((s) => (applyAppSnapshot(s), notify(`Created ${name}`)))}
        />
      )
    case 'renameProject':
      return (
        <TextPrompt
          title="Rename Project"
          label="Project name"
          initial={project?.name}
          confirm="Rename"
          onClose={close}
          onSubmit={(name) => project && void api.project.rename(project.id, name).then(setProjects)}
        />
      )
    case 'newSession':
      return (
        <TextPrompt
          title="New Session"
          label="Session name (e.g. User A, Anonymous)"
          initial=""
          confirm="Create"
          extra={{ key: 'ephemeral', label: 'Ephemeral — wiped when Tracebit quits' }}
          onClose={close}
          onSubmit={(name, ephemeral) =>
            void api.session.create(name, ephemeral).then((s) => {
              setSessions([...useUi.getState().sessions, s])
              notify(`Session “${s.name}” created`)
            })
          }
        />
      )
    case 'deleteProject':
      return (
        <Modal title="Delete project?" onClose={close}>
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>
            “{project?.name}” and its captured traffic, scope and Replay history will be removed from this computer. Browser session data is not
            erased.
          </p>
          <div className="actions">
            <button className="btn" onClick={close}>Cancel</button>
            <button
              className="btn primary"
              onClick={() => {
                if (project) void api.project.remove(project.id).then(applyAppSnapshot)
                close()
              }}
            >
              Delete
            </button>
          </div>
        </Modal>
      )
    case 'sessions':
      return (
        <Modal title="Sessions" onClose={close}>
          <p style={{ margin: '0 0 10px', color: 'var(--text-muted)' }}>
            Each session has its own cookies, storage and cache. Deleting one closes its tabs.
          </p>
          {sessions.map((s) => (
            <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0' }}>
              <span className="dot" style={{ background: s.color }} />
              <span style={{ flex: 1 }}>{s.name}{s.ephemeral ? ' · ephemeral' : ''}</span>
              <button
                className="btn sm danger"
                disabled={sessions.length <= 1}
                onClick={() => void api.session.remove(s.id).then(setSessions)}
              >
                Delete
              </button>
            </div>
          ))}
          <div className="actions">
            <button className="btn" onClick={() => openDialog({ kind: 'newSession' })}>New Session…</button>
            <button className="btn primary" onClick={close}>Done</button>
          </div>
        </Modal>
      )
  }
  void projects
}
