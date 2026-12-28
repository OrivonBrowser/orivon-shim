// A page that imports `electron` and has no boot, over the real parts: the runtime `index.ts` starts, in a realm
// the test builds, so nothing is left on the test's own `globalThis`.

import { REAL_FACTORIES, createPageHost } from '../../factories.js'
import { startPageRuntime, type ElectronModule } from '../../runtime.js'
import type { RealmGlobal, RuntimeApi } from '../../seams.js'
import type { Manifest } from '../../../contracts/manifest.js'
import type { Orivon } from '../../../contracts/capability-api.js'

export const PAGE_MANIFEST: Manifest = {
  orivonApiVersion: 0,
  id: 'com.example.app',
  name: 'Example App',
  version: '1.2.3',
  entry: 'index.html',
  capabilities: {}
}

/** `orivon`, as much of it as a page with no boot reads as it starts: the manifest, and no scheme the app is the default for. */
export function pageOrivon (manifest: Manifest = PAGE_MANIFEST): Orivon {
  const app: Orivon['app'] = {
    manifest: async () => manifest,
    grants: async () => [],
    requestGrant: async () => false,
    onOpenUrl: () => () => {},
    requestSchemeHandler: async () => false,
    isSchemeHandler: async () => false,
    setProgress: async () => {},
    openDevTools: async () => false,
    clientId: async () => ''
  }
  return { version: 0, app } as unknown as Orivon
}

export interface RealPage {
  readonly global: RealmGlobal
  readonly runtime: RuntimeApi
  readonly electron: ElectronModule
  /** What the runtime handed the realm's `reportError`. */
  readonly reported: unknown[]
}

/**
 * Starts the runtime of a page with no boot in a realm of `given`'s members. A task is Node's `setImmediate`, so a
 * test waits for one with its own; an error no caller is left to catch is kept in `reported`.
 */
export function realPage (given: Partial<RealmGlobal> = {}): RealPage {
  const reported: unknown[] = []
  const global: RealmGlobal = {
    orivon: pageOrivon(),
    setImmediate: (run) => setImmediate(run),
    reportError: (error) => { reported.push(error) },
    ...given
  }
  const runtime = startPageRuntime(REAL_FACTORIES, createPageHost, global)
  return { global, runtime, electron: runtime.require('electron') as ElectronModule, reported }
}

/** Resolves in the realm's next task: a message sent before it has been delivered. */
export async function nextTask (): Promise<void> {
  await new Promise<void>((resolve) => { setImmediate(resolve) })
}
