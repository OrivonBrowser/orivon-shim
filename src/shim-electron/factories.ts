// The real parts of the Electron runtime, and every file that adds to `electron`, as the one list `runtime.ts`
// composes. The page's `electron` module (`index.ts`) and the shared runtime of a built app both start from
// `REAL_FACTORIES`, so the two hold the same modules. This is the only file that imports more than one part.
//
// A module file knows nothing of the runtime: it exports a function of what it needs (`createDialog(orivon)`,
// `createClipboard(deps)`). Each wrapper below is that file's `ModuleFactory`: it hands the file its share of the
// composed parts, read off the realm the runtime is composed in, and names the export.

import { createAppCore } from './app.js'
import { createWindowModel } from './browser-window.js'
import { createClipboard } from './clipboard.js'
import { contextBridgeModule } from './context-bridge.js'
import { createDesktopCapturer, type LegacyNavigator } from './desktop-capturer.js'
import { Menu, Tray } from './desktop-shell.js'
import { createDialog } from './dialog.js'
import { installFileUrlRewrite, type FileUrlScope } from './file-urls.js'
import { createIpcBus, ipcModule } from './ipc.js'
import { createPowerSaveBlocker } from './power-save-blocker.js'
import { createSafeStorage } from './safe-storage.js'
import type { ModuleFactory, RuntimeFactories } from './seams.js'
import { createShell } from './shell.js'
import { notConsidered, refusingProxy } from './unimplemented.js'
import { utilityProcessModule } from './utility-process.js'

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

/** `Menu` and `Tray` of `desktop-shell.ts`: each refuses by name. */
const desktopShellModule: ModuleFactory = () => ({ Menu, Tray })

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
 * `webContents`. `getGlobal` reads a global of the realm, which main and the page share.
 */
const remoteModule: ModuleFactory = ({ windows, global }) => ({
  getCurrentWindow: () => windows.all()[0] ?? new windows.BrowserWindow(),
  getCurrentWebContents: () => windows.tab,
  getGlobal: (name: string) => global[String(name)]
})

/** What `runtime.ts` composes the runtime of a realm from. */
export const REAL_FACTORIES: RuntimeFactories = {
  ipc: createIpcBus,
  app: createAppCore,
  windows: createWindowModel,
  modules: [
    ipcModule, contextBridgeModule, fileUrlsModule, dialogModule, safeStorageModule, clipboardModule, shellModule,
    powerSaveBlockerModule, desktopCapturerModule, desktopShellModule, webContentsModule, remoteModule,
    utilityProcessModule
  ]
}
