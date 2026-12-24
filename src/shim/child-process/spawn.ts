// `spawn`: a WebAssembly program from the app's bundle, run in a Worker over
// the WASI host (../wasi/), its files the app's own through orivon.fs. Also
// the option handling and the Worker launch `fork` shares. What Node would
// run and a child here cannot have is the child's failure, as Node reports a
// program that cannot start: 'error', then 'close', never a throw at the call.

import { toConfinedPath } from '../fs/paths.js'
import { refuseShim } from '../errors.js'
import { invalidOption } from '../arg-errors.js'
import { abortError } from '../node-errors.js'
import { childDirectory } from './directory.js'
import { PARENT_PID } from './parent-pid.js'
import { argsAndOptions, validateArguments, validateCommand, validateSpawnOptions } from './validate.js'

export { validateCommand }
import { getOrivon } from '../orivon-global.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { createChildWorker } from '../worker/launch.js'
import { childThreads, type HostedWorker } from '../worker/hosted-workers.js'
import type { LinkedWorker } from '../worker/linked-worker.js'
import { serveOrivon } from '../worker/orivon-server.js'
import { createPageMail, pageWaits, type PageMail } from '../worker/page-wait.js'
import type { ToWorker } from '../worker/protocol.js'
import type { HostStart } from '../worker/host-protocol.js'
import { ChildProcess, type StdioMode } from './child.js'
import { answerExit, answerVersion, nodeCommand, nodeForkStart, parseNodeArguments, type ForkRequest, type NodeCommand, type NodeExit, type NodeInvocation } from './node-program.js'
import { readStdio } from './stdio.js'
import { leadsGroup } from './pids.js'
import { loadProgram, spawnError } from './program.js'
import { shellStart, startShell, utilityStart } from './shell.js'
import { scriptRun } from './shebang.js'
import type { ProgramStarter } from '../shell/run.js'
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
}

/** Node's `uid` and `gid`: the program's own user is one a child may run as, any other is refused at the call, `EPERM`, as Linux refuses it to an ordinary user. */
export function checkUser (options: SpawnOptions): void {
  const own = (globalThis as { process?: { getuid?: () => number, getgid?: () => number } }).process
  for (const [name, mine] of [['uid', own?.getuid?.()], ['gid', own?.getgid?.()]] as const) {
    const value: unknown = options[name]
    if (value === undefined || value === null) continue
    if (typeof value !== 'number' || !Number.isInteger(value) || value < -(2 ** 31) || value >= 2 ** 31) {
      throw invalidOption(name, 'int32', value)
    }
    if (value !== mine) throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM', errno: -1, syscall: 'spawn' })
  }
}

/** `cwd` as a path that is missing fails the child, `ENOENT`, as Node's does; what the program cannot ask about is left to the child. */
export async function missingDirectory (cwd: string | undefined): Promise<boolean> {
  if (cwd === undefined || !cwd.startsWith(`${VIRTUAL_ROOT}/`)) return false
  try {
    const fs = await import('../fs/promises.js')
    return !(await fs.default.stat(cwd)).isDirectory()
  } catch (error) {
    return (error as { code?: unknown }).code === 'ENOENT'
  }
}

/** `terminal`, checked: two positive whole numbers. */
function terminalOption (terminal: SpawnOptions['terminal']): { columns: number, rows: number } | undefined {
  if (terminal === undefined) return undefined
  for (const name of ['columns', 'rows'] as const) {
    if (!Number.isInteger(terminal?.[name]) || terminal[name] <= 0) throw invalidOption(`terminal.${name}`, 'a positive integer', terminal?.[name])
  }
  return { columns: terminal.columns, rows: terminal.rows }
}

/** The environment a child gets: `env` as given, or the page's process.env. */
export function environmentOf (env: SpawnOptions['env']): Record<string, string> {
  // Through a local, never one optional chain from `globalThis`: a bundler's define of it drops the `?.` (util-debuglog.ts).
  const page = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  const source = env ?? page?.env ?? {}
  return Object.fromEntries(Object.entries(source).flatMap(([key, value]) => value === undefined ? [] : [[key, String(value)]]))
}

/** `signal` and `timeout`, which end a child the same way `kill()` does. */
export function applyLifetime (child: ChildProcess, options: SpawnOptions): void {
  if (options.detached === true) leadsGroup(child)
  const killSignal = options.killSignal ?? 'SIGTERM'
  if (options.signal !== undefined) {
    const abort = (): void => {
      if (child.kill(killSignal)) child.emit('error', abortError(options.signal?.reason))
    }
    if (options.signal.aborted) queueFromEventLoop(abort)
    else options.signal.addEventListener('abort', abort, { once: true })
  }
  if (options.timeout !== undefined && options.timeout > 0) {
    const timer = setTimeout(() => child.kill(killSignal), options.timeout)
    child.once('exit', () => clearTimeout(timer))
  }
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
  hostStart: HostStart,
  localStart: () => Promise<Omit<ToWorker, 'orivon'>> | Omit<ToWorker, 'orivon'>,
  extraTransfer: readonly Transferable[] = [],
  viaHost = true,
  createWorker: (name: string) => Worker | LinkedWorker | HostedWorker = createChildWorker,
  immediate = false
): Promise<void> {
  if (child.stopped) return
  if (viaHost && hasChildHost()) {
    child.input.useMessages()
    const start = hostStart.type === 'fork' ? { ...hostStart, ...realmsForStart() } : hostStart
    child.attach(answeringPicks(carriedWorker((origin) => createRemoteWorker({ ...start, origin })), getOrivon), { dispose: async () => {} })
    return
  }

  let base: Omit<ToWorker, 'orivon'>
  try {
    const made = localStart()
    base = immediate && !(made instanceof Promise) ? made : await made
  } catch (error) {
    child.fail(error as Error)
    return
  }
  if (child.stopped) return

  let worker: Worker | LinkedWorker | HostedWorker
  let server: ReturnType<typeof serveOrivon>
  const channel = new MessageChannel()
  let mail: PageMail | undefined
  try {
    worker = createWorker(name)
    // A Worker's own spawnSync/execSync/execFileSync (SPAWN_SYNC,
    // worker/sync-channel.ts): served on THIS thread, over the SAME spawn()
    // every other child goes through -- never a synchronous call from the
    // thread that serves it (worker/README.md's rule; only the Worker that
    // asked blocks, over the sync channel).
    server = 'serve' in worker
      ? worker.serve(channel.port1)
      : serveOrivon(
        channel.port1, getOrivon(),
        async (payload, registerChild) => await runSpawnSync(spawn, payload as SpawnSyncRequest, registerChild),
        mail = pageWaits() ? createPageMail() : undefined
      )
  } catch (error) {
    // A page whose CSP refuses the Worker, or that has no orivon: a spawn failure, reported as one.
    child.fail(Object.assign(new Error(`the child cannot start: ${String((error as Error)?.message ?? error)}`), { code: 'ENOEXEC', errno: -8 }))
    return
  }
  // Only the shared runtime reads the pipe; a thread's own start already names what its descriptor 0 reads (thread.ts).
  let stdinPipe: SharedArrayBuffer | undefined
  if (createWorker === createChildWorker && (base as ToWorker).type !== 'thread') stdinPipe = child.input.share()
  else child.input.useMessages()
  if (stdinPipe !== undefined) base = { ...base, stdinPipe } as typeof base

  const threads = (base as { type?: string }).type === 'fork' ? childThreads() : undefined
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

/**
 * The app's files are the program's `/`, and also `VIRTUAL_ROOT` itself: a program is handed paths in the
 * form the app's own code holds (`/orivon/app/...`), and the runtime picks the longest matching preopen.
 */
export function preopensFor (cwd: string | undefined): Record<string, string> {
  const dir = cwd ?? VIRTUAL_ROOT
  toConfinedPath(dir, 'spawn')
  return { '/': VIRTUAL_ROOT, [VIRTUAL_ROOT]: VIRTUAL_ROOT, '.': dir }
}

async function start (child: ChildProcess, command: string, args: readonly string[], options: SpawnOptions, cwd: string): Promise<void> {
  let preopens: Record<string, string>
  try {
    preopens = preopensFor(cwd)
  } catch {
    child.fail(spawnError('ENOENT', command, args, `cwd ${cwd} is outside the app's files`))
    return
  }
  if (options.cwd !== undefined && await missingDirectory(cwd)) { child.fail(spawnError('ENOENT', command, args)); return }
  const env = environmentOf(options.env)
  const utility = utilityStart(command, args, child.spawnargs[0] as string)
  // A program the app ships under a utility's name wins; with none, the utility runs.
  if (utility !== undefined && await lacksProgram(command, args)) {
    await startShell(child, utility, cwd, env, startProgram)
    return
  }
  const script = utility === undefined ? await scriptRun(command, args, cwd, env) : undefined
  if (script !== undefined) {
    if (child.stopped) return
    if ('missing' in script) child.fail(spawnError('ENOENT', command, args))
    else if ('shell' in script) await startShell(child, script.shell, cwd, env, startProgram)
    else await startNode(child, command, args, { args: script.node, env: (each) => ({ ...each }) }, parseNodeArguments(script.node), false, [], options, cwd)
    return
  }
  const extra = {
    ...(child.pid === undefined ? {} : { pid: child.pid }),
    ...(options.terminal === undefined ? {} : { terminal: options.terminal })
  }
  await launchChild(
    child,
    `child_process ${command}`,
    { type: 'spawn', command, args: child.spawnargs, env, preopens, ...extra },
    async () => ({ type: 'spawn', program: await loadProgram(command, args), args: child.spawnargs, env, preopens, ...extra })
  )
}

/** Names found to have no program: an app's files are fixed for its pinned version. */
const notPrograms = new Set<string>()

async function lacksProgram (command: string, args: readonly string[]): Promise<boolean> {
  if (notPrograms.has(command)) return true
  try {
    await loadProgram(command, args)
    return false
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') return false
    notPrograms.add(command)
    return true
  }
}

/** One program without a shell of its own: what a shell runs for a name that is not one of its own. */
const startProgram: ProgramStarter = (command, args, options) => spawn(command, args, options)

/** `node` as the program: a fork of the script, or of the runner for what has no script of the site. */
async function startNode (child: ChildProcess, command: string, args: readonly string[], node: NodeCommand, invocation: NodeInvocation, ipc: boolean, pipes: readonly number[], options: SpawnOptions, cwd: string): Promise<void> {
  if (options.cwd !== undefined && await missingDirectory(cwd)) { child.fail(spawnError('ENOENT', command, args)); return }
  if (invocation.version === true && invocation.refusal === undefined) { if (!child.stopped) answerVersion(child); return }
  let request: ForkRequest | NodeExit
  try {
    request = await nodeForkStart(invocation, {
      command,
      args,
      env: node.env(environmentOf(options.env)),
      cwd,
      ipc,
      serialization: options.serialization ?? 'json',
      argv0: child.spawnargs[0] as string,
      pid: child.pid as number,
      ppid: options[PARENT_PID] ?? (globalThis as { process?: { pid?: number } }).process?.pid ?? 1
    })
  } catch (error) {
    child.fail(error as Error)
    return
  }
  if ('exit' in request) { if (!child.stopped) answerExit(child, '', request.stderr, request.exit); return }
  const fork = { ...request, pipes }
  await launchChild(child, `child_process node ${new URL(fork.url).pathname}`, fork, () => fork)
}

export function spawn (command: string, argsOrOptions?: readonly string[] | SpawnOptions, maybeOptions?: SpawnOptions): ChildProcess {
  validateCommand(command)
  const { args: texts, options } = argsAndOptions<SpawnOptions>(argsOrOptions, maybeOptions)
  validateArguments(texts)
  validateSpawnOptions(options)
  checkUser(options)
  const terminal = terminalOption(options.terminal)
  const cwd = childDirectory(options.cwd)
  const stdio = readStdio(options.stdio)
  let shell = shellStart(command, texts, options.shell)
  // `sh -c` with no name after the script has `argv0` for `$0`.
  if (shell !== undefined && options.argv0 !== undefined && shell.argv0 === command) shell = { ...shell, argv0: options.argv0 }
  const node = shell === undefined ? nodeCommand(command, texts) : undefined
  const invocation = node === undefined ? undefined : parseNodeArguments(node.args)
  // An IPC channel to a program that is not Node, a descriptor past stderr: Node throws neither at the call, so each is the child's failure.
  const refusal = stdio.ipc && invocation === undefined
    ? refuseShim('child_process.spawn options.stdio', 'not-applicable', "'ipc' connects two Node processes; spawn node, or use fork, for a JavaScript child")
    : stdio.refusal !== undefined
      ? refuseShim('child_process.spawn options.stdio', 'not-applicable', stdio.refusal)
      : stdio.extra.length > 0 && invocation === undefined
        ? refuseShim('child_process.spawn options.stdio', 'not-applicable', 'a descriptor past stderr is a pipe between two Node processes; spawn node, or use fork, for a JavaScript child')
        : undefined
  const ipc = stdio.ipc && invocation !== undefined
  const spawnargs = shell !== undefined && options.shell !== undefined && options.shell !== false
    ? [shell.spelled, '-c', shell.script]
    : [options.argv0 ?? command, ...texts]
  const child = new ChildProcess({ spawnfile: shell === undefined ? command : shell.spelled, spawnargs, stdio: stdio.modes, redirects: stdio.redirects, extra: invocation === undefined ? [] : stdio.extra, stdioLength: stdio.length, ipc, serialization: options.serialization ?? 'json' })
  if (refusal !== undefined) {
    child.fail(refusal)
    return child
  }
  applyLifetime(child, options)
  if (shell !== undefined) void startShell(child, shell, cwd, environmentOf(options.env), startProgram)
  else if (node === undefined || invocation === undefined) void start(child, command, texts, terminal === undefined ? options : { ...options, terminal }, cwd)
  else void startNode(child, command, texts, node, invocation, ipc, stdio.extra.map(({ fd }) => fd), options, cwd)
  return child
}
