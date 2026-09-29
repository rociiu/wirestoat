import { useMemo, useState } from 'react'
import { base64UrlDecode, decodeJwt, findJwt } from '@shared/jwt'
import { prettyJson } from '@shared/pretty'
import { CodeView } from '@/components/CodeView'
import { copyText } from '@/lib/clipboard'
import { useDecoder } from '@/decoderStore'

function hex(bytes: Uint8Array, max = 64): string {
  const shown = [...bytes.slice(0, max)].map((b) => b.toString(16).padStart(2, '0')).join(' ')
  return bytes.length > max ? `${shown} …` : shown
}

function JwtOutput({ token }: { token: string }) {
  const decoded = useMemo(() => {
    try {
      return { ok: true as const, value: decodeJwt(token) }
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) }
    }
  }, [token])

  if (!decoded.ok) return <div className="notice err">Not a valid JWT: {decoded.error}</div>
  const d = decoded.value
  const sigBytes = d.signature ? base64UrlDecode(d.signature) : new Uint8Array()
  return (
    <div className="jwt-out">
      <div className="warn-banner">Decoding does <b>NOT</b> mean signature verification. Tracebit does not verify this token.</div>
      {d.notes.map((n) => <div key={n} className="notice">{n}</div>)}

      <div className="sec-title">Header <button className="btn sm ghost" onClick={() => copyText(d.headerRaw, 'Header copied')}>Copy</button></div>
      <CodeView text={prettyJson(d.headerRaw)} lang="json" />

      <div className="sec-title">Payload <button className="btn sm ghost" onClick={() => copyText(d.payloadRaw, 'Payload copied')}>Copy</button></div>
      <CodeView text={prettyJson(d.payloadRaw)} lang="json" />
      {d.times.length > 0 && (
        <table className="kv selectable times">
          <tbody>
            {d.times.map((t) => (
              <tr key={t.claim}>
                <td className="k">{t.claim}</td>
                <td className="v">{t.iso.replace('T', ' ').replace('.000Z', ' UTC')} <span className="muted">({t.relative})</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="sec-title">Signature</div>
      {d.signature ? (
        <div className="sig selectable">
          <div className="mono">{d.signature}</div>
          <div className="muted small">{d.signatureBytes} bytes · <span className="mono">{hex(sigBytes)}</span></div>
        </div>
      ) : (
        <div className="muted pad">Empty signature (unsigned token).</div>
      )}
    </div>
  )
}

function SimpleOutput({ input }: { input: string }) {
  const b64 = useMemo(() => {
    try {
      const bytes = base64UrlDecode(input.trim())
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      return text
    } catch {
      return null
    }
  }, [input])
  const url = useMemo(() => {
    try {
      const out = decodeURIComponent(input.replace(/\+/g, ' '))
      return out !== input ? out : null
    } catch {
      return null
    }
  }, [input])
  return (
    <div className="jwt-out">
      <div className="sec-title">Base64 / Base64URL</div>
      {b64 !== null ? <CodeView text={b64} lang="plain" /> : <div className="muted pad">Not valid base64 text.</div>}
      <div className="sec-title">URL decoded</div>
      {url !== null ? <CodeView text={url} lang="plain" /> : <div className="muted pad">Nothing to decode.</div>}
    </div>
  )
}

export function DecoderView() {
  const { input, setInput, autoDecode, setAutoDecode } = useDecoder()
  const [decodedOnce, setDecodedOnce] = useState(false)
  const jwt = useMemo(() => findJwt(input), [input])
  const show = jwt && (autoDecode || decodedOnce)

  return (
    <div className="decoder-view">
      <div className="dec-input">
        <div className="pane-title">
          Input
          <span className="grow" />
          {jwt && <span className="badge in">JWT detected</span>}
          <button className="btn sm" onClick={() => (setInput(''), setDecodedOnce(false), setAutoDecode(false))} disabled={!input}>Clear</button>
          <button className="btn sm primary" disabled={!jwt} onClick={() => setDecodedOnce(true)} title={jwt ? '' : 'Paste a JWT to enable'}>
            Decode JWT
          </button>
        </div>
        <textarea
          className="textarea"
          value={input}
          spellCheck={false}
          placeholder="Paste a JWT (or text containing one — e.g. an Authorization header), or Base64 / URL-encoded text"
          onChange={(e) => {
            setInput(e.target.value)
            setDecodedOnce(false)
            setAutoDecode(false)
          }}
        />
      </div>
      <div className="pane-scroll">
        {!input.trim() ? (
          <div className="panel-empty">Send a value here from Storage, a request’s Cookies tab, the Authorization header, or selected text in the page.</div>
        ) : show ? (
          <JwtOutput token={jwt!} />
        ) : jwt ? (
          <div className="panel-empty"><div><p style={{ color: 'var(--text)' }}>JWT detected</p><button className="btn primary" onClick={() => setDecodedOnce(true)}>Decode JWT</button></div></div>
        ) : (
          <SimpleOutput input={input} />
        )}
      </div>
    </div>
  )
}
