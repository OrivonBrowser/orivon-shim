// The elements of a page that load an address the browser cannot: one of a scheme the app serves, or another origin's
// address a `session.webRequest` listener hears. The shim asks for it (`load`), makes a `blob:` address of the answer and
// gives the element that, while the element still reads the address the page wrote. A file the site serves keeps the
// site's own address, which answers ranges, so a long video streams.
//
// Seen: the `src`, `href`, `poster` and `srcset` properties, `setAttribute`, and the markup the page parses or
// writes. Not seen: a stylesheet's `url()`, a navigation (`<a href>`, a form), a worker's script.

import { servedPath } from './file-response.js'
import type { ResourceType } from './web-request-filter.js'

export interface ElementDeps {
  /** Whether the shim loads `url` for an element of this kind. */
  readonly wants: (url: URL, type: ResourceType) => boolean
  readonly load: (url: URL, type: ResourceType) => Promise<Response>
}

export interface ElementRealm {
  readonly document?: Document | undefined
  readonly Element?: typeof Element | undefined
  readonly HTMLElement?: typeof HTMLElement | undefined
  readonly MutationObserver?: typeof MutationObserver | undefined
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

const NAMES = ['src', 'srcset', 'href', 'poster']
const installed = new WeakSet<object>()

interface Held {
  /** What the page wrote, which every read answers. */
  readonly given: string
  blob?: string | undefined
}

export function installSchemeElements (realm: ElementRealm, deps: ElementDeps): void {
  const { document, Element: ElementClass, MutationObserver: Observer } = realm
  if (document?.documentElement == null || ElementClass === undefined || Observer === undefined || installed.has(realm)) return
  installed.add(realm)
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

  const release = (element: Element, name: string): void => {
    const held = state.get(element)?.get(name)
    state.get(element)?.delete(name)
    if (held?.blob !== undefined) PageURL.revokeObjectURL(held.blob)
  }

  /** The address to give the element for `url`: the site's own for a file it serves, else a `blob:` of the answer. */
  const addressFor = async (url: URL, type: ResourceType): Promise<{ address: string, blob: boolean }> => {
    const answer = await deps.load(url, type)
    if (!answer.ok && answer.status !== 0) throw new Error(`${String(answer.status)}`)
    const path = servedPath(answer)
    if (path !== undefined) {
      await answer.body?.cancel().catch(() => {})
      return { address: path.split('/').map(encodeURIComponent).join('/'), blob: false }
    }
    return { address: PageURL.createObjectURL(await answer.blob()), blob: true }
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

  /** The candidates of a `srcset`, each with its descriptor. */
  const candidatesOf = (value: string): Array<{ url: string, rest: string }> =>
    [...value.matchAll(/\s*([^\s,][^\s]*?)(\s+[^,]*)?\s*(?:,|$)/g)].map((match) => ({ url: match[1] ?? '', rest: (match[2] ?? '').trim() }))

  const fail = (element: Element): void => { element.dispatchEvent(new PageEvent('error')) }

  /** Starts loading what `value` names for `name`, and answers whether the shim took it. */
  const take = (element: Element, name: string, value: string): boolean => {
    const type = typeOf(element, name)
    if (type === undefined) return false
    const candidates = name === 'srcset' ? candidatesOf(value) : [{ url: value, rest: '' }]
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
          if (url === undefined) return { address: candidate.url, rest: candidate.rest }
          const { address, blob } = await addressFor(url, type)
          if (blob) { keep(element, address); held.blob = address }
          return { address, rest: candidate.rest }
        }))
        if (state.get(element)?.get(name) !== held) return
        native.set.call(element, name, parts.map((part) => part.rest === '' ? part.address : `${part.address} ${part.rest}`).join(', '))
        reload(element)
      } catch (error) {
        if (state.get(element)?.get(name) !== held) return
        // A request a hook or the manifest refused loads as the browser loads it; the rest fail.
        if ((error as { cause?: { code?: unknown } } | null)?.cause?.code === 'EACCES') native.set.call(element, name, value)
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

  const seen = (element: Element): void => {
    for (const name of Object.keys(LOADS[tagOf(element)] ?? {})) {
      const value = native.get.call(element, name)
      if (value !== null && state.get(element)?.get(name)?.given !== value) take(element, name, value)
    }
  }
  const selector = NAMES.map((name) => `[${name}]`).join(',')
  const scan = (node: Node): void => {
    if (node.nodeType !== 1) return
    const element = node as Element
    seen(element)
    for (const inner of element.querySelectorAll(selector)) seen(inner)
  }
  new Observer((records) => {
    for (const record of records) {
      if (record.type === 'childList') for (const node of record.addedNodes) scan(node)
      else {
        const element = record.target as Element
        const name = record.attributeName ?? ''
        const value = native.get.call(element, name)
        const held = state.get(element)?.get(name)
        // Its own removal, or the `blob:` the shim wrote.
        if (value === null || value === held?.blob || held?.given === value) continue
        if (!value.startsWith('blob:')) take(element, name, value)
      }
    }
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: NAMES })
  scan(document.documentElement)
}
