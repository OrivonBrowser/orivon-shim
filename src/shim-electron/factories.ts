// The real parts of the Electron runtime, and every file that adds to `electron`, as the one list `runtime.ts`
// composes. The page's `electron` module (`index.ts`) and the shared runtime of a built app both start from
// `REAL_FACTORIES`, so the two hold the same modules. This is the only file that imports more than one part.
//
// A module file knows nothing of the runtime: it exports a function of what it needs (`createDialog(orivon)`,
// `createClipboard(deps)`). Each wrapper below is that file's `ModuleFactory`: it hands the file its share of the
// composed parts, read off the realm the runtime is composed in, and names the export. The wrappers are listed in
// `MODULES`, and `REAL_FACTORIES` gives the runtime one factory over them, `withRows` of `inert.ts`, which adds to
// what they built the members the support rows say do nothing, reject or throw.

import { createAppCore } from './app.js'
import { addSessionMembers } from './app-session-members.js'
import type { BootConfig, BundleRef } from './boot-contract.js'
import { createWindowModel, placesOf, viewsOf, windowOptions } from './browser-window.js'
import { createServedPages } from './served-page.js'
import { ClipboardItem } from './clipboard-item.js'
import { createClipboard, ASYNC_FROM } from './clipboard.js'
import { MIRRORS } from './clipboard-mirror.js'
import { holdFocus, pageFocused } from './focus-order.js'
import { createImportCertificate } from './client-certificates.js'
import { createContentTracing } from './content-tracing.js'
import { createCookieStorage, type CookieFs } from './cookie-storage.js'
import { contextBridgeModule } from './context-bridge.js'
import { watchDownloads, type WatchedFs } from './downloads-watch.js'
import { installExtensions } from './extensions/module.js'
import { moduleToolkit } from './esm-link.js'
import { createDesktopCapturer, type LegacyNavigator } from './desktop-capturer.js'
import { createDialog, dialogDeps } from './dialog.js'
import type { DialogWindow } from './message-box.js'
import type { LayerTheme } from './page-layer.js'
import { createGetFileIcon } from './file-icon.js'
import type { FileReader } from './file-response.js'
import { installFileUrlRewrite, type FileUrlScope } from './file-urls.js'
import { browserUserAgent, identityStep } from './identity.js'
import { withRows } from './inert.js'
import { createGetGpuInfo, type GpuRealm } from './gpu-info.js'
import { createIpcBus, ipcModule } from './ipc.js'
import type { NodeLayer } from './main-fetch.js'
import { createMenuHost } from './menu-host.js'
import { createNativeImage, type NativeImageModule } from './native-image.js'
import { createNativeTheme, type ThemeRealm } from './native-theme.js'
import { createNetLog, type NetLog } from './net-log.js'
import type { Streams } from './net-request.js'
import { emulatePage, emulationOf } from './net-emulation.js'
import { createNet, createSessionFetch, type MainNetwork, type NetRealm } from './net.js'
import { openToOtherOrigins } from './other-origins.js'
import { createPageRequests, type PageContents, type PageRequests } from './page-requests.js'
import { createPowerMonitor, type PowerRealm } from './power-monitor.js'
import { createPowerSaveBlocker } from './power-save-blocker.js'
import type { Lookup } from './resolve-host.js'
import { createProtocol, schemeTable, type SchemeTable } from './protocol.js'
import { createSafeStorage, type KeyLocks, type SafeStorageNode } from './safe-storage.js'
import { createScreen, type ScreenRealm } from './screen.js'
import type { CreateWindowModel, ModuleFactory, RealmGlobal, RuntimeApi, RuntimeEnv, RuntimeFactories } from './seams.js'
import { appLogin, proxyLayer } from './proxy-realm.js'
import { appUserAgent, createSession, sessionConnections, sessionProxy, type ElectronSession } from './session.js'
import { switchedProxy, type SwitchLine } from './session-proxy.js'
import { createSessionPages, type SessionPages } from './session-pages.js'
import { createServiceWorkerWatch, type ServiceWorkerWatch } from './session-service-workers.js'
import type { DownloadFs } from './download-item.js'
import { cookieAccess } from './session-cookies.js'
import { createShell, type ShellDeps, type TrashFs } from './shell.js'
import { Tray } from './tray.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { notConsidered, refusingProxy } from './unimplemented.js'
import { createUnlisted } from './unlisted.js'
import { preloadFile } from './preload-file.js'
import { listedProcesses, unlistedPreload, utilityProcessModule } from './utility-process.js'
import { refuse } from './errors.js'
import { askOfShown, realmOf, dropDocument, type WebContents } from './web-contents.js'
import { installSiteFrames } from './site-frames.js'
import { createWebFrame } from './web-frame.js'
import { createWebFrameMain, type WebFrameMain } from './web-frame-main.js'
import { pageRuntimeOf } from './runtime.js'
import { webRequestHooks } from './web-request.js'

export { createPageHost } from './page-hold.js'

const warn = (message: string, error?: unknown): void => { console.warn(message, error) }

/** `file-urls.ts`: patches the realm so a `file:` address of the app's own files loads. It adds nothing to `electron`. */
const fileUrlsModule: ModuleFactory = ({ global }) => {
  installFileUrlRewrite(global as FileUrlScope)
  return {}
}

/** Boxes are drawn over the page of the painted window they are given, else in this realm's page, in the colours of its `nativeTheme`, which is read when one is up. */
const dialogModule: ModuleFactory = ({ orivon, global, electron, windows }) => {
  const nativeTheme = (): LayerTheme => electron().nativeTheme as LayerTheme
  return {
    dialog: createDialog(orivon, {
      ...dialogDeps(),
      window: (parent) => (placesOf(windows)?.realm(parent) ?? (global.document === undefined ? undefined : global)) as DialogWindow | undefined,
      theme: {
        get shouldUseDarkColors () { return nativeTheme().shouldUseDarkColors },
        on: (event, listener) => nativeTheme().on(event, listener),
        removeListener: (event, listener) => nativeTheme().removeListener(event, listener)
      }
    })
  }
}

const safeStorageModule: ModuleFactory = ({ orivon, global, electron }) => ({
  safeStorage: createSafeStorage(orivon, {
    node: () => safeStorageNode(global),
    locks: () => (global.navigator as { locks?: KeyLocks } | undefined)?.locks,
    folder: () => (electron().app as { getPath: (name: string) => string }).getPath('sessionData'),
    warn
  })
})

/** `nativeImage` of the realm: `createFromPath` reads the app's own files through the `fs` of its Node layer. */
function imagesOf (global: RealmGlobal): NativeImageModule {
  return createNativeImage({ readFile: (path) => readAppFile(global, path) })
}

/** A file of the app's, read at once through the `fs` of the realm's Node layer. */
function readAppFile (global: RealmGlobal, path: string): Uint8Array | undefined {
  try {
    return (runtimeOf(global)?.require('fs') as { readFileSync?: (path: string) => Uint8Array } | undefined)?.readFileSync?.(path)
  } catch {
    return undefined
  }
}

/** `nativeImage`, and `app.getFileIcon`, which answers one. */
const nativeImageModule: ModuleFactory = ({ global, app }) => {
  const images = imagesOf(global)
  Object.assign(app.app, { getFileIcon: createGetFileIcon(images) })
  return { nativeImage: refusingProxy(images, (member) => notConsidered(`nativeImage.${member}`), REFUSED_MEMBERS.nativeImage ?? []) }
}

/** The version of the Electron the app was built for, which the boot or the identity script states; the newest where neither did. */
function electronVersion (global: RealmGlobal, built: string | undefined): number {
  const stated = built ?? (global as { process?: { versions?: { electron?: string } } }).process?.versions?.electron
  const major = Number.parseInt(stated ?? '', 10)
  return Number.isNaN(major) ? ASYNC_FROM : major
}

/** A realm with no document (a worker) has no copy or paste to hear, so the clipboard is what the app wrote there. */
const clipboardModule: ModuleFactory = ({ global, config }) => ({
  clipboard: createClipboard({
    document: global.document ?? new EventTarget(),
    navigator: global.navigator ?? {},
    BrowserItem: (global as { ClipboardItem?: new (items: Record<string, Blob>) => unknown }).ClipboardItem,
    images: imagesOf(global),
    electron: electronVersion(global, config?.identity.electron),
    warn
  }, (mirror, atFocus) => {
    MIRRORS.set(global, mirror)
    holdFocus(global, atFocus)
  }),
  ClipboardItem
})

/**
 * `shell.openExternal` opens through the `open` the realm has as the runtime is composed, which is before any code
 * of the app runs. The window model replaces `window.open` once an app sets a window-open handler, to put the
 * windows the page asks for to that handler; an address the app itself hands to `shell.openExternal` is not one of
 * those, so it never passes through the handler: a handler that denies every window does not block it, and one that
 * answers by calling `shell.openExternal` is not asked again. The calls on files go through the `fs` of the realm's
 * Node layer, read at each call, which is the site's own files.
 */
const shellModule: ModuleFactory = ({ global, electron }) => {
  const own = global.open
  return {
    shell: createShell({
      open: (url, target, features) => {
        if (typeof own !== 'function') throw new TypeError('this realm has no window.open')
        return (own as (...args: string[]) => unknown).call(global, url, target, features)
      },
      fs: () => runtimeFs(global) as ReturnType<ShellDeps['fs']>,
      home: () => (electron().app as { getPath: (name: string) => string }).getPath('home'),
      realm: global as unknown as ShellDeps['realm'],
      theme: () => electron().nativeTheme as ReturnType<ShellDeps['theme']>
    })
  }
}

/** A realm with no document or wake lock (a worker): the blocker warns once and answers as if nothing were held. */
const powerSaveBlockerModule: ModuleFactory = ({ global }) => ({
  powerSaveBlocker: createPowerSaveBlocker({
    navigator: global.navigator ?? {},
    document: global.document ?? Object.assign(new EventTarget(), { visibilityState: 'hidden' }),
    warn
  })
})

const desktopCapturerModule: ModuleFactory = ({ global }) => ({
  desktopCapturer: refusingProxy(createDesktopCapturer({
    mediaDevices: global.navigator?.mediaDevices,
    navigator: global.navigator as LegacyNavigator | undefined,
    document: { createElement: ((tag: string) => (global.document as Document).createElement(tag)) as Document['createElement'] },
    images: imagesOf(global),
    onGesture: (run) => { for (const type of ['pointerdown', 'keydown']) global.document?.addEventListener(type, run, true) },
    random: () => crypto.randomUUID()
  }), (member) => notConsidered(`desktopCapturer.${member}`), REFUSED_MEMBERS.desktopCapturer ?? [])
})

/** `Menu` and `MenuItem`, and what shows them: the application menu a runtime keeps is its own. */
const menuModule: ModuleFactory = ({ global, windows, app, page, electron, report }) => ({
  ...createMenuHost({
    global,
    windows,
    app: app.app,
    theme: () => electron().nativeTheme as ReturnType<Parameters<typeof createMenuHost>[0]['theme']>,
    page,
    options: windowOptions,
    places: placesOf(windows),
    report
  })
})

/** `app.getPath('downloads')` starts the watch that hands what is written there to the browser. It adds no export. */
const downloadsModule: ModuleFactory = ({ global, app }) => {
  const paths = app.app as unknown as { getPath: (name: string) => string }
  const answer = paths.getPath.bind(paths)
  const watched = new Set<string>()
  paths.getPath = (name) => {
    const folder = answer(name)
    const fs = runtimeModule<WatchedFs>(global, 'fs')
    if (name === 'downloads' && !watched.has(folder) && fs !== undefined && global.document !== undefined) {
      watched.add(folder)
      watchDownloads(folder, fs, global.document, warn)
    }
    return folder
  }
  return {}
}

const trayModule: ModuleFactory = () => ({ Tray })

/**
 * The realm's Node layer: the `http`, `https`, `zlib` and `fs` of its runtime, which `require` answers once a built
 * app's runtime script, or the plugin's `electron` module of a page with no boot, has given them. A runtime that lacks
 * one of them has no layer: each read asks again, so a layer that arrives later is found.
 */
function runtimeOf (global: RealmGlobal): RuntimeApi | undefined {
  return global.__orivonElectron?.runtime ?? pageRuntimeOf(global)
}

function nodeLayer (global: RealmGlobal): NodeLayer | undefined {
  const runtime = runtimeOf(global)
  if (runtime === undefined) return undefined
  try { return { http: runtime.require('http'), https: runtime.require('https'), zlib: runtime.require('zlib') } as NodeLayer } catch { return undefined }
}

function runtimeFs (global: RealmGlobal): (CookieFs & TrashFs) | undefined {
  try { return (runtimeOf(global)?.require('fs') as { promises?: CookieFs & TrashFs } | undefined)?.promises } catch { return undefined }
}

/** What `safeStorage` takes of the realm's Node layer, read at each use. */
function safeStorageNode (global: RealmGlobal): SafeStorageNode | undefined {
  const runtime = runtimeOf(global)
  const fs = runtimeFs(global) as SafeStorageNode['fs'] | undefined
  if (runtime === undefined || fs === undefined) return undefined
  try { return { crypto: runtime.require('crypto') as SafeStorageNode['crypto'], fs } } catch { return undefined }
}

/** A module of the realm's Node layer, or `undefined` in a page with none. */
function runtimeModule<T> (global: RealmGlobal, name: string): T | undefined {
  try { return runtimeOf(global)?.require(name) as T | undefined } catch { return undefined }
}

/** The stream classes and `Buffer` `net.request` is made of. */
function streamsOf (global: RealmGlobal): Streams | undefined {
  const stream = runtimeModule<{ Writable: unknown, Readable: unknown }>(global, 'stream')
  const Buffer = runtimeModule<{ Buffer: Streams['Buffer'] }>(global, 'buffer')?.Buffer
  return stream === undefined || Buffer === undefined ? undefined : { Writable: stream.Writable, Readable: stream.Readable, Buffer }
}

/** The default session of the realm's `electron`, read at each use; `undefined` while there is none. */
function defaultSession (electron: RuntimeEnv['electron']): unknown {
  try { return (electron().session as { defaultSession?: unknown } | undefined)?.defaultSession } catch { return undefined }
}

/** A request body as a `webRequest` listener reads it: a `Buffer` of the realm's Node layer, or the bytes as they are where it has none. */
function asBuffer (global: RealmGlobal, data: Uint8Array): unknown {
  try {
    const { Buffer } = runtimeOf(global)?.require('buffer') as { Buffer?: { from: (bytes: ArrayBufferLike, offset: number, length: number) => unknown } }
    return Buffer?.from(data.buffer, data.byteOffset, data.byteLength) ?? data
  } catch { return data }
}

/** The user agent `contents.setUserAgent` was given: `getUserAgent` answers the page's own until then. */
function pageUserAgent (global: RealmGlobal, contents: unknown): string | undefined {
  const agent = (contents as { getUserAgent?: () => string } | undefined)?.getUserAgent?.()
  return agent === undefined || agent === '' || agent === global.navigator?.userAgent ? undefined : agent
}

/** `app.userAgentFallback` where the app assigned one. */
function fallbackUserAgent (global: RealmGlobal, electron: RuntimeEnv['electron']): string | undefined {
  try {
    const agent = (electron().app as { userAgentFallback?: string } | undefined)?.userAgentFallback
    return agent === undefined || agent === '' || agent === global.navigator?.userAgent ? undefined : agent
  } catch { return undefined }
}

/** The schemes the realm's `protocol` serves. */
function schemesOf (electron: RuntimeEnv['electron']): SchemeTable | undefined {
  try { return schemeTable(electron().protocol) } catch { return undefined }
}

/** The pages of each runtime, which `protocol` and `session.webRequest` wrap. */
const pageRequests = new WeakMap<object, PageRequests>()

/**
 * What a request the shim's client sends in `session` goes with, each read at the request: the session's cookies and
 * its `webRequest` hooks; the user agent the app gave its `setUserAgent`, as Electron sends it, and else the browser's
 * own, which a server receives from every other request of the page; the session's open connections, where the
 * request's is noted; and the realm's Node layer to send it with.
 */
function sessionNetwork (global: RealmGlobal, electron: RuntimeEnv['electron'], session: () => unknown, contents?: unknown): MainNetwork {
  const of = (): { cookies?: unknown, webRequest?: unknown } | undefined => session() as { cookies?: unknown, webRequest?: unknown } | undefined
  return {
    session,
    cookies: () => of()?.cookies,
    emulation: () => emulationOf(session()),
    node: () => nodeLayer(global),
    userAgent: () => pageUserAgent(global, contents) ?? appUserAgent(of()) ?? fallbackUserAgent(global, electron) ?? browserUserAgent(global.navigator),
    schemes: () => schemesOf(electron),
    fs: () => runtimeFs(global) as unknown as FileReader | undefined,
    dns: () => runtimeModule<Lookup>(global, 'dns'),
    hooks: () => webRequestHooks(of()?.webRequest),
    connections: () => sessionConnections(of()),
    proxy: () => sessionProxy(of()),
    warn: (message) => { warn(message) }
  }
}

/**
 * The bundle the build of `config` made of the preload script at `path`, which `api` was given. Where it made none, the
 * file is read from the app's own files as each page is loaded (`preload-file.ts`). A name more than one bundle has is
 * refused.
 */
function preloadBundle (global: RealmGlobal, config: BootConfig, api: string, path: string): BundleRef {
  const listed = { ...config, processes: config.preloads ?? {} }
  const found = listedProcesses(listed, path)
  if (found.length === 0) {
    const read = (): string | undefined => {
      const bytes = readAppFile(global, path)
      return bytes === undefined ? undefined : new TextDecoder().decode(bytes)
    }
    return preloadFile(path, read, unlistedPreload(api, path, listed, found))
  }
  if (found.length > 1) throw refuse(api, 'desktop-shell', unlistedPreload(api, path, listed, found))
  return listed.processes[found[0]!]!
}

/** What each runtime's pages do for the app's sessions. */
const sessionPages = new WeakMap<object, SessionPages>()

const workerWatches = new WeakMap<object, ServiceWorkerWatch>()

/** The one view of the site's service workers for the realm: the sessions list it and the pages tell it what they register. */
function workerWatch (global: any, report: (error: unknown) => void): ServiceWorkerWatch {
  let made = workerWatches.get(global)
  if (made === undefined) {
    made = createServiceWorkerWatch({ container: () => global.navigator?.serviceWorker, report })
    workerWatches.set(global, made)
  }
  return made
}

/**
 * The window model, given what the page of a window an app opens with `webSecurity: false` gets, and the page of a view
 * with no boot: a `fetch` that sends a request to another origin through the shim's client, in the session of the
 * page's `webContents` (`other-origins.ts`). The Node layer that sends it is the tab's.
 */
const windowModel: CreateWindowModel = (env) => {
  const network = (contents: PageContents): MainNetwork => sessionNetwork(env.global, env.electron, () => contents.session, contents)
  const pages: PageRequests = createPageRequests({
    schemes: () => schemesOf(env.electron),
    tab: () => ({ realm: env.global, contents: model.tab }),
    network: (contents) => {
      const sent = network(contents)
      return {
        hooks: () => sent.hooks?.(),
        deps: { node: sent.node, cookies: () => cookieAccess(sent.cookies()), userAgent: sent.userAgent, hooks: sent.hooks, connections: sent.connections, proxy: sent.proxy, schemes: sent.schemes, warn: sent.warn }
      }
    }
  })
  pageRequests.set(env.global, pages)
  const of = createSessionPages({
    tab: () => ({ realm: env.global, contents: model.tab }),
    defaultSession: () => defaultSession(env.electron),
    fs: () => runtimeFs(env.global) as unknown as DownloadFs | undefined,
    downloads: () => (env.electron().app as { getPath: (name: string) => string }).getPath('downloads'),
    report: env.report,
    joined: (realm) => { workerWatch(env.global, env.report).follow(realm.navigator?.serviceWorker) }
  })
  sessionPages.set(env.global, of)
  const model = createWindowModel(env, {
    served: createServedPages(env, identityStep),
    pageRealm: (realm, contents) => {
      emulatePage(realm, () => contents.session); pages.add(realm, contents); of.add(realm, contents); MIRRORS.get(env.global)?.follow(realm)
      // The browser gives the tab's page alone a `<webview>` of its own.
      if (realm !== env.global) return
      installSiteFrames(realm, {
        orivon: env.orivon,
        session: () => contents.session,
        served: (url) => schemesOf(env.electron)?.handles(url) === true,
        opens: (page) => { askOfShown(contents as WebContents, page) },
        report: env.report
      })
    },
    schemes: () => schemesOf(env.electron),
    ...(env.config === null ? {} : { preload: (path: string) => preloadBundle(env.global, env.config!, '<webview preload>', path),
      // A window's own preload is the bundle the build made, unless it names a file that is not one of the app's install.
      windowPreload: (path: string) => {
        const config = env.config!
        const installed = path.startsWith(`${config.appPath}/`)
        const listed = listedProcesses({ ...config, processes: config.preloads ?? {} }, path).length > 0
        return listed || (installed && config.preload !== null) ? undefined : preloadBundle(env.global, config, 'webPreferences.preload', path)
      }
    }),
    openToOtherOrigins: (realm, contents, page) => {
      // A view's empty page joins here and nowhere else.
      if (page !== undefined && page.apart !== true) {
        of.add(realm, contents)
        MIRRORS.get(env.global)?.follow(realm)
      }
      const sent = network(contents)
      openToOtherOrigins(realm, {
        node: sent.node,
        cookies: () => cookieAccess(sent.cookies()),
        userAgent: sent.userAgent,
        hooks: sent.hooks,
        connections: sent.connections,
        proxy: sent.proxy,
        schemes: sent.schemes,
        webContents: contents,
        origin: page?.origin,
        cors: page?.cors,
        allows: page?.allows,
        warn: sent.warn
      })
    }
  })
  return model
}

/**
 * Each session's `fetch` is main's network in that session, and its `protocol` the `protocol` module, read off the
 * realm's `electron` when used. The cookies with an expiry of a persistent session are kept in the session folder of
 * the app's own files, a partition's in its folder there.
 */
const sessionModule: ModuleFactory = ({ global, config, electron, app, windows, task, report }) => {
  // The command line's proxy, given to each session as the app launches, and at once to one made later.
  const unlaunched: ElectronSession[] = []
  let launched = false
  const switched = (session: ElectronSession): void => {
    const config = switchedProxy((app.app as { commandLine?: SwitchLine }).commandLine)
    if (config !== undefined) void session.setProxy(config).catch(report)
  }
  const created = (session: ElectronSession): void => {
    if (launched) switched(session)
    else unlaunched.push(session)
    app.app.emit('session-created', session)
  }
  const sessionData = (): string => (electron().app as { getPath: (name: string) => string }).getPath('sessionData').replace(/\/+$/, '')
  const module = addSessionMembers(createSession({
    created,
    userAgent: () => global.navigator?.userAgent ?? '',
    fetchOf: (session: ElectronSession) => createSessionFetch(global as NetRealm, 'session.fetch', sessionNetwork(global, electron, () => session)),
    listening: () => { pageRequests.get(global)?.arm() },
    dns: () => runtimeModule<Lookup>(global, 'dns'),
    protocol: () => electron().protocol,
    storage: (folder) => createCookieStorage({
      locks: () => global.navigator?.locks,
      fs: () => runtimeFs(global),
      folder: () => folder === '' ? sessionData() : folder.startsWith('/') ? folder : `${sessionData()}/${folder}`
    }),
    wordStorage: (folder) => createCookieStorage({
      locks: () => global.navigator?.locks,
      fs: () => runtimeFs(global),
      folder: () => folder === '' ? sessionData() : folder.startsWith('/') ? folder : `${sessionData()}/${folder}`
    }, 'Custom Dictionary.txt'),
    sessionData,
    proxy: (session: ElectronSession) => ({
      layer: () => proxyLayer(runtimeOf(global)),
      home: () => global.location?.origin,
      userAgent: () => appUserAgent(session) ?? browserUserAgent(global.navigator),
      login: async (challenge, url) => await appLogin(electron().app as never, challenge, url, report)
    }),
    preload: config === null
      ? undefined
      : (api, path) => preloadBundle(global, config, api, path),
    pages: () => sessionPages.get(global),
    serviceWorkers: () => workerWatch(global, report),
    ownOrigin: () => global.location?.origin,
    report,
    warn: (message) => { warn(message) },
    bytes: (data) => asBuffer(global, data)
  }))
  // `session.netLog`, on the prototype every session shares; `tracingModule` says how each one is made.
  const shared = Object.getPrototypeOf(module.defaultSession) as object
  Object.defineProperty(shared, 'netLog', { configurable: true, get (this: object) { return sessionLogs.get(global)?.(this) } })
  // The default session is made before the app can listen for it.
  app.app.once('will-finish-launching', () => {
    launched = true
    for (const session of [module.defaultSession, ...unlaunched.splice(0)]) switched(session)
    app.app.emit('session-created', module.defaultSession)
  })
  installExtensions({
    tab: global,
    app: app.app as unknown as { getPath: (name: string) => string },
    core: app,
    session: module,
    fs: () => runtimeModule(global, 'fs'),
    crypto: () => runtimeModule(global, 'crypto'),
    modules: () => moduleToolkit(runtimeModule(global, 'module')),
    contents: () => contentsOf(windows),
    realmOf,
    task,
    report
  })
  return { session: module }
}

/** A scheme's handler is asked through the table of this module; the site's own `fetch` is the one there before any wrapping. */
const protocolModule: ModuleFactory = ({ global, electron }) => {
  const own = (global as { fetch?: (input: unknown, init?: unknown) => Promise<Response> }).fetch
  const protocol = createProtocol({
    page: async (input, init) => await own!.call(global, input, init),
    fs: () => runtimeFs(global) as unknown as FileReader | undefined,
    http: async (url, init, session) => await ((session ?? electron().net) as { fetch: (input: unknown, init: unknown) => Promise<Response> }).fetch(url, { ...init, bypassCustomProtocolHandlers: true }),
    bytes: (data) => asBuffer(global, data),
    origin: () => global.location?.origin,
    isReady: () => (electron().app as { isReady: () => boolean }).isReady()
  })
  schemeTable(protocol)?.onFirst(() => { pageRequests.get(global)?.arm() })
  return { protocol }
}

const nativeThemeModule: ModuleFactory = ({ global }) => ({ nativeTheme: createNativeTheme(global as ThemeRealm) })

const webFrameModule: ModuleFactory = ({ global }) => ({ webFrame: createWebFrame(global) })

const powerMonitorModule: ModuleFactory = ({ global }) => ({ powerMonitor: createPowerMonitor(global as PowerRealm) })

/** `app.getGPUInfo`: given to the app core's `app`; it adds no export. */
const gpuInfoModule: ModuleFactory = ({ app, global }) => {
  ;(app.app as unknown as { getGPUInfo: unknown }).getGPUInfo = createGetGpuInfo(global as GpuRealm)
  return {}
}

/** `net.fetch` is main's network in the default session, which is read off the realm's `electron` when a request is made. */
const netModule: ModuleFactory = ({ global, electron }) => ({
  net: createNet(global as NetRealm, sessionNetwork(global, electron, () => defaultSession(electron)), {
    streams: () => streamsOf(global),
    network: ({ session, partition }) => sessionNetwork(global, electron, () => session ?? (typeof partition === 'string'
      ? (electron().session as { fromPartition: (name: string) => unknown }).fromPartition(partition)
      : defaultSession(electron)))
  })
})

const screenModule: ModuleFactory = ({ global }) => ({ screen: createScreen(global as ScreenRealm) })

/**
 * A page with no boot is open before any window loads it. Its `webContents` answers the page's own address from
 * `getURL()`, and `event.senderFrame.url` with it, until a window is loaded with another. It adds nothing to `electron`.
 */
const ownAddressModule: ModuleFactory = ({ config, windows, global }) => {
  if (config !== null) return {}
  const { tab } = windows
  const loaded = tab.getURL.bind(tab)
  tab.getURL = () => loaded() || (global.location?.href ?? '')
  return {}
}

/** Every `webContents` there is that is not closed, the tab's first. */
function contentsOf (windows: Parameters<ModuleFactory>[0]['windows']): unknown[] {
  return [...new Set<unknown>([windows.tab, ...windows.all().map((window) => window.webContents), ...viewsOf(windows)?.contents() ?? []])]
    .filter((contents) => (contents as { isDestroyed?: () => boolean }).isDestroyed?.() !== true)
}

/** `electron.webFrameMain`: the frames of those pages (`web-frame-main.ts`). */
const webFrameMainModule: ModuleFactory = ({ windows }) => ({
  webFrameMain: refusingProxy(createWebFrameMain(() => contentsOf(windows).map((contents) => (contents as { mainFrame: WebFrameMain }).mainFrame)),
    (member) => notConsidered(`webFrameMain.${member}`), REFUSED_MEMBERS.webFrameMain ?? [])
})

/**
 * `electron.webContents`, the module: every `webContents` there is, the tab's first, which exists whether or not a
 * window was constructed, then the windows' and the views' that are not closed; one by its id, or `undefined`; and the
 * focused one, which is the tab's while its document has the focus and `null` otherwise, a later window's page being
 * hidden. Any other member throws by name.
 */
const webContentsModule: ModuleFactory = ({ windows, global }) => {
  const all = (): unknown[] => contentsOf(windows)
  return {
    webContents: refusingProxy({
      getAllWebContents: all,
      fromId: (id: number) => all().find((contents) => (contents as { id: number }).id === id),
      getFocusedWebContents: () => pageFocused(global.document) ? windows.tab : null,
      fromDevToolsTargetId: (id: string) => all().find((contents) => (contents as { getOrCreateDevToolsTargetId: () => string }).getOrCreateDevToolsTargetId() === id),
      fromFrame: (frame: unknown) => all().find((contents) => (contents as { mainFrame: WebFrameMain }).mainFrame.framesInSubtree.includes(frame as WebFrameMain))
    }, (member) => notConsidered(`webContents.${member}`), REFUSED_MEMBERS.webContents ?? [])
  }
}

/**
 * What `@electron/remote` has beside the members of `electron` (the remote module is the `electron` module, so
 * these are members of both). `getCurrentWindow` answers the first window, which is the tab: where main has
 * constructed none, as in a page with no main, it is constructed here. `getCurrentWebContents` is the tab's
 * `webContents`. `getGlobal` reads a global of the realm, which main and the page share. The `electron` of a hidden
 * window's page answers the first two for that window (`runtime.ts`, `adoptFrame`).
 */
const remoteModule: ModuleFactory = ({ windows, global }) => ({
  getCurrentWindow: () => windows.all()[0] ?? new windows.BrowserWindow(),
  getCurrentWebContents: () => windows.tab,
  getGlobal: (name: string) => global[String(name)]
})

/** `View` and `WebContentsView`: the window model's (`web-contents-view.ts`). */
const viewsModule: ModuleFactory = ({ windows }) => {
  const views = viewsOf(windows)
  return views === undefined ? {} : { View: views.View, WebContentsView: views.WebContentsView }
}

/** `unlisted.ts`: what `electron` has that no other file builds, added to the app, the windows and the `webContents`. */
const unlistedModule: ModuleFactory = ({ global, app, windows, electron, task, report }) => createUnlisted({
  BaseWindow: windows.BaseWindow as unknown as { readonly prototype: object },
  app: app.app,
  views: viewsOf(windows),
  BrowserWindow: windows.BrowserWindow,
  defaultSession: () => defaultSession(electron),
  menu: () => electron().Menu as ReturnType<Parameters<typeof createUnlisted>[0]['menu']>,
  global: global as Parameters<typeof createUnlisted>[0]['global'],
  contents: { tab: windows.tab, realmOf, fs: () => runtimeFs(global), electron, readFile: (path) => readAppFile(global, path), drop: (contents) => dropDocument(contents as never), bytes: (data) => asBuffer(global, data), task, report },
  theme: () => electron().nativeTheme as ReturnType<Parameters<typeof createUnlisted>[0]['theme']>,
  window: { realmOf, bytes: (data) => asBuffer(global, data) }
})

/** The tab's realm and those of the other pages there are. */
const realmsOf = (global: RealmGlobal, windows: Parameters<ModuleFactory>[0]['windows']): unknown[] =>
  [...new Set<unknown>([global, ...contentsOf(windows).map((contents) => realmOf(contents as Parameters<typeof realmOf>[0])).filter(Boolean)])]

const writeText = (global: RealmGlobal) => async (path: string, text: string): Promise<void> => {
  const fs = runtimeFs(global) as unknown as { writeFile: (path: string, text: string) => Promise<void> } | undefined
  if (fs === undefined) throw new Error('This page has no Node layer to write a file with.')
  await fs.writeFile(path, text)
}

/**
 * `netLog`, the module and each session's (`net-log.ts`), and `contentTracing` (`content-tracing.ts`). A request is not
 * told apart by its session, so every session's log holds all of them.
 */
const sessionLogs = new WeakMap<object, (session: object) => NetLog>()
const tracingModule: ModuleFactory = ({ global, windows, electron, app }) => {
  const imports = createImportCertificate({
    global,
    read: async (path) => {
      const fs = runtimeFs(global) as unknown as { readFile: (path: string) => Promise<Uint8Array> } | undefined
      if (fs === undefined) throw new Error('no Node layer')
      return await fs.readFile(path)
    },
    x509: () => runtimeModule<{ X509Certificate?: new (der: Uint8Array) => unknown }>(global, 'crypto')?.X509Certificate,
    app: app.app as unknown as Parameters<typeof createImportCertificate>[0]['app']
  })
  Object.assign(app.app, { importCertificate: imports })
  const logs = new WeakMap<object, NetLog>()
  const logOf = (session: object): NetLog => {
    let log = logs.get(session)
    if (log === undefined) {
      log = createNetLog({ global, realms: () => realmsOf(global, windows), write: writeText(global) })
      logs.set(session, log)
    }
    return log
  }
  sessionLogs.set(global, logOf)
  // The module is the default session's, which is read when used.
  const main = (): NetLog => logOf((defaultSession(electron) as object | undefined) ?? global)
  return {
    netLog: {
      get currentlyLogging () { return main().currentlyLogging },
      startLogging: async (...args: Parameters<NetLog['startLogging']>) => { await main().startLogging(...args) },
      stopLogging: async () => { await main().stopLogging() }
    },
    contentTracing: createContentTracing({
      realms: () => realmsOf(global, windows),
      temporary: () => (electron().app as { getPath: (name: string) => string }).getPath('temp'),
      write: writeText(global)
    })
  }
}

/** Every file's share of `electron`, in the order composed: a later one replaces an earlier one's export of the same name. */
const MODULES: readonly ModuleFactory[] = [
  ipcModule, contextBridgeModule, fileUrlsModule, dialogModule, safeStorageModule, clipboardModule, shellModule,
  powerSaveBlockerModule, nativeImageModule, desktopCapturerModule, webContentsModule, webFrameMainModule, viewsModule, remoteModule,
  menuModule, trayModule, sessionModule, protocolModule, nativeThemeModule, webFrameModule, netModule, screenModule, utilityProcessModule,
  powerMonitorModule, gpuInfoModule, downloadsModule, tracingModule,
  unlistedModule, ownAddressModule
]

/** What `runtime.ts` composes the runtime of a realm from. */
export const REAL_FACTORIES: RuntimeFactories = {
  ipc: createIpcBus,
  app: createAppCore,
  windows: windowModel,
  modules: [withRows(MODULES)]
}
