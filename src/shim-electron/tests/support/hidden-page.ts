// An app with a hidden page, for the tests of a later window in a document: the tab, as a build's first page starts,
// and the browser's part in a frame, which the test DOM leaves out. happy-dom would ask the network for the page a
// frame's element names, so that is turned off, and `loadFrame` does what a browser does then: it opens the page
// the element names, with the tab as its parent, and starts the boot a build placed first in it.
//
// The runtime script of each page composes the package's own parts from source, in the test's realm: the frame's is
// given Node's globals first, as the runtime script's first module gives them (`frame-globals.ts`), and then
// `Site.modules`, the built-ins a test gives each runtime. `support/two-windows.ts` runs the scripts a build places,
// each in its own window's realm.

import { giveFrameGlobals } from '../../../shim/bundler/frame-globals.js'
import { startBoot } from '../../boot.js'
import type { BootConfig } from '../../boot-contract.js'
import { REAL_FACTORIES } from '../../factories.js'
import { FRAME_MARK } from '../../hidden-frame.js'
import { startSharedRuntime, type ElectronModule } from '../../runtime.js'
import { RUNTIME_GLOBAL, type ProcessLike, type RuntimeApi } from '../../seams.js'
import type { Orivon } from '../../../contracts/capability-api.js'
import { openPage, until, type HeldPage, type PageOptions } from './held-page.js'

/** Keeps the test DOM from fetching the page of a frame added to `held`'s document. */
export function withoutFrameLoading (held: HeldPage): void {
  const dom = held.view as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } }
  dom.happyDOM.settings.disableIframePageLoading = true
}

/** The slice of `orivon` a start reads: the grant the gate asks for, the manifest and the app's folder. */
function tabOrivon (): Orivon {
  const app = {
    manifest: async () => ({ orivonApiVersion: 0, id: 'com.example.two-windows', name: 'Two windows', version: '1.0.0', entry: 'static/main.html', capabilities: {} }),
    grants: async () => [{ id: '0', origin: 'http://site.test', capability: 'fs', patterns: [], grantedAt: 0 }],
    requestGrant: async () => false,
    onOpenUrl: () => () => {},
    requestSchemeHandler: async () => false,
    isSchemeHandler: async () => false
  }
  const fs = { mkdir: async () => {}, readFile: async (path: string) => { throw new Error(`no file at ${path}`) } }
  return { version: 0, app, fs } as unknown as Orivon
}

function tabProcess (): ProcessLike {
  const nextTick = (run: (...args: unknown[]) => void, ...args: unknown[]): void => { queueMicrotask(() => { run(...args) }) }
  return { type: 'renderer', version: 'v24.11.1', versions: { node: '24.11.1' }, argv: [], execPath: '/orivon/app/.orivon/two-windows', env: {}, platform: 'linux', nextTick } as ProcessLike
}

export interface Site {
  readonly config: BootConfig
  /** The files of the site, by path from its root. The runtime script is added: it composes the package's own parts. */
  readonly files: NonNullable<PageOptions['files']>
  /** One log for every page of the app, so a test reads one order across the tab and its frames. */
  readonly log: string[]
  /** Every page opened, for the test to close. */
  readonly pages: HeldPage[]
  /** A script run in each page right after its runtime is composed, as the runtime script gives the runtime its built-ins: `runtime` is that page's. */
  readonly modules?: string
}

/** The runtime script of a page of `site`: the composition, then the test's built-ins. */
const runtimeScript = (site: Site): string => `startRuntime(); (() => { const runtime = __orivonElectron.runtime; ${site.modules ?? ''} })()`

/** The `electron` module of a page's realm. */
export function electronOf (held: HeldPage): ElectronModule {
  return (held.global[RUNTIME_GLOBAL]?.runtime as RuntimeApi).require('electron') as ElectronModule
}

/**
 * The tab: the first listed page in an app tab, started by the boot and loaded as far as a browser loads it.
 * `before` runs where the browser's own code does, ahead of the boot: it gives the tab what a test needs there.
 */
export async function openTab (site: Site, html: string, before?: (tab: HeldPage) => void): Promise<HeldPage> {
  const files = { ...site.files, [site.config.runtime]: runtimeScript(site) }
  const held = await openPage({ html, files, url: `http://site.test/${site.config.pages[0]?.path ?? ''}`, log: site.log })
  site.pages.push(held)
  withoutFrameLoading(held)
  held.global.orivon = tabOrivon()
  held.global.process = tabProcess()
  Object.assign(held.view, { startRuntime: () => { startSharedRuntime(REAL_FACTORIES, held.global) } })
  before?.(held)
  startBoot(held.global, site.config)
  held.parsed()
  held.loaded()
  return held
}

/** The element of the frame the window model added to the tab for window `id` (for a view, `mark` and its `webContents` id), or `null` before it has. */
export function frameOf (tab: HeldPage, id: number, mark: string = FRAME_MARK): Element | null {
  return tab.document.querySelector(`iframe[${mark}="${String(id)}"]`)
}

/**
 * Waits for the frame of window `id`, then loads the page its element names as a browser would: in a realm of its
 * own whose parent is the tab and whose element is that one, the boot first, then the document's own progress.
 */
export async function loadFrame (site: Site, tab: HeldPage, id: number, html: string, mark: string = FRAME_MARK): Promise<HeldPage> {
  await until(`the frame of window ${String(id)}`, () => frameOf(tab, id, mark) !== null)
  const element = frameOf(tab, id, mark) as Element
  return await joinFrame(site, tab, element, element.getAttribute('src') ?? '', html)
}

/** A document of the frame `element`, at `url`, as a browser gives it one: the first of the frame, or one after a navigation. */
export async function joinFrame (site: Site, tab: HeldPage, element: Element, url: string, html: string): Promise<HeldPage> {
  const files = { ...site.files, [site.config.runtime]: runtimeScript(site) }
  const frame = await openPage({ html, files, url, log: site.log })
  site.pages.push(frame)
  const frameView = frame.view
  Object.defineProperty(frameView, 'parent', { configurable: true, value: tab.global })
  Object.defineProperty(frameView, 'frameElement', { configurable: true, value: element })
  // A browser gives a frame none of Node's globals; the test DOM gives every window Node's own `Buffer`.
  delete (frameView as { Buffer?: unknown }).Buffer
  Object.assign(frameView, {
    startRuntime: () => {
      giveFrameGlobals(frame.global)
      startSharedRuntime(REAL_FACTORIES, frame.global)
    }
  })
  startBoot(frame.global, site.config)
  frame.parsed()
  frame.loaded()
  return frame
}
