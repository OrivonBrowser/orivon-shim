// An extension's own contexts that are documents: the background (a service worker, a list of scripts or a page) in a
// hidden frame of the tab, and its `chrome-extension://` pages written into a frame. The site's policy blocks a script
// or a stylesheet of the app's files loaded by address there, and every inline script: a page is written with its
// styles and images inlined and without its scripts, which are then run by `eval` in the order of the page.

import { createChrome } from './chrome-api.js'
import type { ExtensionEnv, Loaded } from './host.js'
import { fire, newContext, type Context } from './hub.js'
import { joined } from './manifest.js'
import { dataAddress, fetchWith } from './resources.js'
import { extensionLinker, urlOf, withImports } from './modules.js'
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

/** `each` as the page at `address` means it: a relative address is under the extension's root. */
const absolute = (each: string, address: string): string => { try { return new URL(each, address).href } catch { return each } }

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
  if (typeof frame['fetch'] === 'function') frame['fetch'] = fetchWith(frame, frame['fetch'], (each) => extensionPath(absolute(each, address), loaded), env.files)
  return context
}

const attribute = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`, 'i').exec(tag)?.[2]

/** The page at `path`: its markup with styles and images inlined, and its scripts, taken out, in order. */
export function readPage (env: Pick<ExtensionEnv, 'files'>, loaded: Loaded, path: string): { html: string, scripts: Array<{ code: string, name: string, module: boolean }> } {
  const text = env.files.read(path)
  if (text === undefined) throw new Error(`ERR_FILE_NOT_FOUND (-6) loading '${path}'`)
  const folder = path.slice(0, path.lastIndexOf('/'))
  const file = (address: string): string | undefined => extensionPath(address, loaded) ??
    (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(address) ? undefined : joined(address.startsWith('/') ? loaded.extension.path : folder, address.replace(/[?#].*$/s, '')))
  const scripts: Array<{ code: string, name: string, module: boolean }> = []
  // An end tag may carry space or attributes, and a script left open runs to the end of the page, as a parser reads them.
  // Taking one out can join the text around it into another, so this repeats until none is left.
  let markup = text
  let before: string
  do {
    before = markup
    markup = markup.replace(/<script\b([^>]*)>([\s\S]*?)(?:<\/script(?=[\s/>])[^>]*>|$)/gi, (_whole, tag: string) => {
      const source = attribute(tag, 'src')
      const found = source === undefined ? undefined : file(source)
      // An inline script of an extension page is refused by Chrome's own policy for extensions, so it is dropped.
      if (found !== undefined) scripts.push({ code: env.files.read(found) ?? '', name: found, module: /\stype\s*=\s*["']module["']/i.test(tag) })
      return ''
    })
  } while (markup !== before)
  const html = markup
    .replace(/<link\b[^>]*>/gi, (tag) => {
      const found = /\srel\s*=\s*["']stylesheet["']/i.test(tag) ? file(attribute(tag, 'href') ?? '') : undefined
      const css = found === undefined ? undefined : env.files.read(found)
      return css === undefined ? tag : `<style>${css.replace(/<\/style/gi, '<\\/style')}</style>`
    })
    .replace(/(<img\b[^>]*?\ssrc\s*=\s*)(["'])(.*?)\2/gi, (whole, before: string, quote: string, source: string) => {
      const found = file(source)
      const data = found === undefined ? undefined : dataAddress(env.files, found)
      return data === undefined ? whole : `${before}${quote}${data}${quote}`
    })
  return { html, scripts }
}

/** Runs a classic script of the file at `url` in `frame`, its `import()` resolved against that address. */
function classicRunner (env: ExtensionEnv, loaded: Loaded, frame: Frame, refuse?: () => unknown): (code: string, url: string) => void {
  let linker: ReturnType<typeof extensionLinker>
  let made = 0
  return (code, url) => {
    const name = `__ovImport${++made}`
    const script = withImports(env, code, name)
    if (script.imports) {
      frame[name] = async (specifier: unknown, options?: unknown) => {
        if (refuse !== undefined) throw refuse()
        linker ??= extensionLinker(env, loaded, (text) => frame.eval(text))
        return await linker?.import(specifier, url, options)
      }
    }
    frame.eval(script.code)
  }
}

/** Writes the extension page at `path` into `frame` and runs its scripts. */
export async function writeExtensionPage (env: ExtensionEnv, loaded: Loaded, frame: PageWindow, path: string, written?: () => void): Promise<void> {
  const { html, scripts } = readPage(env, loaded, path)
  writePage(frame, html, undefined)
  written?.()
  const document = frame.document as Document | undefined
  const parsed = document?.readyState !== 'loading'
  const run = classicRunner(env, loaded, frame as unknown as Frame)
  for (const script of scripts) {
    if (script.module) continue
    try { run(script.code, urlOf(loaded, script.name)) } catch (error) { env.report(error) }
  }
  // Module scripts run after the classic ones, in the page's order, as deferred scripts do.
  const linker = extensionLinker(env, loaded, (code) => (frame as unknown as Frame).eval(code))
  for (const script of scripts) {
    if (!script.module) continue
    if (linker === undefined) { env.report(new Error(`this runtime runs no module script: '${script.name}'`)); continue }
    const url = urlOf(loaded, script.name)
    await linker.import(url, url).catch(env.report)
  }
  if (document === undefined || !parsed) return
  // The events of the written page fired before its scripts could listen: they hear them now.
  const Made = (frame as unknown as Frame).Event
  document.dispatchEvent(new Made('DOMContentLoaded', { bubbles: true }))
  ;(frame as unknown as EventTarget).dispatchEvent(new Made('load'))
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

/** Runs the background of `loaded`: the context is there at once, so a message sent meanwhile waits for it. */
export function startBackground (env: ExtensionEnv, loaded: Loaded, installed: { reason: 'install' | 'update', previousVersion?: string } | undefined, siblings: () => Loaded[]): void {
  const background = loaded.read.manifest['background'] as { service_worker?: string, scripts?: string[], page?: string, type?: string } | undefined
  if (background === undefined) return
  const { element, frame } = newFrame(env, loaded)
  let done = (): void => {}
  const ready = new Promise<void>((resolve) => { done = resolve })
  const context = documentContext(env, loaded, frame, 'background', ready, siblings, `${loaded.extension.url}_generated_background_page.html`)
  loaded.background = context
  if (loaded.read.manifest['manifest_version'] === 2) loaded.backgroundWindow = frame
  loaded.dispose.push(() => { context.dead = true; element.remove() })
  const base = loaded.extension.path
  const read = (name: string): string => {
    const text = env.files.read(joined(base, name))
    if (text === undefined) throw new Error(`Could not load background script '${name}'.`)
    return text
  }
  const run = async (): Promise<void> => {
    const worker = background.service_worker
    // Chrome allows no `import()` in a service worker.
    const refuse = worker === undefined
      ? undefined
      : () => new (frame['TypeError'] as TypeErrorConstructor ?? TypeError)('import() is disallowed on ServiceWorkerGlobalScope by the HTML specification. See https://github.com/w3c/ServiceWorker/issues/1356.')
    const classic = classicRunner(env, loaded, frame, refuse)
    const script = (name: string): void => { classic(read(name), urlOf(loaded, joined(base, name))) }
    if (worker !== undefined) {
      frame['importScripts'] = (...names: unknown[]) => {
        if (background.type === 'module') throw new TypeError('Module scripts don\'t support importScripts().')
        for (const name of names) script(String(name).replace(loaded.extension.url, ''))
      }
      frame['skipWaiting'] = async () => {}
      if (background.type === 'module') {
        const linker = extensionLinker(env, loaded, (code) => frame.eval(code), refuse)
        if (linker === undefined) throw new Error('this runtime runs no module service worker')
        await linker.run(read(worker), urlOf(loaded, joined(base, worker)))
      } else {
        script(worker)
      }
      await lifecycle(env, frame, 'install')
      await lifecycle(env, frame, 'activate')
    } else if (background.page !== undefined) {
      await writeExtensionPage(env, loaded, frame, joined(base, background.page))
    } else {
      for (const name of background.scripts ?? []) script(name)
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
