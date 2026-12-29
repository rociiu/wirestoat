# Wirestoat

[![CI](https://github.com/rociiu/wirestoat/actions/workflows/ci.yml/badge.svg)](https://github.com/rociiu/wirestoat/actions/workflows/ci.yml)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey.svg)](https://github.com/rociiu/wirestoat/releases)
[![Electron 44](https://img.shields.io/badge/electron-44-47848f.svg)](https://www.electronjs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**A local-first desktop workbench for web application & API security testing, powered by Electron and an embedded Chromium browser.**

Dashboard → Intercept → HTTP History → Sitemap → Repeater → Intruder → Auto-Authz → Comparer → Findings — all inside one native desktop application, with an on-demand embedded browser (dockable beside any tool or popped out into its own OS window) and an optional local HTTP/HTTPS/WebSocket proxy.

> **Authorized testing only:** Wirestoat is a local-first desktop application for authorized web and API security testing. It is **not** a hosted service, an automated active vulnerability scanner, or an exploit framework (see [Notes & boundaries](#notes--boundaries)). Use it only against systems you are authorized to test.

## Screenshots

[![Wirestoat Dashboard showing the Moonrise project with two saved requests, one note and one finding](docs/screenshots/dashboard.png)](docs/screenshots/dashboard.png)

<details>
<summary>See six more desktop screenshots from the Moonrise walkthrough</summary>

Select any screenshot to open it at full size.

| HTTP History | Comparer |
| --- | --- |
| [![The final schedule response in HTTP History](docs/screenshots/history.png)](docs/screenshots/history.png) | [![Comparer highlights the door time changing from 19:00 to 19:30](docs/screenshots/comparer.png)](docs/screenshots/comparer.png) |
| **Notes** | **Report preview** |
| [![Box office handoff note linked to both schedules](docs/screenshots/notes.png)](docs/screenshots/notes.png) | [![Report preview with saved evidence and redaction enabled](docs/screenshots/report.png)](docs/screenshots/report.png) |
| **Project backups** | **Appearance** |
| [![Project settings with export and import controls](docs/screenshots/backup.png)](docs/screenshots/backup.png) | [![Appearance settings with the light theme and compact density selected](docs/screenshots/appearance.png)](docs/screenshots/appearance.png) |

</details>

## User guide

Visit the [Wirestoat documentation website](https://rociiu.github.io/wirestoat/) or go straight to [your first project](https://rociiu.github.io/wirestoat/your-first-project.html). The [desktop reference](docs/REFERENCE.md) covers installation, workspace settings, file formats and report review.

Open **Help → User Guide** or press **F1** for searchable offline help. The [Wirestoat user guide](docs/USER-GUIDE.md) walks you through a fictional observatory schedule change, from your first project to a reviewed report and a verified backup. Use the [Moonrise sample archive](docs/samples/moonrise.har) to follow along without a live site.

Jump to [Notes & links](docs/USER-GUIDE.md#notes--links), [Reports & redaction](docs/USER-GUIDE.md#reports--redaction), [Backups & local data](docs/USER-GUIDE.md#backups--local-data) or [Troubleshooting](docs/USER-GUIDE.md#troubleshooting).

## Download & Install

Prebuilt desktop installers are published on [GitHub Releases](https://github.com/rociiu/wirestoat/releases):

| Platform | Package | Notes |
|---|---|---|
| **macOS** (Apple Silicon & Intel) | `.dmg` / `.zip` | Drag **Wirestoat.app** into **Applications**. Community builds are ad-hoc signed (not Apple-notarized); on first launch you may need to right-click → **Open** or allow it in *System Settings → Privacy & Security*. |
| **Windows** (x64) | Setup `.exe` (NSIS) or portable `.exe` | Optional: install OpenSSL (or Git for Windows) on `PATH` only if you enable HTTPS MITM on the local proxy. |
| **Linux** (x64) | `.AppImage` / `.deb` | `chmod +x Wirestoat-*.AppImage && ./Wirestoat-*.AppImage`, or `sudo apt install ./Wirestoat-*.deb`. |

All release artifacts ship with a `SHA256SUMS.txt` checksum manifest.

## What it does

| | |
|---|---|
| **Embedded Browser** | Bundled Chromium inside the desktop app: tabs, address bar, back/forward/reload/stop, HTTPS indicator, Page DevTools (`⌥⌘I` / `Ctrl+Alt+I`) with automatic CDP capture re-attach, native download save dialogs, HTTP Basic/Digest/Proxy auth prompts, session-level subresource TLS cert trust, custom User-Agent override, and pop-out browser window. |
| **Traffic** | Every request/response via CDP, unified Local HTTP/HTTPS/WebSocket Proxy, or HAR 1.2 import/export (up to 20,000 requests persisted & restored) — method, host, path, query, status, MIME + resource type, size, duration, timestamp, color tags, and inline notes with local SQLite disk body caching. |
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
| **Native Desktop Experience** | Single-instance desktop app with persisted multi-monitor window bounds, OS-synced Dark/Light/System theme, isolated browser profile partitions, local SQLite storage, portable `.wirestoat.json` backups, native menus, and `⌘K` / `Ctrl+K` command palette. |

## Where Data Is Stored

Wirestoat stores its local SQLite database (`wirestoat.db`), window layout (`window-state.json`), optional local proxy CA (`ca/`), and persistent Chromium identity partitions in your OS user-data directory:

* **macOS**: `~/Library/Application Support/Wirestoat`
* **Windows**: `%APPDATA%\Wirestoat`
* **Linux**: `~/.config/Wirestoat`

Set `WIRESTOAT_USER_DATA=/path/to/profile` to launch an isolated profile alongside your primary desktop instance.

## Keyboard shortcuts

| macOS | Windows / Linux | Action |
|---|---|---|
| `F1` | `F1` | Open the offline user guide |
| `⌘L` | `Ctrl+L` | Focus address bar |
| `⌘T` / `⌘W` | `Ctrl+T` / `Ctrl+W` | New tab / close tab |
| `⌘R` (`⌥⌘R`) | `Ctrl+R` (`Ctrl+Alt+R`) | Reload (hard reload) |
| `⌘[` / `⌘]` | `Ctrl+[` / `Ctrl+]` | Back / forward |
| `⌘K` | `Ctrl+K` | Command palette: search traffic, run any command |
| `⌘,` | `Ctrl+,` | Open Settings |
| `⌘F` | `Ctrl+F` | Filter Traffic / in-pane Find inside Inspector & Repeater editors |
| `⌥⌘I` | `Ctrl+Alt+I` | Toggle Page DevTools (auto-reattaches capture when closed) |
| `⌘I` | `Ctrl+I` | Toggle Intercept |
| `⇧⌘R` | `Ctrl+Shift+R` | Send selected request to Repeater |
| `⌘↵` | `Ctrl+Enter` | Send the Repeater request |
| `⌘B` | `Ctrl+B` | Show / hide the embedded browser |
| `⌘\` / `⇧⌘\` | `Ctrl+\` / `Ctrl+Shift+\` | Browser-only view / Focus mode (tool only) |
| `⇧⌘N` | `Ctrl+Shift+N` | New project |

Use the sidebar to switch workspaces. **Repeater** and **Comparer** have separate entries. Dock the browser above the workspace or on either side, or pop it out into its own OS window. Open **Settings → Appearance** (`⌘,` / `Ctrl+,`) to choose Dark, Light, or Follow System theme and compact or comfortable density. See [docs/UI-PLAN.md](docs/UI-PLAN.md) for the UI design background.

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

## Building & Developing from Source

### Prerequisites

* **Node.js 22.13 or newer** (uses Node's built-in `node:sqlite`) and npm
* **OpenSSL on `PATH`** *(optional)* — only needed for HTTPS MITM on the optional Local Developer Proxy

Electron 44 (Chromium) is downloaded automatically by `npm install`. There are **no native C++ modules** to compile.

### Build Desktop Installers

Packaging is configured in [electron-builder.yml](electron-builder.yml):

```bash
npm install
npm run dist:mac        # macOS .dmg and .zip (arm64 + x64) into ./dist/
npm run dist:win        # Windows NSIS Setup .exe and portable .exe into ./dist/
npm run dist:linux      # Linux .AppImage and .deb into ./dist/
```

For fast unpacked local app bundles (used by desktop QA):

```bash
npm run package:mac     # unpacked macOS .app in ./dist/
npm run package:win     # unpacked Windows app in ./dist/
npm run package:linux   # unpacked Linux app in ./dist/
```

### Development & Testing

```bash
npm run dev               # launch desktop app with hot reload
npm test                  # unit & loopback tests (vitest)
npm run test:watch        # vitest in watch mode
npm run typecheck         # tsc for main/preload/shared and renderer
npm run build             # compile Electron main/preload/renderer into ./out
npm run test:ux           # check the built desktop UI with a temporary profile
npm run test:performance  # build and measure Notes and browser resizing in a fresh profile
npm run test:integration  # native Electron end-to-end integration tests
npm run test:daily        # desktop edit/recovery/quit verification
npm run test:stability    # 30-minute desktop soak test (WIRESTOAT_SOAK_SECONDS to override)
npm run test:packaged:mac # verify packaged macOS .app bundle with temporary profile
npm run demo-target       # local practice target on http://localhost:4173
```

If `npm install` skips the Electron binary download (some CI environments disable postinstall scripts), run `node node_modules/electron/install.js`.

### Try it locally without touching a real site

```bash
npm run demo-target      # terminal 1: tiny app with login, JWT, JSON + GraphQL APIs
npm run dev              # terminal 2: launch Wirestoat desktop app
```

In Wirestoat: press `⌘L` / `Ctrl+L`, open `localhost:4173`, add it to scope (click **No scope set** in the top toolbar → *Include current site*), click *Log in as alice* and *Add to cart* on the page, select `POST /api/cart`, open **Initiator**, right-click → **Send to Repeater**, delete the `Authorization` and `Cookie` headers, **Send** (→ 403), tick both attempts and **Compare selected** (Repeater → Comparer). The demo's `/api/account` deliberately trusts an `X-Debug-Role` header, so Repeater + Comparer has something to show.

To try **Replay As**: log in as alice and click *My orders* (captures `GET /api/orders/1001`). Create an identity *Bob* (status bar → identity → Identities), use the identity chip → *Open this page as Bob*, log in as bob and click *My orders*. Back on alice's `GET /api/orders/1001`, right-click → **Replay As…** → *Send*. Bob gets alice's order (**Same** as the baseline): the demo never checks who owns an order.

## Project layout

```
build/              desktop app icon resources (1024×1024 icon.png)
electron-builder.yml  macOS (.dmg/.zip), Windows (NSIS/portable), Linux (.AppImage/.deb) packaging
electron.vite.config.ts  Electron main/preload/renderer build + strict production UI CSP
src/
  shared/           pure domain logic shared by every Electron process (unit-tested)
  main/             Electron main process (window lifecycle, single-instance lock, windowState,
                    TabManager, CDP TabCapture, LocalProxyServer, HTTP/WS replay, Interactsh,
                    JWT/crypto, node:sqlite repository, native menus, Controller)
  preload/          minimal contextBridge allow-list generated from shared/ipc.ts
  renderer/         React desktop shell UI (Dashboard, Intercept, Traffic, Repeater, Intruder,
                    Authz, Automate, Comparer, Decoder, OAST, Findings, Notes, Browser, Settings)
tests/              Vitest unit & loopback suites
docs/               IMPLEMENTED.md, ARCHITECTURE.md, FEATURES.md, UI-PLAN.md, DESKTOP-QA.md
scripts/            demo-target.mjs, test-integration.mjs, test-daily.cjs, test-packaged-mac.cjs
```

See [docs/IMPLEMENTED.md](docs/IMPLEMENTED.md) for the complete feature inventory, [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the desktop process architecture and security boundaries, and [docs/DESKTOP-QA.md](docs/DESKTOP-QA.md) for desktop and packaging QA notes.

## Security model

Pages you inspect are hostile input. Each tab (and any OAuth/SSO popup window, including nested popups) runs in a sandboxed `WebContentsView` / `BrowserWindow` with `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, **no preload**, a per-session partition, and denied-by-default permissions. Wirestoat's own desktop shell lives in a separate `WebContents` whose preload exposes one allow-listed bridge; the main process only answers IPC from that top frame. Captured content is rendered as escaped text (or validated `data:` image URLs), optional HTML response previews render inside an `<iframe sandbox="">` with a prepended offline-only CSP, exported HTML reports escape all analyst and captured strings, imported project files sanitize sensitive transport/polling settings, and the packaged UI ships with a strict CSP (`connect-src 'none'`).

To report a security vulnerability in Wirestoat itself, see [SECURITY.md](SECURITY.md).

## Notes & boundaries

* Primary browser capture uses CDP (zero CA trust setup needed); the optional local HTTP/HTTPS proxy (*Settings → Network*, off by default) uses OpenSSL when HTTPS MITM is enabled and restricts its CA private key to `0600` on POSIX systems.
* Disk-backed response body caching defaults to 50 MB per project (*Settings → Network*, set to `0` for memory-only); saved Findings freeze evidence bodies independently.
* Community builds are ad-hoc signed / unsigned; no auto-update, no cloud sync, no telemetry, and no active vulnerability scanner or exploit generator.

## Contributing & License

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request.

Wirestoat is licensed under the [MIT License](LICENSE).
