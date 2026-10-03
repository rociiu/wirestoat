import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { formatBytes, formatClock } from '@shared/format'
import type { NetworkRequest, WsFrame } from '@shared/types'
import { useUi } from '@/store'
import { useNet } from '@/netStore'
import { useWs } from '@/wsStore'
import { sendToDecoder } from '@/decoderStore'
import { copyText } from '@/lib/clipboard'
import { saveWsFrame } from '@/lib/evidence'
import { addWsFrameToNote } from '@/lib/noteLinks'
import { Icon } from '@/components/Icon'
import { BodyView, Toggle } from '../network/parts'
import { useAllRequests } from '../network/RequestSplit'
import { MasterPane, matchesWords } from './MasterPane'

type Dir = 'all' | 'sent' | 'received'

function preview(f: WsFrame): string {
  if (f.opcode === 2) return `binary · ${formatBytes(f.size)}`
  if (f.opcode !== 1) return `control frame (opcode ${f.opcode})`
  return f.data.replace(/\s+/g, ' ').slice(0, 300)
}

/** Traffic → WebSockets: connections and their messages (kept in memory only). */
export function WebSocketsView({ lead }: { lead?: ReactNode }) {
  const net = useNet()
  const sessions = useUi((s) => s.sessions)
  const all = useAllRequests()
  const version = useWs((s) => s.version)
  const [filter, setFilter] = useState('')
  const [dir, setDir] = useState<Dir>('all')
  const [pretty, setPretty] = useState(true)

  const conns = useMemo(() => all.filter((r) => r.resourceType === 'WebSocket').reverse(), [all])
  const conn = conns.find((c) => c.id === net.wsId) ?? conns[0]
  const frames = useMemo(() => (conn ? (useWs.getState().frames.get(conn.id) ?? []) : []), [conn, version]) // eslint-disable-line react-hooks/exhaustive-deps
  const shown = frames.filter((f) => (dir === 'all' || f.direction === dir) && (!filter || matchesWords(filter, f.data)))
  const selected = frames.find((f) => f.seq === net.wsSeq)

  // After a UI reload the renderer has no frames yet; the main process still does.
  useEffect(() => {
    if (conn && !useWs.getState().frames.has(conn.id)) void window.tracebit.traffic.wsFrames(conn.id).then((f) => f.length && useWs.getState().load(conn.id, f))
  }, [conn])

  return (
    <div className="net-view">
      <div className="net-toolbar">
        {lead}
        <div className="search">
          <Icon name="search" size={13} />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter messages…" spellCheck={false} onKeyDown={(e) => e.key === 'Escape' && setFilter('')} />
        </div>
        <Toggle
          value={dir}
          onChange={(v) => setDir(v as Dir)}
          options={[
            { id: 'all', label: 'All' },
            { id: 'sent', label: '↑ Sent' },
            { id: 'received', label: '↓ Received' }
          ]}
        />
      </div>
      <MasterPane storageKey="websockets" initial={110}>
        {conns.length === 0 ? (
          <div className="panel-empty">No WebSocket connections yet.</div>
        ) : (
          <div className="mlist">
            {conns.map((c) => (
              <ConnRow key={c.id} c={c} count={useWs.getState().frames.get(c.id)?.length ?? 0} selected={c.id === conn?.id} identity={sessions.length > 1 ? sessions.find((s) => s.id === c.sessionId) : undefined} onSelect={() => net.selectWs(c.id)} />
            ))}
          </div>
        )}
      </MasterPane>
      {conn && (
        <div className="ws-split">
          <div className="ws-messages">
            {shown.length === 0 ? (
              <div className="panel-empty">{frames.length ? 'No messages match.' : 'No messages on this connection yet.'}</div>
            ) : (
              shown.map((f) => (
                <div key={f.seq} className={`ws-msg${f.seq === selected?.seq ? ' selected' : ''}`} onClick={() => net.selectWs(conn.id, f.seq)}>
                  <span className={`ws-dir ${f.direction}`}>{f.direction === 'sent' ? '↑' : '↓'}</span>
                  <span className="mtime">{formatClock(f.timestamp)}</span>
                  <span className="ws-preview mono">{preview(f)}</span>
                  <span className="muted small">{formatBytes(f.size)}</span>
                </div>
              ))
            )}
          </div>
          {selected && (
            <div className="ws-detail">
              <div className="detail-bar">
                <span className={`ws-dir ${selected.direction}`}>{selected.direction === 'sent' ? '↑ Sent' : '↓ Received'}</span>
                <span className="muted small mono">
                  #{selected.seq} · {formatClock(selected.timestamp)} · {formatBytes(selected.size)}
                  {selected.truncated ? ' · truncated' : ''}
                </span>
                <span className="grow" />
                <button className="icon-btn sm" title="Copy message" onClick={() => copyText(selected.data, 'Message copied')}>
                  <Icon name="copy" size={12} />
                </button>
                <button className="btn sm" onClick={() => sendToDecoder(selected.data)}>→ Decoder</button>
                <button className="btn sm ghost" onClick={() => saveWsFrame(conn, selected)}>Add to Finding…</button>
                <button className="btn sm ghost" onClick={() => addWsFrameToNote(conn, selected)}>Add to Note…</button>
              </div>
              <div className="pane-scroll">
                {selected.opcode === 2 ? (
                  <div className="notice">Binary message, shown as Base64.</div>
                ) : null}
                <BodyView text={selected.data} mime={selected.opcode === 1 ? undefined : 'application/octet-stream'} pretty={pretty} onPretty={setPretty} label="Message" />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function ConnRow({ c, count, selected, identity, onSelect }: { c: NetworkRequest; count: number; selected: boolean; identity?: { color: string; name: string }; onSelect: () => void }) {
  const open = !c.finished
  return (
    <div className={`mrow${selected ? ' selected' : ''}`} onClick={onSelect} title={c.url}>
      <span className={`kind-pill ${open ? 'k-open' : 'k-closed'}`}>{open ? 'Open' : 'Closed'}</span>
      {identity && <span className="id-dot" style={{ background: identity.color }} title={`Identity: ${identity.name}`} />}
      <span className="mlabel mono">
        {c.host}
        {c.path}
      </span>
      <span className="muted small nowrap">{count} message{count === 1 ? '' : 's'}</span>
      <span className="mtime">{formatClock(c.timestamp).slice(0, 8)}</span>
    </div>
  )
}
