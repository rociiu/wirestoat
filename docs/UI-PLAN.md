# Tracebit — UI plan

How the features in [FEATURES.md](FEATURES.md) fit into the app without crowding it.

## Principle: three layers

| Layer | What lives there | Rule |
|---|---|---|
| **Chrome** — toolbar + status bar | State: page scope, active identity, capture status, project, and (later) a warning chip when rules or interception are active. | Shows *state*, never tools. Every chip is clickable and opens where that state is edited. |
| **Panel** — a few workspaces | The tools, grouped by the question they answer. Each workspace has at most one segmented control for its sub-views. | A new feature becomes a sub-view or an action, not a new top-level tab. Sub-views that have no data yet (GraphQL, WebSockets) stay hidden. |
| **On demand** — ⌘K palette, context menus, Settings | Global search, every command, rarely changed configuration (scope, identities, rules, import/export). | Anything set once per project goes to Settings, not a toolbar. |

```
┌ tabs ───────────────────────────────────────────────────────────┐
│ ← → ⟳  [ 🔒 address ............... IN SCOPE ]  ● Alice ▾  ▣  ⋯ │
├─────────────────────────────┬───────────────────────────────────┤
│                             │ Traffic  Replay  Page  Decoder  ⤢ ◧│ ← workspaces
│                             │ [Requests|Actions|Endpoints]  …    │ ← sub-views
│          web page           │  list                              │
│                             │  ─ inspector ─                     │
├─────────────────────────────┴───────────────────────────────────┤
│ ● Capturing 128 · Scope 2 rules · ● Alice · Project X    ⌘K     │ ← state only
└─────────────────────────────────────────────────────────────────┘
```

## Workspaces

| Workspace | Question it answers | Sub-views (✓ = exists) |
|---|---|---|
| **Traffic** | What did the app send? | Requests ✓ · Actions ✓ · Endpoints ✓ (API map + GraphQL grouping) · WebSockets ✓ (only once seen) |
| **Replay** | What happens if I change it? | Requests ✓ · Compare ✓ · *Replay As* is an action that opens an identity × result matrix |
| **Page** | What does this page know and expose? | Overview ✓ (security context) · Observations ✓ (passive checks) · Storage ✓ · DOM / postMessage (opt-in deep instrumentation) |
| **Notebook** | What have I found? | Findings ✓ — evidence, status, tags, notes, screenshots, Markdown export |
| **Decoder** | What is this value? | One tool; JWT, encodings, hashing are detectors inside it. Also opened by every "Send to Decoder". |

Notebook is always shown: it is the destination of the *Save to Notebook* verb, and its empty state explains how to fill it.

## Consistent verbs

The same context-menu verbs work on every object (request, attempt, endpoint, WS message, cookie):
**Send to Replay · Replay As… · Compare With… · Send to Decoder · Save to Notebook · Copy as…**

## Settings (one sheet)

Scope · Identities · Project — later Rules, Interception, Import/Export. Opened from the project menu,
the ⌘K palette, and by clicking the scope / identity / project chips.

Interception and rules are hidden behind "Advanced traffic control" in Settings. Once enabled they add
one toolbar switch and a red status chip; they never become the default workflow.

## Panel

* Docks **right** (default) or **bottom**; bottom dock lays Traffic out as list | inspector.
* **Maximize** (⇧⌘\\) gives the panel the whole window for Compare, Endpoints and the Replay As matrix.
* ⌘\\ shows / hides it. Clicking the active workspace tab also hides it.

## Keyboard

| Key | Action |
|---|---|
| ⌘K | Command palette: search captured traffic, jump to any view, run any command |
| ⌘F | Filter the Traffic list |
| ⌘\\ / ⇧⌘\\ | Toggle / maximize the panel |
| ⇧⌘R | Send selected request to Replay |
| ⌘↵ | Send Replay request |

## Naming

The UI says **Identity** (Alice, Bob, Anonymous) — what the storage layer calls a session. A tab's
identity is always visible in the toolbar and in the status bar.

## Build order

1. **Shell** — workspaces + sub-views, status bar, Settings sheet, ⌘K palette, dock/maximize. No new features. ✅
2. **Identities** — per-identity auth capture, *Replay As*, identity comparison matrix. ✅
3. **Understand** — Endpoints (API map + GraphQL), Browser Actions, WebSocket frames; Notebook / Findings. ✅
4. **Observe** — passive Observations, Page Overview, global search over bodies. ✅
5. **Opt-in depth** — DOM sources/sinks, postMessage, rules, interception.
