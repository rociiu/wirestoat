import { useEffect, useRef, useState } from 'react'
import { useUi } from '@/store'
import { useOverlay } from './Menu'
import { changeProject } from '@/lib/snapshot'
import { Settings } from './Settings'
import { ReplayAsDialog } from '../views/replay/ReplayAsDialog'
import { SaveEvidenceDialog } from '../views/notebook/SaveEvidenceDialog'
import { AddToNoteDialog } from '../views/notebook/AddToNoteDialog'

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
  const { dialog, openDialog, project, setSessions, notify } = useUi()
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
          onSubmit={(name) => void changeProject(`Creating ${name}…`, () => api.project.create(name), (s) => `Created ${s.project.name}`)}
        />
      )
    case 'newIdentity':
      return (
        <TextPrompt
          title="New Identity"
          label="Identity name (e.g. Alice, Admin, Anonymous)"
          initial=""
          confirm="Create"
          extra={{ key: 'ephemeral', label: 'Ephemeral — wiped when Tracebit quits' }}
          onClose={close}
          onSubmit={(name, ephemeral) =>
            void api.session.create(name, ephemeral).then((s) => {
              setSessions([...useUi.getState().sessions, s])
              notify(`Identity “${s.name}” created`)
            })
          }
        />
      )
    case 'deleteProject':
      return (
        <Modal title="Delete project?" onClose={close}>
          <p style={{ margin: 0, color: 'var(--text-muted)' }}>
            “{project?.name}” and its captured traffic, scope and Replay history will be removed from this computer. Identity browser data is not erased.
          </p>
          <div className="actions">
            <button className="btn" onClick={close}>Cancel</button>
            <button
              className="btn primary"
              onClick={() => {
                if (project) void changeProject(`Deleting ${project.name}…`, () => api.project.remove(project.id), () => `Deleted ${project.name}`)
                close()
              }}
            >
              Delete
            </button>
          </div>
        </Modal>
      )
    case 'settings':
      return <Settings section={dialog.section} />
    case 'replayAs':
      return <ReplayAsDialog replayId={dialog.replayId} />
    case 'saveEvidence':
      return <SaveEvidenceDialog evidence={dialog.evidence} suggestedTitle={dialog.suggestedTitle} />
    case 'addToNote':
      return <AddToNoteDialog link={dialog.link} suggestedTitle={dialog.suggestedTitle} />
  }
}
