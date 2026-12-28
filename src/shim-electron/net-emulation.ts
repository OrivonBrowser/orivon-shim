// `session.enableNetworkEmulation`. Electron hands the conditions to Chromium's network service, so they hold for what
// the session's requests send through the network: here `net`, the session's `fetch`, and `fetch`, `XMLHttpRequest`
// and `WebSocket` of the session's pages. Node's `http` and `navigator.onLine` are not that network and do not change,
// as in Electron. What the browser loads by itself (elements, frames, styles) is not held back. The conditions are kept
// for each session object; a page is wrapped only once some session emulates, so an app that never asks pays nothing.

import { carryMarks } from './answer-source.js'

export interface Conditions {
  readonly offline: boolean
  /** Milliseconds added before a request is sent. */
  readonly latency: number
  /** Bytes a second; 0 is no limit. */
  readonly downloadThroughput: number
  readonly uploadThroughput: number
}

import { dropGone, markOf, setMark } from './realm-mark.js'

export const DISCONNECTED = 'net::ERR_INTERNET_DISCONNECTED'
/** On a page's `WebSocket` that `session.webRequest` hears: whether it would hear one to the address given. */
export const HEARS = Symbol.for('orivon.electron.hearsSocket')

const conditions = new WeakMap<object, Conditions>()
/** On a page's realm once its requests are wrapped. */
const WRAPPED = Symbol('orivon.electron.emulated')
const pages: Array<{ realm: object, session: () => unknown }> = []
let used = false

export const emulationOf = (session: unknown): Conditions | undefined => typeof session === 'object' && session !== null ? conditions.get(session) : undefined

export function enableEmulation (session: object, options: unknown): void {
  if (typeof options !== 'object' || options === null) throw new TypeError('Error processing argument at index 0, conversion failure from ' + String(options))
  const given = options as Partial<Record<keyof Conditions, unknown>>
  const positive = (value: unknown): number => typeof value === 'number' && value > 0 ? value : 0
  conditions.set(session, { offline: given.offline === true, latency: positive(given.latency), downloadThroughput: positive(given.downloadThroughput), uploadThroughput: positive(given.uploadThroughput) })
  used = true
  for (const page of pages) wrap(page)
}

export function disableEmulation (session: object): void {
  conditions.delete(session)
}

/** A page whose requests are those of the session `session` answers. */
export function emulatePage (realm: object, session: () => unknown): void {
  const page = { realm, session }
  // The next document of a window takes the place of the one before.
  const at = pages.findIndex((each) => each.realm === realm)
  if (at !== -1) pages.splice(at, 1)
  dropGone(pages, (each) => each.realm)
  pages.push(page)
  if (used) wrap(page)
}

const wait = async (ms: number): Promise<void> => { if (ms > 0) await new Promise<void>((resolve) => { setTimeout(resolve, ms) }) }

const sizeOf = (body: unknown): number => typeof body === 'string' ? new TextEncoder().encode(body).length
  : body instanceof ArrayBuffer || ArrayBuffer.isView(body) ? body.byteLength
    : typeof (body as { size?: unknown } | null | undefined)?.size === 'number' ? (body as { size: number }).size : 0

/** The answer with its body handed on no faster than `rate` bytes a second. */
function paced (answer: Response, rate: number): Response {
  if (rate <= 0 || answer.body === null) return answer
  const body = answer.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    async transform (chunk, controller) {
      await wait(chunk.byteLength / rate * 1000)
      controller.enqueue(chunk)
    }
  }))
  const out = new Response(body, { status: answer.status, statusText: answer.statusText, headers: answer.headers })
  // orivon:locked-global -- `out` is the `Response` an app is handed, never a page global; configurable
  for (const key of ['url', 'redirected', 'type'] as const) Object.defineProperty(out, key, { value: answer[key], configurable: true })
  return carryMarks(answer, out)
}

/** `send` under `at`'s conditions; `refused` is what an offline request rejects with. */
export async function emulated (at: Conditions | undefined, body: unknown, send: () => Promise<unknown>, refused: () => Error): Promise<unknown> {
  if (at === undefined) return await send()
  if (at.offline) throw refused()
  await wait(at.latency + (at.uploadThroughput > 0 ? sizeOf(body) / at.uploadThroughput * 1000 : 0))
  const answer = await send()
  return answer instanceof Response ? paced(answer, at.downloadThroughput) : answer
}

function wrap (page: { realm: object, session: () => unknown }): void {
  if (markOf(page.realm, WRAPPED) !== undefined) return
  setMark(page.realm, WRAPPED)
  const realm = page.realm as any
  const now = (): Conditions | undefined => emulationOf(page.session())
  const fetch = realm.fetch as ((...args: unknown[]) => Promise<unknown>) | undefined
  if (typeof fetch === 'function') {
    realm.fetch = async function (input: unknown, init?: { body?: unknown }) {
      return await emulated(now(), init?.body, async () => await fetch.apply(realm, init === undefined ? [input] : [input, init]), () => new TypeError('Failed to fetch'))
    }
  }
  const xhr = realm.XMLHttpRequest?.prototype
  if (xhr !== undefined && typeof xhr.send === 'function') {
    const send = xhr.send as (body?: unknown) => void
    const open = xhr.open as (...args: unknown[]) => void
    const later = new WeakMap<object, boolean>()
    xhr.open = function (this: object, ...args: unknown[]) {
      later.set(this, args[2] !== false)
      open.apply(this, args)
    }
    xhr.send = function (this: object, body?: unknown) {
      const at = now()
      if (at === undefined) return send.call(this, body)
      if (at.offline) {
        // A revoked `blob:` address is a network error the browser raises itself, with its own events and states.
        open.call(this, 'GET', 'blob:null/orivon-offline', later.get(this) ?? true)
        return send.call(this)
      }
      const delay = at.latency + (at.uploadThroughput > 0 ? sizeOf(body) / at.uploadThroughput * 1000 : 0)
      if (delay <= 0 || later.get(this) === false) return send.call(this, body)
      setTimeout(() => { if ((this as { readyState?: number }).readyState === 1) send.call(this, body) }, delay)
    }
  }
  const Socket = realm.WebSocket
  if (typeof Socket === 'function') {
    realm.WebSocket = new Proxy(Socket, {
      construct (target, args: unknown[], newTarget) {
        // A socket `session.webRequest` hears (`socket-hooks.ts`) is told it is offline by what carries it.
        const heard = (target as { [HEARS]?: (address: unknown) => boolean })[HEARS]
        if (now()?.offline !== true || heard?.(args[0]) === true) return Reflect.construct(target, args, newTarget) as object
        // Port 1 of this machine is refused by the browser before anything is sent: the socket fails as one with no network does.
        const address = new URL(String(args[0]))
        return Reflect.construct(target, [`${address.protocol === 'ws:' || address.protocol === 'http:' ? 'ws' : 'wss'}://127.0.0.1:1/`, ...args.slice(1)], newTarget) as object
      }
    })
  }
}
