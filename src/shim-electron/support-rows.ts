// What each member of `electron` does in an Orivon tab, as data: one row per member an app is known to reach. The
// rows are the one source for what must agree: the layer that gives a member what its row says where no file built
// it (`inert.ts`), the `electron.*` modules of the package's `support.json`, and through that file the docs table
// and a build's support report.
//
// A member no row names follows one rule, `UNLISTED`, which `inert.ts` makes true and the `electron` module of the
// table states. An export no row names at all is listed in `support.json` under `missing.electron`.
//
// `@electron/remote/main` is a module of its own (`remote.ts`), so its rows are apart from `SUPPORT_ROWS`, in
// `REMOTE_MAIN_MODULE`, and `support.json` holds them under that name. The `<webview>` element is no export either: its
// rows are `WEBVIEW_MODULE`, the table's `webview`.
//
// Each export's rows are in `support-rows/<export>.ts`, the shape of a row and the functions rows are written with in
// `support-row.ts`, and this file joins them. All of them import only one another, by their `.ts` names: the script
// that writes `support.json` loads them as they are, with no bundler.

import { of, type SupportRow } from './support-row.ts'
import * as BrowserWindow from './support-rows/BrowserWindow.ts'
import * as Menu from './support-rows/Menu.ts'
import * as MenuItem from './support-rows/MenuItem.ts'
import * as Tray from './support-rows/Tray.ts'
import * as MessageChannelMain from './support-rows/MessageChannelMain.ts'
import * as WebContentsView from './support-rows/WebContentsView.ts'
import * as View from './support-rows/View.ts'
import * as BaseWindow from './support-rows/BaseWindow.ts'
import * as globalShortcut from './support-rows/globalShortcut.ts'
import * as remote from './support-rows/remote.ts'
import * as app from './support-rows/app.ts'
import * as webContents from './support-rows/webContents.ts'
import * as webFrameMain from './support-rows/webFrameMain.ts'
import * as ipcMain from './support-rows/ipcMain.ts'
import * as ipcRenderer from './support-rows/ipcRenderer.ts'
import * as contextBridge from './support-rows/contextBridge.ts'
import * as dialog from './support-rows/dialog.ts'
import * as shell from './support-rows/shell.ts'
import * as clipboard from './support-rows/clipboard.ts'
import * as safeStorage from './support-rows/safeStorage.ts'
import * as desktopCapturer from './support-rows/desktopCapturer.ts'
import * as powerSaveBlocker from './support-rows/powerSaveBlocker.ts'
import * as session from './support-rows/session.ts'
import * as protocol from './support-rows/protocol.ts'
import * as net from './support-rows/net.ts'
import * as nativeTheme from './support-rows/nativeTheme.ts'
import * as screen from './support-rows/screen.ts'
import * as webFrame from './support-rows/webFrame.ts'
import * as powerMonitor from './support-rows/powerMonitor.ts'
import * as crashReporter from './support-rows/crashReporter.ts'
import * as autoUpdater from './support-rows/autoUpdater.ts'
import * as nativeImage from './support-rows/nativeImage.ts'
import * as utilityProcess from './support-rows/utilityProcess.ts'
import * as webUtils from './support-rows/webUtils.ts'
import * as Notification from './support-rows/Notification.ts'
import * as BrowserView from './support-rows/BrowserView.ts'
import * as systemPreferences from './support-rows/systemPreferences.ts'
import * as inAppPurchase from './support-rows/inAppPurchase.ts'
import * as pushNotifications from './support-rows/pushNotifications.ts'
import * as netLog from './support-rows/netLog.ts'
import * as contentTracing from './support-rows/contentTracing.ts'
import * as sharedTexture from './support-rows/sharedTexture.ts'
import * as ShareMenu from './support-rows/ShareMenu.ts'
import * as TouchBar from './support-rows/TouchBar.ts'
import * as ImageView from './support-rows/ImageView.ts'
import * as WebSocket from './support-rows/WebSocket.ts'
import * as parentPort from './support-rows/parentPort.ts'
import * as handed from './support-rows/handed.ts'
import * as webview from './support-rows/webview.ts'
import { ONE_REALM } from './support-rows/shared.ts'

export { LEVEL_OF_BEHAVIOUR, levelOf } from './support-row.ts'
export type { SupportBehaviour, SupportFix, SupportLevel, SupportRow, SupportValue } from './support-row.ts'

/** What a member no row names does. Stated here once; the `electron` module of the table carries it to the docs. */
export const UNLISTED = 'A function of a module below that no row names throws an error naming it when it is called, ' +
  'or, where Electron\'s answers a promise, answers a promise that rejects with that error. Reading one is safe. ' +
  'A listener for an event no row lists is kept and never called.'

/** One line on what each export is here: the `about` of its module in `support.json`. `electron` is the exports themselves. */
export const MODULE_ABOUT: Readonly<Record<string, string>> = {
  electron: 'Every export name of Electron can be imported, from `electron`, `electron/main`, `electron/renderer`, ' +
    '`electron/common`, `electron/utility` or `@electron/remote`, which are one module here. ' + UNLISTED,
  app: app.ABOUT,
  BaseWindow: BaseWindow.ABOUT,
  MessageChannelMain: MessageChannelMain.ABOUT,
  ShareMenu: ShareMenu.ABOUT,
  TouchBar: TouchBar.ABOUT,
  BrowserWindow: BrowserWindow.ABOUT,
  webContents: webContents.ABOUT,
  webFrameMain: webFrameMain.ABOUT,
  WebContentsView: WebContentsView.ABOUT,
  View: View.ABOUT,
  ipcMain: ipcMain.ABOUT,
  ipcRenderer: ipcRenderer.ABOUT,
  contextBridge: contextBridge.ABOUT,
  dialog: dialog.ABOUT,
  shell: shell.ABOUT,
  globalShortcut: globalShortcut.ABOUT,
  clipboard: clipboard.ABOUT,
  safeStorage: safeStorage.ABOUT,
  desktopCapturer: desktopCapturer.ABOUT,
  powerSaveBlocker: powerSaveBlocker.ABOUT,
  session: session.ABOUT,
  protocol: protocol.ABOUT,
  net: net.ABOUT,
  Menu: Menu.ABOUT,
  MenuItem: MenuItem.ABOUT,
  Tray: Tray.ABOUT,
  nativeTheme: nativeTheme.ABOUT,
  screen: screen.ABOUT,
  webFrame: webFrame.ABOUT,
  powerMonitor: powerMonitor.ABOUT,
  crashReporter: crashReporter.ABOUT,
  autoUpdater: autoUpdater.ABOUT,
  nativeImage: nativeImage.ABOUT,
  utilityProcess: utilityProcess.ABOUT,
  webUtils: webUtils.ABOUT,
  Notification: Notification.ABOUT,
  BrowserView: BrowserView.ABOUT,
  systemPreferences: systemPreferences.ABOUT,
  inAppPurchase: inAppPurchase.ABOUT,
  pushNotifications: pushNotifications.ABOUT,
  netLog: netLog.ABOUT,
  contentTracing: contentTracing.ABOUT,
  sharedTexture: sharedTexture.ABOUT,
  ImageView: ImageView.ABOUT
}

/** Every row, in the order `support.json` lists them: the order an export is first named in is its module's place. */
export const SUPPORT_ROWS: readonly SupportRow[] = [
  ...BrowserWindow.OWN,
  ...Menu.OWN,
  ...MenuItem.OWN,
  ...Tray.OWN,
  ...MessageChannelMain.OWN,
  ...WebContentsView.OWN,
  ...View.OWN,
  ...BaseWindow.OWN,
  ...globalShortcut.MEMBERS,
  ...handed.MEMBERS,
  ...remote.OWN,
  ...clipboard.OWN,
  ...Notification.OWN,
  ...BrowserView.OWN,
  ...ShareMenu.OWN,
  ...TouchBar.OWN,
  ...ImageView.OWN,
  ...WebSocket.OWN,
  ...parentPort.OWN,
  ...app.MEMBERS,
  ...BrowserWindow.MEMBERS,
  ...webContents.MEMBERS,
  ...webFrameMain.MEMBERS,
  ...WebContentsView.MEMBERS,
  ...View.MEMBERS,
  ...ipcMain.MEMBERS,
  ...ipcRenderer.MEMBERS,
  ...contextBridge.MEMBERS,
  ...dialog.MEMBERS,
  ...shell.MEMBERS,
  ...clipboard.MEMBERS,
  ...safeStorage.MEMBERS,
  ...desktopCapturer.MEMBERS,
  ...powerSaveBlocker.MEMBERS,
  ...session.MEMBERS,
  ...protocol.MEMBERS,
  ...net.MEMBERS,
  ...Menu.MEMBERS,
  ...MenuItem.MEMBERS,
  ...Tray.MEMBERS,
  ...nativeTheme.MEMBERS,
  ...screen.MEMBERS,
  ...webFrame.MEMBERS,
  ...powerMonitor.MEMBERS,
  ...crashReporter.MEMBERS,
  ...autoUpdater.MEMBERS,
  ...nativeImage.MEMBERS,
  ...utilityProcess.MEMBERS,
  ...webUtils.MEMBERS,
  ...Notification.MEMBERS,
  ...BrowserView.MEMBERS,
  ...systemPreferences.MEMBERS,
  ...inAppPurchase.MEMBERS,
  ...pushNotifications.MEMBERS,
  ...netLog.MEMBERS,
  ...contentTracing.MEMBERS,
  ...sharedTexture.MEMBERS,
  ...ImageView.MEMBERS,
  ...BaseWindow.MEMBERS,
  ...ShareMenu.MEMBERS,
  ...TouchBar.MEMBERS
]

export interface ModuleRows {
  /** The specifier, which is the module's name in `support.json`. */
  readonly name: string
  readonly about: string
  readonly rows: readonly SupportRow[]
}

/** The `<webview>` element of a page, which no code reaches by a specifier. */
export const WEBVIEW_MODULE: ModuleRows = { name: 'webview', about: webview.ABOUT, rows: webview.MEMBERS }

/** `@electron/remote/main`, the remote module's main side. */
export const REMOTE_MAIN_MODULE: ModuleRows = {
  name: '@electron/remote/main',
  about: 'The main side of `@electron/remote`, which here is the `electron` module itself, so there is no bridge to set up. ' +
    'No member but `initialize` and `enable` works.',
  rows: of('')('inert', 'initialize enable', `Do nothing: in Electron they let a page reach main's objects. ${ONE_REALM}`, 'does nothing: main and the page run in one realm', { level: 'full' })
}
