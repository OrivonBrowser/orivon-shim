// The harness (Node's `internal/test_runner/harness`): the root test, the functions an app calls to declare tests
// (`test`, `suite`, the four hooks), and the build phase that waits for every `describe` body to run before any test
// starts. The root and everything that listens to `process` are made the first time one of those functions is
// called, never when the module is evaluated, since the shared runtime evaluates every module of a build at start.
//
// Node ends a run when its event loop empties (`beforeExit`). A page's never does, so a run ends when every test
// declared so far has settled and one timer tick has passed without another being declared; `beforeExit`, where the
// runtime emits it, ends it the same way.

import { createHook, executionAsyncId } from 'async_hooks'
import { relative } from 'path/posix'
import { clearTimeout, setTimeout } from './real-timers.js'
import { kCancelledByParent } from './constants.js'
import { ERR_TEST_FAILURE } from './errors.js'
import { getCallerLocation } from './caller-location.js'
import { createGlobalOptions, type GlobalOptions, type TestRunnerOptions } from './options.js'
import { Suite, Test, testResources } from './test.js'
import { type TestsStream } from './tests-stream.js'
import { pinName, reporterScope, withResolvers } from './utils.js'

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
  const isFilteringByOnly = (globalOptions.isolation === 'process' || globalThis.process?.env?.NODE_TEST_CONTEXT)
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

/**
 * The handler for an uncaught exception or an unhandled rejection: it fails the test that the error came from,
 * or says so in a diagnostic when the test has already ended or the error came from no test.
 */
export function createProcessEventHandler (eventName: string, rootTest: Test): (err: unknown) => void {
  return (err) => {
    if (rootTest.harness.bootstrapPromise) {
      // Something went wrong during the asynchronous part of starting the runner. It is not set up, so all that is left is to throw.
      throw err
    }

    const test = testResources.get(executionAsyncId())

    // An error from a reporter is thrown, not charged to a test.
    if (test === reporterScope()) {
      throw err
    }

    // An error from a test that has ended, a hook, or no test at all is a top-level diagnostic.
    if (!test || test.finished || test.hookType) {
      let msg: string

      if (test) {
        const name = test.hookType ? `Test hook "${String(test.hookType)}"` : `Test "${String(test.name)}"`
        let locInfo = ''
        if (test.loc) {
          const relPath = relative(rootTest.config.cwd, test.loc.file)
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

      rootTest.diagnostic(msg)
      rootTest.harness.success = false
      rootTest.config.setExitCode(kGenericUserError)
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

function setupProcessState (root: Test, globalOptions: GlobalOptions, harness: any): void {
  const hook = createHook({
    init (asyncId: number, _type: string, triggerAsyncId: number, resource: unknown) {
      if (resource instanceof Test) {
        testResources.set(asyncId, resource)
        return
      }

      const parent = testResources.get(triggerAsyncId)

      if (parent !== undefined) {
        testResources.set(asyncId, parent)
      }
    },
    destroy (asyncId: number) {
      testResources.delete(asyncId)
    }
  } as never)

  hook.enable()

  const exceptionHandler = createProcessEventHandler('uncaughtException', root)
  const rejectionHandler = createProcessEventHandler('unhandledRejection', root)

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

      hook.disable()
      if (globalOptions.processEvents) {
        globalThis.process.removeListener('uncaughtException', exceptionHandler)
        globalThis.process.removeListener('unhandledRejection', rejectionHandler)
        globalThis.process.removeListener('beforeExit', exitHandler)
      }
      forgetResources(root)
      harness.ended.resolve()
    })()
    return ending
  }

  if (globalOptions.processEvents) {
    globalThis.process.on('uncaughtException', exceptionHandler)
    globalThis.process.on('unhandledRejection', rejectionHandler)
    globalThis.process.on('beforeExit', exitHandler)
  }

  // Every test has settled: end the run once no other test has been declared in the next tick.
  let exitTimer: unknown
  harness.settled = (): void => {
    if (exitTimer !== undefined) clearTimeout(exitTimer as number)
    exitTimer = setTimeout(() => {
      exitTimer = undefined
      if (root.waitingOn > root.subtests.length) void exitHandler(false)
    }, 0)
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

/**
 * The declaring functions over one harness: each finds the test or suite whose function is running (by the async id
 * of the code that called it) and declares into it, else into the root, which `bootstrap` makes on first use.
 */
function declarations (bootstrap: () => Test): Pick<Harness, 'test' | 'suite' | 'before' | 'after' | 'beforeEach' | 'afterEach'> {
  function runInParentContext (Factory: typeof Test): TestFunction {
    function run (name: unknown, options: unknown, fn: unknown, overrides: object): Promise<void> {
      const parent = testResources.get(executionAsyncId()) || bootstrap()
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
      const parent = testResources.get(executionAsyncId()) || bootstrap()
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

/** A harness of its own: a fresh root, reporters and counters per call, so a test of the runner needs no module-cache tricks. */
export function createHarness (options: TestRunnerOptions = {}): Harness {
  let root: Test | undefined
  let globalOptions: GlobalOptions | undefined
  let setupDone: Promise<void> = Promise.resolve()

  function bootstrap (): Test {
    if (root === undefined) {
      const entryFile = options.entryFile ?? globalThis.process.argv?.[1]
      globalOptions = createGlobalOptions({ ...options, entryFile: entryFile as string })
      const rootTestOptions = {
        __proto__: null,
        entryFile,
        loc: entryFile ? [1, 1, entryFile] : undefined,
        concurrency: globalOptions.concurrency
      }
      const tree = createTestTree(rootTestOptions, globalOptions)
      root = tree.root
      const harness = tree.harness
      root.reporter.on('test:summary', (data: { success: boolean }) => {
        if (!data.success) (globalOptions as GlobalOptions).setExitCode(kGenericUserError)
      })
      setupDone = globalOptions.setup(root.reporter)
      harness.bootstrapPromise = Promise.all([harness.bootstrapPromise, setupDone]).then(() => undefined)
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
    async finished () {
      await (bootstrap().harness.ended.promise as Promise<void>)
      await setupDone
      await (globalOptions as GlobalOptions).finished()
    }
  }
}

/** The harness `node:test` itself uses: made on first call, reporting with `spec` to `process.stdout`. */
export const defaultHarness: Harness = createHarness()
export const { test, suite, before, after, beforeEach, afterEach } = defaultHarness
