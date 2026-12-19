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

/** The `process` members of lane process-a: control, signals, ending, IPC members and the emitter's layout. */
export interface ProcessMembersA {}

/** The `process` members of lane process-b: identity, users, the described build. */
export interface ProcessMembersB {}

/** The `process` members of lane process-c: stdio, warnings, time and terminals. */
export interface ProcessMembersC {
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

/** The `process` members of lane process-d: usage, built-in modules, handles and internals. */
export interface ProcessMembersD {}

export interface ShimProcess extends ProcessMembersA, ProcessMembersB, ProcessMembersC, ProcessMembersD {
  readonly [Symbol.toStringTag]: 'process'
  /** 'linux' on every host: the platform whose rules the app's files follow (node-identity.ts), so a library takes its POSIX paths and XDG directories. */
  readonly platform: NodeIdentity['platform']
  /** Fresh per install and never seeded from any ambient environment, which would be a disclosure bug: only the directory variables, all naming the virtual root. */
  readonly env: Record<string, string | undefined>
  /** `v` and the Node version the shim's surface is measured against. */
  readonly version: string
  /**
   * `node` alone. Every other key is a build fact of a real Node or Electron that the shim cannot state honestly:
   * `modules` and `napi` pick a native addon's binary, and Orivon runs none (natives are WebAssembly);
   * `electron` and `chrome` belong to an Electron port's own build, which knows its Electron.
   */
  readonly versions: Readonly<Record<string, string>>
  readonly argv: string[]
  readonly execArgv: string[]
  /** '' : a string, as every reader expects (`path.dirname(process.execPath)`), naming no binary: there is none to run. */
  readonly execPath: string
  readonly pid: number
  readonly ppid: number
  readonly title: string
  /** 'x64', os.arch()'s answer too, on every host. A library that picks a native prebuild by it finds none and fails by name, as under Node without one. */
  readonly arch: NodeIdentity['arch']
  readonly release: { readonly name: 'node' }
  exitCode: number | undefined
  readonly stdout: ShimStdio
  readonly stderr: ShimStdio
  readonly nextTick: <Args extends readonly unknown[]>(callback: (...args: Args) => void, ...args: Args) => void
  readonly emitWarning: EmitWarning
  /** The virtual root (virtual-root.ts), which the fs shim maps onto the app's own files. */
  readonly cwd: () => string
  readonly hrtime: ((previous?: readonly [number, number]) => [number, number]) & { bigint: () => bigint }
  readonly uptime: () => number
  readonly memoryUsage: (() => Record<'rss' | 'heapTotal' | 'heapUsed' | 'external' | 'arrayBuffers', number>) & { rss: () => number }
  readonly umask: (mask?: number) => number
  /** Throws: an app tab cannot end its own process. Emits 'exit' first, as Node does. */
  readonly exit: (code?: number) => never
  readonly on: (event: string, listener: ProcessListener) => ShimProcess
  readonly addListener: (event: string, listener: ProcessListener) => ShimProcess
  readonly once: (event: string, listener: ProcessListener) => ShimProcess
  readonly off: (event: string, listener: ProcessListener) => ShimProcess
  readonly removeListener: (event: string, listener: ProcessListener) => ShimProcess
  readonly removeAllListeners: (event?: string) => ShimProcess
  readonly emit: (event: string, ...args: unknown[]) => boolean
  readonly listeners: (event: string) => ProcessListener[]
  readonly listenerCount: (event: string) => number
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
}
