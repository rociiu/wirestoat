# Wirestoat — UI plan

How the features fit into the app without crowding it. For the current, checkable feature list see
[IMPLEMENTED.md](IMPLEMENTED.md).

## Principle: three layers

| Layer | What lives there | Rule |
|---|---|---|
| **Chrome** — top bar + status bar | State: capture count (click to re-attach if degraded), Intercept, Auto-Authz, Local Proxy, OAST, Rules, page/project scope, site filter, browser layout. | Shows *state*, never tools. Chips are clickable and open where that state is edited. |
| **Workspace** — sidebar + one tool | The browser and one tool share the workspace; the sidebar picks the tool. Each tool may have one segmented control for its sub-views. | A new feature becomes a sub-view or a shared action, not noise. Sub-views with no data yet (GraphQL, WebSockets) stay hidden. |
| **On demand** — ⌘K palette, context menus, Settings | Global search, every command, per-project configuration (scope, identities, environment, rules, import/export). | Anything set once per project goes to Settings, not a toolbar. |

```
┌ sidebar ──────┬ ● Capturing 128 · Intercept · Scope ▾ · Site ▾ ··· Search ⌘K · [◧◨◩ ↗ Browser] ┐
│ [Project ▾]   │                                                                                 │
│ Overview      ├──────────────────────────────────────────────┬──────────────────────────────────┤
│  Dashboard    │                                              │ [BROWSER] tab · +   [📄][⤢][↗][×]│
│ Proxy         │   Active Security Tool                       │ ← → ↻  https://target.app   [ID] │
│  Intercept    │   (Dashboard / Intercept / HTTP History /    │                                  │
│  HTTP History │    Match & Replace / Repeater / Intruder /   │   Embedded Chromium Browser      │
│  Match & Repl │    Authz / Sitemap / Findings / …)           │   (on-demand feature: hidden by  │
│ Target · Test │                                              │    default, dockable or pop-out) │
│ Tools · Org   ├──────────────────────────────────────────────┴──────────────────────────────────┤
│ Browser       │ project · identity · scope · rules · proxy          Browser: 1 tab · Docked     │
└───────────────┴─────────────────────────────────────────────────────────────────────────────────┘
```

## Sidebar groups

| Group | Items |
|---|---|
| **Overview** | Dashboard (Engagement command center, live engines, attack surface & activity) |
| **Proxy** | Intercept (live request/response queue workspace) · HTTP History (Requests / Actions / Endpoints / WebSockets / JS Recon) · Match & Replace (live & tool rewrite rules) |
| **Target** | Sitemap · Sites |
| **Testing** | Repeater · Intruder · Authz · Automate |
| **Tools** | Comparer · Decoder · OAST |
| **Organize** | Findings · Notes |
| **Browser** | Browser (full embedded browser view) · Page Inspector (Overview / Observations / Storage / DOM & `postMessage`) |
| **Footer** | Identities · Settings |

## The browser is an integrated feature, not the whole app

Wirestoat launches workbench-first into the **Dashboard** with full-canvas security tools. The
embedded Chromium browser is an on-demand feature within the suite: summon it docked beside any tool
(`⌘B`, right/left/top), expand it full-canvas (`⌘\\`), or pop it out into its own OS window — all
without losing tab, history, cookie, or page state. **Intercept** and **Match & Replace** are
first-class workspaces under **Proxy**, so you can keep the embedded browser live right beside
Intercept while pausing and tampering requests in flight.

## Consistent verbs

The same actions work on every object (request, attempt, endpoint, WS message, site, session):
**Send to Repeater · Send to Intruder · Replay As… · Compare With… · Add to Finding… · Add to Note… ·
Send to Decoder · Copy as…**

## Settings (one sheet)

Scope · Identities · Environment · Rules · Network · OAST · Appearance · Project (rename, export/import, delete). Opened from the
sidebar, the ⌘K palette, and by clicking state chips.

## Keyboard

| Key | Action |
|---|---|
| ⌘K | Command palette |
| ⌘L | Focus the address bar |
| ⌘F | Filter Traffic / in-pane Find inside Inspector & Repeater editors |
| ⌥⌘I | Toggle Page DevTools (auto-reattaches capture on close) |
| ⌘B | Show / hide the browser |
| ⌘\\ / ⇧⌘\\ | Browser-only / tool-only (focus) |
| ⌘I | Toggle Intercept |
| ⇧⌘R | Send selected request to Repeater |
| ⌘↵ | Send the Repeater request |

## Naming

The UI says **Identity / Session** (Alice, Bob, Anonymous) — what the storage layer calls a session.
**Repeater** is the UI name for the replay engine. A tab's session is always visible in the toolbar.

## Build order (all shipped)

1. **Shell** — sidebar + workspaces, top/status bars, Settings, ⌘K palette, dockable/detachable browser. ✅
2. **Identities** — per-session auth capture, Replay As, comparison matrix. ✅
3. **Understand** — Endpoints, Actions, WebSockets, Sitemap, Findings, Notes. ✅
4. **Observe** — Observations, Page Overview, global search. ✅
5. **Depth & automation** — Intercept (request/response), Environment, Match & Replace Rules (live traffic), site
   triage, multi-position Intruder with persisted runs, Automate sequences with cookie jar & `On 401` macros, import/export. ✅
6. **Bug-bounty & daily-driver suite** — Live Auto-Authz (with GraphQL/RPC dedup), identity rename/clear/manual credential seeding, Decoder pipeline + multi-alg JWT workbench (`HS`/`RS`/`ES`/`PS`/`none`, PEM/JWKS), WS persistence & client, JS Recon, GraphQL introspection & editor, opt-in DOM/`postMessage` monitor, extended Storage, native Interactsh v2 + BYO OAST, unified Local HTTP/HTTPS/WS Proxy (Intercept/Rules/upstream chaining/identity tagging), granular Intercept breakpoint filters, Intruder concurrency/Parallel Burst/body-hash anomalies/Comparer integration, Raw-wire HTTP/1.1 + Multipart builder + Hex + sandboxed HTML Render, browser DevTools auto-reattach/downloads/HTTP auth/subresource cert trust/custom UA/mTLS, HAR 1.2 import & export, full-project Markdown/HTML redacted reports, 20k traffic restore, disk-backed body cache, Traffic annotations & deep body search, Dark/Light theme. ✅
