import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { formatBytes, formatClock } from '@shared/format'
import type { NetworkRequest, WsFrame } from '@shared/types'
import { useUi } from '@/store'
import { useNet } from '@/netStore'
import { useWs } from '@/wsStore'
import { sendToDecoder } from '@/decoderStore'
import { ipcMessage } from '@/replayStore'
import { copyText } from '@/lib/clipboard'
import { clickableRowProps } from '@/lib/a11y'
import { saveWsFrame } from '@/lib/evidence'
import { addWsFrameToNote } from '@/lib/noteLinks'
import { isCurrentProject, projectGeneration } from '@/lib/projectGeneration'
import { Icon } from '@/components/Icon'
import { BodyView, Toggle } from '../network/parts'
import { useAllRequests } from '../network/RequestSplit'
import { MasterPane, matchesWords } from './MasterPane'

type Dir = 'all' | 'sent' | 'received'
type WsMode = 'captured' | 'client'

function preview(f: WsFrame): string {
  if (f.opcode === 2) return `binary · ${formatBytes(f.size)}`
  if (f.opcode !== 1) return `control frame (opcode ${f.opcode})`
  return f.data.replace(/\s+/g, ' ').slice(0, 300)
}

function VirtualWsFrameList({
  frames,
  selectedSeq,
  onSelect,
  empty
}: {
  frames: WsFrame[]
  selectedSeq: number | undefined
  onSelect: (seq: number) => void
  empty: ReactNode
}) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: frames.length,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => 28,
    overscan: 16
  })
  return (
    <div className="ws-messages" ref={scrollerRef}>
      {frames.length === 0 ? (
        empty
      ) : (
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative', width: '100%' }}>
          {virtualizer.getVirtualItems().map((vRow) => {
            const f = frames[vRow.index]
            if (!f) return null
            return (
              <div
                key={f.seq}
                className={`ws-msg${f.seq === selectedSeq ? ' selected' : ''}`}
                style={{ position: 'absolute', top: 0, left: 0, right: 0, transform: `translateY(${vRow.start}px)` }}
                onClick={() => onSelect(f.seq)}
                {...clickableRowProps(() => onSelect(f.seq))}
              >
                <span className={`ws-dir ${f.direction}`}>{f.direction === 'sent' ? '↑' : '↓'}</span>
                <span className="mtime">{formatClock(f.timestamp)}</span>
                <span className="ws-preview mono">{preview(f)}</span>
                <span className="muted small">{formatBytes(f.size)}</span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function WsClientPanel({
  seedUrl,
  seedMessage,
  seedBinary,
  onClearSeed
}: {
  seedUrl?: string
  seedMessage?: string
  seedBinary?: boolean
  onClearSeed: () => void
}) {
  const sessions = useUi((s) => s.sessions)
  const notify = useUi((s) => s.notify)
  const clientConns = useWs((s) => s.clientConns)
  const version = useWs((s) => s.version)
  const [url, setUrl] = useState(seedUrl || 'wss://')
  const [sessionId, setSessionId] = useState('')
  const [subprotocol, setSubprotocol] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(clientConns[0]?.id ?? null)
  const [draft, setDraft] = useState(seedMessage ?? '')
  const [binary, setBinary] = useState(!!seedBinary)
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null)
  const [pretty, setPretty] = useState(true)

  useEffect(() => {
    void useWs.getState().loadClientState()
  }, [])

  useEffect(() => {
    if (seedUrl) setUrl(seedUrl)
    if (seedMessage !== undefined) setDraft(seedMessage)
    if (seedBinary !== undefined) setBinary(seedBinary)
    if (seedUrl || seedMessage !== undefined) onClearSeed()
  }, [seedUrl, seedMessage, seedBinary, onClearSeed])

  const active = clientConns.find((c) => c.id === activeId) ?? clientConns[0] ?? null
  const frames = useMemo(() => (active ? (useWs.getState().clientFrames.get(active.id) ?? []) : []), [active, version]) // eslint-disable-line react-hooks/exhaustive-deps
  const selected = frames.find((f) => f.seq === selectedSeq) ?? null

  const connect = async () => {
    setConnecting(true)
    try {
      const conn = await window.wirestoat.wsClient.connect(url.trim(), {
        sessionId: sessionId || undefined,
        subprotocol: subprotocol.trim() || undefined
      })
      setActiveId(conn.id)
      notify(`Connected to ${conn.url}`)
    } catch (e) {
      notify(`WebSocket: ${ipcMessage(e)}`, 'error')
    } finally {
      setConnecting(false)
    }
  }

  const sendFrame = async () => {
    if (!active || active.status !== 'open' || !draft) return
    try {
      await window.wirestoat.wsClient.send(active.id, draft, binary)
    } catch (e) {
      notify(`Send failed: ${ipcMessage(e)}`, 'error')
    }
  }

  return (
    <div className="ws-client">
      <div className="ws-connect-bar">
        <input
          className="input sm mono grow"
          value={url}
          spellCheck={false}
          placeholder="wss://api.example.com/ws"
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !connecting && void connect()}
        />
        <select className="select sm" value={sessionId} onChange={(e) => setSessionId(e.target.value)} title="Optional identity cookie jar">
          <option value="">No cookies</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              Cookies: {s.name}
            </option>
          ))}
        </select>
        <input
          className="input sm mono"
          style={{ flex: '1 1 170px', minWidth: 0 }}
          value={subprotocol}
          placeholder="Subprotocol (opt)"
          spellCheck={false}
          onChange={(e) => setSubprotocol(e.target.value)}
        />
        <button className="btn sm primary" disabled={connecting || !url.trim()} onClick={() => void connect()}>
          {connecting ? 'Connecting…' : 'Connect'}
        </button>
        {active?.status === 'open' && (
          <button className="btn sm danger" onClick={() => void window.wirestoat.wsClient.close(active.id)}>
            Disconnect
          </button>
        )}
      </div>

      {clientConns.length > 0 && (
        <div className="ws-conn-strip">
          {clientConns.map((c) => (
            <button key={c.id} className={`az-chip${c.id === active?.id ? ' on' : ''}`} onClick={() => (setActiveId(c.id), setSelectedSeq(null))}>
              <span className={`dot${c.status === 'open' ? ' live' : c.status === 'error' ? ' hold' : ' off'}`} />
              <span className="mono">{c.url.replace(/^wss?:\/\//, '')}</span>
              <span className="muted small">({c.status})</span>
            </button>
          ))}
        </div>
      )}

      <div className="ws-compose">
        <textarea
          className="textarea ws-compose-input"
          value={draft}
          spellCheck={false}
          placeholder={binary ? 'Base64-encoded binary payload…' : 'Text or JSON message to send… (⌘↩ to send)'}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              void sendFrame()
            }
          }}
        />
        <div className="ws-compose-actions">
          <label className="check-sm">
            <input type="checkbox" checked={binary} onChange={(e) => setBinary(e.target.checked)} /> Binary (Base64)
          </label>
          <span className="grow" />
          <button className="btn sm primary" disabled={!active || active.status !== 'open' || !draft} onClick={() => void sendFrame()}>
            <Icon name="send" size={11} /> Send Frame
          </button>
        </div>
      </div>

      <div className="ws-split">
        <VirtualWsFrameList
          frames={frames}
          selectedSeq={selected?.seq}
          onSelect={setSelectedSeq}
          empty={
            !active ? (
              <div className="panel-empty">Connect to an in-scope ws:// or wss:// endpoint above to send and inspect messages.</div>
            ) : (
              <div className="panel-empty">
                {active.status === 'error'
                  ? active.error
                  : active.status === 'closed'
                    ? 'Connection closed. No messages were exchanged.'
                    : active.status === 'connecting'
                      ? 'Connecting to WebSocket endpoint…'
                      : 'Connected. Messages sent and received appear here.'}
              </div>
            )
          }
        />
        {selected && (
          <div className="ws-detail">
            <div className="detail-bar">
              <span className={`ws-dir ${selected.direction}`}>{selected.direction === 'sent' ? '↑ Sent' : '↓ Received'}</span>
              <span className="muted small mono">
                #{selected.seq} · {formatClock(selected.timestamp)} · {formatBytes(selected.size)}
              </span>
              <span className="grow" />
              <button className="btn sm" onClick={() => (setDraft(selected.data), setBinary(selected.opcode === 2))}>
                Load into Composer
              </button>
              <button className="btn sm" onClick={() => sendToDecoder(selected.data)}>
                → Decoder
              </button>
            </div>
            <div className="pane-scroll">
              <BodyView
                text={selected.data}
                bodyBase64={selected.opcode === 2 ? selected.data : undefined}
                mime={selected.opcode === 1 ? undefined : 'application/octet-stream'}
                pretty={pretty}
                onPretty={setPretty}
                label="Message"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** Traffic → WebSockets: persisted captured connections & frames, plus a standard WebSocket test client. */
export function WebSocketsView({ lead }: { lead?: ReactNode }) {
  const net = useNet()
  const sessions = useUi((s) => s.sessions)
  const all = useAllRequests()
  const version = useWs((s) => s.version)
  const [mode, setMode] = useState<WsMode>('captured')
  const [filter, setFilter] = useState('')
  const [dir, setDir] = useState<Dir>('all')
  const [pretty, setPretty] = useState(true)
  const [seed, setSeed] = useState<{ url?: string; message?: string; binary?: boolean }>({})

  const conns = useMemo(() => all.filter((r) => r.resourceType === 'WebSocket').reverse(), [all])
  const conn = conns.find((c) => c.id === net.wsId) ?? conns[0]

  // Pin initial selection so newly opened WebSocket connections do not hijack the inspected view.
  useEffect(() => {
    if (!net.wsId && conns.length > 0) net.selectWs(conns[0].id)
  }, [net, conns])

  const frames = useMemo(() => (conn ? (useWs.getState().frames.get(conn.id) ?? []) : []), [conn, version]) // eslint-disable-line react-hooks/exhaustive-deps
  const shown = frames.filter((f) => (dir === 'all' || f.direction === dir) && (!filter || matchesWords(filter, f.data)))
  const selected = frames.find((f) => f.seq === net.wsSeq)

  // Hydrate persisted/cached frames from the main process on demand (even if live frames arrived first).
  useEffect(() => {
    if (!conn || useWs.getState().hydrated.has(conn.id)) return
    const gen = projectGeneration()
    const targetId = conn.id
    void window.wirestoat.traffic
      .wsFrames(targetId)
      .then((f) => {
        if (isCurrentProject(gen)) useWs.getState().load(targetId, f)
      })
      .catch(() => {})
  }, [conn])

  const openInClient = (targetUrl: string, frame?: WsFrame) => {
    setSeed({ url: targetUrl, message: frame?.data, binary: frame?.opcode === 2 })
    setMode('client')
  }

  return (
    <div className="net-view">
      <div className="net-toolbar">
        {lead}
        <Toggle
          value={mode}
          onChange={(v) => setMode(v as WsMode)}
          options={[
            { id: 'captured', label: 'Captured' },
            { id: 'client', label: 'WS Client' }
          ]}
        />
        {mode === 'captured' && (
          <>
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
            {conn && (
              <button className="btn sm" onClick={() => openInClient(conn.url)} title="Open this WebSocket URL in the WS Client">
                Open in WS Client
              </button>
            )}
          </>
        )}
      </div>

      {mode === 'client' ? (
        <WsClientPanel seedUrl={seed.url} seedMessage={seed.message} seedBinary={seed.binary} onClearSeed={() => setSeed({})} />
      ) : (
        <>
          <MasterPane storageKey="websockets" initial={110}>
            {conns.length === 0 ? (
              <div className="panel-empty">No captured WebSocket connections yet. Switch to <b>WS Client</b> to open a direct connection.</div>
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
              <VirtualWsFrameList
                frames={shown}
                selectedSeq={selected?.seq}
                onSelect={(seq) => net.selectWs(conn.id, seq)}
                empty={<div className="panel-empty">{frames.length ? 'No messages match.' : 'No messages on this connection yet.'}</div>}
              />
              {selected && (
                <div className="ws-detail">
                  <div className="detail-bar">
                    <span className={`ws-dir ${selected.direction}`}>{selected.direction === 'sent' ? '↑ Sent' : '↓ Received'}</span>
                    <span className="muted small mono">
                      #{selected.seq} · {formatClock(selected.timestamp)} · {formatBytes(selected.size)}
                      {selected.truncated ? ' · truncated' : ''}
                    </span>
                    <span className="grow" />
                    <button className="btn sm" onClick={() => openInClient(conn.url, selected)} title="Load this URL and frame into WS Client">
                      Replay in WS Client
                    </button>
                    <button className="icon-btn sm" title="Copy message" onClick={() => copyText(selected.data, 'Message copied')}>
                      <Icon name="copy" size={12} />
                    </button>
                    <button className="btn sm" onClick={() => sendToDecoder(selected.data)}>→ Decoder</button>
                    <button className="btn sm ghost" onClick={() => saveWsFrame(conn, selected)}>Add to Finding…</button>
                    <button className="btn sm ghost" onClick={() => addWsFrameToNote(conn, selected)}>Add to Note…</button>
                  </div>
                  <div className="pane-scroll">
                    {selected.opcode === 2 ? <div className="notice">Binary message, shown as Base64.</div> : null}
                    <BodyView
                      text={selected.data}
                      bodyBase64={selected.opcode === 2 ? selected.data : undefined}
                      mime={selected.opcode === 1 ? undefined : 'application/octet-stream'}
                      pretty={pretty}
                      onPretty={setPretty}
                      label="Message"
                    />
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}

function ConnRow({ c, count, selected, identity, onSelect }: { c: NetworkRequest; count: number; selected: boolean; identity?: { color: string; name: string }; onSelect: () => void }) {
  const open = !c.finished
  return (
    <div className={`mrow${selected ? ' selected' : ''}`} onClick={onSelect} {...clickableRowProps(onSelect)} aria-description={c.url}>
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
