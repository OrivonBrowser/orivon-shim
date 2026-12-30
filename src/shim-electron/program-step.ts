// The boot's step for the program the app starts first (`BootConfig.early`). The Worker it runs in is made at once,
// before the runtime script is evaluated, since a Worker's script comes through the thread of the page that makes it,
// and that evaluation holds it. It is told the program once the runtime script has arrived (`askForProgram`), which
// these files would else hold up: it reads the program and its files, checks each against its hash, compiles the program
// as it arrives, and starts it up to where it would read its command line. What nobody took is let go after a minute. A
// hidden frame, which starts no program of the app's, does none of it, and nor does a page that is not cross-origin
// isolated, where such a program starts nowhere. Nothing here rejects, and nothing is asked of the site to find out.

import { programPreopens, VIRTUAL_ROOT } from '../shim/virtual-root.js'
import { endsWhenOver, rowEnds } from '../shim/worker/end-later.js'
import type { AheadFile, HeldStart } from '../shim/worker/protocol.js'
import type { BootConfig } from './boot-contract.js'
import { UNDECLARED } from '../shim/wasix/kernel/limits.js'
import { tabForStart } from '../shim/wasix/tab-share.js'
import { tabOf } from './hidden-frame.js'
import type { BootEnv, EarlyFacts, ProgramStep } from './seams.js'

/** As much of the page as this step uses. */
interface SitePage {
  readonly crossOriginIsolated?: boolean
  readonly location?: { readonly origin?: string }
  readonly Worker?: typeof Worker
}

/** How long a program nobody took is kept: it is megabytes. */
const KEPT_MS = 60_000

/** What each set of facts still has to tell its Worker. */
const waiting = new WeakMap<EarlyFacts, () => void>()

/** Tells the Worker its program once `before` has settled; without such a Worker neither is done. */
export async function askForProgram (facts: EarlyFacts | undefined, before: () => Promise<void>): Promise<void> {
  const tell = facts === undefined ? undefined : waiting.get(facts)
  if (tell === undefined) return
  waiting.delete(facts as EarlyFacts)
  await before()
  tell()
}

/** Lets `kernel` go where no start has taken it: one that a start has taken is that start's. */
function drop (facts: EarlyFacts, kernel: Worker): void {
  if (facts.worker !== kernel) return
  kernel.terminate()
  rowEnds(facts.told?.held.resources)
  delete facts.worker
}

type Early = NonNullable<BootConfig['early']>

function prepareOf (env: BootEnv, origin: string, early: Early): { url: string, files: AheadFile[], held: HeldStart } {
  const own = (env.global as { process?: { pid?: number } }).process?.pid ?? 1
  const url = new URL(early.command, `${origin}/`)
  const tab = tabForStart()
  return {
    url: url.href,
    files: early.files.map((file) => ({ url: new URL(file.url, `${origin}/`).href, sha256: file.sha256, path: file.path.slice(VIRTUAL_ROOT.length + 1) })),
    held: {
      key: early.sha256,
      path: url.pathname,
      args: [early.argv0, ...early.args],
      env: { ...early.env },
      preopens: programPreopens(early.cwd),
      // The number the first child of this page gets. Where the app has started another child by then, the program is started anew.
      pid: own + 1,
      ppid: own,
      pipes: [...early.pipes],
      ...(tab === undefined ? {} : { resources: { ...UNDECLARED, tab } })
    }
  }
}

export const programStep: ProgramStep = (env) => {
  const early = env.config?.early
  const page = env.global as SitePage | undefined
  const origin = page?.location?.origin
  if (early === undefined || page?.crossOriginIsolated !== true || origin === undefined || page.Worker === undefined || tabOf(env.global) !== undefined) return undefined
  try {
    const kernel = endsWhenOver(new page.Worker(new URL(early.kernel, `${origin}/`), { type: 'module', name: 'program worker' }))
    const facts: EarlyFacts = { worker: kernel }
    kernel.onerror = (event) => {
      event.preventDefault()
      // An error ends no Worker, and this one may run the program by now.
      drop(facts, kernel)
    }
    waiting.set(facts, () => {
      if (facts.worker !== kernel) return
      try {
        const prepare = prepareOf(env, origin, early)
        kernel.postMessage({ type: 'prepare', ...prepare })
        facts.told = { held: prepare.held, files: prepare.files }
        setTimeout(() => { drop(facts, kernel) }, KEPT_MS)
      } catch {
        drop(facts, kernel)
      }
    })
    return facts
  } catch {
    // What fails here the start does itself.
    return undefined
  }
}
