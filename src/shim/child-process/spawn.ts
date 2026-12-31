// `spawn`: a WebAssembly program from the app's bundle, run in a Worker over
// the WASI host (../wasi/), its files the app's own through orivon.fs. Also
// the option handling and the Worker launch `fork` shares. What Node would
// run and a child here cannot have is the child's failure, as Node reports a
// program that cannot start: 'error', then 'close', never a throw at the call.

import { toConfinedPath } from '../fs/paths.js'
import { resolvePickedPath } from '../../shim-electron/picked-paths.js'
import { refuseShim } from '../errors.js'
import { invalidOption } from '../arg-errors.js'
import { abortError } from '../node-errors.js'
import { childDirectory } from './directory.js'
import { USER } from '../user.js'
import { PARENT_PID } from './parent-pid.js'
import { argsAndOptions, validateArguments, validateCommand, validateSpawnOptions, checkArgumentSize, checkCommandLength } from './validate.js'

export { validateCommand }
export { applyLifetime, checkUser, environmentOf } from './spawn-options.js'
export { missingDirectory, preopensFor } from './launch-here.js'
import { getOrivon } from '../orivon-global.js'
import { programPreopens, VIRTUAL_ROOT } from '../virtual-root.js'
import { createChildWorker, loadChildRuntime } from '../worker/launch.js'
import { childThreads, hostedChild, type HostedWorker } from '../worker/hosted-workers.js'
import type { LinkedWorker } from '../worker/linked-worker.js'
import { serveOrivon } from '../worker/orivon-server.js'
import { createPageMail, pageWaits, type PageMail } from '../worker/page-wait.js'
import type { ToWorker } from '../worker/protocol.js'
import { threadHub } from '../worker/thread-hub.js'
import { needsWindowPart } from '../worker/window-part.js'
import type { HostChildStart } from '../worker/host-protocol.js'
import { ChildProcess, type StdioMode } from './child.js'
import { nodeCommand, parseNodeArguments } from './node-program.js'
import { readStdio } from './stdio.js'
import { refuseClosed, refuseFolder } from './start-refusals.js'
import { leadsGroup } from './pids.js'
import { shellStart } from './shell.js'
import { applyLifetime, checkUser, environmentOf, programsOption, terminalOption } from './spawn-options.js'
import { launchHere } from './launch-here.js'
import { start, startNode, startShellCommand } from './start-program.js'
import { startInPage } from './in-page.js'
import { setCommand, startSet } from './set-program.js'
import { inPageOption, type InPageOption } from './in-page-option.js'
import { createRemoteWorker, hasChildHost } from './host-client.js'
import { carriedWorker } from '../worker/origin-link.js'
import { answeringPicks } from '../worker/picked-link.js'
import { realmsForStart } from '../worker/realm-views.js'
import { runSpawnSync, type SpawnSyncRequest } from './spawn-sync.js'
import { queueFromEventLoop } from '../uncaught.js'

/** A mode, a descriptor or a stream (stdio.ts). */
export type StdioOption = StdioMode | 'ipc' | 'overlapped' | number | object | null | undefined

export interface SpawnOptions {
  readonly [PARENT_PID]?: number
  readonly cwd?: string | URL
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly argv0?: string
  readonly stdio?: StdioMode | 'overlapped' | readonly StdioOption[]
  readonly serialization?: 'json' | 'advanced'
  readonly shell?: boolean | string
  readonly signal?: AbortSignal
  readonly timeout?: number
  readonly killSignal?: string | number
  readonly uid?: number
  readonly gid?: number
  readonly detached?: boolean
  readonly windowsHide?: boolean
  readonly windowsVerbatimArguments?: boolean
  /**
   * Not Node's: shows a WASIX program in a terminal of this size, which makes its descriptors 0, 1 and 2 one terminal
   * (`isatty`, line editing, Ctrl-C, `\n` written as `\r\n`) whose whole output arrives on `stdout`. Write the keys of a
   * terminal widget to `stdin`, and tell it of a new size with `child.resize(columns, rows)`. Other programs have none.
   */
  readonly terminal?: { readonly columns: number, readonly rows: number }
  /**
   * Not Node's: the folder of the site, as a path from its origin, that holds the shell, utilities and font a WASIX program
   * asks for where the site ships none of its own. `/orivon-programs/` where left out, which the bundler plugins fill.
   */
  readonly programs?: string
  /**
   * Not Node's: runs the site's WebAssembly program in this page, on the host this package carries, and ends it with the
   * page. Without it a child runs in the app's child host, on the browser's host, until the app's last page closes.
   */
  readonly inPage?: InPageOption
}

/** A thread and a forked child make no Worker of their own, where the realm that holds theirs makes it (hosted-workers.ts). */
const makesNone = (): boolean => threadHub().requestChild !== undefined

function hostedStart (name: string, start: Omit<ToWorker, 'orivon'>): ReturnType<typeof hostedChild> {
  const asked = start as ToWorker
  const wasix = asked.type === 'spawn' && asked.program.kind === 'threaded'
  return hostedChild(name, { wasix, window: wasix && needsWindowPart(asked) })
}

/**
 * Starts the child: through an app's own child host if one exists for this
 * page (ADR-0046), or a same-process Worker otherwise -- `ChildProcess`
 * itself never knows which (`child.attach()` takes a `WorkerLike` either
 * way). `hasChildHost()` (F1/W7) is a plain structural check -- the
 * preload's bridge either exists on this document already or it never
 * will -- so there is nothing left to await or time out on before choosing
 * a path.
 *
 * `hostStart` is what a host-routed child sends across the extra hop --
 * never a precompiled program, which does not survive it (ADR-0046's
 * Context). `localStart` builds the real start message for a same-process
 * Worker, and may do async work a host-routed child skips entirely (a
 * spawn's own program compile, moved to the host instead).
 * `extraTransfer` carries a thread's own `parentPort` and any
 * `transferList` the app asked for on the LOCAL path only; spawn and fork
 * pass none, and a host-routed child never carries one (only a thread ever
 * needed it, and a thread never routes through the host -- ADR-0046's
 * Decision). `viaHost` lets a caller that must never route through the
 * host (a thread) say so; every other caller takes the default.
 * `createWorker` makes the same-process Worker: one of the shared runtime
 * by default, and a caller whose child starts from a script of its own
 * (utility.ts) passes its own. A Worker that another realm makes for this one
 * serves the child's orivon.* there (worker/hosted-workers.ts), and needs
 * `immediate`: the request leaves in the same task as the call.
 */
export async function launchChild (
  child: ChildProcess,
  name: string,
  hostStart: HostChildStart,
  localStart: () => Promise<Omit<ToWorker, 'orivon'>> | Omit<ToWorker, 'orivon'>,
  extraTransfer: readonly Transferable[] = [],
  viaHost = true,
  createWorker: (name: string) => Worker | LinkedWorker | HostedWorker = createChildWorker,
  immediate = false,
  /** The Worker reads descriptor 0 from the shared pipe, as the shared runtime does. */
  readsPipe: boolean = createWorker === createChildWorker
): Promise<void> {
  if (child.stopped) return
  if (viaHost && hasChildHost()) {
    child.input.useMessages()
    const start = hostStart.type === 'fork' ? { ...hostStart, ...realmsForStart() } : hostStart
    child.attach(answeringPicks(carriedWorker((origin) => createRemoteWorker({ ...start, origin })), getOrivon), { dispose: async () => {} })
    return
  }

  const shared = createWorker === createChildWorker
  await launchHere(child, name, localStart, {
    extraTransfer,
    createWorker,
    immediate,
    readsPipe,
    ...(!shared || immediate ? {} : makesNone() ? { hosted: hostedStart } : { load: loadChildRuntime }),
    // A Worker's own spawnSync/execSync/execFileSync (SPAWN_SYNC,
    // worker/sync-channel.ts): served on THIS thread, over the SAME spawn()
    // every other child goes through -- never a synchronous call from the
    // thread that serves it (worker/README.md's rule; only the Worker that
    // asked blocks, over the sync channel).
    syncs: async (payload, registerChild) => await runSpawnSync(spawn, payload as SpawnSyncRequest, registerChild),
    mail: () => pageWaits() ? createPageMail() : undefined,
    threads: childThreads
  })
}

export function spawn (command: string, argsOrOptions?: readonly string[] | SpawnOptions, maybeOptions?: SpawnOptions): ChildProcess {
  validateCommand(command)
  const { args: texts, options } = argsAndOptions<SpawnOptions>(argsOrOptions, maybeOptions)
  validateArguments(texts)
  validateSpawnOptions(options)
  checkUser(options)
  const terminal = terminalOption(options.terminal)
  const programs = programsOption(options.programs)
  const inPage = inPageOption(options.inPage)
  const cwd = childDirectory(options.cwd)
  const stdio = readStdio(options.stdio)
  refuseClosed(stdio)
  if (options.cwd !== undefined) refuseFolder(cwd)
  const set = inPage === undefined && (options.shell === undefined || options.shell === false || options.shell === '') ? setCommand(command, texts) : undefined
  let shell = inPage === undefined && set === undefined ? shellStart(command, texts, options.shell) : undefined
  // `sh -c` with no name after the script has `argv0` for `$0`.
  if (shell !== undefined && options.argv0 !== undefined && shell.argv0 === command) shell = { ...shell, argv0: options.argv0 }
  const node = shell === undefined && inPage === undefined && set === undefined ? nodeCommand(command, texts) : undefined
  const invocation = node === undefined ? undefined : parseNodeArguments(node.args)
  const spawnargs = shell !== undefined && options.shell
    ? [options.argv0 ?? shell.spelled, '-c', shell.script]
    : [options.argv0 ?? command, ...texts]
  checkArgumentSize(spawnargs, environmentOf(options.env))
  if (shell === undefined && node === undefined && set === undefined) checkCommandLength(command)
  const child = new ChildProcess({ spawnfile: shell === undefined ? command : shell.spelled, spawnargs, stdio: stdio.modes, redirects: stdio.redirects, extra: stdio.extra, stdioLength: stdio.length, ipc: stdio.ipc, serialization: options.serialization ?? 'json' })
  if (stdio.refusal !== undefined) {
    child.fail(refuseShim('child_process.spawn options.stdio', 'not-applicable', stdio.refusal))
    return child
  }
  applyLifetime(child, options)
  const request = { command, args: texts, options: { ...options, ...(terminal === undefined ? {} : { terminal }), ...(programs === undefined ? {} : { programs }) }, cwd, stdio }
  if (inPage !== undefined) startInPage(child, inPage, request, options.shell)
  else if (set !== undefined) startSet(child, set, request)
  else if (shell !== undefined) void startShellCommand(child, shell, request)
  else if (node === undefined || invocation === undefined) void start(child, request)
  else void startNode(child, request, node, invocation)
  return child
}
