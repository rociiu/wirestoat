import type { NetworkRequest } from '@shared/types'
import { findJwt } from '@shared/jwt'
import { getHeader, toCurl } from '@shared/http'
import { replayFromCaptured } from '@shared/replay'
import { copyText } from './clipboard'
import { requestText } from './message'
import { sendToDecoder } from '@/decoderStore'
import { useNet } from '@/netStore'
import { useUi } from '@/store'

async function bodyOf(req: NetworkRequest): Promise<string> {
  return req.postData ?? (req.hasPostData ? ((await window.tracebit.traffic.getPostData(req.id)) ?? '') : '')
}

export async function copyUrl(req: NetworkRequest): Promise<void> {
  await copyText(req.url, 'URL copied')
}

export async function copyCurl(req: NetworkRequest): Promise<void> {
  await copyText(toCurl(replayFromCaptured(req, await bodyOf(req))), 'cURL command copied')
}

export async function copyRequest(req: NetworkRequest): Promise<void> {
  await copyText(requestText(req, await bodyOf(req)), 'Request copied')
}

export function decodeAuthorization(req: NetworkRequest): void {
  const header = getHeader(req.headers, 'authorization') ?? ''
  const jwt = findJwt(header)
  if (jwt) sendToDecoder(jwt)
  else useUi.getState().notify(header ? 'Authorization header does not contain a JWT' : 'No Authorization header on this request')
}

export function filterByHost(req: NetworkRequest): void {
  const net = useNet.getState()
  const q = net.query.replace(/(^|\s)-?host:\S+/g, '').trim()
  net.setQuery(`${q} host:${req.host}`.trim())
}
