// The elements of a page that load an address the browser cannot: one of a scheme the app serves, or another origin's
// address a `session.webRequest` listener hears. The shim asks for it (`load`), makes a `blob:` address of the answer and
// gives the element that, while the element still reads the address the page wrote. A file the site serves keeps the
// site's own address, which answers ranges, so a long video streams.
//
// A `blob:` address has the Web3site's origin, for a frame's document and for whoever opens it, so only what is the app's
// own (`answer-source.ts`) is given so, and what is no document. A document an http or https handler makes, or another
// site's bytes under a scheme of the app, is given as `data:` in a frame sandboxed without `allow-same-origin`, which
// keeps the app out of its reach; another site's answer to its own http or https address is left to the browser, which
// loads the address itself. An `<embed>` cannot be sandboxed, so it is given only what is no document.
//
// Seen: the `src`, `href`, `poster` and `srcset` properties, `setAttribute`, and the markup the page parses or
// writes. Not seen: a stylesheet's `url()`, a navigation (`<a href>`, a form), a worker's script.
//
// An address is taken off its element in the task that wrote it, before the browser asks for it: from a property, from
// `setAttribute`, and from markup a script writes or clones. The browser's parser asks for what the page's own file names
// as it reads it, before any script sees the element. Such an element is not loaded again: the listener is asked, and one
// it cancels is taken away. A script held for the page host is left to it: it is asked for as it is put in the page.

import { isNotTheBrowsers } from './client-fetch.js'
import { givenApart, inertType, sourceOf } from './answer-source.js'
import { servedPath } from './file-response.js'
import { sandboxOf } from './page-policy.js'
import { markOf, setMark } from './realm-mark.js'
import type { ResourceType } from './web-request-filter.js'
import { srcsetCandidates, srcsetOf } from './srcset.js'

export interface ElementDeps {
  /** Whether the shim loads `url` for an element of this kind. */
  readonly wants: (url: URL, type: ResourceType) => boolean
  /** The address the app knows this page by, whose scheme and host are the ones a framed document may share. */
  readonly home: () => string | undefined
  readonly load: (url: URL, type: ResourceType) => Promise<Response>
  /** The address the browser loads itself in place of the shim, as the frame of another site; `undefined` where the shim loads `url`. Rejects where the app stops it. */
  readonly goes?: ((url: URL, type: ResourceType) => Promise<URL | undefined>) | undefined
  /** For an address the browser can load too, and the app only hears of: the address the app says it goes to, `url` where it says nothing. Rejects where the app stops it. `undefined` where the app answers `url` itself. */
  readonly asks?: ((url: URL, type: ResourceType) => Promise<URL> | undefined) | undefined
}

export interface ElementRealm {
  readonly document?: Document | undefined
  readonly Element?: typeof Element | undefined
  readonly HTMLElement?: typeof HTMLElement | undefined
  readonly MutationObserver?: typeof MutationObserver | undefined
  readonly Node?: typeof Node | undefined
  readonly Document?: typeof Document | undefined
  readonly ShadowRoot?: typeof ShadowRoot | undefined
  readonly URL?: typeof URL | undefined
  readonly Event?: typeof Event | undefined
  readonly [name: string]: unknown
}

/** The attributes an element loads from, by tag, with the kind of request each is. */
const LOADS: Readonly<Record<string, Readonly<Record<string, ResourceType>>>> = {
  img: { src: 'image', srcset: 'image' },
  video: { src: 'media', poster: 'image' },
  audio: { src: 'media' },
  source: { src: 'media', srcset: 'image' },
  track: { src: 'media' },
  iframe: { src: 'subFrame' },
  script: { src: 'script' },
  link: { href: 'stylesheet' },
  embed: { src: 'object' },
  input: { src: 'image' }
}

const CLASSES: Readonly<Record<string, string>> = {
  img: 'HTMLImageElement', video: 'HTMLVideoElement', audio: 'HTMLMediaElement', source: 'HTMLSourceElement', track: 'HTMLTrackElement',
  iframe: 'HTMLIFrameElement', script: 'HTMLScriptElement', link: 'HTMLLinkElement', embed: 'HTMLEmbedElement', input: 'HTMLInputElement'
}

/** What a frame that is not the app's own may do, where the page gave it no `sandbox` of its own. */
const APART = 'allow-scripts allow-forms allow-modals allow-pointer-lock allow-downloads allow-presentation allow-orientation-lock'
/** The words of a frame's `sandbox` that let its document out of neither its origin nor its frame. A window it opens keeps the sandbox. */
const KEPT = new Set([...APART.split(' '), 'allow-popups'])
/** `tokens`, a frame's `sandbox`, with those words of it alone. */
const apartOf = (tokens: string | null): string => tokens === null ? APART : tokens.split(/\s+/).filter((token) => KEPT.has(token.toLowerCase())).join(' ')

const NAMES = ['src', 'srcset', 'href', 'poster']
const INSTALLED = Symbol('orivon.electron.schemeElements')

interface Held {
  /** What the page wrote, which every read answers. */
  readonly given: string
  blob?: string | undefined
  /** What the shim wrote to the attribute in its place. */
  wrote?: string | undefined
}

export function installSchemeElements (realm: ElementRealm, deps: ElementDeps): void {
  const { document, Element: ElementClass, MutationObserver: Observer } = realm
  if (document?.documentElement == null || ElementClass === undefined || Observer === undefined || markOf(realm, INSTALLED) !== undefined) return
  setMark(realm, INSTALLED)
  const PageURL = realm.URL ?? URL
  const PageEvent = realm.Event ?? Event
  const native = {
    set: ElementClass.prototype.setAttribute,
    get: ElementClass.prototype.getAttribute,
    remove: ElementClass.prototype.removeAttribute
  }
  const state = new WeakMap<Element, Map<string, Held>>()
  // A blob is kept while its element is.
  const collected = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry<string[]>((urls) => { for (const url of urls) PageURL.revokeObjectURL(url) }) : undefined
  const blobs = new WeakMap<Element, string[]>()

  const tagOf = (element: Element): string => element.localName
  const typeOf = (element: Element, name: string): ResourceType | undefined => {
    const type = LOADS[tagOf(element)]?.[name]
    if (type === 'stylesheet') return /(^|\s)(stylesheet)(\s|$)/i.test(native.get.call(element, 'rel') ?? '') ? type : 'image'
    return type
  }
  const resolve = (value: string): URL | undefined => { try { return new PageURL(value, document.baseURI) } catch { return undefined } }
  const wanted = (value: string, type: ResourceType): URL | undefined => {
    const url = resolve(value)
    return url !== undefined && url.protocol !== 'blob:' && url.protocol !== 'data:' && deps.wants(url, type) ? url : undefined
  }

  /** The frames whose document is kept apart from the page, with the `sandbox` the page gave each. */
  const apart = new WeakMap<Element, { sandbox: string | null, watch: MutationObserver }>()
  /** `allowed`: what the document's own `sandbox` header leaves it, where it has one. */
  const keepApart = (frame: Element, allowed?: readonly string[]): void => {
    const held = apart.get(frame)
    if (held !== undefined) return
    const narrowed = (tokens: string | null): string => allowed === undefined ? apartOf(tokens) : apartOf(tokens).split(' ').filter((token) => allowed.includes(token.toLowerCase())).join(' ')
    const sandbox = native.get.call(frame, 'sandbox')
    // What the page writes there later is taken the same way: a frame that loads again reads the attribute again.
    const watch = new Observer(() => {
      const now = native.get.call(frame, 'sandbox')
      const wanted = narrowed(now)
      if (now === wanted) return
      const entry = apart.get(frame)
      if (entry !== undefined) entry.sandbox = now
      native.set.call(frame, 'sandbox', wanted)
    })
    apart.set(frame, { sandbox, watch })
    native.set.call(frame, 'sandbox', narrowed(sandbox))
    watch.observe(frame, { attributes: true, attributeFilter: ['sandbox'] })
  }
  /** The frame is given another address: its `sandbox` is the page's again. */
  const letIn = (frame: Element): void => {
    const held = apart.get(frame)
    if (held === undefined) return
    held.watch.disconnect()
    apart.delete(frame)
    if (held.sandbox === null) native.remove.call(frame, 'sandbox')
    else native.set.call(frame, 'sandbox', held.sandbox)
  }

  /** The element no longer loads what the shim gave it for `name`. */
  const release = (element: Element, name: string): void => {
    const held = state.get(element)?.get(name)
    state.get(element)?.delete(name)
    if (held?.blob !== undefined) PageURL.revokeObjectURL(held.blob)
    // After its address is gone, so the document still shown cannot load itself again in the page's origin.
    if (name === 'src') letIn(element)
  }

  const sameApp = (address: string): boolean => {
    const home = resolve(deps.home() ?? '')
    const to = resolve(address)
    return home !== undefined && to !== undefined && home.protocol === to.protocol && home.host.toLowerCase() === to.host.toLowerCase()
  }

  /** The address to give the element for `url`: the site's own for a file it serves, else a `blob:` of the answer, or a `data:` of a document that is not the app's. `apart`: its document is not the app's own. */
  const addressFor = async (url: URL, type: ResourceType): Promise<{ address: string, blob: boolean, apart?: boolean, allowed?: readonly string[] | undefined }> => {
    const to = await deps.goes?.(url, type)
    if (to !== undefined) return to.href === url.href || !deps.wants(to, type) ? { address: to.href, blob: false } : await addressFor(to, type)
    const answer = await deps.load(url, type)
    if (!answer.ok && answer.status !== 0) throw new Error(`${String(answer.status)}`)
    const path = servedPath(answer)
    if (path !== undefined) {
      await answer.body?.cancel().catch(() => {})
      return { address: path.split('/').map(encodeURIComponent).join('/'), blob: false }
    }
    const source = sourceOf(url.href, answer)
    const { site } = source
    const framed = type === 'subFrame' || type === 'object'
    // A document of another scheme or host is of another origin in Electron, so it is not the app's to share its page's.
    // A `sandbox` header: the browser gives a `blob:` none of the answer's headers, so the frame says it.
    const allowed = framed ? sandboxOf(answer.headers.get('content-security-policy')) : undefined
    const own = source.own && (!framed || (sameApp(answer.url === '' ? url.href : answer.url) && (allowed === undefined || allowed.includes('allow-same-origin'))))
    if (own) return { address: PageURL.createObjectURL(await answer.blob()), blob: true }
    const frame = type === 'subFrame'
    if (frame || type === 'object') {
      if (site !== undefined && (url.protocol === 'http:' || url.protocol === 'https:')) {
        await answer.body?.cancel().catch(() => {})
        return { address: url.href, blob: false }
      }
      if (type === 'object' && !inertType(answer.headers.get('content-type'))) {
        await answer.body?.cancel().catch(() => {})
        throw new Error(`a document that is not the app's own cannot be embedded: '${url.href}'`)
      }
    }
    const given = await givenApart(answer, frame)
    return typeof given === 'string' ? { address: given, blob: false, apart: frame, allowed } : { address: PageURL.createObjectURL(given), blob: true }
  }

  const keep = (element: Element, address: string): void => {
    let list = blobs.get(element)
    if (list === undefined) {
      list = []
      blobs.set(element, list)
      collected?.register(element, list)
    }
    list.push(address)
  }

  /** A `<source>` given a new address is read again only when its media element is told to. */
  const reload = (element: Element): void => {
    const parent = element.parentElement as (HTMLMediaElement | null)
    if (tagOf(element) === 'source' && parent !== null && typeof parent.load === 'function') parent.load()
  }

  const fail = (element: Element): void => { element.dispatchEvent(new PageEvent('error')) }

  /** Starts loading what `value` names for `name`, and answers whether the shim took it. */
  const take = (element: Element, name: string, value: string): boolean => {
    const type = typeOf(element, name)
    if (type === undefined) return false
    const candidates = name === 'srcset' ? srcsetCandidates(value) : [{ url: value, rest: '' }]
    if (!candidates.some((candidate) => wanted(candidate.url, type) !== undefined)) return false
    const held: Held = { given: value }
    let map = state.get(element)
    if (map === undefined) { map = new Map(); state.set(element, map) }
    release(element, name)
    map.set(name, held)
    // Taken off in the same task as it was written, so the browser never tries it: no `error` for an unknown scheme.
    native.remove.call(element, name)
    void (async () => {
      try {
        const parts = await Promise.all(candidates.map(async (candidate) => {
          const url = wanted(candidate.url, type)
          if (url === undefined) return { address: candidate.url, rest: candidate.rest, apart: false, allowed: undefined }
          const { address, blob, apart, allowed } = await addressFor(url, type)
          if (blob) { keep(element, address); held.blob = address }
          return { address, rest: candidate.rest, apart, allowed }
        }))
        if (state.get(element)?.get(name) !== held) return
        for (const part of parts) if (part.apart === true) keepApart(element, part.allowed)
        held.wrote = srcsetOf(parts.map((part) => ({ url: part.address, rest: part.rest })))
        native.set.call(element, name, held.wrote)
        reload(element)
      } catch (error) {
        if (state.get(element)?.get(name) !== held) return
        // A request the manifest refused at the address the element names loads as the browser loads it; the rest fail,
        // one a proxy or a hook had sent another way among them.
        if ((error as { cause?: { code?: unknown } } | null)?.cause?.code === 'EACCES' && !isNotTheBrowsers(error)) native.set.call(element, name, value)
        else fail(element)
      }
    })()
    return true
  }

  /** Writes `value` to the attribute, taking it over where the shim loads it. */
  const write = (element: Element, name: string, value: string): void => {
    if (take(element, name, value)) return
    release(element, name)
    native.set.call(element, name, value)
  }

  const lower = (name: unknown): string => String(name).toLowerCase()
  const methods: PropertyDescriptorMap = {
    setAttribute: {
      configurable: true,
      writable: true,
      value: function (this: Element, name: string, value: unknown): void {
        if (NAMES.includes(lower(name)) && typeOf(this, lower(name)) !== undefined) write(this, lower(name), String(value))
        else native.set.call(this, name, value as string)
      }
    },
    getAttribute: {
      configurable: true,
      writable: true,
      value: function (this: Element, name: string): string | null { return state.get(this)?.get(lower(name))?.given ?? native.get.call(this, name) }
    },
    removeAttribute: {
      configurable: true,
      writable: true,
      value: function (this: Element, name: string): void {
        release(this, lower(name))
        native.remove.call(this, name)
      }
    }
  }
  // orivon:locked-global -- `Element.prototype` of the page's realm; `methods` above holds only configurable, writable methods
  Object.defineProperties(ElementClass.prototype, methods)

  for (const [tag, loads] of Object.entries(LOADS)) {
    const prototype = (realm[CLASSES[tag] ?? ''] as { prototype?: object } | undefined)?.prototype
    if (prototype === undefined) continue
    for (const name of Object.keys(loads)) {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name)
      if (descriptor?.set === undefined || descriptor.get === undefined) continue
      const { get, set } = descriptor
      // orivon:locked-global -- the page's own element prototype, its accessor wrapped and left configurable as it was
      Object.defineProperty(prototype, name, {
        ...descriptor,
        get (this: Element): unknown { return state.get(this)?.get(name)?.given ?? get.call(this) },
        set (this: Element, value: unknown) {
          if (!take(this, name, String(value))) {
            release(this, name)
            set.call(this, value)
          }
        }
      })
    }
  }

  /** The browser has begun to load what `value` names: the app is asked, and what it stops is taken off the element. Answers whether that is all there is to do. */
  const ask = (element: Element, name: string, value: string): boolean => {
    const type = typeOf(element, name)
    const url = type === undefined || name === 'srcset' ? undefined : wanted(value, type)
    const answer = type === undefined || url === undefined ? undefined : deps.asks?.(url, type)
    if (url === undefined || answer === undefined) return false
    const held: Held = { given: value }
    const map = state.get(element) ?? new Map<string, Held>()
    state.set(element, map)
    map.set(name, held)
    const mine = (): boolean => map.get(name) === held && native.get.call(element, name) === value
    answer.then((to) => {
      if (to.href === url.href || !mine() || type === 'script') return
      held.wrote = to.href
      native.set.call(element, name, to.href)
      reload(element)
    }, () => {
      // A script of the parser's has run by now, or runs whatever its element reads.
      if (!mine() || type === 'script') return
      // A frame that lost its address keeps the document it was given.
      if (type === 'subFrame') {
        held.wrote = 'about:blank'
        native.set.call(element, name, held.wrote)
      } else native.remove.call(element, name)
      fail(element)
    })
    return true
  }

  const HELD_BACK = /^orivon\/held$/i
  /** `parsed`: the browser's parser made the element, and asks for what it names. A frame begins to load as it is put in the page, whoever did. */
  const seen = (element: Element, parsed: boolean): void => {
    const begun = parsed || tagOf(element) === 'iframe'
    if (tagOf(element) === 'script' && HELD_BACK.test(native.get.call(element, 'type') ?? '')) return
    for (const name of Object.keys(LOADS[tagOf(element)] ?? {})) {
      const value = native.get.call(element, name)
      const held = state.get(element)?.get(name)
      if (value === null || held?.given === value || held?.wrote === value) continue
      if (!begun || !ask(element, name, value)) take(element, name, value)
    }
  }
  const selector = NAMES.map((name) => `[${name}]`).join(',')
  const scan = (node: Node, parsed: boolean): void => {
    if (node.nodeType !== 1 && node.nodeType !== 11) return
    if (node.nodeType === 1) seen(node as Element, parsed)
    for (const inner of (node as Element | DocumentFragment).querySelectorAll(selector)) seen(inner, parsed)
  }

  // Markup a script writes, and copies it makes: seen in the same task, before an image is asked for.
  /** Wraps the setter `name` of `prototype`; `made` is what the markup is in once written. */
  const wrapMarkup = (prototype: object | undefined, name: string, made: (target: Element) => Node | null): void => {
    const descriptor = prototype === undefined ? undefined : Object.getOwnPropertyDescriptor(prototype, name)
    if (prototype === undefined || descriptor?.set === undefined) return
    const { set } = descriptor
    // orivon:locked-global -- the page's own element prototype, its accessor wrapped and left configurable as it was
    Object.defineProperty(prototype, name, {
      ...descriptor,
      set (this: Element, value: unknown) {
        const root = made(this)
        set.call(this, value)
        if (root !== null) scan(root, false)
      }
    })
  }
  wrapMarkup(ElementClass.prototype, 'innerHTML', (target) => target)
  wrapMarkup(realm.ShadowRoot?.prototype, 'innerHTML', (target) => target)
  wrapMarkup(ElementClass.prototype, 'outerHTML', (target) => target.parentNode)
  /** Wraps the method `name` of `prototype`; `made` is what it put or made markup in. */
  const wrapMethod = (prototype: object | undefined, name: string, made: (target: Element, result: unknown) => Node | null): void => {
    const own = prototype === undefined ? undefined : Object.getOwnPropertyDescriptor(prototype, name)
    const method = own?.value as ((...args: unknown[]) => unknown) | undefined
    if (prototype === undefined || typeof method !== 'function') return
    // orivon:locked-global -- the page's own prototype, its method wrapped and left configurable and writable as it was
    Object.defineProperty(prototype, name, {
      ...own,
      value: function (this: Element, ...args: unknown[]): unknown {
        const result = method.apply(this, args)
        const root = made(this, result)
        if (root !== null) scan(root, false)
        return result
      }
    })
  }
  wrapMethod(ElementClass.prototype, 'insertAdjacentHTML', (target) => target.parentNode ?? target)
  wrapMethod(realm.Node?.prototype, 'cloneNode', (_target, copy) => copy as Node)
  wrapMethod(realm.Document?.prototype, 'importNode', (_target, copy) => copy as Node)

  new Observer((records) => {
    for (const record of records) {
      if (record.type === 'childList') for (const node of record.addedNodes) scan(node, true)
      else {
        const element = record.target as Element
        const name = record.attributeName ?? ''
        const value = native.get.call(element, name)
        const held = state.get(element)?.get(name)
        // Its own removal, or what the shim wrote.
        if (value === null || value === held?.wrote || held?.given === value) continue
        release(element, name)
        if (!value.startsWith('blob:')) take(element, name, value)
      }
    }
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: NAMES })
  scan(document.documentElement, true)
}
