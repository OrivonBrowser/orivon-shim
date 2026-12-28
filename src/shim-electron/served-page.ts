// The document of an address a handler of `protocol` serves and no listed page has: the handler's HTML, put into a
// frame of the site at the address's path, with the runtime, the preload and then the page's own scripts.
//
// The frame first loads an empty `blob:` document and is then written by the tab, which gives it the tab's origin, a
// URL whose path, query and hash are the address's, and a navigation history of its own, so relative and
// root-absolute addresses resolve against the site's files and a link, `location` or a reload can be caught. The
// site's policy runs no inline or `blob:` script, so:
//
// - a script (or a stylesheet, image, font) whose bytes are a file of the site is loaded from the site, at that file's
//   path, so that modules, `import()`, `url()` and `@import` work as in any page;
// - a classic script the handler makes at run time, and an inline one, is evaluated (the policy allows `eval`), so
//   its top-level `let` and `const` are its own;
// - a module the handler makes at run time, and an inline one, is linked from its source (`esm-link.ts`): what it
//   imports is read through the handler, and `import.meta.url` is the app's address;
// - any other resource the handler makes at run time is given to its element as `data:`, a stylesheet as a `<style>`.
//
// The page's `fetch` and `XMLHttpRequest` of its own paths ask the handler, under the address the app knows.
//
// A document that is not the app's own (`answer-source.ts`) is never written so: `apart` says what the tab shows instead.

import type { ResourceType } from './web-request-filter.js'
import { guardMessages } from './apart-messages.js'
import { loadBundle, createPageHost, freshScript } from './page-hold.js'
import { createLinker, ENGINE_IMPORT, moduleToolkit, type EngineImport, type Linker, type Toolkit } from './esm-link.js'
import { sourceOf } from './answer-source.js'
import { pagePolicy, policiesOf, sandboxOf } from './page-policy.js'
import { holdScripts } from './held-script.js'
import { meetsIntegrity } from './integrity.js'
import { netErrorCode } from './protocol-callbacks.js'
import { openToSchemes, type SchemeRealm } from './scheme-fetch.js'
import { srcsetCandidates, srcsetOf } from './srcset.js'
import { typeOfPath } from './file-response.js'
import type { SchemeTable } from './protocol.js'
import { HELD_KIND_ATTRIBUTE, RUNTIME_GLOBAL, type BootEnv, type BootStep, type RealmGlobal, type RuntimeEnv } from './seams.js'
import { installPageRequire } from './require.js'
import type { IsolatedDocument } from './isolated-page.js'
import { APP_ADDRESS, type PageWindow } from './window-load.js'

/** A served document the tab is about to put in a frame. */
export interface ServedDocument {
  readonly url: string
  readonly status: number
  readonly statusText: string
  /** Puts the document in `frame`, which has loaded its empty document, and boots it. */
  readonly write: (frame: HTMLIFrameElement) => Promise<void>
  /** Hears the frame's navigations from here on; `go` is given the app's address of one the frame must not do itself, and what it sends where a form posts. */
  readonly watch: (frame: HTMLIFrameElement, go: (address: string, posted?: PostedForm) => void) => void
  /** Present where the document is not the app's own (`answer-source.ts`), and `write` is then never called: the site it came from, or the document to show apart from the app. */
  readonly apart?: { readonly site: string } | IsolatedDocument
}

/** A form posted to an address of the scheme, as the request the handler is asked with. */
export interface PostedForm {
  readonly method: 'POST'
  readonly body: URLSearchParams | FormData | Blob
}

export interface ServedPages {
  /** Rejects as Electron's `loadURL` does when the handler answers no document. */
  load: (url: string, schemes: SchemeTable, posted?: PostedForm) => Promise<ServedDocument>
}

const STATUS_TEXT: Readonly<Record<number, string>> = {
  200: 'OK', 201: 'Created', 204: 'No Content', 403: 'Forbidden', 404: 'Not Found', 500: 'Internal Server Error', 503: 'Service Unavailable'
}
const RESOURCES = 'img[src], img[srcset], source[src], source[srcset], video[src], video[poster], audio[src], track[src], input[type=image][src], link[href]'

/** The kind of request an element of a served document makes, as a `webRequest` filter names it. */
function kindOf (element: Element): ResourceType {
  const tag = element.localName
  if (tag === 'link') return /(^|\s)stylesheet(\s|$)/i.test(element.getAttribute('rel') ?? '') ? 'stylesheet' : 'image'
  return tag === 'video' || tag === 'audio' || tag === 'source' || tag === 'track' ? 'media' : 'image'
}

/** What Electron's `loadURL` rejects with, and what `did-fail-load` is told. */
function loadError (url: string, error: unknown): Error {
  const name = /net::(ERR_\w+)/.exec((error as { message?: string } | null)?.message ?? '')?.[1] ?? 'ERR_UNEXPECTED'
  const errno = netErrorCode(name)
  return Object.assign(new Error(`${name} (${String(errno)}) loading '${url}'`), { errno, code: name, url })
}

const sameBytes = (one: Uint8Array, two: Uint8Array): boolean => one.length === two.length && one.every((byte, at) => byte === two[at])

function dataUrl (bytes: Uint8Array, type: string): string {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return `data:${type.split(';')[0] ?? ''};base64,${btoa(text)}`
}

/** The body a form of `kind` (its `enctype`) sends for `fields`: a file goes by its name alone unless the form is multipart. */
export function postedForm (fields: FormData, kind: string): PostedForm {
  if (kind === 'multipart/form-data') return { method: 'POST', body: fields }
  const pairs = Array.from(fields.entries(), ([name, value]): [string, string] => [name, typeof value === 'string' ? value : value.name])
  if (kind !== 'text/plain') return { method: 'POST', body: new URLSearchParams(pairs) }
  return { method: 'POST', body: new Blob([pairs.map(([name, value]) => `${name}=${value}\r\n`).join('')], { type: 'text/plain' }) }
}

/** The `enctype` of the form a navigation comes from: `source` is its submit button, or the form where no button was pressed. */
function enctypeOf (source: { form?: { enctype?: string } | null, enctype?: string, formEnctype?: string } | null | undefined): string {
  // A button with no `formenctype` answers the empty string, and the form's own then holds.
  const button = source?.formEnctype ?? ''
  return button !== '' ? button : (source?.form ?? source)?.enctype ?? 'application/x-www-form-urlencoded'
}

/** Set by `web-contents-events.ts` on a `navigate` event main's listeners refused. */
const NAVIGATION_REFUSED = Symbol.for('orivon.electron.navigationRefused')

/** `env` is the tab's: its realm, its config and its `orivon`. */
export function createServedPages (env: RuntimeEnv, identity: BootStep): ServedPages {
  const tab = env.global
  const config = env.config

  const load = async (address: string, schemes: SchemeTable, posted?: PostedForm): Promise<ServedDocument> => {
    const url = new URL(address)
    let answer: Response
    try { answer = await schemes.serve(new Request(address, posted), 'mainFrame') } catch (error) { throw loadError(address, error) }
    const source = sourceOf(address, answer)
    const at = new URL(answer.url === '' ? address : answer.url)
    const said = { url: at.href, status: answer.status, statusText: answer.statusText === '' ? STATUS_TEXT[answer.status] ?? '' : answer.statusText }
    if (source.site !== undefined) {
      await answer.body?.cancel().catch(() => {})
      return { ...said, write: async () => {}, watch: () => {}, apart: { site: source.site } }
    }
    // The handler's header, which no browser applies to what the shim writes (`page-policy.ts`). A `sandbox` there gives
    // the document an origin of its own, as it does in Electron.
    const header = answer.headers.get('content-security-policy')
    const sandbox = sandboxOf(header)
    const ownDocument = source.own && (sandbox === undefined || sandbox.includes('allow-same-origin'))
    const scripts = sandbox === undefined || sandbox.includes('allow-scripts')
    const html = await answer.text().catch((error: unknown) => { throw loadError(address, error) })
    const site = new URL(tab.location?.href ?? '').origin
    const appOrigin = `${at.protocol}//${at.host}`
    // An address of a host alone (`app://-`) has no path: it is the root.
    const toSite = (given: URL): string => (given.pathname || '/') + given.search + given.hash
    const toApp = (href: string): string => {
      const given = new URL(href)
      return given.origin === site ? appOrigin + toSite(given) : given.href
    }
    const first = config?.pages[0]?.path.replace(/^(\.?\/)+/, '') ?? ''
    const folder = first.includes('/') ? `/${first.slice(0, first.lastIndexOf('/'))}` : ''
    const fetchSite = async (path: string): Promise<Uint8Array | undefined> => {
      try {
        const found = await (tab as unknown as { fetch: typeof fetch }).fetch(site + path)
        return found.ok ? new Uint8Array(await found.arrayBuffer()) : undefined
      } catch { return undefined }
    }

    /** What an address of the document names: a file of the site with the same bytes, or bytes the handler made. */
    const resolve = async (value: string, base: URL, type: ResourceType): Promise<{ path: string } | { bytes: Uint8Array, type: string } | undefined> => {
      let to: URL
      try { to = new URL(value, base) } catch { return undefined }
      if (!schemes.handles(to)) return undefined
      // A page apart from the app reads what it is given here, so it is given its own address's alone.
      if (!ownDocument && (to.protocol !== at.protocol || to.host !== at.host)) return undefined
      let left = false
      const given = await schemes.serve(new Request(to.href), type, undefined, { moved: (next) => { left ||= next.protocol !== at.protocol || next.host !== at.host } })
      if (!given.ok || (!ownDocument && left)) return undefined
      const bytes = new Uint8Array(await given.arrayBuffer())
      // A frame apart from the app is given the bytes: it may not read the site's files.
      for (const path of ownDocument ? new Set([to.pathname, folder + to.pathname]) : []) {
        const found = await fetchSite(path)
        if (found !== undefined && sameBytes(found, bytes)) return { path: path + to.search + to.hash }
      }
      return { bytes, type: given.headers.get('content-type') ?? typeOfPath(to.pathname) }
    }
    const addressOf = async (value: string, base: URL, type: ResourceType = 'image'): Promise<string> => {
      const found = await resolve(value, base, type).catch(() => undefined)
      if (found === undefined) return value
      return 'path' in found ? found.path : dataUrl(found.bytes, found.type)
    }
    const rewriteCss = async (text: string, base: URL): Promise<string> => {
      const found = [...text.matchAll(/url\(\s*(['"]?)(?!data:|#)([^'")]+)\1\s*\)/g)]
      const addresses = await Promise.all(found.map(async (match) => await addressOf(match[2] ?? '', base)))
      let index = 0
      // The document is parsed again as it is written into the frame, where this text would end its `<style>`.
      return text.replace(/url\(\s*(['"]?)(?!data:|#)([^'")]+)\1\s*\)/g, () => `url("${addresses[index++] ?? ''}")`).replace(/<\/(style)/gi, '<\\/$1')
    }

    const Parser = (tab as unknown as { DOMParser: typeof DOMParser }).DOMParser
    const parsed = new Parser().parseFromString(html, 'text/html')
    const declared = parsed.querySelector('base[href]')?.getAttribute('href')
    const base = declared === null || declared === undefined ? at : new URL(declared, at)
    // In a frame apart from the app the scripts are held as that frame is made (`isolated-page.ts`).
    if (ownDocument) holdScripts(parsed)
    const policy = pagePolicy(policiesOf(parsed, header), at.href)
    await Promise.all(Array.from(parsed.querySelectorAll(RESOURCES), async (element) => {
      const tag = element.localName
      for (const name of ['src', 'poster', 'href', 'srcset']) {
        const value = element.getAttribute(name)
        if (value === null || (name === 'href') !== (tag === 'link')) continue
        if (name === 'srcset') {
          const candidates = srcsetCandidates(value)
          const given = await Promise.all(candidates.map(async ({ url, rest }) => ({ url: await addressOf(url, base, kindOf(element)), rest })))
          if (given.some((candidate, at) => candidate.url !== candidates[at]?.url)) element.setAttribute(name, srcsetOf(given))
          continue
        }
        const found = await resolve(value, base, name === 'poster' ? 'image' : kindOf(element)).catch(() => undefined)
        if (found === undefined) continue
        if ('path' in found) element.setAttribute(name, found.path)
        else if (tag === 'link' && /(^|\s)stylesheet(\s|$)/i.test(element.getAttribute('rel') ?? '')) {
          if (!await meetsIntegrity(element.getAttribute('integrity'), found.bytes)) continue
          const style = parsed.createElement('style')
          style.textContent = await rewriteCss(new TextDecoder().decode(found.bytes), new URL(value, base))
          element.replaceWith(style)
        } else element.setAttribute(name, dataUrl(found.bytes, found.type))
      }
    }))
    await Promise.all(Array.from(parsed.querySelectorAll('style'), async (style) => { style.textContent = await rewriteCss(style.textContent ?? '', base) }))
    const doctype = parsed.doctype === null ? '' : '<!doctype html>'
    const text = doctype + parsed.documentElement.outerHTML

    /** The frame's modules that are not files of the site, or `undefined` in a runtime that rewrites none. */
    const linkers = new WeakMap<PageWindow, { toolkit: Toolkit, linker: Linker } | undefined>()
    const modulesOf = (frame: PageWindow): { toolkit: Toolkit, linker: Linker } | undefined => {
      if (linkers.has(frame)) return linkers.get(frame)
      const view = frame as unknown as { eval: (code: string) => unknown }
      const toolkit = moduleToolkit((frame as unknown as RealmGlobal)[RUNTIME_GLOBAL]?.runtime?.require('module'))
      const native = view.eval(ENGINE_IMPORT) as EngineImport
      const made = toolkit === undefined ? undefined : {
        toolkit,
        linker: createLinker(toolkit, {
          evaluate: (code) => view.eval(code),
          // A file of the site with the same bytes is the module the page's own tags load.
          outside: async (url, type) => {
            const to = new URL(url)
            if (!schemes.handles(to)) return await native(url, type)
            const found = await resolve(url, to, 'script').catch(() => undefined)
            return found !== undefined && 'path' in found ? await native(found.path, type) : undefined
          },
          read: async (url) => {
            const given = await schemes.serve(new Request(url), 'script')
            return given.ok ? await given.text() : undefined
          }
        })
      }
      linkers.set(frame, made)
      return made
    }

    /** Runs one held script of the frame's document, and resolves once it has run or failed. */
    let imported = 0
    const runScript = (frame: PageWindow) => async (held: HTMLScriptElement): Promise<void> => {
      const view = frame as unknown as Window & typeof globalThis
      const document = view.document
      const module = held.getAttribute(HELD_KIND_ATTRIBUTE) === 'module'
      if (!scripts || (!module && held.hasAttribute('nomodule'))) return
      const nonce = held.nonce || held.getAttribute('nonce') || ''
      const src = held.getAttribute('src')
      const fire = (type: 'load' | 'error'): void => { held.dispatchEvent(new view.Event(type)) }
      const insert = async (): Promise<void> => {
        const fresh = freshScript(document, held)
        const ran = new Promise<void>((resolve) => {
          for (const type of ['load', 'error']) fresh.addEventListener(type, () => { resolve() }, { once: true })
        })
        held.replaceWith(fresh)
        await ran
      }
      const evaluate = async (code: string, name: string, address: string): Promise<void> => {
        const modules = modulesOf(frame)
        if (module) {
          if (modules === undefined) throw new Error(`${name} is a module the handler makes at run time, and this runtime runs none.`)
          await modules.linker.run(code, address)
          return
        }
        // A classic script's `import()` of a relative address means the handler's, not the site's.
        const rewritten = modules?.toolkit.rewriteDynamicImports(code)
        let script = code
        if (modules !== undefined && rewritten !== undefined) {
          const call = `__ovImport${++imported}`
          ;(view as unknown as Record<string, unknown>)[call] = async (specifier: unknown, options?: unknown) => await modules.linker.import(specifier, address, options)
          script = rewritten.replaceAll('__ovImport', call)
        }
        Object.defineProperty(document, 'currentScript', { configurable: true, get: () => held })
        try {
          view.eval(`${script}\n//# sourceURL=${name}`)
        } finally { delete (document as { currentScript?: unknown }).currentScript }
      }
      try {
        if (src === null) {
          if (!await policy.inline(nonce, held.textContent ?? '')) {
            view.console?.warn('Refused to run an inline script: it violates the Content Security Policy of the page.')
            return
          }
          await evaluate(held.textContent ?? '', `${toApp(view.location.href)}#inline`, base.href)
          return
        }
        const to = new URL(src, base)
        if (!policy.external(to, nonce, held.getAttribute('integrity'))) {
          view.console?.warn(`Refused to load the script '${to.href}': it violates the Content Security Policy of the page.`)
          fire('error')
          return
        }
        if (!schemes.handles(to)) {
          await insert()
          return
        }
        const found = await resolve(src, base, 'script')
        if (found === undefined) {
          fire('error')
        } else if ('path' in found) {
          held.setAttribute('src', found.path)
          await insert()
        } else if (!await meetsIntegrity(held.getAttribute('integrity'), found.bytes)) {
          fire('error')
        } else {
          await evaluate(new TextDecoder().decode(found.bytes), to.href, to.href)
          fire('load')
        }
      } catch (error) {
        env.report(error)
        fire('error')
      }
    }

    const excluded = new URL(config?.runtime ?? '', `${site}/`).pathname.replace(/[^/]*$/, '')
    const own = (to: URL): boolean => to.origin === site && !to.pathname.startsWith('/orivon') && !(excluded !== '/' && to.pathname.startsWith(excluded))
    const mapped: SchemeTable = {
      handles: (to) => own(to) || schemes.handles(to),
      serve: async (request, type, trip) => {
        const to = new URL(request.url)
        return await schemes.serve(own(to) ? new Request(toApp(to.href), request) : request, type, trip)
      },
      onFirst: schemes.onFirst
    }

    const write = async (element: HTMLIFrameElement): Promise<void> => {
      const frame = element.contentWindow as unknown as PageWindow & Record<PropertyKey, unknown>
      const document = frame.document as Document
      document.open()
      guardMessages(frame)
      frame.history?.replaceState(null, '', toSite(at))
      const NativeXhr = (frame as unknown as SchemeRealm).XMLHttpRequest
      openToSchemes(frame as unknown as SchemeRealm, mapped, {
        // A file of the site at that path is the browser's to start a worker of; asked at once, since a `Worker` is made at once.
        takes: (to) => {
          if (!mapped.handles(to)) return false
          // Another site's worker is refused by the browser, whoever answers for that site.
          if (to.origin !== site) return !/^https?:$/.test(to.protocol)
          if (NativeXhr === undefined) return true
          const asked = new NativeXhr()
          asked.open('GET', to.href, false)
          try { asked.send() } catch { return true }
          return asked.status !== 200
        },
        find: async (to) => {
          const found = await resolve(toApp(to.href), at, 'script')
          if (found === undefined) return undefined
          return 'path' in found ? { path: site + found.path } : { text: new TextDecoder().decode(found.bytes) }
        }
      })
      frame[APP_ADDRESS] = toApp
      document.write(text)
      document.close()
      if (config === null) return
      const base = { orivon: env.orivon, config, global: frame as unknown as RealmGlobal, task: env.task, report: env.report }
      const page = createPageHost(base, { runScript: runScript(frame) })
      const booted: BootEnv = { ...base, page }
      ;(frame as unknown as RealmGlobal)[RUNTIME_GLOBAL] = { env: booted, runtime: null }
      await loadBundle(frame as unknown as RealmGlobal, { url: config.runtime, format: 'iife' })
      const runtime = (frame as unknown as RealmGlobal)[RUNTIME_GLOBAL]?.runtime
      if (runtime === undefined || runtime === null) throw new Error(`${config.runtime} was evaluated in a served page and left no runtime.`)
      await identity(booted)
      if (config.pages[0]?.require === true) installPageRequire(frame as unknown as RealmGlobal, runtime)
    }

    const watch: ServedDocument['watch'] = (element, go) => {
      const navigation = (element.contentWindow as unknown as { navigation?: EventTarget } | null)?.navigation
      navigation?.addEventListener('navigate', (event) => {
        const asked = event as Event & { destination: { url: string, sameDocument: boolean }, hashChange: boolean, downloadRequest: string | null, formData?: FormData | null, sourceElement?: Parameters<typeof enctypeOf>[0] }
        if (asked.defaultPrevented || asked.destination.sameDocument || asked.hashChange || asked.downloadRequest !== null) return
        const to = new URL(asked.destination.url)
        if (to.origin !== site && !schemes.handles(to)) return
        asked.preventDefault()
        const posted = asked.formData == null ? undefined : postedForm(asked.formData, enctypeOf(asked.sourceElement))
        // In a task: a listener of `will-navigate` added after this one is asked first.
        env.task(() => { if ((asked as unknown as Record<symbol, unknown>)[NAVIGATION_REFUSED] !== true) go(toApp(to.href), posted) })
      })
    }

    const apart = ownDocument ? undefined : { html: text, address: at.href, base: at.href, origin: appOrigin, policy: header, scripts }
    return { ...said, write, watch, ...(apart === undefined ? {} : { apart }) }
  }

  return { load }
}
