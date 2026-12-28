// A page for the tests of the page host and the boot: a happy-dom document, and around it as much of a browser as
// a held page needs. happy-dom runs none of this page's scripts and fires none of its load events. This file does
// both, by the rules a browser follows:
//
// - A script element that a script made is started as it is connected. An inline classic script runs at once and
//   fires no event. A script with a `src` arrives after the delay its file was given, runs and fires `load`, or
//   fires `error` when the page has no such file. A module script is run the same way, and an inline one fires no
//   event. An exception a script throws becomes an `error` event on the window, and the script's `load` still fires.
// - The `async` of such an element reads `true` until a script sets it. One that is not async runs in the order
//   inserted, behind every earlier one that has not arrived; an async one runs as it arrives.
// - A classic script marked `nomodule` never runs and fires nothing. Where the page's policy refuses inline
//   scripts, an inline one does not run and a `securitypolicyviolation` event is fired at it.
// - The document's own progress is the test's to make: `parsed()` and `loaded()` set the real `readyState` and fire
//   the events a browser fires then, each marked trusted. What the code under test dispatches is not trusted.

import { PropertySymbol, Window as DomWindow } from 'happy-dom'
import type { RealmGlobal } from '../../seams.js'

export interface PageFile {
  readonly source: string
  /** Milliseconds until it arrives; 0 when left out. */
  readonly after?: number
}

export interface PageOptions {
  readonly html: string
  /** Path from the site root to the file's source. A script whose path has no file fires `error`. */
  readonly files?: Readonly<Record<string, string | PageFile>>
  readonly url?: string
  /** `false`: the page's policy refuses inline scripts, as a served site's does. */
  readonly inlineScripts?: boolean
  /** Milliseconds an inline module script waits for what it imports; 0 when left out. */
  readonly inlineModuleAfter?: number
  /** Where `log(line)`, called by the page's code, writes. */
  readonly log?: string[]
}

export type PageView = Window & typeof globalThis & { log: (line: string) => void }

export interface HeldPage {
  readonly view: PageView
  readonly document: Document
  readonly global: RealmGlobal
  readonly log: string[]
  /** The path of every file a script element asked for, in the order asked. */
  readonly requested: string[]
  /** The parser reached the end: the real `readyState` is `interactive`, and `readystatechange` and `DOMContentLoaded` fire. */
  parsed: () => void
  /** Everything loaded: the real `readyState` is `complete`, and `readystatechange`, `load` and `pageshow` fire. */
  loaded: () => void
  /** Fires one event as the browser would: trusted. */
  fire: (target: EventTarget, event: Event) => void
  close: () => Promise<void>
}

interface Started {
  readonly script: HTMLScriptElement
  readonly source: string | undefined
  readonly external: boolean
  arrived: boolean
}

type Connectable = HTMLScriptElement & { [PropertySymbol.disableEvaluation]: boolean, [PropertySymbol.connectedToDocument]: () => void }

const CLASSIC_TYPES = new Set(['', 'text/javascript', 'application/javascript'])

export async function openPage (options: PageOptions): Promise<HeldPage> {
  const dom = new DomWindow({
    url: options.url ?? 'http://site.test/index.html',
    // Frames load, which the test DOM leaves off: a test turns it off where a frame's page would be fetched.
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableIframePageLoading: true }
  })
  const view = dom as unknown as PageView
  // The IPC bus copies each message with the page's `structuredClone`, which every browser has and the test DOM lacks.
  if (typeof (view as { structuredClone?: unknown }).structuredClone !== 'function') Object.assign(view, { structuredClone })
  const document = view.document
  dom.document.write(options.html)
  // happy-dom's own load events are over before a test registers anything.
  await dom.happyDOM.waitUntilComplete()

  const log = options.log ?? []
  const requested: string[] = []
  const files = options.files ?? {}
  view.log = (line) => { log.push(line) }

  // The real `readyState`: a getter on a prototype of this one document, where the browser's own is found.
  let real: DocumentReadyState = 'loading'
  const layer = Object.create(Object.getPrototypeOf(document) as object) as object
  Object.defineProperty(layer, 'readyState', { configurable: true, enumerable: true, get: () => real })
  Object.setPrototypeOf(document, layer)

  // happy-dom has the name and not the member.
  class PageTransitionEvent extends view.Event {
    readonly persisted: boolean
    constructor (type: string, init: PageTransitionEventInit = {}) {
      super(type, init)
      this.persisted = init.persisted === true
    }
  }
  Object.assign(view, { PageTransitionEvent })

  /** Scripts that are not async, in the order inserted: each runs once it and every one before it has arrived. */
  const inOrder: Started[] = []

  const run = (started: Started): void => {
    if (started.source === undefined) {
      started.script.dispatchEvent(new view.Event('error'))
      return
    }
    try {
      dom.eval(started.source)
    } catch (error) {
      view.dispatchEvent(new view.ErrorEvent('error', { error, message: String(error) }))
    }
    if (started.external) started.script.dispatchEvent(new view.Event('load'))
  }

  const later = (started: Started, after: number): void => {
    const async = started.script.async
    if (!async) inOrder.push(started)
    view.setTimeout(() => {
      started.arrived = true
      if (async) run(started)
      else for (let next = inOrder[0]; next?.arrived === true; next = inOrder[0]) { inOrder.shift(); run(next) }
    }, after)
  }

  const start = (script: HTMLScriptElement): void => {
    const type = (script.getAttribute('type') ?? '').trim().toLowerCase()
    const module = type === 'module'
    if (!module && (!CLASSIC_TYPES.has(type) || script.hasAttribute('nomodule'))) return
    const src = script.getAttribute('src')
    if (src !== null) {
      const path = new URL(src, view.location.href).pathname.slice(1)
      requested.push(path)
      const file = files[path]
      later({ script, source: typeof file === 'string' ? file : file?.source, external: true, arrived: false }, typeof file === 'object' ? file.after ?? 0 : 0)
      return
    }
    const source = script.textContent ?? ''
    if (source === '') return
    if (options.inlineScripts === false) {
      view.setTimeout(() => { script.dispatchEvent(new view.Event('securitypolicyviolation', { bubbles: true })) }, 0)
      return
    }
    const started: Started = { script, source, external: false, arrived: false }
    if (module) later(started, options.inlineModuleAfter ?? 0)
    else run(started)
  }

  const createElement = document.createElement.bind(document) as (name: string, options?: ElementCreationOptions) => HTMLElement
  const made = (name: string, given?: ElementCreationOptions): HTMLElement => {
    const element = createElement(name, given)
    if (name.toLowerCase() !== 'script') return element
    const script = element as Connectable
    // happy-dom would answer a `src` it may not load with an `error` of its own.
    script[PropertySymbol.disableEvaluation] = true
    const connected = script[PropertySymbol.connectedToDocument]
    let begun = false
    script[PropertySymbol.connectedToDocument] = function (this: Connectable) {
      connected.call(this)
      if (begun) return
      begun = true
      start(this)
    }
    // A script that a script made is async until its `async` is set.
    let unset = true
    Object.defineProperty(script, 'async', {
      configurable: true,
      get: () => unset || script.hasAttribute('async'),
      set: (value: boolean) => {
        unset = false
        if (value) script.setAttribute('async', '')
        else script.removeAttribute('async')
      }
    })
    return script
  }
  Object.assign(document, { createElement: made })

  const fire = (target: EventTarget, event: Event): void => { target.dispatchEvent(Object.assign(event, { isTrusted: true })) }

  return {
    view,
    document,
    global: view as unknown as RealmGlobal,
    log,
    requested,
    parsed: () => {
      real = 'interactive'
      fire(document, new view.Event('readystatechange'))
      fire(document, new view.Event('DOMContentLoaded', { bubbles: true }))
    },
    loaded: () => {
      real = 'complete'
      fire(document, new view.Event('readystatechange'))
      fire(view, new view.Event('load'))
      fire(view, new view.PageTransitionEvent('pageshow', { persisted: false, bubbles: true, cancelable: true }))
    },
    fire,
    close: async () => { await dom.happyDOM.close() }
  }
}

/** Resolves once `ready()` answers `true`, looking again every few milliseconds, and rejects after two seconds with what was awaited. */
export async function until (what: string, ready: () => boolean): Promise<void> {
  for (let waited = 0; !ready(); waited += 5) {
    if (waited >= 2000) throw new Error(`still waiting after two seconds: ${what}`)
    await new Promise<void>((resolve) => { setTimeout(resolve, 5) })
  }
}
