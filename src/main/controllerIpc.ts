import type { AuthzConfig } from '@shared/authz'
import type { TransformOp } from '@shared/decode'
import type { EnvVar } from '@shared/env'
import type { IdentityConfig } from '@shared/identity'
import type { OastConfig } from '@shared/oast'
import type { Rule } from '@shared/rules'
import type { SiteStatus } from '@shared/sites'
import type { IntruderConfig, LocalProxyConfig, NetworkSettings, SequenceOptions, SequenceStep } from '@shared/types'
import { runDecoderStepAsync, signJwt, signJwtHs256, verifyJwt, verifyJwtHs256, type JwtSignAlg } from './decoder/crypto'
import type { Controller } from './controller'
import { checkNoteLink, requireObj, requireStr, sanitizeAnnotationPatch, sanitizeReplayDraftPatch } from './controllerHelpers'

/** Build the validated IPC handler map exposed by Controller to the trusted renderer shell. */
export function buildControllerIpcHandlers(c: Controller): Record<string, (...args: any[]) => unknown> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const str = requireStr
  const obj = requireObj
  const pid = () => c.workspace.project.id
  const kind = (v: unknown): 'local' | 'session' => (v === 'session' ? 'session' : 'local')

  return {
    'traffic.getBody': (id) => c.getBody(str(id, 'id')),
    'traffic.getPostData': (id) => c.getPostData(str(id, 'id')),
    'traffic.clear': (tabId) => c.clearTraffic(typeof tabId === 'string' ? tabId : undefined),
    'traffic.importHar': () => c.importHar(),
    'traffic.exportHar': (opts) =>
      c.exportHar(
        opts && typeof opts === 'object' && Array.isArray((opts as { requestIds?: unknown }).requestIds)
          ? { requestIds: ((opts as { requestIds: unknown[] }).requestIds).filter((x): x is string => typeof x === 'string') }
          : undefined
      ),
    'traffic.setAnnotation': (id, patch) => c.setRequestAnnotation(str(id, 'id'), sanitizeAnnotationPatch(patch)),
    'proxy.state': () => c.proxyState(),
    'proxy.setConfig': (patch) => c.setProxyConfig((patch ?? {}) as Partial<LocalProxyConfig>),
    'proxy.exportCa': () => c.exportProxyCa(),

    'replay.create': (opts) => c.createReplay(opts ?? {}),
    'replay.update': (id, patch) => c.db.updateReplay(str(id, 'id'), sanitizeReplayDraftPatch(patch), pid()),
    'replay.remove': (id) => c.db.removeReplay(str(id, 'id'), pid()),
    'replay.importOpenApi': () => c.importOpenApi(),
    'replay.pickFile': () => c.pickReplayFile(),
    'env.get': () => c.env(),
    'env.set': (vars) => c.db.setEnv(pid(), vars as EnvVar[]),
    'rules.get': () => c.rules(),
    'rules.set': (rules) => c.setRules(rules as Rule[]),
    'network.get': () => c.networkSettings(),
    'network.set': (settings) => c.setNetworkSettings(settings as NetworkSettings),
    'network.bodyCacheStats': () => c.db.responseBodyStats(pid()),
    'network.clearBodyCache': () => c.clearBodyCache(),
    'network.pickCertFile': (k) => c.pickNetworkCertFile(k === 'key' ? 'key' : k === 'pfx' ? 'pfx' : 'cert'),
    'sites.get': () => c.db.getSiteStatus(pid()),
    'sites.set': (host, status, inScope) => c.setSiteStatus(str(host, 'host'), status as SiteStatus, inScope === true),
    'intercept.state': () => c.interceptState(),
    'intercept.set': (patch) => c.setIntercept(patch ?? {}),
    'intercept.forward': (id, edited, editedResponse) => c.forwardIntercepted(str(id, 'id'), edited ?? undefined, editedResponse ?? undefined),
    'intercept.drop': (id, mockResponse) => c.dropIntercepted(str(id, 'id'), mockResponse ?? undefined),
    'intercept.forwardAll': () => c.forwardAll(),
    'replay.send': (id, request) => c.sendReplay(str(id, 'id'), request),
    'replay.sendParallel': (id, request, count) => c.sendReplayParallel(str(id, 'id'), request, Number(count)),
    'replay.cancel': (id) => c.cancelReplay(str(id, 'id')),
    'replay.attempts': (id) => c.db.listAttempts(str(id, 'id'), pid()),
    'replay.sendAs': (id, request, targets) =>
      c.replayAs(str(id, 'id'), request, Array.isArray(targets) ? targets.map((t) => (typeof t === 'string' ? t : null)) : []),
    'identity.preview': (url) => c.identityPreview(str(url, 'url')),
    'identity.getConfig': () => c.identityConfig(),
    'identity.setConfig': (config) => c.setIdentityConfig(config as IdentityConfig),
    'identity.listAuth': () => c.listIdentityAuth(),
    'identity.setAuth': (sid, origin, name, value) => c.setIdentityAuth(str(sid, 'sessionId'), str(origin, 'origin'), str(name, 'name'), str(value, 'value')),
    'identity.removeAuth': (sid, origin, name) => c.removeIdentityAuth(str(sid, 'sessionId'), str(origin, 'origin'), typeof name === 'string' ? name : undefined),
    'identity.listCookies': (sid) => c.listIdentityCookies(str(sid, 'sessionId')),
    'identity.setCookie': (sid, cookie) => c.setIdentityCookie(str(sid, 'sessionId'), cookie),
    'identity.removeCookie': (sid, cookie) => c.removeIdentityCookie(str(sid, 'sessionId'), cookie),
    'authz.state': () => c.authzState(),
    'authz.setConfig': (patch) => c.setAuthzConfig((patch ?? {}) as Partial<AuthzConfig>),
    'authz.clear': () => c.clearAuthz(),
    'authz.retest': (entryId) => c.retestAuthzEntry(str(entryId, 'entryId')),
    'authz.testRequest': (requestId) => c.testRequestInAuthz(str(requestId, 'requestId')),

    'browser.setDetached': (on) => c.tabs.setDetached(!!on),
    'browser.allowCertHost': (host) => c.tabs.allowCertHost(str(host, 'host')),
    'browser.respondAuth': (id, username, password) =>
      c.respondAuth(str(id, 'id'), username === null ? null : str(username, 'username'), typeof password === 'string' ? password : ''),
    'sequence.list': () => c.db.listSequences(pid()),
    'sequence.create': (name) => c.db.createSequence(pid(), str(name, 'name')),
    'sequence.update': (id, patch) =>
      c.db.updateSequence(
        str(id, 'id'),
        obj(patch ?? {}, 'patch') as {
          name?: string
          steps?: SequenceStep[]
          options?: SequenceOptions
        },
        pid()
      ),
    'sequence.remove': (id) => c.db.removeSequence(str(id, 'id'), pid()),
    'sequence.run': (id) => c.runSequence(str(id, 'id')),
    'sequence.stop': (runId) => c.stopSequence(str(runId, 'runId')),
    'sequence.runs': (sequenceId) => c.db.listSequenceRuns(pid(), typeof sequenceId === 'string' ? sequenceId : undefined),
    'sequence.deleteRun': (id) => c.db.removeSequenceRun(str(id, 'id'), pid()),
    'sequence.exportVarsToEnv': (vars) => c.exportVarsToEnv((vars ?? {}) as Record<string, string>),
    'intruder.start': (id, config) => c.startIntruder(str(id, 'id'), config as IntruderConfig),
    'intruder.stop': (runId) => c.stopIntruder(str(runId, 'runId')),
    'intruder.runs': () => c.db.listIntruderRuns(pid()),
    'intruder.run': (id) => c.db.getIntruderRun(str(id, 'id'), pid()),
    'intruder.deleteRun': (id) => c.db.removeIntruderRun(str(id, 'id'), pid()),
    'intruder.loadListFile': () => c.loadIntruderListFile(),
    'decoder.runStep': (op, input, arg) => runDecoderStepAsync(str(op, 'op') as TransformOp, str(input, 'input'), typeof arg === 'string' ? arg : ''),
    'decoder.signJwtHs256': (headerJson, payloadJson, secret) => signJwtHs256(str(headerJson, 'header'), str(payloadJson, 'payload'), str(secret, 'secret')),
    'decoder.verifyJwtHs256': (token, secret) => verifyJwtHs256(str(token, 'token'), str(secret, 'secret')),
    'decoder.signJwt': (headerJson, payloadJson, key, alg) =>
      signJwt(str(headerJson, 'header'), str(payloadJson, 'payload'), typeof key === 'string' ? key : '', (typeof alg === 'string' ? alg : 'HS256') as JwtSignAlg),
    'decoder.verifyJwt': (token, key) => verifyJwt(str(token, 'token'), typeof key === 'string' ? key : ''),
    'wsClient.list': () => c.wsClient.list(),
    'wsClient.frames': (id) => c.wsClient.frames(str(id, 'id')),
    'wsClient.connect': (url, opts) => c.connectWsClient(str(url, 'url'), opts ?? undefined),
    'wsClient.send': (id, data, binary) => c.wsClient.send(str(id, 'id'), str(data, 'data'), !!binary),
    'wsClient.close': (id) => c.wsClient.close(str(id, 'id')),
    'traffic.wsFrames': (id) => c.ws.get(str(id, 'id')),
    'traffic.observations': () => c.observations(),
    'traffic.jsRecon': () => c.jsRecon(),
    'traffic.searchBodies': (query, limit) => c.searchBodies(str(query, 'query'), typeof limit === 'number' ? limit : undefined),
    'graphql.introspect': (url, opts) => c.introspectGraphql(str(url, 'url'), opts ?? undefined),
    'domMonitor.state': (tabId) => c.domMonitorState(str(tabId, 'tabId')),
    'domMonitor.setEnabled': (tabId, enabled) => c.setDomMonitor(str(tabId, 'tabId'), !!enabled),
    'domMonitor.clear': (tabId) => c.clearDomMonitor(str(tabId, 'tabId')),
    'oast.state': () => c.oastState(),
    'oast.setConfig': (patch) => c.setOastConfig((patch ?? {}) as Partial<OastConfig>),
    'oast.generate': (label, sourceUrl) =>
      c.generateOastPayload(typeof label === 'string' ? label : undefined, typeof sourceUrl === 'string' ? sourceUrl : undefined),
    'oast.poll': () => c.pollOast(),
    'oast.clear': () => c.clearOast(),

    'notebook.list': () => c.db.listFindings(pid()),
    'notebook.create': (title, evidence) =>
      c.createFinding(str(title, 'title'), Array.isArray(evidence) ? evidence : []),
    'notebook.update': (id, patch) => c.db.updateFinding(str(id, 'id'), obj(patch ?? {}, 'patch'), pid()),
    'notebook.addEvidence': (id, evidence) => c.addFindingEvidence(str(id, 'id'), evidence),
    'notebook.removeEvidence': (id, evidenceId) => c.db.removeEvidence(str(id, 'id'), str(evidenceId, 'evidenceId'), pid()),
    'notebook.remove': (id) => c.db.removeFinding(str(id, 'id'), pid()),
    'notebook.exportBundle': (id, opts) =>
      c.exportFindingBundle(
        str(id, 'id'),
        opts && typeof opts === 'object' ? { redact: (opts as { redact?: unknown }).redact !== false } : undefined
      ),
    'notebook.exportAll': (opts) =>
      c.exportProjectReport(
        opts && typeof opts === 'object'
          ? {
              redact: (opts as { redact?: unknown }).redact !== false,
              format: (opts as { format?: unknown }).format === 'html' ? 'html' : 'bundle',
              includeClosed: (opts as { includeClosed?: unknown }).includeClosed !== false
            }
          : undefined
      ),
    'notes.list': () => c.db.listNotes(pid()),
    'notes.create': (title, links) =>
      c.db.createNote(pid(), str(title, 'title'), Array.isArray(links) ? links.map((l) => checkNoteLink(l)) : []),
    'notes.update': (id, patch) => c.db.updateNote(str(id, 'id'), obj(patch ?? {}, 'patch') as { title?: string; body?: string }, pid()),
    'notes.addLink': (id, link) => c.db.addNoteLink(str(id, 'id'), checkNoteLink(link), pid()),
    'notes.removeLink': (id, linkId) => c.db.removeNoteLink(str(id, 'id'), str(linkId, 'linkId'), pid()),
    'notes.remove': (id) => c.db.removeNote(str(id, 'id'), pid()),
    'notebook.screenshot': (tabId) => c.screenshot(str(tabId, 'tabId')),

    'storage.cookies': (tabId, all) => c.getCookies(str(tabId, 'tabId'), !!all),
    'storage.setCookie': (tabId, cookie) => c.setCookie(str(tabId, 'tabId'), cookie),
    'storage.removeCookie': (tabId, cookie) => c.removeCookie(str(tabId, 'tabId'), cookie),
    'storage.domStorage': (tabId) => c.domStorage(str(tabId, 'tabId')),
    'storage.extended': (tabId) => c.extendedStorage(str(tabId, 'tabId')),
    'storage.setItem': (tabId, k, key, value) => c.setStorageItem(str(tabId, 'tabId'), kind(k), str(key, 'key'), str(value, 'value')),
    'storage.removeItem': (tabId, k, key) => c.removeStorageItem(str(tabId, 'tabId'), kind(k), str(key, 'key'))
  }
}
