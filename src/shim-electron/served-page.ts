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
// The document of a `data:` address is given here as its text (`TextDocument`), and booted the same way: with no handler
// to ask, only its inline scripts are evaluated, and its address is the one main gave.

import { loadBundle, createPageHost, freshScript } from './page-hold.js'
import { createLinker, moduleToolkit, type Linker, type Toolkit } from './esm-link.js'
import { netErrorCode } from './protocol-callbacks.js'
import { openToSchemes, type SchemeRealm } from './scheme-fetch.js'
import { typeOfPath } from './file-response.js'
import type { SchemeTable } from './protocol.js'
import { HELD_KIND_ATTRIBUTE, HELD_SCRIPT_TYPE, RUNTIME_GLOBAL, type BootEnv, type BootStep, type RealmGlobal, type RuntimeEnv } from './seams.js'
import { installPageRequire } from './require.js'
import { APP_ADDRESS, type PageWindow } from './window-load.js'

/** A served document the tab is about to put in a frame. */
export interface ServedDocument {
  readonly url: string
  readonly status: number
  readonly statusText: string
  /** Puts the document in `frame`, which has loaded its empty document, and boots it. */
  readonly write: (frame: HTMLIFrameElement) => Promise<void>
  /** Hears the frame's navigations from here on; `go` is given the app's address of one the frame must not do itself. */
  readonly watch: (frame: HTMLIFrameElement, go: (address: string) => void) => void
}

/** The document of a `data:` address: its HTML, what its relative addresses resolve against, whether its scripts have `require`, and whether the app's preload runs before them. */
export interface TextDocument {
  readonly html: string
  readonly base: string | undefined
  readonly node: boolean
  readonly preload: boolean
}

export interface ServedPages {
  /** Rejects as Electron's `loadURL` does when the handler answers no document. With `text`, no handler is asked. */
  load: (url: string, schemes: SchemeTable, text?: TextDocument) => Promise<ServedDocument>
}

/** The schemes of a page no handler serves. */
export const NO_SCHEMES: SchemeTable = { handles: () => false, serve: async () => Response.error(), onFirst: () => {} }

const STATUS_TEXT: Readonly<Record<number, string>> = {
  200: 'OK', 201: 'Created', 204: 'No Content', 403: 'Forbidden', 404: 'Not Found', 500: 'Internal Server Error', 503: 'Service Unavailable'
}
const RUNNABLE = /^(|text\/javascript|application\/javascript|module)$/i
const RESOURCES = 'img[src], img[srcset], source[src], source[srcset], video[src], video[poster], audio[src], track[src], input[type=image][src], link[href]'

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

/** `env` is the tab's: its realm, its config and its `orivon`. */
export function createServedPages (env: RuntimeEnv, identity: BootStep): ServedPages {
  const tab = env.global
  const config = env.config

  const load = async (address: string, schemes: SchemeTable, written?: TextDocument): Promise<ServedDocument> => {
    let answer: { readonly url: string, readonly status: number, readonly statusText: string } = { url: '', status: 200, statusText: 'OK' }
    let html = written?.html ?? ''
    if (written === undefined) {
      try {
        const given = await schemes.serve(new Request(address))
        html = await given.text()
        answer = given
      } catch (error) { throw loadError(address, error) }
    }
    const at = new URL(written === undefined ? (answer.url === '' ? address : answer.url) : written.base ?? '/', tab.location?.href)
    const site = new URL(tab.location?.href ?? '').origin
    const appOrigin = `${at.protocol}//${at.host}`
    // An address of a host alone (`app://-`) has no path: it is the root.
    const toSite = (given: URL): string => (given.pathname || '/') + given.search + given.hash
    const toApp = (href: string): string => {
      const given = new URL(href)
      // The frame of a `data:` document shows the tab's address: what names it is the document itself, reloaded.
      if (written !== undefined) return given.href.replace(/#.*$/s, '') === tab.location?.href.replace(/#.*$/s, '') ? address : given.href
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
    const resolve = async (value: string, base: URL): Promise<{ path: string } | { bytes: Uint8Array, type: string } | undefined> => {
      let to: URL
      try { to = new URL(value, base) } catch { return undefined }
      if (!schemes.handles(to)) return undefined
      const given = await schemes.serve(new Request(to.href))
      if (!given.ok) return undefined
      const bytes = new Uint8Array(await given.arrayBuffer())
      for (const path of new Set([to.pathname, folder + to.pathname])) {
        const found = await fetchSite(path)
        if (found !== undefined && sameBytes(found, bytes)) return { path: path + to.search + to.hash }
      }
      return { bytes, type: given.headers.get('content-type') ?? typeOfPath(to.pathname) }
    }
    const addressOf = async (value: string, base: URL): Promise<string> => {
      const found = await resolve(value, base).catch(() => undefined)
      if (found === undefined) return value
      return 'path' in found ? found.path : dataUrl(found.bytes, found.type)
    }
    const rewriteCss = async (text: string, base: URL): Promise<string> => {
      const found = [...text.matchAll(/url\(\s*(['"]?)(?!data:|#)([^'")]+)\1\s*\)/g)]
      const addresses = await Promise.all(found.map(async (match) => await addressOf(match[2] ?? '', base)))
      let index = 0
      return text.replace(/url\(\s*(['"]?)(?!data:|#)([^'")]+)\1\s*\)/g, () => `url("${addresses[index++] ?? ''}")`)
    }

    const Parser = (tab as unknown as { DOMParser: typeof DOMParser }).DOMParser
    const parsed = new Parser().parseFromString(html, 'text/html')
    let declared = parsed.querySelector('base[href]')?.getAttribute('href')
    if (written?.base !== undefined && (declared === null || declared === undefined)) {
      const element = parsed.createElement('base')
      element.setAttribute('href', declared = written.base)
      parsed.head.prepend(element)
    }
    const base = declared === null || declared === undefined ? at : new URL(declared, at)
    for (const script of Array.from(parsed.querySelectorAll('script'))) {
      const type = (script.getAttribute('type') ?? '').trim()
      if (!RUNNABLE.test(type)) continue
      script.setAttribute(HELD_KIND_ATTRIBUTE, type.toLowerCase() === 'module' ? 'module' : 'classic')
      script.setAttribute('type', HELD_SCRIPT_TYPE)
    }
    await Promise.all(Array.from(parsed.querySelectorAll(RESOURCES), async (element) => {
      const tag = element.localName
      for (const name of ['src', 'poster', 'href', 'srcset']) {
        const value = element.getAttribute(name)
        if (value === null || (name === 'href') !== (tag === 'link')) continue
        if (name === 'srcset') {
          const parts = await Promise.all(value.split(',').map(async (part) => {
            const [one = '', ...rest] = part.trim().split(/\s+/)
            return [await addressOf(one, base), ...rest].join(' ')
          }))
          element.setAttribute(name, parts.join(', '))
          continue
        }
        const found = await resolve(value, base).catch(() => undefined)
        if (found === undefined) continue
        if ('path' in found) element.setAttribute(name, found.path)
        else if (tag === 'link' && /(^|\s)stylesheet(\s|$)/i.test(element.getAttribute('rel') ?? '')) {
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
      const native = (address: string): Promise<Record<string, unknown>> =>
        (view.eval('(function (address) { return import(address) })') as (address: string) => Promise<Record<string, unknown>>)(address)
      const made = toolkit === undefined ? undefined : {
        toolkit,
        linker: createLinker(toolkit, {
          evaluate: (code) => view.eval(code),
          // A file of the site with the same bytes is the module the page's own tags load.
          outside: async (url) => {
            const to = new URL(url)
            if (!schemes.handles(to)) return await native(url)
            const found = await resolve(url, to).catch(() => undefined)
            return found !== undefined && 'path' in found ? await native(found.path) : undefined
          },
          read: async (url) => {
            const given = await schemes.serve(new Request(url))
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
      if (!module && held.hasAttribute('nomodule')) return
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
          await evaluate(held.textContent ?? '', written === undefined ? `${toApp(view.location.href)}#inline` : 'data:text/html', base.href)
          return
        }
        const to = new URL(src, base)
        if (!schemes.handles(to)) {
          await insert()
          return
        }
        const found = await resolve(src, base)
        if (found === undefined) {
          fire('error')
        } else if ('path' in found) {
          held.setAttribute('src', found.path)
          await insert()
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
      serve: async (request) => {
        const to = new URL(request.url)
        return await schemes.serve(own(to) ? new Request(toApp(to.href), request) : request)
      },
      onFirst: schemes.onFirst
    }

    const write = async (element: HTMLIFrameElement): Promise<void> => {
      const frame = element.contentWindow as unknown as PageWindow & Record<PropertyKey, unknown>
      const document = frame.document as Document
      document.open()
      if (written === undefined) {
        frame.history?.replaceState(null, '', toSite(at))
        openToSchemes(frame as unknown as SchemeRealm, mapped)
      }
      frame[APP_ADDRESS] = toApp
      document.write(text)
      document.close()
      if (config === null) return
      const base = { orivon: env.orivon, config: written === undefined || written.preload ? config : { ...config, preload: null }, global: frame as unknown as RealmGlobal, task: env.task, report: env.report }
      const page = createPageHost(base, { runScript: runScript(frame) })
      const booted: BootEnv = { ...base, page }
      ;(frame as unknown as RealmGlobal)[RUNTIME_GLOBAL] = { env: booted, runtime: null }
      await loadBundle(frame as unknown as RealmGlobal, { url: config.runtime, format: 'iife' })
      const runtime = (frame as unknown as RealmGlobal)[RUNTIME_GLOBAL]?.runtime
      if (runtime === undefined || runtime === null) throw new Error(`${config.runtime} was evaluated in a served page and left no runtime.`)
      await identity(booted)
      if (written === undefined ? config.pages[0]?.require === true : written.node) installPageRequire(frame as unknown as RealmGlobal, runtime)
    }

    const watch = (element: HTMLIFrameElement, go: (address: string) => void): void => {
      const navigation = (element.contentWindow as unknown as { navigation?: EventTarget } | null)?.navigation
      navigation?.addEventListener('navigate', (event) => {
        const asked = event as Event & { destination: { url: string, sameDocument: boolean }, hashChange: boolean, downloadRequest: string | null }
        if (asked.defaultPrevented || asked.destination.sameDocument || asked.hashChange || asked.downloadRequest !== null) return
        const to = new URL(asked.destination.url)
        if (to.origin !== site && !schemes.handles(to)) return
        asked.preventDefault()
        env.task(() => { go(toApp(to.href)) })
      })
    }

    return { url: written === undefined ? at.href : address, status: answer.status, statusText: answer.statusText === '' ? STATUS_TEXT[answer.status] ?? '' : answer.statusText, write, watch }
  }

  return { load }
}
