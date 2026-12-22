// `@electron/remote` and `electron.remote`. In Electron the remote module reaches main's objects from a renderer over
// IPC; here main and the page run in one realm and hold the same objects, so the remote module is the `electron`
// module itself: `require('@electron/remote')`, `require('@electron/remote/renderer')` and `electron.remote` all
// answer it, with every member `require('electron')` has. Its main side, `@electron/remote/main`, sets up a bridge
// there is no need for: `initialize` and `enable` do nothing.

import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { notConsidered, refusingProxy } from './unimplemented.js'

/** The specifiers of the remote module's renderer side, which answer the `electron` module. */
export const REMOTE_SPECIFIERS = ['@electron/remote', '@electron/remote/renderer'] as const

/** The specifier of its main side. */
export const REMOTE_MAIN_SPECIFIER = '@electron/remote/main'

/** `@electron/remote/main`: `initialize()` and `enable(webContents)` answer `undefined` and do nothing; any other member read off it throws by name when called. */
export function createRemoteMain (): object {
  return refusingProxy({
    initialize (): void {},
    enable (_webContents?: unknown): void {}
  }, (member) => notConsidered(`${REMOTE_MAIN_SPECIFIER}.${member}`), REFUSED_MEMBERS[REMOTE_MAIN_SPECIFIER] ?? [])
}

/** Gives the members of an `electron` module their `remote`: that module. */
export function addRemote (members: Record<string, unknown>, electron: object): void {
  members.remote = electron
}
