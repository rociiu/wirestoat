import { randomUUID } from 'node:crypto'
import { BaseWindow, dialog, session as electronSession, type BrowserWindow, type Session } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import type {
  AppSnapshot,
  BodyMatch,
  BodyResult,
  BrowserSession,
  CookieInfo,
  DomStorageSnapshot,
  EvidenceInput,
  NetworkRequest,
  IdentityAuthPreview,
  IntruderConfig,
  IntruderResult,
  ReplayAttempt,
  ReplayRequest,
  ReplayRequestSnapshot,
  ScopeRule
} from '@shared/types'
import { CH, type ShortcutName } from '@shared/ipc'
import { hasScope, isInScope } from '@shared/scope'
import type { SiteStatus, SiteStatusMap } from '@shared/sites'
import { applyCredentials, pickSeenHeaders, type Credentials } from '@shared/identity'
import { observe, type Observation } from '@shared/observations'
import { replayFromCaptured, replayName } from '@shared/replay'
import { parseRawRequest } from '@shared/http'
import { continueOverrides, headersFromCdp, shouldPause, type InterceptedRequest, type InterceptState } from '@shared/intercept'
import { resolveRequest, substitute, type EnvVar } from '@shared/env'
import { applyRules, hasLiveRules, liveRules, type Rule } from '@shared/rules'
import type { Note, NoteLinkInput } from '@shared/types'
import { applyPayloads, countPositions, jobCount, jobLabel, markedSpans, planJobs, MARKER, MAX_DELAY_MS, MAX_PAYLOADS } from '@shared/intruder'
import { applyExtractions } from '@shared/sequence'
import { buildEndpoints } from '@shared/endpoints'
import type { Sequence, SequenceStepResult, SequenceRunProgress } from '@shared/types'
import { partitionFor } from './browser/security'
import { TabManager, type ManagedTab } from './browser/tabManager'
import { ElectronCdp } from './capture/cdp'
import { TabCapture } from './capture/tabCapture'
import { AuthTracker } from './capture/authTracker'
import { WsFrameStore } from './capture/wsStore'
import { TrafficStore } from './capture/trafficStore'
import { TracebitDb } from './db/database'
import { NodeHttpEngine, type HttpEngine } from './replay/engine'
import { ByteLru } from './util/lru'
import { Workspace } from './workspace'

/** How many persisted requests are restored into memory when a project opens. */
const RESTORE_LIMIT = 5000

/** Colour of the synthetic "No credentials" identity in Replay As. */
const NO_CREDENTIALS_COLOR = '#8b94a5'

/**
 * Owns the long-lived pieces (workspace, tabs, capture, replay) and is the
 * single place the IPC layer talks to. Everything the renderer can do goes
 * through here.
 */
export class Controller {
  readonly workspace: Workspace
  readonly tabs: TabManager
  readonly traffic: TrafficStore
  readonly auth: AuthTracker
  readonly ws: WsFrameStore
  private captures = new Map<string, TabCapture>()
  private bodies = new ByteLru<BodyResult>(64 * 1024 * 1024)
  /** The one in-flight Intruder run, if any. Only one runs at a time. */
  private intruderRun: { id: string; cancel: boolean; abort: AbortController } | null = null
  private sequenceRun: { id: string; cancel: boolean; abort: AbortController } | null = null
  private replaySends = new Set<AbortController>()
  /** Intercept is global testing state: it applies to every tab, including ones opened later. */
  private intercept = { enabled: false, onlyInScope: true }
  private paused = new Map<string, { item: InterceptedRequest; cdpId: string; cdpSession: string | undefined }>()
  private forwarding = new Set<string>()

  constructor(
    readonly db: TracebitDb,
    private ui: BrowserWindow,
    private engine: HttpEngine = new NodeHttpEngine()
  ) {
    this.workspace = new Workspace(db)
    this.traffic = new TrafficStore({
      send: (batch) => this.send(CH.traffic, batch),
      persist: (batch) => this.db.saveRequests(this.workspace.project.id, batch)
    })
    this.traffic.reset(restored(db.listRequests(this.workspace.project.id, RESTORE_LIMIT)))
    this.ws = new WsFrameStore({ send: (batch) => this.send(CH.ws, batch) })
    this.auth = new AuthTracker((sessionId, host, changed, at) => this.db.saveSeenAuth(sessionId, host, changed, at))
    this.auth.reset(db.listSeenAuth(this.workspace.project.id))
    this.tabs = new TabManager(ui as unknown as BaseWindow, {
      getSession: (id) => this.workspace.session(id),
      attached: (tab) => this.onTabAttached(tab),
      detached: (tab) => this.onTabDetached(tab),
      changed: (state) => this.send(CH.tabs, state),
      sendToDecoder: (text) => this.send(CH.decoder, text)
    })
  }

  // ---- messaging to the (trusted) UI --------------------------------------

  send(channel: string, payload: unknown): void {
    if (!this.ui.isDestroyed() && !this.ui.webContents.isDestroyed()) this.ui.webContents.send(channel, payload)
  }

  shortcut(name: ShortcutName): void {
    // Menu accelerators fire while the page may have focus: hand focus back to the UI first.
    if (name === 'focusAddress' || name === 'focusSearch' || name === 'sendReplay' || name === 'palette' || name === 'newProject') this.ui.webContents.focus()
    this.send(CH.shortcut, name)
  }

  /**
   * Show / hide the native page view (hidden while a UI overlay covers it).
   * Hiding a focused page would leave keyboard focus nowhere, so the overlay
   * that caused it could not be typed into or dismissed with Esc.
   */
  setPageVisible(visible: boolean): void {
    this.tabs.setVisible(visible)
    if (!visible && !this.ui.webContents.isFocused()) this.ui.webContents.focus()
  }

  // ---- tab instrumentation -------------------------------------------------

  private inScope = (url: string): boolean => isInScope(this.workspace.scope, url)

  private async onTabAttached(tab: ManagedTab): Promise<void> {
    this.tabs.setCaptureError(tab.id, null)
    const capture = new TabCapture(new ElectronCdp(tab.view.webContents), {
      tabId: tab.id,
      sessionId: tab.sessionId,
      newId: randomUUID,
      isInScope: this.inScope,
      onUpdate: (req) => {
        this.traffic.upsert(req)
        this.auth.observe(req)
      },
      onWsFrame: (frame) => this.ws.add(frame),
      onError: (error) => this.tabs.setCaptureError(tab.id, error),
      onPaused: (params, cdpSession) => this.onPaused(tab, capture, params, cdpSession),
      bodies: this.bodies
    })
    this.captures.set(tab.id, capture)
    try {
      await capture.start()
      if (this.fetchOn()) await capture.setIntercept(true)
    } catch (error) {
      this.tabs.setCaptureError(tab.id, `Capture: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private onTabDetached(tab: ManagedTab): void {
    this.captures.get(tab.id)?.stop()
    this.captures.delete(tab.id)
    // Its paused requests died with it.
    let changed = false
    for (const [id, p] of this.paused) if (p.item.tabId === tab.id) changed = this.paused.delete(id) || changed
    if (changed) this.broadcastIntercept()
  }

  // ---- environment -------------------------------------------------------------

  env(): EnvVar[] {
    return this.db.getEnv(this.workspace.project.id)
  }

  rules(): Rule[] {
    return this.db.getRules(this.workspace.project.id)
  }

  // ---- site triage -------------------------------------------------------------

  /** Mark a site known/ignored (or `new` to clear). `inScope` also adds a scope include. */
  setSiteStatus(host: string, status: SiteStatus, inScope: boolean): { statuses: SiteStatusMap; scope: ScopeRule[] } {
    const map = this.db.getSiteStatus(this.workspace.project.id)
    if (status === 'new') delete map[host]
    else map[host] = { status, at: Date.now() }
    const statuses = this.db.setSiteStatus(this.workspace.project.id, map)
    let scope = this.workspace.scope
    if (inScope && !isInScope(scope, `https://${host}/`)) scope = this.addScope(host, 'include')
    return { statuses, scope }
  }

  // ---- intercept -------------------------------------------------------------

  interceptState(): InterceptState {
    return { ...this.intercept, queue: [...this.paused.values()].map((p) => p.item) }
  }

  /** Fetch must be enabled on every tab when Intercept is on, or when a rule targets live traffic. */
  private fetchOn(): boolean {
    return this.intercept.enabled || hasLiveRules(this.rules())
  }

  /** Bring every tab's Fetch state in line with {@link fetchOn} (after a rules or Intercept change). */
  private async syncFetch(): Promise<void> {
    const on = this.fetchOn()
    await Promise.all([...this.captures.values()].map((c) => c.setIntercept(on)))
  }

  private broadcastIntercept(): void {
    this.send(CH.intercept, this.interceptState())
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private onPaused(tab: ManagedTab, capture: TabCapture, params: any, cdpSession: string | undefined): void {
    const req = params.request ?? {}
    const url: string = req.url ?? ''
    const hold =
      this.intercept.enabled &&
      shouldPause({
        resourceType: params.resourceType ?? 'Other',
        url,
        inScope: this.inScope(url),
        scoped: hasScope(this.workspace.scope),
        onlyInScope: this.intercept.onlyInScope,
        queued: this.paused.size
      })
    const original: ReplayRequestSnapshot = { method: req.method ?? 'GET', url, headers: headersFromCdp(req.headers), body: req.postData ?? '' }
    if (!hold) {
      // Live traffic still flows through here whenever Fetch is on; apply any live rules on the wire.
      const live = liveRules(this.rules())
      const overrides = live.length ? continueOverrides(original, applyRules(original, live).request) : null
      void capture.continuePaused(params.requestId, cdpSession, overrides).catch((error) => {
        if (this.captures.get(tab.id) !== capture) return
        this.tabs.setCaptureError(tab.id, `Could not continue request: ${String(error)}`)
        const item: InterceptedRequest = { id: randomUUID(), tabId: tab.id, sessionId: tab.sessionId, resourceType: params.resourceType ?? 'Other', request: original, pausedAt: Date.now() }
        this.paused.set(item.id, { item, cdpId: params.requestId, cdpSession })
        this.broadcastIntercept()
      })
      return
    }
    const item: InterceptedRequest = {
      id: randomUUID(),
      tabId: tab.id,
      sessionId: tab.sessionId,
      resourceType: params.resourceType ?? 'Other',
      request: original,
      pausedAt: Date.now()
    }
    this.paused.set(item.id, { item, cdpId: params.requestId, cdpSession })
    this.broadcastIntercept()
  }

  async setIntercept(patch: { enabled?: boolean; onlyInScope?: boolean }): Promise<InterceptState> {
    if (typeof patch.onlyInScope === 'boolean') this.intercept.onlyInScope = patch.onlyInScope
    if (typeof patch.enabled === 'boolean' && patch.enabled !== this.intercept.enabled) {
      const previous = this.intercept.enabled
      this.intercept.enabled = patch.enabled
      // Turning Intercept off must never strand requests: release everything first.
      try {
        if (!patch.enabled) await this.forwardAll()
        await this.syncFetch()
      } catch (error) {
        this.intercept.enabled = previous
        await this.syncFetch().catch(() => {})
        this.broadcastIntercept()
        throw error
      }
    }
    this.broadcastIntercept()
    return this.interceptState()
  }

  async forwardIntercepted(id: string, edited?: ReplayRequestSnapshot): Promise<void> {
    const p = this.paused.get(id)
    if (!p) return
    if (this.forwarding.has(id)) throw new Error('This request is already being forwarded')
    const prepared = applyRules(edited ? checkSnapshot(edited) : p.item.request, liveRules(this.rules())).request
    const overrides = continueOverrides(p.item.request, prepared)
    const capture = this.captures.get(p.item.tabId)
    if (!capture) throw new Error('The tab for this request is no longer available')
    this.forwarding.add(id)
    try {
      await capture.continuePaused(p.cdpId, p.cdpSession, overrides)
      this.paused.delete(id)
    } finally {
      this.forwarding.delete(id)
      this.broadcastIntercept()
    }
  }

  async dropIntercepted(id: string): Promise<void> {
    const p = this.paused.get(id)
    if (!p) return
    if (this.forwarding.has(id)) throw new Error('This request is already being forwarded')
    const capture = this.captures.get(p.item.tabId)
    if (!capture) throw new Error('The tab for this request is no longer available')
    await capture.failPaused(p.cdpId, p.cdpSession)
    this.paused.delete(id)
    this.broadcastIntercept()
  }

  async forwardAll(): Promise<void> {
    const results = await Promise.allSettled([...this.paused.keys()].map((id) => this.forwardIntercepted(id)))
    this.broadcastIntercept()
    const failures = results.filter((r) => r.status === 'rejected')
    if (failures.length) throw new Error(`${failures.length} request(s) could not be forwarded and remain in the queue`)
  }

  // ---- state ---------------------------------------------------------------

  snapshot(): AppSnapshot {
    return {
      projects: this.workspace.listProjects(),
      project: this.workspace.project,
      sessions: this.workspace.sessions,
      scope: this.workspace.scope,
      tabs: this.tabs.list(),
      activeTabId: this.tabs.activeTabId,
      requests: this.traffic.all(),
      replays: this.db.listReplays(this.workspace.project.id),
      findings: this.db.listFindings(this.workspace.project.id),
      notes: this.db.listNotes(this.workspace.project.id),
      siteStatus: this.db.getSiteStatus(this.workspace.project.id)
    }
  }

  /** Ensure at least one tab exists (first launch / after switching project). */
  ensureTab(): void {
    if (!this.tabs.list().length) this.tabs.create({ sessionId: this.workspace.defaultSession().id })
  }

  newTab(sessionId?: string, url?: string): string {
    const active = this.tabs.active()
    return this.tabs.create({ sessionId: sessionId ?? active?.sessionId ?? this.workspace.defaultSession().id, url })
  }

  closeActiveTab(): void {
    const id = this.tabs.activeTabId
    if (id) this.tabs.close(id)
    this.ensureTab()
  }

  createSession(name: string, ephemeral: boolean): BrowserSession {
    return this.workspace.addSession(name, ephemeral)
  }

  /** Close a session's tabs, drop it, and erase its cookies / storage / cache. */
  async removeSession(id: string): Promise<BrowserSession[]> {
    const session = this.workspace.session(id)
    if (!session || this.workspace.sessions.length <= 1) return this.workspace.sessions
    for (const t of this.tabs.list().filter((t) => t.sessionId === id)) this.tabs.close(t.id)
    this.workspace.removeSession(id)
    this.auth.forget(id)
    this.ensureTab()
    const ses = electronSession.fromPartition(partitionFor(session))
    await Promise.allSettled([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()])
    return this.workspace.sessions
  }

  /** Write the current project to a JSON file the user chooses. Returns the path, or null if cancelled. */
  async exportProject(): Promise<{ path: string } | null> {
    const doc = this.db.exportProject(this.workspace.project.id)
    const safe = this.workspace.project.name.replace(/[^\w.-]+/g, '-').slice(0, 60) || 'project'
    const res = await dialog.showSaveDialog(this.ui, {
      title: 'Export project',
      defaultPath: `${safe}.tracebit.json`,
      filters: [{ name: 'Tracebit project', extensions: ['json'] }]
    })
    if (res.canceled || !res.filePath) return null
    await writeFile(res.filePath, JSON.stringify(doc, null, 2), 'utf8')
    return { path: res.filePath }
  }

  /** Import a project from a JSON file the user chooses, then open it. Returns the snapshot, or null if cancelled. */
  async importProject(): Promise<AppSnapshot | null> {
    const res = await dialog.showOpenDialog(this.ui, {
      title: 'Import project',
      properties: ['openFile'],
      filters: [{ name: 'Tracebit project', extensions: ['json'] }]
    })
    if (res.canceled || !res.filePaths[0]) return null
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(res.filePaths[0], 'utf8'))
    } catch {
      throw new Error('Could not read that file as JSON.')
    }
    const project = this.db.importProject(raw)
    return this.switchProject(() => this.workspace.open(project.id))
  }

  switchProject(action: () => void): AppSnapshot {
    if (this.intruderRun) this.cancelIntruder(this.intruderRun)
    if (this.sequenceRun) this.stopSequence(this.sequenceRun.id)
    for (const send of this.replaySends) send.abort()
    this.traffic.flushNow()
    this.tabs.closeAll()
    this.bodies.clear()
    this.ws.clear()
    action()
    this.traffic.reset(restored(this.db.listRequests(this.workspace.project.id, RESTORE_LIMIT)))
    this.auth.reset(this.db.listSeenAuth(this.workspace.project.id))
    this.ensureTab()
    return this.snapshot()
  }

  // ---- scope ---------------------------------------------------------------

  addScope(pattern: string, kind: 'include' | 'exclude'): ScopeRule[] {
    this.workspace.addScope(pattern, kind)
    this.onScopeChanged()
    return this.workspace.scope
  }

  updateScope(rule: ScopeRule): ScopeRule[] {
    this.workspace.updateScope(rule)
    this.onScopeChanged()
    return this.workspace.scope
  }

  removeScope(id: string): ScopeRule[] {
    this.workspace.removeScope(id)
    this.onScopeChanged()
    return this.workspace.scope
  }

  private onScopeChanged(): void {
    this.traffic.rescope(this.inScope)
  }

  // ---- traffic -------------------------------------------------------------

  async getBody(id: string): Promise<BodyResult | { error: string }> {
    const cached = this.bodies.get(id)
    if (cached) return cached
    const req = this.traffic.get(id)
    if (!req) return { error: 'Request not found' }
    const capture = this.captures.get(req.tabId)
    if (!capture) return { error: 'The tab that made this request is closed, so its body is no longer available.' }
    try {
      return await capture.getBody(id)
    } catch (e) {
      return { error: bodyError(e) }
    }
  }

  async getPostData(id: string): Promise<string | null> {
    const req = this.traffic.get(id)
    if (!req) return null
    if (req.postData !== undefined) return req.postData
    try {
      return (await this.captures.get(req.tabId)?.getPostData(id)) ?? null
    } catch {
      return null
    }
  }

  clearTraffic(tabId?: string): void {
    for (const [id, capture] of this.captures) if (!tabId || id === tabId) capture.clear()
    this.traffic.clear(tabId)
    this.bodies.clear()
    this.ws.clear((id) => !!this.traffic.get(id))
    this.db.clearRequests(this.workspace.project.id, tabId)
  }

  // ---- observations & body search ---------------------------------------------

  private cachedText(id: string): string | undefined {
    const b = this.bodies.get(id)
    return b && !b.base64Encoded ? b.body : undefined
  }

  observations(): Observation[] {
    return observe(this.traffic.all(), (id) => this.cachedText(id))
  }

  /** Response bodies still cached in memory that contain `query` (case-insensitive). */
  searchBodies(query: string, limit = 20): BodyMatch[] {
    const q = query.trim().toLowerCase()
    if (q.length < 3) return []
    const out: BodyMatch[] = []
    for (const [id, b] of this.bodies.entries()) {
      if (b.base64Encoded || !this.traffic.get(id)) continue
      const i = b.body.toLowerCase().indexOf(q)
      if (i === -1) continue
      const start = Math.max(0, i - 40)
      out.push({ requestId: id, snippet: `${start ? '…' : ''}${b.body.slice(start, i + q.length + 60).replace(/\s+/g, ' ')}` })
      if (out.length >= limit) break
    }
    return out
  }

  // ---- notebook ----------------------------------------------------------------

  /** JPEG of the tab's visible page, for screenshot evidence. */
  async screenshot(tabId: string): Promise<{ dataUrl: string; url: string } | null> {
    const tab = this.tabs.get(tabId)
    if (!tab || tab.view.webContents.isDestroyed() || !/^https?:/.test(tab.state.url)) return null
    let img = await tab.view.webContents.capturePage()
    if (img.isEmpty()) return null
    if (img.getSize().width > 1280) img = img.resize({ width: 1280 })
    return { dataUrl: `data:image/jpeg;base64,${img.toJPEG(72).toString('base64')}`, url: tab.state.url }
  }

  private checkNoteLink(l: unknown): NoteLinkInput {
    const link = l as NoteLinkInput
    const kinds = ['request', 'attempt', 'identityRun', 'endpoint', 'wsFrame', 'observation', 'finding', 'site', 'session']
    if (!link || typeof link !== 'object' || !kinds.includes(link.kind) || typeof link.summary !== 'string') throw new Error('Invalid note link')
    return { ...link, summary: link.summary.slice(0, 500) }
  }

  private checkEvidence(e: unknown): EvidenceInput {
    const ev = e as EvidenceInput
    const kinds = ['request', 'attempt', 'identityRun', 'endpoint', 'wsFrame', 'screenshot', 'observation', 'session']
    if (!ev || typeof ev !== 'object' || !kinds.includes(ev.kind) || typeof ev.summary !== 'string') throw new Error('Invalid evidence')
    if (ev.kind === 'screenshot' && (!/^data:image\/(jpeg|png);base64,/.test(ev.dataUrl) || ev.dataUrl.length > 4 * 1024 * 1024))
      throw new Error('Invalid screenshot')
    return { ...ev, snapshot: undefined, summary: ev.summary.slice(0, 500) }
  }

  private async preserveEvidence(input: unknown): Promise<EvidenceInput> {
    const ev = this.checkEvidence(input)
    if (ev.kind === 'screenshot') return ev
    const snapshot: NonNullable<EvidenceInput['snapshot']> = { savedAt: Date.now(), unavailable: [] }
    if (ev.kind === 'request' || ev.kind === 'wsFrame') {
      const request = this.traffic.get(ev.requestId)
      if (!request) throw new Error('The request is no longer available to save as evidence')
      snapshot.request = structuredClone(request)
      if (ev.kind === 'wsFrame') {
        const frame = this.ws.get(ev.requestId).find((f) => f.seq === ev.seq)
        if (!frame) throw new Error('The WebSocket frame is no longer available to save')
        snapshot.frame = structuredClone(frame)
        if (frame.truncated) snapshot.unavailable.push('WebSocket message was truncated before saving')
      } else {
        if (request.hasPostData) {
          const body = await this.getPostData(request.id)
          if (body === null || request.postDataTruncated) snapshot.unavailable.push('Complete request body unavailable')
          else snapshot.requestBody = body
        }
        if (request.response) {
          const body = await this.getBody(request.id)
          if ('error' in body) snapshot.unavailable.push(body.error)
          else {
            snapshot.responseBody = structuredClone(body)
            if (body.truncated) snapshot.unavailable.push('Response body exceeds the capture limit; saved content is partial')
          }
        } else snapshot.unavailable.push('No captured response')
      }
    } else if (ev.kind === 'attempt' || ev.kind === 'identityRun') {
      if (!this.db.listReplays(this.workspace.project.id).some((r) => r.id === ev.replayId)) throw new Error('Replay does not belong to this project')
      snapshot.attempts = this.db.listAttempts(ev.replayId).filter((a) => ev.kind === 'attempt' ? a.id === ev.attemptId : a.identity?.runId === ev.runId)
      snapshot.attempts = snapshot.attempts.map((a) => ({ ...a, response: this.db.fullAttemptResponse(a.id) ?? a.response }))
      if (!snapshot.attempts.length) throw new Error('The attempt is no longer available to save')
      if (snapshot.attempts.some((a) => !a.response || a.response.truncated)) snapshot.unavailable.push('Some responses are missing or partial; full-body hashes are retained when available')
    } else if (ev.kind === 'endpoint') {
      const endpoint = buildEndpoints(this.traffic.all()).find((e) => e.key === ev.endpointKey)
      if (!endpoint) throw new Error('Endpoint no longer available')
      snapshot.details = JSON.stringify(endpoint, null, 2)
    } else if (ev.kind === 'observation') {
      const observation = this.observations().find((o) => o.key === ev.observationKey)
      if (!observation) throw new Error('Observation no longer available')
      snapshot.details = JSON.stringify(observation, null, 2)
    } else if (ev.kind === 'session') {
      const session = this.workspace.session(ev.sessionId)
      if (!session) throw new Error('Session no longer available')
      snapshot.details = JSON.stringify(session, null, 2)
    }
    return { ...ev, snapshot }
  }

  async createFinding(title: string, evidence: unknown[] = []): Promise<import('@shared/types').Finding> {
    const projectId = this.workspace.project.id
    const saved = await Promise.all(evidence.map((e) => this.preserveEvidence(e)))
    if (this.workspace.project.id !== projectId) throw new Error('Project changed while evidence was being saved')
    return this.db.createFinding(projectId, title, saved)
  }

  async addFindingEvidence(id: string, input: unknown): Promise<import('@shared/types').Finding | undefined> {
    const projectId = this.workspace.project.id
    if (!this.db.listFindings(projectId).some((f) => f.id === id)) throw new Error('Finding does not belong to this project')
    const evidence = await this.preserveEvidence(input)
    if (this.workspace.project.id !== projectId) throw new Error('Project changed while evidence was being saved')
    return this.db.addEvidence(id, evidence)
  }

  // ---- replay ----------------------------------------------------------------

  async createReplay(opts: { fromRequestId?: string; request?: ReplayRequestSnapshot; name?: string }): Promise<ReplayRequest> {
    const projectId = this.workspace.project.id
    let request = opts.request
    let source: NetworkRequest | undefined
    if (!request && opts.fromRequestId) {
      source = this.traffic.get(opts.fromRequestId)
      if (!source) throw new Error('Request not found')
      if (source.postDataTruncated) throw new Error('This saved request body is incomplete. Capture the request again before replaying.')
      const body = await this.getPostData(source.id)
      if (source.hasPostData && body === null) throw new Error('Request body unavailable. Capture the request again before replaying.')
      request = replayFromCaptured(source, body ?? undefined)
    }
    request ??= { method: 'GET', url: 'https://', headers: [], body: '' }
    const name = opts.name ?? replayName({ request })
    if (this.workspace.project.id !== projectId) throw new Error('Project changed while request was being prepared')
    return this.db.createReplay(projectId, name, request, source?.id)
  }

  async sendReplay(id: string, request: ReplayRequestSnapshot): Promise<ReplayAttempt> {
    const projectId = this.workspace.project.id
    if (!this.db.listReplays(projectId).some((r) => r.id === id)) throw new Error('Replay does not belong to this project')
    this.db.updateReplay(id, { request })
    // The tab keeps `{{vars}}`; the attempt records what actually went out (after vars and rules).
    const resolved = applyRules(resolveRequest(request, this.env()), this.rules()).request
    const sentAt = Date.now()
    const abort = new AbortController()
    this.replaySends.add(abort)
    try {
      const result = await this.engine.send(resolved, { signal: abort.signal, maxBodyBytes: 20 * 1024 * 1024 })
      if (abort.signal.aborted || this.workspace.project.id !== projectId) throw new Error('Replay cancelled by project change')
      return this.db.addAttempt(id, { request: resolved, response: result.response, error: result.error, sentAt, durationMs: result.durationMs })
    } finally { this.replaySends.delete(abort) }
  }

  // ---- replay as ---------------------------------------------------------------

  /** An identity's credentials for `url`: its cookie jar plus the auth headers its pages last sent to that host. */
  private async credentialsFor(session: BrowserSession, url: URL): Promise<Credentials & { seenAt?: number }> {
    const jar = await electronSession.fromPartition(partitionFor(session)).cookies.get({ url: url.href })
    const seen = pickSeenHeaders(this.auth.records(session.id), url.origin)
    return { cookies: jar.map((c): [string, string] => [c.name, c.value]), headers: seen?.headers ?? [], seenAt: seen?.updatedAt }
  }

  /** Which credentials each identity would contribute for `url` (names only). */
  async identityPreview(url: string): Promise<IdentityAuthPreview[]> {
    let u: URL
    try {
      u = new URL(url)
    } catch {
      return []
    }
    return Promise.all(
      this.workspace.sessions.map(async (s) => {
        const c = await this.credentialsFor(s, u)
        return { sessionId: s.id, cookies: c.cookies.map(([k]) => k), headers: c.headers.map(([k]) => k), headersSeenAt: c.seenAt }
      })
    )
  }

  /**
   * Send `request` once per target identity (null = no credentials), in order,
   * replacing its cookies and auth headers. Only in-scope hosts: this spreads
   * several identities' credentials, so it is an active tool.
   */
  async replayAs(id: string, template: ReplayRequestSnapshot, targets: Array<string | null>): Promise<ReplayAttempt[]> {
    const projectId = this.workspace.project.id
    if (!this.db.listReplays(projectId).some((r) => r.id === id)) throw new Error('Replay does not belong to this project')
    const request = applyRules(resolveRequest(template, this.env()), this.rules()).request
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      throw new Error(`Invalid URL: ${request.url}`)
    }
    const scope = this.workspace.scope
    if (!hasScope(scope)) throw new Error('Set a project scope before using Replay As.')
    if (!isInScope(scope, request.url)) throw new Error(`${url.host} is outside the project scope.`)
    const seen = new Set<string | null>()
    const plan = targets.filter((t) => !seen.has(t) && (seen.add(t), t === null || !!this.workspace.session(t)))
    if (!plan.length) throw new Error('Choose at least one identity.')

    this.db.updateReplay(id, { request: template })
    const runId = randomUUID()
    const attempts: ReplayAttempt[] = []
    // Sequential on purpose: predictable order and no burst against the target.
    const sessions = plan.map((target) => target ? { ...this.workspace.session(target)! } : null)
    const abort = new AbortController()
    this.replaySends.add(abort)
    try { for (const session of sessions) {
      if (abort.signal.aborted || this.workspace.project.id !== projectId) throw new Error('Replay As cancelled by project change')
      const creds = session ? await this.credentialsFor(session, url) : null
      if (abort.signal.aborted || this.workspace.project.id !== projectId) throw new Error('Replay As cancelled by project change')
      const { request: sent, applied } = applyCredentials(request, creds)
      const sentAt = Date.now()
      const result = await this.engine.send(sent, { signal: abort.signal, maxBodyBytes: 20 * 1024 * 1024 })
      if (abort.signal.aborted || this.workspace.project.id !== projectId) throw new Error('Replay As cancelled by project change')
      attempts.push(
        this.db.addAttempt(id, {
          request: sent,
          response: result.response,
          error: result.error,
          sentAt,
          durationMs: result.durationMs,
          identity: {
            sessionId: session?.id ?? null,
            name: session?.name ?? 'No credentials',
            color: session?.color ?? NO_CREDENTIALS_COLOR,
            runId,
            cookies: applied.cookies,
            headers: applied.headers
          }
        })
      )
    } } finally { this.replaySends.delete(abort) }
    return attempts
  }

  // ---- intruder --------------------------------------------------------------

  /**
   * Launch a run: send `request` once per payload, each spliced into the single
   * marked position of the raw template. In-scope hosts only (like Replay As)
   * and one run at a time, so the tool cannot be turned into a flood. Results
   * stream back over CH.intruder; nothing is persisted.
   */
  startIntruder(replayId: string, config: IntruderConfig): string {
    const positions = typeof config.rawTemplate === 'string' ? countPositions(config.rawTemplate) : 0
    if (positions < 1) throw new Error(`Mark at least one insertion point (${MARKER}…${MARKER}) in the request.`)
    const mode = config.mode === 'pitchfork' || config.mode === 'clusterbomb' ? config.mode : 'sniper'
    const lists = (Array.isArray(config.lists) ? config.lists : []).map((l) => (Array.isArray(l) ? l.filter((p) => typeof p === 'string') : []))
    if (jobCount(mode, positions, lists) < 1) {
      throw new Error(mode === 'sniper' ? 'Add at least one payload.' : 'Add payloads for every position.')
    }
    const env = this.env()
    const missing = new Set<string>()
    const baseUrl = substitute(String(config.baseUrl), new Map(env.filter((v) => v.enabled).map((v) => [v.name, v.value])), missing)
    if (missing.size) throw new Error(`Undefined variable: ${[...missing].map((n) => `{{${n}}}`).join(', ')}. Define it in Settings → Environment.`)
    let url: URL
    try {
      url = new URL(baseUrl)
    } catch {
      throw new Error('Enter a valid URL first.')
    }
    const scope = this.workspace.scope
    if (!hasScope(scope)) throw new Error('Set a project scope before using Intruder.')
    if (!isInScope(scope, baseUrl)) throw new Error(`${url.host} is outside the project scope.`)
    if (this.intruderRun) throw new Error('An Intruder run is already in progress.')

    const delayMs = Math.max(0, Math.min(MAX_DELAY_MS, Math.round(Number(config.delayMs) || 0)))
    const runId = randomUUID()
    this.intruderRun = { id: runId, cancel: false, abort: new AbortController() }
    void this.runIntruder(runId, replayId, { rawTemplate: config.rawTemplate, baseUrl, mode, lists, encode: !!config.encode, delayMs })
    return runId
  }

  stopIntruder(runId: string): void {
    if (this.intruderRun?.id === runId) this.cancelIntruder(this.intruderRun)
  }

  /** Flag the run as cancelled and interrupt the in-flight request and any pending delay. */
  private cancelIntruder(run: { cancel: boolean; abort: AbortController }): void {
    run.cancel = true
    run.abort.abort()
  }

  /** Wait `ms`, resolving early if `signal` aborts (so Stop ends the throttle at once). */
  private interruptibleDelay(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      const onAbort = (): void => {
        clearTimeout(timer)
        resolve()
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  private async runIntruder(runId: string, replayId: string, config: IntruderConfig): Promise<void> {
    const projectId = this.workspace.project.id
    const env = structuredClone(this.env())
    const rules = structuredClone(this.rules())
    const originals = markedSpans(config.rawTemplate)
    const jobs = planJobs(config.mode, originals, config.lists)
    const total = jobs.length
    const scope = structuredClone(this.workspace.scope)
    const collected: IntruderResult[] = []
    let stopped = false
    const emit = (p: { results?: IntruderResult[]; done?: boolean; stopped?: boolean; error?: string }): void => {
      if (this.workspace.project.id === projectId) this.send(CH.intruder, { runId, total, ...p })
    }
    try {
      for (let i = 0; i < total; i++) {
        if (this.intruderRun?.id !== runId || this.intruderRun.cancel) {
          stopped = true
          break
        }
        const job = jobs[i]
        const payload = jobLabel(job.values, job.position)
        const sentAt = Date.now()
        let result: IntruderResult
        try {
          const request = applyRules(resolveRequest(parseRawRequest(applyPayloads(config.rawTemplate, job.values, config.encode), config.baseUrl), env), rules).request
          if (!isInScope(scope, request.url)) {
            result = { id: randomUUID(), index: i, payload, payloads: job.values, request, error: 'Skipped: out of scope', sentAt, durationMs: 0 }
          } else {
            const sent = await this.engine.send(request, { signal: this.intruderRun?.abort.signal })
            result = { id: randomUUID(), index: i, payload, payloads: job.values, request, response: sent.response, error: sent.error, sentAt, durationMs: sent.durationMs }
          }
        } catch (e) {
          result = { id: randomUUID(), index: i, payload, payloads: job.values, request: { method: '', url: config.baseUrl, headers: [], body: '' }, error: e instanceof Error ? e.message : 'Could not build request', sentAt, durationMs: 0 }
        }
        // Stopped mid-flight: drop the aborted request rather than record it as an error.
        if (this.intruderRun?.id !== runId || this.intruderRun.cancel) {
          stopped = true
          break
        }
        collected.push(result)
        emit({ results: [result] })
        if (config.delayMs > 0 && i < total - 1) await this.interruptibleDelay(config.delayMs, this.intruderRun.abort.signal)
      }
      this.persistIntruderRun(projectId, runId, replayId, config, collected, stopped)
      emit({ done: true, stopped })
    } catch (e) {
      this.persistIntruderRun(projectId, runId, replayId, config, collected, true)
      emit({ done: true, stopped: true, error: e instanceof Error ? e.message : String(e) })
    } finally {
      if (this.intruderRun?.id === runId) this.intruderRun = null
    }
  }

  /** Save a finished run so its results survive a restart. Never lets a save error break the stream. */
  private persistIntruderRun(projectId: string, runId: string, replayId: string, config: IntruderConfig, results: IntruderResult[], stopped: boolean): void {
    if (!results.length) return
    try {
      const replayName = this.db.listReplays(projectId).find((r) => r.id === replayId)?.name
      const name = replayName ?? new URL(config.baseUrl).host
      this.db.saveIntruderRun({
        id: runId,
        projectId,
        replayId: replayId || null,
        name,
        config,
        results,
        status: stopped ? 'stopped' : 'complete'
      })
    } catch {
      /* a failed history save must not interrupt the run */
    }
  }

  // ---- sequences -------------------------------------------------------------

  runSequence(sequenceId: string): string {
    const seq = this.db.getSequence(sequenceId)
    if (!seq) throw new Error('Sequence not found.')
    if (!seq.steps.length) throw new Error('Add at least one step.')
    if (!hasScope(this.workspace.scope)) throw new Error('Set a project scope before running a sequence.')
    if (this.sequenceRun) throw new Error('A sequence is already running.')
    const runId = randomUUID()
    this.sequenceRun = { id: runId, cancel: false, abort: new AbortController() }
    void this.execSequence(runId, seq)
    return runId
  }

  stopSequence(runId: string): void {
    if (this.sequenceRun?.id === runId) {
      this.sequenceRun.cancel = true
      this.sequenceRun.abort.abort()
    }
  }

  private async execSequence(runId: string, seq: Sequence): Promise<void> {
    const projectId = this.workspace.project.id
    const abort = this.sequenceRun!.abort
    const rules = structuredClone(this.rules())
    const total = seq.steps.length
    const scope = structuredClone(this.workspace.scope)
    // Start from the project environment; each step's extractions add to this scope.
    const vars = new Map<string, string>(this.env().filter((v) => v.enabled && v.name).map((v) => [v.name, v.value]))
    const emit = (p: Partial<SequenceRunProgress> & { stepIndex: number }): void => {
      if (this.workspace.project.id === projectId) this.send(CH.sequence, { runId, total, ...p })
    }
    try {
      for (let i = 0; i < total; i++) {
        if (this.sequenceRun?.id !== runId || this.sequenceRun.cancel) {
          emit({ stepIndex: i, done: true, stopped: true })
          return
        }
        const step = seq.steps[i]
        const sentAt = Date.now()
        let result: SequenceStepResult
        try {
          const env = [...vars].map(([name, value]) => ({ name, value, enabled: true }))
          const request = applyRules(resolveRequest(step.request, env), rules).request
          if (!isInScope(scope, request.url)) {
            result = { stepId: step.id, request, error: 'Skipped: out of scope', extracted: {}, durationMs: 0 }
          } else {
            const sent = await this.engine.send(request, { signal: abort.signal })
            if (abort.signal.aborted) { emit({ stepIndex: i, done: true, stopped: true }); return }
            const extracted = sent.response ? applyExtractions(step, sent.response) : {}
            for (const [k, v] of Object.entries(extracted)) vars.set(k, v)
            result = { stepId: step.id, request, response: sent.response, error: sent.error, extracted, durationMs: sent.durationMs }
          }
        } catch (e) {
          result = { stepId: step.id, request: step.request, error: e instanceof Error ? e.message : 'Could not build request', extracted: {}, durationMs: Date.now() - sentAt }
        }
        emit({ stepIndex: i, result, vars: Object.fromEntries(vars) })
        // A real failure (not an out-of-scope skip) aborts the chain: later steps likely depend on it.
        if (result.error && !result.error.startsWith('Skipped')) {
          emit({ stepIndex: i, done: true, stopped: true, error: result.error })
          return
        }
      }
      emit({ stepIndex: total, done: true, vars: Object.fromEntries(vars) })
    } finally {
      if (this.sequenceRun?.id === runId) this.sequenceRun = null
    }
  }

  // ---- storage ---------------------------------------------------------------

  private tabSession(tabId: string): { ses: Session; url: string } | null {
    const tab = this.tabs.get(tabId)
    if (!tab || tab.view.webContents.isDestroyed()) return null
    return { ses: tab.view.webContents.session, url: tab.state.url }
  }

  async getCookies(tabId: string, all = false): Promise<CookieInfo[]> {
    const t = this.tabSession(tabId)
    if (!t) return []
    const cookies = await t.ses.cookies.get(all || !/^https?:/.test(t.url) ? {} : { url: t.url })
    return cookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain ?? '',
      path: c.path ?? '/',
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
      sameSite: c.sameSite === 'no_restriction' ? 'None' : c.sameSite === 'lax' ? 'Lax' : c.sameSite === 'strict' ? 'Strict' : '',
      expires: c.session || c.expirationDate === undefined ? undefined : Math.round(c.expirationDate * 1000)
    }))
  }

  private cookieUrl(c: CookieInfo): string {
    return `${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}${c.path || '/'}`
  }

  async setCookie(tabId: string, c: CookieInfo): Promise<void> {
    const t = this.tabSession(tabId)
    if (!t) return
    await t.ses.cookies.set({
      url: this.cookieUrl(c),
      name: c.name,
      value: c.value,
      // Only domain-scoped cookies (leading dot) carry an explicit domain; host-only ones must not.
      domain: c.domain.startsWith('.') ? c.domain : undefined,
      path: c.path || '/',
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite === 'None' ? 'no_restriction' : c.sameSite === 'Lax' ? 'lax' : c.sameSite === 'Strict' ? 'strict' : 'unspecified',
      expirationDate: c.expires ? c.expires / 1000 : undefined
    })
  }

  async removeCookie(tabId: string, c: CookieInfo): Promise<void> {
    const t = this.tabSession(tabId)
    if (t) await t.ses.cookies.remove(this.cookieUrl(c), c.name)
  }

  private originOf(tabId: string): string | null {
    const url = this.tabs.get(tabId)?.state.url ?? ''
    try {
      const u = new URL(url)
      return /^https?:$/.test(u.protocol) ? u.origin : null
    } catch {
      return null
    }
  }

  async domStorage(tabId: string): Promise<DomStorageSnapshot | null> {
    const origin = this.originOf(tabId)
    const capture = this.captures.get(tabId)
    return origin && capture ? capture.domStorage(origin) : null
  }

  async setStorageItem(tabId: string, kind: 'local' | 'session', key: string, value: string): Promise<void> {
    const origin = this.originOf(tabId)
    if (origin) await this.captures.get(tabId)?.setStorageItem(origin, kind, key, value)
  }

  async removeStorageItem(tabId: string, kind: 'local' | 'session', key: string): Promise<void> {
    const origin = this.originOf(tabId)
    if (origin) await this.captures.get(tabId)?.removeStorageItem(origin, kind, key)
  }

  /** Handlers layered onto the IPC table. */
  extraHandlers(): Record<string, (...args: any[]) => unknown> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const str = (v: unknown, what: string): string => {
      if (typeof v !== 'string') throw new Error(`${what} must be a string`)
      return v
    }
    const kind = (v: unknown): 'local' | 'session' => (v === 'session' ? 'session' : 'local')
    return {
      'traffic.getBody': (id) => this.getBody(str(id, 'id')),
      'traffic.getPostData': (id) => this.getPostData(str(id, 'id')),
      'traffic.clear': (tabId) => this.clearTraffic(typeof tabId === 'string' ? tabId : undefined),

      'replay.create': (opts) => this.createReplay(opts ?? {}),
      'replay.update': (id, patch) => this.db.updateReplay(str(id, 'id'), patch ?? {}),
      'replay.remove': (id) => this.db.removeReplay(str(id, 'id')),
      'env.get': () => this.env(),
      'env.set': (vars) => this.db.setEnv(this.workspace.project.id, vars as EnvVar[]),
      'rules.get': () => this.rules(),
      'rules.set': async (rules) => {
        const saved = this.db.setRules(this.workspace.project.id, rules as Rule[])
        await this.syncFetch()
        return saved
      },
      'sites.get': () => this.db.getSiteStatus(this.workspace.project.id),
      'sites.set': (host, status, inScope) => this.setSiteStatus(str(host, 'host'), status as SiteStatus, inScope === true),
      'intercept.state': () => this.interceptState(),
      'intercept.set': (patch) => this.setIntercept(patch ?? {}),
      'intercept.forward': (id, edited) => this.forwardIntercepted(str(id, 'id'), edited ?? undefined),
      'intercept.drop': (id) => this.dropIntercepted(str(id, 'id')),
      'intercept.forwardAll': () => this.forwardAll(),
      'replay.send': (id, request) => this.sendReplay(str(id, 'id'), request),
      'replay.attempts': (id) => this.db.listAttempts(str(id, 'id')),
      'replay.sendAs': (id, request, targets) =>
        this.replayAs(str(id, 'id'), request, Array.isArray(targets) ? targets.map((t) => (typeof t === 'string' ? t : null)) : []),
      'identity.preview': (url) => this.identityPreview(str(url, 'url')),

      'browser.setDetached': (on) => this.tabs.setDetached(!!on),
      'sequence.list': () => this.db.listSequences(this.workspace.project.id),
      'sequence.create': (name) => this.db.createSequence(this.workspace.project.id, str(name, 'name')),
      'sequence.update': (id, patch) => this.db.updateSequence(str(id, 'id'), patch ?? {}),
      'sequence.remove': (id) => this.db.removeSequence(str(id, 'id')),
      'sequence.run': (id) => this.runSequence(str(id, 'id')),
      'sequence.stop': (runId) => this.stopSequence(str(runId, 'runId')),
      'intruder.start': (id, config) => this.startIntruder(str(id, 'id'), config as IntruderConfig),
      'intruder.stop': (runId) => this.stopIntruder(str(runId, 'runId')),
      'intruder.runs': () => this.db.listIntruderRuns(this.workspace.project.id),
      'intruder.run': (id) => this.db.getIntruderRun(str(id, 'id')),
      'intruder.deleteRun': (id) => this.db.removeIntruderRun(str(id, 'id')),
      'traffic.wsFrames': (id) => this.ws.get(str(id, 'id')),
      'traffic.observations': () => this.observations(),
      'traffic.searchBodies': (query) => this.searchBodies(str(query, 'query')),

      'notebook.list': () => this.db.listFindings(this.workspace.project.id),
      'notebook.create': (title, evidence) =>
        this.createFinding(str(title, 'title'), Array.isArray(evidence) ? evidence : []),
      'notebook.update': (id, patch) => this.db.updateFinding(str(id, 'id'), patch ?? {}),
      'notebook.addEvidence': (id, evidence) => this.addFindingEvidence(str(id, 'id'), evidence),
      'notebook.removeEvidence': (id, evidenceId) => this.db.removeEvidence(str(id, 'id'), str(evidenceId, 'evidenceId')),
      'notebook.remove': (id) => this.db.removeFinding(str(id, 'id')),
      'notes.list': () => this.db.listNotes(this.workspace.project.id),
      'notes.create': (title, links) =>
        this.db.createNote(this.workspace.project.id, str(title, 'title'), Array.isArray(links) ? links.map((l) => this.checkNoteLink(l)) : []),
      'notes.update': (id, patch) => this.db.updateNote(str(id, 'id'), (patch ?? {}) as { title?: string; body?: string }),
      'notes.addLink': (id, link) => this.db.addNoteLink(str(id, 'id'), this.checkNoteLink(link)),
      'notes.removeLink': (id, linkId) => this.db.removeNoteLink(str(id, 'id'), str(linkId, 'linkId')),
      'notes.remove': (id) => this.db.removeNote(str(id, 'id')),
      'notebook.screenshot': (tabId) => this.screenshot(str(tabId, 'tabId')),

      'storage.cookies': (tabId, all) => this.getCookies(str(tabId, 'tabId'), !!all),
      'storage.setCookie': (tabId, c) => this.setCookie(str(tabId, 'tabId'), c),
      'storage.removeCookie': (tabId, c) => this.removeCookie(str(tabId, 'tabId'), c),
      'storage.domStorage': (tabId) => this.domStorage(str(tabId, 'tabId')),
      'storage.setItem': (tabId, k, key, value) => this.setStorageItem(str(tabId, 'tabId'), kind(k), str(key, 'key'), str(value, 'value')),
      'storage.removeItem': (tabId, k, key) => this.removeStorageItem(str(tabId, 'tabId'), kind(k), str(key, 'key'))
    }
  }

  dispose(): void {
    if (this.intruderRun) this.cancelIntruder(this.intruderRun)
    if (this.sequenceRun) this.stopSequence(this.sequenceRun.id)
    for (const send of this.replaySends) send.abort()
    this.traffic.flushNow()
    this.ws.flushNow()
    this.tabs.closeAll()
    this.db.close()
  }
}

/** Requests restored from disk belong to a previous run: nothing about them is still in flight. */
function restored(reqs: NetworkRequest[]): NetworkRequest[] {
  return reqs.map((r) => (r.finished ? r : { ...r, finished: true, ...(r.resourceType === 'WebSocket' ? {} : { failed: r.failed ?? 'interrupted' }) }))
}

function bodyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  if (/No resource with given identifier|No data found/i.test(msg))
    return 'Chromium no longer holds this response body (it was evicted or the page navigated).'
  return msg
}

/** Validates a request snapshot coming from the renderer. */
function checkSnapshot(v: unknown): ReplayRequestSnapshot {
  const r = v as ReplayRequestSnapshot
  if (!r || typeof r.method !== 'string' || typeof r.url !== 'string' || typeof r.body !== 'string' || !Array.isArray(r.headers))
    throw new Error('Invalid request')
  if (!/^https?:\/\//i.test(r.url)) throw new Error('Only http(s) URLs can be forwarded')
  return {
    method: r.method,
    url: r.url,
    body: r.body,
    headers: r.headers.filter((h) => Array.isArray(h) && typeof h[0] === 'string' && typeof h[1] === 'string').map(([n, v]) => [n, v])
  }
}
