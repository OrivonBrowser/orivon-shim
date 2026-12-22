// What a run of the harness is configured with, and how its events reach a reporter and the reporter's output reaches
// its destination. `node:test` itself reads Node's `--test-*` flags (flags.ts); a harness made by `createHarness` takes
// them from the object it is created with. The default is the `spec` reporter on `process.stdout`.

import { createWriteStream } from 'fs'
import { resolve } from 'path/posix'
import { PassThrough, Readable } from 'stream'
import { convertStringToRegExp, readTestFlags, type TestFlags } from './flags.js'
import { importFrom } from './load.js'
import { invalidArgValue } from './validators.js'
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
  /** `stdout`, `stderr`, the path of a file, or an object with `write`. Defaults to `stdout`. */
  destination?: string | Destination
  /** A name that is not a built-in reporter is a module to import, as `--test-reporter` names one. */
  load?: boolean
}

/** What a page's `error` and `unhandledrejection` events are heard on: the global object of a page or a Worker, or a stand-in. */
export interface PageEventTarget {
  addEventListener: (type: string, listener: (event: any) => void) => void
  removeEventListener: (type: string, listener: (event: any) => void) => void
}

export interface TestRunnerOptions {
  /** Read `--test-*` flags from `process.execArgv` and `NODE_OPTIONS` for every option left out, as `node` does. */
  commandLine?: boolean
  /** A module whose `globalSetup` runs before the tests and `globalTeardown` after (`--test-global-setup`). */
  globalSetupPath?: string
  /** End the run when the tests have, whatever is still pending, and exit the process (`--test-force-exit`). */
  forceExit?: boolean
  /** Turns on `mock.module` (`--experimental-test-module-mocks`). */
  moduleMocks?: boolean
  /** What is pending, which the run waits out before it ends. Default: `process.getActiveResourcesInfo()`, where process events are on. */
  activeResources?: (() => string[]) | false
  /** What `forceExit` calls once the reporters have written. Default `process.exit()`. */
  exit?: () => void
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
  /** What the root test is made with: `run()`'s `concurrency`, `timeout` and `signal`. */
  rootOptions?: { concurrency?: number | boolean | undefined, timeout?: number | undefined, signal?: AbortSignal | undefined }
  /** Whether a failed run sets the exit code (Node's `run()` leaves it). Default true. */
  reportsExitCode?: boolean
  /** Called once when the run has ended and its summary is reported, before the harness lets go of the page: what a test left behind there is put back by it. */
  afterRun?: () => void
}

export interface GlobalOptions {
  isTestRunner: false
  concurrency: number | boolean
  coverage: false
  forceExit: boolean
  isolation: undefined
  only: boolean
  reporters: ReporterOption[]
  destinations: string[]
  setup: (rootReporter: unknown) => Promise<void>
  /** Resolves when every reporter has written its last chunk. */
  finished: () => Promise<void>
  globalSetupPath: string | undefined
  activeResources: (() => string[]) | null
  exit: () => void
  moduleMocks: boolean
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

/**
 * What reads the events and yields text: a reporter function's result, or the stream that a Transform reporter is piped
 * through. Each reporter reads a copy of the events of its own, as Node's `compose` gives it: two iterators over one
 * stream would share them out.
 */
function applyReporter (source: NodeJS.ReadableStream, reporter: unknown): NodeJS.ReadableStream {
  const copy = source.pipe(new PassThrough({ objectMode: true }) as unknown as NodeJS.ReadWriteStream)
  if (typeof reporter === 'function') return Readable.from((reporter as ReporterFunction)(copy as unknown as AsyncIterable<unknown>)) as unknown as NodeJS.ReadableStream
  return copy.pipe(reporter as NodeJS.ReadWriteStream)
}

/** Where the page's error events are heard: what the options name, else the global object if it can listen, unless process events are off. */
function pageEventTarget (options: TestRunnerOptions): PageEventTarget | null {
  if (options.pageEvents !== undefined) return options.pageEvents === false ? null : options.pageEvents
  if (options.processEvents === false) return null
  const ambient = globalThis as unknown as Partial<PageEventTarget>
  return typeof ambient.addEventListener === 'function' && typeof ambient.removeEventListener === 'function' ? ambient as PageEventTarget : null
}

/** `process.getActiveResourcesInfo`, where the harness listens to the process and it has one. */
function activeResourcesOf (options: TestRunnerOptions): (() => string[]) | null {
  if (options.activeResources !== undefined) return options.activeResources === false ? null : options.activeResources
  const process = globalThis.process as { getActiveResourcesInfo?: () => string[] } | undefined
  if (options.processEvents === false || typeof process?.getActiveResourcesInfo !== 'function') return null
  return () => (process.getActiveResourcesInfo as () => string[])()
}

/** `--test-reporter` and `--test-reporter-destination`, paired as Node pairs them. */
function reportersOfFlags (flags: TestFlags): ReporterOption[] {
  const names = [...flags.reporters]
  const destinations = [...flags.destinations]
  if (names.length === 0 && destinations.length === 0) names.push('spec')
  if (names.length === 1 && destinations.length === 0) destinations.push('stdout')
  if (names.length !== destinations.length) {
    throw invalidArgValue('--test-reporter', names, "must match the number of specified '--test-reporter-destination'")
  }
  return names.map((reporter, i) => ({ reporter, destination: destinations[i] as string, load: true }))
}

function destinationOf (where: string | Destination): Destination {
  if (where === 'stdout') return globalThis.process.stdout as unknown as Destination
  if (where === 'stderr') return globalThis.process.stderr as unknown as Destination
  return typeof where === 'string' ? createWriteStream(where, { flush: true } as never) as unknown as Destination : where
}

/** A reporter as Node loads it: a built-in one by name, else the module's default export; a class is made an instance. */
async function reporterOf (entry: ReporterOption, cwd: string): Promise<unknown> {
  let reporter: any = typeof entry.reporter === 'string' ? builtinReporters[entry.reporter] : entry.reporter
  if (reporter === undefined && entry.load === true) reporter = await importFrom(entry.reporter as string, cwd)
  if (reporter?.default) reporter = reporter.default
  const proto = (reporter as { prototype?: object } | undefined)?.prototype
  if (typeof proto === 'object' && proto !== null && Object.getOwnPropertyDescriptor(proto, 'constructor') !== undefined) {
    reporter = new (reporter as new () => unknown)()
  }
  if (!reporter) throw noReporterError(String(entry.reporter))
  return reporter
}

/** The harness's options with every default Node's `parseCommandLine` gives a run, from its flags where they are read. */
export function createGlobalOptions (options: TestRunnerOptions = {}): GlobalOptions {
  const flags = options.commandLine === true ? readTestFlags(globalThis.process) : undefined
  const reporters = options.reporters ?? (flags === undefined ? [{ reporter: 'spec', destination: 'stdout' }] : reportersOfFlags(flags))
  const patterns = (given: RegExp[] | null | undefined, text: string[] | undefined, name: string): RegExp[] | null =>
    given !== undefined ? given : text !== undefined && text.length > 0 ? text.map((one) => convertStringToRegExp(one, name)) : null
  const cwd = options.cwd ?? globalThis.process.cwd()
  const pending: Array<Promise<void>> = []

  const setup = reporterScope().bind(async (rootReporter: NodeJS.ReadableStream): Promise<void> => {
    colors.refresh()
    const scope = reporterScope()
    scope.reporters = []
    const ready: unknown[] = []
    // A built-in reporter is attached before anything is awaited: only a module of the app's takes a turn to load.
    const loaded = reporters.every((entry) => typeof entry.reporter !== 'string' || builtinReporters[entry.reporter] !== undefined)
      ? null
      : await Promise.all(reporters.map(async (entry) => await reporterOf(entry, cwd)))
    for (let i = 0; i < reporters.length; i++) {
      const entry = reporters[i] as ReporterOption
      const { destination: where = 'stdout' } = entry
      let reporter = loaded?.[i] as any
      if (loaded === null) {
        reporter = typeof entry.reporter === 'string' ? builtinReporters[entry.reporter] : entry.reporter
        const proto = (reporter as { prototype?: object } | undefined)?.prototype
        if (reporter === undefined) throw noReporterError(String(entry.reporter))
        if (typeof proto === 'object' && proto !== null && Object.getOwnPropertyDescriptor(proto, 'constructor') !== undefined) {
          reporter = new (reporter as new () => unknown)()
        }
      }
      ready.push(reporter)
      const destination = destinationOf(where)
      const { promise, resolve: done } = withResolvers()
      pending.push(promise)
      writeTo(applyReporter(rootReporter, reporter), destination, where === 'stdout' || where === 'stderr', done as () => void)
      scope.reporters.push({ reporter, destination })
    }
  })

  return {
    isTestRunner: false,
    // A plain `node file.js` runs one test at a time whatever `--test-concurrency` says.
    concurrency: options.concurrency ?? 1,
    coverage: false,
    forceExit: options.forceExit ?? flags?.forceExit ?? false,
    isolation: undefined,
    only: options.only ?? flags?.only ?? false,
    reporters,
    destinations: reporters.map((entry) => typeof entry.destination === 'string' ? entry.destination : 'stdout'),
    setup: setup as unknown as GlobalOptions['setup'],
    finished: async () => { await Promise.all(pending) },
    globalSetupPath: options.globalSetupPath ?? (flags?.globalSetup === undefined ? undefined : resolve(cwd, flags.globalSetup)),
    activeResources: activeResourcesOf(options),
    exit: options.exit ?? ((): void => { (globalThis.process as unknown as { exit: () => void }).exit() }),
    moduleMocks: options.moduleMocks ?? flags?.moduleMocks ?? false,
    shard: undefined,
    sourceMaps: false,
    testNamePatterns: patterns(options.testNamePatterns, flags?.namePatterns, '--test-name-pattern'),
    testSkipPatterns: patterns(options.testSkipPatterns, flags?.skipPatterns, '--test-skip-pattern'),
    timeout: options.timeout ?? (flags !== undefined && flags.timeout > 0 ? flags.timeout : Infinity),
    updateSnapshots: options.updateSnapshots ?? (flags?.updateSnapshots ?? (globalThis.process.execArgv ?? []).includes('--test-update-snapshots')),
    watch: false,
    rerunFailuresFilePath: undefined,
    cwd,
    entryFile: options.entryFile,
    setExitCode: options.setExitCode ?? ((code: number): void => { globalThis.process.exitCode = code }),
    processEvents: options.processEvents ?? true,
    pageEvents: pageEventTarget(options),
    afterRun: options.afterRun ?? null
  }
}
