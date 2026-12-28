// `Network.*`: the requests the page makes with `fetch` and `XMLHttpRequest`, reported as they go, with their bodies
// kept for `getResponseBody`, and the session's cookies. What the browser loads itself (the document, images, styles,
// scripts) is not reported.

import { refuse } from '../errors.js'
import type { CdpEnv, Command, Params } from './types.js'

export interface NetworkCommands {
  readonly commands: Record<string, Command>
  /** Reports the requests of a page that loads, while the domain is enabled. */
  newDocument (): void
  reset (): void
}

/** The bodies kept: the latest this many. */
const KEPT = 100

interface Body { readonly bytes: Uint8Array, readonly text: boolean }

interface CookiesLike {
  get (filter: object): Promise<Array<Record<string, unknown>>>
  set (details: object): Promise<void>
  remove (url: string, name: string): Promise<void>
}

const isText = (type: string): boolean => /^text\/|json|xml|javascript|x-www-form-urlencoded/i.test(type)

function base64 (bytes: Uint8Array): string {
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}

const cookieUrl = (cookie: Params): string => `${cookie.secure === true ? 'https' : 'http'}://${String(cookie.domain ?? '').replace(/^\./, '')}${String(cookie.path ?? '/')}`

export function networkCommands (env: CdpEnv): NetworkCommands {
  const bodies = new Map<string, Body>()
  let made = 0
  let off: (() => void) | undefined
  let enabled = false
  const now = (): number => Date.now() / 1000

  const keep = (id: string, body: Body): void => {
    bodies.set(id, body)
    if (bodies.size > KEPT) bodies.delete(bodies.keys().next().value as string)
  }

  /** Reports one request, and answers what reports its end. */
  const began = (url: string, method: string, headers: Record<string, string>, type: string) => {
    const requestId = `orivon-${String(++made)}`
    const documentURL = env.page()?.location?.href ?? ''
    env.message('Network.requestWillBeSent', { requestId, loaderId: requestId, documentURL, request: { url, method, headers }, type, timestamp: now(), wallTime: now() })
    return {
      answered: (status: number, statusText: string, responseHeaders: Record<string, string>, bytes: Uint8Array) => {
        const mimeType = (responseHeaders['content-type'] ?? '').split(';')[0]?.trim() ?? ''
        keep(requestId, { bytes, text: isText(mimeType) })
        env.message('Network.responseReceived', { requestId, loaderId: requestId, type, timestamp: now(), response: { url, status, statusText, headers: responseHeaders, mimeType } })
        env.message('Network.loadingFinished', { requestId, timestamp: now(), encodedDataLength: bytes.length })
      },
      failed: (error: unknown, canceled: boolean) => {
        env.message('Network.loadingFailed', { requestId, type, timestamp: now(), errorText: String(error), canceled })
      }
    }
  }

  const install = (): (() => void) | undefined => {
    const page = env.page() as Record<string, any> | undefined
    if (page === undefined) return undefined
    const fetched = page.fetch as ((...args: unknown[]) => Promise<Response>) | undefined
    const proto = page.XMLHttpRequest?.prototype as Record<string, any> | undefined
    const wrapped = async function (this: unknown, ...args: unknown[]): Promise<Response> {
      const request = new (page.Request as typeof Request)(args[0] as string, args[1] as object)
      const told = began(request.url, request.method, Object.fromEntries(request.headers), 'Fetch')
      try {
        const response = await (fetched as (...given: unknown[]) => Promise<Response>).call(page, request)
        const headers = Object.fromEntries(response.headers)
        void response.clone().arrayBuffer().then(
          (buffer) => { told.answered(response.status, response.statusText, headers, new Uint8Array(buffer)) },
          (error: unknown) => { told.failed(error, false) })
        return response
      } catch (error) {
        told.failed(error, (error as { name?: unknown } | null)?.name === 'AbortError')
        throw error
      }
    }
    if (typeof fetched === 'function') page.fetch = wrapped
    const open = proto?.open as ((...args: unknown[]) => void) | undefined
    const send = proto?.send as ((...args: unknown[]) => void) | undefined
    const asked = new WeakMap<object, { method: string, url: string }>()
    if (proto !== undefined && open !== undefined && send !== undefined) {
      proto.open = function (this: object, method: unknown, url: unknown, ...rest: unknown[]): void {
        asked.set(this, { method: String(method), url: new URL(String(url), env.page()?.location?.href).href })
        open.call(this, method, url, ...rest)
      }
      proto.send = function (this: any, ...args: unknown[]): void {
        const request = asked.get(this)
        if (request !== undefined) {
          const told = began(request.url, request.method, {}, 'XHR')
          this.addEventListener('loadend', () => {
            if (this.status === 0) { told.failed('net::ERR_FAILED', false); return }
            const headers: Record<string, string> = {}
            for (const line of String(this.getAllResponseHeaders()).split('\r\n')) {
              const at = line.indexOf(':')
              if (at > 0) headers[line.slice(0, at).toLowerCase()] = line.slice(at + 1).trim()
            }
            const value = this.responseType === '' || this.responseType === 'text' ? this.responseText as string : this.responseType === 'json' ? JSON.stringify(this.response) : this.response as ArrayBuffer | null
            const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value instanceof (page.ArrayBuffer ?? ArrayBuffer) ? new Uint8Array(value as ArrayBuffer) : new Uint8Array()
            told.answered(this.status as number, String(this.statusText), headers, bytes)
          }, { once: true })
        }
        send.apply(this, args)
      }
    }
    return () => {
      if (page.fetch === wrapped) page.fetch = fetched
      if (proto !== undefined && open !== undefined && send !== undefined) { proto.open = open; proto.send = send }
    }
  }

  const cookies = (): CookiesLike => (env.contents.session as { cookies: CookiesLike }).cookies
  const asProtocol = (cookie: Record<string, unknown>): Record<string, unknown> => ({
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
    expires: cookie.expirationDate ?? -1,
    size: String(cookie.name).length + String(cookie.value).length,
    httpOnly: cookie.httpOnly === true,
    secure: cookie.secure === true,
    session: cookie.expirationDate === undefined,
    ...(cookie.sameSite === 'lax' ? { sameSite: 'Lax' } : cookie.sameSite === 'strict' ? { sameSite: 'Strict' } : cookie.sameSite === 'no_restriction' ? { sameSite: 'None' } : {})
  })

  const disable = (): void => { enabled = false; off?.(); off = undefined; bodies.clear() }

  const commands: Record<string, Command> = {
    'Network.enable': () => { enabled = true; off ??= install(); return {} },
    'Network.disable': () => { disable(); return {} },
    'Network.getResponseBody': (params) => {
      const body = bodies.get(String(params.requestId))
      if (body === undefined) throw refuse('webContents.debugger.sendCommand', 'invalid-usage', 'no resource with given identifier found.')
      return body.text ? { body: new TextDecoder().decode(body.bytes), base64Encoded: false } : { body: base64(body.bytes), base64Encoded: true }
    },
    'Network.getCookies': async (params) => {
      const urls = (params.urls as string[] | undefined) ?? [env.page()?.location?.href ?? '']
      const found = (await Promise.all(urls.map(async (url) => await cookies().get({ url })))).flat()
      return { cookies: [...new Map(found.map((cookie) => [`${String(cookie.domain)} ${String(cookie.path)} ${String(cookie.name)}`, asProtocol(cookie)])).values()] }
    },
    'Network.getAllCookies': async () => ({ cookies: (await cookies().get({})).map(asProtocol) }),
    'Network.setCookie': async (params) => {
      await cookies().set({
        url: params.url ?? cookieUrl(params),
        name: params.name,
        value: params.value,
        domain: params.domain,
        path: params.path,
        secure: params.secure,
        httpOnly: params.httpOnly,
        expirationDate: params.expires
      })
      return { success: true }
    },
    'Network.deleteCookies': async (params) => {
      const filter = { name: params.name, ...(params.url === undefined ? {} : { url: params.url }), ...(params.domain === undefined ? {} : { domain: params.domain }) }
      for (const cookie of await cookies().get(filter)) await cookies().remove(String(params.url ?? cookieUrl(cookie)), String(cookie.name))
      return {}
    },
    'Network.clearBrowserCookies': async () => {
      for (const cookie of await cookies().get({})) await cookies().remove(cookieUrl(cookie), String(cookie.name))
      return {}
    }
  }

  const newDocument = (): void => {
    if (!enabled) return
    off?.()
    off = install()
  }

  return { commands, newDocument, reset: disable }
}
