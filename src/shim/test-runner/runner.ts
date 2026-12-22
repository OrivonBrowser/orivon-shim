// `run()` of `node:test` (Node's `internal/test_runner/runner`, MIT, Node.js contributors): runs test files and
// returns the stream of their events. With `isolation: 'none'` the files are imported into the page through the shim's
// module loader; with `'process'`, Node's default, each file runs in a `worker_threads` thread of its own, which posts
// its events back. A page has no watcher to restart files and collects no coverage, so `watch` and `coverage: true`
// throw by name.

import { resolve } from 'path/posix'
import { glob } from '../fs/promises.js'
import { refuseShim } from '../errors.js'
import { invalidArgType } from '../arg-errors.js'
import { kSubtestsFailed, kTestCodeFailure } from './constants.js'
import { ERR_TEST_FAILURE } from './errors.js'
import { FileTest } from './file-test.js'
import { convertStringToRegExp, readTestFlags } from './flags.js'
import type { FileRun } from './file-child.js'
import type { FromFile } from './file-wire.js'
import { setTimeout } from './real-timers.js'
import { createHarness, setRunRoot, startSubtestAfterBootstrap, type Harness } from './harness.js'
import { importFrom } from './load.js'
import { type TestsStream } from './tests-stream.js'
import { Test } from './test.js'
import { pinName } from './utils.js'
import { invalidArgValue, validateBoolean, validateFunction, validateInteger, validateObject, validateOneOf } from './validators.js'

const PATTERN = '**/{test,test/**/*,test-*,*[._-]test}.{js,mjs,cjs,ts,mts,cts}'

/** A thread running one file, as `worker_threads.Worker` is used here. */
export interface FileThread {
  on: (event: string, listener: (value: any) => void) => unknown
  terminate: () => unknown
  stdout?: { on: (event: string, listener: (chunk: unknown) => void) => unknown } | null
  stderr?: { on: (event: string, listener: (chunk: unknown) => void) => unknown } | null
}

export type StartFileThread = (run: FileRun) => Promise<FileThread>

export const THREAD_SCRIPT = `const { parentPort, workerData } = require('worker_threads')
require('node:test')[Symbol.for('orivon.test.file')](workerData, parentPort)`

const startThread: StartFileThread = async (run) => {
  const { default: threads } = await import('../polyfills/worker-threads.js')
  const Worker = (threads as unknown as { Worker: new (script: string, options: object) => FileThread }).Worker
  return new Worker(THREAD_SCRIPT, { eval: true, workerData: run, env: { ...globalThis.process.env }, stdout: true, stderr: true })
}

function requireArray (value: unknown, name: string): asserts value is unknown[] {
  if (!Array.isArray(value)) throw invalidArgType(name, 'an instance of Array', value)
}

function requireString (value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw invalidArgType(name, 'of type string', value)
}

function patternsOf (value: unknown, name: string): RegExp[] | null | undefined {
  if (value === undefined || value === null) return value
  return (Array.isArray(value) ? value : [value]).map((one, i) => {
    if (one instanceof RegExp) return one
    const element = `${name}[${i}]`
    if (typeof one === 'string') return convertStringToRegExp(one, element)
    throw invalidArgType(element, 'of type string or an instance of RegExp', one)
  })
}

function validate (options: Record<string, any>): void {
  const { files, watch, forceExit, only, globPatterns, cwd, shard, setup, coverage = false, isolation = 'process', argv = [], execArgv = [] } = options
  if (files !== undefined && files !== null) requireArray(files, 'options.files')
  if (watch !== undefined && watch !== null) validateBoolean(watch, 'options.watch')
  if (forceExit !== undefined && forceExit !== null) {
    validateBoolean(forceExit, 'options.forceExit')
    if (forceExit === true && watch === true) throw invalidArgValue('options.forceExit', watch, 'is not supported with watch mode')
  }
  if (only !== undefined && only !== null) validateBoolean(only, 'options.only')
  if (globPatterns !== undefined && globPatterns !== null) requireArray(globPatterns, 'options.globPatterns')
  if (cwd !== undefined) requireString(cwd, 'options.cwd')
  if (globPatterns?.length > 0 && files?.length > 0) throw invalidArgValue('options.globPatterns', globPatterns, 'is not supported when specifying \'options.files\'')
  if (shard !== undefined && shard !== null) {
    validateObject(shard, 'options.shard')
    const { index, total } = shard as { index: unknown, total: unknown }
    validateInteger(total, 'options.shard.total', 1)
    validateInteger(index, 'options.shard.index', 1, total as number)
    if (watch === true) throw invalidArgValue('options.shard', watch, 'shards not supported with watch mode')
  }
  if (setup !== undefined && setup !== null) validateFunction(setup, 'options.setup')
  validateOneOf(isolation, 'options.isolation', ['process', 'none'])
  validateBoolean(coverage, 'options.coverage')
  requireArray(argv, 'options.argv')
  for (const [i, one] of (argv as unknown[]).entries()) requireString(one, `options.argv[${i}]`)
  requireArray(execArgv, 'options.execArgv')
  for (const [i, one] of (execArgv as unknown[]).entries()) requireString(one, `options.execArgv[${i}]`)
  if (watch === true) throw refuseShim('test.run', 'not-applicable', 'run() with watch restarts files as they change and a page has no file watcher for that: run() again instead.')
  if (coverage === true) throw refuseShim('test.run', 'not-applicable', 'run() with coverage reads V8 coverage, which a page cannot collect: leave coverage off.')
}

async function findFiles (patterns: string[] | undefined, cwd: string): Promise<string[]> {
  const found: string[] = []
  const wanted = patterns === undefined || patterns.length === 0 ? [PATTERN] : patterns
  for await (const match of glob(wanted, { cwd, exclude: (name: unknown) => name === 'node_modules' } as never)) found.push(match as string)
  return found.sort()
}

async function runTestFile (harness: Harness, file: string, options: Record<string, any>, start: StartFileThread, run: Omit<FileRun, 'file'>): Promise<void> {
  const root = harness.root
  const subtest: FileTest = root.createSubtest(FileTest, file, { __proto__: null, signal: options.signal }, async (t: { signal: AbortSignal }) => {
    const thread = await start({ ...run, file: resolve(run.cwd, file) })
    const stop = (): void => { void thread.terminate() }
    t.signal.addEventListener('abort', stop, { once: true })
    let code = 1
    let failure: unknown
    try {
      await new Promise<void>((done) => {
        thread.on('message', (message: FromFile) => {
          if (message.type === 'event') subtest.addToReport(message.event)
          else if (message.type === 'stderr') subtest.addToReport({ type: 'test:stderr', data: { __proto__: null, file, message: message.message } })
          else {
            code = message.code
            // What the file printed travels on another channel than this message: a turn for it to arrive.
            setTimeout(done, 0)
          }
        })
        thread.stdout?.on('data', (chunk) => { subtest.addToReport({ type: 'test:stdout', data: { __proto__: null, file, message: String(chunk) } }) })
        thread.stderr?.on('data', (chunk) => { subtest.addToReport({ type: 'test:stderr', data: { __proto__: null, file, message: String(chunk) } }) })
        thread.on('error', (error) => { failure = error })
        // A thread that ends before it says so (`process.exit`, a crash) ends the file with its code.
        thread.on('exit', (value) => {
          if (typeof value === 'number' && value !== 0) code = value
          else if (failure === undefined) code = 0
          done()
        })
      })
    } finally {
      t.signal.removeEventListener('abort', stop)
      stop()
    }
    if (failure !== undefined && code === 0) code = 1
    if (code !== 0) {
      if (failure !== undefined) throw failure
      const error = Object.assign(new ERR_TEST_FAILURE('test failed', subtest.failedSubtests ? kSubtestsFailed : kTestCodeFailure), { exitCode: code, signal: null, stack: undefined })
      throw error
    }
  }, {})
  await subtest.start()
}

/** `run()` with the threads started by `start`. */
export function runWith (given: unknown = {}, start: StartFileThread = startThread): TestsStream {
  validateObject(given, 'options')
  const options = given as Record<string, any>
  validate(options)
  const { files, isolation = 'process', concurrency, timeout, signal, setup, only, forceExit, shard, argv = [], execArgv = [], globPatterns } = options
  const testNamePatterns = patternsOf(options.testNamePatterns, 'options.testNamePatterns')
  const testSkipPatterns = patternsOf(options.testSkipPatterns, 'options.testSkipPatterns')
  const cwd: string = options.cwd ?? globalThis.process.cwd()

  const harness = createHarness({
    commandLine: true,
    cwd,
    entryFile: '',
    reporters: [],
    rootOptions: { concurrency, timeout, signal },
    reportsExitCode: false,
    ...(forceExit === undefined ? {} : { forceExit })
  })
  const root = harness.root
  const tree = root.harness

  const runFiles = async (): Promise<void> => {
    let testFiles: string[] = files ?? await findFiles(globPatterns, cwd)
    if (shard !== undefined && shard !== null) testFiles = testFiles.filter((_, i) => i % shard.total === shard.index - 1)

    if (isolation === 'process') {
      const flags = readTestFlags(globalThis.process)
      const run = {
        cwd,
        only: only === true,
        testNamePatterns: testNamePatterns ?? null,
        testSkipPatterns: testSkipPatterns ?? null,
        timeout: (timeout ?? (flags.timeout > 0 ? flags.timeout : undefined)) as number | undefined,
        argv,
        execArgv
      }
      tree.bootstrapPromise = null
      tree.buildPromise = null
      await Promise.allSettled(testFiles.map(async (file) => { await runTestFile(harness, file, options, start, run) }))
      root.postRun()
      await harness.teardown()
      return
    }

    let release: () => void = () => {}
    const loaded = new Promise<void>((done) => { release = done })
    tree.bootstrapPromise = tree.bootstrapPromise ? Promise.all([tree.bootstrapPromise, loaded]) : loaded
    let count = 0
    setRunRoot(root)
    try {
      for (const file of testFiles) {
        const path = resolve(cwd, file)
        root.entryFile = path
        let threw = false
        let failure: unknown
        try {
          await importFrom(path, cwd)
        } catch (error) {
          threw = true
          failure = error
        }
        // A file that declared no test stands for itself.
        if (count === root.subtests.length) {
          const subtest = root.createSubtest(Test, file, {}, undefined, {})
          if (threw) subtest.fail(failure)
          void startSubtestAfterBootstrap(subtest)
        }
        count = root.subtests.length
      }
    } finally {
      setRunRoot(undefined)
      root.entryFile = undefined
      release()
    }
    await root.processPendingSubtests()
    // Where nothing was declared, or every test has reported, the run ends here; else its last test ends it.
    if (root.subtests.length === 0) await harness.teardown()
    else if (root.waitingOn > root.subtests.length) root.harness.settled()
  }

  void (async () => {
    if (tree.bootstrapPromise) await tree.bootstrapPromise
    if (typeof setup === 'function') await setup(root.reporter)
    await runFiles()
  })()

  return root.reporter
}

export function run (..._args: unknown[]): TestsStream {
  return runWith(_args[0])
}
pinName(run, 'run')
