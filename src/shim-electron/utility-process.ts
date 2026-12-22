// `utilityProcess`: Electron's child process of main. Here it is a Worker of the page: `fork` finds the bundle the
// build made of the file, and a launch starts a Worker that runs it with Node's `process` and `process.parentPort`
// around it. The Worker ends with the page, as a utility process ends with main.
//
// This file is the page's half: `fork`'s arguments as Electron reads them, the object it answers, and the rule by
// which a path names a listed file. It starts no Worker itself: the Worker runs the Node layer, which this folder
// may not import. The script that carries both gives the launch to `registerUtilityLaunch`; a test passes its own.
//
// What an app sees, as it does of Electron's:
// - `fork` answers at once; `spawn`, `message` and `exit` come in later tasks. `pid` is `undefined` until `spawn` and
//   again once the `exit` listeners have run; `stdout` and `stderr` are streams only where `stdio` asks for `pipe`,
//   and `null` once the `exit` listeners have run.
// - `postMessage` before `spawn` is kept for the process; after `exit` it does nothing.
// - `kill()` answers `false` before `spawn` and after `exit`; otherwise it ends the Worker, and `exit` follows with
//   code 0.
// - A process that ends with a code other than 0 is also told to `app` as `child-process-gone`, with the reason
//   `abnormal-exit`: an error it did not catch ends it with 1, after its stack went to `stderr`.
// - Electron's `error` event, a fatal error of the engine itself, never fires.
//
// And what it sees of a tab: a process whose Worker never started hears `exit` with 1 and no `spawn`, `app` hears
// `child-process-gone` with `launch-failed`, and the cause goes to `RuntimeEnv.report`.

import type { BootConfig, BundleRef } from './boot-contract.js'
import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import { siteUrl } from './page-hold.js'
import type { ModuleFactory, RuntimeParts } from './seams.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { notConsidered, refusingProxy } from './unimplemented.js'

// ---- The seam to the launch

export type UtilityStdio = 'pipe' | 'ignore' | 'inherit'

/** What a launch is given to start one process. Every URL is absolute. */
export interface UtilityStart {
  /** The site's script the Worker runs first: `BootConfig.processRuntime`. */
  readonly runtime: string
  /** The forked file, as `BootConfig.processes` names it, and its bundle. */
  readonly key: string
  readonly entry: BundleRef
  /** Every listed file's bundle: what the process's own `require` and `import()` of a listed path load. */
  readonly processes: Readonly<Record<string, BundleRef>>
  readonly appPath: string
  readonly mainDirname: string
  readonly identity: BootConfig['identity']
  /** `process.argv` of the process: the executable, the path `fork` was given, then its arguments. */
  readonly argv: readonly string[]
  /** `options.execArgv`: `process.execArgv` of the process, and what Node's flags among them change. */
  readonly execArgv: readonly string[]
  /** `options.env`, or main's `process.env` where none was given. */
  readonly env: Readonly<Record<string, string>>
  /** `options.cwd`. Left out, the launch gives the process the page's own. */
  readonly cwd: string | undefined
  readonly stdout: UtilityStdio
  readonly stderr: UtilityStdio
  /** `options.serviceName`: the Worker's name, and the process's in `child-process-gone`. */
  readonly name: string
}

/** How a process ended. `launch-failed`: its Worker never ran it, and `error` says why. */
export interface UtilityEnd {
  readonly code: number
  readonly reason: 'exit' | 'killed' | 'launch-failed'
  readonly error?: unknown
}

/** What a launch tells of the process it started: each call in a task of its own, none while the launch itself runs. */
export interface UtilityEvents {
  /** The Worker runs; the process's own code starts after this. */
  spawn (pid: number): void
  /** One `process.parentPort.postMessage` of the process. */
  message (message: unknown): void
  /** Once, and nothing after it. */
  exit (end: UtilityEnd): void
}

/** The running process, as the object `fork` answers drives it. */
export interface UtilityChild {
  /** A Node `Readable` where the start asked for `pipe`, else `null`. */
  readonly stdout: unknown
  readonly stderr: unknown
  /** Kept until the process listens on `process.parentPort`. `transfer` holds `MessagePortMain`s and the page's own `MessagePort`s. */
  postMessage (message: unknown, transfer: readonly unknown[]): void
  /** Ends the Worker now; `exit` follows, with the reason `killed`. */
  kill (): void
}

/** Starts one process in a Worker of the page and answers at once. */
export type UtilityLaunch = (start: UtilityStart, events: UtilityEvents) => UtilityChild

let registered: UtilityLaunch | null = null

/** Gives `fork` the launch that starts a Worker; `null` takes it away. The script that carries this folder and the Node layer calls it once. */
export function registerUtilityLaunch (launch: UtilityLaunch | null): void {
  registered = launch
}

/**
 * The global an `iife` bundle of a listed file leaves its exports at, for the Worker that ran it to read: what
 * `require` of the file answers there. A build names it as the bundle's global name.
 */
export const PROCESS_EXPORTS_GLOBAL = '__orivonElectronProcess'

// ---- Which listed file a path names

const SCRIPT_EXTENSION = /\.(?:[cm]?[jt]s|[jt]sx)$/

const stem = (path: string): string => path.replace(SCRIPT_EXTENSION, '')

/** `path` with its `.` and `..` segments and repeated slashes resolved, and no slash at its end. */
function normalize (path: string): string {
  const absolute = path.startsWith('/')
  const kept: string[] = []
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment !== '..') kept.push(segment)
    else if (kept.length > 0 && kept.at(-1) !== '..') kept.pop()
    else if (!absolute) kept.push('..')
  }
  return (absolute ? '/' : '') + kept.join('/')
}

/** `path` from `root`, when it is under it. */
function below (root: string, path: string): string | undefined {
  const base = normalize(root)
  return path.startsWith(`${base}/`) ? path.slice(base.length + 1) : undefined
}

/**
 * The keys of `processes` a path of the app names: one, when the build can tell which file is meant. A key is the
 * file's source path from the folder that holds `orivon.json`, which is the app path at run time. So:
 *
 * 1. A path under the app path (or a relative one, taken from it) names the key equal to the rest of it; failing
 *    that, the keys that differ from it only in their script extension, since a build writes `server.js` from
 *    `server.ts`.
 * 2. Otherwise a path under main's folder, where an app looks for a script built beside its main
 *    (`__dirname + '/server.js'`), names every key that is that file, extension aside, in whichever folder its
 *    source is: `workers/sync.js` there names `src/workers/sync.ts`.
 *
 * The page and the Worker of a process both use it, so `fork`, `require` and `import()` name a file the same way.
 */
export function listedProcesses (config: Pick<BootConfig, 'processes' | 'appPath' | 'mainDirname'>, path: string): string[] {
  const keys = Object.keys(config.processes)
  const wanted = normalize(path)
  const fromApp = wanted.startsWith('/') ? below(config.appPath, wanted) : wanted
  if (fromApp !== undefined) {
    const exact = keys.filter((key) => normalize(key) === fromApp)
    if (exact.length > 0) return exact
    const built = SCRIPT_EXTENSION.test(fromApp) ? keys.filter((key) => SCRIPT_EXTENSION.test(key) && stem(normalize(key)) === stem(fromApp)) : []
    if (built.length > 0) return built
  }
  const fromMain = below(config.mainDirname, wanted)
  if (fromMain === undefined || !SCRIPT_EXTENSION.test(fromMain)) return []
  const name = stem(fromMain)
  return keys.filter((key) => {
    if (!SCRIPT_EXTENSION.test(key)) return false
    const source = stem(normalize(key))
    return source === name || source.endsWith(`/${name}`)
  })
}

/** The sentence for a path that names no listed file, or more than one. */
export function unlistedProcess (api: string, path: string, config: Pick<BootConfig, 'processes' | 'appPath'>, found: readonly string[]): string {
  if (found.length > 1) {
    return `${api}('${path}'): more than one listed process has this name (${found.join(', ')}). Name the file by its ` +
      `path under the app path (${config.appPath}/<the path orivon.json lists>), which names one.`
  }
  const listed = Object.keys(config.processes)
  return `${api}('${path}'): this file is not one of the processes the build listed (${listed.length > 0 ? listed.join(', ') : 'it listed none'}). ` +
    'List its source file under `electron.processes` in orivon.json, by its path from the folder that holds orivon.json, and ' +
    'build again: the build bundles each listed file, and that bundle is what runs.'
}

/** The sentence for a preload script's path that names no listed file, or more than one. */
export function unlistedPreload (api: string, path: string, config: Pick<BootConfig, 'processes' | 'appPath'>, found: readonly string[]): string {
  if (found.length > 1) {
    return `${api}('${path}'): more than one listed preload script has this name (${found.join(', ')}). Name the file by its ` +
      `path under the app path (${config.appPath}/<the path orivon.json lists>), which names one.`
  }
  const listed = Object.keys(config.processes)
  return `${api}('${path}'): this file is not one of the preload scripts the build listed (${listed.length > 0 ? listed.join(', ') : 'it listed none'}). ` +
    'The build bundles each listed file, and that bundle is what runs.'
}

// ---- fork

const API = 'utilityProcess.fork'
const DEFAULT_NAME = 'Node Utility Process'

/** Electron's `ForkOptions`, as much of it as a tab reads. The options of a session name things a Worker has none of: they are ignored. */
export interface ForkOptions {
  readonly env?: Readonly<Record<string, unknown>>
  readonly cwd?: string
  readonly stdio?: unknown
  readonly serviceName?: string
  readonly execArgv?: readonly string[]
}

/** The options of the wrong kind Electron refuses, in its words. */
function checkOptions (options: ForkOptions): void {
  const given = (value: unknown): boolean => value !== undefined && value !== null
  if (given(options.execArgv) && !Array.isArray(options.execArgv)) throw refuse(API, 'invalid-usage', 'execArgv must be an array of strings.')
  if (given(options.serviceName) && typeof options.serviceName !== 'string') throw refuse(API, 'invalid-usage', 'serviceName must be a string.')
  if (given(options.cwd) && typeof options.cwd !== 'string') throw refuse(API, 'invalid-usage', 'cwd path must be a string.')
}

/** `options.stdio`, as Electron reads it: one word for stdout and stderr, or an entry each after stdin's, which is `ignore`. */
function stdioOf (stdio: unknown): [UtilityStdio, UtilityStdio] {
  const known = (value: unknown): value is UtilityStdio => value === 'pipe' || value === 'ignore' || value === 'inherit'
  const invalid = (): Error => refuse(API, 'invalid-usage', 'stdio must be of the following values: inherit, pipe, ignore')
  if (stdio === undefined || stdio === null) return ['inherit', 'inherit']
  if (typeof stdio === 'string') {
    if (!known(stdio)) throw invalid()
    return [stdio, stdio]
  }
  if (!Array.isArray(stdio)) throw invalid()
  if (stdio.length < 3) throw refuse(API, 'invalid-usage', 'configuration missing for stdin, stdout or stderr.')
  if (stdio[0] !== 'ignore') throw refuse(API, 'invalid-usage', 'stdin value other than ignore is not supported.')
  if (!known(stdio[1]) || !known(stdio[2])) throw invalid()
  return [stdio[1], stdio[2]]
}

function environmentOf (env: Readonly<Record<string, unknown>>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).flatMap(([name, value]) => value === undefined || value === null ? [] : [[name, String(value)]]))
}

/** What a process tells the runtime beside its own listeners. */
interface Told {
  report (error: unknown): void
  gone (end: UtilityEnd): void
}

/** What `fork` answers: Electron's `UtilityProcess`. */
export class UtilityProcess extends EventEmitter {
  #pid: number | undefined = undefined
  #ended = false
  readonly #child: UtilityChild

  constructor (start: UtilityStart, launch: UtilityLaunch, told: Told) {
    super()
    const tell = (event: string, ...args: unknown[]): void => {
      try {
        this.emit(event, ...args)
      } catch (error) {
        told.report(error)
      }
    }
    this.#child = launch(start, {
      spawn: (pid) => {
        if (this.#ended) return
        this.#pid = pid
        tell('spawn')
      },
      message: (message) => { if (!this.#ended) tell('message', message) },
      exit: (end) => {
        if (this.#ended) return
        if (end.reason === 'launch-failed') told.report(end.error ?? new Error(`the utility process '${start.name}' did not start`))
        tell('exit', end.code)
        this.#ended = true
        this.#pid = undefined
        told.gone(end)
      }
    })
  }

  get pid (): number | undefined { return this.#pid }
  get stdout (): unknown { return this.#ended ? null : this.#child.stdout }
  get stderr (): unknown { return this.#ended ? null : this.#child.stderr }

  postMessage (message: unknown, transfer?: readonly unknown[]): void {
    if (!this.#ended) this.#child.postMessage(message, Array.isArray(transfer) ? transfer : [])
  }

  kill (): boolean {
    if (this.#ended || this.#pid === undefined) return false
    this.#child.kill()
    return true
  }
}

export interface UtilityProcessApi {
  fork (modulePath: string, args?: readonly unknown[] | ForkOptions, options?: ForkOptions): UtilityProcess
}

/** `utilityProcess` over the runtime's parts and the launch `launch` answers when `fork` is called. */
export function createUtilityProcess (parts: RuntimeParts, launch: () => UtilityLaunch | null = () => registered): UtilityProcessApi {
  const absolute = (bundle: BundleRef): BundleRef => ({ url: siteUrl(parts.global, bundle.url), format: bundle.format })

  /** `child-process-gone`, which Electron's `app` hears of a child that did not end well. */
  const gone = (name: string, end: UtilityEnd): void => {
    const reason = end.reason === 'launch-failed' ? 'launch-failed' : end.reason === 'exit' && end.code !== 0 ? 'abnormal-exit' : undefined
    if (reason === undefined) return
    let prevented = false
    const event = { get defaultPrevented () { return prevented }, preventDefault: () => { prevented = true } }
    try {
      parts.app.app.emit('child-process-gone', event, { type: 'Utility', reason, exitCode: end.code, serviceName: 'node.mojom.NodeService', name })
    } catch (error) {
      parts.report(error)
    }
  }

  return {
    fork (modulePath, second, third) {
      if (typeof modulePath !== 'string' || modulePath === '') throw refuse(API, 'invalid-usage', 'Missing UtilityProcess entry script.')
      const args = Array.isArray(second) ? second.map(String) : []
      const options: ForkOptions = ((Array.isArray(second) || second === undefined || second === null ? third : second) ?? {}) as ForkOptions
      checkOptions(options)
      const [stdout, stderr] = stdioOf(options.stdio)
      if (!parts.app.app.isReady()) throw refuse(API, 'not-ready', 'utilityProcess cannot be created before app is ready.')

      const { config } = parts
      if (config === null) {
        throw refuse(API, 'invalid-usage', `${API}('${modulePath}'): this page has no Electron main, so its build listed no process. ` +
          'A process is a file listed under `electron.processes` in orivon.json, beside `electron.main`.')
      }
      const found = listedProcesses(config, modulePath)
      const key = found[0]
      if (key === undefined || found.length > 1) throw refuse(API, 'invalid-usage', unlistedProcess(API, modulePath, config, found))
      if (config.processRuntime === undefined) {
        throw refuse(API, 'invalid-usage', `${API}('${modulePath}'): the build listed '${key}' and placed no script for its Worker to start from ` +
          '(`processRuntime` of the boot config, the file `@orivon/shim/electron/utility-process`).')
      }
      const start = launch()
      if (start === null) {
        throw refuse(API, 'unimplemented', `${API} has nothing to start a Worker with here. The shared runtime script of a built app ` +
          '(`@orivon/shim/electron/runtime`) registers the launch; a page that bundles the electron module itself runs no utility process.')
      }

      const own = parts.global.process
      const name = options.serviceName !== undefined && options.serviceName !== null && options.serviceName !== '' ? options.serviceName : DEFAULT_NAME
      return new UtilityProcess({
        runtime: siteUrl(parts.global, config.processRuntime),
        key,
        entry: absolute(config.processes[key] as BundleRef),
        processes: Object.fromEntries(Object.entries(config.processes).map(([listed, bundle]) => [listed, absolute(bundle)])),
        appPath: config.appPath,
        mainDirname: config.mainDirname,
        identity: config.identity,
        argv: [own?.execPath ?? '', modulePath, ...args],
        execArgv: Array.isArray(options.execArgv) ? options.execArgv.map(String) : [],
        env: environmentOf(options.env ?? own?.env ?? {}),
        cwd: options.cwd !== undefined && options.cwd !== null && options.cwd !== '' ? options.cwd : undefined,
        stdout,
        stderr,
        name
      }, start, { report: parts.report, gone: (end) => { gone(name, end) } })
    }
  }
}

/** What this file adds to `electron`: `utilityProcess`. A member of it other than `fork` is a function that throws by its name. */
export const utilityProcessModule: ModuleFactory = (parts) => ({
  utilityProcess: refusingProxy(createUtilityProcess(parts), (member) => notConsidered(`utilityProcess.${member}`), REFUSED_MEMBERS.utilityProcess ?? [])
})
