// What a run of the harness is configured with, and how its events reach a reporter and the reporter's output reaches
// its destination. Node reads these from command-line flags (`--test-only`, `--test-name-pattern`,
// `--test-reporter`, `--test-concurrency` and the rest); a page has none, so they come from the object a harness is
// created with, and `node:test` itself always uses the defaults: the `spec` reporter on `process.stdout`.

import { Readable } from 'stream'
import { builtinReporters } from './reporters/index.js'
import { reporterScope, withResolvers } from './utils.js'
import { colors } from './colors.js'

/** Somewhere a reporter writes: `process.stdout`, `process.stderr` or any object with `write` (a stream is piped to). */
export interface Destination {
  write: (chunk: string) => unknown
  end?: () => unknown
  on?: (event: string, listener: (...args: never[]) => void) => unknown
  once?: (event: string, listener: (...args: never[]) => void) => unknown
  emit?: (event: string, ...args: unknown[]) => unknown
  isTTY?: boolean
}

type ReporterFunction = (source: AsyncIterable<unknown>) => AsyncIterable<unknown>
type ReporterStream = NodeJS.ReadWriteStream | { _transform: unknown, pipe: unknown }
type ReporterClass = new () => ReporterStream

export interface ReporterOption {
  /** A built-in reporter's name (`spec`, `dot`, `tap`, `junit`, `lcov`), an async generator function over the events, a Transform or a class of one. */
  reporter: string | ReporterFunction | ReporterStream | ReporterClass
  /** `stdout`, `stderr` or an object with `write`. Defaults to `stdout`. */
  destination?: 'stdout' | 'stderr' | Destination
}

/** What a page's `error` and `unhandledrejection` events are heard on: the global object of a page or a Worker, or a stand-in. */
export interface PageEventTarget {
  addEventListener: (type: string, listener: (event: any) => void) => void
  removeEventListener: (type: string, listener: (event: any) => void) => void
}

export interface TestRunnerOptions {
  /** Run only tests marked `only`: what `--test-only` does. A harness made without it filters by `only` as `node` does for a plain file. */
  only?: boolean
  /** The root test's concurrency: how many top-level tests run at once. Default 1. */
  concurrency?: number | boolean
  /** A timeout for every test that has none of its own, in milliseconds. */
  timeout?: number
  /** Run only tests whose name, or an ancestor's, matches (`--test-name-pattern`). */
  testNamePatterns?: RegExp[] | null
  /** Skip tests whose name, or an ancestor's, matches (`--test-skip-pattern`). */
  testSkipPatterns?: RegExp[] | null
  /** Where results go. Default: `spec` on `stdout`. */
  reporters?: ReporterOption[]
  /** What relative paths in the report are relative to. Default `process.cwd()`. */
  cwd?: string
  /** The file the run started from, shown as the root's location. */
  entryFile?: string
  /** Write the snapshots the run takes instead of comparing them with the files: what `--test-update-snapshots` does. Default: whether `process.execArgv` holds that flag. */
  updateSnapshots?: boolean
  /** Called with the exit code Node would set (1 after a failure). Default: sets `process.exitCode`. */
  setExitCode?: (code: number) => void
  /** Whether to listen to `uncaughtException`, `unhandledRejection` and `beforeExit` on `process`. Default true. */
  processEvents?: boolean
  /**
   * Where to listen for the page's `error` and `unhandledrejection` events, which carry what a timer throws and what a
   * promise leaves unhandled (the page's `process` hears neither). `false` listens nowhere. Default: the global object
   * when it can listen (a page, a Worker), and nowhere when `processEvents` is false.
   */
  pageEvents?: false | PageEventTarget
  /** Called once when the run has ended and its summary is reported, before the harness lets go of the page: what a test left behind there is put back by it. */
  afterRun?: () => void
}

export interface GlobalOptions {
  isTestRunner: false
  concurrency: number | boolean
  coverage: false
  forceExit: false
  isolation: undefined
  only: boolean
  reporters: ReporterOption[]
  destinations: string[]
  setup: (rootReporter: unknown) => Promise<void>
  /** Resolves when every reporter has written its last chunk. */
  finished: () => Promise<void>
  globalSetupPath: undefined
  shard: undefined
  sourceMaps: false
  testNamePatterns: RegExp[] | null
  testSkipPatterns: RegExp[] | null
  timeout: number
  updateSnapshots: boolean
  watch: false
  rerunFailuresFilePath: undefined
  cwd: string
  entryFile: string | undefined
  setExitCode: (code: number) => void
  processEvents: boolean
  pageEvents: PageEventTarget | null
  afterRun: (() => void) | null
}

const noReporterError = (name: string): TypeError => Object.assign(new TypeError(`The argument 'Reporter' is not a valid reporter. Received '${name}'`), { code: 'ERR_INVALID_ARG_VALUE' })

function isDestinationStream (destination: Destination): boolean {
  return typeof destination.on === 'function' && typeof destination.once === 'function' && typeof destination.emit === 'function'
}

/** Sends everything `readable` produces to `destination`, ending it unless it is `stdout` or `stderr`. */
function writeTo (readable: NodeJS.ReadableStream, destination: Destination, builtin: boolean, done: () => void): void {
  if (isDestinationStream(destination)) {
    readable.pipe(destination as unknown as NodeJS.WritableStream, builtin ? { end: false } : undefined)
    readable.once('end', done)
    return
  }
  readable.on('data', (chunk: unknown) => { destination.write(typeof chunk === 'string' ? chunk : String(chunk)) })
  readable.once('end', () => {
    if (!builtin) destination.end?.()
    done()
  })
}

/** What reads the events and yields text: a reporter function's result, or the stream that a Transform reporter is piped through. */
function applyReporter (source: NodeJS.ReadableStream, reporter: unknown): NodeJS.ReadableStream {
  if (typeof reporter === 'function') return Readable.from((reporter as ReporterFunction)(source as unknown as AsyncIterable<unknown>)) as unknown as NodeJS.ReadableStream
  return source.pipe(reporter as NodeJS.ReadWriteStream)
}

/** Where the page's error events are heard: what the options name, else the global object if it can listen, unless process events are off. */
function pageEventTarget (options: TestRunnerOptions): PageEventTarget | null {
  if (options.pageEvents !== undefined) return options.pageEvents === false ? null : options.pageEvents
  if (options.processEvents === false) return null
  const ambient = globalThis as unknown as Partial<PageEventTarget>
  return typeof ambient.addEventListener === 'function' && typeof ambient.removeEventListener === 'function' ? ambient as PageEventTarget : null
}

/** The harness's options with every default Node's `parseCommandLine` would give a run started without flags. */
export function createGlobalOptions (options: TestRunnerOptions = {}): GlobalOptions {
  const reporters = options.reporters ?? [{ reporter: 'spec', destination: 'stdout' }]
  const pending: Array<Promise<void>> = []

  const setup = reporterScope().bind(async (rootReporter: NodeJS.ReadableStream): Promise<void> => {
    colors.refresh()
    const scope = reporterScope()
    scope.reporters = []
    for (const { reporter: wanted, destination: where = 'stdout' } of reporters) {
      const destination: Destination = where === 'stdout' ? globalThis.process.stdout as unknown as Destination : where === 'stderr' ? globalThis.process.stderr as unknown as Destination : where
      let reporter: unknown = typeof wanted === 'string' ? builtinReporters[wanted] : wanted
      if (reporter === undefined) throw noReporterError(String(wanted))
      // A class of reporters (a stream's constructor) is instantiated; a function is called with the events.
      const proto = (reporter as { prototype?: object } | undefined)?.prototype
      if (typeof proto === 'object' && proto !== null && Object.getOwnPropertyDescriptor(proto, 'constructor') !== undefined) {
        reporter = new (reporter as new () => unknown)()
      }
      const { promise, resolve } = withResolvers()
      pending.push(promise)
      writeTo(applyReporter(rootReporter, reporter), destination, where === 'stdout' || where === 'stderr', resolve)
      scope.reporters.push({ reporter, destination })
    }
  })

  return {
    isTestRunner: false,
    concurrency: options.concurrency ?? 1,
    coverage: false,
    forceExit: false,
    isolation: undefined,
    only: options.only ?? false,
    reporters,
    destinations: reporters.map((entry) => typeof entry.destination === 'string' ? entry.destination : 'stdout'),
    setup: setup as unknown as GlobalOptions['setup'],
    finished: async () => { await Promise.all(pending) },
    globalSetupPath: undefined,
    shard: undefined,
    sourceMaps: false,
    testNamePatterns: options.testNamePatterns ?? null,
    testSkipPatterns: options.testSkipPatterns ?? null,
    timeout: options.timeout ?? Infinity,
    updateSnapshots: options.updateSnapshots ?? (globalThis.process.execArgv ?? []).includes('--test-update-snapshots'),
    watch: false,
    rerunFailuresFilePath: undefined,
    cwd: options.cwd ?? globalThis.process.cwd(),
    entryFile: options.entryFile,
    setExitCode: options.setExitCode ?? ((code: number): void => { globalThis.process.exitCode = code }),
    processEvents: options.processEvents ?? true,
    pageEvents: pageEventTarget(options),
    afterRun: options.afterRun ?? null
  }
}
