// `chrome.webRequest`, over the session's own `webRequest`: it hears the requests that one hears (those the shim sends
// for the app), in Chrome's shape, and a `blocking` listener of version 2 cancels, redirects or changes headers.

import { matchPattern } from './manifest.js'
import type { Loaded } from './host.js'
import { copyFor, type Context } from './hub.js'
import { addExtraHook, type ExtraHook } from '../web-request.js'
import type { ResourceType } from '../web-request-filter.js'

const EVENTS = ['onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived', 'onResponseStarted', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred'] as const

const TYPES: Partial<Record<ResourceType, string>> = { xhr: 'xmlhttprequest', mainFrame: 'main_frame', subFrame: 'sub_frame', webSocket: 'websocket', cspReport: 'csp_report' }

interface HeaderEntry { readonly name: string, readonly value: string }

const entries = (headers: unknown): HeaderEntry[] => Object.entries(headers as Record<string, string | string[]>)
  .flatMap(([name, value]) => (Array.isArray(value) ? value : [value]).map((each) => ({ name, value: each })))

/** The details of the session's hook as Chrome names them. */
export function chromeDetails (details: Record<string, unknown>, extra: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {
    requestId: String(details['id']),
    url: details['url'],
    method: details['method'],
    type: TYPES[details['resourceType'] as ResourceType] ?? details['resourceType'],
    frameId: 0,
    parentFrameId: -1,
    tabId: (details['webContentsId'] as number | undefined) ?? -1,
    timeStamp: details['timestamp']
  }
  for (const name of ['statusCode', 'statusLine', 'fromCache', 'error']) if (details[name] !== undefined) out[name] = details[name]
  if (details['initiatorOrigin'] !== undefined) out['initiator'] = details['initiatorOrigin']
  if (details['redirectURL'] !== undefined) out['redirectUrl'] = details['redirectURL']
  if (details['requestHeaders'] !== undefined && extra.includes('requestHeaders')) out['requestHeaders'] = entries(details['requestHeaders'])
  if (details['responseHeaders'] !== undefined && extra.includes('responseHeaders')) out['responseHeaders'] = entries(details['responseHeaders'])
  return out
}

/** A blocking listener's answer as the session's callback takes it. */
export function electronResponse (given: unknown): Record<string, unknown> | undefined {
  if (typeof given !== 'object' || given === null) return undefined
  const response = given as { cancel?: unknown, redirectUrl?: unknown, requestHeaders?: HeaderEntry[], responseHeaders?: HeaderEntry[] }
  const out: Record<string, unknown> = {}
  if (response.cancel === true) out['cancel'] = true
  if (typeof response.redirectUrl === 'string') out['redirectURL'] = response.redirectUrl
  if (Array.isArray(response.requestHeaders)) out['requestHeaders'] = Object.fromEntries(response.requestHeaders.map((each) => [each.name, each.value]))
  if (Array.isArray(response.responseHeaders)) {
    const headers = new Map<string, string[]>()
    for (const each of response.responseHeaders) headers.set(each.name, [...headers.get(each.name) ?? [], each.value])
    out['responseHeaders'] = Object.fromEntries(headers)
  }
  return Object.keys(out).length === 0 ? undefined : out
}

interface Filter { readonly urls?: readonly string[], readonly types?: readonly string[], readonly tabId?: number }

export function webRequestOf (loaded: Loaded, context: Context): Record<string, unknown> {
  const session = loaded.session as { webRequest?: unknown }
  const api: Record<string, unknown> = {}
  for (const event of EVENTS) {
    const added = new Map<Function, () => void>()
    api[event] = {
      addListener: (listener: Function, filter?: Filter, extra: readonly string[] = []) => {
        if (typeof listener !== 'function' || added.has(listener)) return
        const tests = (filter?.urls ?? []).map(matchPattern)
        const bad = tests.find((test) => typeof test === 'string')
        if (filter?.urls === undefined || bad !== undefined) throw new Error(`Invalid value for argument 2. ${typeof bad === 'string' ? bad : 'Missing required property \'urls\'.'}`)
        const hook: ExtraHook = {
          matches: (url, type) => tests.some((test) => typeof test === 'function' && test(url.href)) &&
            (filter.types === undefined || filter.types.includes(TYPES[type] ?? type)),
          hear: (details) => {
            if (context.dead || (filter.tabId !== undefined && filter.tabId !== ((details['webContentsId'] as number | undefined) ?? -1))) return undefined
            const answer = listener(copyFor(context, chromeDetails(details, extra))) as unknown
            return extra.includes('blocking') ? electronResponse(answer) : undefined
          }
        }
        // Electron's version 3 service worker hears no request, so its listeners are kept and never called.
        const off = loaded.read.manifest['manifest_version'] === 3 ? () => {} : addExtraHook(session.webRequest, event, hook)
        if (off === undefined) return
        added.set(listener, off)
        context.ended.push(off)
      },
      removeListener: (listener: Function) => { added.get(listener)?.(); added.delete(listener) },
      hasListener: (listener: Function) => added.has(listener),
      hasListeners: () => added.size > 0
    }
  }
  return api
}
