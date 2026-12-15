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
import { createWindowModel } from './browser-window.js'
import { createClipboard } from './clipboard.js'
import type { NodeLayer } from './cookie-fetch.js'
import { createCookieStorage, type CookieFs } from './cookie-storage.js'
import { contextBridgeModule } from './context-bridge.js'
import { createDesktopCapturer, type LegacyNavigator } from './desktop-capturer.js'
import { createDialog } from './dialog.js'
import { installFileUrlRewrite, type FileUrlScope } from './file-urls.js'
import { browserUserAgent } from './identity.js'
import { withRows } from './inert.js'
import { createIpcBus, ipcModule } from './ipc.js'
import { createMenus } from './menu.js'
import { createNativeTheme, type ThemeRealm } from './native-theme.js'
import { createNet, type ElectronNet, type NetRealm } from './net.js'
import { openToOtherOrigins } from './other-origins.js'
import { createPowerSaveBlocker } from './power-save-blocker.js'
import { createProtocol } from './protocol.js'
import { createSafeStorage } from './safe-storage.js'
import { createScreen, type ScreenRealm } from './screen.js'
import type { CreateWindowModel, ModuleFactory, RealmGlobal, RuntimeApi, RuntimeEnv, RuntimeFactories } from './seams.js'
import { appUserAgent, createSession } from './session.js'
import { cookieAccess } from './session-cookies.js'
import { createShell } from './shell.js'
import { Tray } from './tray.js'
import { notConsidered, refusingProxy } from './unimplemented.js'
import { utilityProcessModule } from './utility-process.js'
import { createWebFrame } from './web-frame.js'
import { webRequestHooks, type RequestHooks } from './web-request.js'

export { createPageHost } from './page-hold.js'

const warn = (message: string, error?: unknown): void => { console.warn(message, error) }

/** `file-urls.ts`: patches the realm so a `file:` address of the app's own files loads. It adds nothing to `electron`. */
const fileUrlsModule: ModuleFactory = ({ global }) => {
  installFileUrlRewrite(global as FileUrlScope)
  return {}
}

const dialogModule: ModuleFactory = ({ orivon }) => ({ dialog: createDialog(orivon) })

const safeStorageModule: ModuleFactory = ({ orivon }) => ({ safeStorage: createSafeStorage(orivon) })

/** A realm with no document (a worker) has no paste to hear, so `readText` answers `''` there. */
const clipboardModule: ModuleFactory = ({ global }) => ({
  clipboard: createClipboard({ document: global.document ?? new EventTarget(), navigator: global.navigator ?? {}, warn })
})

/**
 * `shell.openExternal` opens through the `open` the realm has as the runtime is composed, which is before any code
 * of the app runs. The window model replaces `window.open` once an app sets a window-open handler, to put the
 * windows the page asks for to that handler; an address the app itself hands to `shell.openExternal` is not one of
 * those, so it never passes through the handler: a handler that denies every window does not block it, and one that
 * answers by calling `shell.openExternal` is not asked again.
 */
const shellModule: ModuleFactory = ({ global }) => {
  const own = global.open
  return {
    shell: createShell({
      open: (url, target, features) => {
        if (typeof own !== 'function') throw new TypeError('this realm has no window.open')
        return (own as (...args: string[]) => unknown).call(global, url, target, features)
      }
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
    random: () => crypto.randomUUID()
  }), (member) => notConsidered(`desktopCapturer.${member}`))
})

/** `Menu` and `MenuItem`: the application menu a runtime keeps is its own. */
const menuModule: ModuleFactory = () => ({ ...createMenus() })

const trayModule: ModuleFactory = () => ({ Tray })

/**
 * The realm's Node layer: the `http`, `https`, `zlib` and `fs` a built app's runtime carries, which `require` answers
 * once the runtime script has run. A realm with no runtime (a page that only imports `electron`) has none, and so
 * has a runtime that lacks one of them: each read asks again, so a layer that arrives later is found.
 */
function runtimeOf (global: RealmGlobal): RuntimeApi | undefined {
  return global.__orivonElectron?.runtime ?? undefined
}

function nodeLayer (global: RealmGlobal): NodeLayer | undefined {
  const runtime = runtimeOf(global)
  if (runtime === undefined) return undefined
  try { return { http: runtime.require('http'), https: runtime.require('https'), zlib: runtime.require('zlib') } as NodeLayer } catch { return undefined }
}

function runtimeFs (global: RealmGlobal): CookieFs | undefined {
  try { return (runtimeOf(global)?.require('fs') as { promises?: CookieFs } | undefined)?.promises } catch { return undefined }
}

/** The default session of the realm's `electron`, read at each use; `undefined` while there is none. */
function defaultSession (electron: RuntimeEnv['electron']): { cookies?: unknown, webRequest?: unknown } | undefined {
  try { return (electron().session as { defaultSession?: { cookies?: unknown, webRequest?: unknown } } | undefined)?.defaultSession } catch { return undefined }
}

/** The hooks the app set on the default session's `webRequest`, which each request the shim's client sends is shown to. */
const sessionHooks = (electron: RuntimeEnv['electron']): RequestHooks | undefined => webRequestHooks(defaultSession(electron)?.webRequest)

/** A request body as a `webRequest` listener reads it: a `Buffer` of the realm's Node layer, or the bytes as they are where it has none. */
function asBuffer (global: RealmGlobal, data: Uint8Array): unknown {
  try {
    const { Buffer } = runtimeOf(global)?.require('buffer') as { Buffer?: { from: (bytes: ArrayBufferLike, offset: number, length: number) => unknown } }
    return Buffer?.from(data.buffer, data.byteOffset, data.byteLength) ?? data
  } catch { return data }
}

/**
 * The user agent of a request the shim's client sends: what the app gave the session's `setUserAgent`, as Electron
 * sends it, and else the browser's own, which a server receives from every other request of the page.
 */
function sessionUserAgent (env: Pick<RuntimeEnv, 'electron' | 'global'>): string {
  return appUserAgent(defaultSession(env.electron)) ?? browserUserAgent(env.global.navigator)
}

/**
 * The window model, given what the page of a window an app opens with `webSecurity: false` gets: a `fetch` that
 * sends a request to another origin through the shim's client, with the cookies of the session (`other-origins.ts`).
 * The Node layer is the tab's, whose modules a hidden window's page shares.
 */
const windowModel: CreateWindowModel = (env) => createWindowModel(env, {
  openToOtherOrigins: (realm, contents) => {
    openToOtherOrigins(realm, {
      node: () => nodeLayer(env.global),
      cookies: () => cookieAccess(defaultSession(env.electron)?.cookies),
      userAgent: () => sessionUserAgent(env),
      hooks: () => sessionHooks(env.electron),
      webContents: contents,
      warn: (message) => { warn(message) }
    })
  }
})

/**
 * The session's `fetch` is `net.fetch`, and its `protocol` the `protocol` module: each is read off the realm's
 * `electron` when used. Its cookies with an expiry are kept in the session folder of the app's own files.
 */
const sessionModule: ModuleFactory = ({ global, electron, report }) => ({
  session: createSession({
    userAgent: () => global.navigator?.userAgent ?? '',
    fetch: (...args: [unknown, ...unknown[]]) => (electron().net as ElectronNet).fetch(...args),
    protocol: () => electron().protocol,
    storage: createCookieStorage({ fs: () => runtimeFs(global), folder: () => (electron().app as { getPath: (name: string) => string }).getPath('sessionData') }),
    report,
    warn: (message) => { warn(message) },
    bytes: (data) => asBuffer(global, data)
  })
})

const protocolModule: ModuleFactory = () => ({ protocol: createProtocol() })

const nativeThemeModule: ModuleFactory = ({ global }) => ({ nativeTheme: createNativeTheme(global as ThemeRealm) })

const webFrameModule: ModuleFactory = ({ global }) => ({ webFrame: createWebFrame(global) })

/** `net.fetch` carries the cookies of the default session, which are read off the realm's `electron` when a request is made, and its user agent. */
const netModule: ModuleFactory = ({ global, electron }) => ({
  net: createNet(global as NetRealm, {
    cookies: () => defaultSession(electron)?.cookies,
    node: () => nodeLayer(global),
    userAgent: () => sessionUserAgent({ electron, global }),
    hooks: () => sessionHooks(electron),
    warn: (message) => { warn(message) }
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

/**
 * `electron.webContents`, the module: every `webContents` there is, the tab's first, which exists whether or not a
 * window was constructed; one by its id, or `undefined`; and the focused one, which is the tab's while its document
 * has the focus and `null` otherwise, a later window's page being hidden. Any other member throws by name.
 */
const webContentsModule: ModuleFactory = ({ windows, global }) => {
  const all = (): unknown[] => [...new Set([windows.tab, ...windows.all().map((window) => window.webContents)])]
  return {
    webContents: refusingProxy({
      getAllWebContents: all,
      fromId: (id: number) => all().find((contents) => (contents as { id: number }).id === id),
      getFocusedWebContents: () => global.document?.hasFocus?.() === true ? windows.tab : null
    }, (member) => notConsidered(`webContents.${member}`))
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

/** Every file's share of `electron`, in the order composed: a later one replaces an earlier one's export of the same name. */
const MODULES: readonly ModuleFactory[] = [
  ipcModule, contextBridgeModule, fileUrlsModule, dialogModule, safeStorageModule, clipboardModule, shellModule,
  powerSaveBlockerModule, desktopCapturerModule, webContentsModule, remoteModule,
  menuModule, trayModule, sessionModule, protocolModule, nativeThemeModule, webFrameModule, netModule, screenModule, utilityProcessModule,
  ownAddressModule
]

/** What `runtime.ts` composes the runtime of a realm from. */
export const REAL_FACTORIES: RuntimeFactories = {
  ipc: createIpcBus,
  app: createAppCore,
  windows: windowModel,
  modules: [withRows(MODULES)]
}
