# Wirestoat architecture

Wirestoat is a local-first Electron security workbench whose central idea is that the embedded browser
**is** part of the testing engine: it joins browser context (tab, identity, DOM interaction, storage,
OAuth popups) with network context (request, response, initiator, timing) — and unifies both CDP
capture and an optional local HTTP/HTTPS/WebSocket proxy into one pipeline.

```
┌────────────────────────────── main process (Node) ──────────────────────────────┐
│                                                                                 │
│  Controller ── Workspace ── WirestoatDb (node:sqlite, 16 tables + meta)          │
│      │              projects · sessions · scope                                 │
│      │                                                                          │
│      ├── TabManager ── WebContentsView per tab + OAuth/SSO popups               │
│      │        │              ▲         (sandboxed, no preload)                  │
│      │        │ attach        │ CDP (webContents.debugger)                      │
│      │        ▼              │                                                  │
│      ├── TabCapture ── NetworkRecorder ── TrafficStore / WsFrameStore ──┐       │
│      │      LRU + SQLite body cache · DomMonitor · InteractionTracker   │       │
│      ├── LocalProxyServer (HTTP/HTTPS/WS MITM, local CA, Intercept) ────┤       │
│      ├── AuthTracker (per-identity exact-origin auth headers)           │       │
│      ├── HttpEngine (HTTP/1.1 · HTTP/2 · Raw wire · mTLS · proxies)     │       │
│      ├── WsClientManager (standalone RFC 6455 client)                   │       │
│      ├── InteractshClient (native Interactsh v2 RSA/AES + BYO OAST)     │       │
│      └── Decoder crypto (hashes · HMAC · gzip/deflate · multi-alg JWT)  ▼       │
│                                                                webContents.send │
└───────────────────────────────── IPC allow-list ────────────────────────┼───────┘
                                          ▲                               │
┌──────────────── UI window (React, preload bridge only) ─────────────────▼───────┐
│ Dashboard · Intercept · HTTP History · Sitemap · Repeater · Intruder · Authz ·  │
│ Automate · Comparer · Decoder · OAST · Findings · Notes · Browser · Page · ⌘K   │
└─────────────────────────────────────────────────────────────────────────────────┘
```

## Process and window model

* **Desktop app lifecycle & UI window** — `src/main/index.ts` acquires an OS single-instance lock
  for the default profile (`WIRESTOAT_USER_DATA` bypasses it for isolated profiles/tests), restores
  display-clamped window bounds from `window-state.json` (`src/main/windowState.ts`), shows the
  window on `ready-to-show` to prevent startup flicker, syncs `nativeTheme.themeSource` with
  renderer theme settings (`app.setTheme`), and registers native menus (`src/main/menu.ts`,
  including `CmdOrCtrl+,` Settings and Help/About). The UI `BrowserWindow` loads the React app with
  `contextIsolation`, `sandbox` and a preload exposing `window.wirestoat` from allow-lists in
  `src/shared/ipc.ts`. If the shell renderer crashes (`render-process-gone`), the main process
  prompts to reopen the UI and recover saved SQLite work.
* **Desktop packaging (`electron-builder.yml`)** — packages macOS (`.dmg` + `.zip`, arm64 & x64),
  Windows (NSIS Setup `.exe` + portable `.exe`), and Linux (`.AppImage` + `.deb` with `.desktop`
  metadata) with ASAR bundling and zero native addons.
* **Tab pages** — one `WebContentsView` per browser tab, added as a child view of the UI window and
  positioned over the `.page-area` element. The renderer only *reports that element's rectangle*
  (`layout.setPageBounds`); it never touches page content. Only the active tab's view is attached.
  Overlays (menus, dialogs, auth prompts) hide the native view while open, because native views sit
  above HTML.
* A blank tab defers page boot until navigation and hides its view so Wirestoat's start screen shows
  through.
* **OAuth/SSO popups** — `window.open` on `http(s):` URLs opens a hardened child `BrowserWindow`
  sharing the opener tab's session partition (preserving `window.opener` and `postMessage` flows),
  with CDP capture, TLS certificate trust, and HTTP authentication prompts attached. Popups close
  automatically on project switch or app disposal.
* **Detached browser** — `TabManager.setDetached` re-parents the active view into its own
  `BrowserWindow`; `layout()` is window-aware (it targets the detached window, sized to its content, or
  the main window). The view is detached from the old window before any teardown, so page state
  survives the move and the re-dock. Closing the detached window, switching project (`closeAll`) or
  closing the app re-docks automatically.
* **Page DevTools & CDP recovery** — `TabManager.toggleDevTools` (`⌥⌘I` or toolbar button) opens
  detached DevTools for the inspected page. Listening to `devtools-closed` automatically re-attaches
  CDP `TabCapture` if DevTools detached the debugger; users can also trigger manual recovery via
  `tab.reattachCapture` from the address bar or TopBar.

## Security boundaries

| Boundary | Enforcement |
|---|---|
| Page → Wirestoat APIs | Tab `WebContentsView` and popup `BrowserWindow` (including nested popups): `nodeIntegration:false`, `contextIsolation:true`, `sandbox:true`, `webSecurity:true`, `allowRunningInsecureContent:false`, `safeDialogs:true`, **no preload**, plus `will-navigate` scheme restrictions on popups. There is nothing to call. |
| Page → privileged IPC | Pages have no `ipcRenderer`. Additionally `ipcMain` handlers verify `event.sender === uiWindow.webContents && senderFrame === mainFrame`, and dispatch only names in `INVOKE_METHODS` / `SEND_METHODS`. |
| Page permissions | Per-session handlers (`src/main/browser/security.ts`) deny everything except `fullscreen` and `clipboard-sanitized-write`. |
| Page → UI navigation | UI `will-navigate` is prevented; UI `window.open` opens external `http(s):` links via OS shell and denies everything else. |
| Untrusted content in the UI | Bodies/headers render as escaped text (highlight.js escapes; plain/find fallback escapes). Images use validated `data:` URLs. Favicons are fetched by the main process inside the tab's session and handed over as `data:` URLs. Optional HTML response previews render inside `<iframe sandbox="">` with an offline-only CSP (`default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:`) prepended ahead of all untrusted bytes so HTML comments cannot suppress it. Standalone HTML engagement reports escape every analyst and captured string and validate screenshot data URLs. Production UI CSP (injected in `electron.vite.config.ts`): `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'`. |
| Instrumentation visibility | The interaction tracker runs in a CDP **isolated world** (suppressing sensitive form values): page scripts cannot see, call or tamper with it. The optional **DOM & `postMessage` Monitor** (`domMonitor.ts`) is strictly opt-in per tab, disabled by default, caps binding payload length, and throttles IPC notifications. |
| Project import/export & local CA | Portable `.wirestoat.json` exports exclude `identity_auth`, `upstreamProxy`, mTLS cert/key paths & passphrases, and OAST `authHeader`; imports also clear `upstreamProxy`, `ignoreTlsErrors`, mTLS paths/passphrases, disable active Auto-Authz/OAST polling, and validate screenshot data URLs. The local proxy CA directory and private key are restricted to `0700`/`0600` on POSIX systems, and cached host leaf certs are bounded. |
| Session isolation & TLS | Each Wirestoat identity is an Electron partition (`persist:wirestoat-<id>`, or an in-memory `wirestoat-eph-<id>` partition when ephemeral): separate cookies, storage, cache, and custom User-Agent override. Deleting or clearing a session wipes its data, and ephemeral credentials are never persisted to SQLite. Session-level `setCertificateVerifyProc` enforces standard Chromium TLS verification unless the user explicitly trusts a host (`allowCertHost`) or enables project-wide `ignoreTlsErrors`. |
| Downloads & HTTP auth | Each partition attaches `will-download` (prompting via native Save dialog in the Downloads folder and emitting completion notices) and `login` (opening an in-app modal prompt via `CH.authPrompt` / `browser.respondAuth`, cancelling cleanly on dismiss or tab close). |

## Data flow: capture & proxy

1. **Embedded browser (CDP)** — `TabManager` boots the `WebContents` on `about:blank` on first
   navigation, then `TabCapture.start()` attaches the debugger, enables `Network` (64 MB buffer),
   auto-attaches child targets (OOPIF iframes, workers, service workers with
   `waitForDebuggerOnStart: true` so early worker requests do not race instrumentation), and installs
   the interaction tracker.
2. **Event normalization (`NetworkRecorder`)** — pure logic, no Electron imports, unit-tested with
   synthetic event streams. Creates one `NetworkRequest` per logical request with a stable internal id
   (redirects close the previous hop and link the next), associates `*ExtraInfo` events to the proper
   hop queue regardless of arrival order, flattens initiator stacks (including async parents), and
   computes phase timings.
3. **Unified Local Proxy (`LocalProxyServer`)** — optional local HTTP/HTTPS/WebSocket MITM proxy
   (`src/main/proxy/localProxy.ts`, off by default). Generates a local OpenSSL root CA on demand (`.pem`
   exportable), generates per-host leaf certs, supports identity tagging, upstream proxy chaining,
   mTLS client certificates, bidirectional RFC 6455 WebSocket frame capture, and routes requests and
   responses through the exact same **Intercept** queue and **Live Match & Replace** rules as browser
   traffic.
4. **Coalesced persistence (`TrafficStore`)** — batches UI updates (100 ms) and SQLite writes (1 s).
   The renderer keeps requests in a mutable `Map` (+ version counter), renders via
   `@tanstack/react-virtual`, and filters with a pure query engine (`shared/filter.ts`). On project
   open, up to `RESTORE_LIMIT = 20_000` requests are restored into memory.
5. **Bodies (memory LRU + disk SQLite cache)** — responses stay lazy until inspected. Text responses
   ≤ 768 KB are eagerly cached in main's 64 MB `ByteLru` and persisted to the `response_bodies` SQLite
   table up to the project's configurable cap (`bodyCacheMaxMb`, default 50 MB, 0–500 MB). Deep body
   search (`Controller.searchBodies`) searches request bodies, headers, memory LRU bodies, and disk
   SQLite bodies (up to 20,000 rows), supporting literal and `/regex/flags` queries.

## Initiator and DOM correlation

`NetworkRequest.initiator` holds the CDP data (`type`, script URL, line/column, flattened stack with
async boundaries). `initiator.dom` is filled by `InteractionTracker` in an isolated world: records
the target of `click` / `submit` / `change` / `keydown` (CSS selector, tag, redacted label — never
input values) and attributes script-initiated requests within 1.5 s. `buildInitiatorChain()` builds
the UI chain. Separately, `DomMonitor` (`src/main/capture/domMonitor.ts`) provides opt-in per-tab
passive observation of `postMessage` listener registrations (`.origin` check heuristic), incoming
`message` events, and `innerHTML` / `outerHTML` / `document.write` sinks correlated against
`location.search`, `location.hash`, `window.name`, and `document.referrer`.

## Data model & SQLite schema (`src/shared/types.ts`, `src/main/db/database.ts`)

Everything crossing IPC is plain JSON. `WirestoatDb` runs on Node's built-in `node:sqlite` (WAL mode,
foreign keys with cascade, additive `CREATE TABLE IF NOT EXISTS` + `migrate()` column additions).

* **16 tables**:
  `meta`, `projects`, `sessions`, `scope_rules`, `requests`, `replay_requests`, `replay_attempts`,
  `findings`, `notes`, `intruder_runs`, `sequences`, `identity_auth`, `authz_entries`, `ws_frames`,
  `sequence_runs`, and `response_bodies`.
* **Per-project `meta` keys**:
  `env:<id>` (environment variables), `rules:<id>` (Match & Replace rules), `sites:<id>` (site triage),
  `net:<id>` (network, upstream proxy, User-Agent, mTLS, body cache settings), `idcfg:<id>` (identity
  custom auth headers, cross-origin maps, body/query token rules), `authzcfg:<id>` (Auto-Authz config),
  `oastcfg:<id>` / `oastdata:<id>` (OAST config & payloads/callbacks), and `interceptfilter:<id>`
  (Intercept breakpoint filter). Global keys: `lastProjectId`, `complete-request-bodies`.
* **Retention caps**:
  20,000 requests/project (`MAX_REQUESTS_PER_PROJECT` and `RESTORE_LIMIT`), 50 Intruder runs/project,
  500 Auto-Authz entries/project, 5,000 WebSocket frames/project, 50 Sequence runs/project, and
  configurable disk response body cache (default 50 MB). Available request bodies are preserved in full
  (legacy truncated rows are explicitly marked). Replay attempt previews cap at 256 KB while
  `full_response` retains complete responses up to 20 MB; async decompression enforces a hard 20 MB
  decoded-byte cap. Saved finding evidence freezes immutable snapshots and explicitly labels any
  unavailable/truncated data.

## Scope (`src/shared/scope.ts`)

Include and exclude rules support exact hosts (`example.com`), ports (`example.com:8443`), wildcard
subdomains (`*.example.com`, including apex), path prefixes/globs (`*.example.com/api/*`),
scheme-qualified rules (`https://example.com/admin/*`), and full-URL regular expressions (`re:...`).
In scope = matches at least one enabled include and no enabled exclude. Scope drives UI badges,
filtering, Intercept scope gating, and gates active tools (Replay As, Auto-Authz, Intruder, Automate,
Repeater parallel burst/macros, standalone WebSocket client, GraphQL introspection).

## Replay & HTTP transport (`src/main/replay/httpClient.ts`, `engine.ts`)

`Controller.sendReplay` persists the editor state, resolves `{{vars}}` (including dynamic `{{oast}}`)
and Match & Replace rules, optionally executes a `Before send` Automate sequence macro, calls
`HttpEngine.send(request, options)`, optionally runs an `On 401` refresh sequence and retries once,
and stores the attempt. `Controller.sendReplayParallel` sends synchronized `Promise.all` bursts
(up to 30 concurrent copies, in-scope only).

`httpClient.ts` supports:
* **HTTP/1.1**, **HTTP/2 over TLS** (ALPN `h2`), and **Raw wire HTTP/1.1 mode** (raw TCP/TLS socket
  preserving un-normalized `rawPath`, original header casing/order, duplicates, and hop-by-hop headers).
* **Decoupled destination** (`target: { protocol, host, port }`) independent of the `Host` header.
* **Binary & Multipart bodies** (`bodyBase64` + pure builder/parser in `shared/multipart.ts`).
* **Redirect following** (opt-in, scope-checked per hop, stripping `Cookie` and auth headers on
  cross-origin hops) and **TLS bypass** (per-request or project-wide).
* **Upstream proxy chaining** (`http://`, `https://`, `socks5://` with bypass rules), **custom
  default User-Agent**, and **mTLS client certificates** (mtime-cached PEM cert+key or PKCS#12
  `.p12`/`.pfx` + passphrase, shared with `LocalProxyServer`).

## Identities, Replay As & Auto-Authz (`shared/identity.ts`, `shared/authz.ts`)

An identity's credentials combine:
1. Its **Electron cookie jar** (`session.fromPartition(...).cookies.get({ url })`), inspectable and
   manually seedable in Settings → Identities;
2. Its **exact-origin auth headers** (`AuthTracker`, persisted in `identity_auth` for non-ephemeral
   sessions, plus manual header seeding and optional `IdentityConfig` custom auth headers and explicit
   cross-origin origin-to-origin maps);
3. Optional **body/query token replacement rules** (`query`, `json` dot-path, `form` field).

`applyCredentials` strips URL userinfo, cookies, and auth headers before applying the target identity
(or none). `identityMatrix` compares complete SHA-256 hashes and sizes and returns `inconclusive` when
bodies are truncated or unavailable.

**Auto-Authz** (`shared/authz.ts`) listens to captured browser and proxy traffic, deduplicates by
`authzDedupKey(method, url, postData)` (preserving distinct GraphQL operation types/names/query hashes
and RPC action query params while collapsing pagination/ID noise), queues bounded background replays
under configured test identities + anonymous, evaluates configurable enforcement detectors, and
persists entries to `authz_entries`.

## Intercept & Match/Replace Rules (`shared/intercept.ts`, `shared/rules.ts`)

* **Intercept** is global controller state applied uniformly to CDP `Fetch` (every tab, popup, iframe,
  and worker) and `LocalProxyServer` at `request`, `response`, or `both` stages. `shouldPause` enforces
  scope, queue cap (`MAX_QUEUE = 200`), and persisted per-project `InterceptFilter` breakpoints
  (HTTP methods, URL substring/regex, resource types including `Script`, and response status filters
  such as `4xx,500`). Held items support inline request/response editing, Send to Repeater, Mock
  Response fulfillment, Drop, Forward, and Forward All.
* **Match & Replace Rules** match by host glob, path substring, and method, and support setting/removing
  request and response headers, rewriting request URLs, and substring/regex replacement in request and
  response bodies (with `{{var}}` substitution). Rules marked **Live** run on both browser CDP traffic
  and Local Proxy traffic; non-live rules apply to Repeater, Replay As, Intruder, and Automate.

## Intruder & Automate (`shared/intruder.ts`, `shared/sequence.ts`)

* **Intruder**: multi-position `§…§` templates with **Sniper**, **Pitchfork**, and **Cluster bomb**
  modes (`MAX_PAYLOADS = 50_000`), payload lists/presets/generators/`.txt` files, per-position
  transform chains, **1–20 concurrent workers** or synchronized **Parallel Burst** waves
  (`MAX_PARALLEL_BURST = 30`), optional per-request delay, optional **Before each** pre-request macro,
  **Grep Match / Grep Extract**, response body-hash + status/length/timing anomaly detection,
  direct **Comparer** integration, and persisted runs in `intruder_runs`.
* **Automate (Sequences)**: ordered multi-step chains with per-run cookie jar, optional redirect
  following, extraction from response headers, `Set-Cookie`, JSON dot-paths, regex capture groups, or
  status codes, AbortController cancellation, env export, and persisted execution history in
  `sequence_runs`. Any sequence can also run as a Repeater/Intruder `Before send` or `On 401` macro.

## Analysis, WebSockets, Decoder, OAST & Reporting

* **Actions, Endpoints, Sitemap, Sites, GraphQL, JS Recon, Observations**:
  Derived/passive modules in `src/shared/` (`browserActions.ts`, `endpoints.ts`, `sitemap.ts`,
  `sites.ts`, `graphql.ts`, `jsRecon.ts`, `observations.ts`). GraphQL supports on-demand standard
  schema introspection (`graphql.introspect`) against in-scope endpoints; JS Recon scans captured
  scripts, inline HTML scripts, and source maps; Observations splits high-signal Bounty Leads from
  hygiene checks.
* **WebSockets**: CDP and Local Proxy frames persist in `ws_frames` (`WsFrameStore`); `WsClientManager`
  (`src/main/replay/wsClient.ts`) provides a standalone RFC 6455 client for connecting and sending
  text/binary frames (using session cookies, upstream proxy, and TLS settings) to in-scope targets.
* **Decoder & Multi-Alg JWT** (`shared/decode.ts`, `shared/jwt.ts`, `main/decoder/crypto.ts`):
  Chained encode/decode/compression/hash/HMAC pipeline, contextual `DecodePopover`, and JWT workbench
  supporting `HS256/384/512`, `RS256/384/512`, `ES256/384/512`, `PS256/384/512`, and `none` with
  HMAC secrets, PEM public keys/certs, JWK, and `kid`-matched JWKS verification/signing.
* **OAST (`shared/oast.ts`, `main/oast/interactsh.ts`)**:
  Supports native **Interactsh v2** protocol (ephemeral RSA-2048 keypair, `/register`, `/poll` with
  RSA-OAEP-SHA256 AES key decryption and AES-CFB payload decryption, `/deregister`) and custom BYO JSON
  webhook polling, `{{oast}}` auto-substitution, and token correlation back to originating requests.
* **Comparer (`shared/diff.ts`)**:
  Side-by-side line diff and structural JSON diff across captured requests, Repeater attempts, and
  Intruder results.
* **Findings, Notes & Reporting (`shared/notebook.ts`, `shared/redaction.ts`, `main/reportBundle.ts`)**:
  Findings hold structured metadata (Severity, CVSS v3.1 calculator, CWE, Asset, Steps, Impact,
  Remediation, tags) and frozen evidence snapshots + JPEG/PNG screenshots. Export supports live
  credential/cookie/JWT/API-key/PII redaction, single-finding bundles (`report.md` + images), and
  full-project engagement reports (**Export All…** → severity-sorted Markdown bundle + standalone
  escaped printable HTML report).
* **Import / Export (`shared/transfer.ts`, `shared/importExport.ts`, `shared/openapi.ts`)**:
  Portable `.wirestoat.json` project round-trip (regenerating all IDs, excluding `identity_auth`,
  `upstreamProxy`, mTLS cert/key paths & passphrases, and OAST `authHeader`, and resetting active
  Auto-Authz/OAST polling and `ignoreTlsErrors` on import), HAR 1.2 import & export, cURL
  import/export, and OpenAPI 3.x / Swagger 2.0 import into Repeater.

## Testing

* **Unit & loopback suite (`npm test`)**: 53 Vitest files (279 tests) covering all `src/shared/*` pure
  modules, `NetworkRecorder`, `TrafficStore`, `TabCapture`, `TabManager`, `WirestoatDb`, `Workspace`,
  `httpClient` (HTTP/1.1, HTTP/2, raw wire, redirects, proxies, mTLS, body limits), `LocalProxyServer`
  (MITM, Intercept, live rules, WebSocket framing, upstream proxy), `InteractshClient`, JWT crypto,
  HAR import/export, reporting/redaction, and all audit regressions.
* **Native Electron E2E & Desktop QA**:
  `npm run test:integration` exercises actual Electron, Chromium, CDP, and SQLite against a loopback
  server; `npm run test:daily`, `npm run test:stability`, and `npm run test:packaged:mac` verify UI
  recovery, persistence, tab teardown, and ad-hoc signed macOS bundles (see [DESKTOP-QA.md](DESKTOP-QA.md)).

## Extension seams

* `CdpTransport` — swap or fake the Electron debugger transport.
* `HttpEngine` — swap or wrap the outbound HTTP engine.
* `NetworkRecorder` — pure CDP event → record normalization.
* `DomContext` — richer browser ↔ network correlation.
* `INVOKE_METHODS` / `SEND_METHODS` — single allow-listed UI → main IPC surface.
