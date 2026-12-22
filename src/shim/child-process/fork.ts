// `fork`: an app module, bundled for the browser like the rest of the app,
// run in a Worker with Node's process around it and an IPC channel to its
// parent. It reaches orivon.* through the page, as the page does.

import { inspectedString } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { asksForGc } from '../expose-gc.js'
import { codedError } from '../node-errors.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { createWarnOnce } from '../warn-once.js'
import { ChildProcess } from './child.js'
import { childDirectory } from './directory.js'
import { moduleAddress } from './module-address.js'
import { answerExit, inFolder, isNodePath, NODE_PATH, nodeForkStart } from './node-program.js'
import { argsAndOptions, validateArguments, validateSpawnOptions } from './validate.js'
import { spawnError } from './program.js'
import { type SpawnOptions, applyLifetime, checkUser, environmentOf, launchChild, missingDirectory } from './spawn.js'
import { readStdio } from './stdio.js'

const warnOnce = createWarnOnce('orivon child_process.fork')

export interface ForkOptions extends SpawnOptions {
  readonly execPath?: string
  readonly execArgv?: readonly string[]
  readonly silent?: boolean
  readonly serialization?: 'json' | 'advanced'
}

/** The address a script is loaded from, for a caller that needs only that. */
export function moduleUrl (modulePath: string | URL, origin: string, api: string, subject: string): string {
  return moduleAddress(modulePath, undefined, origin, api, subject).url
}

let started: Promise<unknown> = Promise.resolve()

export function fork (modulePath: string | URL, argsOrOptions?: readonly string[] | ForkOptions, maybeOptions?: ForkOptions): ChildProcess {
  if (typeof modulePath !== 'string' && !(modulePath instanceof URL)) {
    throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "modulePath" argument must be of type string or an instance of URL. Received ${typeof modulePath}`)
  }
  if (typeof modulePath === 'string' && modulePath.includes('\0')) {
    throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'modulePath' must be a string, Uint8Array, or URL without null bytes. Received ${inspectedString(modulePath)}`)
  }
  const { args, options } = argsAndOptions<ForkOptions>(argsOrOptions, maybeOptions, true)
  validateArguments(args)
  validateSpawnOptions(options)
  const cwd = childDirectory(options.cwd)
  const execPath = (globalThis as { process?: { execPath?: string } }).process?.execPath
  checkUser(options)
  if (options.execPath !== undefined && options.execPath !== execPath && !isNodePath(options.execPath)) {
    throw refuseShim('child_process.fork options.execPath', 'not-applicable',
      'execPath names a native program to run the module with; a forked module runs in a Web Worker (ADR-0040)')
  }
  if (options.execArgv !== undefined && !options.execArgv.every((flag) => asksForGc([flag]) || flag.replace(/_/g, '-').startsWith('--unhandled-rejections='))) {
    warnOnce('execArgv', 'a forked module runs in a Web Worker, which takes no native runtime flags')
  }
  const given = options.stdio ?? (options.silent === true ? 'pipe' : 'inherit')
  // A mode given as one word stands for the three streams and the channel, as Node's does.
  const stdio = typeof given === 'string' ? [given, given, given, 'ipc' as const] : given
  const { modes, redirects, ipc, extra, length, refusal } = readStdio(stdio)
  if (!ipc) throw codedError(Error, 'ERR_CHILD_PROCESS_IPC_REQUIRED', 'Forked processes must have an IPC channel, missing value \'ipc\' in options.stdio')
  const origin = globalThis.location.origin
  // A relative path is read against the child's working folder, where the build may have served the file (bundler/child-modules.ts).
  const { url, file, built } = moduleAddress(modulePath, cwd, origin, 'child_process.fork', 'a forked module')
  const path = new URL(url).pathname
  const serialization = options.serialization ?? 'json'
  const node = execPath === undefined || execPath === '' ? NODE_PATH : execPath
  const child = new ChildProcess({ spawnfile: node, spawnargs: [node, ...(options.execArgv ?? []), path, ...args], stdio: modes, redirects, extra, stdioLength: length, ipc: true, serialization })
  if (refusal !== undefined) {
    child.fail(refuseShim('child_process.fork options.stdio', 'not-applicable', refusal))
    return child
  }
  applyLifetime(child, options)
  const env = environmentOf(options.env)
  const pipes = extra.map(({ fd }) => fd)
  const forkStart = { type: 'fork' as const, url, pipes, argv: [node, path, ...args], env, cwd, serialization, pid: child.pid as number, ppid: globalThis.process.pid, argv0: node, execArgv: [...(options.execArgv ?? (globalThis.process as { execArgv?: readonly string[] }).execArgv ?? [])] }
  const launch = (): void => {
    const start = (request: typeof forkStart): void => { void launchChild(child, `child_process fork ${path}`, request, () => request) }
    const inSite = !built && file?.startsWith(`${VIRTUAL_ROOT}/`) === true ? inFolder(file) : Promise.resolve(false)
    // A file the program wrote in the site's folder is run by the site's node runner, as `node <file>` runs it.
    // Children start in the order they were forked, whether or not the folder had to be read first.
    started = started.then(async () => await inSite).then(async (written) => {
      if (!written || file === undefined) { start(forkStart); return }
      const invocation = { execArgv: forkStart.execArgv, script: file, args, print: false, check: false, module: false, requires: [], imports: [], envFiles: [] }
      const run = await nodeForkStart(invocation, { command: node, args: [node, file, ...args], env, cwd, ipc: true, serialization, argv0: node, pid: forkStart.pid, ppid: forkStart.ppid })
      if ('exit' in run) { if (!child.stopped) answerExit(child, '', run.stderr, run.exit); return }
      start({ ...run, pid: forkStart.pid, ppid: forkStart.ppid, pipes } as typeof forkStart)
    }).catch((error: unknown) => { child.fail(error as Error) })
  }
  if (options.cwd === undefined) launch()
  else void missingDirectory(cwd).then((missing) => { if (missing) child.fail(spawnError('ENOENT', node, args)); else launch() })
  return child
}
