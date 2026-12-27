# Tracebit — UI plan

How the features fit into the app without crowding it. For the current, checkable feature list see
[IMPLEMENTED.md](IMPLEMENTED.md).

## Principle: three layers

| Layer | What lives there | Rule |
|---|---|---|
| **Chrome** — top bar + status bar | State: capture count, Intercept, page/project scope, site filter, browser layout. A chip appears when rules are active. | Shows *state*, never tools. Chips are clickable and open where that state is edited. |
| **Workspace** — sidebar + one tool | The browser and one tool share the workspace; the sidebar picks the tool. Each tool may have one segmented control for its sub-views. | A new feature becomes a sub-view or a shared action, not noise. Sub-views with no data yet (GraphQL, WebSockets) stay hidden. |
| **On demand** — ⌘K palette, context menus, Settings | Global search, every command, per-project configuration (scope, identities, environment, rules, import/export). | Anything set once per project goes to Settings, not a toolbar. |

```
┌ sidebar ─┬ ● Capturing 128 · Intercept · Scope ▾ · Site ▾ ····· ⌘K · ◧ docks · ⤢ · Browser ┐
│ Workspace│                                                                                   │
│  Browser ├──────────────────────────┬────────────────────────────────────────────────────────┤
│  Traffic │                          │ tab strip · address bar                                 │
│  Sitemap │        web page          │ [Requests|Actions|Endpoints|WebSockets]   ← sub-views    │
│  Findings│                          │  list                                                   │
│  Notes   │                          │  ─ inspector ─                                          │
│  Page    ├──────────────────────────┴────────────────────────────────────────────────────────┤
│ Testing  │ project · scope · rules-active chip                                                 │
│  …       └─────────────────────────────────────────────────────────────────────────────────────┘
```

## Sidebar groups

| Group | Items |
|---|---|
| **Workspace** | Browser · Traffic (Requests / Actions / Endpoints / WebSockets / JS Recon) · Sitemap · Findings · Notes · Page (Overview / Observations / Storage / DOM & `postMessage`) |
| **Testing** | Repeater · Intruder · Automate · Authz |
| **Utilities** | Decoder · Comparer · OAST |
| **Project** | Sites · Sessions · Settings |

## The browser is infrastructure

The browser is not a workspace you leave — it is persistent and docks top / left / right of the tool,
hides (⌘B) or shows on its own (⌘\\), resizes by dragging, and detaches into its own OS window — all
without losing tab, history, cookie or page state. Intercept is global state toggled from the top bar
(⌘I), not a page.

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
| ⌘F | Filter the Traffic list |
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
6. **Bug-bounty & daily-driver suite** — Live Auto-Authz, Decoder pipeline + JWT HS256 workbench, WS persistence & client, JS Recon, GraphQL introspection & editor, opt-in DOM/`postMessage` monitor, extended Storage, BYO OAST, local HTTP/HTTPS proxy, structured redacted reports, disk-backed body cache, Traffic annotations & filters, Dark/Light theme. ✅
