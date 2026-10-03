# Tracebit — What's Implemented

A snapshot of everything the app does today, organized by where each feature lives in the UI, so it
can be checked by hand. For internals see [ARCHITECTURE.md](ARCHITECTURE.md); for the redesign
history and deferred items see [REDESIGN-PLAN.md](REDESIGN-PLAN.md); for the long-range roadmap see
[FEATURES.md](FEATURES.md).

The product model is **Project → Sites → Endpoints → Requests → Evidence**. A project contains many
sites; a site is not the same as scope (a site can be in, partly in, or out of scope); requests are
universal objects with the same actions everywhere; the browser is persistent infrastructure, not a
page you navigate to; Intercept is global state, not a destination. Tracebit never auto-claims a
vulnerability — it describes *differences*, and you decide.

---

## 1. Layout

```
┌ Sidebar ─┬ Top bar: ● Capturing N · Intercept · Scope ▾ · Site ▾ ········ ⌘K · ◧ docks · ⤢ detach · Browser ┐
│ Workspace│                                                                                                   │
│  Browser ├────────────────────────────────┬──────────────────────────────────────────────────────────────┤
│  Traffic │                                │  tab strip · address bar                                        │
│  Sitemap │          web page              │  ── the selected workspace (tool) ──                            │
│  Findings│       (native browser)         │                                                                 │
│  Notes   │                                │                                                                 │
│  Page    ├────────────────────────────────┴──────────────────────────────────────────────────────────────┤
│ Testing  │ Status bar: project · scope · rules-active chip · …                                              │
│  Repeater└───────────────────────────────────────────────────────────────────────────────────────────────┘
│  Intruder      The browser and the tool share the workspace. The browser docks top / left / right,
│  Automate      resizes by dragging the splitter, can be hidden (⌘B) or shown on its own, and can be
│ Utilities      popped out into its own OS window — without ever losing page state.
│  Decoder
│  Comparer
│ Project
│  Sites
│  Sessions
│  Settings
└──────────
```

- **Sidebar** — the project switcher (each project shows its site and request counts) and navigation,
  grouped into **Workspace**, **Testing**, **Utilities**, **Project**. Collapsible.
- **Top bar** — state only: a live **Capturing N** count, the **Intercept** toggle, the **Scope**
  filter, the **Site** filter (both applied project-wide), **⌘K** search, the browser **dock**
  controls (top / left / right), a **detach** toggle, and the **Browser** show/hide toggle.
- **Status bar** — project and scope summary, plus a **rules-active** chip when match/replace rules
  are modifying requests.

---

## 2. Projects, sessions, scope, environment, rules

| Feature | Details |
|---|---|
| **Projects** | Each project owns its traffic history, Repeater requests, sessions, scope, findings, notes, environment, rules, site triage and Intruder runs — stored locally in SQLite. The sidebar switches and creates projects. |
| **Sessions (identities)** | Isolated browser sessions (separate cookie jars / storage) with a name and colour; every tab belongs to one. Tracebit remembers the auth headers each session's pages last sent (e.g. `Authorization`), per host, for Replay As. Managed in Settings → Identities. |
| **Scope** | Include / exclude host rules (`example.com`, `*.example.com`, `host:port`). They drive the address-bar badge, the Scope filter, and gate Replay As / Intruder (which only hit in-scope hosts). Scope never blocks live browsing. |
| **Environment variables** | `{{name}}` placeholders, stored per project. Substituted in Repeater, Replay As, Intruder and Automate when a request is sent; an undefined variable blocks the send. Settings → Environment. |
| **Rules (match / modify)** | Match on host glob / path substring / method, then set or remove request headers. Applied to outgoing Repeater, Replay As and Intruder requests after `{{var}}` resolution; a status-bar chip shows when active. A rule marked **Live** also rewrites the browser's own traffic (via Fetch interception). Settings → Rules. |

---

## 3. Browser (persistent infrastructure)

- A real tabbed browser (one sandboxed native view per tab). Tabs are coloured by their session.
- **Address bar** with a live in/out-of-scope badge; back / forward / reload / stop; favicons.
- **Show / hide** (⌘B) and **browser-only** (⌘\\) without losing any tab, history, cookie or page
  state; dock **top / left / right** with a draggable splitter.
- **Detach** — pop the browser into its own OS window and re-dock it, with zero state loss. Closing
  that window, switching project, or closing the app all re-dock automatically.
- Page right-click menu: Copy, **Send to Decoder**, open link in new tab, copy link, back/forward/reload.
- **Intercept** (⌘I) — global state, not a page. When on, every tab (and child frame / worker) pauses
  Document / XHR / Fetch requests (in-scope only by default) in a queue, capped at 200. The queue
  drawer (top bar → "Intercepting N") supports **edit, Forward, Drop, Forward All**; turning Intercept
  off forwards everything held. Edited requests are sent with only their changed fields overridden.

---

## 4. Traffic workspace

| Sub-view | What it shows |
|---|---|
| **Requests** | Full HTTP history captured over CDP: method, status, host, path, type, size, time, session. Quick filters plus a filter language: `method:` `status:` `host:` `path:` `mime:` `type:` `scope:` `identity:` `header:`, and response-body search. The inspector shows headers, params, cookies, a pretty-printed body and JWT decoding. |
| **Actions** | Traffic grouped by what you did (click, submit, keypress, page load). An isolated-world tracker (invisible to page scripts) attributes each request to the action that caused it; background traffic is kept separate. |
| **Endpoints** | The API inferred from traffic, grouped host → resource → endpoint. Infers path templates (`/api/orders/:id`), GraphQL operations (query / mutation / subscription), query params, a status mix, and per-session status when more than one session hit an endpoint. |
| **WebSockets** | Connections and their frames (sent / received, pretty-printed JSON), kept in memory with a cap. |

Every request, everywhere it is listed, has the same actions: **Send to Repeater · Send to Intruder ·
Replay As… · Compare With… · Add to Finding… · Add to Note… · Send to Decoder · Copy as…**

---

## 5. Sitemap

Site → collapsing path tree → endpoint leaves, with a per-site scope state. Selecting an endpoint
shows its requests and the shared endpoint actions (Send to Repeater / Intruder, Replay As, Add to
Finding / Note).

---

## 6. Testing workspaces

### Repeater
Editable request (Params / Headers / Cookies / Body / Auth / Raw — the one shared request editor) in
persistent per-project tabs. Send and keep a history of attempts; selecting an attempt restores its
request and response. `{{variables}}` and rules apply on send.

### Replay As
Resends a request as each session, using that session's cookies and last-seen auth headers, one at a
time, to in-scope hosts only. A matrix compares status, size and a body diff against the original with
a per-session verdict (e.g. *same data as owner → possible IDOR*). Described as a difference, never a
confirmed finding.

### Intruder
- **Multiple insertion points** (`§…§`), marked by selection (auto-suggested on a path id or query
  value), with three attack modes: **Sniper** (one shared list, one position at a time), **Pitchfork**
  (one list per position, in lockstep) and **Cluster bomb** (every combination). A live request-count
  preview; 5,000-request cap; optional delay; in-scope hosts only.
- Payloads typed, pasted, or from built-in presets (numbers, id probes, booleans, SQLi, XSS, paths).
- Results stream into a table (status, length, time); rows whose status / length stands out, or that
  are slow, are highlighted. Any row opens its response or becomes a Repeater tab.
- **Persisted runs**: each completed or stopped run is saved per project (most recent 50). A History
  panel reloads a past run's results *and* its configuration back into the editor to re-run.

### Automate (request sequences / login macros)
An ordered chain of requests run with one click, passing values forward. Each step can **extract** a
value from its response — response **header**, **JSON** dot-path (`data.token`), **regex** capture
group, or **status** — into a named variable that later steps use via `{{name}}` (on top of the
project environment). The run resolves variables + rules per step, scope-checks each request, and
aborts on the first real failure (an out-of-scope step is skipped, not fatal). The editor reuses the
shared request editor, shows per-step extraction rows with live "= value / not found" feedback, an
accumulated **variables** panel, and a per-step response view. Sequences persist per project and are
included in project export/import. (Run *history* is not persisted yet — only the sequence itself.)

---

## 7. Page workspace

| Sub-view | What it shows |
|---|---|
| **Overview** | One screen per page: cards for session, scope, authentication (JWT / session cookie), API calls and endpoints, GraphQL, WebSockets, storage counts, scripts (first- vs third-party), observations and actions. Each card links to its detail view. |
| **Observations** | Passive checks over captured traffic (never send requests), each marked *notice* or *info*: cookies (Secure / HttpOnly / SameSite / Domain), security headers & permissive CSP, CORS (`null`, wildcard, credentialed cross-site), disclosure (version banners, source maps, stack traces, debug headers), authentication (JWT `alg:none`, missing / long expiry, Basic auth, OAuth without `state`, tokens in URLs), and exposed API / GraphQL / WebSocket endpoints. |
| **Storage** | View and edit cookies, localStorage and sessionStorage for the current tab's session. |

---

## 8. Findings & Notes

| Object | Details |
|---|---|
| **Findings** | The vulnerability record: title, status (Investigating / Confirmed / False Positive / Informational / Resolved), tags, notes. **Evidence** is saved from requests, Replay attempts, Replay As comparisons, endpoints, WebSocket messages, observations, **sessions**, and page screenshots — each with a readable summary that opens the original while it is still in the session. "Copy as Markdown" exports a finding. |
| **Notes** | A separate, free-form investigation object. A note has a title, body and typed **links** to the same objects a finding can reference, plus links to other **findings** and **sites**. "Add to Note…" is on every object's menu and opens a picker (new or existing note); links open their target. |

---

## 9. Utilities

| Tool | Details |
|---|---|
| **Decoder** | Paste a value to decode: JWT (header, payload, readable timestamps, signature bytes), Base64 / Base64URL, and URL encoding. |
| **Decode popover** | Select an encoded token anywhere in Tracebit's own UI to decode it inline (JWT / Base64 / URL / Hex), with Copy, Search Traffic and Open in Decoder — only the decodings that actually apply are shown. |
| **Comparer** | Side-by-side and structural (JSON-aware) diff of any two requests, attempts or Intruder results, via "Compare With…". |
| **Command palette (⌘K)** | Search and jump across commands, findings, Repeater tabs, captured URLs, cached response bodies and endpoints; plus layout and project commands. |

---

## 10. Sites (Project)

Every host seen in the project's traffic, with request / endpoint counts, last-seen time and scope
state. **Triage** separate from scope: a new host is *discovered* until you mark it **known**,
**known + in scope**, or **ignored** (hidden behind a toggle). A banner surfaces newly discovered
sites. Triage persists per project.

---

## 11. Project import / export

Export a whole project to a portable JSON file — sessions, scope, captured request metadata, Repeater
requests + attempts, findings, notes, environment, rules, site triage, Intruder runs and sequences.
Captured auth headers are deliberately **excluded**. Import always creates a **new** project with
every id regenerated and all cross-references rewritten, so the same file can be imported repeatedly
without collisions. Settings → Project.

---

## 12. Keyboard

| Key | Action |
|---|---|
| ⌘K | Command palette |
| ⌘L | Focus the address bar (reveals a hidden browser first) |
| ⌘F | Filter the Traffic list |
| ⌘B | Show / hide the browser |
| ⌘\\ / ⇧⌘\\ | Browser-only / tool-only (focus) |
| ⌘I | Toggle Intercept |
| ⇧⌘R | Send selected request to Repeater |
| ⌘↵ | Send the Repeater request |
| ⌘T / ⌘W | New tab / close tab |
| ⌘R / ⌥⌘R | Reload / hard reload |
| ⌘[ / ⌘] | Back / forward |
| ⇧⌘N | New project |

---

## 13. Not built yet

- DOM sources/sinks and `postMessage` tracing (opt-in deep instrumentation).
- Rules beyond header set/remove: URL rewriting, response modification, request pausing as rule actions.
- Sequencer / token randomness analysis; scheduled / repeat runs; Intruder number/payload generators;
  response-body (hash) diffing in Intruder; persisted Automate run history.

See the "Not planned" section of [FEATURES.md](FEATURES.md) for what is deliberately out of scope.
