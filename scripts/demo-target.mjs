// A tiny local "target application" for trying Tracebit without touching real sites.
//   npm run demo-target   →   http://localhost:4173
// It has a cookie login, a JWT in localStorage, JSON + GraphQL APIs and a
// deliberately trusting `X-Debug-Role` header so Replay/Compare have something to show.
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

const PAGE = `<!doctype html><meta charset="utf-8"><title>Demo Shop — Tracebit target</title>
<style>body{font:15px system-ui;max-width:640px;margin:40px auto;padding:0 20px;color:#222}button{padding:6px 12px;margin:4px 4px 4px 0}
pre{background:#f4f4f6;padding:10px;border-radius:6px;overflow:auto}img{width:48px;height:48px;border-radius:50%}</style>
<h1>Demo Shop</h1>
<p><img src="/avatar.svg" alt=""> Signed in as <b id="who">nobody</b></p>
<div>
  <button id="login">Log in as alice</button>
  <button id="add-to-cart">Add to cart</button>
  <button id="profile">Update profile</button>
  <button id="gql">GraphQL query</button>
  <button id="logout">Log out</button>
</div>
<pre id="out">Click a button and watch Tracebit's Network panel.</pre>
<script>
const out = (v) => (document.getElementById('out').textContent = typeof v === 'string' ? v : JSON.stringify(v, null, 2))
const auth = () => { const t = localStorage.getItem('access_token'); return t ? { Authorization: 'Bearer ' + t } : {} }
async function me() {
  const r = await fetch('/api/me', { headers: auth() }); const j = await r.json()
  document.getElementById('who').textContent = j.name || 'nobody'; return j
}
document.getElementById('login').onclick = async () => {
  const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user: 'alice', password: 'hunter2' }) })
  const j = await r.json(); localStorage.setItem('access_token', j.token); sessionStorage.setItem('tab_id', crypto.randomUUID()); localStorage.setItem('theme', 'dark')
  out(j); me()
}
document.getElementById('add-to-cart').onclick = async () => out(await (await fetch('/api/cart', { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth() }, body: JSON.stringify({ sku: 'SKU-42', qty: 1 }) })).json())
document.getElementById('profile').onclick = async () => out(await (await fetch('/api/profile', { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth() }, body: JSON.stringify({ name: 'Alice' }) })).json())
document.getElementById('gql').onclick = async () => out(await (await fetch('/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json', ...auth() }, body: JSON.stringify({ query: 'query Me($id: ID!) { user(id: $id) { id name role } }', variables: { id: '123' } }) })).json())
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
  if (!user && /session=alice/.test(req.headers.cookie || '')) user = { sub: '123', name: 'alice', role: 'user' }
  if (user && req.headers['x-debug-role']) user = { ...user, role: req.headers['x-debug-role'] } // intentionally weak
  return user
}

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`)
    const body = req.method === 'GET' ? '' : await readBody(req)
    const user = identify(req)
    await new Promise((r) => setTimeout(r, 15 + Math.random() * 60))

    if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(PAGE) }
    if (url.pathname === '/avatar.svg') {
      res.writeHead(200, { 'content-type': 'image/svg+xml' })
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="#6c8dff"/><circle cx="24" cy="19" r="8" fill="#fff"/><path d="M8 44c2-10 30-10 32 0z" fill="#fff"/></svg>')
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const now = Math.floor(Date.now() / 1000)
      const token = sign({ sub: '123', name: 'alice', role: 'user', iat: now, exp: now + 3600 })
      return json(res, 200, { token }, { 'set-cookie': ['session=alice; Path=/; HttpOnly; SameSite=Lax', 'theme=dark; Path=/; Max-Age=86400'] })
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
  .listen(port, '127.0.0.1', () => console.log(`Demo target listening on http://localhost:${port}`))
