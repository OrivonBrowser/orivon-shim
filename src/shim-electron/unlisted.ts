// What `electron` has that no part and no other file builds: `webUtils`, `Notification`, `BrowserView`, the exports of
// macOS and Windows, and the members of a window, a `webContents` and `app` that nothing else gives. `factories.ts`
// hands it the parts it adds to.

import { addAppMembers, type MenuModule } from './app-session-members.js'
import { createBrowserViews, type BrowserViewDeps } from './browser-view.js'
import { addContentsMembers, type ContentsMemberDeps } from './contents-members.js'
import { createNotification, type NotificationDeps } from './notification.js'
import type { MarksRealm } from './tab-marks.js'
import { createPlatformExports, type PlatformRealm } from './platform-exports.js'
import { createWebUtils } from './web-utils.js'
import { addWindowMembers, type WindowMemberDeps } from './window-members.js'

export interface UnlistedDeps {
  readonly app: object
  readonly views: { readonly View: new () => object, readonly WebContentsView: BrowserViewDeps['WebContentsView'], contents: () => readonly unknown[] } | undefined
  readonly BrowserWindow: { readonly prototype: object }
  readonly BaseWindow: { readonly prototype: object }
  readonly defaultSession: () => unknown
  readonly menu: () => MenuModule
  readonly global: PlatformRealm & BrowserViewDeps['realm'] & ContentsMemberDeps['global'] & NotificationDeps['realm']
  readonly contents: Omit<ContentsMemberDeps, 'global' | 'viewContents'>
  readonly theme: NotificationDeps['theme']
  readonly window: Pick<WindowMemberDeps, 'realmOf' | 'bytes'>
}

export function createUnlisted (deps: UnlistedDeps): Record<string, unknown> {
  const { views, global, BrowserWindow } = deps
  addAppMembers(deps.app, deps.defaultSession, deps.menu)
  addWindowMembers({ BrowserWindow, BaseWindow: deps.BaseWindow, ...deps.window, tabRealm: global as MarksRealm })
  addContentsMembers({ ...deps.contents, global, viewContents: () => views?.contents() ?? [] })
  const made: Record<string, unknown> = {
    ...createPlatformExports(global, views?.View),
    webUtils: createWebUtils(),
    Notification: createNotification({ realm: global, theme: deps.theme, task: deps.contents.task, report: deps.contents.report }),
    ...(views === undefined ? {} : createBrowserViews({ WebContentsView: views.WebContentsView, BrowserWindow, realm: global }))
  }
  // A bundler renames a class whose name the app's script also binds; Electron's keep theirs. `WebSocket` is the page's.
  for (const [name, value] of Object.entries(made)) {
    if (name !== 'WebSocket' && typeof value === 'function') Object.defineProperty(value, 'name', { value: name, configurable: true })
  }
  return made
}
