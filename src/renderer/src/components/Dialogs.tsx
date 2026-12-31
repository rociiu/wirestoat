import { modalFocus } from '@/lib/modalFocus'
import { useEffect, useRef, useState } from 'react'
import type { BrowserAuthPrompt } from '@shared/types'
import { useUi } from '@/store'
import { useOverlay } from './Menu'
import { WrappingInput } from './WrappingInput'
import { changeProject } from '@/lib/snapshot'
import { isCurrentProject, projectGeneration } from '@/lib/projectGeneration'
import { ipcMessage } from '@/lib/ipcError'
import { parseCurl } from '@shared/importExport'
import { createReplayFrom } from '@/replayStore'
import { replayName } from '@shared/replay'
import { Settings } from './Settings'
import { UserGuide } from './UserGuide'
import { ReplayAsDialog } from '../views/replay/ReplayAsDialog'
import { SaveEvidenceDialog } from '../views/notebook/SaveEvidenceDialog'
import { AddToNoteDialog } from '../views/notebook/AddToNoteDialog'

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  useOverlay(true)
  return (
    <div className="overlay-backdrop dim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="dialog"
        ref={modalFocus}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onClose()
          }
        }}
      >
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
  allowEmpty = false,
  extra,
  onSubmit,
  onClose
}: {
  title: string
  label: string
  initial?: string
  confirm: string
  allowEmpty?: boolean
  extra?: { label: string; key: string }
  onSubmit: (value: string, extra: boolean) => void
  onClose: () => void
}) {
  const [value, setValue] = useState(initial)
  const [flag, setFlag] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => ref.current?.select(), [])
  const canSubmit = allowEmpty || !!value.trim()
  return (
    <Modal title={title} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (canSubmit) {
            onSubmit(value.trim(), flag)
            onClose()
          }
        }}
      >
        <label htmlFor="prompt-value" style={{ color: 'var(--text-muted)' }}>{label}</label>
        <WrappingInput data-initial-focus id="prompt-value" ref={ref} className="input full" style={{ marginTop: 6 }} value={value} onChange={setValue} />
        {extra && (
          <label className="check">
            <input type="checkbox" checked={flag} onChange={(e) => setFlag(e.target.checked)} />
            {extra.label}
          </label>
        )}
        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={!canSubmit}>{confirm}</button>
        </div>
      </form>
    </Modal>
  )
}

function ImportCurlDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const notify = useUi((s) => s.notify)

  const submit = async () => {
    try {
      const req = parseCurl(text)
      const created = await createReplayFrom(req, replayName({ request: req }))
      if (!created) return
      notify('Imported cURL into Repeater', 'success')
      if (useUi.getState().dialog?.kind === 'importCurl') onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <Modal title="Import cURL into Repeater" onClose={onClose}>
      <p className="muted small" style={{ marginTop: 0 }}>
        Paste a <code>curl</code> command (from DevTools, docs, or CLI). Flags like <code>-X</code>, <code>-H</code>, <code>-b</code>, <code>-d</code>, <code>--json</code>, <code>-k</code>, <code>-L</code>, and <code>--http2</code> are parsed automatically.
      </p>
      <textarea
        className="textarea mono full"
        rows={7}
        value={text}
        spellCheck={false}
        data-initial-focus
        placeholder={"curl -X POST 'https://api.example.com/v1/orders' \\\n  -H 'Authorization: Bearer ...' \\\n  --json '{\"id\": 1001}'"}
        onChange={(e) => {
          setText(e.target.value)
          if (err) setErr(null)
        }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && text.trim()) {
            e.preventDefault()
            e.stopPropagation()
            void submit()
          }
        }}
      />
      {err && <div className="notice err" style={{ marginTop: 8 }}>{err}</div>}
      <div className="actions">
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!text.trim()} onClick={() => void submit()}>
          Import into Repeater
        </button>
      </div>
    </Modal>
  )
}

function HttpAuthDialog({ prompt, onClose }: { prompt: BrowserAuthPrompt; onClose: () => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const answered = useRef(false)

  useEffect(() => {
    answered.current = false
    return () => {
      if (!answered.current) {
        answered.current = true
        void window.wirestoat.browser.respondAuth(prompt.id, null)
      }
    }
  }, [prompt.id])

  const cancel = () => {
    if (!answered.current) {
      answered.current = true
      void window.wirestoat.browser.respondAuth(prompt.id, null)
    }
    onClose()
  }

  const submit = () => {
    if (answered.current) return
    answered.current = true
    void window.wirestoat.browser.respondAuth(prompt.id, username, password)
    onClose()
  }

  return (
    <Modal title={prompt.isProxy ? 'Proxy Authentication Required' : 'HTTP Authentication Required'} onClose={cancel}>
      {prompt.crossOrigin && (
        <div className="notice warn" style={{ marginBottom: 10 }}>
          Cross-origin challenge: requested by <strong>{prompt.host}</strong> while viewing{' '}
          <code>{prompt.pageOrigin ?? 'another origin'}</code>
          {prompt.isPopup ? ' (popup window)' : ''}. Verify before entering credentials.
        </div>
      )}
      <p className="muted small" style={{ marginTop: 0 }}>
        <strong>{prompt.host}</strong>
        {prompt.isPopup ? ' (popup window)' : ''} requested <code>{prompt.scheme.toUpperCase()}</code> credentials
        {prompt.realm ? (
          <>
            {' '}for realm <code>{prompt.realm}</code>
          </>
        ) : null}
        .
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
        style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
      >
        <label className="field-row">
          <span>Username</span>
          <input
            className="input grow"
            value={username}
            spellCheck={false}
            autoComplete="username"
            data-initial-focus
            onChange={(e) => setUsername(e.target.value)}
          />
        </label>
        <label className="field-row">
          <span>Password</span>
          <input
            className="input grow"
            type="password"
            value={password}
            autoComplete="current-password"
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <div className="actions">
          <button type="button" className="btn" onClick={cancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            Sign in
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Dialogs() {
  const [chapter, setChapter] = useState(0)
  const { dialog, openDialog, project, setSessions, notify } = useUi()
  const api = window.wirestoat
  const close = () => openDialog(null)
  if (!dialog) return null

  switch (dialog.kind) {
    case 'userGuide':
      return <UserGuide chapter={chapter} onChapter={setChapter} onClose={close} />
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
          extra={{ key: 'ephemeral', label: 'Ephemeral — wiped when Wirestoat quits' }}
          onClose={close}
          onSubmit={(name, ephemeral) => {
            const gen = projectGeneration()
            void api.session
              .create(name, ephemeral)
              .then((s) => {
                if (!isCurrentProject(gen)) return
                setSessions([...useUi.getState().sessions, s])
                notify(`Identity “${s.name}” created`, 'success')
              })
              .catch((e) => isCurrentProject(gen) && notify(ipcMessage(e), 'error'))
          }}
        />
      )
    case 'deleteProject':
      return (
        <Modal title="Delete project?" onClose={close}>
          <p className="delete-description">
            <strong>“{project?.name}”</strong> and its captured traffic, scope, Repeater history, and identity browser data will be removed from this computer.
          </p>
          <div className="actions">
            <button className="btn" data-initial-focus onClick={close}>Cancel</button>
            <button
              className="btn danger"
              onClick={() => {
                if (project) void changeProject(`Deleting ${project.name}…`, () => api.project.remove(project.id), () => `Deleted ${project.name}`)
                close()
              }}
            >
              Delete project
            </button>
          </div>
        </Modal>
      )
    case 'importCurl':
      return <ImportCurlDialog onClose={close} />
    case 'httpAuth':
      return <HttpAuthDialog prompt={dialog.prompt} onClose={close} />
    case 'requestNote':
      return (
        <TextPrompt
          title={dialog.current ? 'Edit Inline Note' : 'Add Inline Note'}
          label="Inline note for this request (leave blank to clear)"
          initial={dialog.current}
          confirm="Save"
          allowEmpty
          onClose={close}
          onSubmit={(note) => {
            const gen = projectGeneration()
            void api.traffic
              .setAnnotation(dialog.requestId, { note })
              .then(() => {
                if (isCurrentProject(gen)) notify(note ? 'Request note saved' : 'Request note cleared')
              })
              .catch((e) => isCurrentProject(gen) && notify(ipcMessage(e), 'error'))
          }}
        />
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
