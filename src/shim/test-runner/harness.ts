// The harness (Node's `internal/test_runner/harness`): the root test, the functions an app calls to declare tests
// (`test`, `suite`, the four hooks), and the build phase that waits for every `describe` body to run before any test
// starts. The root and everything that listens to `process` are made the first time one of those functions is
// called, never when the module is evaluated, since the shared runtime evaluates every module of a build at start.
//
// Node ends a run when its event loop empties (`beforeExit`). A page's never does, so a run ends when every test
// declared so far has settled and nothing made since the first test is pending (the timers, immediates and handles
// `process.getActiveResourcesInfo()` lists); `beforeExit`, where the runtime emits it, ends it the same way.

import { createHook, executionAsyncId } from 'async_hooks'
import { untracked } from '../polyfills/async-hooks-registry.js'
import { clearTimeout, setTimeout } from './real-timers.js'
import { kCancelledByParent } from './constants.js'
import { ERR_TEST_FAILURE } from './errors.js'
import { getCallerLocation } from './caller-location.js'
import { importFrom } from './load.js'
import { createGlobalOptions, type GlobalOptions, type TestRunnerOptions } from './options.js'
import { Suite, Test, testResources } from './test.js'
import { type TestsStream } from './tests-stream.js'
import { pinName, reportedFile, reporterScope, withResolvers } from './utils.js'
import { validateFunction } from './validators.js'

const kGenericUserError = 1

export interface Harness {
  /** The root test, made on first use. */
  readonly root: Test
  readonly reporter: TestsStream
  readonly test: TestFunction
  readonly it: TestFunction
  readonly suite: TestFunction
  readonly describe: TestFunction
  readonly before: HookFunction
  readonly after: HookFunction
  readonly beforeEach: HookFunction
  readonly afterEach: HookFunction
  /** Ends the run now, as the empty event loop ends Node's: root hooks run, unfinished tests are cancelled, the summary is reported. */
  teardown: () => Promise<void>
  /** Whether a test was declared, so that there is a run to finish. */
  started: () => boolean
  /** Resolves once the run has ended and every reporter has written its last chunk. */
  finished: () => Promise<void>
}

/** What a test or suite is given: its context, and a `done` callback when it declares a second parameter. */
type TestBody = (context: any, done: any) => unknown
type TestOptions = Record<string, unknown>
type Declare = (name?: string | TestBody | TestOptions, options?: TestOptions | TestBody, fn?: TestBody) => Promise<void>
type TestFunction = Declare & { skip: Declare, todo: Declare, only: Declare }
type HookFunction = (fn: TestBody, options?: TestOptions) => void

/** Everything the root's tests share: the options, the counters the summary prints, the build phase and the way a run ends. */
function createTestTree (rootTestOptions: object, globalOptions: GlobalOptions): { root: Test, harness: any } {
  const buildPhaseDeferred = withResolvers()
  const isFilteringByName = globalOptions.testNamePatterns || globalOptions.testSkipPatterns
  // The process through a local: a bundler's define of `globalThis.process.env` would match one optional chain from
  // `globalThis` and drop its `?.` (util-debuglog.ts).
  const current = globalThis.process as { env?: Record<string, string | undefined> } | undefined
  const isFilteringByOnly = (globalOptions.isolation === 'process' || current?.env?.NODE_TEST_CONTEXT)
    ? globalOptions.only
    : true
  const harness: any = {
    __proto__: null,
    buildPromise: buildPhaseDeferred.promise,
    buildSuites: [],
    isWaitingForBuildPhase: false,
    watching: false,
    config: globalOptions,
    // A page collects no coverage.
    coverage: () => null,
    resetCounters () {
      harness.counters = {
        __proto__: null,
        tests: 0,
        failed: 0,
        passed: 0,
        cancelled: 0,
        skipped: 0,
        todo: 0,
        topLevel: 0,
        suites: 0
      }
    },
    success: true,
    counters: null,
    teardown: null,
    settled: null,
    snapshotManager: null,
    previousRuns: null,
    isFilteringByName,
    isFilteringByOnly,
    bootstrapPromise: Promise.resolve(),
    ended: withResolvers(),
    async waitForBuildPhase () {
      if (harness.buildSuites.length > 0) {
        await Promise.all(harness.buildSuites)
      }

      buildPhaseDeferred.resolve()
    }
  }

  harness.resetCounters()
  const root = new Test({
    __proto__: null,
    ...rootTestOptions,
    harness,
    name: '<root>'
  })
  setupProcessState(root, globalOptions, harness)
  root.startTime = globalThis.process.hrtime.bigint()
  return { root, harness }
}

/** Where an error came from, as far as the page can tell. */
export interface ErrorOrigin {
  /** The test the callback that returned just before the error was reported belongs to (none when it belongs to no test), or nothing when no callback did. */
  ended: () => { test: Test | undefined } | undefined
  /** True for an event of the page itself (`error`, `unhandledrejection`), which the page reports by itself whatever the runner does. */
  fromPage: boolean
}

/** The tests that are running, the innermost of each branch: started, not finished, with no running subtest. */
function runningTests (root: Test): Test[] {
  const found: Test[] = []
  const walk = (parent: Test): void => {
    let deeper = false
    for (const subtest of parent.subtests as Test[]) {
      if (subtest.startTime === null || subtest.finished) continue
      deeper = true
      walk(subtest)
    }
    if (!deeper && parent !== root) found.push(parent)
  }
  walk(root)
  return found
}

/**
 * The handler for an uncaught exception or an unhandled rejection: it fails the test that the error came from,
 * or says so in a diagnostic when the test has already ended or the error came from no test.
 *
 * Node finds the test by the async id the error was raised under. A page raises a timer's throw once the callback has
 * returned, so the id is the callback's only through `origin.ended`; a rejection carries no id at all, and is charged to
 * the test that is running (several running at once: a diagnostic, since none can be told from another).
 */
export function createProcessEventHandler (eventName: string, rootTest: Test, origin: ErrorOrigin): (err: unknown) => void {
  const report = (msg: string): void => {
    rootTest.diagnostic(msg)
    rootTest.harness.success = false
    rootTest.config.setExitCode(kGenericUserError)
  }

  return (err) => {
    if (rootTest.harness.bootstrapPromise) {
      // Something went wrong during the asynchronous part of starting the runner. It is not set up, so all that is left is to throw.
      if (origin.fromPage) return
      throw err
    }

    // With the context carrier in the build, the error is looked up in the context it came from.
    const carrier = (globalThis as { $oc$?: { inFailureFrame?: <R>(reason: unknown, fn: () => R) => R } }).$oc$
    let test: Test | undefined = testResources.get(executionAsyncId()) ??
      carrier?.inFailureFrame?.(err, () => testResources.get(executionAsyncId()))
    if (test === undefined) {
      const ended = origin.ended()
      if (ended !== undefined) {
        test = ended.test
      } else if (origin.fromPage) {
        const running = runningTests(rootTest)
        if (running.length > 1) {
          report('Error: A resource generated asynchronous activity while ' +
            `${String(running.length)} tests were running, so the runner cannot tell which one it came from. ` +
            `This activity created the error "${String(err)}" which triggered an ${eventName} event, caught by the test runner.`)
          return
        }
        test = running[0]
      }
    }

    // An error from a reporter is thrown, not charged to a test.
    if (test === reporterScope()) {
      if (origin.fromPage) return
      throw err
    }

    // An error from a test that has ended, a hook, or no test at all is a top-level diagnostic.
    if (!test || test.finished || test.hookType) {
      let msg: string

      if (test) {
        const name = test.hookType ? `Test hook "${String(test.hookType)}"` : `Test "${String(test.name)}"`
        let locInfo = ''
        if (test.loc) {
          const relPath = reportedFile(rootTest.config.cwd, test.loc.file)
          locInfo = ` at ${relPath}:${String(test.loc.line)}:${String(test.loc.column)}`
        }

        msg = `Error: ${name}${locInfo} generated asynchronous ` +
          'activity after the test ended. This activity created the error ' +
          `"${String(err)}" and would have caused the test to fail, but instead ` +
          `triggered an ${eventName} event.`
      } else {
        msg = 'Error: A resource generated asynchronous activity after ' +
          `the test ended. This activity created the error "${String(err)}" which ` +
          `triggered an ${eventName} event, caught by the test runner.`
      }

      report(msg)
      return
    }

    test.fail(new ERR_TEST_FAILURE(err, eventName))
    test.abortController.abort()
  }
}

function forgetResources (test: Test): void {
  testResources.delete(test.asyncId())
  for (const subtest of test.subtests) forgetResources(subtest)
  for (const kind of ['before', 'after', 'beforeEach', 'afterEach']) {
    for (const hook of test.hooks[kind]) testResources.delete(hook.asyncId())
  }
}

/** What a page's `error` event carries as the error: the thrown value, or an error made of its message when the page withholds it (a script of another origin). */
function errorOfEvent (event: { error?: unknown, message?: unknown }): unknown {
  return event.error ?? new Error(typeof event.message === 'string' && event.message !== '' ? event.message : 'Script error.')
}

function setupProcessState (root: Test, globalOptions: GlobalOptions, harness: any): void {
  // The test the callback that returned last belongs to. A page reports what a timer threw once its callback has
  // returned, and the hook's `destroy` has forgotten the callback by then, so `after` takes the test while the
  // callback is still known and keeps it until the next microtask checkpoint, which comes after the report.
  // The reaction is scheduled `untracked`: while a hook is enabled a `then` is a resource of its own, whose `after`
  // would schedule another, for ever, and a `queueMicrotask` would be one more callback for this hook to see.
  let lastEnded: { test: Test | undefined } | undefined
  // The timers and immediates that code outside every test made while the run was on, by async id. Only a page's run
  // asks: there they are the app's own, and no event loop ever empties to end a run they would hold.
  const onPage = globalOptions.pageEvents !== null && typeof (globalThis as { document?: unknown }).document === 'object'
  const appTimers = new Map<number, { kind: string, resource: { hasRef?: () => boolean } }>()
  const hook = createHook({
    init (asyncId: number, type: string, triggerAsyncId: number, resource: unknown) {
      if (resource instanceof Test) {
        testResources.set(asyncId, resource)
        return
      }

      const parent = testResources.get(triggerAsyncId)

      if (parent !== undefined) {
        testResources.set(asyncId, parent)
      } else if (onPage && (type === 'Timeout' || type === 'Immediate')) {
        appTimers.set(asyncId, { kind: type, resource: resource as { hasRef?: () => boolean } })
      }
    },
    after (asyncId: number) {
      const ended = { test: testResources.get(asyncId) as Test | undefined }
      lastEnded = ended
      untracked(() => { void Promise.resolve().then(() => { if (lastEnded === ended) lastEnded = undefined }) })
    },
    destroy (asyncId: number) {
      testResources.delete(asyncId)
      appTimers.delete(asyncId)
    }
  } as never)

  hook.enable()

  const ended = (): { test: Test | undefined } | undefined => lastEnded
  const exceptionHandler = createProcessEventHandler('uncaughtException', root, { ended, fromPage: false })
  const rejectionHandler = createProcessEventHandler('unhandledRejection', root, { ended, fromPage: false })
  // What a timer throws and a promise leaves unhandled reaches the page as an event, not `process`. The handlers
  // leave the event as it is, so the console and the page's own listeners still see the error.
  const pageException = createProcessEventHandler('uncaughtException', root, { ended, fromPage: true })
  const pageRejection = createProcessEventHandler('unhandledRejection', root, { ended, fromPage: true })
  const onPageError = (event: { error?: unknown, message?: unknown }): void => { pageException(errorOfEvent(event)) }
  const onPageRejection = (event: { reason?: unknown }): void => { pageRejection(event.reason) }
  const pageEvents = globalOptions.pageEvents

  let ending: Promise<void> | undefined
  const exitHandler = (kill?: unknown): Promise<void> => {
    ending ??= (async () => {
      if (root.subtests.length === 0 && (root.hooks.before.length > 0 || root.hooks.after.length > 0)) {
        // Run global before/after hooks in case there are no tests
        await root.run()
      }

      if (kill !== true && root.subtestsPromise !== null) {
        // Wait for all subtests to finish. Node holds a timer so the process
        // stays alive meanwhile; a page needs none.
        await root.subtestsPromise.promise
      }

      root.postRun(new ERR_TEST_FAILURE(
        'Promise resolution is still pending but the event loop has already resolved',
        kCancelledByParent
      ))

      try {
        if (harness.globalTeardownFunction) {
          await harness.globalTeardownFunction()
          harness.globalTeardownFunction = null
        }

        // Before the hook comes off, so a timer a test mocked is put back under the hook's wrapper and the wrapper then goes too.
        globalOptions.afterRun?.()
      } finally {
        hook.disable()
        if (globalOptions.processEvents) {
          globalThis.process.removeListener('uncaughtException', exceptionHandler)
          globalThis.process.removeListener('unhandledRejection', rejectionHandler)
          globalThis.process.removeListener('beforeExit', exitHandler)
        }
        pageEvents?.removeEventListener('error', onPageError)
        pageEvents?.removeEventListener('unhandledrejection', onPageRejection)
        forgetResources(root)
        harness.ended.resolve()
      }
    })()
    return ending
  }

  if (globalOptions.processEvents) {
    globalThis.process.on('uncaughtException', exceptionHandler)
    globalThis.process.on('unhandledRejection', rejectionHandler)
    globalThis.process.on('beforeExit', exitHandler)
  }
  pageEvents?.addEventListener('error', onPageError)
  pageEvents?.addEventListener('unhandledrejection', onPageRejection)

  // What was pending before the first test is the app's and does not hold the run.
  const count = (): Map<string, number> => {
    const counts = new Map<string, number>()
    for (const kind of globalOptions.activeResources?.() ?? []) counts.set(kind, (counts.get(kind) ?? 0) + 1)
    return counts
  }
  const before = count()
  const busy = (): boolean => {
    const counts = count()
    for (const { kind, resource } of appTimers.values()) {
      if (resource.hasRef?.() !== false) counts.set(kind, (counts.get(kind) ?? 0) - 1)
    }
    return [...counts].some(([kind, many]) => many > (before.get(kind) ?? 0))
  }

  // Every test has settled: end the run once no other test is running and nothing is pending.
  let exitTimer: unknown
  harness.settled = (): void => {
    if (exitTimer !== undefined) clearTimeout(exitTimer as number)
    let wait = 0
    const check = (): void => {
      exitTimer = undefined
      // A test declared meanwhile settles again when it ends.
      if (root.waitingOn <= root.subtests.length) return
      if (!globalOptions.forceExit && busy()) {
        wait = Math.min(Math.max(wait * 2, 1), 50)
        schedule()
        return
      }
      void exitHandler(false).then(async () => {
        if (!globalOptions.forceExit) return
        await globalOptions.finished()
        globalOptions.exit()
      })
    }
    const schedule = (): void => {
      exitTimer = setTimeout(check, wait)
      // Unref'd, so that the runner's own wait is not one of the things pending.
      ;(exitTimer as { unref?: () => void }).unref?.()
    }
    schedule()
  }

  harness.teardown = exitHandler
}

/** Starts a test once the runner is bootstrapped and every suite body has been built. */
export async function startSubtestAfterBootstrap (subtest: any): Promise<void> {
  if (subtest.root.harness.buildPromise) {
    if (subtest.root.harness.bootstrapPromise) {
      await subtest.root.harness.bootstrapPromise
      subtest.root.harness.bootstrapPromise = null
    }

    if (subtest.buildSuite) {
      subtest.root.harness.buildSuites.push(subtest.buildSuite)
    }

    if (!subtest.root.harness.isWaitingForBuildPhase) {
      subtest.root.harness.isWaitingForBuildPhase = true
      queueMicrotask(() => {
        void subtest.root.harness.waitForBuildPhase()
      })
    }

    await subtest.root.harness.buildPromise
    subtest.root.harness.buildPromise = null
  }

  await subtest.start()
}

/** While `run({ isolation: 'none' })` imports files, what their tests are declared into: the loader's `await`s lose the context. */
let runRoot: Test | undefined

export function setRunRoot (root: Test | undefined): void { runRoot = root }

/**
 * The declaring functions over one harness: each finds the test or suite whose function is running (by the async id
 * of the code that called it) and declares into it, else into the root, which `bootstrap` makes on first use.
 */
function declarations (bootstrap: () => Test): Pick<Harness, 'test' | 'suite' | 'before' | 'after' | 'beforeEach' | 'afterEach'> {
  function runInParentContext (Factory: typeof Test): TestFunction {
    function run (name: unknown, options: unknown, fn: unknown, overrides: object): Promise<void> {
      const parent = testResources.get(executionAsyncId()) || runRoot || bootstrap()
      const subtest = parent.createSubtest(Factory, name, options, fn, overrides)
      if (parent instanceof Suite) {
        return Promise.resolve()
      }

      return startSubtestAfterBootstrap(subtest)
    }

    const test = ((name?: unknown, options?: unknown, fn?: unknown): Promise<void> => {
      const overrides = {
        __proto__: null,
        loc: getCallerLocation()
      }

      return run(name, options, fn, overrides)
    }) as TestFunction
    // Node's `test` is an arrow assigned to a constant, so it is named `test` whatever it is called here (and `suite` is one too).
    pinName(test, 'test')
    for (const keyword of ['skip', 'todo', 'only'] as const) {
      test[keyword] = (name?: unknown, options?: unknown, fn?: unknown): Promise<void> => {
        const overrides = {
          __proto__: null,
          [keyword]: true,
          loc: getCallerLocation()
        }

        return run(name, options, fn, overrides)
      }
    }
    return test
  }

  function hook (hookName: string): HookFunction {
    return (fn, options) => {
      const parent = testResources.get(executionAsyncId()) || runRoot || bootstrap()
      parent.createHook(hookName, fn, {
        __proto__: null,
        ...(options as object),
        parent,
        hookType: hookName,
        loc: getCallerLocation()
      })
    }
  }

  return {
    test: runInParentContext(Test),
    suite: runInParentContext(Suite),
    before: hook('before'),
    after: hook('after'),
    beforeEach: hook('beforeEach'),
    afterEach: hook('afterEach')
  }
}

/** `--test-global-setup`: the module's `globalSetup` runs before the first test, its `globalTeardown` when the run ends. */
async function runGlobalSetup (harness: any, options: GlobalOptions): Promise<void> {
  if (options.globalSetupPath === undefined) return
  const loaded = await importFrom(options.globalSetupPath, options.cwd) as { globalSetup?: unknown, globalTeardown?: unknown }
  if (loaded.globalTeardown) {
    validateFunction(loaded.globalTeardown, 'globalSetupModule.globalTeardown')
    harness.globalTeardownFunction = loaded.globalTeardown
  }
  if (loaded.globalSetup) {
    validateFunction(loaded.globalSetup, 'globalSetupModule.globalSetup')
    await (loaded.globalSetup as () => unknown)()
  }
}

/** A harness of its own: a fresh root, reporters and counters per call, so a test of the runner needs no module-cache tricks. */
export function createHarness (given: TestRunnerOptions | (() => TestRunnerOptions) = {}): Harness {
  let options: TestRunnerOptions = {}
  let root: Test | undefined
  let globalOptions: GlobalOptions | undefined
  let setupDone: Promise<void> = Promise.resolve()

  function bootstrap (): Test {
    if (root === undefined) {
      options = typeof given === 'function' ? given() : given
      const entryFile = options.entryFile ?? globalThis.process.argv?.[1]
      globalOptions = createGlobalOptions({ ...options, entryFile: entryFile as string })
      const rootTestOptions = {
        __proto__: null,
        entryFile,
        loc: entryFile ? [1, 1, entryFile] : undefined,
        concurrency: globalOptions.concurrency,
        ...options.rootOptions
      }
      const tree = createTestTree(rootTestOptions, globalOptions)
      root = tree.root
      const harness = tree.harness
      if (options.reportsExitCode !== false) {
        root.reporter.on('test:summary', (data: { success: boolean }) => {
          if (!data.success) (globalOptions as GlobalOptions).setExitCode(kGenericUserError)
        })
      }
      setupDone = globalOptions.setup(root.reporter)
      harness.bootstrapPromise = Promise.all([harness.bootstrapPromise, setupDone, runGlobalSetup(harness, globalOptions)]).then(() => undefined)
    }
    return root
  }

  const api = declarations(bootstrap)

  return {
    ...api,
    it: api.test,
    describe: api.suite,
    get root () { return bootstrap() },
    get reporter () { return bootstrap().reporter },
    async teardown () { await (bootstrap().harness.teardown as () => Promise<void>)() },
    started: () => root !== undefined,
    async finished () {
      await (bootstrap().harness.ended.promise as Promise<void>)
      await setupDone
      await (globalOptions as GlobalOptions).finished()
    }
  }
}

const afterDefaultRun: Array<() => void> = []

/** Asks the harness `node:test` itself uses to call `callback` once, when its run has ended. */
export function onDefaultRunEnd (callback: () => void): void {
  afterDefaultRun.push(callback)
}

/** The harness `node:test` itself uses: made on first call, reporting with `spec` to `process.stdout`. */
let defaultOptions: TestRunnerOptions = { commandLine: true }

/** Configures the harness `node:test` itself uses, before its first test is declared. */
export function setDefaultOptions (options: TestRunnerOptions): void { defaultOptions = options }

export const defaultHarness: Harness = createHarness(() => ({
  ...defaultOptions,
  afterRun: () => { for (const callback of afterDefaultRun.splice(0)) callback() }
}))
export const { test, suite, before, after, beforeEach, afterEach } = defaultHarness
