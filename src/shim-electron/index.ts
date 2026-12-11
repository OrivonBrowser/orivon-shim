// The `electron` module: what a ported app's `require('electron')` and `import ... from 'electron'` resolve to in
// an Orivon tab. It has every export name of Electron, each the member of the realm's one `electron` module, which
// is also the default export. A member no file here implements can be imported and passed around, and throws a
// named `ElectronShimError` when it is used. Beside them, `getOrivon` answers the page's `window.orivon`.
//
// The order of the lines below matters: the runtime is started first, because `generated/exports.ts` reads the
// realm's module as it is evaluated. In a page with no boot the runtime started here loads the app and makes it
// ready by itself, there being no main to wait for; it needs `window.orivon`, and the import throws by name without
// it.

import './start-page-runtime.js'
import type { Orivon } from '../contracts/capability-api.js'
import { refuse } from './errors.js'

export * from './generated/exports.js'
export { default } from './generated/exports.js'

/** The page's `window.orivon`, which the module runs on, for an app that reaches it through this module. Throws by name where the page has none. */
export function getOrivon (): Orivon {
  const found = (globalThis as { orivon?: Orivon }).orivon
  if (found === undefined) throw refuse('getOrivon', 'invalid-usage', 'The electron module needs window.orivon, which only exists inside an Orivon app tab.')
  return found
}

export { ElectronShimError } from './errors.js'
export type { ElectronShimReason } from './errors.js'
export type { ElectronApp } from './app.js'
export type { ClipboardDeps, ElectronClipboard } from './clipboard.js'
export type { ElectronShell, ShellDeps } from './shell.js'
export type { DesktopCapturerSource, ElectronDesktopCapturer, ShimNativeImage, SourcesOptions } from './desktop-capturer.js'
export type { ElectronDialog, OpenDialogOptions, OpenDialogReturnValue, SaveDialogOptions, SaveDialogReturnValue } from './dialog.js'
export type { ElectronIpcMain, ElectronIpcRenderer, IpcEvent, IpcHandler, IpcListener } from './ipc.js'
export type { ElectronPowerSaveBlocker, PowerSaveBlockerType } from './power-save-blocker.js'
export type { DecryptStringAsyncReturnValue, ElectronSafeStorage } from './safe-storage.js'
