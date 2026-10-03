# Redesign plan: Project → Sites → Endpoints → Requests → Evidence

This plan is based on what already exists (see IMPLEMENTED.md and ARCHITECTURE.md). It lists what each phase reuses and what it adds.

## What exists and is kept

| Area | Existing implementation | Reuse |
|---|---|---|
| Browser | One `WebContentsView` per tab, owned by main; the renderer only reports a rectangle (`PageArea`) | Show/hide only toggles the view. It is never destroyed, so URL, history and cookies survive |
| Sessions | Electron partitions `persist:tracebit-<id>` (real isolation), called "identities" | These are the project's Browser Sessions. Rename in the UI later; no data change |
| Capture | CDP recorder → TrafficStore → SQLite | Unchanged |
| Scope | Per-project host include/exclude rules | Unchanged. Sites are derived separately |
| Repeater | `ReplayView` + replay tables + Replay As | Shown as "Repeater" |
| Intruder | `IntruderDialog`, single position, in-memory runs | Opened from the sidebar for now |
| Endpoints | `shared/endpoints.ts`, derived from traffic | Feeds Sitemap |
| Findings | Notebook with evidence | Shown as "Findings" |
| Compare / Decoder | Existing views | Comparer / Decoder |

## Phase 1: foundation (done in this change)
- Shell: a left sidebar with the project switcher (sites · requests per project, via the new `project.stats` IPC) and navigation groups Workspace / Testing / Utilities / Project.
- The browser is persistent infrastructure. It docks top/left/right next to any tool, and has a browser-only mode and a tool-only mode (⌘B, ⌘\, ⇧⌘\). The splitter is draggable and the layout is saved in `localStorage`.
- A top bar shows Capture state, the Scope filter, the Site filter (project-wide, applied in `useAllRequests`), the browser layout and ⌘K.
- Sites (`shared/sites.ts`) are derived from captured hosts. Each site has a scope state of in / partial / out. The Sites page lets you filter to a site, open its traffic or endpoints, and add it to scope.
- **No schema change.** Sites are derived, so existing projects work as they are.

## Next phases
2. **Workspace / Intercept (Intercept done).** Intercept is global state (⌘I). When it is on, every tab and every child frame or worker has CDP `Fetch` enabled at the request stage. The controller holds Document/XHR/Fetch requests (by default only in-scope ones) in a queue; everything else continues at once. The queue has a cap of 200. The queue drawer (top bar → "Intercepting N") supports edit, Forward, Drop and Forward All. Turning Intercept off forwards everything that is held. Edited requests are sent with `Fetch.continueRequest` overrides, and only changed fields are overridden (`shared/intercept.ts`). Remaining for this phase: a detached browser window and per-tool layout memory.
3. **Traffic**: Site/Session columns, resizable columns, status-class chips, and one shared `RequestActions` menu (`requestMenuItems` already is one, so extend it).
4. **Repeater (done).**
   - Project environment variables (`{{name}}`) are stored in `meta` under `env:<projectId>`, so there is no schema change.
   - They are resolved in the main process for Repeater, Replay As and Intruder. History records the resolved request. An undefined variable blocks the send.
   - `RequestFields` is the single request editor (Params / Headers / Cookies / Body / Auth / Raw), used by both Repeater and the Intercept queue.
   - Not done yet: a Render tab for HTML responses, which needs a CSP-safe sandboxed preview.
5. **Intruder**: a full page with Request / Positions / Payloads (numbers generator) / Options / Results, multiple positions, outlier signals (status, length, hash, timing), persisted runs (new `intruder_runs` table, additive).
6. **Investigation (Sitemap done).** Sitemap is now its own workspace: Site → collapsing path tree → endpoint leaves (`shared/sitemap.ts`), with scope state per site and the shared endpoint detail + request actions (Send to Repeater / Intruder, Replay As, Add to Finding). The flat Endpoints list stays under Traffic. Findings already link requests, attempts, endpoints, WS messages and screenshots as evidence. Standalone Notes are now built (see below). Sites now carry persisted triage: a host seen in traffic starts `new` (discovered) and the user marks it `known`, `known + in scope`, or `ignored` from the Sites page (inline prompts or the context menu). Triage is stored per project in `meta` under `sites:<id>` (additive, like env/rules; `SiteStatusMap`/`sanitizeSiteStatus` in `shared/sites.ts`, `get/setSiteStatus` on the db, `sites.get`/`sites.set` IPC, carried in `AppSnapshot.siteStatus`). Ignored sites are hidden unless shown. Findings (and Notes) can now link a browser **session/identity** — a new `session` evidence/note-link kind, added from Settings → Identities ("Add to Finding…" / "Add to Note…"), recording which identity a finding was found under and rendering in the Markdown export; opening the link jumps to the Identities settings.
7. **Utilities (done).** Contextual decode popover (`shared/decode.ts`, `DecodePopover`): selecting an encoded token anywhere in Tracebit's own UI offers JWT / Base64 / URL / Hex decoding inline, plus Copy, Search Traffic and Open in Decoder; only decodings that actually apply are shown. ⌘K search already spanned commands, findings, Repeater tabs, captured URLs and cached response bodies; it now also searches endpoints (jumping into the Sitemap). Comparer already accepts requests, attempts and Intruder results via "Compare With…". Selections in the native browser page still use the page's own right-click "Send to Decoder". A standalone Notes object (separate from Findings) remains future work.
8. **Advanced (Rules engine done).** `shared/rules.ts` is a match/modify engine: rules match on host glob, path substring and method, and modify request headers (set / remove). They are stored per project in `meta` (additive, like env) and applied in the main process to outgoing Repeater, Replay As and Intruder requests, after `{{var}}` resolution; each attempt records what was applied, and a status-bar chip shows when rules are active. Settings → Rules is the editor. Rules marked **Live** now also rewrite the browser's own outgoing traffic: when any enabled rule has `live`, Fetch interception stays enabled on every tab (even with Intercept off), and non-held requests are continued with the rules' header overrides applied on the wire (`liveRules`/`hasLiveRules` in `shared/rules.ts`; `fetchOn`/`syncFetch` in the controller). Manually forwarded queue items are left to the user and are not re-rewritten. The architecture leaves room for URL rewriting, response modification and request pausing as further action kinds. Automate and import/export remain future work.

### Standalone Notes (done)
A Note is a project-owned object (`notes` table, created by the always-run `CREATE TABLE IF NOT EXISTS` schema, so existing projects gain it automatically) with a title, free-form body and typed links. Links reuse the evidence object kinds (request, attempt, Replay As, endpoint, WebSocket message, observation) plus `finding` and `site`, each carrying a stored summary so the note stays readable if the target is gone. "Add to Note…" is on the request context menu and opens a picker (new note or existing); links open their target via a shared navigator. Notes have their own sidebar item, workspace (list + editor + linked-objects panel) and ⌘K search. Notes are distinct from Findings: Findings are the vulnerability record, Notes are free investigation notes that can even link a Finding.

All migrations stay additive (`CREATE TABLE IF NOT EXISTS` / `ALTER TABLE ADD COLUMN` in `TracebitDb.migrate`, plus project-scoped `meta` keys for env and rules).
