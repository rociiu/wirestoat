# Wirestoat

[![CI](https://github.com/rociiu/wirestoat/actions/workflows/ci.yml/badge.svg)](https://github.com/rociiu/wirestoat/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >=22.13](https://img.shields.io/badge/node-%3E%3D22.13-brightgreen.svg)](https://nodejs.org/)
[![Electron 44](https://img.shields.io/badge/electron-44-47848f.svg)](https://www.electronjs.org/)

**A local-first web application & API security testing workbench with a built-in Chromium browser.**

Dashboard → Intercept → HTTP History → Sitemap → Repeater → Intruder → Auto-Authz → Comparer → Findings — all inside one local workspace, with an on-demand embedded browser (dockable beside any tool or popped out into its own window) and an optional local HTTP/HTTPS/WebSocket proxy.

> **Authorized testing only:** Wirestoat is a local-first desktop workbench for authorized web and API security testing. It is **not** a hosted service, an automated active vulnerability scanner, or an exploit framework (see [Notes & boundaries](#notes--boundaries)). Use it only against systems you are authorized to test.

## What it does

| | |
|---|---|
| **Browser** | Chromium (bundled with Electron): tabs, address bar, back/forward/reload/stop, HTTPS indicator, Page DevTools (`⌥⌘I` / `Ctrl+Alt+I`) with automatic CDP capture re-attach, download save prompts, HTTP Basic/Digest/Proxy auth dialogs, session-level subresource TLS cert trust, and custom User-Agent override. |
| **Traffic** | Every request/response via CDP, unified Local HTTP/HTTPS/WebSocket Proxy, or HAR 1.2 import/export (up to 20,000 requests persisted & restored) — method, host, path, query, status, MIME + resource type, size, duration, timestamp, color tags, and inline notes with SQLite disk body caching. |
| **Inspector** | Request · Response · Headers · Cookies · Timing · Initiator, in-pane Find (`⌘F` / `Ctrl+F` with regex & case toggle), Pretty/Raw, Hex dump, offline-CSP sandboxed HTML Render preview, and syntax highlighting (JSON, HTML/XML, JS, CSS, GraphQL). |
| **Initiator** | Shows *why* a request happened: `button #add-to-cart → click handler → cart.ts:84 → fetch("/api/cart") → POST /api/cart`, using the CDP stack trace plus a tamper-proof isolated-world click/submit tracker. |
| **Filter & Search** | Free text over URL, headers, request bodies, and notes, plus `method:` `status:` `host:` `type:` `path:` `mime:` `header:` `body:` `scope:` `identity:` `color:` `note:` `source:` `has:` clauses, quick chips, and a **Search Bodies** drawer (200 hits across request bodies, response bodies, and headers with `/regex/flags`). |
| **Intercept & Rules** | Request, Response, or Both stage interception across both browser AND Local Proxy with granular breakpoint filters (methods, URL substring/regex, resource types incl. `Script`, status filter), inline edits, Send to Repeater, and Mock Response drop. Live Match & Replace rules for request URL/headers/body and response headers/body. |
| **Repeater** | Right-click → *Send to Repeater*, import `curl`, or import OpenAPI 3.x / Swagger 2.0 specs. Decoupled TCP/TLS target vs `Host` header, HTTP/2, **Raw wire HTTP/1.1 mode**, redirect following, binary file attachments & **Multipart Builder**, upstream proxy (HTTP/HTTPS/SOCKS5), **mTLS client certificates** (PEM / PKCS#12), `Before send` & `On 401` macros, synchronized **Burst (`5×`/`10×`/`20×`)**, and copy as cURL / Python / JS `fetch` / `ffuf`. |
| **Auto-Authz & Replay As** | Background authorization matrix (*Testing → Authz*) with GraphQL operation & RPC action-aware deduplication, customizable enforcement detectors, plus on-demand *Replay As…* and one-click Compare / Save to Finding. |
| **Actions & Endpoints** | Traffic grouped by browser action (*Traffic → Actions*) and inferred API inventory (*Traffic → Endpoints*) with inline GraphQL Schema Introspection and contextual GraphQL Query + Variables editor. |
| **WebSockets & JS Recon** | Persisted WebSocket frames (browser CDP + Local Proxy MITM) + standalone RFC 6455 WS Client (*Traffic → WebSockets*), and passive JS Recon (*Traffic → JS Recon*) extracting endpoints, SPA routes, GraphQL ops, cloud buckets, masked secrets, and `.map` source maps. |
| **Page** | *Overview*, split *Bounty Leads & Observations*, extended *Storage* (Cookies, Local/Session Storage, IndexedDB, Cache Storage, Service Workers with cross-storage search), and opt-in *DOM & `postMessage`* inspector. |
| **Automate & Intruder** | Multi-step request chains with per-run cookie jar, redirect following, `Set-Cookie`/JSON/regex extraction, persisted run history, and Save to Env; plus Intruder with 1–20× concurrency, Parallel Burst waves, 50,000-job cap, body-hash anomaly detection, Comparer integration, `.txt` wordlists, generators, transform chains, pre-request macros, and Grep Match/Extract. |
| **Decoder & OAST** | Chained Encoder/Decoder/Hash/HMAC pipeline + multi-algorithm JWT Sign/Verify workbench (`HS256/384/512`, `RS256/384/512`, `ES256/384/512`, `PS256/384/512`, `none`, PEM/JWK/JWKS), and native **Interactsh v2** RSA/AES + BYO webhook OAST monitor with `{{oast}}` auto-correlation. |
| **Findings & Reports** | Structured security findings with Severity, CVSS v3.1 calculator, CWE, Asset, Steps, Impact, Remediation, frozen evidence, live redaction preview, single-finding bundle export, and full-project **Export All…** engagement reports (Markdown bundle + standalone printable HTML). |
| **Local Developer Proxy** | Optional local HTTP/HTTPS/WebSocket proxy (*Settings → Network*, off by default) with local OpenSSL CA export (`.pem`), identity tagging, upstream proxy chaining, mTLS, and full Intercept & Live Rules unification. |
| **Identities & Projects** | Isolated browser profiles with inline Rename, Clear Data, manual Credentials/Cookie Jar seeding, custom auth header rules, cross-origin auth mapping, Dark/Light theme, local SQLite storage with portable `.wirestoat.json` export/import, and `⌘K` / `Ctrl+K` palette. |

## Requirements

* **macOS, Linux, or Windows** (developed primarily on macOS; `package`, `package:linux`, and `package:win` scripts included)
* **Node.js 22.13 or newer** (uses Node's built-in `node:sqlite`) and npm
* **OpenSSL on `PATH`** *(optional)* — only needed if you enable HTTPS MITM on the optional Local Developer Proxy (preinstalled on macOS and most Linux distributions; on Windows, install OpenSSL or Git for Windows so `openssl` is on `PATH`)

Electron 44 (Chromium) is installed by `npm install`. There are **no native modules** to compile.

## Commands

```bash
npm install               # install dependencies (downloads Electron)
npm run dev               # launch Wirestoat with hot reload
npm test                  # unit & loopback tests (vitest)
npm run test:watch        # vitest in watch mode
npm run test:integration  # native Electron end-to-end integration tests
npm run test:daily        # desktop edit/recovery/quit verification
npm run test:stability    # 30-minute desktop soak test (WIRESTOAT_SOAK_SECONDS to override)
npm run typecheck         # tsc for main/preload/shared and for the renderer
npm run build             # production build into ./out
npm run package           # build + ad-hoc sign the local macOS .app in ./dist/
npm run test:packaged:mac # test that bundle with a temporary profile for 5 minutes
npm run package:linux     # build + Linux AppImage/dir in ./dist/
npm run package:win       # build + Windows portable/dir in ./dist/
npm run demo-target       # local practice target on http://localhost:4173
```

If `npm install` skips the Electron download (some CI setups block postinstall scripts), run `node node_modules/electron/install.js`.

### Try it without touching a real site

```bash
npm run demo-target      # terminal 1: tiny app with login, JWT, JSON + GraphQL APIs
npm run dev              # terminal 2
```

In Wirestoat: press `⌘L` / `Ctrl+L`, open `localhost:4173`, add it to scope (click **No scope set** in the top toolbar → *Include current site*), click *Log in as alice* and *Add to cart* on the page, select `POST /api/cart`, open **Initiator**, right-click → **Send to Repeater**, delete the `Authorization` and `Cookie` headers, **Send** (→ 403), tick both attempts and **Compare selected** (Repeater → Comparer). The demo's `/api/account` deliberately trusts an `X-Debug-Role` header, so Repeater + Comparer has something to show.

To try **Replay As**: log in as alice and click *My orders* (captures `GET /api/orders/1001`). Create an identity *Bob* (status bar → identity → Identities), use the identity chip → *Open this page as Bob*, log in as bob and click *My orders*. Back on alice's `GET /api/orders/1001`, right-click → **Replay As…** → *Send*. Bob gets alice's order (**Same** as the baseline): the demo never checks who owns an order.

## Keyboard shortcuts

| macOS | Windows / Linux | Action |
|---|---|---|
| `⌘L` | `Ctrl+L` | Focus address bar |
| `⌘T` / `⌘W` | `Ctrl+T` / `Ctrl+W` | New tab / close tab |
| `⌘R` (`⌥⌘R`) | `Ctrl+R` (`Ctrl+Alt+R`) | Reload (hard reload) |
| `⌘[` / `⌘]` | `Ctrl+[` / `Ctrl+]` | Back / forward |
| `⌘K` | `Ctrl+K` | Command palette: search traffic, run any command |
| `⌘F` | `Ctrl+F` | Filter Traffic / in-pane Find inside Inspector & Repeater editors |
| `⌥⌘I` | `Ctrl+Alt+I` | Toggle Page DevTools (auto-reattaches capture when closed) |
| `⌘I` | `Ctrl+I` | Toggle Intercept |
| `⇧⌘R` | `Ctrl+Shift+R` | Send selected request to Repeater |
| `⌘↵` | `Ctrl+Enter` | Send the Repeater request |
| `⌘B` | `Ctrl+B` | Show / hide the embedded browser |
| `⌘\` / `⇧⌘\` | `Ctrl+\` / `Ctrl+Shift+\` | Browser-only view / Focus mode (tool only) |
| `⇧⌘N` | `Ctrl+Shift+N` | New project |

Use the sidebar to switch workspaces. **Repeater** and **Comparer** have separate entries. Dock the browser above the workspace or on either side, or pop it out into its own window. Open **Settings → Appearance** to choose a light or dark theme and compact or comfortable spacing. See [docs/UI-PLAN.md](docs/UI-PLAN.md) for the UI design background.

## Filter syntax

```
login                        free text: URL, headers, and notes (case-insensitive)
method:POST                  exact method
status:403  status:4xx       exact / class;  status:>=400  status:200-299
host:api.example.com         substring; host:*.example.com globs
path:/graphql   mime:json
type:xhr                     xhr|fetch|doc|js|css|img|font|media|ws|other
header:authorization         header present;  header:x-role=admin  name=value substring
body:accountId               request body substring (case-insensitive)
scope:in                     only in-scope (or scope:out)
identity:alice               requests made by an identity (name substring)
color:red   color:any        highlighted Traffic row color tag
note:idor                    inline analyst note substring
source:proxy                 browser | proxy | import
has:note    has:color        also has:body, has:error
-status:200                  a leading - negates any term
method:GET method:POST       same field = OR;  different fields = AND
```

In the `⌘K` / `Ctrl+K` command palette or **Search Bodies** drawer, wrap a query in `/pattern/flags` (e.g. `/api[_-]?key/i`) for regex search across request bodies, headers, and memory/disk-backed response bodies.

## Project layout

```
src/
  shared/     pure domain logic, used by every process (fully unit-tested)
              types, ipc, filter, scope, jwt, decode, diff, http/curl/raw, multipart,
              importExport (HAR 1.2), openapi, graphql, jsRecon, observations, authz,
              identity, intercept, intruder, sequence, rules, env, oast, redaction,
              notebook, evidence, endpoints, browserActions, sites, sitemap, transfer
  main/       Electron main process
    browser/    tab manager (WebContentsView + OAuth popups), session hardening & UA
    capture/    CDP transport, NetworkRecorder, TabCapture, TrafficStore, WsFrameStore,
                InteractionTracker, AuthTracker, DomMonitor
    proxy/      optional Local HTTP/HTTPS/WebSocket MITM Proxy + local OpenSSL CA
    replay/     HttpEngine interface, Node HTTP/1.1 + HTTP/2 + Raw-wire + mTLS client,
                standalone RFC 6455 WebSocket client
    decoder/    async hashes, HMAC, compression, multi-alg JWT signing & verification
    oast/       native Interactsh v2 RSA/AES client
    db/         SQLite schema (16 tables) + repository (node:sqlite)
    controller.ts, ipc.ts, menu.ts, workspace.ts, reportBundle.ts
  preload/    the whole bridge exposed to the UI (generated from allow-lists in shared/ipc.ts)
  renderer/   React UI (Vite): Dashboard, Intercept, Traffic (Requests/Actions/Endpoints/
              WebSockets/JS Recon), Match & Replace, Sitemap, Sites, Repeater, Intruder,
              Authz, Automate, Comparer, Decoder, OAST, Findings, Notes, Browser, Page
              Inspector, Settings, Command Palette
tests/        vitest unit & loopback suites
docs/         IMPLEMENTED.md, ARCHITECTURE.md, FEATURES.md, UI-PLAN.md, DESKTOP-QA.md
scripts/      demo-target.mjs, test-integration.mjs, test-daily.cjs, test-packaged-mac.cjs
```

See [docs/IMPLEMENTED.md](docs/IMPLEMENTED.md) for the complete feature inventory, [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design, data model, security boundaries, and extension seams, and [docs/DESKTOP-QA.md](docs/DESKTOP-QA.md) for desktop and packaging QA notes.

## Security model

Pages you inspect are hostile input. Each tab (and any OAuth/SSO popup window, including nested popups) runs in a sandboxed `WebContentsView` / `BrowserWindow` with `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, **no preload**, a per-session partition, and denied-by-default permissions. Wirestoat's own UI lives in a separate `WebContents` whose preload exposes one allow-listed bridge; the main process only answers IPC from that top frame. Captured content is rendered as escaped text (or validated `data:` image URLs), optional HTML response previews render inside an `<iframe sandbox="">` with a prepended offline-only CSP, exported HTML reports escape all analyst and captured strings, imported project files sanitize sensitive transport/polling settings, and the production UI ships with a strict CSP (`connect-src 'none'`).

To report a security vulnerability in Wirestoat itself, see [SECURITY.md](SECURITY.md).

## Notes & boundaries

* Primary browser capture uses CDP (zero CA trust setup needed); the optional local HTTP/HTTPS proxy (*Settings → Network*, off by default) uses OpenSSL when HTTPS MITM is enabled and restricts its CA private key to `0600` on POSIX systems.
* Disk-backed response body caching defaults to 50 MB per project (*Settings → Network*, set to `0` for memory-only); saved Findings freeze evidence bodies independently.
* Unsigned / ad-hoc signed local builds; no auto-update, no cloud sync, no telemetry, and no active vulnerability scanner or exploit generator.

## Contributing & License

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request.

Wirestoat is licensed under the [MIT License](LICENSE).
