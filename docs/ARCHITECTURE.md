# Tracebit architecture

Tracebit is an Electron app whose central idea is that the browser **is** the proxy: it knows both
the browser context (tab, session, DOM interaction, storage) and the network context (request,
response, initiator, timing) and joins them.

```
┌─────────────────────────── main process (Node) ───────────────────────────┐
│                                                                           │
│  Controller ── Workspace ── TracebitDb (node:sqlite)                      │
│      │             projects · sessions · scope                            │
│      │                                                                    │
│      ├── TabManager ── WebContentsView per tab  (sandboxed, no preload)   │
│      │        │              ▲                                            │
│      │        │ attach        │ CDP (webContents.debugger)                │
│      │        ▼              │                                            │
│      ├── TabCapture ── NetworkRecorder ── TrafficStore ──batched──┐       │
│      │      body cache · DOM storage · InteractionTracker          │       │
│      │                                                            ▼       │
│      └── HttpEngine (Replay)                              webContents.send│
│                                                                    │      │
└────────────────────────────── IPC allow-list ──────────────────────┼──────┘
                                       ▲                             │
┌───────────── UI window (React, preload bridge only) ───────────────▼──────┐
│ toolbar · tab strip · page-area placeholder · Network/Replay/Compare/…    │
└───────────────────────────────────────────────────────────────────────────┘
```

## Process and window model

* **UI window** — a `BrowserWindow` loading the React app with `contextIsolation`, `sandbox` and a
  preload that exposes `window.tracebit`, generated from the allow-lists in `src/shared/ipc.ts`.
* **Tab pages** — one `WebContentsView` per browser tab, added as a child view of the UI window and
  positioned over the `.page-area` element. The renderer only *reports that element's rectangle*
  (`layout.setPageBounds`); it never touches page content. Only the active tab's view is attached.
  Overlays (menus, dialogs) hide the native view while open, because native views sit above HTML.
* A blank tab hides its view so Tracebit's start screen shows through.
* **Detached browser** — `TabManager.setDetached` re-parents the active view into its own
  `BrowserWindow`; `layout()` is window-aware (it targets the detached window, sized to its content, or
  the main window). The view is detached from the old window before any teardown, so page state
  survives the move and the re-dock. Closing the detached window, switching project (`closeAll`) or
  closing the app re-docks automatically.

## Security boundaries

| Boundary | Enforcement |
|---|---|
| Page → Tracebit APIs | Tab WebContents: `nodeIntegration:false`, `contextIsolation:true`, `sandbox:true`, `webSecurity:true`, **no preload**. There is nothing to call. |
| Page → privileged IPC | Pages have no `ipcRenderer`. Additionally `ipcMain` handlers verify `event.sender === uiWindow.webContents && senderFrame === mainFrame`, and dispatch only names in `INVOKE_METHODS` / `SEND_METHODS`. |
| Page permissions | Per-session handlers deny everything except `fullscreen` and `clipboard-sanitized-write`. |
| Page → UI navigation | UI `will-navigate` is prevented; UI `window.open` is denied. Pages' `window.open` becomes a new Tracebit tab. |
| Untrusted content in the UI | Bodies/headers render as escaped text (highlight.js escapes; plain fallback escaped). Images use `data:` URLs. Favicons are fetched by the main process inside the tab's session and handed over as `data:` URLs. Production CSP: `default-src 'none'; script-src 'self'; img-src 'self' data:`; no `connect-src`. |
| Instrumentation visibility | The interaction tracker runs in a CDP **isolated world**: page scripts cannot see, call or tamper with it. Its payloads are still treated as data (length-checked, sanitized). |
| Session isolation | Each Tracebit session is an Electron partition (`persist:tracebit-<id>`, or an in-memory partition when ephemeral): separate cookies, storage, cache. Deleting a session wipes its data. |

The Replay HTTP client runs in the main process and uses only what the user types: it has no cookie
jar, follows no redirects and adds no headers except `Content-Length`. The one exception is
**Replay As**, which the user invokes explicitly and which only runs against in-scope hosts (see below).

## Data flow: capture

1. `TabManager` boots the WebContents on `about:blank` (CDP commands hang until a renderer exists),
   then `TabCapture.start()` attaches the debugger, enables `Network` (64 MB buffer), auto-attaches
   child targets (OOPIF iframes, workers) and installs the interaction tracker. Navigation waits for
   this, so the first request of a page is never missed.
2. `TabCapture` forwards `Network.*` events to a **`NetworkRecorder`** — pure logic, no Electron
   imports, unit-tested with synthetic event streams. It creates one `NetworkRequest` per logical
   request with a stable internal id (a redirect closes the old record and starts a linked new one),
   merges `*ExtraInfo` events (real wire headers, `Cookie`, `Set-Cookie`) regardless of arrival order,
   flattens initiator stacks (including async parents) and computes phase timings.
3. Updates go to the **`TrafficStore`**, which coalesces them: one UI batch per 100 ms and one SQLite
   transaction per second (metadata only). The renderer receives arrays of changed requests and keeps
   them in a mutable `Map` (+ a version counter), renders through `@tanstack/react-virtual`, and
   filters with a pure function. A 4,000-request burst produced ~0 ms event-loop lag in the UI.
4. Bodies are **lazy**: nothing is sent to the UI until a request is selected. Text responses ≤ 768 KB
   are additionally cached in main (64 MB LRU) when they finish, so they survive Chromium evicting
   them; anything above 1 MB shows *Response too large — click to load*.

## Initiator and DOM correlation

`NetworkRequest.initiator` holds the CDP data (`type`, script URL, line/column, flattened stack with
async boundaries). `initiator.dom` is optional and filled by the `InteractionTracker`: an isolated-world
script records the target of the last `click`/`submit`/`change`/`keydown` (stable CSS selector, tag,
short text) and any script-initiated request issued within 1.5 s is attributed to it.
`buildInitiatorChain()` turns this into the chain shown in the UI; every step is optional, so the
chain only shows what is actually known. Richer correlation (e.g. event listener attribution via
`DOMDebugger`) only needs to populate `DomContext`.

## Data model (`src/shared/types.ts`)

`Project` 1—* `BrowserSession`, `ScopeRule`, `ReplayRequest`, `Finding`, `Note`, `IntruderRun`,
`Sequence`; `ReplayRequest` 1—* `ReplayAttempt`; `BrowserTab` belongs to a session; `NetworkRequest`
(id, tabId, sessionId, request, `RequestInitiator`, optional `NetworkResponse`, `inScope`) is stored
per project. A `Sequence` holds ordered `SequenceStep`s, each with a request and `Extraction`s.
Everything is plain JSON.

SQLite tables: `projects`, `sessions`, `scope_rules`, `requests`, `replay_requests`,
`replay_attempts`, `findings`, `notes`, `identity_auth`, `intruder_runs`, `sequences`, and `meta`
(foreign keys with cascade). Schema-free per-project settings live in `meta` under keys `env:<id>`
(environment variables), `rules:<id>` (match/modify rules) and `sites:<id>` (site triage). Schema is
additive: `CREATE TABLE IF NOT EXISTS` runs every boot, plus `ALTER TABLE ADD COLUMN` in `migrate()`.
Limits: 20,000 requests/project (oldest pruned), 50 Intruder runs/project. Available request bodies
are preserved in full. Replay previews are capped at 256 KB; full responses are stored separately
up to the 20 MB replay limit (Intruder retains a 1 MB limit). Saved finding evidence freezes the
available source data and labels missing or truncated bodies. `node:sqlite` writes are synchronous;
large saved responses and evidence can increase database size and write latency.

## Scope

Rules are host patterns (`example.com`, `*.example.com` — also matches the apex, `host:port`), include
or exclude. In scope = matches an enabled include and no enabled exclude. Scope is applied at capture
time to set `NetworkRequest.inScope`, re-applied to all requests when rules change, and drives the
badge, the "only in-scope" filter and a warning in Replay. It does not block traffic.

## Replay

`Controller.sendReplay` persists the editor state, calls an **`HttpEngine`**, and stores the attempt
(request snapshot + response + timing) with a per-replay number. Selecting an attempt restores its
request into the editor and shows its response. `HttpEngine` is the seam for a future Go engine
(HTTP/2, exact-bytes writers): implement `send(request, options)` and pass it to `Controller`.

## Replay As

An identity's credentials come from two places, combined at send time in `Controller.replayAs`:

* its **cookie jar** — `session.fromPartition(...).cookies.get({ url })`, so domain/path/secure rules apply;
* the **auth headers its own pages sent** — `AuthTracker` watches captured traffic and keeps, per identity
  and host, the last `Authorization`, API-key, CSRF… header seen (`isAuthHeader` in `shared/identity.ts`).
  Tokens in JS memory or `localStorage` never reach the jar, so this is the only way to reuse them.
  Records are persisted in `identity_auth` (deleted with the identity) and never cross sites.

`applyCredentials` strips every cookie/auth header from the request and adds the identity's. Targets are
sent **sequentially**, each stored as a normal attempt carrying `identity` (name, colour, run id, credential
*names*). `identityMatrix` compares every attempt of a run with the first by status and body only (headers
such as `Date` always differ). Replay As refuses to run without a scope or against an out-of-scope host.

## Actions, Endpoints, WebSockets, Notebook

* **Actions** (`shared/browserActions.ts`) are derived, not stored: the interaction tracker stamps each
  click / submit / key press with a process-wide `interactionId`, and requests carrying it in
  `initiator.dom` belong to that action. Top-level document loads start a page-load action; other requests
  join the tab's latest action if it began ≤ 3 s earlier, otherwise they are *background*.
* **Endpoints** (`shared/endpoints.ts`) are derived too: API-like requests are folded by method + path
  template (numeric, UUID, hex and token segments become `:id`) or by GraphQL operation, with per-identity
  status sets.
* **WebSocket frames** come from CDP `Network.webSocketFrameSent/Received` via the recorder into
  `WsFrameStore` (memory only, capped) and reach the UI in batches on their own channel.
* **Findings** live in the `findings` table; evidence is stored with a human summary so it stays readable
  after the request or attempt it points to is gone. Evidence kinds: request, Replay attempt, Replay As
  run, endpoint, WebSocket message, observation, screenshot and **session**. Screenshots are JPEGs from
  `capturePage`.
* **Notes** (`notes` table) are a separate free-form object with typed **links** reusing the evidence
  object kinds plus `finding` and `site`; each link carries a stored summary. "Add to Note…" is on every
  object menu. `shared/notebook.ts` holds the label maps and Markdown export.

## Observations

`shared/observations.ts` runs passive checks over captured requests (headers, Set-Cookie, Authorization,
query strings) and, for stack traces, over response bodies still cached in the main process — which is
why `traffic.observations` is computed there. Results fold by check + host and are sorted in-scope first,
then *notice* before *info*. Nothing is ever sent to the target.

## Compare

`shared/diff.ts`: `compareResponses` returns status/size/duration deltas, a header diff
(case-insensitive) and either a structural JSON diff (paths like `nested.x[1]`; added/removed/changed)
or an LCS line diff; the UI renders line diffs side by side.

## Intercept, environment, rules

* **Intercept** (`shared/intercept.ts`) is global state on the controller, applied to every tab via CDP
  `Fetch` at the request stage. `shouldPause` decides what is held (Document/XHR/Fetch, in-scope by
  default, queue capped at `MAX_QUEUE`); the rest continues at once. Held requests are forwarded with
  `continueOverrides` (only changed fields). Fetch is enabled whenever Intercept is on **or** a Live
  rule exists (`fetchOn`/`syncFetch`).
* **Environment** (`shared/env.ts`): `{{name}}` resolution (`substitute`, `resolveRequest` which throws
  on an undefined variable). **Rules** (`shared/rules.ts`): `ruleMatches` + `applyRules` (set/remove
  header); `liveRules`/`hasLiveRules` select rules that also rewrite live browser traffic in `onPaused`.
  Both are stored per project in `meta` (no schema change) and applied after `{{var}}` resolution to
  Repeater, Replay As, Intruder and Automate requests.

## Sites

`shared/sites.ts` derives `Site[]` from captured hosts with a scope state (in/partial/out/none) and a
**triage** state (`new`/`known`/`ignored`) read from a per-project `meta` map (`SiteStatusMap`,
`sanitizeSiteStatus`). `shared/sitemap.ts` builds the per-site collapsing path tree.

## Intruder

`shared/intruder.ts` is pure: `markedSpans`/`addMark`/`applyPayloads` handle multiple `§…§` positions,
and `planJobs` expands an attack into jobs — **sniper** (vary one position at a time), **pitchfork**
(zip per-position lists) or **cluster bomb** (cartesian product), capped at `MAX_PAYLOADS`;
`summarizeResults` flags status/length/timing outliers. The controller runs jobs sequentially through
`HttpEngine`, applying env + rules per job, and persists each finished run to `intruder_runs`
(config + results, pruned per project). `summarizeResults` and the plan helpers are unit-tested.

## Automate (sequences)

`shared/sequence.ts` is pure: `extractValue` pulls a value from a response (header / JSON dot-path /
regex group / status), `applyExtractions` collects a step's captures, `unresolvedVars` warns about
`{{vars}}` used before they are produced, `sanitizeSteps` validates stored steps. The controller's
`execSequence` runs steps in order, carrying a variable map (seeded from the project environment and
grown by each step's extractions), resolving env + rules and scope-checking per step, aborting on the
first real failure, and streaming per-step results on `CH.sequence`. Sequences persist in `sequences`.

## Import / export

`shared/transfer.ts` is pure: `sanitizeExport` validates a file into a `ProjectExport`; `remapExport`
regenerates every id and rewrites all cross-references (session↔request, replay↔attempt, evidence /
note-link targets, Intruder-run↔replay, sequence/step ids) so a document can be imported repeatedly
without colliding. `db.exportProject`/`importProject` do the faithful round-trip in one transaction;
captured auth headers (`identity_auth`) are deliberately not exported. Native file dialogs live in the
controller (`exportProject`/`importProject`).

## Testing

Vitest, Node environment: filters, scope, JWT, diff, HTTP/curl/raw parsing, pretty-printing,
initiator chains, the CDP `NetworkRecorder` (redirects, concurrency, extra-info ordering, pruning), the
`TrafficStore` batching, the LRU cache, the SQLite repository (projects, scope, request upserts/pruning,
Replay numbering/caps/cascades, findings, Intruder runs, sequences), `Workspace`, the HTTP client
against a local server, and the newer pure modules: `sites`, `intercept`, `env`, `rules`, `sitemap`,
`decode`, `intruder` (markers, multi-position planning, outliers), `sequence` (extraction, unresolved
vars), and `transfer` (export sanitize / id remap / DB round-trip). The Electron shell itself — tab
rendering, the detached window, live intercept/rules on browser traffic — is verified manually (see
README's demo target); `TabCapture`/`ElectronCdp` are thin and sit behind the `CdpTransport` interface.

## Extension seams

* `CdpTransport` — swap or fake the debugger.
* `HttpEngine` — replace Replay's client.
* `NetworkRecorder` — pure event→record logic; add events (SSE, WebSocket frames) here.
* `DomContext` — richer browser↔network correlation.
* `INVOKE_METHODS` — the only way to add UI→main capabilities.
