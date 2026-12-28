// The page host: it holds one document's scripts and load events from the boot's first statement, and lets them
// go, in the order a parser would have run them, when a window loads the page. `seams.ts` states what a neighbour
// may rely on (`PageHost`); this file is how a tab does it.
//
// Holding. A build gave every script of the page a type no browser runs, so the scripts hold themselves. The
// browser's own `readystatechange`, `DOMContentLoaded`, `load` and `pageshow` are stopped by a listener, in one of
// two places:
// - While the page is held, none of its code has run, and the listener sits where each event is dispatched: on the
//   document for the first two, on the window for the last two. It runs after every listener that was there before
//   the host, so the browser's own code and a build's early file go on hearing the document load, and before every
//   later one: a handler the parser sets from `<body onload>`, a listener main adds. A later listener at the capture
//   phase would run first, and none of the page's can exist yet. `DOMContentLoaded` is stopped at the document, so
//   it does not go on to the window.
// - From the release on, the page's code listens, and may do so at the capture phase. The events are then stopped
//   at the window's capture phase as well, which is the first stop of every event dispatched into the document: a
//   real event still to come reaches no listener but one added at that same place before the host.
// Every listener hears the replayed events, whichever real ones it heard. An event a script dispatches is not the
// browser's (its `isTrusted` is `false`) and passes. `document.readyState` is an own getter on the document, over
// the browser's, that answers how far the page has been shown to have come.
//
// Discarding. A page that is never run (the first window shows a document in a frame over it) reads the browser's own
// `readyState` again, and a `readystatechange` that passed under the hold is told once more, by the listeners that were
// there before the host: they heard it while `readyState` read `loading`.
//
// Releasing. A browser runs a script element once, when it is first connected, so a held element can never run: it
// is replaced, in its place, by a fresh element with its real type and every other attribute. The fresh elements
// are inserted by a script, and the order is kept with what a browser promises for those:
// - an async one runs when it arrives;
// - a classic script that is neither `defer` nor async is inserted alone and waited for, as a parser stops for it
//   (an inline one runs as it is inserted);
// - `defer` and module scripts are inserted together with `async` off, and a browser runs such scripts in the order
//   inserted, each once it and every one before it has arrived.
// A script that does not load fires its own `error`, and the next one runs.
//
// Where the replay differs from a load. The replayed events are dispatched by a script, so their `isTrusted` reads
// `false`; their type, flags, target and `persisted` are the browser's. The whole document has been parsed by the
// time the first script runs: a script finds the elements below it, and a `document.write` from an external script
// does nothing. An inline module script fires no event when it has run: one that is the last of its group is
// followed by a module script of the host's own, which a browser runs after it, and an async one is not waited for.

import type { BootConfig, BundleRef } from './boot-contract.js'
import { clearDrawing, drawBackground, drawError } from './error-overlay.js'
import { isPreloadFile, runPreloadFile } from './preload-file.js'
import { HELD_KIND_ATTRIBUTE, HELD_SCRIPT_TYPE, RUNTIME_GLOBAL, type CreatePageHost, type PageHost, type RealmGlobal, type RuntimeSeed } from './seams.js'

type HostEnv = Omit<RuntimeSeed, 'page'>
/** The realm's `globalThis` as the window it is: where the load events are dispatched, and whose classes make them. */
type View = Window & typeof globalThis

/** The events of a document's load that the page may not hear before its turn. */
const LOAD_EVENT_TYPES = ['readystatechange', 'DOMContentLoaded', 'load', 'pageshow'] as const
/** How long a tab that draws no frames (a hidden one) is waited for before the page counts as painted. */
const NO_FRAME_MS = 100
/** Marks the module script the host puts after a last inline module script, to learn that it has run. */
const RAN_ATTRIBUTE = 'data-orivon-electron-ran'

interface Latch { readonly promise: Promise<void>, readonly open: () => void }

function latch (): Latch {
  let open = (): void => {}
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

/** The address of a file a build wrote: its URL is relative to the site's root, whichever folder the page is in. */
export function siteUrl (global: RealmGlobal, url: string): string {
  try {
    return new URL(url, new URL('/', global.location?.href)).href
  } catch {
    return url
  }
}

/**
 * Evaluates one bundle of a build in `global`'s realm, and resolves when it has been evaluated: an `iife` as a
 * classic script, which is removed from the document once it has run, an `esm` through `import()`. Rejects when
 * the file does not load and when an `esm` bundle throws. What a classic script throws is the browser's to report:
 * it reaches the window's `error` event, and the promise resolves.
 */
/** Settles once the script at `url`, from the site's root, is there or cannot be had: `loadBundle` then runs it without asking again. */
export async function fetchScript (global: RealmGlobal, url: string): Promise<void> {
  const document = global.document
  if (document === undefined) return
  await new Promise<void>((resolve) => {
    const link = document.createElement('link')
    link.rel = 'preload'
    link.as = 'script'
    link.href = siteUrl(global, url)
    const done = (): void => { link.remove(); resolve() }
    link.addEventListener('load', done, { once: true })
    link.addEventListener('error', done, { once: true })
    ;(document.head ?? document.documentElement).appendChild(link)
  })
}

export async function loadBundle (global: RealmGlobal, bundle: BundleRef): Promise<void> {
  const address = siteUrl(global, bundle.url)
  if (bundle.format === 'esm') {
    await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ address)
    return
  }
  const document = global.document
  if (document === undefined) throw new Error(`${address} is a classic script, and this realm has no document to run it in`)
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.async = false
    script.src = address
    script.addEventListener('load', () => { script.remove(); resolve() }, { once: true })
    script.addEventListener('error', () => { script.remove(); reject(new Error(`${address} did not load`)) }, { once: true })
    ;(document.head ?? document.documentElement).appendChild(script)
  })
}

/** Two animation frames from now, or `NO_FRAME_MS` in a tab that draws none. */
async function painted (view: View): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = view.setTimeout(resolve, NO_FRAME_MS)
    if (typeof view.requestAnimationFrame !== 'function') return
    view.requestAnimationFrame(() => { view.requestAnimationFrame(() => { view.clearTimeout(timer); resolve() }) })
  })
}

/** The browser's own `readyState` of `document`, whatever getter the document itself carries. */
function realReadyState (document: Document): () => DocumentReadyState {
  for (let at = Object.getPrototypeOf(document) as object | null; at !== null; at = Object.getPrototypeOf(at) as object | null) {
    const getter = Object.getOwnPropertyDescriptor(at, 'readyState')?.get
    if (getter !== undefined) return () => getter.call(document) as DocumentReadyState
  }
  return () => 'complete'
}

/** When a browser runs a held script once it is released. `never`: a classic script it skips, which fires no event. */
type Turn = 'async' | 'parser' | 'deferred' | 'never'

function isModule (held: Element): boolean {
  return held.getAttribute(HELD_KIND_ATTRIBUTE) === 'module'
}

function turnOf (held: Element): Turn {
  const module = isModule(held)
  if (!module) {
    if (held.hasAttribute('nomodule')) return 'never'
    const target = held.getAttribute('for')?.trim().toLowerCase()
    const event = held.getAttribute('event')?.trim().toLowerCase()
    if (target !== undefined && event !== undefined && (target !== 'window' || (event !== 'onload' && event !== 'onload()'))) return 'never'
    // `defer` and `async` mean nothing on a classic script with no `src`: it runs where it stands.
    if (!held.hasAttribute('src')) return 'parser'
  }
  if (held.hasAttribute('async')) return 'async'
  return module || held.hasAttribute('defer') ? 'deferred' : 'parser'
}

/** The element a held script is replaced by: its real type, and every other attribute as the page wrote it. */
export function freshScript (document: Document, held: HTMLScriptElement): HTMLScriptElement {
  const fresh = document.createElement('script')
  for (const { name, value } of Array.from(held.attributes)) {
    if (name === HELD_KIND_ATTRIBUTE) continue
    if (name !== 'type') fresh.setAttribute(name, value)
    else if (isModule(held)) fresh.setAttribute('type', 'module')
  }
  // A browser hides the `nonce` attribute of a connected element; the property still has the value.
  if (typeof held.nonce === 'string' && held.nonce !== '') fresh.nonce = held.nonce
  // An element a script made is async until told otherwise; one a parser made is not.
  if (!held.hasAttribute('async')) fresh.async = false
  fresh.textContent = held.textContent
  return fresh
}

/** A host over a document nothing holds: its promises follow the document's own events. */
function openHost (env: HostEnv, document: Document | undefined): PageHost {
  const view = env.global as unknown as View
  const once = async (target: EventTarget, type: string): Promise<void> => {
    await new Promise<void>((resolve) => { target.addEventListener(type, () => { resolve() }, { once: true }) })
  }
  const task = async (): Promise<void> => { await new Promise<void>((resolve) => { env.task(resolve) }) }
  const here = Promise.resolve()
  const dom = document === undefined || document.readyState !== 'loading' ? here : once(document, 'DOMContentLoaded')
  const shown = document === undefined ? here : dom.then(async () => { await painted(view) })
  // One task after `load`: `pageshow` follows it in the same task.
  const loaded = document === undefined || document.readyState === 'complete' ? here : once(view, 'load').then(task)
  return {
    held: false,
    release: () => {},
    whenDomReady: () => dom,
    whenPainted: () => shown,
    whenLoaded: () => loaded,
    paint: () => {},
    showError: (error) => { console.error(error) }
  }
}

/** How a host runs a held script where the browser cannot run it as written (`served-page.ts`): one at a time, in order. */
export interface ScriptHost {
  readonly runScript?: (held: HTMLScriptElement) => Promise<void>
}

function holdingHost (env: HostEnv & { readonly config: BootConfig }, document: Document, { runScript }: ScriptHost): PageHost {
  const view = env.global as unknown as View
  const real = realReadyState(document)
  /** What `document.readyState` answers while the host holds it. */
  let shown: DocumentReadyState = 'loading'
  let held = true
  /** The parser has reached the end: every held script is in the document. */
  const parsed = latch()
  /** The browser's own `load` has fired. */
  const realLoad = latch()
  const dom = latch()
  const paintedOnce = latch()
  const loaded = latch()

  const readShown = (): DocumentReadyState => shown
  const stopReal = (event: Event): void => {
    if (!event.isTrusted) return
    event.stopImmediatePropagation()
    if (event.type === 'load') realLoad.open()
    if (real() !== 'loading') parsed.open()
  }
  /** Where the browser dispatches an event of a load. */
  const targetOf = (type: typeof LOAD_EVENT_TYPES[number]): EventTarget => type === 'load' || type === 'pageshow' ? view : document
  Object.defineProperty(document, 'readyState', { configurable: true, enumerable: true, get: readShown })
  for (const type of LOAD_EVENT_TYPES) targetOf(type).addEventListener(type, stopReal)
  if (real() !== 'loading') parsed.open()
  if (real() === 'complete') realLoad.open()

  /** Stops the events ahead of every listener the page's code can add, wherever it adds it. */
  const stopFirst = (): void => {
    for (const type of LOAD_EVENT_TYPES) view.addEventListener(type, stopReal, true)
  }
  /** Ends the hold: the browser's `readyState` answers again, and its events pass. */
  const letGo = (): void => {
    for (const type of LOAD_EVENT_TYPES) {
      targetOf(type).removeEventListener(type, stopReal)
      view.removeEventListener(type, stopReal, true)
    }
    if (Object.getOwnPropertyDescriptor(document, 'readyState')?.get === readShown) delete (document as { readyState?: unknown }).readyState
  }

  const fire = (target: EventTarget, event: Event): void => {
    try { target.dispatchEvent(event) } catch (error) { env.report(error) }
  }
  const replayState = (state: DocumentReadyState): void => {
    shown = state
    fire(document, new view.Event('readystatechange'))
  }
  /** The browser fires `load` and `pageshow` at the window with the document as their target. */
  const fromDocument = <E extends Event>(event: E): E => {
    Object.defineProperty(event, 'target', { configurable: true, get: () => document })
    Object.defineProperty(event, 'srcElement', { configurable: true, get: () => document })
    return event
  }

  const tasks = async (count: number): Promise<void> => {
    for (let passed = 0; passed < count; passed++) await new Promise<void>((resolve) => { env.task(resolve) })
  }
  /** Resolves a task after `script` fired `load` or `error`, so the listeners the script added to itself have run. */
  const settled = async (script: HTMLScriptElement, ...also: string[]): Promise<void> => {
    await new Promise<void>((resolve) => {
      for (const type of ['load', 'error', ...also]) script.addEventListener(type, () => { resolve() }, { once: true })
    })
    await tasks(1)
  }
  const put = (heldScript: HTMLScriptElement): { fresh: HTMLScriptElement, ran: Promise<void> | undefined } => {
    if (runScript !== undefined) return { fresh: heldScript, ran: turnOf(heldScript) === 'never' ? undefined : runScript(heldScript) }
    const fresh = freshScript(document, heldScript)
    const ran = fresh.hasAttribute('src') && turnOf(heldScript) !== 'never' ? settled(fresh) : undefined
    heldScript.replaceWith(fresh)
    return { fresh, ran }
  }
  /** A module script of the host's own after `last`: a browser runs it once `last` has run, and it says so. */
  const after = (last: HTMLScriptElement): Promise<void> => {
    const marker = document.createElement('script')
    marker.setAttribute('type', 'module')
    marker.setAttribute(RAN_ATTRIBUTE, '')
    if (typeof last.nonce === 'string' && last.nonce !== '') marker.nonce = last.nonce
    marker.async = false
    marker.textContent = `document.querySelector('script[${RAN_ATTRIBUTE}]').dispatchEvent(new Event('load'))`
    // Where the page's policy refuses inline scripts it refuses this one, and the one before it never ran.
    const ran = settled(marker, 'securitypolicyviolation').then(() => { marker.remove() })
    last.after(marker)
    return ran
  }

  /** Resolves when every async script that was released has run: the replayed `load` waits for them, and nothing else does. */
  let asyncScripts: Promise<unknown> = Promise.resolve()
  /** Step 3. Resolves when the deferred scripts have run. */
  const releaseScripts = async (): Promise<void> => {
    await parsed.promise
    const all = host.noScripts === true ? [] : Array.from(document.querySelectorAll<HTMLScriptElement>('script')).filter((script) => script.getAttribute('type') === HELD_SCRIPT_TYPE)
    const of = (...turns: Turn[]): HTMLScriptElement[] => all.filter((script) => turns.includes(turnOf(script)))
    asyncScripts = Promise.all(of('async').map((script) => put(script).ran))
    for (const script of of('parser', 'never')) {
      if (script.isConnected) await put(script).ran
    }
    replayState('interactive')
    const inOrder: Array<Promise<void> | undefined> = []
    let last: HTMLScriptElement | undefined
    for (const script of of('deferred')) {
      if (!script.isConnected) continue
      const { fresh, ran } = put(script)
      if (runScript !== undefined) await ran
      else {
        inOrder.push(ran)
        last = fresh
      }
    }
    if (last !== undefined && !last.hasAttribute('src')) inOrder.push(after(last))
    await Promise.all(inOrder)
  }

  const steps: Array<() => void | Promise<void>> = [
    () => { clearDrawing(document) },
    async () => {
      // One that does not load is reported, and the next runs, as Electron goes on after a `preload-error`.
      for (const bundle of host.preloads?.() ?? []) {
        if (isPreloadFile(bundle)) runPreloadFile(env.global, bundle, host.nodeModules === true)
        else try { await loadBundle(env.global, bundle) } catch (error) { env.report(error) }
      }
      if (env.config.preload !== null && host.windowPreload !== false) await loadBundle(env.global, env.config.preload)
      if (host.bare === true) env.global[RUNTIME_GLOBAL]?.bare?.()
    },
    releaseScripts,
    () => {
      fire(document, new view.Event('DOMContentLoaded', { bubbles: true }))
      dom.open()
    },
    async () => {
      await painted(view)
      paintedOnce.open()
    },
    async () => {
      await Promise.all([realLoad.promise, asyncScripts])
      replayState('complete')
      fire(view, fromDocument(new view.Event('load')))
      fire(view, fromDocument(new view.PageTransitionEvent('pageshow', { persisted: false, bubbles: true, cancelable: true })))
      letGo()
      loaded.open()
    }
  ]
  const run = async (): Promise<void> => {
    for (const step of steps) {
      // Two tasks: what waited on the promise the last step resolved has run, and so has every task it asked for.
      await tasks(2)
      try { await step() } catch (error) { env.report(error) }
    }
    // A step that failed opened nothing and may have left the hold: it ends here, and whoever waits on the host is
    // let through all the same.
    letGo()
    for (const open of [dom.open, paintedOnce.open, loaded.open]) open()
  }

  const host: PageHost = {
    get held () { return held },
    discard: () => {
      if (!held) return
      held = false
      clearDrawing(document)
      letGo()
      // What waits for this page to be drawn over, the menu bar among them, goes on.
      dom.open()
      // The browser defines `<webview>` at a `readystatechange` that does not read `loading`: the ones that passed under the hold did.
      if (document.readyState !== 'loading') fire(document, new view.Event('readystatechange'))
    },
    release: () => {
      if (!held) return
      held = false
      stopFirst()
      void run()
    },
    whenDomReady: () => dom.promise,
    whenPainted: () => paintedOnce.promise,
    whenLoaded: () => loaded.promise,
    paint: (backgroundColor) => { if (held) drawBackground(document, backgroundColor) },
    showError: (error) => {
      console.error(error)
      if (held) drawError(document, error)
    }
  }
  return host
}

export const createPageHost = ((env, scripts: ScriptHost = {}) => {
  const document = env.global.document
  const config = env.config
  return document === undefined || config === null ? openHost(env, document) : holdingHost({ ...env, config }, document, scripts)
}) satisfies CreatePageHost
