// `session.extensions` (and the session's older `loadExtension` and its relatives): the Chrome extensions of the app's
// own files that a session has loaded. Their content scripts run in the app's own pages as each document starts
// (`documentStarting`), their background in a hidden frame of the tab, and their pages in a window or frame of the app.
// Electron keeps no extension between runs, so an app loads them on each start, as it does here.

import { EventEmitter } from '../emitter.js'
import { electronEvent } from '../window-load.js'
import { tabOfContents } from './chrome-api.js'
import type { ExtensionEnv, Loaded, PageTarget, Contents } from './host.js'
import { end } from './hub.js'
import { injectPage, ownFrames } from './inject.js'
import { documentContext, extensionPath, startBackground, writeExtensionPage } from './pages.js'
import { readExtension } from './manifest.js'
import { dataAddress } from './resources.js'
import { createStore, storeFile } from './storage.js'
import type { RealmGlobal } from '../seams.js'
import type { PageWindow } from '../window-load.js'

export interface ExtensionsDeps {
  readonly env: Omit<ExtensionEnv, 'pagesOf'>
  /** The realm of the page of `contents`, where it has one. */
  readonly realmOf: (contents: Contents) => RealmGlobal | undefined
  /** `app.getPath('userData')`, under which the default session's storage is kept. */
  readonly folder: () => string
  /** The folder of a session's own data, under which its storage is kept; `undefined` for the default session. */
  readonly own?: ((session: unknown) => string | undefined) | undefined
  readonly write: (path: string, text: string) => void
  /** Whether `session` is one whose data is kept between runs; a temporary one loads no extension. */
  readonly persistent: (session: unknown) => boolean
}

interface SessionExtensions {
  readonly loaded: Map<string, Loaded>
  readonly api: ElectronExtensions
}

export interface ElectronExtensions extends EventEmitter {
  loadExtension: (path: string, options?: { readonly allowFileAccess?: boolean }) => Promise<Loaded['extension']>
  removeExtension: (id: string) => void
  getExtension: (id: string) => Loaded['extension'] | null
  getAllExtensions: () => Array<Loaded['extension']>
}

export interface ExtensionModel {
  readonly of: (session: unknown) => ElectronExtensions
  /** A page is about to run its scripts: content scripts of its session's extensions go in first. */
  readonly starting: (contents: Contents) => void
  /** The page an address of an extension names, for a window to write into a frame of its own. */
  readonly pageAt: (address: string) => { readonly write: (frame: PageWindow) => Promise<void> } | undefined
}

export function createExtensions (deps: ExtensionsDeps): ExtensionModel {
  const sessions = new Map<unknown, SessionExtensions>()
  const frames = new WeakMap<object, number>()
  let nextFrame = 1

  const frameId = (element: object): number => {
    let id = frames.get(element)
    if (id === undefined) { id = nextFrame++; frames.set(element, id) }
    return id
  }

  const pagesOf = (contents: Contents): PageTarget[] => {
    const realm = deps.realmOf(contents)
    // A `<webview>` has no realm of its own here: it is another site's page.
    if (realm === undefined || typeof (realm as { JSON?: unknown }).JSON !== 'object') return []
    const found: PageTarget[] = [{ realm, contents, frameId: 0, url: () => contents.getURL() }]
    for (const element of ownFrames(realm)) {
      try {
        const window = element.contentWindow as unknown as RealmGlobal & { location: Location }
        void window.location.href
        found.push({ realm: window, contents, frameId: frameId(element), url: () => window.location.href })
      } catch {}
    }
    return found
  }
  const env: ExtensionEnv = { ...deps.env, pagesOf }

  /** The documents content scripts have been put in, per extension. */
  const injected = new WeakMap<object, Set<Loaded>>()
  const inject = (loaded: Loaded, page: PageTarget): void => {
    const key = (page.realm.document ?? page.realm) as object
    let done = injected.get(key)
    if (done === undefined) { done = new Set(); injected.set(key, done) }
    if (done.has(loaded)) return
    done.add(loaded)
    try { injectPage(env, loaded, page) } catch (error) { env.report(error) }
  }

  const watched = new WeakSet<object>()
  const forSession = (session: unknown): Loaded[] => [...sessions.get(session)?.loaded.values() ?? []]

  /** A frame of the page that loads takes the content scripts of `all_frames`; one that names an extension page shows it. */
  const watch = (contents: Contents, realm: RealmGlobal): void => {
    const document = realm.document
    if (document?.addEventListener === undefined || watched.has(document)) return
    watched.add(document)
    document.addEventListener('load', (event) => {
      const element = event.target as HTMLIFrameElement | null
      if (element === null || !/^i?frame$/i.test((element as { tagName?: string }).tagName ?? '') || !ownFrames(realm).includes(element)) return
      for (const page of pagesOf(contents)) {
        if (page.frameId !== 0 && page.realm === (element.contentWindow as unknown)) for (const loaded of forSession(contents.session)) inject(loaded, page)
      }
    }, true)
    const Observer = (realm as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver
    if (Observer === undefined) return
    const picture = (element: HTMLImageElement): void => {
      const address = element.getAttribute('src') ?? ''
      for (const loaded of forSession(contents.session)) {
        const path = extensionPath(address, loaded)
        const data = path === undefined ? undefined : dataAddress(env.files, path)
        if (data !== undefined) element.setAttribute('src', data)
      }
    }
    const show = (element: HTMLIFrameElement): void => {
      const address = element.getAttribute('src') ?? ''
      const page = model.pageAt(address)
      if (page === undefined) return
      // Taken off before the browser navigates to it, which would end on its error page.
      element.removeAttribute('src')
      void page.write(element.contentWindow as unknown as PageWindow).then(() => { element.dispatchEvent(new (realm as unknown as { Event: typeof Event }).Event('load')) }, env.report)
    }
    new Observer((records) => {
      for (const record of records) {
        const found = record.type === 'attributes' ? [record.target as Element] : [...record.addedNodes].filter((node) => (node as Element).querySelectorAll !== undefined) as Element[]
        for (const node of found) {
          for (const element of node.matches?.('iframe, img') === true ? [node] : [...node.querySelectorAll?.('iframe, img') ?? []]) {
            if (element.tagName === 'IMG') picture(element as HTMLImageElement)
            else show(element as HTMLIFrameElement)
          }
        }
      }
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] })
  }

  /** What ends the context of the extension page a frame shows: the next one written into it takes its place. */
  const showing = new WeakMap<object, () => void>()

  const extensionContext = (loaded: Loaded, frame: PageWindow, path: string, address: string): Promise<void> => {
    let done = (): void => {}
    const ready = new Promise<void>((resolve) => { done = resolve })
    showing.get(frame)?.()
    const context = documentContext(env, loaded, frame as never, 'page', ready, () => forSession(loaded.session), address)
    const gone = (): void => { end(loaded.contexts, context) }
    showing.set(frame, gone)
    // A page shown in a window or in a frame of a page is in that tab, as Chrome says of a sender.
    const where = (): PageTarget | undefined => env.contentsOf(loaded.session).flatMap(pagesOf).find((each) => each.realm === (frame as unknown))
    const sender = context.sender
    Object.defineProperty(context, 'tab', { get: () => where()?.contents.id })
    Object.defineProperty(context, 'sender', {
      value: () => {
        const found = where()
        return found === undefined ? sender() : { ...sender(), tab: tabOfContents(found.contents), frameId: found.frameId }
      }
    })
    // Listened for once the page is written: `document.open()` takes every listener off the window.
    const written = (): void => { (frame as unknown as { addEventListener?: (type: string, listener: () => void) => void }).addEventListener?.('pagehide', gone) }
    return writeExtensionPage(env, loaded, frame, path, written).finally(done)
  }

  const remove = (session: unknown, id: string): boolean => {
    const state = sessions.get(session)
    const loaded = state?.loaded.get(id)
    if (state === undefined || loaded === undefined) return false
    state.loaded.delete(id)
    for (const context of [...loaded.contexts]) end(loaded.contexts, context)
    for (const off of loaded.dispose.splice(0)) off()
    emit(session, 'extension-unloaded', loaded.extension)
    return true
  }

  const emit = (session: unknown, name: string, extension: Loaded['extension']): void => {
    for (const emitter of [sessions.get(session)?.api, session as EventEmitter | undefined]) {
      try { emitter?.emit?.(name, electronEvent(), extension) } catch (error) { env.report(error) }
    }
  }

  const stateFile = (folder: string, id: string): string => `${folder}/Extension State/${id}.json`
  const settingsFile = (folder: string, id: string): string => `${folder}/Extension Settings/${id}.json`
  const stateIn = (path: string): { version?: string, apart?: boolean } => {
    try { return JSON.parse(env.files.read(path) ?? '{}') as { version?: string, apart?: boolean } } catch { return {} }
  }

  /**
   * A state file without `apart` is of a run that kept one folder for every session. A partition with nothing of its own
   * takes a copy of what is there, unless the default session or another partition has had it since.
   */
  const takeShared = (id: string, folder: string): void => {
    if (env.files.read(stateFile(folder, id)) !== undefined || env.files.read(settingsFile(folder, id)) !== undefined) return
    const shared = stateIn(stateFile(deps.folder(), id))
    if (shared.version === undefined || shared.apart === true) return
    for (const file of [stateFile, settingsFile]) {
      const text = env.files.read(file(deps.folder(), id))
      if (text !== undefined) deps.write(file(folder, id), text)
    }
    deps.write(stateFile(deps.folder(), id), JSON.stringify({ ...shared, apart: true }))
  }

  const installedState = (folder: string, id: string, version: string): { reason: 'install' | 'update', previousVersion?: string } | undefined => {
    const path = stateFile(folder, id)
    const { version: previous, apart } = stateIn(path)
    if (previous !== version || apart !== true) deps.write(path, JSON.stringify({ version, apart: true }))
    if (previous === version) return undefined
    return previous === undefined ? { reason: 'install' } : { reason: 'update', previousVersion: previous }
  }

  const load = async (session: unknown, path: unknown, options?: { readonly allowFileAccess?: boolean }): Promise<Loaded['extension']> => {
    if (typeof path !== 'string') throw new TypeError('Error processing argument at index 0, conversion failure from undefined')
    if (!path.startsWith('/')) throw new Error('The path to the extension in \'loadExtension\' must be absolute')
    if (!deps.persistent(session)) throw new Error('Extensions cannot be loaded in a temporary session')
    if (!env.files.isDirectory(path)) throw new Error(`Extension directory not found: ${path}`)
    let read
    try {
      read = readExtension(env.files, path, env.language())
    } catch (error) {
      throw new Error(`Loading extension at ${path} failed with: ${(error as Error).message}`)
    }
    if (read.warnings.length > 0) console.warn(`(electron) ExtensionLoadWarning: Warnings loading extension at ${path}:\n  ${read.warnings.join('\n  ')}`)
    remove(session, read.id)
    const own = deps.own?.(session)
    if (own !== undefined) takeShared(read.id, own)
    const folder = (): string => own ?? deps.folder()
    const extension = Object.freeze({ id: read.id, manifest: read.manifest, name: read.name, path, url: `chrome-extension://${read.id}/`, version: read.version })
    const loaded: Loaded = {
      extension, read, session,
      store: createStore(storeFile({ read: env.files.read, write: deps.write }, folder, read.id)),
      allowFileAccess: options?.allowFileAccess === true,
      contexts: new Set(),
      registered: new Map(),
      background: undefined,
      backgroundWindow: undefined,
      reload: () => { env.task(() => { void load(session, path, options).catch(env.report) }) },
      dispose: []
    }
    let state = sessions.get(session)
    if (state === undefined) { state = { loaded: new Map(), api: apiOf(session) }; sessions.set(session, state) }
    state.loaded.set(read.id, loaded)
    emit(session, 'extension-loaded', extension)
    try { startBackground(env, loaded, installedState(folder(), read.id, read.version), () => forSession(session)) } catch (error) { env.report(error) }
    emit(session, 'extension-ready', extension)
    return extension
  }

  const apiOf = (session: unknown): ElectronExtensions => {
    const api = new EventEmitter() as ElectronExtensions
    api.loadExtension = async (path, options) => await load(session, path, options)
    api.removeExtension = (id) => { remove(session, id) }
    api.getExtension = (id) => sessions.get(session)?.loaded.get(id)?.extension ?? null
    api.getAllExtensions = () => forSession(session).map((each) => each.extension)
    return api
  }

  const model: ExtensionModel = {
    of (session) {
      let state = sessions.get(session)
      if (state === undefined) { state = { loaded: new Map(), api: apiOf(session) }; sessions.set(session, state) }
      return state.api
    },
    starting (contents) {
      const loaded = forSession(contents.session)
      if (loaded.length === 0) return
      const [top] = pagesOf(contents)
      if (top === undefined) return
      for (const each of loaded) inject(each, top)
      watch(contents, top.realm)
    },
    pageAt (address) {
      if (!address.startsWith('chrome-extension://')) return undefined
      for (const { loaded } of sessions.values()) {
        for (const each of loaded.values()) {
          const path = extensionPath(address, each)
          if (path !== undefined) return { write: async (frame) => { await extensionContext(each, frame, path, address) } }
        }
      }
      return undefined
    }
  }
  return model
}
