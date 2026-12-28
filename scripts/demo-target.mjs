// A tiny local "target application" for trying Wirestoat without touching real sites.
//   npm run demo-target   →   http://localhost:4173
// It has a cookie login, a JWT in localStorage, JSON + GraphQL APIs and two
// deliberate bugs so Replay / Compare / Replay As have something to show:
//   - `/api/account` trusts an `X-Debug-Role` header;
//   - `/api/orders/:id` never checks who owns the order (log in as alice in one
//     identity and bob in another, then Replay As on alice's order).
import http from 'node:http'
import crypto from 'node:crypto'

const port = Number(process.env.PORT || 4173)
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const sign = (payload) => {
  const head = b64({ alg: 'HS256', typ: 'JWT' })
  const body = b64(payload)
  const sig = crypto.createHmac('sha256', 'demo-secret').update(`${head}.${body}`).digest('base64url')
  return `${head}.${body}.${sig}`
}

const USERS = { alice: { sub: '123', role: 'user' }, bob: { sub: '456', role: 'user' } }
const ORDERS = [
  { id: 1001, owner: 'alice', item: 'Keyboard', total: 89 },
  { id: 1002, owner: 'alice', item: 'Monitor', total: 249 },
  { id: 2001, owner: 'bob', item: 'Headphones', total: 129 }
]

const PAGE = `<!doctype html><meta charset="utf-8"><title>Demo Shop — Wirestoat target</title>
<style>body{font:15px system-ui;max-width:640px;margin:40px auto;padding:0 20px;color:#222}button{padding:6px 12px;margin:4px 4px 4px 0}
pre{background:#f4f4f6;padding:10px;border-radius:6px;overflow:auto}img{width:48px;height:48px;border-radius:50%}</style>
<h1>Demo Shop</h1>
<p><img src="/avatar.svg" alt=""> Signed in as <b id="who">nobody</b></p>
<div>
  <button class="login" data-user="alice">Log in as alice</button>
  <button class="login" data-user="bob">Log in as bob</button>
  <button id="orders">My orders</button>
  <button id="add-to-cart">Add to cart</button>
  <button id="profile">Update profile</button>
  <button id="gql">GraphQL query</button>
  <button id="live">Live updates</button>
  <button id="logout">Log out</button>
</div>
<pre id="out">Click a button and watch Wirestoat's Network panel.</pre>
<script>
const out = (v) => (document.getElementById('out').textContent = typeof v === 'string' ? v : JSON.stringify(v, null, 2))
const auth = () => { const t = localStorage.getItem('access_token'); return t ? { Authorization: 'Bearer ' + t } : {} }
async function me() {
  const r = await fetch('/api/me', { headers: auth() }); const j = await r.json()
  document.getElementById('who').textContent = j.name || 'nobody'; return j
}
for (const b of document.querySelectorAll('.login')) b.onclick = async () => {
  const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user: b.dataset.user, password: 'hunter2' }) })
  const j = await r.json(); localStorage.setItem('access_token', j.token); sessionStorage.setItem('tab_id', crypto.randomUUID()); localStorage.setItem('theme', 'dark')
  out(j); me()
}
document.getElementById('orders').onclick = async () => {
  const list = await (await fetch('/api/orders', { headers: auth() })).json()
  if (!Array.isArray(list) || !list.length) return out(list)
  out(await (await fetch('/api/orders/' + list[0].id, { headers: auth() })).json())
}
document.getElementById('add-to-cart').onclick = async () => out(await (await fetch('/api/cart', { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth() }, body: JSON.stringify({ sku: 'SKU-42', qty: 1 }) })).json())
document.getElementById('profile').onclick = async () => out(await (await fetch('/api/profile', { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth() }, body: JSON.stringify({ name: 'Alice' }) })).json())
document.getElementById('gql').onclick = async () => out(await (await fetch('/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth() }, body: JSON.stringify({ query: 'query Me($id: ID!) { user(id: $id) { id name role } }', variables: { id: '123' } }) })).json())
document.getElementById('live').onclick = () => {
  const ws = new WebSocket('ws://' + location.host + '/events')
  ws.onopen = () => ws.send(JSON.stringify({ type: 'subscribe', channel: 'orders' }))
  ws.onmessage = (e) => out(JSON.parse(e.data))
}
document.getElementById('logout').onclick = async () => { localStorage.removeItem('access_token'); await fetch('/api/logout', { method: 'POST' }); me() }
me(); fetch('/api/projects', { headers: auth() }).then(r => r.json()); fetch('/api/feed?page=1').then(r => r.json())
</script>`

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString()))
  })
}

function identify(req) {
  const bearer = (req.headers.authorization || '').replace(/^Bearer /, '')
  let user = null
  if (bearer.split('.').length === 3) {
    try { user = JSON.parse(Buffer.from(bearer.split('.')[1], 'base64url').toString()) } catch {}
  }
  const session = (req.headers.cookie || '').match(/(?:^|;\s*)session=(\w+)/)?.[1]
  if (!user && USERS[session]) user = { ...USERS[session], name: session }
  if (user && req.headers['x-debug-role']) user = { ...user, role: req.headers['x-debug-role'] } // intentionally weak
  return user
}

const json = (res, status, body, headers = {}) => {
  // Deliberately chatty: a version banner, and CORS that trusts any Origin with credentials.
  const origin = res.req.headers.origin
  const cors = origin ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' } : {}
  res.writeHead(status, { 'content-type': 'application/json', 'x-powered-by': 'DemoShop/1.4.2', ...cors, ...headers })
  res.end(JSON.stringify(body))
}

// Minimal RFC 6455 server for /events: enough for Wirestoat's WebSocket view.
function wsFrame(text) {
  const payload = Buffer.from(text)
  const head = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255])
  return Buffer.concat([head, payload])
}
function wsReadText(buf) {
  const len = buf[1] & 127
  let offset = 2
  let size = len
  if (len === 126) (size = buf.readUInt16BE(2)), (offset = 4)
  const mask = buf.subarray(offset, offset + 4)
  const data = buf.subarray(offset + 4, offset + 4 + size).map((b, i) => b ^ mask[i % 4])
  return { opcode: buf[0] & 15, text: Buffer.from(data).toString() }
}
function onUpgrade(req, socket) {
  if (new URL(req.url, 'http://x').pathname !== '/events') return socket.destroy()
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  socket.write(wsFrame(JSON.stringify({ type: 'connected' })))
  let n = 0
  const timer = setInterval(() => socket.write(wsFrame(JSON.stringify({ type: 'order.updated', id: 1001, status: ['paid', 'packed', 'shipped'][n++ % 3] }))), 3000)
  socket.on('data', (buf) => {
    const { opcode, text } = wsReadText(buf)
    if (opcode === 8) return socket.end()
    if (opcode === 1) socket.write(wsFrame(JSON.stringify({ type: 'ack', received: JSON.parse(text || '{}') })))
  })
  socket.on('close', () => clearInterval(timer))
  socket.on('error', () => clearInterval(timer))
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`)
    const body = req.method === 'GET' ? '' : await readBody(req)
    const user = identify(req)
    await new Promise((r) => setTimeout(r, 15 + Math.random() * 60))

    if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html', 'x-powered-by': 'DemoShop/1.4.2' }); return res.end(PAGE) }
    if (url.pathname === '/avatar.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' })
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="#6c8dff"/><circle cx="24" cy="19" r="8" fill="#fff"/><path d="M8 44c2-10 30-10 32 0z" fill="#fff"/></svg>')
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const name = JSON.parse(body || '{}').user
      if (!USERS[name]) return json(res, 401, { error: 'unknown user' })
      const now = Math.floor(Date.now() / 1000)
      const token = sign({ ...USERS[name], name, iat: now, exp: now + 3600 })
      return json(res, 200, { token }, { 'set-cookie': [`session=${name}; Path=/; HttpOnly; SameSite=Lax`, 'theme=dark; Path=/; Max-Age=86400'] })
    }
    if (url.pathname === '/api/orders') {
      if (!user) return json(res, 401, { error: 'unauthenticated' })
      return json(res, 200, ORDERS.filter((o) => o.owner === user.name).map(({ id, item }) => ({ id, item })))
    }
    const order = url.pathname.match(/^\/api\/orders\/(\d+)$/)
    if (order) {
      if (!user) return json(res, 401, { error: 'unauthenticated' })
      const o = ORDERS.find((x) => x.id === Number(order[1]))
      return o ? json(res, 200, o) : json(res, 404, { error: 'not found' }) // BUG: no ownership check
    }
    if (url.pathname === '/api/logout') return json(res, 200, { ok: true }, { 'set-cookie': 'session=; Path=/; Max-Age=0' })
    if (url.pathname === '/api/me') return json(res, 200, user ? { id: user.sub, name: user.name, role: user.role } : { name: null })
    if (url.pathname === '/api/account') {
      if (!user) return json(res, 401, { error: 'unauthenticated' })
      const admin = user.role === 'admin'
      return json(res, 200, { id: user.sub, name: user.name, role: user.role, plan: admin ? 'internal' : 'free', ...(admin ? { seats: 500, features: ['audit', 'sso'] } : { features: ['basic'] }) })
    }
    if (url.pathname === '/api/projects') return json(res, user ? 200 : 401, user ? [{ id: 1, name: 'Alpha' }, { id: 2, name: 'Beta' }] : { error: 'unauthenticated' })
    if (url.pathname === '/api/feed') return json(res, 200, { page: Number(url.searchParams.get('page') || 1), items: Array.from({ length: 5 }, (_, i) => ({ id: i, title: `Post ${i}` })) })
    if (url.pathname === '/api/cart' && req.method === 'POST') return json(res, user ? 200 : 403, user ? { ok: true, cart: [JSON.parse(body || '{}')] } : { error: 'forbidden' })
    if (url.pathname === '/api/profile' && req.method === 'POST') return json(res, user ? 200 : 403, user ? { success: true, saved: JSON.parse(body || '{}') } : { error: 'forbidden' })
    if (url.pathname === '/graphql' && req.method === 'POST') return json(res, 200, { data: { user: user ? { id: user.sub, name: user.name, role: user.role } : null } })
    json(res, 404, { error: 'not found' })
  })
  .on('upgrade', onUpgrade)
  .listen(port, '127.0.0.1', () => console.log(`Demo target listening on http://localhost:${port}`))
