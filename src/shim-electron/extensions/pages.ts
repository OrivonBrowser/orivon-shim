// An extension's own contexts that are documents: the background (a service worker, a list of scripts or a page) in a
// hidden frame of the tab, and its `chrome-extension://` pages written into a frame. A page's scripts load from the
// site's own address of the extension's files where it has one, and are inlined where it has none.

import { createChrome } from './chrome-api.js'
import type { ExtensionEnv, Loaded } from './host.js'
import { fire, newContext, type Context } from './hub.js'
import { joined } from './manifest.js'
import { writePage } from '../view-frame.js'
import type { PageWindow } from '../window-load.js'

export const EXTENSION_MARK = 'data-orivon-electron-extension'

interface Frame extends PageWindow {
  eval: (code: string) => unknown
  readonly JSON: JSON
  readonly Event: typeof Event
  [name: string]: unknown
}

/** The extension file an address of `loaded` names, or `undefined` for another extension's or no extension address. */
export function extensionPath (address: string, loaded: Loaded): string | undefined {
  if (!address.startsWith(loaded.extension.url)) return undefined
  const path = address.slice(loaded.extension.url.length).replace(/[?#].*$/s, '')
  return joined(loaded.extension.path, decodeURIComponent(path))
}

/** A context of an extension's own page or background, with its `chrome` set on the frame. */
export function documentContext (env: ExtensionEnv, loaded: Loaded, frame: Frame, kind: 'background' | 'page', ready: Promise<void>, siblings: () => Loaded[], address: string): Context {
  const context = newContext({
    kind,
    json: () => frame.JSON,
    task: env.task,
    report: env.report,
    frameId: 0,
    ready,
    sender: () => ({ id: loaded.extension.id, url: address, origin: loaded.extension.url.slice(0, -1) })
  })
  loaded.contexts.add(context)
  const chrome = createChrome(env, loaded, context, siblings)
  frame['chrome'] = chrome
  frame['browser'] = chrome
  return context
}

/** The HTML of the page at `path`, its scripts inlined where the site serves no address for them. */
function markup (env: ExtensionEnv, path: string): { html: string, base: string | undefined } {
  const text = env.files.read(path)
  if (text === undefined) throw new Error(`ERR_FILE_NOT_FOUND (-6) loading '${path}'`)
  const folder = path.slice(0, path.lastIndexOf('/'))
  const base = env.siteAddress(`${folder}/`)
  if (base !== undefined) return { html: text, base }
  const html = text.replace(/<script([^>]*)\ssrc\s*=\s*(["'])(.*?)\2([^>]*)>\s*<\/script>/gi, (whole, before: string, _quote, source: string, after: string) => {
    const code = env.files.read(joined(folder, source))
    return code === undefined ? whole : `<script${before}${after}>${code.replace(/<\/script/gi, '<\\/script')}</script>`
  })
  return { html, base: undefined }
}

/** Writes the extension page at `path` into `frame`, and answers once it has loaded. */
export async function writeExtensionPage (env: ExtensionEnv, loaded: Loaded, frame: PageWindow, path: string): Promise<void> {
  const { html, base } = markup(env, path)
  writePage(frame, html, base)
  if (frame.document?.readyState === 'complete') return
  await new Promise<void>((resolve) => { frame.addEventListener?.('load', () => { resolve() }) })
}

function newFrame (env: ExtensionEnv, loaded: Loaded): { element: HTMLIFrameElement, frame: Frame } {
  const document = env.tab.document
  if (document?.documentElement == null) throw new Error('the extension has no page to run its background in')
  const element = document.createElement('iframe')
  element.setAttribute(EXTENSION_MARK, loaded.extension.id)
  element.setAttribute('aria-hidden', 'true')
  element.setAttribute('tabindex', '-1')
  element.style.cssText = 'display: none !important'
  document.documentElement.appendChild(element)
  return { element, frame: element.contentWindow as unknown as Frame }
}

/** The service worker's `install` and `activate`, whose `waitUntil` is kept. */
async function lifecycle (env: ExtensionEnv, frame: Frame, type: 'install' | 'activate'): Promise<void> {
  const waits: Array<PromiseLike<unknown>> = []
  const event = new frame.Event(type) as Event & { waitUntil: (promise: PromiseLike<unknown>) => void }
  event.waitUntil = (promise) => { waits.push(promise) }
  try { (frame as unknown as EventTarget).dispatchEvent(event) } catch (error) { env.report(error) }
  await Promise.all(waits).catch(env.report)
}

async function moduleScript (env: ExtensionEnv, frame: Frame, path: string): Promise<void> {
  const address = env.siteAddress(path)
  if (address === undefined) throw new Error(`a module background script must be a file the site serves: '${path}'`)
  const script = frame.document!.createElement('script') as HTMLScriptElement
  script.type = 'module'
  await new Promise<void>((resolve, reject) => {
    script.addEventListener('load', () => { resolve() })
    script.addEventListener('error', () => { reject(new Error(`could not load the background module '${path}'`)) })
    script.src = address
    ;(frame.document as Document).documentElement.appendChild(script)
  })
}

/** Runs the background of `loaded`: the context is there at once, so a message sent meanwhile waits for it. */
export function startBackground (env: ExtensionEnv, loaded: Loaded, installed: { reason: 'install' | 'update', previousVersion?: string } | undefined, siblings: () => Loaded[]): void {
  const background = loaded.read.manifest['background'] as { service_worker?: string, scripts?: string[], page?: string, type?: string } | undefined
  if (background === undefined) return
  const { element, frame } = newFrame(env, loaded)
  let done = (): void => {}
  const ready = new Promise<void>((resolve) => { done = resolve })
  const context = documentContext(env, loaded, frame, 'background', ready, siblings, `${loaded.extension.url}_generated_background_page.html`)
  loaded.background = context
  loaded.dispose.push(() => { context.dead = true; element.remove() })
  const base = loaded.extension.path
  const read = (name: string): string => {
    const text = env.files.read(joined(base, name))
    if (text === undefined) throw new Error(`Could not load background script '${name}'.`)
    return text
  }
  const run = async (): Promise<void> => {
    if (background.service_worker !== undefined) {
      frame['importScripts'] = (...names: unknown[]) => { for (const name of names) frame.eval(read(String(name).replace(loaded.extension.url, ''))) }
      frame['skipWaiting'] = async () => {}
      if (background.type === 'module') await moduleScript(env, frame, joined(base, background.service_worker))
      else frame.eval(read(background.service_worker))
      await lifecycle(env, frame, 'install')
      await lifecycle(env, frame, 'activate')
    } else if (background.page !== undefined) {
      await writeExtensionPage(env, loaded, frame, joined(base, background.page))
    } else {
      for (const name of background.scripts ?? []) frame.eval(read(name))
    }
  }
  void run().catch(env.report).then(() => {
    done()
    env.task(() => {
      const listeners = context as unknown as Record<string, Set<Function> | undefined>
      if (installed !== undefined) fire(context, listeners['onInstalled'] ?? new Set(), { ...installed })
      else fire(context, listeners['onStartup'] ?? new Set())
    })
  })
}
