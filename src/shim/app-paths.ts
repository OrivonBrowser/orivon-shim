// The folder the app's source tree is under, as the runtime of a built Electron app registered it. A slot on the realm's
// global, because `fs/` may not import the Electron runtime that fills it, and the runtime may not
// import this folder (`bundler/shared-runtime.ts`, which imports both, writes it). It imports only `virtual-root.ts`.

import { VIRTUAL_ROOT } from './virtual-root.js'

const APP_ROOT = Symbol.for('orivon.app.sourceRoot')

interface Slots {
  [APP_ROOT]?: string
}

const slots = (): Slots => globalThis as unknown as Slots

/** The folder the app's source tree is under, as its code sees it: the build's app path, else the virtual root. */
export function appRoot (): string {
  return slots()[APP_ROOT] ?? VIRTUAL_ROOT
}

export function setAppRoot (root: string | undefined): void {
  if (root === undefined) delete slots()[APP_ROOT]
  else slots()[APP_ROOT] = root
}
