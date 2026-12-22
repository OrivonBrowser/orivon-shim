// The thread side of `run({ isolation: 'process' })`, Node's child process running one test file: it configures the
// runner as the command line of that child would, loads the file through the shim's module loader and posts the events
// of its tests, then its exit code, to the run that started it.

import { pathToFileURL } from '../polyfills/url.js'
import { serializeEvent, type FromFile } from './file-wire.js'
import { defaultHarness, setDefaultOptions } from './harness.js'
import { importFrom } from './load.js'
import type { TestRunnerOptions } from './options.js'

/** What `run()` hands the thread of one file. */
export interface FileRun {
  file: string
  cwd: string
  only: boolean
  testNamePatterns: RegExp[] | null
  testSkipPatterns: RegExp[] | null
  timeout: number | undefined
  argv: string[]
  execArgv: string[]
}

export interface FilePort {
  postMessage: (message: FromFile) => void
  /** A listened-to port keeps the thread alive: nothing else does while the file's tests wait. */
  on: (event: string, listener: () => void) => unknown
}

function importsOf (execArgv: readonly string[]): string[] {
  return execArgv.flatMap((one, i) => one === '--import' ? execArgv.slice(i + 1, i + 2) : one.startsWith('--import=') ? [one.slice(9)] : [])
}

export async function runTestFileInThread (run: FileRun, port: FilePort): Promise<void> {
  port.on('message', () => {})
  const host = globalThis.process as unknown as { env: Record<string, string>, argv: string[], execArgv: string[] }
  host.env.NODE_TEST_CONTEXT = 'child-v8'
  host.argv.splice(1, host.argv.length, run.file, ...run.argv)
  host.execArgv.push(...run.execArgv)
  let code = 0
  const reporter = async function * (source: AsyncIterable<unknown>): AsyncGenerator<string> {
    for await (const event of source) port.postMessage({ type: 'event', event: serializeEvent(event as { type: string, data: any }) })
  }
  const options: TestRunnerOptions = {
    commandLine: true,
    reporters: [{ reporter, destination: { write: () => true } }],
    entryFile: run.file,
    ...(run.only ? { only: true } : {}),
    ...(run.testNamePatterns === null ? {} : { testNamePatterns: run.testNamePatterns }),
    ...(run.testSkipPatterns === null ? {} : { testSkipPatterns: run.testSkipPatterns }),
    ...(run.timeout === undefined ? {} : { timeout: run.timeout }),
    cwd: run.cwd,
    setExitCode: (value) => { code = value }
  }
  setDefaultOptions(options)
  try {
    // `--import` preloads, in order, before the file; the other flags that change a test are read from `execArgv`.
    for (const specifier of importsOf(run.execArgv)) await importFrom(specifier, run.cwd)
    await importFrom(pathToFileURL(run.file).href, run.cwd)
  } catch (error) {
    port.postMessage({ type: 'stderr', message: `${(error as Error)?.stack ?? String(error)}\n` })
    code = 1
  }
  if (defaultHarness.started()) await defaultHarness.finished()
  port.postMessage({ type: 'done', code })
}

