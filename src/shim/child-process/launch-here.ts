// Starts a child in a Worker of this realm, whatever Worker that is. It holds no runtime and no other way to start a
// child, so that a page that runs one program of its own carries neither (page-program.ts); spawn.ts's `launchChild` is
// this with the shared runtime, or the app's child host in its place.

import { programPreopens, VIRTUAL_ROOT } from '../virtual-root.js'
import { resolvePickedPath } from '../../shim-electron/picked-paths.js'
import { toConfinedPath } from '../fs/paths.js'
import { getOrivon } from '../orivon-global.js'
import type { HostedWorker } from '../worker/hosted-workers.js'
import type { LinkedWorker } from '../worker/linked-worker.js'
import { serveOrivon } from '../worker/orivon-server.js'
import type { PageMail } from '../worker/page-wait.js'
import type { ToWorker } from '../worker/protocol.js'
import { realmsForStart } from '../worker/realm-views.js'
import type { ChildProcess } from './child.js'

/** A path of a pick that is alive here, or the list of them. */
function isPickedFolder (path: string): boolean {
  const status = resolvePickedPath(path)?.status
  return status === 'pick' || status === 'list'
}

/** `cwd` as a path that is missing fails the child, `ENOENT`, as Node's does; what the program cannot ask about is left to the child. */
export async function missingDirectory (cwd: string | undefined): Promise<boolean> {
  if (cwd === undefined || !(cwd.startsWith(`${VIRTUAL_ROOT}/`) || isPickedFolder(cwd))) return false
  try {
    const fs = await import('../fs/promises.js')
    return !(await fs.default.stat(cwd)).isDirectory()
  } catch (error) {
    return (error as { code?: unknown }).code === 'ENOENT'
  }
}

/**
 * The app's files are the program's `/`, and also `VIRTUAL_ROOT` itself: a program is handed paths in the
 * form the app's own code holds (`/orivon/app/...`), and the runtime picks the longest matching preopen.
 */
export function preopensFor (cwd: string | undefined): Record<string, string> {
  const dir = cwd ?? VIRTUAL_ROOT
  // What the person picked is beside the app's files, and a program may start there.
  if (!isPickedFolder(dir)) toConfinedPath(dir, 'spawn')
  return programPreopens(dir)
}

export interface LaunchHere {
  readonly createWorker: (name: string) => Worker | LinkedWorker | HostedWorker
  /** The Worker reads descriptor 0 from the shared pipe, as the shared runtime does. */
  readonly readsPipe: boolean
  readonly extraTransfer?: readonly Transferable[]
  /** The request leaves in the same task as the call. */
  readonly immediate?: boolean
  /** Settles once the Worker's script is at hand; `undefined` where it is. */
  readonly load?: () => Promise<void> | undefined
  /** Runs what a Worker of JavaScript asks for with `spawnSync`; a program asks for none. */
  readonly syncs?: Parameters<typeof serveOrivon>[2]
  /** For a Worker that is no program: a program has none of the page's memory, so no page waits for one. */
  readonly mail?: () => PageMail | undefined
  /** What makes the threads of a fork. */
  readonly threads?: () => { readonly port: MessagePort, end: () => void } | undefined
}

/** Starts the child in a Worker of this realm. `localStart` builds the start message, and may do async work. */
export async function launchHere (
  child: ChildProcess,
  name: string,
  localStart: () => Promise<Omit<ToWorker, 'orivon'>> | Omit<ToWorker, 'orivon'>,
  { createWorker, readsPipe, extraTransfer = [], immediate = false, load, syncs, mail: mailOf, threads: threadsOf }: LaunchHere
): Promise<void> {
  if (child.stopped) return
  let base: Omit<ToWorker, 'orivon'>
  try {
    const made = localStart()
    base = immediate && !(made instanceof Promise) ? made : await made
  } catch (error) {
    child.fail(error as Error)
    return
  }
  const loading = load?.()
  if (loading !== undefined) await loading
  if (child.stopped) return

  let worker: Worker | LinkedWorker | HostedWorker | undefined
  let server: ReturnType<typeof serveOrivon>
  const channel = new MessageChannel()
  let mail: PageMail | undefined
  try {
    worker = createWorker(name)
    server = 'serve' in worker
      ? worker.serve(channel.port1)
      : serveOrivon(
        channel.port1, getOrivon(),
        syncs,
        // A program has none of the page's memory, so no page waits for one, and its files are handles as any page's.
        mail = (base as ToWorker).type === 'spawn' ? undefined : mailOf?.()
      )
  } catch (error) {
    // A page whose CSP refuses the Worker, or that has no orivon: a spawn failure, reported as one.
    worker?.terminate()
    channel.port1.close()
    channel.port2.close()
    child.fail(Object.assign(new Error(`the child cannot start: ${String((error as Error)?.message ?? error)}`), { code: 'ENOEXEC', errno: -8 }))
    return
  }
  // Only the shared runtime reads the pipe; a thread's own start already names what its descriptor 0 reads (thread.ts).
  let stdinPipe: SharedArrayBuffer | undefined
  if (readsPipe && (base as ToWorker).type !== 'thread') stdinPipe = child.input.share()
  else child.input.useMessages()
  if (stdinPipe !== undefined) base = { ...base, stdinPipe } as typeof base

  const threads = (base as { type?: string }).type === 'fork' ? threadsOf?.() : undefined
  try {
    worker.postMessage(
      { ...base, ...realmsForStart(), orivon: channel.port2, ...(mail === undefined ? {} : { orivonMail: mail }), ...(threads === undefined ? {} : { threadMaker: threads.port }) } as ToWorker,
      [channel.port2, ...(threads === undefined ? [] : [threads.port]), ...extraTransfer]
    )
  } catch (error) {
    // Neither leaked: nothing else will ever terminate this Worker or dispose this server once
    // `child.fail()` has already reported the start as never having happened.
    worker.terminate()
    void server.dispose()
    threads?.end()
    child.fail(error as Error)
    return
  }
  child.attach(worker, threads === undefined ? server : { dispose: async () => { threads.end(); await server.dispose() } })
}
