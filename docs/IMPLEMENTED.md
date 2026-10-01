# Tracebit — What's Implemented

A snapshot of what the app does today, organized by where each feature lives in the UI.
For the roadmap see [FEATURES.md](FEATURES.md); for the layout rules see [UI-PLAN.md](UI-PLAN.md); for internals see [ARCHITECTURE.md](ARCHITECTURE.md).

---

## 1. Information architecture

Tracebit has three layers. Each layer has one job, which keeps the screen uncluttered.

| Layer | Job | Where |
|---|---|---|
| **Chrome** | Shows state only (never tools) | Tab strip, address bar, identity chip, status bar |
| **Panel** | The workspaces you work in | Dockable side/bottom panel, one workspace at a time, each with sub-views |
| **On-demand** | Everything else, only when asked for | ⌘K command palette, context menus, Settings sheet, dialogs |

```
Tracebit
├── Chrome (always visible)
│   ├── Tabs ─ each tab is colored by its identity
│   ├── Address bar ─ scope badge (in/out of scope)
│   └── Status bar ─ project · identity · scope · capture count · panel toggle
│
├── Panel (workspaces)
│   ├── Traffic ─────── Requests · Actions · Endpoints · WebSockets
│   ├── Replay ──────── Requests · Compare
│   ├── Page ────────── Overview · Observations · Cookies · Local · Session
│   ├── Notebook ────── Findings → evidence
│   └── Decoder
│
└── On-demand
    ├── ⌘K Palette ──── jump to any view · run any command
    ├── Context menus ─ on requests, endpoints, attempts, messages
    │                   (Send to Replay · Replay As… · Save to Notebook…)
    ├── Settings ────── Scope · Identities · Project
    └── Dialogs ─────── New project · New identity · Replay As · Save evidence
```

### How data flows between areas

```
 browse ──▶ Traffic (captured) ──▶ Replay / Replay As ──▶ Notebook (evidence)
               │                        ▲                      ▲
               ├─▶ Endpoints / Actions ─┘                      │
               └─▶ Page ▸ Observations ────────────────────────┘
```

Everything you capture can go one step further: send it to Replay, run it as another identity, or save it as evidence. You do this from a context menu, a detail-bar button or ⌘K.

---

## 2. Projects, identities, scope

| Feature | Details |
|---|---|
| **Projects** | Each project has its own traffic history, replay tabs, identities, scope and findings, stored locally in SQLite. |
| **Identities** | Isolated browser sessions (separate cookie jars) with a name and a color. Every tab belongs to one identity. Tracebit remembers the auth headers each identity's pages last sent (e.g. `Authorization`), per site. |
| **Scope** | Include/exclude host rules. They drive the address-bar badge and the `scope:` filter, and they gate Replay As, which only sends requests to in-scope hosts. |

Settings (⌘, or ⌘K → "Edit scope…" / "Manage identities…" / "Project settings…") has three sections: **Scope**, **Identities** and **Project**.

---

## 3. Traffic workspace

| Sub-view | What it shows |
|---|---|
| **Requests** | Full HTTP history captured over CDP: method, status, host, path, type, size, time and identity. Quick filters: All / Fetch-XHR / Document / JS / CSS / Image / WS. The filter language supports `method:` `status:` `host:` `path:` `mime:` `type:` `scope:` `identity:` `header:`. It can also search response bodies. The inspector shows headers, params, cookies, a pretty-printed body and JWT decoding. |
| **Actions** | Traffic grouped by what you did (click, submit, keypress, page load). An isolated-world tracker, invisible to page scripts, attributes each request to the action that caused it. Background traffic is kept separate. |
| **Endpoints** | The API inferred from traffic, grouped host → resource → endpoint. It infers path templates (`/api/orders/:id`), GraphQL operations (query / mutation / subscription), query params, a status mix, and per-identity status when more than one identity called the endpoint. |
| **WebSockets** | Connections and their frames (sent/received, with pretty-printed JSON). Frames are kept in memory only, with a cap. |

---

## 4. Replay workspace

| Feature | Details |
|---|---|
| **Replay** | Editable raw request in tabs. Send it and keep a history of attempts. Replay tabs persist per project. |
| **Replay As** | Resends a request as each identity, using that identity's cookies and last-seen auth headers. Requests go out one at a time to in-scope hosts only. A matrix compares status, size and a body diff against the original, with a verdict per identity (e.g. *same data as owner → possible IDOR*). |
| **Intruder** | Mark one spot in the request (auto-suggested on a path id or query value), give a list of payloads — typed, pasted, or from a built-in preset — and send one request per payload. Sequential, in-scope hosts only, with an optional delay and a 5,000-payload cap. Results stream into a table (status, length, time); rows whose status or length stands out are highlighted so the odd one out is easy to spot. Any row opens its response, or becomes a Replay tab. Runs are in-memory only. |
| **Compare** | Side-by-side and structured (JSON-aware) diff of any two requests or attempts. |

---

## 5. Page workspace

| Sub-view | What it shows |
|---|---|
| **Overview** | One screen per page with cards for identity, scope, authentication (JWT / session cookie), API calls and endpoints, GraphQL, WebSockets, storage counts, scripts (first- vs third-party), observations and actions. Each card links to its detailed view. |
| **Observations** | Passive checks on captured traffic (they never send requests). Each result is marked *notice* or *info*: |
| | • **Cookies**: missing Secure or HttpOnly, SameSite=None or unset, broad Domain |
| | • **Headers**: missing security headers, permissive CSP |
| | • **CORS**: `null` origin, wildcard, cross-site origin allowed with credentials |
| | • **Disclosure**: version banners, source maps, stack traces, debug headers |
| | • **Authentication**: JWT `alg:none`, JWTs without expiry or with long expiry, Basic auth, OAuth without `state`, tokens in URLs |
| | • **API**: exposed API docs, GraphQL endpoints, WebSocket endpoints |
| **Cookies / Local / Session** | View and edit storage for the current tab's identity. |

---

## 6. Notebook

| Feature | Details |
|---|---|
| **Findings** | Title, status (Investigating / Confirmed / False Positive / Informational / Resolved), tags and notes. |
| **Evidence** | Saved from requests, Replay attempts, Replay As comparisons, endpoints, WebSocket messages and page screenshots. Each item stores a readable summary and, while it's still in the session, opens the original. |
| **Export** | "Copy as Markdown" for the whole finding. |

---

## 7. Decoder

Paste a value to decode it: a JWT (header, payload, readable timestamps, signature bytes), Base64 / Base64URL, or URL encoding. Encoding and hashing are not built yet.

---

## 8. Not built yet (step 5, opt-in)

- DOM sources/sinks and `postMessage` tracing, behind a per-tab "deep instrumentation" mode
- Match/replace rules and request interception, behind "Advanced traffic control", with a red status chip whenever it is active

See the "Not planned" section of [FEATURES.md](FEATURES.md) for what is deliberately out of scope.
