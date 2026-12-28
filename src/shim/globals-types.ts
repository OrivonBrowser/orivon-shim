// The shapes globals.ts installs. Kept apart from it because installGlobals
// itself must stay one self-contained function (its serialisation-safety
// test says why), and the types are most of what a reader needs.

import type { NodeIdentity } from './node-identity.js'

/** Which installed primitive produced a report. 'warning' is a warning on its way to the default printer, held to the same "louder, not quieter" standard as the two timing primitives. */
export type GlobalsErrorOrigin = 'nextTick' | 'setImmediate' | 'warning'

/**
 * Where an exception that would crash a real Node process goes instead.
 * Omitted, an exception goes to the page's own `reportError` (the HTML one:
 * window 'error' handlers and the page console, as an uncaught exception
 * would) and a warning to `process.stderr`, as Node prints it. Never silence: a
 * reporter the caller could omit into nothing would reintroduce the bug this
 * exists for.
 */
export type GlobalsErrorReporter = (error: unknown, origin: GlobalsErrorOrigin) => void

export interface InstallGlobalsOptions {
  readonly reportError?: GlobalsErrorReporter | undefined
  /** node-identity.ts's NODE_IDENTITY, passed in for the same reason as `root`. */
  readonly node: NodeIdentity
  /** virtual-root.ts's VIRTUAL_ROOT and VIRTUAL_TMPDIR, passed in: installGlobals may not name a module-level value. */
  readonly root: string
  readonly tmpdir: string
}

/**
 * The options-object form of process.emitWarning's second argument. Every
 * field is `| undefined` on purpose: the callers are untyped JavaScript
 * libraries, and under `exactOptionalPropertyTypes` a plain `type?: string`
 * would reject the entirely ordinary `{ type: undefined }`.
 */
export interface EmitWarningOptions {
  readonly type?: string | undefined
  readonly code?: string | undefined
  readonly detail?: string | undefined
  /** The function whose caller the warning's stack starts below. */
  readonly ctor?: ((...args: never[]) => unknown) | undefined
}

/** Node's four forms of `process.emitWarning`. */
export interface EmitWarning {
  (warning: string | Error, type?: string, code?: string, ctor?: (...args: never[]) => unknown): void
  (warning: string | Error, type?: string, ctor?: (...args: never[]) => unknown): void
  (warning: string | Error, ctor?: (...args: never[]) => unknown): void
  (warning: string | Error, options?: EmitWarningOptions): void
}

/** The flags a program sets on `process` that `emitWarning` and its printer read: Node's own names. */
export interface WarningFlags {
  noDeprecation?: unknown
  throwDeprecation?: unknown
  traceDeprecation?: unknown
  traceProcessWarnings?: unknown
  argv0?: unknown
}

export type ProcessListener = (...args: any[]) => void

/**
 * `process.stdout` and `process.stderr`: write streams that end each chunk as one console line. Until the page's
 * `stream` module loads each is a small stand-in holding `write`, `end` and the emitter's methods; after that it is a
 * `Writable` of Node's shape (a `SyncWriteStream`, as Node's are for a file). `isTTY` is `undefined`, as for any
 * descriptor that is no terminal.
 */
export interface ShimStdio {
  readonly fd: number
  readonly isTTY?: undefined
  write: (chunk: unknown, encodingOrCallback?: unknown, callback?: () => void) => boolean
  readonly end: (chunk?: unknown, encodingOrCallback?: unknown, callback?: () => void) => unknown
  readonly on: (event: string, listener: ProcessListener) => unknown
  readonly once: (event: string, listener: ProcessListener) => unknown
  readonly listenerCount: (event: string) => number
}

/** `process.stdin` on a page: a readable stream already at its end. A forked child replaces it with the parent's pipe. */
export interface ShimStdin {
  readonly fd?: number
  readonly resume: () => unknown
  readonly on: (event: string, listener: ProcessListener) => unknown
  readonly listenerCount: (event: string) => number
}

/** One name of an event on `process`: Node's emitter takes a string or a symbol. */
export type ProcessEventName = string | symbol

/** What the emitter keeps per event: one listener, or an array of them once there are two (a `once` listener is its wrapper, which holds the original as `listener`). */
export type ProcessListeners = Record<ProcessEventName, ProcessListener | ProcessListener[] | undefined>

/**
 * How a realm ends a program and starts in a directory, kept on `process.reallyExit` under `Symbol.for('orivon.process.host')`
 * (not on `process`, whose own members are Node's). `end` is set by a realm that can end (a forked child, a thread), which
 * ends it with `code`, or as `signal` ends it when `code` is null, and never returns; on a page it is unset and `reallyExit`,
 * `abort` and a signal that ends the process throw instead. `setDirectory` sets the working directory unchecked, for the
 * directory a child starts in.
 */
export interface ProcessHost {
  setDirectory: (directory: string) => void
  /** Called with the new directory each time `process.chdir` moves it, for whoever keeps another realm's directory level with this one (the thread hub). */
  directoryChanged?: (directory: string) => void
  end?: (code: number | null, signal: string | null) => never
}

/**
 * What fs/fs.ts registers under `Symbol.for('orivon.process.fs')` when it loads: the synchronous calls `process` makes
 * (`chdir` checking a directory, `report.writeReport`, `loadEnvFile`). `globals.ts` may import neither module, so it reads
 * this slot, and a realm whose bundle has no `fs` has none.
 */
export interface ProcessFiles {
  statSync: (path: string, options: { throwIfNoEntry: false }) => { isDirectory: () => boolean } | undefined
  readFileSync: (path: unknown, encoding: string) => string
  writeFileSync: (path: string, data: string) => void
}

/** The `process` members that end the program, signal, change the working directory and keep Node's emitter layout. */
export interface ProcessControlMembers {
  /** Node's EventEmitter layout, which the emitter below works on: a null-prototype object, a function or an array of them per event, with `newListener`, `removeListener` and `warning` present as Node registers them. */
  _events: ProcessListeners
  _eventsCount: number
  /** `undefined` until `setMaxListeners`; `getMaxListeners()` then answers Node's default, 10. */
  _maxListeners: number | undefined
  /** An accessor with Node's validation: a number, or a string of one, stored as a 32-bit integer; `null` and `undefined` clear it. `exit()` reads it. */
  exitCode: number | undefined
  /** True while the `'exit'` listeners run; a setter, as Node's. */
  _exiting: boolean
  readonly on: (event: ProcessEventName, listener: ProcessListener) => ShimProcess
  readonly addListener: (event: ProcessEventName, listener: ProcessListener) => ShimProcess
  readonly once: (event: ProcessEventName, listener: ProcessListener) => ShimProcess
  readonly prependListener: (event: ProcessEventName, listener: ProcessListener) => ShimProcess
  readonly prependOnceListener: (event: ProcessEventName, listener: ProcessListener) => ShimProcess
  readonly off: (event: ProcessEventName, listener: ProcessListener) => ShimProcess
  readonly removeListener: (event: ProcessEventName, listener: ProcessListener) => ShimProcess
  readonly removeAllListeners: (event?: ProcessEventName) => ShimProcess
  readonly emit: (event: ProcessEventName, ...args: unknown[]) => boolean
  readonly listeners: (event: ProcessEventName) => ProcessListener[]
  readonly rawListeners: (event: ProcessEventName) => ProcessListener[]
  readonly listenerCount: (event: ProcessEventName, listener?: ProcessListener) => number
  readonly eventNames: () => ProcessEventName[]
  readonly getMaxListeners: () => number
  readonly setMaxListeners: (count: number) => ShimProcess
  /** Node's validation and errors; the page's own pid (1) runs the signal's listeners later, or ends the program as a signal does, and a pid `child_process` handed out reaches that child. */
  readonly kill: (pid: number, signal?: string | number) => true
  /** `kill` without the checks: `0`, or a negative errno. */
  readonly _kill: (pid: number, signal: number) => number
  /** A directory the shim keeps per realm: `cwd()` answers it and a relative fs path follows it. */
  readonly chdir: (directory: string) => void
  readonly abort: () => never
  readonly reallyExit: (code?: number) => never
  readonly ref: (maybeRefable?: unknown) => void
  readonly unref: (maybeRefable?: unknown) => void
}

/** What `process.report` is: the settings Node's diagnostic report has and the two calls that make one. */
export interface ProcessReport {
  /** Writes the report as JSON through the site's folder, or throws where the page has no `fs`; answers the file name, `''` where the file could not be opened. */
  writeReport: (file?: string | object, err?: object) => string
  getReport: (err?: object) => Record<string, unknown>
  directory: string
  filename: string
  compact: boolean
  excludeNetwork: boolean
  signal: string
  reportOnFatalError: boolean
  reportOnSignal: boolean
  reportOnUncaughtException: boolean
  excludeEnv: boolean
}

/** What `process.finalization` is: the three calls of Node's experimental end-of-process hook. */
export interface ProcessFinalization {
  readonly register: (object: object, callback: (object: object, event: 'exit') => void) => void
  readonly registerBeforeExit: (object: object, callback: (object: object, event: 'beforeExit') => void) => void
  readonly unregister: (object: object) => void
}

/** The `process` members that describe Node's build, its user and its diagnostic report. */
export interface ProcessIdentityMembers {
  /** Node 24.11.1's own: `name`, `lts`, `sourceUrl` and `headersUrl`. It describes Node's release, not the engine that runs the page. */
  readonly release: Readonly<Record<string, string>>
  /**
   * Node's 27 entries in its order (`node`, `v8`, `uv`, `openssl`, `modules` and the rest), `node` agreeing with `version`. They
   * name Node's components, not the engine that runs the page: `electron` and `chrome` belong to an Electron port's own build and
   * are never here.
   */
  readonly versions: Readonly<Record<string, string>>
  /** `{ target_defaults, variables }` of Node's build, frozen at every depth as Node freezes it. */
  readonly config: Readonly<{ target_defaults: unknown, variables: unknown }>
  /** Node's `features`, with `inspector` false: the shim has no inspector. */
  readonly features: Readonly<Record<string, boolean | string>>
  /** What a fresh Node program has loaded. */
  readonly moduleLoadList: string[]
  /** `'node'`. */
  readonly argv0: string
  /** `null`: nothing here installs the `domain` module's active domain. */
  domain: unknown
  /** `[]`: nothing preloads a module. */
  readonly _preload_modules: string[]
  /** Node's `NodeEnvironmentFlagsSet`: 268 flags, `has` taking the forms NODE_OPTIONS does, `add`, `delete` and `clear` doing nothing. */
  readonly allowedNodeEnvironmentFlags: ReadonlySet<string>
  /** `9229`, or what an app set: validated as Node validates it, and nothing listens. */
  debugPort: number
  /** Whether a source-map support flag was set: nothing maps a stack. The flag is the registered slot `Symbol.for('orivon.process.sourceMaps')`, the one `module.getSourceMapsSupport` answers. */
  readonly sourceMapsEnabled: boolean
  readonly setSourceMapsEnabled: (enabled: boolean) => void
  readonly finalization: ProcessFinalization
  readonly report: ProcessReport
  /** The user and group of `os.userInfo()`: a user who is not root. */
  readonly getuid: () => number
  readonly geteuid: () => number
  readonly getgid: () => number
  readonly getegid: () => number
  readonly getgroups: () => number[]
  /** The own id or name does nothing, any other id is `EPERM`, as for a user who is not root, and a name the shim does not know is `ERR_UNKNOWN_CREDENTIAL`. */
  readonly setuid: (id: number | string) => void
  readonly seteuid: (id: number | string) => void
  readonly setgid: (id: number | string) => void
  readonly setegid: (id: number | string) => void
  readonly setgroups: (groups: ReadonlyArray<number | string>) => never
  readonly initgroups: (user: number | string, extraGroup: number | string) => never
}

/** The `process` members of the standard streams, warnings, the clock and uncaught errors. */
export interface ProcessStdioMembers {
  readonly stdin: ShimStdin
  /** `process.stdin.resume()`, and the stream. */
  readonly openStdin: () => ShimStdin
  /** `null` clears. One callback at a time: a second function throws `ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET`. */
  readonly setUncaughtExceptionCaptureCallback: (callback: ((error: unknown) => void) | null) => void
  readonly hasUncaughtExceptionCaptureCallback: () => boolean
  /** Whether the capture callback or an `'uncaughtException'` listener took `error`. */
  readonly _fatalException: (error: unknown, fromPromise?: boolean) => boolean
  readonly _rawDebug: (...args: unknown[]) => void
}

/** A CPU reading in microseconds: what `process.cpuUsage()` answers, and the shape of the reading it takes back. */
export interface CpuUsage {
  user: number
  system: number
}

/**
 * What a module that starts something the process waits on tells `process.getActiveResourcesInfo()`: set on the realm's
 * global under `Symbol.for('orivon.process.resources')`. `kind` is Node's own type name for the resource (`'ProcessWrap'`
 * for a child process, `'FSReqCallback'` for a request: a name that ends in Req, ReqWrap, ConnectWrap, ShutdownWrap,
 * WriteWrap or SendWrap lists the owner as a request, any other as a handle); `owner` is the object `_getActiveHandles()`
 * or `_getActiveRequests()` returns, and one with a `hasRef()` that answers `false` is not counted. The shim's own
 * timers need no entry: they are read from their own tables.
 */
export interface ProcessResources {
  add: (kind: string, owner: object) => void
  remove: (owner: object) => void
}

/** The `process` members that report CPU time and memory, what is pending, the module system's lookups and Node's internals. */
export interface ProcessUsageMembers {
  /** Microseconds since the realm started, all of it `user`: a page cannot read its CPU time. A previous reading is checked as Node checks it and subtracted. */
  readonly cpuUsage: (previous?: CpuUsage) => CpuUsage
  readonly threadCpuUsage: (previous?: CpuUsage) => CpuUsage
  /** Node's 16 keys: the CPU times as above and `maxRSS` from the engine's heap reading where it has one; the rest 0. */
  readonly resourceUsage: () => Record<string, number>
  readonly availableMemory: () => number
  readonly constrainedMemory: () => number
  /** `'Timeout'` and `'Immediate'` for each of the shim's own that is still ref'd, and the kinds a module registered. */
  readonly getActiveResourcesInfo: () => string[]
  readonly _getActiveHandles: () => object[]
  readonly _getActiveRequests: () => object[]
  /** `config`, and `constants`, `util` and `os` where the polyfills that hold them are loaded; every other name throws Node's `No such module`. */
  readonly binding: (name: string) => unknown
  /** The module of `id` or `node:id` where it is a Node built-in and the bundle holds it; else `undefined`. */
  readonly getBuiltinModule: (id: string) => unknown
  readonly loadEnvFile: (path?: string | Uint8Array | URL) => void
  readonly _linkedBinding: (name: string) => never
  readonly _debugProcess: (pid: number) => void
  readonly _debugEnd: () => void
  readonly _startProfilerIdleNotifier: () => void
  readonly _stopProfilerIdleNotifier: () => void
  readonly _tickCallback: () => void
}

export interface ShimProcess extends ProcessControlMembers, ProcessIdentityMembers, ProcessStdioMembers, ProcessUsageMembers {
  readonly [Symbol.toStringTag]: 'process'
  /** 'linux' on every host: the platform whose rules the app's files follow (node-identity.ts), so a library takes its POSIX paths and XDG directories. */
  readonly platform: NodeIdentity['platform']
  /** Fresh per install and never seeded from any ambient environment, which would be a disclosure bug: only the directory variables, all naming the virtual root. */
  readonly env: Record<string, string | undefined>
  /** `v` and the Node version the shim's surface is measured against. */
  readonly version: string
  readonly argv: string[]
  readonly execArgv: string[]
  /** '' : a string, as every reader expects (`path.dirname(process.execPath)`), naming no binary: there is none to run. */
  readonly execPath: string
  readonly pid: number
  readonly ppid: number
  readonly title: string
  /** 'x64', os.arch()'s answer too, on every host. A library that picks a native prebuild by it finds none and fails by name, as under Node without one. */
  readonly arch: NodeIdentity['arch']
  readonly stdout: ShimStdio
  readonly stderr: ShimStdio
  readonly nextTick: <Args extends readonly unknown[]>(callback: (...args: Args) => void, ...args: Args) => void
  readonly emitWarning: EmitWarning
  /** The working directory: the virtual root (virtual-root.ts), which the fs shim maps onto the app's own files, until `chdir` moves it. */
  readonly cwd: () => string
  readonly hrtime: ((previous?: readonly [number, number]) => [number, number]) & { bigint: () => bigint }
  readonly uptime: () => number
  readonly memoryUsage: (() => Record<'rss' | 'heapTotal' | 'heapUsed' | 'external' | 'arrayBuffers', number>) & { rss: () => number }
  readonly umask: (mask?: number | string) => number
  readonly execve: (execPath: string, args?: readonly string[], env?: Readonly<Record<string, string>>) => never
  /** Emits 'exit' once, as Node does, then `reallyExit`: on a page that throws, as an app tab cannot end its own process. */
  readonly exit: (code?: number) => never
}

/**
 * What `setTimeout` and `setInterval` return: Node's `Timeout`. On a page there is no event loop to hold open, so
 * `ref` and `unref` change only what `hasRef` answers. `[Symbol.toPrimitive]` answers the id `clearTimeout` also
 * takes, and it is the same after `refresh`. Declared here and not taken from `@types/node`, whose `NodeJS.Timeout`
 * would stand for any `setTimeout` a build resolves, including one that returns a number.
 */
export interface TimeoutHandle {
  ref: () => this
  unref: () => this
  hasRef: () => boolean
  /** Starts the wait again with the same callback and delay, also for a timeout that already fired. A cleared one stays cleared. */
  refresh: () => this
  /** Clears the timer. */
  close: () => this
  [Symbol.toPrimitive]: () => number
  [Symbol.dispose]: () => void
}

/** What `setImmediate` returns and `clearImmediate` consumes: Node's `Immediate`, which `ref` and `unref` leave running on a page as they do a `Timeout`. */
export interface ImmediateHandle {
  ref: () => this
  unref: () => this
  hasRef: () => boolean
  [Symbol.dispose]: () => void
}

/** The native timer functions a target (else the global object) holds when installGlobals runs: the ones the handles drive. */
export interface NativeTimers {
  setTimeout?: (callback: () => void, delay?: number) => unknown
  clearTimeout?: (handle: unknown) => void
  setInterval?: (callback: () => void, delay?: number) => unknown
  clearInterval?: (handle: unknown) => void
}

/** What a `Timeout` stands for, kept apart from the handle so nothing but installGlobals reads it. */
export interface TimeoutState {
  readonly id: number
  readonly handle: TimeoutHandle
  readonly callback: (...args: unknown[]) => void
  readonly args: readonly unknown[]
  readonly delay: number | undefined
  readonly repeats: boolean
  /** What the native function returned for the wait now running, which is what clears it. */
  native: unknown
  pending: boolean
  refed: boolean
  /** Set by `clearTimeout` and `close`, never by firing: `refresh` brings a fired timeout back and leaves a cleared one cleared, as Node does. */
  cleared: boolean
}

/** What an `Immediate` stands for. */
export interface ImmediateState {
  readonly id: number
  readonly handle: ImmediateHandle
  readonly callback: (...args: unknown[]) => void
  readonly args: readonly unknown[]
  refed: boolean
}

/**
 * What installGlobals writes onto: the page's window in production, a
 * throwaway object in a test. `reportError` is read, never written: it is
 * the page's own, the default destination for an uncaught callback error.
 * The timer functions are written, and read first: the ones already on the
 * target (else the global object's) are the native ones the handles drive.
 */
export interface GlobalsTarget {
  process?: ShimProcess
  global?: unknown
  setTimeout?: <Args extends readonly unknown[]>(callback: (...args: Args) => void, delay?: number, ...args: Args) => TimeoutHandle
  /** A handle, its id as a number or a string, or a number the native `setTimeout` issued; `null` and `undefined` do nothing. */
  clearTimeout?: (handle?: unknown) => void
  setInterval?: <Args extends readonly unknown[]>(callback: (...args: Args) => void, delay?: number, ...args: Args) => TimeoutHandle
  clearInterval?: (handle?: unknown) => void
  setImmediate?: <Args extends readonly unknown[]>(callback: (...args: Args) => void, ...args: Args) => ImmediateHandle
  /** An `Immediate`, or the number an earlier `setImmediate` of the shim returned. */
  clearImmediate?: (handle?: unknown) => void
  reportError?: (error: unknown) => void
  // Methods, not properties, so a realm that types the events it listens for still is one of these.
  addEventListener?(type: string, listener: Function): void
  removeEventListener?(type: string, listener: Function): void
}
