// The page a utility process is forked from, for a test: the Electron runtime composed over the real parts and
// modules, as the shared runtime script composes it, with `app` ready, which is when main may fork.

import { vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { BootConfig } from '../../../shim-electron/boot-contract.js'
import { REAL_FACTORIES } from '../../../shim-electron/factories.js'
import { createElectronRuntime, type ElectronModule } from '../../../shim-electron/runtime.js'
import type { ProcessLike, RuntimeApi, RuntimeSeed } from '../../../shim-electron/seams.js'
import { pageOrivon } from '../../../shim-electron/tests/support/real-page.js'
import { fakePageHost } from '../../../shim-electron/tests/support/seam-fakes.js'
import type { UtilityProcess } from '../../../shim-electron/utility-process.js'
import { installGlobals, type GlobalsTarget } from '../../globals.js'
import { NODE_IDENTITY } from '../../node-identity.js'
import { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../../virtual-root.js'

export interface UtilityPage {
  readonly runtime: RuntimeApi
  readonly electron: ElectronModule
  /** `electron.utilityProcess`; each process it forks is also kept in `forked`. */
  readonly utilityProcess: { fork: (path: string, args?: unknown, options?: unknown) => UtilityProcess }
  readonly forked: UtilityProcess[]
  /** Main's `process`. */
  readonly main: ProcessLike
  /** What the runtime handed its error report. */
  readonly reported: unknown[]
}

/**
 * Makes the test's global `process` the page's own: the shim's, whose `cwd` is the app's folder, which is where a fork
 * that names no `cwd` starts (../utility.ts). The test's own `process` is the host's, and its working directory is a path
 * of the host (`D:\a\...` on Windows), which no page has and which `createRequire` refuses as Node does.
 */
export function stubPageProcess (): void {
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  vi.stubGlobal('process', target.process)
}

/** Starts the runtime of a page built with `config`, at the address `href`, over `orivon`'s files. A task is Node's `setImmediate`. */
export async function utilityPage (config: BootConfig, href: string, orivon: Orivon): Promise<UtilityPage> {
  const reported: unknown[] = []
  const forked: UtilityProcess[] = []
  const task = (run: () => void): void => { setImmediate(run) }
  const seed: RuntimeSeed = {
    orivon: { ...orivon, app: pageOrivon().app } as unknown as Orivon,
    config,
    global: {
      location: { href } as Location,
      process: { versions: { node: '24.0.0' }, argv: [], execPath: '', env: { HOME: '/orivon/app' }, platform: 'linux' }
    },
    page: fakePageHost({ task }),
    task,
    report: (error) => { reported.push(error) }
  }
  const runtime = createElectronRuntime(seed, REAL_FACTORIES)
  await runtime.parts.app.load()
  runtime.parts.app.ready()
  const electron = runtime.require('electron') as ElectronModule
  const own = electron.utilityProcess as UtilityPage['utilityProcess']
  const utilityProcess: UtilityPage['utilityProcess'] = {
    fork: (...args) => {
      const child = own.fork(...args)
      forked.push(child)
      return child
    }
  }
  return { runtime, electron, utilityProcess, forked, main: runtime.process('main'), reported }
}

/** The arguments of the next `event` of `child`. */
export async function once (child: UtilityProcess, event: string): Promise<unknown[]> {
  return await new Promise((resolve) => { child.once(event, (...args: unknown[]) => { resolve(args) }) })
}

/** Kills every process of `page` that still runs, and waits for each to end. */
export async function endAll (page: UtilityPage | undefined): Promise<void> {
  for (const child of page?.forked.splice(0) ?? []) {
    if (child.pid !== undefined && child.kill()) await once(child, 'exit')
  }
}
