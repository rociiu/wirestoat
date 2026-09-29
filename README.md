# Tracebit

**A security-first browser for authorized web application and API testing.**

Browse → observe → select request → inspect → replay → modify → compare — all inside one
Chromium window, with no external proxy.

![Tracebit: the page on the left, Network + Initiator on the right](docs/screenshots/network-initiator.png)

Tracebit is an MVP that validates the workflow. It is **not** a Burp Suite replacement, a scanner,
or an exploit framework (see [Non-goals](#non-goals)). Use it only against systems you are
authorized to test.

## What it does

| | |
|---|---|
| **Browser** | Chromium (bundled with Electron): tabs, address bar, back/forward/reload/stop, HTTPS indicator, title, favicon. |
| **Network** | Every request/response the page makes, via the Chrome DevTools Protocol — method, host, path, query, status, MIME + resource type, size, duration, timestamp. Virtualized, batched, lazy bodies. |
| **Inspector** | Request · Response · Headers · Cookies · Timing · Initiator, Pretty/Raw toggles, syntax highlighting (JSON, HTML/XML, JS, CSS, GraphQL). |
| **Initiator** | Shows *why* a request happened: `button #add-to-cart → click handler → cart.ts:84 → fetch("/api/cart") → POST /api/cart`, using the CDP stack trace plus a tamper-proof click/submit tracker. |
| **Filter & scope** | Free text over URL + headers, plus `method:` `status:` `host:` `type:` `path:` `mime:` `header:` clauses; quick type chips; include/exclude host scope with an `IN SCOPE` / `OUT OF SCOPE` badge and "show only in-scope traffic". |
| **Replay** | Right-click → *Send to Replay*. Edit method, URL, query params, headers, cookies, body (or raw text), send with Tracebit's own HTTP client, keep every attempt and restore any of them. |
| **Compare** | Any two Replay attempts (or captured responses): status, size, duration, headers, and a structural JSON diff (`added` / `removed` / `changed`) or side-by-side text diff. |
| **Storage** | Cookies (name, value, domain, path, secure, httpOnly, sameSite, expires), Local Storage, Session Storage — copy, edit, delete, send to Decoder. |
| **Decoder** | Detects JWTs, decodes header/payload/signature, formats `iat`/`exp`/`nbf`. Decoding is **not** verification and the UI says so. |
| **Sessions** | Isolated browser sessions (Default, User A, User B, Anonymous…) with separate cookies, storage and cache; ephemeral sessions are wiped on quit. The active session is always visible in the toolbar. |
| **Projects** | Local SQLite storage for projects, sessions, scope, request metadata, Replay requests and history. No cloud, no account, no analytics. |

More screenshots: [Replay](docs/screenshots/replay.png) ·
[Compare](docs/screenshots/compare.png) · [Decoder](docs/screenshots/decoder.png)

## Requirements

* macOS (development build targets Apple Silicon and Intel; Linux/Windows are untested)
* Node.js **22.13 or newer** (uses the built-in `node:sqlite`; developed on Node 23) and npm

Electron 44 (Chromium) is installed by `npm install`. There are **no native modules** to compile.

## Commands

```bash
npm install        # install dependencies (downloads Electron)
npm run dev        # launch Tracebit with hot reload
npm test           # unit tests (vitest)
npm run typecheck  # tsc for main/preload/shared and for the renderer
npm run build      # production build into ./out
npm run package    # build + unsigned macOS .app in ./dist/mac-*/Tracebit.app
npm run demo-target # local practice target on http://localhost:4173
```

If `npm install` skips the Electron download (some CI setups block postinstall scripts), run
`node node_modules/electron/install.js`.

### Try it without touching a real site

```bash
npm run demo-target      # terminal 1: tiny app with login, JWT, JSON + GraphQL APIs
npm run dev              # terminal 2
```

In Tracebit: press `⌘L`, open `localhost:4173`, add `localhost` to scope (**+ Add Scope**), click
*Log in as alice* and *Add to cart* on the page, select `POST /api/cart`, open **Initiator**,
right-click → **Send to Replay**, delete the `Authorization` and `Cookie` headers, **Send** (→ 403),
tick both attempts and **Compare selected**. The demo's `/api/account` deliberately trusts an
`X-Debug-Role` header, so Replay + Compare has something to show.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `⌘L` | Focus address bar |
| `⌘T` / `⌘W` | New tab / close tab |
| `⌘R` (`⌥⌘R`) | Reload (hard reload) |
| `⌘[` / `⌘]` | Back / forward |
| `⌘K` | Focus Network search |
| `⇧⌘R` | Send selected request to Replay |
| `⌘↵` | Send the Replay request |
| `⌘\` | Show / hide the security panel |
| `⇧⌘N` | New project |

The panel is resizable (drag the divider, double-click to reset) and collapsible; clicking the active
bottom tab collapses it.

## Filter syntax

```
login                        free text: URL and headers (case-insensitive)
method:POST                  exact method
status:403  status:4xx       exact / class;  status:>=400  status:200-299
host:api.example.com         substring; host:*.example.com globs
path:/graphql   mime:json
type:xhr                     xhr|fetch|doc|js|css|img|font|media|ws|other
header:authorization         header present;  header:x-role=admin  name=value substring
scope:in                     only in-scope
-status:200                  a leading - negates any term
method:GET method:POST       same field = OR;  different fields = AND
```

## Project layout

```
src/
  shared/     pure domain logic, used by every process (fully unit-tested)
              types, filter, scope, jwt, diff, http/curl/raw parsing, initiator chains, pretty-printing
  main/       Electron main process
    browser/    tab manager (WebContentsView per tab), session hardening
    capture/    CDP transport, NetworkRecorder, TabCapture, TrafficStore, interaction tracker
    replay/     HttpEngine interface + Node http/1.1 client
    db/         SQLite schema + repository (node:sqlite)
    controller.ts, ipc.ts, menu.ts, workspace.ts
  preload/    the whole bridge exposed to the UI (generated from an allow-list)
  renderer/   React UI (Vite): views for Network, Replay, Compare, Storage, Decoder
tests/        vitest suites
docs/         ARCHITECTURE.md, screenshots
scripts/      demo-target.mjs
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design, data model, security boundaries and
the extension seams (CDP transport, HTTP engine).

## Security model in one paragraph

Pages you inspect are hostile input. Each tab is a separate sandboxed `WebContentsView` with
`nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, **no preload**, a per-session
partition and denied-by-default permissions. Tracebit's own UI lives in a different WebContents whose
preload exposes one allow-listed bridge; the main process only answers IPC from that top frame.
Captured content is only ever rendered as escaped text (or an `<img>` data URL), never as HTML, and
the production UI ships with a strict CSP.

## Known limitations (MVP)

* Capture uses CDP, not a proxy: you see what Chromium reports (decoded headers, CDP's header order and
  casing), not raw wire bytes, and there is no HTTPS interception or custom CA — by design.
* Replay speaks HTTP/1.1 only and does not follow redirects or keep cookies.
* WebSocket handshakes are listed; frames are not captured yet.
* Response bodies are held by Chromium; text bodies up to 768 KB are cached eagerly, everything else
  is fetched on demand and can be evicted (Tracebit then says so).
* Persistence stores request *metadata* only (headers, initiator, inline request bodies ≤ 32 KB), never
  response bodies; Replay response bodies are capped at 256 KB.
* Unsigned dev build; no auto-update, no Windows/Linux packaging.

## Non-goals

No Chromium fork, scanner, exploit/fuzz/brute-force tooling, Intruder, crawler, extension
marketplace, AI assistant, cloud sync, accounts, custom MITM CA or Burp extension compatibility.
