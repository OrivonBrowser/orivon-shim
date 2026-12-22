// The browser's part of an isolated frame (`isolated-page.ts`), which the test DOM leaves out: a sandboxed frame added
// to the tab with a `blob:` address gets a document of its own, in a window of its own, made of the blob's text; the
// runtime script that is its first starts the agent there, and the two talk through the ports the agent sends. What
// only a browser shows, that the document has an origin of its own and reaches nothing of the tab's, is measured in one.

import { MessageChannel as NodeChannel } from 'node:worker_threads'
import type { BootConfig } from '../../boot-contract.js'
import { REAL_FACTORIES, createPageHost } from '../../factories.js'
import { startIsolatedAgent } from '../../isolated-agent.js'
import { ISOLATED_ATTRIBUTE } from '../../isolated-channel.js'
import { createElectronRuntime } from '../../runtime.js'
import type { RuntimeApi } from '../../seams.js'
import { openPage, type HeldPage } from './held-page.js'

/** What a build says of the page these tests open: enough for a runtime that knows its runtime script's address. */
export const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.js',
  main: { url: 'orivon-electron/main.js', format: 'iife' },
  preload: null,
  pages: [{ path: 'index.html', hidden: false, require: true }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: '/orivon/app/.orivon/install/app',
  mainDirname: '/orivon/app/.orivon/install/app/build'
}

/** The runtime of `tab` over the package's own parts, as the runtime script composes it in a page a build fitted. */
export function startFittedRuntime (tab: HeldPage): RuntimeApi {
  const { global } = tab
  const base = {
    orivon: global.orivon as NonNullable<typeof global.orivon>,
    config: CONFIG,
    global,
    task: (run: () => void) => { setTimeout(run, 0) },
    report: (error: unknown) => { (global as { reportError?: (error: unknown) => void }).reportError?.(error) }
  }
  const runtime = createElectronRuntime({ ...base, page: createPageHost(base) }, REAL_FACTORIES)
  const { app, report } = runtime.parts
  void app.load().then(() => { app.ready() }).catch(report)
  return runtime
}

export interface IsolatedFrames {
  /** The document of each isolated frame opened, in order. */
  readonly opened: HeldPage[]
  /** The text of each frame's document as it was made. */
  readonly texts: string[]
  readonly revoked: string[]
  /** What the pages reported as uncaught. */
  readonly errors: unknown[]
}

/** Gives each isolated frame added to `tab` its document. `pages` is given every one, for the test to close. */
export function openIsolatedFrames (tab: HeldPage, pages: HeldPage[]): IsolatedFrames {
  const frames: IsolatedFrames = { opened: [], texts: [], revoked: [], errors: [] }
  const blobs = new Map<string, Blob>()
  const view = tab.view as unknown as { URL: unknown, Blob: unknown, MessageEvent: typeof MessageEvent, Event: typeof Event, dispatchEvent: (event: Event) => boolean, happyDOM: { settings: { disableIframePageLoading: boolean } } }
  view.Blob = Blob
  view.URL = class extends URL {
    static override createObjectURL (blob: Blob): string {
      const address = `blob:http://site.test/${String(blobs.size + 1)}`
      blobs.set(address, blob)
      return address
    }

    static override revokeObjectURL (address: string): void { frames.revoked.push(address) }
  }
  const play = async (element: Element): Promise<void> => {
    const text = await (blobs.get((element.getAttribute('src') ?? '').replace(/#.*$/s, '')) as Blob).text()
    frames.texts.push(text)
    const frame = await openPage({ html: text, url: 'about:blank', inlineScripts: false })
    pages.push(frame)
    const own = {}
    Object.defineProperty(element, 'contentWindow', { configurable: true, value: own })
    // A port of Node's keeps the process open, which a page's does not.
    class Channel { constructor () { const made = new NodeChannel(); made.port1.unref(); made.port2.unref(); return made } }
    Object.assign(frame.view, { MessageChannel: Channel, fetch, reportError: (error: unknown) => { frames.errors.push(error) } })
    Object.defineProperty(frame.view, 'parent', {
      configurable: true,
      value: {
        postMessage: (data: unknown, _target: string, ports: readonly MessagePort[]) => {
          view.dispatchEvent(Object.assign(new view.Event('message'), { data, source: own, ports }))
        }
      }
    })
    frames.opened.push(frame)
    // A tab with no runtime script gives the document none.
    const tag = frame.document.querySelector<HTMLScriptElement>(`script[${ISOLATED_ATTRIBUTE}]`)
    if (tag !== null) startIsolatedAgent(frame.view, tag)
    frame.parsed()
    frame.loaded()
    element.dispatchEvent(new view.Event('load'))
  }
  const root = tab.document.documentElement
  const append = root.appendChild
  root.appendChild = function <T extends Node>(this: HTMLElement, node: T): T {
    const element = node as unknown as Element
    if (element.localName !== 'iframe' || !element.hasAttribute('sandbox')) return append.call(this, node) as T
    // The test DOM would ask the network for the `blob:`.
    const { settings } = view.happyDOM
    const { disableIframePageLoading } = settings
    settings.disableIframePageLoading = true
    const added = append.call(this, node) as T
    settings.disableIframePageLoading = disableIframePageLoading
    void play(element)
    return added
  }
  return frames
}
