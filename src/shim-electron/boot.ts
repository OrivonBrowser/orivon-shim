// The boot: the script the page of a built Electron app starts with. A build places it first in every page it
// lists, with one call after it, `__orivonElectronBoot(<config>)`. It is a classic script and it runs before any
// script of the page. `boot-contract.ts` is the config it is given, and `seams.ts` says how what it starts fits
// together.
//
// In the order it happens:
// 1. The hold, at once: the page host is made (`page-hold.ts`), so no script of the page runs, and nothing that
//    listens from here on hears the document load, until a window loads the page. What listened before the boot,
//    as the browser's own code does, goes on hearing it.
// 2. The gate: with no `orivon` or no `process`, nothing more runs. Nor does it when the app needs the Web3site's private
//    folder before its main runs and the folder is not granted: an app whose build packed files for it (`config.files`),
//    or whose manifest declares `fs`. An app that needs neither starts as soon as the page has its process; its code
//    that asks for files later is a use like any other, and the manifest it declares says so. The page stays held under
//    one line that says why, and the reload that follows the grant starts over.
// 3. The held links are put back: a build holds the link that fetches each held script's file too, so a page waiting
//    at the gate fetches nothing it cannot use yet. From here each fetches its file, and so does each the parser adds
//    while the page is held.
// 4. The Electron identity, a step another file owns, when it is there.
// 5. The env is left at `globalThis.__orivonElectron.env`, and the one shared runtime is loaded from it. For a site that
//    names a program to start early (`program-step.ts`), the env carries its Worker too.
//    A page whose config says its scripts call `require` is given the runtime's as its global `require` here.
// 6. The files the app packed are written under the app path (`install-files.ts`), where the config lists any:
//    they are written through the `fs` the runtime carries, and main is the first code that may read one.
// 7. `AppCore.load()`, then `safeStorage`'s key is opened where the site holds `secrets` (`safe-storage.ts`), then
//    main's bundle, then `AppCore.ready()`.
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
// In a hidden frame of the app's own origin the boot holds the frame's page and starts nothing of the app: it puts the
// held links back and loads the runtime script in the frame, which gives the frame Node's globals and modules of its
// own and seats it in the tab's window model; then the identity, and the frame's `require` for a page that calls it.
// The window's load may release the frame's page only once these are done.

import { askForProgram, programStep } from './program-step.js'
import { answerTo } from './answer-to.js'
import { drawNotice } from './error-overlay.js'
import { tabOf, type TabOf } from './hidden-frame.js'
import { identityStep } from './identity.js'
import { installFiles } from './install-files.js'
import { createPageHost, fetchScript, loadBundle } from './page-hold.js'
import { drawQuit, takeQuit } from './quit-screen.js'
import { installPageRequire } from './require.js'
import { openSafeStorage } from './safe-storage.js'
import {
  BOOT_GLOBAL, HELD_LINK_REL, HELD_LINK_REL_ATTRIBUTE, RUNTIME_GLOBAL, type BootConfig, type BootEnv, type BootFunction,
  type BootStep, type ProgramStep, type PageHost, type RealmGlobal
} from './seams.js'
import { matchPage } from './window-load.js'
import type { Orivon } from '../contracts/capability-api.js'
import { exitWithApp, ProcessExited } from './process-exit.js'

/** The steps other files give the boot. One that is absent is skipped. */
export interface BootSteps {
  /** Writes the files the app packed. Called when the config lists any, once the runtime script has been evaluated and before main. */
  readonly install?: BootStep
  /** Opens `safeStorage`'s key. Called once the files are written and before main. */
  readonly secrets?: BootStep
  /** Sets the Electron identity. Always called, between the gate and the runtime script: the step reads `config.identity` for whether to. */
  readonly identity?: BootStep
  /** Starts the Worker of the program the config names, after the identity and before the runtime script. */
  readonly program?: ProgramStep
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

const STEPS: BootSteps = { identity: identityStep, install: installFiles, secrets: openSafeStorage, program: programStep }
const booted = new WeakMap<object, Booted>()

const AFTER_GRANT = 'It starts over when the page is reloaded after the grant.'

/**
 * Whether the app needs the private folder before its main runs: the build packed files for it, or the manifest declares
 * `fs`. A manifest that cannot be read leaves the answer yes: the start waits for the folder as it would for an app that
 * declares it.
 */
async function needsFiles (global: RealmGlobal, config: BootConfig): Promise<boolean> {
  if (config.files !== null) return true
  try {
    const { capabilities } = await answerTo(async () => await (global.orivon as Orivon).app.manifest())
    return capabilities.fs !== undefined
  } catch {
    return true
  }
}

/** Why the gate holds the page, as the console says it after "the page is held, for", or `undefined` when the app can start. */
async function heldFor (global: RealmGlobal, config: BootConfig): Promise<string | undefined> {
  if (global.orivon === undefined) return 'it is not open in Orivon (it has no window.orivon). It starts when Orivon opens it.'
  if (global.process === undefined) return `this Web3site has no process until its permissions are granted. ${AFTER_GRANT}`
  if (!await needsFiles(global, config)) return undefined
  const { app } = global.orivon
  const grants = await answerTo(async () => await app.grants())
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

/**
 * `host`, whose `release` waits for `ready`: the window model may seat a hidden frame as its runtime script is
 * evaluated, and the frame's page is let go only once the boot has given it what its scripts read first.
 */
function heldUntil (host: PageHost, ready: Promise<void>): PageHost {
  return {
    get held () { return host.held },
    set preloads (given) { host.preloads = given },
    get preloads () { return host.preloads },
    set windowPreload (given) { host.windowPreload = given },
    get windowPreload () { return host.windowPreload },
    set nodeModules (given) { host.nodeModules = given },
    get nodeModules () { return host.nodeModules },
    set bare (given) { host.bare = given },
    get bare () { return host.bare },
    release: () => { void ready.then(() => { host.release() }) },
    whenDomReady: () => host.whenDomReady(),
    whenPainted: () => host.whenPainted(),
    whenLoaded: () => host.whenLoaded(),
    paint: (backgroundColor) => { host.paint(backgroundColor) },
    showError: (error) => { host.showError(error) }
  }
}

/**
 * A window of the system whose tab is gone, or was loaded anew, has no app behind it: it closes itself, as the tab's
 * own look at it cannot.
 */
function closeWithTab (global: RealmGlobal, { tab, runtime }: TabOf): void {
  const view = global as unknown as { close?: () => void, setInterval?: (run: () => void, ms: number) => unknown, clearInterval?: (timer: any) => void }
  const close = view.close?.bind(global)
  if (close === undefined) return
  // Added as the page boots, before any listener of its own: listeners are heard in the order they were added, and a
  // page's `beforeunload` must not have the browser ask about a window with no app behind it.
  let closing = false
  ;(global as { addEventListener?: (type: string, listener: (event: { stopImmediatePropagation?: () => void }) => void, capture: boolean) => void })
    .addEventListener?.('beforeunload', (event) => { if (closing) event.stopImmediatePropagation?.() }, true)
  const timer = view.setInterval?.(() => {
    let gone = true
    try { gone = (tab as { closed?: boolean }).closed === true || tab[RUNTIME_GLOBAL]?.runtime !== runtime } catch { /* the tab shows another site */ }
    if (!gone) return
    // Looked at until it has closed: a close a page stopped is made again.
    if ((global as { closed?: boolean }).closed === true) { view.clearInterval?.(timer); return }
    closing = true
    close()
  }, 500)
}

/**
 * Whether the config says the scripts of `global`'s page call `require`. The first page listed is the tab's; a
 * frame's is the later one its address ends with, as the window model matches a frame to its window.
 */
function callsRequire (config: BootConfig, global: RealmGlobal, frame: boolean): boolean {
  const page = frame ? matchPage(global.location?.href ?? '', config.pages) : config.pages[0]
  return page?.require === true
}

/** Leaves the env where the runtime script reads it, with the Worker of the program the config names, where the step made one. */
function leaveEnv (global: RealmGlobal, env: BootEnv, steps: BootSteps): void {
  const early = steps.program?.(env)
  global[RUNTIME_GLOBAL] = { env: early === undefined ? env : { ...env, early }, runtime: null }
}

/**
 * Starts the boot in `global`'s realm: holds the page before it returns, and does the rest in later tasks. A second
 * call for the same realm answers the first one's result and starts nothing.
 */
export function startBoot (global: RealmGlobal, config: BootConfig, steps: BootSteps = STEPS): Booted {
  const before = booted.get(global)
  if (before !== undefined) return before
  const view = global as unknown as Window & typeof globalThis
  const frame = tabOf(global)
  let joined = (): void => {}
  const ready = new Promise<void>((resolve) => { joined = resolve })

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
  const host = createPageHost(base)
  const page: PageHost = frame === undefined ? host : heldUntil(host, ready)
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
      // A classic script whose first lines need the helper for synchronous calls starts when it can (shim/fs/sync-hold.ts).
      await (global as unknown as Record<symbol, unknown>)[Symbol.for('orivon.shim.sync-held')]
    } catch (error) {
      threw = true
      // Main called `process.exit`, and the app is ending.
      if (!(error instanceof ProcessExited)) page.showError(error)
    }
    view.removeEventListener('error', note)
    return !threw
  }

  const start = async (): Promise<void> => {
    if ((config as { schema?: unknown }).schema !== 1) throw new Error(`${BOOT_GLOBAL} was given a config of schema ${String((config as { schema?: unknown }).schema)}, and reads schema 1: the page was built for another version of this package.`)

    if (frame !== undefined) {
      releaseLinks(global, page)
      // Read before the window model gives this window a `close` of the app's.
      if (frame.apart) closeWithTab(global, frame)
      leaveEnv(global, env, steps)
      await loadBundle(global, { url: config.runtime, format: 'iife' })
      const runtime = global[RUNTIME_GLOBAL]?.runtime
      if (runtime === undefined || runtime === null) throw new Error(`${config.runtime} was evaluated in a hidden frame and left no runtime at globalThis.${RUNTIME_GLOBAL}.runtime.`)
      // Every renderer of an Electron app carries the identity, on the frame's own navigator and `process`.
      await steps.identity?.(env)
      if (callsRequire(config, global, true)) installPageRequire(global, runtime)
      joined()
      return
    }

    // The reload after a quit: the page stays held and nothing of the app starts, as nothing does once Electron has ended.
    const quit = takeQuit(view)
    if (quit !== undefined && global.document !== undefined) {
      drawQuit(global.document, { title: quit, button: 'Reopen', press: () => { view.location.reload() } })
      return
    }

    const why = await heldFor(global, config)
    if (why !== undefined) {
      console.info(`${BOOT_GLOBAL}: the page is held, for ${why}`)
      if (global.document !== undefined) drawNotice(global.document, WAITING)
      return
    }

    releaseLinks(global, page)
    await steps.identity?.(env)

    leaveEnv(global, env, steps)
    watch()
    // Asked for beside the runtime script they would hold it up, whose arrival is what the page waits for; while it is evaluated nothing else is on its way.
    await askForProgram(global[RUNTIME_GLOBAL]?.env.early, async () => { await fetchScript(global, config.runtime) })
    await loadBundle(global, { url: config.runtime, format: 'iife' })
    const runtime = global[RUNTIME_GLOBAL]?.runtime
    if (runtime === undefined || runtime === null) throw new Error(`${config.runtime} was evaluated and left no runtime at globalThis.${RUNTIME_GLOBAL}.runtime.`)
    if (callsRequire(config, global, false)) installPageRequire(global, runtime)

    if (config.files !== null) await steps.install?.(env)
    await runtime.parts.app.load()
    await steps.secrets?.(env)
    exitWithApp(global, (code) => { (runtime.parts.app.app as unknown as { exit: (code: number) => void }).exit(code) })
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
