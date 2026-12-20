// `Test`, `Suite`, `TestHook` and the contexts a test body is given (Node's `internal/test_runner/test`): one test
// is one `AsyncResource` that runs its function, its subtests and its hooks, decides when it may report, and reports
// its result in the order the tests were declared. The reporting rules, the hook order and the failure types are
// Node's, line for line; what a page cannot do is left out: command-line filters, source maps, coverage, rerunning
// failures and forcing the process to exit.

import { AsyncResource } from 'async_hooks'
import { availableParallelism } from 'os'
import { clearTimeout, setTimeout } from './real-timers.js'
import { fileURLToPath } from 'url'
import { types } from 'util'
import assert from 'assert'
import { getCallerLocation } from './caller-location.js'
import { MockTracker } from './mock.js'
import { lazyAssertObject } from './snapshot.js'
import {
  kAborted,
  kCallbackAndPromisePresent,
  kCancelledByParent,
  kHookFailure,
  kParentAlreadyFinished,
  kSubtestsFailed,
  kTestCodeFailure,
  kTestTimeoutFailure,
  kUnwrapErrors
} from './constants.js'
import { AbortError, ERR_TEST_FAILURE } from './errors.js'
import { TestsStream } from './tests-stream.js'
import {
  addAbortListener,
  countCompletedTest,
  createDeferredCallback,
  isTestFailureError,
  kEmptyObject,
  once as runOnce,
  pinName,
  SymbolDispose,
  withResolvers
} from './utils.js'
import {
  TIMEOUT_MAX,
  invalidArgType,
  validateAbortSignal,
  validateFunction,
  validateNumber,
  validateObject,
  validateOneOf,
  validateUint32
} from './validators.js'

export { kAborted, kCancelledByParent, kSubtestsFailed, kTestCodeFailure, kTestTimeoutFailure, kUnwrapErrors }

const hrtime = (): bigint => globalThis.process.hrtime.bigint()
const kDefaultTimeout = null
const noop = (): void => {}
const kShouldAbort = Symbol('kShouldAbort')
const kHookNames = Object.freeze(['before', 'after', 'beforeEach', 'afterEach'])
const kRunOnceOptions = { preserveReturnValue: true }

/**
 * The test each asynchronous resource belongs to, by its id. A test registers itself when it is made, and the
 * async-hooks `init` of a runtime that reports resources adds what a test starts. `executionAsyncId()` inside a
 * test's function, hook or suite body is that test's own id; after an `await` the page has no id to give.
 */
export const testResources = new Map<number, any>()

let noopTestStream: TestsStream | undefined

function stopTest (timeout: number | null, signal: AbortSignal): Promise<void> & { [Symbol.dispose]?: () => void } {
  const deferred = withResolvers()
  const abortListener = addAbortListener(signal, () => { deferred.resolve() })
  let timer: { unref?: () => unknown } | undefined
  let disposeFunction: () => void
  let promise: Promise<void> & { [Symbol.dispose]?: () => void } = deferred.promise

  if (timeout === kDefaultTimeout) {
    disposeFunction = abortListener[SymbolDispose]
  } else {
    timer = setTimeout(() => { deferred.resolve() }, timeout) as unknown as { unref?: () => unknown }
    timer.unref?.()

    promise = deferred.promise.then(() => {
      throw new ERR_TEST_FAILURE(`test timed out after ${timeout}ms`, kTestTimeoutFailure)
    })

    disposeFunction = () => {
      abortListener[SymbolDispose]()
      clearTimeout(timer as unknown as number)
    }
  }

  // orivon:locked-global -- the target is a promise the runner made, never a page global; the key is the dispose symbol, so it needs a computed name
  Object.defineProperty(promise, SymbolDispose, { value: disposeFunction, configurable: true, writable: true })
  return promise
}

function testMatchesPattern (test: any, patterns: RegExp[]): boolean {
  const matchesByNameOrParent = patterns.some((re) => re.exec(test.name) !== null) ||
    (test.parent && testMatchesPattern(test.parent, patterns))
  if (matchesByNameOrParent) return true

  const testNameWithAncestors = test.getTestNameWithAncestors().trim()

  return patterns.some((re) => re.exec(testNameWithAncestors) !== null)
}

class TestPlan {
  #waitIndefinitely = false
  #planPromise: { promise: Promise<void>, resolve: () => void, reject: (reason?: unknown) => void } | null = null
  #timeoutId: unknown = null
  expected: number
  actual: number
  wait: boolean | number | undefined

  constructor (count: unknown, options: any = kEmptyObject) {
    validateUint32(count, 'count')
    validateObject(options, 'options')
    this.expected = count
    this.actual = 0

    const { wait } = options
    if (typeof wait === 'boolean') {
      this.wait = wait
      this.#waitIndefinitely = wait
    } else if (typeof wait === 'number') {
      validateNumber(wait, 'options.wait', 0, TIMEOUT_MAX)
      this.wait = wait
    } else if (wait !== undefined) {
      throw invalidArgType('options.wait', ['boolean', 'number'], wait)
    }
  }

  #planMet (): boolean {
    return this.actual === this.expected
  }

  #createTimeout (reject: (reason?: unknown) => void): unknown {
    return setTimeout(() => {
      const err = new ERR_TEST_FAILURE(
        `plan timed out after ${String(this.wait)}ms with ${this.actual} assertions when expecting ${this.expected}`,
        kTestTimeoutFailure
      )
      reject(err)
    }, this.wait as number)
  }

  check (): Promise<void> | undefined {
    if (this.#planMet()) {
      if (this.#timeoutId) {
        clearTimeout(this.#timeoutId as number)
        this.#timeoutId = null
      }
      if (this.#planPromise) {
        const { resolve } = this.#planPromise
        resolve()
        this.#planPromise = null
      }
      return undefined
    }

    if (!this.#shouldWait()) {
      throw new ERR_TEST_FAILURE(
        `plan expected ${this.expected} assertions but received ${this.actual}`,
        kTestCodeFailure
      )
    }

    if (!this.#planPromise) {
      const { promise, resolve, reject } = withResolvers()
      this.#planPromise = { promise, resolve: () => { resolve() }, reject }

      if (!this.#waitIndefinitely) {
        this.#timeoutId = this.#createTimeout(reject)
      }
    }

    return this.#planPromise.promise
  }

  count (): void {
    this.actual++
    if (this.#planPromise) {
      this.check()
    }
  }

  #shouldWait (): boolean {
    return this.wait !== undefined && this.wait !== false
  }
}

/** The `ok` a test context carries: `assert.ok`, with Node's message when no argument is given. */
function ok (...args: unknown[]): void {
  if (args.length === 0) {
    throw Object.assign(new assert.AssertionError({ message: 'No value argument passed to `assert.ok()`', actual: undefined, expected: true, operator: '==' }), { generatedMessage: true })
  }
  assert.ok(args[0], args[1] as string | undefined)
}

export class TestContext {
  #assert: Record<string, (...args: unknown[]) => unknown> | undefined
  #test: any

  constructor (test: any) {
    this.#test = test
  }

  get signal (): AbortSignal {
    return this.#test.signal
  }

  get name (): string {
    return this.#test.name
  }

  get filePath (): string | undefined {
    return this.#test.entryFile
  }

  get fullName (): string {
    return getFullName(this.#test)
  }

  get error (): unknown {
    return this.#test.error
  }

  get passed (): boolean {
    return this.#test.passed
  }

  get attempt (): number {
    return this.#test.attempt ?? 0
  }

  diagnostic (message: string): void {
    this.#test.diagnostic(message)
  }

  plan (count: number, options: any = kEmptyObject): void {
    if (this.#test.plan !== null) {
      throw new ERR_TEST_FAILURE(
        'cannot set plan more than once',
        kTestCodeFailure
      )
    }

    this.#test.plan = new TestPlan(count, options)
  }

  get assert (): any {
    if (this.#assert === undefined) {
      const { plan } = this.#test
      const map = lazyAssertObject(this.#test.root.harness, this)
      const assertions: Record<string, (...args: unknown[]) => unknown> = { __proto__: null } as never

      this.#assert = assertions
      map.forEach((method, name) => {
        assertions[name] = (...args: unknown[]): unknown => {
          if (plan !== null) {
            plan.count()
          }
          return Reflect.apply(method, this, args)
        }
      })

      if (!map.has('ok')) {
        assertions.ok = (...args: unknown[]): void => {
          if (plan !== null) {
            plan.count()
          }
          ok(...args)
        }
      }
    }
    return this.#assert
  }

  get mock (): MockTracker {
    this.#test.mock ??= new MockTracker()
    return this.#test.mock
  }

  runOnly (value: unknown): void {
    this.#test.runOnlySubtests = !!value
  }

  skip (message?: string): void {
    this.#test.skip(message)
  }

  todo (message?: string): void {
    this.#test.todo(message)
  }

  test (name?: any, options?: any, fn?: any): Promise<void> {
    const overrides = {
      __proto__: null,
      loc: getCallerLocation()
    }

    const { plan } = this.#test
    if (plan !== null) {
      plan.count()
    }

    const subtest = this.#test.createSubtest(
      Test, name, options, fn, overrides
    )

    return subtest.start()
  }

  before (fn: any, options?: any): void {
    this.#test.createHook('before', fn, {
      __proto__: null,
      ...options,
      parent: this.#test,
      hookType: 'before',
      loc: getCallerLocation()
    })
  }

  after (fn: any, options?: any): void {
    this.#test.createHook('after', fn, {
      __proto__: null,
      ...options,
      parent: this.#test,
      hookType: 'after',
      loc: getCallerLocation()
    })
  }

  beforeEach (fn: any, options?: any): void {
    this.#test.createHook('beforeEach', fn, {
      __proto__: null,
      ...options,
      parent: this.#test,
      hookType: 'beforeEach',
      loc: getCallerLocation()
    })
  }

  afterEach (fn: any, options?: any): void {
    this.#test.createHook('afterEach', fn, {
      __proto__: null,
      ...options,
      parent: this.#test,
      hookType: 'afterEach',
      loc: getCallerLocation()
    })
  }

  waitFor (condition: unknown, options: any = kEmptyObject): Promise<unknown> {
    validateFunction(condition, 'condition')
    validateObject(options, 'options')

    const {
      interval = 50,
      timeout = 1000
    } = options

    validateNumber(interval, 'options.interval', 0, TIMEOUT_MAX)
    validateNumber(timeout, 'options.timeout', 0, TIMEOUT_MAX)

    const { promise, resolve, reject } = withResolvers<unknown>()
    const noError = Symbol('noError')
    let cause: unknown = noError
    let pollerId: unknown
    let timeoutId: unknown
    const done = (err: unknown, result?: unknown): void => {
      clearTimeout(pollerId as number)
      clearTimeout(timeoutId as number)

      if (err === noError) {
        resolve(result)
      } else {
        reject(err)
      }
    }

    timeoutId = setTimeout(() => {
      const err = new Error('waitFor() timed out')

      if (cause !== noError) {
        err.cause = cause
      }

      done(err)
    }, timeout)

    const poller = async (): Promise<void> => {
      try {
        const result = await (condition as () => unknown)()

        done(noError, result)
      } catch (err) {
        cause = err
        pollerId = setTimeout(poller, interval)
      }
    }

    void poller()
    return promise
  }
}

export class SuiteContext {
  #suite: any

  constructor (suite: any) {
    this.#suite = suite
  }

  get signal (): AbortSignal {
    return this.#suite.signal
  }

  get name (): string {
    return this.#suite.name
  }

  get filePath (): string | undefined {
    return this.#suite.entryFile
  }

  get fullName (): string {
    return getFullName(this.#suite)
  }
}

export class Test extends AsyncResource {
  reportedType = 'test'
  abortController: AbortController
  outerSignal: AbortSignal | undefined
  #reportedSubtest = false
  name: string
  parent: any
  testNumber: number
  outputSubtestCount: number
  diagnostics: string[]
  filtered: boolean
  filteredByName: boolean
  hasOnlyTests: boolean
  root: any
  harness: any
  config: any
  concurrency: number
  nesting: number
  only: boolean | undefined
  reporter: TestsStream
  runOnlySubtests: boolean
  childNumber: number
  timeout: number | null
  entryFile: string | undefined
  signal: AbortSignal
  fn: any
  mock: any
  plan: TestPlan | null
  expectedAssertions: number | undefined
  cancelled: boolean
  skipped: boolean
  isTodo: boolean
  startTime: bigint | null
  endTime: bigint | null
  passed: boolean
  error: any
  attempt: number | undefined
  passedAttempt: number | undefined
  message: string | null
  activeSubtests: number
  pendingSubtests: any[]
  readySubtests: Map<number, any>
  unfinishedSubtests: Set<any>
  subtestsPromise: any
  subtests: any[]
  waitingOn: number
  finished: boolean
  hooks: any
  loc: { line: number, column: number, file: string } | undefined
  buildPhaseFinished?: boolean
  reported?: boolean
  hookType?: string

  constructor (options: any) {
    super('Test')

    let { fn, name, parent } = options
    const { concurrency, entryFile, loc, only, timeout, todo, skip, signal, plan } = options

    if (typeof fn !== 'function') {
      fn = noop
    }

    if (typeof name !== 'string' || name === '') {
      name = fn.name || '<anonymous>'
    }

    if (!(parent instanceof Test)) {
      parent = null
    }

    this.name = name
    this.parent = parent
    this.testNumber = 0
    this.outputSubtestCount = 0
    this.diagnostics = []
    this.filtered = false
    this.filteredByName = false
    this.hasOnlyTests = false

    if (parent === null) {
      this.root = this
      this.harness = options.harness
      this.config = this.harness.config
      this.concurrency = 1
      this.nesting = 0
      this.only = this.config.only
      this.reporter = new TestsStream()
      this.runOnlySubtests = this.only as boolean
      this.childNumber = 0
      this.timeout = kDefaultTimeout
      this.entryFile = entryFile
    } else {
      const nesting = parent.parent === null ? parent.nesting : parent.nesting + 1
      const { config, isFilteringByName, isFilteringByOnly } = parent.root.harness

      this.root = parent.root
      this.harness = null
      this.config = config
      this.concurrency = parent.concurrency
      this.nesting = nesting
      this.only = only
      this.reporter = parent.reporter
      this.runOnlySubtests = false
      this.childNumber = parent.subtests.length + 1
      this.timeout = parent.timeout
      this.entryFile = parent.entryFile

      if (isFilteringByName) {
        this.filteredByName = this.willBeFilteredByName()
        if (!this.filteredByName) {
          for (let t = this.parent; t !== null && t.filteredByName; t = t.parent) {
            t.filteredByName = false
          }
        }
      }

      if (isFilteringByOnly) {
        if (this.only) {
          // If filtering impacts the tests within a suite, then the suite only
          // runs those tests. If filtering does not impact the tests within a
          // suite, then all tests are run.
          this.parent.runOnlySubtests = true

          if (this.parent === this.root || this.parent.startTime === null) {
            for (let t = this.parent; t !== null && !t.hasOnlyTests; t = t.parent) {
              t.hasOnlyTests = true
            }
          }
        } else if (this.only === false) {
          fn = noop
        }
      } else if (only || this.parent.runOnlySubtests) {
        const warning =
          "'only' and 'runOnly' require the --test-only command-line option."
        this.diagnostic(warning)
      }
    }

    switch (typeof concurrency) {
      case 'number':
        validateUint32(concurrency, 'options.concurrency', true)
        this.concurrency = concurrency
        break

      case 'boolean':
        if (concurrency) {
          this.concurrency = parent === null ? Math.max(availableParallelism() - 1, 1) : Infinity
        } else {
          this.concurrency = 1
        }
        break

      default:
        if (concurrency != null) { throw invalidArgType('options.concurrency', ['boolean', 'number'], concurrency) }
    }

    if (timeout != null && timeout !== Infinity) {
      validateNumber(timeout, 'options.timeout', 0, TIMEOUT_MAX)
      this.timeout = timeout
    } else if (timeout == null) {
      const cliTimeout = this.config.timeout
      if (cliTimeout != null && cliTimeout !== Infinity) {
        validateNumber(cliTimeout, 'this.config.timeout', 0, TIMEOUT_MAX)
        this.timeout = cliTimeout
      }
    }

    if (skip) {
      fn = noop
    }

    this.abortController = new AbortController()
    this.outerSignal = signal
    this.signal = this.abortController.signal

    validateAbortSignal(signal, 'options.signal')

    this.outerSignal?.addEventListener('abort', this.#abortHandler)

    this.fn = fn
    this.mock = null
    this.plan = null
    this.expectedAssertions = plan
    this.cancelled = false
    this.skipped = skip !== undefined && skip !== false
    this.isTodo = (todo !== undefined && todo !== false) || this.parent?.isTodo
    this.startTime = null
    this.endTime = null
    this.passed = false
    this.error = null
    this.attempt = undefined
    this.passedAttempt = undefined
    this.message = typeof skip === 'string'
      ? skip
      : typeof todo === 'string' ? todo : null
    this.activeSubtests = 0
    this.pendingSubtests = []
    this.readySubtests = new Map()
    this.unfinishedSubtests = new Set()
    this.subtestsPromise = null
    this.subtests = []
    this.waitingOn = 0
    this.finished = false
    this.hooks = {
      __proto__: null,
      before: [],
      after: [],
      beforeEach: [],
      afterEach: [],
      ownAfterEachCount: 0
    }

    if (loc === undefined) {
      this.loc = undefined
    } else {
      this.loc = {
        __proto__: null,
        line: loc[0],
        column: loc[1],
        file: loc[2]
      } as never

      if ((this.loc as { file: string }).file.startsWith('file://')) {
        (this.loc as { file: string }).file = fileURLToPath((this.loc as { file: string }).file)
      }
    }

    testResources.set(this.asyncId(), this)
  }

  applyFilters (): void {
    if (this.error) {
      // Never filter out errors.
      return
    }

    if (this.filteredByName) {
      this.filtered = true
      return
    }

    if (this.root.harness.isFilteringByOnly && !this.only && !this.hasOnlyTests) {
      if (this.parent.runOnlySubtests ||
          this.parent.hasOnlyTests ||
          this.only === false) {
        this.filtered = true
      }
    }
  }

  willBeFilteredByName (): boolean {
    const { testNamePatterns, testSkipPatterns } = this.config

    if (testNamePatterns && !testMatchesPattern(this, testNamePatterns)) {
      return true
    }
    if (testSkipPatterns && testMatchesPattern(this, testSkipPatterns)) {
      return true
    }
    return false
  }

  /** The test's name led by those of all its ancestors, separated by a space: `grandparent parent test`. It lets a pattern match one test among several of the same name. */
  getTestNameWithAncestors (): string {
    if (!this.parent) return ''

    return `${this.parent.getTestNameWithAncestors()} ${this.name}`
  }

  hasConcurrency (): boolean {
    return this.concurrency > this.activeSubtests
  }

  addPendingSubtest (deferred: any): void {
    this.pendingSubtests.push(deferred)
  }

  async processPendingSubtests (): Promise<void> {
    while (this.pendingSubtests.length > 0 && this.hasConcurrency()) {
      const deferred = this.pendingSubtests.shift()
      const test = deferred.test
      test.reporter.dequeue(test.nesting, test.loc, test.name, this.reportedType)
      await test.run()
      deferred.resolve()
    }
  }

  addReadySubtest (subtest: any): void {
    this.readySubtests.set(subtest.childNumber, subtest)

    if (this.unfinishedSubtests.delete(subtest) &&
        this.unfinishedSubtests.size === 0) {
      this.subtestsPromise.resolve()
    }
  }

  processReadySubtestRange (canSend: boolean): void {
    const start = this.waitingOn
    const end = start + this.readySubtests.size

    for (let i = start; i < end; i++) {
      const subtest = this.readySubtests.get(i)

      // A subtest that is not in the map ends the range: the ones after it
      // would be reported out of order.
      if (subtest === undefined) {
        return
      }

      // isClearToSend() is called only when there are results to report in the
      // right order, and at most once per call of this method.
      canSend ||= this.isClearToSend()

      if (!canSend) {
        return
      }

      // Report the subtest's results and remove it from the ready map.
      subtest.finalize()
      this.readySubtests.delete(i)
    }
  }

  createSubtest (Factory: any, name: any, options: any, fn: any, overrides: any): any {
    if (typeof name === 'function') {
      fn = name
    } else if (name !== null && typeof name === 'object') {
      fn = options
      options = name
    } else if (typeof options === 'function') {
      fn = options
    }

    if (options === null || typeof options !== 'object') {
      options = kEmptyObject
    }

    let parent: any = this

    // A test that has already ended takes its new subtests to the root, so
    // that the error can be reported.
    const preventAddingSubtests = this.finished || this.buildPhaseFinished
    if (preventAddingSubtests) {
      while (parent.parent !== null) {
        parent = parent.parent
      }
    }

    const test = new Factory({ __proto__: null, fn, name, parent, ...options, ...overrides })

    if (parent.waitingOn === 0) {
      parent.waitingOn = test.childNumber
      parent.subtestsPromise = withResolvers()
    }

    if (preventAddingSubtests) {
      test.fail(
        new ERR_TEST_FAILURE(
          'test could not be started because its parent finished',
          kParentAlreadyFinished
        )
      )
    }

    parent.subtests.push(test)
    return test
  }

  #abortHandler = (): void => {
    const error = this.outerSignal?.reason || new AbortError('The test was aborted')
    error.failureType = kAborted
    this.#cancel(error)
  }

  #cancel (error?: unknown): void {
    if (this.endTime !== null || this.error !== null) {
      return
    }

    this.fail(error ||
      new ERR_TEST_FAILURE(
        'test did not finish before its parent and was cancelled',
        kCancelledByParent
      ))
    this.cancelled = true
    this.abortController.abort()
  }

  computeInheritedHooks (): void {
    if (this.parent.hooks.beforeEach.length > 0) {
      this.hooks.beforeEach.unshift(...this.parent.hooks.beforeEach.slice())
    }

    if (this.parent.hooks.afterEach.length > 0) {
      this.hooks.afterEach.push(...this.parent.hooks.afterEach.slice())
    }
  }

  createHook (name: string, fn: any, options: any): void {
    validateOneOf(name, 'hook name', kHookNames)
    const hook: any = new TestHook(fn, options)
    if (name === 'before' || name === 'after') {
      hook.run = runOnce(hook.run, kRunOnceOptions)
    }
    if (name === 'before' && this.startTime !== null) {
      // The test has already started: the hook runs now.
      void hook.run(this.getRunArgs()).then(() => {
        if (hook.error != null) {
          this.fail(hook.error)
        }
      })
    }
    if (name === 'afterEach') {
      // afterEach hooks for the current test run in the order they are
      // created, and before any ancestor's afterEach hooks.
      this.hooks[name].splice(this.hooks.ownAfterEachCount, 0, hook)
      this.hooks.ownAfterEachCount++
    } else {
      this.hooks[name].push(hook)
    }
  }

  fail (err: unknown): void {
    if (this.error !== null) {
      return
    }

    this.passed = false
    this.error = err
  }

  pass (): void {
    if (this.error !== null) {
      return
    }

    this.passed = true
  }

  skip (message?: string): void {
    this.skipped = true
    this.message = message as string
  }

  todo (message?: string): void {
    this.isTodo = true
    this.message = message as string
  }

  diagnostic (message: string): void {
    this.diagnostics.push(message)
  }

  start (): Promise<void> {
    this.applyFilters()

    if (this.filtered) {
      noopTestStream ??= new TestsStream()
      this.reporter = noopTestStream
      this.run = this.filteredRun
    } else {
      this.testNumber = ++this.parent.outputSubtestCount
    }

    // If there is enough available concurrency to run the test now, then do
    // it. Otherwise, return a Promise to the caller and mark the test as
    // pending for later execution.
    this.parent.unfinishedSubtests.add(this)
    this.reporter.enqueue(this.nesting, this.loc, this.name, this.reportedType)
    if (this.root.harness.buildPromise || !this.parent.hasConcurrency()) {
      const deferred: any = withResolvers()

      deferred.test = this
      this.parent.addPendingSubtest(deferred)
      return deferred.promise
    }

    this.reporter.dequeue(this.nesting, this.loc, this.name, this.reportedType)
    return this.run()
  }

  [kShouldAbort] (): boolean | undefined {
    if (this.signal.aborted || this.outerSignal?.aborted) {
      this.#abortHandler()
      return true
    }
    return undefined
  }

  getRunArgs (): any {
    const ctx = new TestContext(this)
    return { __proto__: null, ctx, args: [ctx] }
  }

  async runHook (hook: string, args: any): Promise<void> {
    validateOneOf(hook, 'hook name', kHookNames)
    try {
      const hooks = this.hooks[hook]
      for (let i = 0; i < hooks.length; ++i) {
        const hook = hooks[i]
        await hook.run(args)
        if (hook.error) {
          throw hook.error
        }
      }
    } catch (err) {
      const error: any = new ERR_TEST_FAILURE(`failed running ${hook} hook`, kHookFailure)
      error.cause = isTestFailureError(err) ? err.cause : err
      throw error
    }
  }

  async filteredRun (): Promise<void> {
    this.pass()
    this.subtests = []
    this.report = noop
    queueMicrotask(() => { this.postRun() })
  }

  async run (): Promise<void> {
    if (this.parent !== null) {
      this.parent.activeSubtests++
      this.computeInheritedHooks()
    }
    this.startTime ??= hrtime()

    if (this[kShouldAbort]()) {
      this.postRun()
      return
    }

    const hookArgs = this.getRunArgs()
    const { args, ctx } = hookArgs

    if (this.plan === null && this.expectedAssertions) {
      ctx.plan(this.expectedAssertions)
    }

    const after = async (): Promise<void> => {
      if (this.hooks.after.length > 0) {
        await this.runHook('after', hookArgs)
      }
    }
    const afterEach = runOnce(async () => {
      if (this.parent?.hooks.afterEach.length > 0 && !this.skipped) {
        await this.parent.runHook('afterEach', hookArgs)
      }
    }, kRunOnceOptions)

    let stopPromise: (Promise<void> & { [Symbol.dispose]?: () => void }) | undefined

    try {
      if (this.parent?.hooks.before.length > 0) {
        // This hook usually runs immediately, we need to wait for it to finish
        await this.parent.runHook('before', this.parent.getRunArgs())
      }
      if (this.parent?.hooks.beforeEach.length > 0 && !this.skipped) {
        await this.parent.runHook('beforeEach', hookArgs)
      }
      stopPromise = stopTest(this.timeout, this.signal)
      const runArgs = args.slice()
      runArgs.unshift(this.fn, ctx)

      const promises: Array<Promise<unknown>> = []
      if (this.fn.length === runArgs.length - 1) {
        // This test is using legacy Node.js error-first callbacks.
        const { promise, cb } = createDeferredCallback()
        runArgs.push(cb)

        const ret = Reflect.apply(this.runInAsyncScope, this, runArgs)

        if (types.isPromise(ret)) {
          this.fail(new ERR_TEST_FAILURE(
            'passed a callback but also returned a Promise',
            kCallbackAndPromisePresent
          ))
          promises.push(ret)
        } else {
          promises.push(Promise.resolve(promise))
        }
      } else {
        // This test is synchronous or using Promises.
        const promise = Reflect.apply(this.runInAsyncScope, this, runArgs)
        promises.push(Promise.resolve(promise))
      }

      promises.push(stopPromise)

      // Wait for the race to finish
      await Promise.race(promises)

      this[kShouldAbort]()

      if (this.subtestsPromise !== null) {
        await Promise.race([this.subtestsPromise.promise, stopPromise])
      }

      if (this.plan !== null) {
        const planPromise = this.plan?.check()
        // A plan that returns a promise is waiting for more assertions before
        // the test may continue.
        if (planPromise) {
          await Promise.race([planPromise, stopPromise])
        }
      }

      this.pass()
      await afterEach()
      await after()
    } catch (err) {
      if (isTestFailureError(err)) {
        if (err.failureType === kTestTimeoutFailure) {
          this.#cancel(err)
        } else {
          this.fail(err)
        }
      } else {
        this.fail(new ERR_TEST_FAILURE(err, kTestCodeFailure))
      }
      try { await afterEach() } catch { /* test is already failing, let's ignore the error */ }
      try { await after() } catch { /* Ignore error. */ }
    } finally {
      stopPromise?.[SymbolDispose]?.()

      // Hooks and the root test are not aborted: a hook instance is shared by
      // the tests of a suite, so aborting it would stop it running for the
      // tests after.
      if (this.parent !== null) {
        this.abortController.abort()
      }
    }

    if (this.parent !== null || typeof this.hookType === 'string') {
      // Clean up the test. Then, try to report the results and execute any
      // tests that were pending due to available concurrency.
      //
      // The root test is skipped here because it is a special case. Its
      // postRun() method is called when the run is ending, which catches
      // any asynchronous activity that occurs after the tests have finished.
      this.postRun()
    }
  }

  postRun (pendingSubtestsError?: unknown): void {
    // A test cancelled before it started has its start and end times corrected.
    this.endTime ??= hrtime()
    this.startTime ??= this.endTime

    // The test has run, so recursively cancel any outstanding subtests and
    // mark this test as failed if any subtests failed.
    this.pendingSubtests = []
    let failed = 0
    for (let i = 0; i < this.subtests.length; i++) {
      const subtest = this.subtests[i]

      if (!subtest.finished) {
        subtest.#cancel(pendingSubtestsError)
        subtest.postRun(pendingSubtestsError)
      }
      if (!subtest.passed && !subtest.isTodo) {
        failed++
      }
    }

    if ((this.passed || this.parent === null) && failed > 0) {
      const subtestString = `subtest${failed > 1 ? 's' : ''}`
      const msg = `${failed} ${subtestString} failed`

      this.fail(new ERR_TEST_FAILURE(msg, kSubtestsFailed))
    }

    this.outerSignal?.removeEventListener('abort', this.#abortHandler)
    this.mock?.reset()

    if (this.parent !== null) {
      if (!this.filtered) {
        const report = this.getReportDetails()
        report.details.passed = this.passed
        this.testNumber ||= ++this.parent.outputSubtestCount
        this.reporter.complete(this.nesting, this.loc, this.testNumber, this.name, report.details, report.directive)
        this.parent.activeSubtests--
      }

      this.parent.addReadySubtest(this)
      this.parent.processReadySubtestRange(false)
      void this.parent.processPendingSubtests()
    } else if (!this.reported) {
      const {
        diagnostics,
        harness,
        loc,
        nesting,
        reporter
      } = this

      this.reported = true
      reporter.plan(nesting, loc, harness.counters.topLevel)

      harness.snapshotManager?.writeSnapshotFiles()
      for (let i = 0; i < diagnostics.length; i++) {
        reporter.diagnostic(nesting, loc, diagnostics[i] as string)
      }

      const duration = this.duration()
      reporter.diagnostic(nesting, loc, `tests ${harness.counters.tests}`)
      reporter.diagnostic(nesting, loc, `suites ${harness.counters.suites}`)
      reporter.diagnostic(nesting, loc, `pass ${harness.counters.passed}`)
      reporter.diagnostic(nesting, loc, `fail ${harness.counters.failed}`)
      reporter.diagnostic(nesting, loc, `cancelled ${harness.counters.cancelled}`)
      reporter.diagnostic(nesting, loc, `skipped ${harness.counters.skipped}`)
      reporter.diagnostic(nesting, loc, `todo ${harness.counters.todo}`)
      reporter.diagnostic(nesting, loc, `duration_ms ${duration}`)

      reporter.summary(
        nesting, loc?.file, harness.success, harness.counters, duration
      )

      reporter.end()
    }
  }

  isClearToSend (): boolean {
    return this.parent === null ||
      (
        this.parent.waitingOn === this.childNumber && this.parent.isClearToSend()
      )
  }

  finalize (): void {
    // By the time this function is called, the following can be relied on:
    // - The current test has completed or been cancelled.
    // - All of this test's subtests have completed or been cancelled.
    // - It is the current test's turn to report its results.

    // Report any subtests that have not been reported yet. Since all of the
    // subtests have finished, it's safe to pass true to
    // processReadySubtestRange(), which will finalize all remaining subtests.
    this.processReadySubtestRange(true)

    // Output this test's results and update the parent's waiting counter.
    this.report()
    this.parent.waitingOn++
    this.finished = true

    if (this.parent === this.root &&
        this.root.waitingOn > this.root.subtests.length) {
      // At this point all of the tests have finished running. The root's
      // global after() hooks run now; once they have, the harness may end the
      // run (Node ends it when the event loop empties, which a page's never does).
      const harness = this.root.harness
      void this.root.run().then(() => harness.settled?.())
    }
  }

  duration (): number {
    // Duration is recorded in BigInt nanoseconds. Convert to milliseconds.
    return Number((this.endTime as bigint) - (this.startTime as bigint)) / 1_000_000
  }

  getReportDetails (): { details: any, directive: any } {
    let directive

    const details: any = { __proto__: null, duration_ms: this.duration() }

    if (this.skipped) {
      directive = this.reporter.getSkip(this.message as string)
    } else if (this.isTodo) {
      directive = this.reporter.getTodo(this.message as string)
    }

    if (this.reportedType) {
      details.type = this.reportedType
    }
    if (!this.passed) {
      details.error = this.error
    }
    if (this.attempt !== undefined) {
      details.attempt = this.attempt
    }
    if (this.passedAttempt !== undefined) {
      details.passed_on_attempt = this.passedAttempt
    }
    return { __proto__: null, details, directive } as never
  }

  report (): void {
    countCompletedTest(this as never)
    if (this.outputSubtestCount > 0) {
      this.reporter.plan(this.subtests[0].nesting, this.loc, this.outputSubtestCount)
    } else {
      this.reportStarted()
    }
    const report = this.getReportDetails()

    if (this.passed) {
      this.reporter.ok(this.nesting, this.loc, this.testNumber, this.name, report.details, report.directive)
    } else {
      this.reporter.fail(this.nesting, this.loc, this.testNumber, this.name, report.details, report.directive)
    }

    for (let i = 0; i < this.diagnostics.length; i++) {
      this.reporter.diagnostic(this.nesting, this.loc, this.diagnostics[i] as string)
    }
  }

  reportStarted (): void {
    if (this.#reportedSubtest || this.parent === null) {
      return
    }
    this.#reportedSubtest = true
    this.parent.reportStarted()
    this.reporter.start(this.nesting, this.loc, this.name)
  }

  clearExecutionTime (): void {
    this.startTime = hrtime()
    this.endTime = null
  }
}

export class TestHook extends Test {
  override reportedType = 'hook'
  #args: any
  parentTest: any

  constructor (fn: any, options: any) {
    const { hookType, loc, parent, timeout, signal } = options
    super({
      __proto__: null,
      fn,
      loc,
      timeout,
      signal,
      harness: parent.root.harness
    })
    this.parentTest = parent
    this.hookType = hookType
  }

  override run (args?: any): Promise<void> {
    if (this.error && !this.outerSignal?.aborted) {
      this.passed = false
      this.error = null
      this.abortController.abort()
      this.abortController = new AbortController()
      this.signal = this.abortController.signal
    }

    this.#args = args
    return super.run()
  }

  override getRunArgs (): any {
    return this.#args
  }

  override willBeFilteredByName (): boolean {
    return false
  }

  override postRun (): void {
    const { error, loc, parentTest: parent } = this

    // Report failures in the root test's after() hook.
    if (error && parent === parent.root && this.hookType === 'after') {
      if (isTestFailureError(error)) {
        error.failureType = kHookFailure
      }

      this.endTime ??= hrtime()
      parent.reporter.fail(0, loc, parent.subtests.length + 1, (loc as { file: string }).file, {
        __proto__: null,
        duration_ms: this.duration(),
        error
      }, undefined)
    }
  }
}

export class Suite extends Test {
  override reportedType = 'suite'
  buildSuite: Promise<void>

  constructor (options: any) {
    super(options)
    if (options.timeout == null) {
      this.timeout = null
    }

    if (this.config.testNamePatterns !== null &&
        this.config.testSkipPatterns !== null &&
        !options.skip) {
      this.fn = options.fn || this.fn
      this.skipped = false
    }

    this.buildSuite = this.createBuild()
    this.fn = noop
  }

  async createBuild (): Promise<void> {
    try {
      const { ctx, args } = this.getRunArgs()
      const runArgs = [this.fn, ctx]
      runArgs.push(...args)
      await Reflect.apply(this.runInAsyncScope, this, runArgs)
    } catch (err) {
      this.fail(new ERR_TEST_FAILURE(err, kTestCodeFailure))
    }

    this.buildPhaseFinished = true
  }

  override getRunArgs (): any {
    const ctx = new SuiteContext(this)
    return { __proto__: null, ctx, args: [ctx] }
  }

  override async run (): Promise<void> {
    this.computeInheritedHooks()
    const hookArgs = this.getRunArgs()

    let stopPromise: (Promise<void> & { [Symbol.dispose]?: () => void }) | undefined
    const after = runOnce(() => this.runHook('after', hookArgs), kRunOnceOptions)
    try {
      this.parent.activeSubtests++
      await this.buildSuite
      this.startTime = hrtime()

      if (this[kShouldAbort]()) {
        this.subtests = []
        this.postRun()
        return
      }

      if (this.parent.hooks.before.length > 0) {
        await this.parent.runHook('before', this.parent.getRunArgs())
      }

      await this.runHook('before', hookArgs)

      stopPromise = stopTest(this.timeout, this.signal)
      const subtests = this.skipped || this.error ? [] : this.subtests
      const promise = Promise.all(subtests.map((subtest) => subtest.start()))

      await Promise.race([promise, stopPromise])
      await after()

      this.pass()
    } catch (err) {
      try { await after() } catch { /* suite is already failing */ }
      if (isTestFailureError(err)) {
        this.fail(err)
      } else {
        this.fail(new ERR_TEST_FAILURE(err, kTestCodeFailure))
      }
    } finally {
      stopPromise?.[SymbolDispose]?.()
    }

    this.postRun()
  }
}

function getFullName (test: any): string {
  if (test === test.root) return test.name

  let fullName = test.name

  for (let t = test.parent; t !== t.root; t = t.parent) {
    fullName = `${t.name} > ${fullName}`
  }

  return fullName
}

// The contexts a test body is given: `t.constructor.name` reads these.
pinName(TestContext, 'TestContext')
pinName(SuiteContext, 'SuiteContext')
