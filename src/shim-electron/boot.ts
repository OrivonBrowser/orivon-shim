// The boot: the script the page of a built Electron app starts with. A build places it first in every page it
// lists, with one call after it, `__orivonElectronBoot(<config>)`. It is a classic script and it runs before any
// script of the page. `boot-contract.ts` is the config it is given, and `seams.ts` says how what it starts fits
// together.
//
// In the order it happens:
// 1. The hold, at once: the page host is made (`page-hold.ts`), so no script of the page runs, and nothing that
//    listens from here on hears the document load, until a window loads the page. What listened before the boot,
//    as the browser's own code does, goes on hearing it.
// 2. The gate: with no `orivon`, no `process` or no grant of the app's files, nothing more runs. The page stays held
//    under one line that says so, and the reload that follows the grant starts over.
// 3. The held links are put back: a build holds the link that fetches each held script's file too, so a page waiting
//    at the gate fetches nothing it cannot use yet. From here each fetches its file, and so does each the parser adds
//    while the page is held.
// 4. The Electron identity, a step another file owns, when it is there.
// 5. The env is left at `globalThis.__orivonElectron.env`, and the one shared runtime is loaded from it.
//    A page whose config says its scripts call `require` is given the runtime's as its global `require` here.
// 6. The files the app packed are written under the app path (`install-files.ts`), where the config lists any:
//    they are written through the `fs` the runtime carries, and main is the first code that may read one.
// 7. `AppCore.load()`, then main's bundle, then `AppCore.ready()`.
// From there the app decides: when main loads its first window, the window model releases the page, and the page
// host runs the preload, the held scripts and the replayed events.
//
// What stops an app before its first window is shown over the held page: an error main throws, a promise it leaves
// rejected, a bundle that does not load, a step that fails, and whatever another part hands `RuntimeEnv.report`.
// Main that threw as it was evaluated has stopped there, and `ready` is not fired for it. A window that loads later
// takes the overlay away and the page starts. A main that has loaded no window `NO_WINDOW_MS` after `ready` may only
// be slow: a built page is held from then under one plain line, and a page served by `start` shows it as an error,
// for the developer.
//
// In a hidden frame of the app's own origin the boot holds the frame's page and starts nothing: it takes `orivon`
// and `process` from the tab and joins the tab's runtime, which loads the frame's page when its window is loaded. A
// frame whose page calls `require` is given the `require` of the runtime it joined. Its held links are put back as it
// joins.

import { drawNotice } from './error-overlay.js'
import { joinTabRealm } from './frame-realm.js'
import { identityStep } from './identity.js'
import { installFiles } from './install-files.js'
import { createPageHost, loadBundle } from './page-hold.js'
import { installPageRequire } from './require.js'
import {
  BOOT_GLOBAL, HELD_LINK_REL, HELD_LINK_REL_ATTRIBUTE, RUNTIME_GLOBAL, type BootConfig, type BootEnv, type BootFunction,
  type BootStep, type PageHost, type RealmGlobal, type RuntimeApi
} from './seams.js'
import { matchPage } from './window-load.js'
import type { Orivon } from '../contracts/capability-api.js'

/** The steps other files give the boot. One that is absent is skipped. */
export interface BootSteps {
  /** Writes the files the app packed. Called when the config lists any, once the runtime script has been evaluated and before main. */
  readonly install?: BootStep
  /** Sets the Electron identity. Always called, between the gate and the runtime script: the step reads `config.identity` for whether to. */
  readonly identity?: BootStep
}

/** A boot that has started: the env it built, and a promise of its own work being over, which nothing rejects. */
export interface Booted {
  readonly env: BootEnv
  readonly done: Promise<void>
}

/** The line a page is held under while the gate finds something missing: the first sentence of the visitor page that holds a built Web3site for the same reason. */
export const WAITING = 'This Web3site is waiting for its permissions'
/** How long after `ready` a main that has loaded no window is told so. */
export const NO_WINDOW_MS = 10_000
/** What a developer reads then: on the console of a built page, and over the page under `start` (`config.dev`). */
const NO_WINDOW = 'Ten seconds after `ready`, main has loaded no window, so this page is still held. It starts when a BrowserWindow loads it.'
/** The line a built page is held under from then until a window loads it: the visitor did nothing wrong, and the app may only be slow. */
export const STILL_STARTING = 'This Web3site is still starting'

const STEPS: BootSteps = { identity: identityStep, install: installFiles }
const booted = new WeakMap<object, Booted>()

const AFTER_GRANT = 'It starts over when the page is reloaded after the grant.'

/** Why the gate holds the page, as the console says it after "the page is held, for", or `undefined` when the app can start. */
async function heldFor (global: RealmGlobal): Promise<string | undefined> {
  if (global.orivon === undefined) return 'it is not open in Orivon (it has no window.orivon). It starts when Orivon opens it.'
  if (global.process === undefined) return `this Web3site has no process until its permissions are granted. ${AFTER_GRANT}`
  const grants = await global.orivon.app.grants()
  return grants.some((grant) => grant.capability === 'fs') ? undefined : `this Web3site has not been granted the fs permission. ${AFTER_GRANT}`
}

/** A link a build holds: it keeps its own `rel` in the attribute, and a browser fetches nothing for it. */
const HELD_LINK = `link[rel="${HELD_LINK_REL}"][${HELD_LINK_REL_ATTRIBUTE}]`

function putBack (link: Element): void {
  link.setAttribute('rel', link.getAttribute(HELD_LINK_REL_ATTRIBUTE) ?? '')
}

/**
 * Gives each held link of `global`'s page its own `rel` back, in document order, so the browser fetches the file of
 * the script it is for: the links in the document now, and those the parser adds while the page is held. A link with
 * another `rel`, or with no attribute that keeps one, is left alone.
 */
function releaseLinks (global: RealmGlobal, page: PageHost): void {
  const document = global.document
  if (document === undefined) return
  for (const link of Array.from(document.querySelectorAll(HELD_LINK))) putBack(link)
  const Observer = (global as { MutationObserver?: typeof MutationObserver }).MutationObserver
  if (Observer === undefined) return
  const parser = new Observer((records) => {
    // Once a window has loaded the page, what is added is the app's own.
    if (!page.held) {
      parser.disconnect()
      return
    }
    for (const { addedNodes } of records) {
      for (const node of Array.from(addedNodes)) {
        if (node.nodeType !== 1) continue
        const element = node as Element
        if (element.matches(HELD_LINK)) putBack(element)
        for (const link of Array.from(element.querySelectorAll(HELD_LINK))) putBack(link)
      }
    }
  })
  parser.observe(document, { childList: true, subtree: true })
}

/** The tab's realm and its runtime, when `global` is a frame of a page whose boot has loaded one. */
function tabOf (global: RealmGlobal): { tab: RealmGlobal, runtime: RuntimeApi } | undefined {
  try {
    const tab = global.parent
    if (tab === undefined || tab === global) return undefined
    const runtime = tab[RUNTIME_GLOBAL]?.runtime
    return runtime === undefined || runtime === null ? undefined : { tab, runtime }
  } catch {
    // A parent of another origin: nothing of it can be read, so this page is no frame of the app's.
    return undefined
  }
}

/**
 * Whether the config says the scripts of `global`'s page call `require`. The first page listed is the tab's; a
 * frame's is the later one its address ends with, as the window model matches a frame to its window.
 */
function callsRequire (config: BootConfig, global: RealmGlobal, frame: boolean): boolean {
  const page = frame ? matchPage(global.location?.href ?? '', config.pages.slice(1)) : config.pages[0]
  return page?.require === true
}

/**
 * Starts the boot in `global`'s realm: holds the page before it returns, and does the rest in later tasks. A second
 * call for the same realm answers the first one's result and starts nothing.
 */
export function startBoot (global: RealmGlobal, config: BootConfig, steps: BootSteps = STEPS): Booted {
  const before = booted.get(global)
  if (before !== undefined) return before
  const view = global as unknown as Window & typeof globalThis

  const base = {
    // Read before the gate has answered for it; nothing reads the env's own until the gate has passed.
    orivon: global.orivon as Orivon,
    config,
    global,
    task: (run: () => void): void => {
      if (typeof global.setImmediate === 'function') global.setImmediate(run)
      else view.setTimeout(run, 0)
    },
    report: (error: unknown): void => {
      try {
        if (page.held) page.showError(error)
        else if (typeof global.reportError === 'function') global.reportError(error)
        else view.setTimeout(() => { throw error }, 0)
      } catch {
        // A report never throws: there is no one left to tell.
      }
    }
  }
  const page: PageHost = createPageHost(base)
  const env: BootEnv = { ...base, page }

  /** Shows what goes wrong in the page before its first window, from here until that window loads. */
  const watch = (): void => {
    const types = ['error', 'unhandledrejection'] as const
    const heard = (event: Event): void => {
      if (!page.held) {
        for (const type of types) view.removeEventListener(type, heard)
        return
      }
      const { error, message, reason } = event as Partial<ErrorEvent & PromiseRejectionEvent>
      page.showError(event.type === 'error' ? error ?? message : reason)
    }
    for (const type of types) view.addEventListener(type, heard)
  }

  /** Evaluates main, and answers whether it ran to its end. */
  const main = async (): Promise<boolean> => {
    let threw = false
    const note = (): void => { threw = true }
    view.addEventListener('error', note)
    try {
      await loadBundle(global, config.main)
    } catch (error) {
      threw = true
      page.showError(error)
    }
    view.removeEventListener('error', note)
    return !threw
  }

  const start = async (): Promise<void> => {
    if ((config as { schema?: unknown }).schema !== 1) throw new Error(`${BOOT_GLOBAL} was given a config of schema ${String((config as { schema?: unknown }).schema)}, and reads schema 1: the page was built for another version of this package.`)

    const frame = tabOf(global)
    if (frame !== undefined) {
      if (frame.tab.orivon !== undefined) global.orivon = frame.tab.orivon
      if (frame.tab.process !== undefined) global.process = frame.tab.process
      joinTabRealm(global, frame.tab)
      const seat = frame.runtime.adopt({ global, page })
      global[RUNTIME_GLOBAL] = seat
      if (seat.runtime !== null && callsRequire(config, global, true)) installPageRequire(global, seat.runtime)
      releaseLinks(global, page)
      // Every renderer of an Electron app carries the identity: the frame's own navigator takes the token here (the process it shares with
      // the tab has the rest already). Last, so the frame has joined the runtime before anything is awaited.
      await steps.identity?.(env)
      return
    }

    const why = await heldFor(global)
    if (why !== undefined) {
      console.info(`${BOOT_GLOBAL}: the page is held, for ${why}`)
      if (global.document !== undefined) drawNotice(global.document, WAITING)
      return
    }

    releaseLinks(global, page)
    await steps.identity?.(env)

    global[RUNTIME_GLOBAL] = { env, runtime: null }
    watch()
    await loadBundle(global, { url: config.runtime, format: 'iife' })
    const runtime = global[RUNTIME_GLOBAL]?.runtime
    if (runtime === undefined || runtime === null) throw new Error(`${config.runtime} was evaluated and left no runtime at globalThis.${RUNTIME_GLOBAL}.runtime.`)
    if (callsRequire(config, global, false)) installPageRequire(global, runtime)

    if (config.files !== null) await steps.install?.(env)
    await runtime.parts.app.load()
    if (!await main()) return
    try { runtime.parts.app.ready() } catch (error) { env.report(error) }

    view.setTimeout(() => {
      if (!page.held) return
      if (config.dev) {
        page.showError(NO_WINDOW)
        return
      }
      console.warn(NO_WINDOW)
      // Under an error shown before it, the line is not drawn; a window that loads the page takes it away.
      if (global.document !== undefined) drawNotice(global.document, STILL_STARTING)
    }, NO_WINDOW_MS)
  }

  const result: Booted = { env, done: start().catch((error: unknown) => { page.showError(error) }) }
  booted.set(global, result)
  return result
}

const boot: BootFunction = (config) => { startBoot(globalThis as unknown as RealmGlobal, config) }

// A plain assignment: the page may replace it, as it may any global the package installs.
;(globalThis as unknown as RealmGlobal)[BOOT_GLOBAL] = boot
