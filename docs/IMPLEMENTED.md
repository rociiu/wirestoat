# Tracebit — What's Implemented

A snapshot of everything the app does today, organized by where each feature lives in the UI, so it
can be checked by hand. For internals see [ARCHITECTURE.md](ARCHITECTURE.md); for the redesign
history see [REDESIGN-PLAN.md](REDESIGN-PLAN.md); for the long-range roadmap see
[FEATURES.md](FEATURES.md).

The product model is **Project → Sites → Endpoints → Requests → Evidence**. A project contains many
sites; a site is not the same as scope (a site can be in, partly in, or out of scope); requests are
universal objects with the same actions everywhere; the browser is persistent infrastructure, not a
page you navigate to; Intercept is global state, not a destination. Tracebit describes observed
differences clearly and lets the analyst decide.

---

## 1. Layout & Dashboard

- **Sidebar** — project switcher (with site, request, and finding counts) and navigation grouped into
  **Overview** (Dashboard), **Proxy** (Intercept, HTTP History, Match & Replace), **Target** (Sitemap,
  Sites), **Testing** (Repeater, Intruder, Authz, Automate), **Tools** (Comparer, Decoder, OAST),
  **Organize** (Findings, Notes), and **Browser** (Browser, Page Inspector), plus footer shortcuts to
  **Identities** and **Settings**. Collapsible.
- **Dashboard** — engagement command center with live status cards for Traffic, Intercept, Auto-Authz,
  Local Proxy, OAST, Findings, and quick actions.
- **Top bar** — live **Capturing N** telemetry (click to re-attach capture if degraded), **Intercept**
  toggle, **Auto-Authz / Proxy / OAST / Rules** live status chips, project-wide **Scope** and **Site**
  filters, **⌘K** command palette, browser **dock** controls (top / left / right), **detach** toggle,
  and **Browser** show/hide toggle.
- **Status bar** — project, identity, scope summary, and active rules chip.

---

## 2. Projects, Identities, Scope, Environment, Rules & Network

| Feature | Details |
|---|---|
| **Projects** | Each project owns its traffic history (up to 20,000 requests persisted & restored), Repeater requests/attempts, identities, scope, findings, notes, environment, rules, site triage, Intruder runs, Automate sequences/runs, Auto-Authz matrix, OAST records, and network settings — all stored locally in SQLite. |
| **Identities (Sessions)** | Isolated browser profiles (separate cookie jars / storage) with name, colour, and optional ephemeral mode. Supports inline **Rename**, **Clear Data** (cookies/storage/cache/seen auth), and expandable **Credentials & Cookie Jar** editor for manually seeding auth headers or cookies without logging in via the browser. Custom auth header lists, cross-origin auth mapping, and query/JSON/form token replacement rules live in Settings → Identities. |
| **Scope** | Include / exclude rules supporting hosts, wildcards (`*.example.com`), ports, paths, schemes, and regex patterns. Drives the address-bar badge, Scope filter, Intercept scope filter, and gates active testing (Repeater macros, Replay As, Auto-Authz, Intruder, Automate, standalone WS client). |
| **Environment variables** | `{{name}}` placeholders (plus dynamic `{{oast}}`) stored per project. Substituted in Repeater, Replay As, Intruder, and Automate on send; undefined variables block sending safely. |
| **Match & Replace Rules** | Match by host glob, path substring, or method. Actions support setting/removing request & response headers, rewriting request URLs, and regex/substring replacement in request and response bodies (with `{{var}}` substitution). Rules marked **Live** rewrite both embedded browser traffic (via CDP Fetch) and Local Proxy traffic in flight. |
| **Network, Proxy & mTLS** | Upstream proxy chaining (`http://`, `https://`, `socks5://`) with bypass list, project-wide TLS cert bypass, HTTP/2 & redirect defaults, configurable SQLite disk body cache (default 50 MB), **custom User-Agent override**, and **mTLS Client Certificates** (PEM cert+key or PKCS#12 `.p12`/`.pfx` + passphrase, stripped on project export). |
| **Local Developer Proxy** | Optional local HTTP/HTTPS/WebSocket proxy (Settings → Network, off by default) with local OpenSSL CA generation & `.pem` export, **identity tagging**, **upstream proxy chaining**, **WebSocket MITM frame capture**, and full unification with **Intercept** and **Live Match & Replace** rules. |

---

## 3. Embedded Browser (Persistent Infrastructure)

- Real tabbed Chromium browser (one sandboxed `WebContentsView` per tab, coloured by identity).
- **Address bar** with HTTPS lock indicator, in/out-of-scope badge, **Trust cert** badge (covering main-frame, OAuth/SSO popups, and session-level subresource XHR/fetch/WS TLS errors), and one-click **Re-attach capture** badge if CDP ever detaches.
- **Page DevTools (`⌥⌘I`)** — toolbar button & menu item opens detached Chrome DevTools for the inspected page; closing DevTools automatically re-attaches CDP capture if it was detached.
- **Downloads & HTTP Auth** — native Save dialog with toast status for downloads, and an in-app modal prompt for HTTP Basic / Digest / Proxy authentication challenges (`login` event).
- **Show / hide** (`⌘B`), **browser-only** (`⌘\\`), **focus mode** (`⇧⌘\\`), dock **top / left / right**, and **Detach** into an independent OS window with zero page state loss.
- **Intercept (`⌘I`)** — pauses live browser AND Local Proxy traffic at **Request**, **Response**, or **Both** stages with **granular breakpoint filters** (methods, URL substring/regex, resource types including `Script`, response status filter such as `4xx,500`, persisted per project). Supports inline request/response header & body edits, **Send to Repeater**, **Mock Response** drop, **Forward**, **Drop**, and **Forward All**.

---

## 4. Traffic Workspace

| Sub-view | What it shows |
|---|---|
| **Requests (HTTP History)** | Virtualized HTTP history from CDP, Local Proxy, and HAR imports (20,000 request restore cap). Quick chips + filter language: `method:` `status:` `host:` `path:` `mime:` `type:` `scope:` `identity:` `header:` `body:` `color:` `note:` `source:` `has:` and `-negation`. Row color tags, inline notes, **HAR 1.2 Import & Export**, and a **Search Bodies** drawer (200 hits across request bodies, memory+disk response bodies, and headers with `/regex/flags`). Inspector includes Request / Response / Headers / Cookies / Timing / Initiator, **in-pane Find (`⌘F`, regex/case/next/prev)**, Pretty/Raw, **Hex dump**, and offline-CSP sandboxed **HTML Render** preview. |
| **Actions** | Traffic grouped by browser user interaction (click, submit, keypress, page load) via an isolated-world tracker. |
| **Endpoints** | Inferred API inventory grouped host → resource → endpoint, with GraphQL operation parsing, inline **GraphQL Schema Introspection**, and per-identity status visibility. |
| **WebSockets** | Persisted WebSocket frames from browser tabs AND Local Proxy MITM, plus a standalone RFC 6455 **WebSocket Client** (connect, send text/binary frames with session cookies, inspect history). |
| **JS Recon** | Passive analyzer over captured scripts, inline JS, and source maps extracting API paths, SPA routes, GraphQL operations, cloud storage URLs, masked potential secrets, and `.map` references. |

Every request shares unified actions: **Send to Repeater · Send to Intruder · Replay As… · Compare With… · Test in Auto-Authz · Add to Finding… · Add to Note… · Send to Decoder · Copy as cURL / Python / fetch / ffuf**.

---

## 5. Sitemap

Site → collapsing path tree → endpoint leaves, with per-site scope status and shared endpoint actions.

---

## 6. Testing Workspaces

### Repeater
- Persistent per-project tabs with Params / Headers / Cookies / Body / **Multipart Builder** (mixed text + file parts) / Auth / Raw editor, binary file upload attachment, and **in-pane Find (`⌘F`)**.
- Supports **import cURL** and **import OpenAPI 3.x / Swagger 2.0** JSON specs.
- Transport options: decoupled TCP/TLS target vs `Host` header, HTTP/2 over TLS, redirect following, TLS error bypass, **Raw wire HTTP/1.1 mode** (preserves un-normalized request-target paths, header casing/order, duplicate & hop-by-hop headers), **Before send** pre-request macro sequences, **On 401** session refresh sequences, and **Burst (`5×` / `10×` / `20×`)** synchronized parallel sends.

### Replay As & Auto-Authz
- **Replay As** — resends any request under selected identities (plus anonymous) to in-scope hosts and compares status, size, and body diff against the baseline.
- **Auto-Authz (`Testing → Authz`)** — background access-control testing matrix that replays in-scope requests under chosen test identities + anonymous, with customizable enforcement detectors and GraphQL operation + RPC action-aware deduplication (so distinct operations on `/graphql` or `/api.php?action=...` are each tested without duplicates).

### Intruder (Parameterized Runner)
- Multiple `§…§` insertion points with **Sniper**, **Pitchfork**, and **Cluster bomb** modes, up to **50,000** jobs, configurable **1–20 concurrent workers**, **Parallel Burst** synchronized waves (`Promise.all`), optional delay, and **Before each** pre-request macro sequences.
- Payload lists from text, built-in presets, number/char generators, or `.txt` files, with per-position transform chains and **Grep Match / Grep Extract** rules.
- Streaming results table with **response body-hash anomaly detection**, status/length/timing outlier flags, row checkboxes + **Compare** integration directly into **Comparer**, and persisted run history.

### Automate (Request Sequences & Login Macros)
- Multi-step chains with per-run cookie jar, redirect following, and response extraction (Header, `Set-Cookie`, JSON dot-path, Regex capture group, Status) feeding `{{vars}}` into later steps or exporting directly to Project Environment.
- Persisted sequences AND persisted execution history; any sequence can also be selected as a Repeater/Intruder **Before send** or **On 401** macro.

---

## 7. Page Workspace

- **Overview** — single-screen security summary for the active tab (identity, scope, auth tokens, endpoints, GraphQL, WebSockets, storage counts, scripts, observations, actions).
- **Bounty Leads & Observations** — passive security checks over captured traffic and bodies (cookies, security headers, CSP, CORS, information disclosure, JWT/OAuth checks, API/GraphQL/WS exposure).
- **Extended Storage** — view/edit Cookies, `localStorage`, `sessionStorage`, plus inspect **IndexedDB**, **Cache Storage**, and **Service Workers** with cross-storage search.
- **DOM & `postMessage` Monitor** — opt-in per-tab instrumentation logging `postMessage` listeners/events and common DOM sink writes with stack traces.

---

## 8. Findings, Notes & Reporting

| Object | Details |
|---|---|
| **Findings** | Structured records with Severity, **CVSS v3.1 calculator**, CWE, Asset, Status, Tags, Summary, Steps to Reproduce, Impact, Remediation, and frozen evidence snapshots + page screenshots. |
| **Single & Full Engagement Reports** | Live **credential/cookie/JWT/API-key/PII redaction preview**. Export a single finding as a Markdown + screenshot folder bundle, or **Export All…** to generate a severity-sorted full engagement report as a **standalone printable HTML** file or a **complete folder bundle (`report.md` + `report.html` + extracted screenshots)**. |
| **Notes** | Free-form investigation notes with typed clickable links to requests, attempts, endpoints, WebSocket frames, observations, findings, sites, and sessions. |

---

## 9. Utilities

| Tool | Details |
|---|---|
| **Decoder & JWT Workbench** | Chained Encoder / Decoder / Hash / HMAC / Gzip / Deflate pipeline, plus a full **JWT Workbench** supporting **HS256/384/512**, **RS256/384/512**, **ES256/384/512**, **PS256/384/512**, and unsigned `none` — with HMAC, PEM public key/cert, JWK, and JWKS (`kid`-matched) verification and re-signing. |
| **Decode Popover** | Highlight an encoded token anywhere in Tracebit's UI to decode inline (JWT / Base64 / URL / Hex), Copy, Search Traffic, or Open in Decoder. |
| **Comparer** | Side-by-side line diff and structural JSON diff across captured requests, Repeater attempts, and Intruder results. |
| **OAST Monitor** | Native **Interactsh v2** client (automatic RSA-2048 registration & AES-CFB interaction decryption) plus BYO JSON webhook polling, `{{oast}}` auto-substitution, and request correlation. |
| **Command Palette (`⌘K`)** | Fast search across commands, findings, notes, Repeater tabs, endpoints, captured URLs, and deep body/header matches (supports `/regex/flags`). |

---

## 10. Sites & Project Import / Export

- **Sites** — host inventory with per-site triage (`new` / `known` / `ignored`) independent of scope.
- **Project Export / Import** — portable `.tracebit.json` archives preserving all project entities while deliberately stripping captured auth headers, OAST auth headers, and mTLS passphrases.

---

## 11. Keyboard Shortcuts

| Key | Action |
|---|---|
| `⌘K` | Command palette |
| `⌘L` | Focus address bar (reveals hidden browser) |
| `⌘F` | Filter Traffic (or in-pane Find inside Inspector / Repeater Body & Raw editors) |
| `⌥⌘I` | Toggle Page DevTools (auto-reattaches capture on close) |
| `⌘B` | Show / hide embedded browser |
| `⌘\` / `⇧⌘\` | Browser-only / tool-only (focus mode) |
| `⌘I` | Toggle Intercept |
| `⇧⌘R` | Send selected request to Repeater |
| `⌘↵` | Send Repeater request |
| `⌘T` / `⌘W` | New tab / close tab |
| `⌘R` / `⌥⌘R` | Reload / hard reload |
| `⌘[` / `⌘]` | Back / forward |
| `⇧⌘N` | New project |

---

## 12. Deliberately Out of Scope

- Automated active vulnerability scanning / fuzz-and-exploit engines, cloud sync, or telemetry. See [FEATURES.md](FEATURES.md) for the full roadmap and boundaries.
